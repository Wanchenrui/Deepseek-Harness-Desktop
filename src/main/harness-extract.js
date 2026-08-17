const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const {
  assertRuntimeInventory,
  assertRuntimeRelease,
  readRuntimeRelease,
  runtimeRelease,
} = require('../shared/runtime-inventory');

const COMPLETION_FILE = '.dsh-runtime-complete.json';
const COMPLETION_SCHEMA_VERSION = 1;
const TAR_TIMEOUT_MS = 300_000;
const TAR_KILL_GRACE_MS = 5_000;
const MAX_RUNTIME_ENTRIES = 200_000;
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

function looseHarnessRoot() {
  return path.join(process.resourcesPath, 'vendor', 'deepseek-harness');
}

function harnessArchivePath() {
  return path.join(process.resourcesPath, 'vendor', 'deepseek-harness.tar');
}

function extractedHarnessRoot() {
  return path.join(app.getPath('userData'), 'runtime', app.getVersion());
}

function completionMarkerText(version, releaseId) {
  const release = runtimeRelease(version, releaseId);
  return `${JSON.stringify({
    schemaVersion: COMPLETION_SCHEMA_VERSION,
    appVersion: release.appVersion,
    releaseId: release.releaseId,
    runtime: 'deepseek-harness-power-desktop',
  })}\n`;
}

function isWithin(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function ordinaryStat(target, type) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink()) {
    return null;
  }
  if (type === 'directory' && !stat.isDirectory()) {
    return null;
  }
  if (type === 'file' && (!stat.isFile() || stat.size <= 0)) {
    return null;
  }
  return stat;
}

function ordinaryRuntimeFile(target) {
  try {
    const stat = fs.lstatSync(target);
    return !stat.isSymbolicLink() && stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

function pathEntryExists(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function runtimeVersion(value) {
  const version = String(value);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(version)) {
    throw new Error(`应用版本不能安全用作运行时目录名：${version}`);
  }
  return version;
}

function assertLinkFreeRuntime(root) {
  if (!ordinaryStat(root, 'directory')) {
    throw new Error(`运行时根目录不是普通目录：${root}`);
  }
  const pending = [root];
  let entries = 0;
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      entries += 1;
      if (entries > MAX_RUNTIME_ENTRIES) {
        throw new Error(`运行时条目超过安全上限 ${MAX_RUNTIME_ENTRIES}`);
      }
      const target = path.join(current, entry.name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        throw new Error(`运行时包含符号链接、junction 或重解析点：${target}`);
      }
      if (stat.isDirectory()) {
        pending.push(target);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error(`运行时包含不支持的文件类型：${target}`);
      }
    }
  }
}

function readPackageManifest(packageRoot) {
  const manifestPath = path.join(packageRoot, 'package.json');
  if (!ordinaryStat(manifestPath, 'file')) {
    throw new Error(`运行时依赖缺少普通 package.json：${packageRoot}`);
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error('manifest 不是对象');
    }
    return manifest;
  } catch (error) {
    throw new Error(`运行时依赖 package.json 无效：${manifestPath}（${error.message}）`);
  }
}

function resolveInstalledPackage(runtimeRoot, fromPackage, dependencyName) {
  if (!PACKAGE_NAME_RE.test(dependencyName)) {
    throw new Error(`运行时依赖名称无效：${dependencyName}`);
  }
  const parts = dependencyName.split('/');
  let current = path.resolve(fromPackage);
  const boundary = path.resolve(runtimeRoot);
  while (isWithin(boundary, current)) {
    const candidate = path.join(current, 'node_modules', ...parts);
    if (ordinaryStat(candidate, 'directory')) {
      return candidate;
    }
    if (current === boundary) {
      break;
    }
    current = path.dirname(current);
  }
  return null;
}

