const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const EventEmitter = require('events');
const { loadConfig, configPath, assertWorkspaceOutsideInstallation } = require('./config');
const { harnessRoot } = require('./paths');
const { ensurePackagedHarness, harnessArchivePath } = require('./harness-extract');
const {
  PID_RECORD_VERSION,
  POWER_PROFILE,
  powerProfileArgs,
} = require('../shared/power-product');
const {
  commandLineMatchesRecord,
  normalizeLoopbackHost,
} = require('./security');

const PORT_SCAN_RANGE = 50;

const READY_TIMEOUT_MS = 180_000;
const LOG_LIMIT = 400;

function whichAll(command) {
  try {
    const bin = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(bin, [command], { encoding: 'utf8' });
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function isUsableNode(bin) {
  if (!bin || !fs.existsSync(bin)) {
    return false;
  }
  const normalized = path.normalize(bin);
  if (/electron/i.test(normalized)) {
    return false;
  }
  if (process.execPath && path.normalize(process.execPath) === normalized) {
    return false;
  }
  return true;
}

function isBundledNode(bin) {
  if (!bin) {
    return false;
  }
  const basename = path.basename(bin).toLowerCase();
  if (basename !== 'node.exe' && basename !== 'node') {
    return false;
  }
  try {
    const stat = fs.lstatSync(bin);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function packagedRuntime() {
  try {
    const { app } = require('electron');
    if (!app.isPackaged) {
      return null;
    }
    return { resourcesPath: process.resourcesPath };
  } catch {
    return null;
  }
}

function bundledNodeBin(runtime) {
  if (!runtime || !runtime.resourcesPath) {
    return null;
  }
  return firstExisting([
    path.join(runtime.resourcesPath, 'node.exe'),
    path.join(runtime.resourcesPath, 'node'),
  ]);
}

function resolveNodeBin(config, runtime = packagedRuntime()) {
  if (runtime) {
    const bundled = bundledNodeBin(runtime);
    // 安装目录名称不影响随附 Node 的身份；打包态只信任 resources 下的普通 node 文件。
    return isBundledNode(bundled) ? bundled : null;
  }
  if (isUsableNode(config.nodeBin)) {
    return config.nodeBin;
  }
  const preferred = firstExisting([
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
  ]);
  if (preferred) {
    return preferred;
  }
  const fromPath = whichAll(process.platform === 'win32' ? 'node.exe' : 'node')
    .concat(whichAll('node'))
    .find(isUsableNode);
  return fromPath || null;
}

function resolveNpx(nodeBin) {
  if (!nodeBin) {
    return null;
  }
  const dir = path.dirname(nodeBin);
  const npx = firstExisting([
    path.join(dir, 'npx.cmd'),
    path.join(dir, 'npx'),
    path.join(dir, 'npx.exe'),
  ]);
  return npx;
}

function resolveDshBin(config) {
  const source = sourceHarnessStatus();
  if (source.present) {
    return source.bin;
  }
  if (config.dshBin && fs.existsSync(config.dshBin)) {
    return config.dshBin;
  }
  const npmGlobal = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'npm', process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
    : null;
  const fromPath = whichAll(process.platform === 'win32' ? 'dsh.cmd' : 'dsh')[0]
    || whichAll('dsh')[0];
  return firstExisting([fromPath, npmGlobal]);
}

function sourceHarnessStatus() {
  const root = harnessRoot();
  const binJs = path.join(root, 'apps', 'cli', 'lib', 'bin.js');
  const binTs = path.join(root, 'apps', 'cli', 'src', 'bin.ts');
  const webDist = path.join(root, 'apps', 'web', 'dist', 'index.html');
  const builtOnDisk = fs.existsSync(binJs) && fs.existsSync(webDist);
  let archived = false;
  try {
    const { app } = require('electron');
    archived = Boolean(app.isPackaged && fs.existsSync(harnessArchivePath()));
  } catch {
    // app not ready
  }
  return {
    root,
    present: fs.existsSync(binTs) || fs.existsSync(binJs) || archived,
    installed: fs.existsSync(path.join(root, 'node_modules')) || archived,
    built: builtOnDisk || archived,
    bin: fs.existsSync(binJs) ? binJs : binTs,
  };
}

function execTimed(command, args, timeoutMs = 2500) {
  try {
    return execFileSync(command, args, {
      timeout: timeoutMs,
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    return error && error.stdout ? String(error.stdout) : '';
  }
}

function isSelfPid(pid) {
  return pid === process.pid || pid === process.ppid;
}

function isDshProcessImage(pid) {
  if (!pid || isSelfPid(pid)) {
    return false;
  }
  const name = processImageName(pid).toLowerCase();
  if (!name || name.includes('electron')) {
    return false;
  }
  return /^(node|dsh)(\.exe)?$/.test(name);
}

function killTree(pid) {
  if (!pid || !isDshProcessImage(pid)) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      execTimed('taskkill', ['/pid', String(pid), '/T', '/F'], 2500);
    } else {
      process.kill(-pid, 'SIGTERM');
    }
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}

function pidFilePath() {
  try {
    return path.join(path.dirname(configPath()), 'dsh-power.pid');
  } catch {
    return null;
  }
}

function readPidFile() {
  const file = pidFilePath();
  if (!file || !fs.existsSync(file)) {
    return null;
  }
  const text = fs.readFileSync(file, 'utf8').trim();
  try {
    const value = JSON.parse(text);
    if (value
      && value.version === PID_RECORD_VERSION
      && value.profile === POWER_PROFILE
      && Number.isInteger(value.pid)
      && value.pid > 0
      && Array.isArray(value.args)) {
      return value;
    }
  } catch {
    const legacyPid = Number(text);
    return Number.isInteger(legacyPid) && legacyPid > 0
      ? { version: 0, pid: legacyPid }
      : null;
  }
  return null;
}

function writePidFile(pid, launch) {
  const file = pidFilePath();
  if (!file || !pid) {
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const record = {
    version: PID_RECORD_VERSION,
    profile: POWER_PROFILE,
    pid,
    command: launch.command,
    args: launch.args,
    host: launch.host,
    port: launch.port,
    startedAt: new Date().toISOString(),
  };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function clearPidFile() {
  const file = pidFilePath();
  if (file && fs.existsSync(file)) {
    try {
      fs.unlinkSync(file);
    } catch {
      // ignore
    }
  }
}

function processAlive(pid) {
  if (!pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function processImageName(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execTimed('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], 2000).trim();
      const match = out.match(/^"([^"]+)"/);
      return match ? match[1] : '';
    }
    return execTimed('ps', ['-p', String(pid), '-o', 'comm='], 2000).trim();
  } catch {
    return '';
  }
}

function processCommandLine(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return '';
  }
  if (process.platform === 'win32') {
    const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue; if ($p) { $p.CommandLine }`;
    return execTimed('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 3000).trim();
  }
  return execTimed('ps', ['-p', String(pid), '-o', 'args='], 2000).trim();
}

function listeningPids(port) {
  const wanted = Number(port);
  if (!wanted) {
    return [];
  }
  try {
    const out = process.platform === 'win32'
      ? execTimed('netstat', ['-ano'], 2500)
      : execTimed('lsof', ['-nP', `-iTCP:${wanted}`, '-sTCP:LISTEN', '-t'], 2500);
    if (process.platform !== 'win32') {
      return [...new Set(out.split(/\s+/).map(Number).filter((pid) => pid > 0))];
    }
    const pids = new Set();
    for (const raw of out.split(/\r?\n/)) {
      const line = raw.trim();
      if (!/LISTENING/i.test(line)) {
        continue;
      }
      const parts = line.split(/\s+/);
      const pid = Number(parts[parts.length - 1]);
      const local = parts[1] || '';
      const localPort = local.startsWith('[')
        ? local.slice(local.lastIndexOf(']:') + 2)
        : local.split(':').pop();
      if (pid > 0 && Number(localPort) === wanted) {
        pids.add(pid);
      }
    }
    return [...pids];
  } catch {
    return [];
  }
}

function isRecordedDshProcess(record, host, port) {
  return Boolean(record
    && processAlive(record.pid)
    && isDshProcessImage(record.pid)
    && listeningPids(port).includes(record.pid)
    && commandLineMatchesRecord(record, processCommandLine(record.pid), host, port));
}

async function waitForProcessExit(pid, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (processAlive(pid) && Date.now() < deadline) {
    await sleep(100);
  }
  return !processAlive(pid);
}

function quoteWindowsCommand(command) {
  const value = String(command).trim();
  if (!value) {
    return command;
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    return value;
  }
  if (/[\s&()^<>|]/.test(value)) {
    return `"${value.replace(/"/g, '')}"`;
  }
  return value;
}

function spawnHarness(command, args, options) {
  const isWin = process.platform === 'win32';
  const needsShell = isWin && /\.(cmd|bat)$/i.test(command);
  return spawn(needsShell ? quoteWindowsCommand(command) : command, args, {
    ...options,
    windowsHide: true,
    shell: needsShell,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPortInUse(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (used) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(used);
    };
    socket.setTimeout(400, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function findFreePort(host, startPort) {
  const begin = Number(startPort) || 3080;
  for (let port = begin; port < begin + PORT_SCAN_RANGE; port += 1) {
    if (!(await isPortInUse(host, port))) {
      return port;
    }
  }
  throw new Error(`从 ${begin} 起连续 ${PORT_SCAN_RANGE} 个端口都被占用`);
}

async function probePort(host, port) {
  const inUse = await isPortInUse(host, port);
  if (!inUse) {
    return { host, port, inUse: false, httpReady: false };
  }
  const baseUrl = `http://${host}:${port}`;
  let httpReady = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const response = await fetch(baseUrl, { signal: controller.signal });
    clearTimeout(timer);
    httpReady = response.ok;
  } catch {
    httpReady = false;
  }
  return { host, port, inUse: true, httpReady, baseUrl };
}

/** Stop only the recorded desktop-owned listener, otherwise choose another port. */
async function ensureOwnedPort(host, wantedPort, log = () => {}) {
  const loopbackHost = normalizeLoopbackHost(host);
  if (!loopbackHost) {
    throw new Error(`桌面端只允许绑定 127.0.0.1 或 localhost，当前配置为 ${host}`);
  }
  const wanted = Number(wantedPort) || 3080;
  let probe = await probePort(loopbackHost, wanted);
  if (!probe.inUse) {
    clearPidFile();
    log(`端口 ${wanted} 空闲`);
    return wanted;
  }

  const previous = readPidFile();
  if (isRecordedDshProcess(previous, loopbackHost, wanted)) {
    log(`停止上次由桌面端启动的 dsh（pid ${previous.pid}）`);
    killTree(previous.pid);
    await waitForProcessExit(previous.pid);
    probe = await probePort(loopbackHost, wanted);
    if (!probe.inUse) {
      clearPidFile();
      return wanted;
    }
  }
  clearPidFile();

  const next = await findFreePort(loopbackHost, wanted + 1);
  log(`端口 ${wanted} 仍被其他程序占用，改用 ${next}`);
  return next;
}

class DshManager extends EventEmitter {
  constructor() {
    super();
    this.child = null;
    this.state = 'idle';
    this.logs = [];
    this.error = '';
    this.baseUrl = '';
    this.attached = false;
    this.host = '127.0.0.1';
    this.port = 3080;
  }

  snapshot() {
    return {
      state: this.state,
      error: this.error,
      baseUrl: this.baseUrl,
      attached: this.attached,
      logs: this.logs.slice(-80),
    };
  }

  setState(state, extra = {}) {
    this.state = state;
    if (extra.error !== undefined) {
      this.error = extra.error;
    }
    if (extra.baseUrl !== undefined) {
      this.baseUrl = extra.baseUrl;
    }
    if (extra.attached !== undefined) {
      this.attached = extra.attached;
    }
    this.emit('state', this.snapshot());
  }

  log(line, source = 'app') {
    const text = String(line).replace(/\s+$/, '');
    if (!text) {
      return;
    }
    const entry = `[${source}] ${text}`;
    this.logs.push(entry);
    if (this.logs.length > LOG_LIMIT) {
      this.logs.splice(0, this.logs.length - LOG_LIMIT);
    }
    this.emit('log', entry);
  }

  async isReachable(baseUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1500);
      const response = await fetch(baseUrl, { signal: controller.signal });
      clearTimeout(timer);
      return response.ok;
    } catch {
      return false;
    }
  }

  buildLaunch(config, discovery = {}) {
    const host = normalizeLoopbackHost(config.host || '127.0.0.1');
    if (!host) {
      throw new Error(`桌面端只允许绑定 127.0.0.1 或 localhost，当前配置为 ${config.host}`);
    }
    const port = Number(config.port) || 3080;
    const workspace = config.workspace;
    const runtime = Object.prototype.hasOwnProperty.call(discovery, 'runtime')
      ? discovery.runtime
      : packagedRuntime();
    let nodeBin;
    if (runtime) {
      nodeBin = resolveNodeBin(config, runtime);
    } else if (Object.prototype.hasOwnProperty.call(discovery, 'nodeBin')) {
      nodeBin = discovery.nodeBin;
    } else {
      nodeBin = resolveNodeBin(config, null);
    }
    const npxBin = Object.prototype.hasOwnProperty.call(discovery, 'npxBin')
      ? discovery.npxBin
      : resolveNpx(nodeBin);
    const source = discovery.source || sourceHarnessStatus();
    const args = powerProfileArgs(host, port);

    if (source.present) {
      if (!source.installed || !source.built) {
        throw new Error(
          `已集成官方源码（vendor/deepseek-harness），但还没安装依赖或构建。请运行 npm run setup:harness`,
        );
      }
      if (!nodeBin) {
        if (runtime) {
          throw new Error('安装包随附的 Node.js 缺失或不可用。请重新安装桌面端。');
        }
        throw new Error('未找到 Node.js。请安装 Node.js 22.19+ 或 24+。');
      }
      return {
        command: nodeBin,
        args: [source.bin, ...args],
        nodeBin,
        kind: 'source',
        host,
        port,
        workspace,
      };
    }

    const dshBin = Object.prototype.hasOwnProperty.call(discovery, 'dshBin')
      ? discovery.dshBin
      : resolveDshBin(config);
    if (dshBin) {
      return {
        command: dshBin,
        args,
        nodeBin,
        kind: 'dsh',
        host,
        port,
        workspace,
      };
    }

    if (!npxBin) {
      throw new Error('未找到 Node.js / npx。请安装 Node.js 18+ 并确保 npx 在 PATH 中。');
    }

    return {
      command: npxBin,
      args: ['--yes', '@deepseek-ai/dsh', ...args],
      nodeBin,
      kind: 'npx',
      host,
      port,
      workspace,
    };
  }

  spawnEnv(config, nodeBin) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_NO_ASAR;
    if (config.apiKey) {
      env.DEEPSEEK_API_KEY = config.apiKey;
    }
    if (config.baseUrl) {
      env.DEEPSEEK_BASE_URL = config.baseUrl;
    }
    env.npm_config_update_notifier = 'false';
    env.npm_config_yes = 'true';
    const extras = [];
    if (process.env.APPDATA) {
      extras.push(path.join(process.env.APPDATA, 'npm'));
    }
    if (nodeBin) {
      extras.push(path.dirname(nodeBin));
    }
    try {
      extras.push(path.join(harnessRoot(), 'node_modules', '.bin'));
    } catch {
      // app not ready
    }
    if (extras.length) {
      env.PATH = `${extras.join(path.delimiter)}${path.delimiter}${env.PATH || ''}`;
    }
    return env;
  }

  attachOutput(child) {
    const onChunk = (chunk, source) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        this.log(line, source);
        const match = line.match(/https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i);
        if (match) {
          this.baseUrl = match[0].replace(/\/$/, '');
        }
      }
    };
    child.stdout?.on('data', (chunk) => onChunk(chunk, 'dsh'));
    child.stderr?.on('data', (chunk) => onChunk(chunk, 'dsh'));
  }

  async waitUntilReady(baseUrl, child) {
    const started = Date.now();
    while (Date.now() - started < READY_TIMEOUT_MS) {
      if (child && child.exitCode !== null) {
        throw new Error(this.error || `dsh 已退出（code ${child.exitCode}）`);
      }
      const target = this.baseUrl || baseUrl;
      if (await this.isReachable(target)) {
        this.baseUrl = target;
        return target;
      }
      await sleep(400);
    }
    throw new Error('启动超时。若本机已安装 dsh，检查端口占用；否则确认 npx 能运行 @deepseek-ai/dsh。');
  }

  async start(options = {}) {
    if (this.state === 'ready') {
      return this.baseUrl;
    }
    if (this.state === 'starting' && this.child && this.child.exitCode === null) {
      return this.baseUrl;
    }

    if (this.child) {
      const leftover = this.child.pid;
      this.log(`清理残留 dsh 进程（pid ${leftover}）`);
      this.child = null;
      killTree(leftover);
      await waitForProcessExit(leftover);
    }

    const config = loadConfig();
    if (!config.workspace) {
      throw new Error('工作区不存在：(空)');
    }
    const workspace = assertWorkspaceOutsideInstallation(config.workspace);
    fs.mkdirSync(workspace, { recursive: true });

    try {
      await ensurePackagedHarness((line) => this.log(line));
    } catch (error) {
      throw new Error(`准备运行时失败：${error.message}`);
    }

    const port = Number(options.port) || Number(config.port) || 3080;
    const launch = this.buildLaunch({ ...config, workspace, port });
    const expectedUrl = `http://${launch.host}:${launch.port}`;
    this.host = launch.host;
    this.port = launch.port;
    this.error = '';
    this.attached = false;
    this.setState('starting', { baseUrl: expectedUrl, attached: false });
    this.log(`工作区 ${workspace}`);
    this.log(`启动本机服务 ${expectedUrl}`);

    if (launch.kind === 'source') {
      this.log(`从官方源码启动 ${launch.args[0]}`);
    } else if (launch.kind === 'dsh') {
      this.log(`启动 ${launch.command}`);
    } else {
      this.log('通过 npx 启动 @deepseek-ai/dsh（首次会下载运行时）');
    }

    let child = null;
    try {
      child = spawnHarness(launch.command, launch.args, {
        cwd: workspace,
        env: this.spawnEnv(config, launch.nodeBin),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.child = child;
      this.attachOutput(child);
      writePidFile(child.pid, launch);

      child.on('error', (error) => {
        this.error = error.message;
        this.log(error.message, 'error');
        this.setState('error', { error: error.message });
      });

      child.on('exit', (code, signal) => {
        if (this.child === child) {
          this.child = null;
        }
        if (this.state === 'stopping' || this.state === 'idle') {
          this.setState('idle');
          return;
        }
        if (this.state === 'error') {
          return;
        }
        const message = `dsh 进程结束（code ${code ?? 'null'}, signal ${signal || 'none'}）`;
        this.error = message;
        this.log(message, 'error');
        this.setState('error', { error: message });
      });

      const url = await this.waitUntilReady(expectedUrl, child);
      this.setState('ready', { baseUrl: url, attached: false });
      this.log(`Web UI 就绪 ${url}`);
      return url;
    } catch (error) {
      const pid = (child || this.child)?.pid;
      this.child = null;
      clearPidFile();
      this.setState('error', { error: error.message });
      killTree(pid);
      throw error;
    }
  }

  async stop() {
    this.attached = false;
    const record = readPidFile();
    const pid = this.child?.pid
      || (isRecordedDshProcess(record, record?.host, record?.port) ? record.pid : null);
    if (pid) {
      this.setState('stopping');
      this.log(`停止 dsh（pid ${pid}）`);
      if (this.child && process.platform !== 'win32') {
        try {
          this.child.kill('SIGTERM');
        } catch {
          // ignore
        }
        await sleep(800);
      }
      killTree(pid);
      await waitForProcessExit(pid);
    }
    this.child = null;
    clearPidFile();
    if (this.state !== 'idle') {
      this.setState('idle');
    }
  }

  async restart() {
    await this.stop();
    await sleep(300);
    return this.start();
  }
}

module.exports = {
  DshManager,
  resolveNodeBin,
  resolveDshBin,
  sourceHarnessStatus,
  probePort,
  findFreePort,
  ensureOwnedPort,
};
