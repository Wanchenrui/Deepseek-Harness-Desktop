const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');

const {
  COMPLETION_FILE,
  assertRuntimeStructure,
  completionMarkerText,
  ensurePackagedHarness,
  hasBuiltHarness,
  runTar,
} = require('./harness-extract');
const {
  runtimeRelease,
  writeRuntimeInventory,
  writeRuntimeRelease,
} = require('../shared/runtime-inventory');

const RELEASE = runtimeRelease('1.2.3', 'fixture-release-0001');

function makeTemp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-extract-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(target, content = 'fixture') {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function makeRuntime(root) {
  const ripgrepPlatform = `@vscode/ripgrep-${process.platform}-${process.arch}`;
  const ripgrepExecutable = process.platform === 'win32' ? 'rg.exe' : 'rg';
  write(path.join(root, 'apps', 'cli', 'lib', 'bin.js'), 'console.log("dsh");\n');
  write(path.join(root, 'apps', 'cli', 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh',
    version: '1.0.0',
    bin: { dsh: 'lib/bin.js' },
    dependencies: { runtime: '1.0.0' },
  }));
  write(path.join(root, 'apps', 'cli', 'config', 'power-root.cordis.yml'), 'plugins: []\n');
  for (const preset of ['power-review', 'power-fix']) {
    write(path.join(root, 'apps', 'cli', 'config', 'agent-presets', preset, 'preset.yml'), `id: ${preset}\n`);
    write(path.join(root, 'apps', 'cli', 'config', 'agent-presets', preset, 'agent.cordis.yml'), 'plugins: []\n');
  }
  write(path.join(root, 'apps', 'web', 'dist', 'index.html'), '<main>power</main>');
  write(
    path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'index.html'),
    '<main>deployed power</main>',
  );
  write(path.join(root, 'node_modules', 'runtime', 'package.json'), JSON.stringify({
    name: 'runtime',
    version: '1.0.0',
    main: './lib',
    exports: {
      '.': { default: './libesm/' },
      './noop': {
        'standard-schema-spec': './src/index.ts',
        default: './empty.js',
      },
      './startup': {
        types: './types/startup.d.ts',
        default: './startup.js',
      },
    },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    dependencies: { 'empty-types': '1.0.0', '@vscode/ripgrep': '1.0.0' },
  }));
  write(path.join(root, 'node_modules', 'runtime', 'lib', 'index.js'), 'module.exports = true;\n');
  write(path.join(root, 'node_modules', 'runtime', 'libesm', 'module.js'), 'export default true;\n');
  write(path.join(root, 'node_modules', 'runtime', 'empty.js'), '');
  write(path.join(root, 'node_modules', 'runtime', 'startup.js'), 'module.exports = true;\n');
  write(path.join(root, 'node_modules', 'runtime', 'cordis.patch.yml'), 'plugins: []\n');
  write(path.join(root, 'node_modules', 'runtime', 'types', 'startup.d.ts'), 'export {};\n');
  write(path.join(root, 'node_modules', 'empty-types', 'package.json'), JSON.stringify({
    name: 'empty-types',
    version: '1.0.0',
    main: '',
  }));
  write(path.join(root, 'node_modules', '@vscode', 'ripgrep', 'package.json'), JSON.stringify({
    name: '@vscode/ripgrep',
    version: '1.0.0',
    main: './lib/index.js',
    optionalDependencies: { [ripgrepPlatform]: '1.0.0' },
  }));
  write(path.join(root, 'node_modules', '@vscode', 'ripgrep', 'lib', 'index.js'), 'module.exports = true;\n');
  write(path.join(root, 'node_modules', ...ripgrepPlatform.split('/'), 'package.json'), JSON.stringify({
    name: ripgrepPlatform,
    version: '1.0.0',
  }));
  write(path.join(root, 'node_modules', ...ripgrepPlatform.split('/'), 'bin', ripgrepExecutable), 'rg fixture');
  write(path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets', 'index.js'), 'app();\n');
  write(path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets', 'index.css'), 'body{}\n');
  writeRuntimeRelease(root, RELEASE);
  writeRuntimeInventory(root);
}

function options(root, extractArchive) {
  const archive = path.join(root, 'resources', 'deepseek-harness.tar');
  write(archive, 'test archive');
  return {
    archive,
    extractArchive,
    isPackaged: true,
    loose: path.join(root, 'missing-loose-runtime'),
    userData: path.join(root, 'user-data'),
    release: RELEASE,
    version: '1.2.3',
  };
}

test('a published runtime requires the exact version marker and complete dependency closure', (t) => {
  const root = makeTemp(t);
  makeRuntime(root);

  assert.doesNotThrow(() => assertRuntimeStructure(root));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);

  write(path.join(root, COMPLETION_FILE), completionMarkerText('1.2.2', RELEASE.releaseId));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);
  fs.writeFileSync(path.join(root, COMPLETION_FILE), completionMarkerText('1.2.3', RELEASE.releaseId));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), true);
  assert.equal(hasBuiltHarness(root, '1.2.3', runtimeRelease('1.2.3', 'fixture-release-0002')), false);

  fs.rmSync(path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'index.html'));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);
  write(
    path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'index.html'),
    '<main>deployed power</main>',
  );

  fs.rmSync(path.join(root, 'apps', 'cli', 'config', 'power-root.cordis.yml'));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);
  write(path.join(root, 'apps', 'cli', 'config', 'power-root.cordis.yml'), 'plugins: []\n');

  fs.rmSync(path.join(root, 'node_modules', 'runtime', 'cordis.patch.yml'));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);
  write(path.join(root, 'node_modules', 'runtime', 'cordis.patch.yml'), 'plugins: []\n');

  fs.rmSync(path.join(root, 'node_modules', 'runtime', 'startup.js'));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);
  write(path.join(root, 'node_modules', 'runtime', 'startup.js'), 'module.exports = true;\n');

  fs.rmSync(path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets', 'index.js'));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);
  write(path.join(root, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets', 'index.js'), 'app();\n');

  fs.rmSync(path.join(root, 'node_modules', 'runtime', 'lib', 'index.js'));
  assert.equal(hasBuiltHarness(root, '1.2.3', RELEASE), false);
});

test('an app version cannot escape the runtime parent', async (t) => {
  const root = makeTemp(t);
  const base = options(root, async (_archive, temp) => makeRuntime(temp));
  await assert.rejects(
    () => ensurePackagedHarness(() => {}, { ...base, version: '..\\outside' }),
    /应用版本不能安全用作运行时目录名/,
  );
  assert.equal(fs.existsSync(path.join(root, 'user-data', 'outside')), false);
});

test('extracts to a unique sibling, marks it complete, and atomically replaces an incomplete final directory', async (t) => {
  const root = makeTemp(t);
  const final = path.join(root, 'user-data', 'runtime', '1.2.3');
  write(path.join(final, 'partial.txt'), 'old partial extraction');

  const result = await ensurePackagedHarness(() => {}, options(root, async (_archive, temp) => {
    assert.equal(path.dirname(temp), path.dirname(final));
    assert.match(path.basename(temp), /^\.1\.2\.3\.extracting-/);
    makeRuntime(temp);
  }));

  assert.equal(result, final);
  assert.equal(hasBuiltHarness(final, '1.2.3', RELEASE), true);
  assert.equal(
    fs.readFileSync(path.join(final, COMPLETION_FILE), 'utf8'),
    completionMarkerText('1.2.3', RELEASE.releaseId),
  );
  const quarantined = fs.readdirSync(path.dirname(final))
    .filter((name) => /^\.1\.2\.3\.incomplete-/.test(name));
  assert.equal(quarantined.length, 1);
  assert.equal(
    fs.readFileSync(path.join(path.dirname(final), quarantined[0], 'partial.txt'), 'utf8'),
    'old partial extraction',
  );
});

test('disk-full and truncated attempts leave diagnosable residues but never publish half a runtime', async (t) => {
  const root = makeTemp(t);
  const base = options(root, async (_archive, temp) => {
    write(path.join(temp, 'partial.txt'), 'disk full partial');
    const error = new Error('no space left on device');
    error.code = 'ENOSPC';
    throw error;
  });
  const final = path.join(base.userData, 'runtime', base.version);

  await assert.rejects(() => ensurePackagedHarness(() => {}, base), /no space left on device.*临时目录保留/);
  assert.equal(fs.existsSync(final), false);

  const truncated = {
    ...base,
    extractArchive: async (_archive, temp) => {
      makeRuntime(temp);
      fs.rmSync(path.join(temp, 'apps', 'web', 'dist', 'index.html'));
    },
  };
  await assert.rejects(() => ensurePackagedHarness(() => {}, truncated), /运行时解压不完整.*临时目录保留/);
  assert.equal(fs.existsSync(final), false);

  const recovered = {
    ...base,
    extractArchive: async (_archive, temp) => makeRuntime(temp),
  };
  assert.equal(await ensurePackagedHarness(() => {}, recovered), final);
  assert.equal(hasBuiltHarness(final, base.version, RELEASE), true);
  const residues = fs.readdirSync(path.dirname(final))
    .filter((name) => /^\.1\.2\.3\.extracting-/.test(name));
  assert.equal(residues.length, 2);
});

test('an incomplete junction is moved aside without following or deleting its target', async (t) => {
  const root = makeTemp(t);
  const base = options(root, async (_archive, temp) => makeRuntime(temp));
  const final = path.join(base.userData, 'runtime', base.version);
  const external = path.join(root, 'external-runtime');
  write(path.join(external, 'sentinel.txt'), 'do not delete');
  fs.mkdirSync(path.dirname(final), { recursive: true });
  try {
    fs.symlinkSync(external, final, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Windows junction privilege is unavailable');
      return;
    }
    throw error;
  }

  assert.equal(await ensurePackagedHarness(() => {}, base), final);
  assert.equal(hasBuiltHarness(final, base.version, RELEASE), true);
  assert.equal(fs.readFileSync(path.join(external, 'sentinel.txt'), 'utf8'), 'do not delete');
  const quarantined = fs.readdirSync(path.dirname(final))
    .map((name) => path.join(path.dirname(final), name))
    .find((target) => path.basename(target).startsWith('.1.2.3.incomplete-'));
  assert.ok(quarantined);
  assert.equal(fs.lstatSync(quarantined).isSymbolicLink(), true);
});

test('runTar has a finite deadline and requests process-tree termination', async () => {
  class FakeChild extends EventEmitter {
    constructor(pid) {
      super();
      this.pid = pid;
      this.exitCode = null;
      this.stderr = new PassThrough();
      this.killed = false;
    }

    kill() {
      this.killed = true;
      setImmediate(() => {
        this.exitCode = 137;
        this.emit('exit', null, 'SIGKILL');
      });
      return true;
    }
  }

  const tar = new FakeChild(4242);
  const treeKill = new FakeChild(4243);
  const commands = [];
  const spawnProcess = (command, args) => {
    commands.push([command, args]);
    return command === 'tar' ? tar : treeKill;
  };

  await assert.rejects(
    () => runTar(['-xf', 'archive'], { timeoutMs: 10, killGraceMs: 100, spawnProcess }),
    /tar 解压超时.*进程已退出/,
  );
  assert.equal(tar.killed, true);
  if (process.platform === 'win32') {
    assert.deepEqual(commands[1], ['taskkill.exe', ['/PID', '4242', '/T', '/F']]);
  }
});