function assertPackageEntrypoint(packageRoot, entrypoint, label = '入口', allowEmpty = true) {
  const target = path.resolve(packageRoot, entrypoint);
  if (!isWithin(packageRoot, target)) {
    throw new Error(`运行时依赖${label}缺失或越界：${path.join(packageRoot, entrypoint)}`);
  }
  const accepts = (candidate) => {
    const stat = ordinaryRuntimeFile(candidate);
    return stat !== null && (allowEmpty || stat.size > 0);
  };
  if (accepts(target)) return;
  for (const extension of ['.js', '.json', '.node']) {
    if (accepts(`${target}${extension}`)) return;
  }
  const directory = ordinaryStat(target, 'directory');
  if (directory) {
    for (const index of ['index.js', 'index.json', 'index.node']) {
      if (accepts(path.join(target, index))) return;
    }
    const nestedManifest = path.join(target, 'package.json');
    if (ordinaryStat(nestedManifest, 'file')) {
      try {
        const nested = JSON.parse(fs.readFileSync(nestedManifest, 'utf8'));
        if (typeof nested.main === 'string' && nested.main !== entrypoint) {
          const nestedTarget = path.resolve(target, nested.main);
          if (isWithin(target, nestedTarget)) {
            if (accepts(nestedTarget)) return;
            for (const extension of ['.js', '.json', '.node']) {
              if (accepts(`${nestedTarget}${extension}`)) return;
            }
          }
        }
      } catch {
        // 下方统一报告入口不可解析。
      }
    }
    if (entrypoint.endsWith('/') && fs.readdirSync(target).length > 0) return;
  }
  throw new Error(`运行时依赖${label}缺失或越界：${path.join(packageRoot, entrypoint)}`);
}

const ACTIVE_NODE_EXPORT_CONDITIONS = new Set(['default', 'node', 'node-addons', 'import', 'require']);

function collectRuntimeExports(value, condition = '') {
  if (typeof value === 'string') {
    if (value.includes('*')) return [];
    return value.startsWith('./') ? [value] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => collectRuntimeExports(entry, condition));
  }
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, entry]) => {
    if (key === '.' || key.startsWith('./')) return collectRuntimeExports(entry, '');
    if (!ACTIVE_NODE_EXPORT_CONDITIONS.has(key)) return [];
    return collectRuntimeExports(entry, key);
  });
}

function assertManifestEntrypoints(packageRoot, manifest) {
  const entrypoints = [];
  if (typeof manifest.main === 'string' && manifest.main.trim() !== '') entrypoints.push(manifest.main);
  if (typeof manifest.module === 'string' && manifest.module.trim() !== '') entrypoints.push(manifest.module);
  if (typeof manifest.bin === 'string' && manifest.bin.trim() !== '') entrypoints.push(manifest.bin);
  if (manifest.bin && typeof manifest.bin === 'object' && !Array.isArray(manifest.bin)) {
    entrypoints.push(...Object.values(manifest.bin).filter((value) => (
      typeof value === 'string' && value.trim() !== ''
    )));
  }
  entrypoints.push(...collectRuntimeExports(manifest.exports));
  for (const entrypoint of new Set(entrypoints)) {
    assertPackageEntrypoint(packageRoot, entrypoint);
  }
  const patch = manifest.dsh?.bundle?.patch;
  if (patch !== undefined) {
    if (typeof patch !== 'string' || !patch.startsWith('./') || patch.includes('*')) {
      throw new Error(`运行时依赖 bundle patch 声明无效：${manifest.name || packageRoot}`);
    }
    assertPackageEntrypoint(packageRoot, patch, ' bundle patch ', false);
  }
}

function requiredRipgrepPlatform() {
  if (!['win32', 'darwin', 'linux'].includes(process.platform)) return null;
  const packageName = `@vscode/ripgrep-${process.platform}-${process.arch}`;
  const executable = process.platform === 'win32' ? 'rg.exe' : 'rg';
  return { executable, packageName };
}

