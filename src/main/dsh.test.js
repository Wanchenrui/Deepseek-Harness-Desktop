const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DshManager, resolveNodeBin } = require('./dsh');
const { assertWorkspaceDisjointFromInstallation } = require('./workspace-ownership');

const CONFIG = {
  host: '127.0.0.1',
  port: 3080,
  workspace: 'D:\\workspace',
};

const POWER_ARGS = [
  '--profile',
  'power',
  '--host',
  '127.0.0.1',
  '--port',
  '3080',
];

test('packaged launch pins the bundled Node and ignores stale configured paths', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-desktop-node-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configured = path.join(root, 'configured-node.exe');
  const resources = path.join(root, 'electron-install', 'resources');
  const bundled = path.join(resources, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(configured, 'configured');
  fs.writeFileSync(bundled, 'bundled');

  const runtime = { resourcesPath: resources };
  assert.equal(resolveNodeBin({ nodeBin: configured }, runtime), bundled);
  const launch = new DshManager().buildLaunch({ ...CONFIG, nodeBin: configured }, {
    runtime,
    nodeBin: configured,
    source: {
      present: true,
      installed: true,
      built: true,
      bin: 'D:\\app\\apps\\cli\\lib\\bin.js',
    },
  });
  assert.equal(launch.command, bundled);
  fs.unlinkSync(bundled);
  assert.equal(resolveNodeBin({ nodeBin: configured }, runtime), null);
  assert.throws(() => new DshManager().buildLaunch({ ...CONFIG, nodeBin: configured }, {
    runtime,
    nodeBin: configured,
    source: {
      present: true,
      installed: true,
      built: true,
      bin: 'D:\\app\\apps\\cli\\lib\\bin.js',
    },
  }), /随附的 Node\.js 缺失或不可用/);
});

test('development launch retains an explicitly configured Node', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-desktop-dev-node-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configured = path.join(root, 'node.exe');
  fs.writeFileSync(configured, 'configured');

  assert.equal(resolveNodeBin({ nodeBin: configured }, null), configured);
});

test('source launch boots only the sealed power profile', () => {
  const launch = new DshManager().buildLaunch(CONFIG, {
    nodeBin: 'C:\\Program Files\\nodejs\\node.exe',
    npxBin: 'C:\\Program Files\\nodejs\\npx.cmd',
    dshBin: 'C:\\Users\\dev\\dsh.cmd',
    source: {
      present: true,
      installed: true,
      built: true,
      bin: 'D:\\app\\apps\\cli\\lib\\bin.js',
    },
  });

  assert.equal(launch.kind, 'source');
  assert.deepEqual(launch.args, ['D:\\app\\apps\\cli\\lib\\bin.js', ...POWER_ARGS]);
  assert.equal(launch.args.includes('web'), false);
});

test('installed dsh launch boots only the sealed power profile', () => {
  const launch = new DshManager().buildLaunch(CONFIG, {
    nodeBin: 'C:\\Program Files\\nodejs\\node.exe',
    npxBin: 'C:\\Program Files\\nodejs\\npx.cmd',
    dshBin: 'C:\\Users\\dev\\dsh.cmd',
    source: { present: false },
  });

  assert.equal(launch.kind, 'dsh');
  assert.deepEqual(launch.args, POWER_ARGS);
  assert.equal(launch.args.includes('web'), false);
});

test('npx launch boots only the sealed power profile', () => {
  const launch = new DshManager().buildLaunch(CONFIG, {
    nodeBin: 'C:\\Program Files\\nodejs\\node.exe',
    npxBin: 'C:\\Program Files\\nodejs\\npx.cmd',
    dshBin: null,
    source: { present: false },
  });

  assert.equal(launch.kind, 'npx');
  assert.deepEqual(launch.args, ['--yes', '@deepseek-ai/dsh', ...POWER_ARGS]);
  assert.equal(launch.args.includes('web'), false);
});

test('workspace rejects equal and bidirectionally nested installation roots but allows a sibling', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-desktop-workspace-'));
  const installation = path.join(root, 'installation');
  const nestedWorkspace = path.join(installation, 'workspace');
  const siblingWorkspace = path.join(root, 'workspace');
  const futureRuntime = path.join(installation, 'future-runtime');
  const futureSiblingWorkspace = path.join(root, 'future-workspace');
  fs.mkdirSync(nestedWorkspace, { recursive: true });
  fs.mkdirSync(siblingWorkspace);

  assert.throws(() => assertWorkspaceDisjointFromInstallation(installation, [installation]), /重叠/);
  assert.throws(() => assertWorkspaceDisjointFromInstallation(root, [installation]), /重叠/);
  assert.throws(() => assertWorkspaceDisjointFromInstallation(nestedWorkspace, [installation]), /重叠/);
  assert.throws(() => assertWorkspaceDisjointFromInstallation(root, [futureRuntime]), /重叠/);
  assert.doesNotThrow(() => assertWorkspaceDisjointFromInstallation(siblingWorkspace, [installation]));
  assert.doesNotThrow(() => assertWorkspaceDisjointFromInstallation(futureSiblingWorkspace, [installation]));
  assert.equal(fs.existsSync(futureRuntime), false);
  assert.equal(fs.existsSync(futureSiblingWorkspace), false);
});

test('workspace ownership comparison resolves a junction or symlink target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-desktop-workspace-link-'));
  const installation = path.join(root, 'installation');
  const alias = path.join(root, 'workspace-alias');
  fs.mkdirSync(installation);
  fs.symlinkSync(installation, alias, process.platform === 'win32' ? 'junction' : 'dir');

  assert.throws(() => assertWorkspaceDisjointFromInstallation(alias, [installation]), /重叠/);
});
