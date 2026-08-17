const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const {
  assembleFromDeploy,
  assertDeployProvenance,
  assertFreshRuntimeDestination,
  assertHoistedDeploy,
  assertNoExternalDeployOverride,
  captureDeployInputs,
  collectFiles,
  createOwnedDeployHandle,
  removeOwnedDeploy,
  sealOwnedDeployHandle,
  verifyRuntimeClosure,
} = require('./after-pack');

function makeTemp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-after-pack-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(target, content = '') {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function makeDeployFixture(root, dependencies = { runtime: '1.0.0' }) {
  const deployDir = path.join(root, 'deploy');
  const nodeModules = path.join(deployDir, 'node_modules');
  const ignoredBuild = '@deepseek-ai/reviewed@file:///fixture/reviewed';
  write(path.join(nodeModules, '.modules.yaml'), JSON.stringify({
    ignoredBuilds: [ignoredBuild],
    included: {
      dependencies: true,
      devDependencies: false,
      optionalDependencies: true,
    },
    nodeLinker: 'hoisted',
    pendingBuilds: [],
  }));
  write(path.join(nodeModules, '.pnpm', 'lock.yaml'), 'lockfileVersion: 9\n');
  for (const name of Object.keys(dependencies)) {
    write(
      path.join(nodeModules, ...name.split('/'), 'package.json'),
      JSON.stringify({ name, version: '1.0.0' }),
    );
  }
  const manifest = path.join(root, 'runtime-package.json');
  write(manifest, JSON.stringify({ dependencies }));
  return { deployDir, ignoredBuild, manifest, nodeModules };
}

function removeTestLink(target) {
  try {
    fs.unlinkSync(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

test('runtime closure verifier runs directly with the supported Node without pnpm install', (t) => {
  const projectDir = makeTemp(t);
  const vendorDir = path.join(projectDir, 'vendor', 'deepseek-harness');
  const runtimeManifest = path.join(
    vendorDir,
    'apps',
    'power-desktop-runtime',
    'package.json',
  );
  const verifier = path.join(vendorDir, 'scripts', 'verify-runtime-closure.ts');
  const marker = path.join(vendorDir, 'closure-called.json');
  write(runtimeManifest, JSON.stringify({ dependencies: {} }));
  write(path.join(vendorDir, 'package.json'), JSON.stringify({ type: 'module' }));
  write(verifier, [
    "import { writeFileSync } from 'node:fs'",
    "import { fileURLToPath } from 'node:url'",
    "writeFileSync(fileURLToPath(new URL('../closure-called.json', import.meta.url)), JSON.stringify(process.argv.slice(2)))",
    '',
  ].join('\n'));

  verifyRuntimeClosure(projectDir);

  assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), [
    '--manifest',
    runtimeManifest,
  ]);
  assert.equal(fs.existsSync(path.join(projectDir, 'node_modules', 'pnpm')), false);
});

function makeProvenanceFixture(t) {
  const projectDir = makeTemp(t);
  const vendorDir = path.join(projectDir, 'vendor', 'deepseek-harness');
  const cliDir = path.join(vendorDir, 'apps', 'cli');
  const runtimeManifest = path.join(
    vendorDir,
    'apps',
    'power-desktop-runtime',
    'package.json',
  );
  const dependencies = {
    '@deepseek-ai/dsh': 'workspace:*',
    runtime: '1.0.0',
  };
  const webPackage = JSON.stringify({
    exports: { './dist/*': './dist/*' },
    files: ['dist', '!dist/**/*.map'],
    name: '@deepseek-ai/dsh-web-frontend',
  });
  write(runtimeManifest, JSON.stringify({ dependencies }));
  write(path.join(vendorDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\ncurrent: true\n');
  write(path.join(cliDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh' }));
  write(path.join(cliDir, 'lib', 'bin.js'), 'current cli build');
  write(path.join(cliDir, 'lib', 'tsconfig.tsbuildinfo'), 'build-only metadata');
  write(path.join(cliDir, 'lib', 'types', 'bin.js'), 'build-only declaration emit');
  write(path.join(cliDir, 'config', 'power.yaml'), 'profile: power\n');
  write(path.join(vendorDir, 'apps', 'web', 'package.json'), webPackage);
  write(path.join(vendorDir, 'apps', 'web', 'dist', 'index.html'), '<main>current web build</main>');
  write(path.join(vendorDir, 'apps', 'web', 'dist', 'assets', 'index.js'), 'current web asset');
  write(path.join(vendorDir, 'apps', 'web', 'dist', 'assets', 'index.js.map'), 'build-only source map');

  const snapshot = captureDeployInputs(projectDir);
  const deployDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  t.after(() => {
    if (!fs.existsSync(deployDir)) return;
    const stat = fs.lstatSync(deployDir);
    if (stat.isSymbolicLink()) {
      removeTestLink(deployDir);
      return;
    }
    fs.rmSync(deployDir, { recursive: true, force: true });
  });

  const nodeModules = path.join(deployDir, 'node_modules');
  const localPackage = path.join(vendorDir, 'packages', 'subprocess', 'subprocess-local');
  write(path.join(nodeModules, '.modules.yaml'), JSON.stringify({
    ignoredBuilds: [
      `@deepseek-ai/dsh-subprocess-local@${pathToFileURL(localPackage).href}`,
    ],
    included: {
      dependencies: true,
      devDependencies: false,
      optionalDependencies: true,
    },
    nodeLinker: 'hoisted',
    pendingBuilds: [],
  }));
  write(path.join(nodeModules, '.pnpm', 'lock.yaml'), 'lockfileVersion: 9\n');
  write(
    path.join(nodeModules, '@deepseek-ai', 'dsh', 'package.json'),
    fs.readFileSync(path.join(cliDir, 'package.json')),
  );
  write(
    path.join(nodeModules, '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    fs.readFileSync(path.join(cliDir, 'lib', 'bin.js')),
  );
  write(
    path.join(nodeModules, '@deepseek-ai', 'dsh', 'config', 'power.yaml'),
    fs.readFileSync(path.join(cliDir, 'config', 'power.yaml')),
  );
  write(
    path.join(nodeModules, '@deepseek-ai', 'dsh-web-frontend', 'package.json'),
    webPackage,
  );
  write(
    path.join(nodeModules, '@deepseek-ai', 'dsh-web-frontend', 'dist', 'index.html'),
    '<main>current web build</main>',
  );
  write(
    path.join(nodeModules, '@deepseek-ai', 'dsh-web-frontend', 'dist', 'assets', 'index.js'),
    'current web asset',
  );
  write(path.join(nodeModules, 'runtime', 'package.json'), JSON.stringify({ name: 'runtime' }));

  return {
    cliDir,
    deployDir,
    ownedDeploy: createOwnedDeployHandle(deployDir, snapshot),
    projectDir,
    snapshot,
    vendorDir,
  };
}

test('collectFiles skips the pnpm virtual store for a hoisted deploy', (t) => {
  const root = makeTemp(t);
  const source = path.join(root, 'source', 'node_modules');
  const destination = path.join(root, 'destination');
  write(path.join(source, '.modules.yaml'), 'root metadata');
  write(path.join(source, 'runtime', 'index.js'), 'runtime');
  write(
    path.join(source, '.pnpm', 'runtime@1.0.0', 'node_modules', 'runtime', 'index.js'),
    'store duplicate',
  );
  write(path.join(source, 'runtime', '.pnpm', 'runtime-asset'), 'package asset');
  write(path.join(source, 'runtime', '.modules.yaml'), 'package asset');

  const files = collectFiles(source, destination, true);
  const relativeDestinations = files
    .map(({ dest }) => path.relative(destination, dest))
    .sort();

  assert.deepEqual(relativeDestinations, [
    path.join('runtime', '.modules.yaml'),
    path.join('runtime', '.pnpm', 'runtime-asset'),
    path.join('runtime', 'index.js'),
  ].sort());
});

test('assertHoistedDeploy accepts only a materialized, link-free production closure', (t) => {
  const root = makeTemp(t);
  const fixture = makeDeployFixture(root, {
    '@deepseek-ai/dsh': 'workspace:*',
    runtime: '1.0.0',
  });

  assert.doesNotThrow(() => assertHoistedDeploy(
    fixture.deployDir,
    fixture.ignoredBuild,
    fixture.manifest,
  ));
});

test('assertHoistedDeploy rejects missing root dependencies and virtual store entries', (t) => {
  const missingRoot = makeTemp(t);
  const missingFixture = makeDeployFixture(missingRoot, { missing: '1.0.0' });
  fs.rmSync(path.join(missingFixture.nodeModules, 'missing'), { recursive: true, force: true });
  assert.throws(
    () => assertHoistedDeploy(
      missingFixture.deployDir,
      missingFixture.ignoredBuild,
      missingFixture.manifest,
    ),
    /未物化根依赖 missing/,
  );

  const storeRoot = makeTemp(t);
  const storeFixture = makeDeployFixture(storeRoot);
  write(path.join(storeFixture.nodeModules, '.pnpm', 'runtime@1.0.0', 'index.js'), 'duplicate');
  assert.throws(
    () => assertHoistedDeploy(
      storeFixture.deployDir,
      storeFixture.ignoredBuild,
      storeFixture.manifest,
    ),
    /仍含虚拟 store 条目/,
  );

  const metadataRoot = makeTemp(t);
  const metadataFixture = makeDeployFixture(metadataRoot);
  const metadataPath = path.join(metadataFixture.nodeModules, '.modules.yaml');
  const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  delete metadata.pendingBuilds;
  write(metadataPath, JSON.stringify(metadata));
  assert.throws(
    () => assertHoistedDeploy(
      metadataFixture.deployDir,
      metadataFixture.ignoredBuild,
      metadataFixture.manifest,
    ),
    /待执行构建.*invalid metadata/,
  );
});

test('runtime destinations reject stale output and parent junctions', (t) => {
  const root = makeTemp(t);
  const resources = path.join(root, 'resources');
  fs.mkdirSync(resources);
  assert.doesNotThrow(() => assertFreshRuntimeDestination(resources));

  write(path.join(resources, 'vendor', 'deepseek-harness', 'stale.js'), 'stale');
  assert.throws(
    () => assertFreshRuntimeDestination(resources),
    /拒绝混入旧构建文件/,
  );

  const linkedResources = path.join(root, 'linked-resources');
  const external = path.join(root, 'external');
  fs.mkdirSync(linkedResources);
  fs.mkdirSync(external);
  try {
    fs.symlinkSync(external, path.join(linkedResources, 'vendor'), 'junction');
  } catch (error) {
    if (error.code === 'EPERM') return;
    throw error;
  }
  assert.throws(
    () => assertFreshRuntimeDestination(linkedResources),
    /目标路径包含符号链接或 junction/,
  );
});

test('assertHoistedDeploy rejects junctions that escape the production closure', (t) => {
  const root = makeTemp(t);
  const fixture = makeDeployFixture(root);
  const external = path.join(root, 'external');
  fs.mkdirSync(external);
  try {
    fs.symlinkSync(external, path.join(fixture.nodeModules, 'escape'), 'junction');
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Windows symlink privilege is unavailable');
      return;
    }
    throw error;
  }

  assert.throws(
    () => assertHoistedDeploy(
      fixture.deployDir,
      fixture.ignoredBuild,
      fixture.manifest,
    ),
    /包含符号链接或 junction/,
  );
});

test('production packaging rejects every external DSH_DEPLOY_DIR override', () => {
  assert.doesNotThrow(() => assertNoExternalDeployOverride({}));
  assert.throws(
    () => assertNoExternalDeployOverride({ DSH_DEPLOY_DIR: 'old-deploy' }),
    /外部生产闭包注入已禁用/,
  );
  assert.throws(
    () => assertNoExternalDeployOverride({ DSH_DEPLOY_DIR: '' }),
    /外部生产闭包注入已禁用/,
  );
  assert.throws(
    () => assertNoExternalDeployOverride({ dsh_deploy_dir: 'case-bypass' }),
    /外部生产闭包注入已禁用/,
  );
});

test('deploy provenance rejects a stale closure after source manifest or lock changes', (t) => {
  const lockFixture = makeProvenanceFixture(t);
  assert.doesNotThrow(() => assertDeployProvenance(lockFixture.ownedDeploy));

  write(
    path.join(lockFixture.vendorDir, 'pnpm-lock.yaml'),
    'lockfileVersion: 9\ncurrent: false\n',
  );
  assert.throws(
    () => assertDeployProvenance(lockFixture.ownedDeploy),
    /shared lockfile 与本次构建输入不一致/,
  );

  const manifestFixture = makeProvenanceFixture(t);
  write(
    path.join(
      manifestFixture.vendorDir,
      'apps',
      'power-desktop-runtime',
      'package.json',
    ),
    JSON.stringify({ dependencies: { replacement: '2.0.0' } }),
  );
  assert.throws(
    () => assertDeployProvenance(manifestFixture.ownedDeploy),
    /runtime manifest 与本次构建输入不一致/,
  );
});

test('deploy provenance rejects tampered dsh lib bytes without hashing', (t) => {
  const fixture = makeProvenanceFixture(t);
  write(
    path.join(
      fixture.deployDir,
      'node_modules',
      '@deepseek-ai',
      'dsh',
      'lib',
      'bin.js',
    ),
    'tampered cli build',
  );
  assert.throws(
    () => assertDeployProvenance(fixture.ownedDeploy),
    /生产闭包内 Harness CLI lib 与本次构建输入不一致/,
  );

  const webFixture = makeProvenanceFixture(t);
  write(
    path.join(
      webFixture.deployDir,
      'node_modules',
      '@deepseek-ai',
      'dsh-web-frontend',
      'dist',
      'assets',
      'index.js',
    ),
    'tampered web asset',
  );
  assert.throws(
    () => assertDeployProvenance(webFixture.ownedDeploy),
    /生产闭包内 Harness Web frontend dist 与本次构建输入不一致/,
  );

  const mapFixture = makeProvenanceFixture(t);
  write(
    path.join(
      mapFixture.deployDir,
      'node_modules',
      '@deepseek-ai',
      'dsh-web-frontend',
      'dist',
      'assets',
      'unexpected.js.map',
    ),
    'must not enter the published runtime',
  );
  assert.throws(
    () => assertDeployProvenance(mapFixture.ownedDeploy),
    /生产闭包内 Harness Web frontend dist 与本次构建输入不一致/,
  );
});

test('owned deploy cleanup removes ordinary files without recursive rm', (t) => {
  const deployDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const ownedDeploy = createOwnedDeployHandle(deployDir, null);
  write(path.join(deployDir, 'nested', 'runtime.js'), 'runtime');
  removeOwnedDeploy(ownedDeploy);
  assert.equal(fs.existsSync(deployDir), false);
  t.after(() => fs.rmSync(deployDir, { recursive: true, force: true }));
});

test('owned deploy anchor survives a deploy tool recreating its child target', (t) => {
  const ownerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const deployDir = path.join(ownerRoot, 'runtime');
  const ownedDeploy = createOwnedDeployHandle(ownerRoot, null, deployDir);
  fs.mkdirSync(deployDir);
  write(path.join(deployDir, 'before.txt'), 'before');
  fs.rmSync(deployDir, { recursive: true, force: true });
  write(path.join(deployDir, 'after.txt'), 'after');
  const sealedDeploy = sealOwnedDeployHandle(ownedDeploy);

  removeOwnedDeploy(sealedDeploy);

  assert.equal(fs.existsSync(ownerRoot), false);
  t.after(() => fs.rmSync(ownerRoot, { recursive: true, force: true }));
});

test('sealed deploy target rejects an ordinary directory identity swap', (t) => {
  const ownerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const deployDir = path.join(ownerRoot, 'runtime');
  const victimParent = makeTemp(t);
  const victim = path.join(victimParent, 'victim');
  write(path.join(deployDir, 'owned.txt'), 'owned');
  write(path.join(victim, 'keep.txt'), 'must survive');
  const sealedDeploy = sealOwnedDeployHandle(
    createOwnedDeployHandle(ownerRoot, null, deployDir),
  );
  fs.renameSync(deployDir, path.join(victimParent, 'original'));
  fs.renameSync(victim, deployDir);
  t.after(() => fs.rmSync(ownerRoot, { recursive: true, force: true }));

  assert.throws(
    () => removeOwnedDeploy(sealedDeploy),
    /目标身份已变化/,
  );
  assert.equal(fs.readFileSync(path.join(deployDir, 'keep.txt'), 'utf8'), 'must survive');
});

test('sealed deploy cleanup refuses an ordinary sibling moved into its owner root', (t) => {
  const ownerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const deployDir = path.join(ownerRoot, 'runtime');
  const victimParent = makeTemp(t);
  const victim = path.join(victimParent, 'victim');
  write(path.join(deployDir, 'owned.txt'), 'owned');
  write(path.join(victim, 'keep.txt'), 'must survive');
  const sealedDeploy = sealOwnedDeployHandle(
    createOwnedDeployHandle(ownerRoot, null, deployDir),
  );
  const sibling = path.join(ownerRoot, 'aaa-sibling');
  fs.renameSync(victim, sibling);
  t.after(() => fs.rmSync(ownerRoot, { recursive: true, force: true }));

  assert.throws(
    () => removeOwnedDeploy(sealedDeploy),
    /所有权根包含意外条目/,
  );
  assert.equal(fs.readFileSync(path.join(sibling, 'keep.txt'), 'utf8'), 'must survive');
});

test('sealed deploy cleanup refuses a sibling file added after target sealing', (t) => {
  const ownerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const deployDir = path.join(ownerRoot, 'runtime');
  write(path.join(deployDir, 'owned.txt'), 'owned');
  const sealedDeploy = sealOwnedDeployHandle(
    createOwnedDeployHandle(ownerRoot, null, deployDir),
  );
  const sibling = path.join(ownerRoot, 'late-file.txt');
  write(sibling, 'must survive');
  t.after(() => fs.rmSync(ownerRoot, { recursive: true, force: true }));

  assert.throws(
    () => removeOwnedDeploy(sealedDeploy),
    /所有权根包含意外条目/,
  );
  assert.equal(fs.readFileSync(sibling, 'utf8'), 'must survive');
});

test('owned deploy cleanup refuses a root replaced by a junction', (t) => {
  const root = makeTemp(t);
  const external = path.join(root, 'external');
  const protectedFile = path.join(external, 'keep.txt');
  write(protectedFile, 'must survive');
  const deployDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const ownedDeploy = createOwnedDeployHandle(deployDir, null);
  fs.rmdirSync(deployDir);
  try {
    fs.symlinkSync(external, deployDir, 'junction');
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Windows junction privilege is unavailable');
      return;
    }
    throw error;
  }
  t.after(() => removeTestLink(deployDir));

  assert.throws(
    () => removeOwnedDeploy(ownedDeploy),
    /根已被链接或非目录替换/,
  );
  assert.equal(fs.readFileSync(protectedFile, 'utf8'), 'must survive');
});

test('owned deploy cleanup leaves a nested link and its target untouched', (t) => {
  const root = makeTemp(t);
  const external = path.join(root, 'external');
  const protectedFile = path.join(external, 'keep.txt');
  write(protectedFile, 'must survive');
  const deployDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const ownedDeploy = createOwnedDeployHandle(deployDir, null);
  const link = path.join(deployDir, 'escape');
  try {
    fs.symlinkSync(external, link, 'junction');
  } catch (error) {
    fs.rmSync(deployDir, { recursive: true, force: true });
    if (error.code === 'EPERM') {
      t.skip('Windows junction privilege is unavailable');
      return;
    }
    throw error;
  }
  t.after(() => {
    removeTestLink(link);
    fs.rmSync(deployDir, { recursive: true, force: true });
  });

  assert.throws(
    () => removeOwnedDeploy(ownedDeploy),
    /清理遇到符号链接或 junction，已保留残余/,
  );
  assert.equal(fs.readFileSync(protectedFile, 'utf8'), 'must survive');
  assert.equal(fs.existsSync(deployDir), true);
});

test('assembleFromDeploy copies the CLI overlay, web build, and nested runtime versions', async (t) => {
  const root = makeTemp(t);
  const projectDir = path.join(root, 'desktop');
  const deployDir = path.join(root, 'deploy');
  const harnessDest = path.join(root, 'resources', 'vendor', 'deepseek-harness');
  const dshPackage = path.join(deployDir, 'node_modules', '@deepseek-ai', 'dsh');
  write(path.join(dshPackage, 'lib', 'bin.js'), 'bin');
  write(path.join(dshPackage, 'config', 'power.yaml'), 'profile: power');
  write(path.join(dshPackage, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh' }));
  write(path.join(deployDir, 'node_modules', 'runtime', 'index.js'), 'runtime');
  write(path.join(deployDir, 'node_modules', 'runtime', 'node_modules', 'nested', 'index.js'), 'nested');
  write(path.join(deployDir, 'node_modules', '.pnpm', 'lock.yaml'), 'lockfileVersion: 9\n');
  write(
    path.join(
      deployDir,
      'node_modules',
      '@deepseek-ai',
      'dsh-web-frontend',
      'dist',
      'index.html',
    ),
    '<main>power</main>',
  );
  write(
    path.join(projectDir, 'vendor', 'deepseek-harness', 'apps', 'web', 'dist', 'index.html'),
    '<main>unpublished source path</main>',
  );

  const copied = await assembleFromDeploy(projectDir, deployDir, harnessDest);

  assert.ok(copied >= 7);
  assert.equal(fs.readFileSync(path.join(harnessDest, 'apps', 'cli', 'lib', 'bin.js'), 'utf8'), 'bin');
  assert.equal(
    fs.readFileSync(path.join(harnessDest, 'apps', 'web', 'dist', 'index.html'), 'utf8'),
    '<main>power</main>',
  );
  assert.equal(
    fs.readFileSync(
      path.join(harnessDest, 'node_modules', 'runtime', 'node_modules', 'nested', 'index.js'),
      'utf8',
    ),
    'nested',
  );
  assert.equal(fs.existsSync(path.join(harnessDest, 'node_modules', '.pnpm')), false);
});