function assertPlatformOptionals(runtimeRoot, packageRoot, manifest, queue) {
  if (manifest.name !== '@vscode/ripgrep') return;
  const required = requiredRipgrepPlatform();
  if (!required || manifest.optionalDependencies?.[required.packageName] === undefined) {
    throw new Error(`当前平台没有受支持的 ripgrep 运行包：${process.platform}-${process.arch}`);
  }
  const installed = resolveInstalledPackage(runtimeRoot, packageRoot, required.packageName);
  if (!installed) {
    throw new Error(`运行时缺少当前平台 ripgrep 包 ${required.packageName}`);
  }
  const binary = path.join(installed, 'bin', required.executable);
  if (!ordinaryStat(binary, 'file')) {
    throw new Error(`运行时缺少当前平台 ripgrep 可执行文件：${binary}`);
  }
  queue.push(installed);
}

function assertProductionClosure(runtimeRoot) {
  const cliRoot = path.join(runtimeRoot, 'apps', 'cli');
  const cliManifest = readPackageManifest(cliRoot);
  if (cliManifest.name !== '@deepseek-ai/dsh') {
    throw new Error(`运行时 CLI manifest 名称无效：${cliManifest.name || '(empty)'}`);
  }
  const queue = [cliRoot];
  const visited = new Set();
  while (queue.length) {
    const packageRoot = queue.shift();
    const key = path.resolve(packageRoot).toLowerCase();
    if (visited.has(key)) {
      continue;
    }
    visited.add(key);
    const manifest = readPackageManifest(packageRoot);
    assertManifestEntrypoints(packageRoot, manifest);
    assertPlatformOptionals(runtimeRoot, packageRoot, manifest, queue);
    const required = {
      ...(manifest.dependencies || {}),
      ...Object.fromEntries(Object.entries(manifest.peerDependencies || {}).filter(([name]) => (
        manifest.peerDependenciesMeta?.[name]?.optional !== true
      ))),
    };
    for (const dependencyName of Object.keys(required)) {
      const installed = resolveInstalledPackage(runtimeRoot, packageRoot, dependencyName);
      if (!installed) {
        throw new Error(`运行时生产闭包缺少依赖 ${dependencyName}（来自 ${manifest.name || packageRoot}）`);
      }
      queue.push(installed);
    }
  }
  if (visited.size < 2) {
    throw new Error('运行时生产闭包没有物化 CLI 依赖');
  }
}

function assertRuntimeStructure(root, options = {}) {
  if (options.scanLinks === false) {
    if (!ordinaryStat(root, 'directory')) {
      throw new Error(`运行时根目录不是普通目录：${root}`);
    }
  } else {
    assertLinkFreeRuntime(root);
  }
  const requiredFiles = [
    path.join(root, 'apps', 'cli', 'lib', 'bin.js'),
    path.join(root, 'apps', 'cli', 'package.json'),
    path.join(root, 'apps', 'cli', 'config', 'power-root.cordis.yml'),
    path.join(root, 'apps', 'cli', 'config', 'agent-presets', 'power-review', 'preset.yml'),
    path.join(root, 'apps', 'cli', 'config', 'agent-presets', 'power-review', 'agent.cordis.yml'),
    path.join(root, 'apps', 'cli', 'config', 'agent-presets', 'power-fix', 'preset.yml'),
    path.join(root, 'apps', 'cli', 'config', 'agent-presets', 'power-fix', 'agent.cordis.yml'),
    path.join(root, 'apps', 'web', 'dist', 'index.html'),
    path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'index.html'),
  ];
  for (const target of requiredFiles) {
    if (!ordinaryStat(target, 'file')) {
      throw new Error(`运行时解压不完整，缺少普通文件：${target}`);
    }
  }
  const nodeModules = path.join(root, 'node_modules');
  if (!ordinaryStat(nodeModules, 'directory')) {
    throw new Error(`运行时解压不完整，缺少普通目录：${nodeModules}`);
  }
  assertProductionClosure(root);
  if (options.requireInventory !== false) {
    assertRuntimeInventory(root);
  }
  if (options.requireRelease !== false) {
    if (options.expectedRelease) assertRuntimeRelease(root, options.expectedRelease);
    else readRuntimeRelease(root);
  }
}

function assertCompletionMarker(root, version, releaseId) {
  const marker = path.join(root, COMPLETION_FILE);
  if (!ordinaryStat(marker, 'file')) {
    throw new Error(`运行时没有完成标记：${marker}`);
  }
  const actual = fs.readFileSync(marker, 'utf8');
  const expected = completionMarkerText(version, releaseId);
  if (actual !== expected) {
    throw new Error('运行时完成标记与当前应用版本不匹配');
  }
}

function hasRuntimeStructure(root) {
  try {
    assertRuntimeStructure(root, { requireInventory: false, requireRelease: false });
    return true;
  } catch {
    return false;
  }
}

function packagedRuntimeRelease() {
  return readRuntimeRelease(process.resourcesPath);
}

function hasBuiltHarness(root, version = app.getVersion(), release = null) {
  try {
    const selectedRelease = release ?? packagedRuntimeRelease();
    if (selectedRelease.appVersion !== String(version)) return false;
    const expected = runtimeRelease(version, selectedRelease.releaseId);
    assertCompletionMarker(root, version, expected.releaseId);
    // 完成标记只会在一次全树无链接校验后写入；热路径仍逐项复核闭包与入口。
    assertRuntimeStructure(root, { scanLinks: false, expectedRelease: expected });
    return true;
  } catch {
    return false;
  }
}

function packagedHarnessRoot() {
  const extracted = extractedHarnessRoot();
  const release = packagedRuntimeRelease();
  if (hasBuiltHarness(extracted, app.getVersion(), release)) {
    return extracted;
  }
  const loose = looseHarnessRoot();
  if (hasRuntimeStructure(loose)) {
    return loose;
  }
  return extracted;
}

function terminateTar(child, spawnProcess = spawn) {
  if (!child || child.exitCode !== null) {
    return;
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // 继续尝试平台级的进程树终止。
  }
  if (!child.pid) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      const killer = spawnProcess('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {});
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    // 超时错误仍会返回；不递归清理可能仍被占用的目录。
  }
}

function runTar(args, options = {}) {
  const timeoutMs = options.timeoutMs ?? TAR_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? TAR_KILL_GRACE_MS;
  const spawnProcess = options.spawnProcess || spawn;
  return new Promise((resolve, reject) => {
    const child = spawnProcess('tar', args, {
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killTimer = null;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      if (error) reject(error);
      else resolve();
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      terminateTar(child, spawnProcess);
      killTimer = setTimeout(() => {
        finish(new Error(`tar 解压超时（${timeoutMs} ms），已请求终止进程树`));
      }, killGraceMs);
    }, timeoutMs);
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 64 * 1024) {
        stderr += chunk.toString('utf8').slice(0, (64 * 1024) - stderr.length);
      }
    });
    child.on('error', (error) => finish(error));
    child.on('exit', (code, signal) => {
      if (timedOut) {
        finish(new Error(`tar 解压超时（${timeoutMs} ms），进程已退出${signal ? `（${signal}）` : ''}`));
        return;
      }
      if (code === 0) {
        finish();
        return;
      }
      finish(new Error(stderr.trim() || `tar 退出码 ${code}`));
    });
  });
}

function writeCompletionMarker(root, version, releaseId) {
  const marker = path.join(root, COMPLETION_FILE);
  const fd = fs.openSync(marker, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, completionMarkerText(version, releaseId), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function uniqueSibling(parent, base, purpose) {
  return path.join(parent, `.${base}.${purpose}-${process.pid}-${randomUUID()}`);
}

function publishRuntime(temp, dest, version, release) {
  const parent = path.dirname(dest);
  const base = path.basename(dest);
  if (pathEntryExists(dest)) {
    if (hasBuiltHarness(dest, version, release)) {
      return false;
    }
    const quarantine = uniqueSibling(parent, base, 'incomplete');
    try {
      // rename 只移动目录项，不遍历旧目录或其重解析点；残余留待人工诊断。
      fs.renameSync(dest, quarantine);
    } catch (error) {
      if (hasBuiltHarness(dest, version, release)) {
        return false;
      }
      throw new Error(`无法隔离不完整运行时：${error.message}`);
    }
  }
  try {
    fs.renameSync(temp, dest);
    return true;
  } catch (error) {
    if (hasBuiltHarness(dest, version, release)) {
      return false;
    }
    throw new Error(`无法原子发布运行时：${error.message}`);
  }
}

function extractionContext(overrides = {}) {
  const version = runtimeVersion(overrides.version ?? app.getVersion());
  const userData = overrides.userData ?? app.getPath('userData');
  const release = overrides.release ?? packagedRuntimeRelease();
  if (release.appVersion !== version) {
    throw new Error(`运行时发布版本 ${release.appVersion} 与应用版本 ${version} 不一致`);
  }
  return {
    archive: overrides.archive ?? harnessArchivePath(),
    extractArchive: overrides.extractArchive || ((archive, temp) => (
      runTar(['-xf', archive, '-C', temp], overrides.tarOptions)
    )),
    isPackaged: overrides.isPackaged ?? app.isPackaged,
    loose: overrides.loose ?? looseHarnessRoot(),
    parent: path.join(userData, 'runtime'),
    release,
    version,
  };
}

async function ensurePackagedHarness(log = () => {}, overrides = {}) {
  const context = extractionContext(overrides);
  if (!context.isPackaged) {
    return null;
  }
  const dest = path.join(context.parent, context.version);
  if (hasBuiltHarness(dest, context.version, context.release)) {
    return dest;
  }
  if (hasRuntimeStructure(context.loose)) {
    return context.loose;
  }
  if (!ordinaryStat(context.archive, 'file')) {
    throw new Error('安装包缺少运行时归档 deepseek-harness.tar');
  }
  fs.mkdirSync(context.parent, { recursive: true });
  if (!ordinaryStat(context.parent, 'directory')) {
    throw new Error(`运行时父目录不是普通目录：${context.parent}`);
  }
  const prefix = `.${context.version.replace(/[^a-zA-Z0-9._-]/g, '_')}.extracting-`;
  const temp = fs.mkdtempSync(path.join(context.parent, prefix));
  log('正在解压运行时（仅首次，之后会变快）…');
  try {
    await context.extractArchive(context.archive, temp);
    if (pathEntryExists(path.join(temp, COMPLETION_FILE))) {
      throw new Error('运行时归档不得预置发布完成标记');
    }
    assertRuntimeStructure(temp, { expectedRelease: context.release });
    writeCompletionMarker(temp, context.version, context.release.releaseId);
    assertCompletionMarker(temp, context.version, context.release.releaseId);
    publishRuntime(temp, dest, context.version, context.release);
  } catch (error) {
    // 不递归删除可能被并发替换的目录；唯一临时目录不会阻塞下次恢复。
    throw new Error(`${error.message}；不完整临时目录保留在 ${temp}`);
  }
  if (!hasBuiltHarness(dest, context.version, context.release)) {
    throw new Error('运行时原子发布后校验失败，请重新安装');
  }
  log(`运行时已解压到 ${dest}`);
  return dest;
}

module.exports = {
  COMPLETION_FILE,
  assertCompletionMarker,
  assertRuntimeStructure,
  completionMarkerText,
  ensurePackagedHarness,
  extractedHarnessRoot,
  harnessArchivePath,
  hasBuiltHarness,
  hasRuntimeStructure,
  packagedHarnessRoot,
  publishRuntime,
  runTar,
};
