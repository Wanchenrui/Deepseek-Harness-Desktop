const { execFileSync } = require('child_process');
const { randomUUID } = require('crypto');
const fs = require('fs');
const { createRequire } = require('module');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const {
  RUNTIME_RELEASE_FILE,
  runtimeRelease,
  writeRuntimeInventory,
  writeRuntimeRelease,
} = require('../src/shared/runtime-inventory');

const OWNED_DEPLOY = Symbol('ownedPowerDeploy');

function longPath(target) {
  const abs = path.resolve(target);
  if (process.platform !== 'win32' || abs.length < 240) {
    return abs;
  }
  if (abs.startsWith('\\\\?\\')) {
    return abs;
  }
  if (abs.startsWith('\\\\')) {
    return `\\\\?\\UNC\\${abs.slice(2)}`;
  }
  return `\\\\?\\${abs}`;
}

function shouldSkip(src, root, skipStore = false) {
  const rel = path.relative(root, src);
  if (!rel || rel.startsWith('..')) {
    return false;
  }
  const parts = rel.split(path.sep);
  // 只跳过作为复制根的 node_modules 自身元数据；依赖包内部同名资产必须保留。
  return skipStore
    && (parts[0] === '.pnpm' || (parts.length === 1 && parts[0] === '.modules.yaml'));
}

/**
 * 收集需要复制的文件：
 * - 生产闭包已经由 pnpm --prod 决定，这里不再按包名或目录名做启发式删减
 * - 任一链接或读取错误都令打包失败，避免静默漏包后仍生成可安装产物
 */
function collectFiles(root, destRoot, skipStore = false) {
  const files = [];

  function walk(src, dest) {
    if (shouldSkip(src, root, skipStore)) {
      return;
    }
    let stat;
    try {
      stat = fs.lstatSync(src);
    } catch (error) {
      throw new Error(`无法读取生产闭包路径 ${src}: ${error.message}`);
    }

    if (stat.isSymbolicLink()) {
      throw new Error(`生产闭包包含符号链接或 junction：${src}`);
    }
    if (stat.isDirectory()) {
      let names;
      try {
        names = fs.readdirSync(src);
      } catch (error) {
        throw new Error(`无法枚举生产闭包目录 ${src}: ${error.message}`);
      }
      for (const name of names) {
        walk(path.join(src, name), path.join(dest, name));
      }
      return;
    }

    if (stat.isFile()) {
      files.push({ src, dest });
      return;
    }
    throw new Error(`生产闭包包含不支持的文件类型：${src}`);
  }

  walk(path.resolve(root), path.resolve(destRoot));
  return files;
}

/** 并发复制（fs.copyFile 总是解引用链接，复制目标内容；EBUSY 重试以对抗杀软扫描） */
async function copyFiles(files, limit = 32) {
  let idx = 0;
  let retried = 0;
  const ensuredDirs = new Set();
  const workers = Array.from({ length: limit }, async () => {
    while (idx < files.length) {
      const item = files[idx];
      idx += 1;
      const parent = longPath(path.dirname(item.dest));
      if (!ensuredDirs.has(parent)) {
        fs.mkdirSync(parent, { recursive: true });
        ensuredDirs.add(parent);
      }
      for (let attempt = 0; ; attempt += 1) {
        try {
          await fs.promises.copyFile(longPath(item.src), longPath(item.dest));
          break;
        } catch (error) {
          if (['EACCES', 'EBUSY', 'EPERM'].includes(error.code) && attempt < 3) {
            retried += 1;
            await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
            continue;
          }
          throw error;
        }
      }
    }
  });
  await Promise.all(workers);
  if (retried) {
    console.log(`（EBUSY 重试 ${retried} 次）`);
  }
  return files.length;
}

/**
 * 用 pnpm 的 hoisted 生产闭包组装 resources/vendor/deepseek-harness。
 * hoisted 布局保留冲突版本所需的嵌套 node_modules，同时没有需要反复解引用的
 * .pnpm junction；复制量因此与真实运行时闭包成正比。
 */
async function assembleFromDeploy(projectDir, deployDir, harnessDest) {
  const cliSrc = path.join(deployDir, 'node_modules', '@deepseek-ai', 'dsh');
  const webSrc = path.join(
    deployDir,
    'node_modules',
    '@deepseek-ai',
    'dsh-web-frontend',
    'dist',
  );
  const cliDest = path.join(harnessDest, 'apps', 'cli');
  const jobs = [
    [path.join(cliSrc, 'lib'), path.join(cliDest, 'lib'), false],
    [path.join(cliSrc, 'config'), path.join(cliDest, 'config'), false],
    [path.join(cliSrc, 'package.json'), path.join(cliDest, 'package.json'), false],
    [path.join(deployDir, 'node_modules'), path.join(harnessDest, 'node_modules'), true],
    [webSrc, path.join(harnessDest, 'apps', 'web', 'dist'), false],
  ];
  let total = 0;
  for (const [src, dest, skipStore] of jobs) {
    if (!fs.existsSync(src)) {
      throw new Error(`生产闭包缺少 ${src}`);
    }
    const files = collectFiles(src, dest, skipStore);
    total += await copyFiles(files, 32);
  }
  return total;
}

function readDeployMetadata(deployDir) {
  const metadataPath = path.join(deployDir, 'node_modules', '.modules.yaml');
  if (!fs.existsSync(metadataPath)) {
    throw new Error(`生产闭包缺少 pnpm 元数据：${metadataPath}`);
  }
  try {
    return JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取生产闭包元数据：${error.message}`);
  }
}

function findFirstLink(root) {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        return target;
      }
      if (entry.isDirectory()) {
        stack.push(target);
      }
    }
  }
  return null;
}

function assertHoistedDeploy(deployDir, expectedIgnoredBuild, runtimeManifestPath) {
  const metadata = readDeployMetadata(deployDir);
  if (metadata.nodeLinker !== 'hoisted') {
    throw new Error(`生产闭包必须使用 hoisted node-linker，当前为 ${metadata.nodeLinker || 'unknown'}`);
  }
  if (metadata.included?.dependencies !== true
    || metadata.included?.optionalDependencies !== true
    || metadata.included?.devDependencies !== false) {
    throw new Error('生产闭包依赖分组元数据不完整或意外包含 devDependencies');
  }
  if (!Array.isArray(metadata.pendingBuilds) || metadata.pendingBuilds.length) {
    const pending = Array.isArray(metadata.pendingBuilds)
      ? metadata.pendingBuilds.join(', ')
      : '(invalid metadata)';
    throw new Error(`生产闭包仍有待执行构建：${pending}`);
  }
  if (!Array.isArray(metadata.ignoredBuilds)) {
    throw new Error('生产闭包 ignoredBuilds 元数据无效');
  }
  const ignored = metadata.ignoredBuilds;
  const expected = expectedIgnoredBuild ? [expectedIgnoredBuild] : [];
  if (ignored.length !== expected.length || ignored.some((item, index) => item !== expected[index])) {
    throw new Error(`生产闭包存在未审查的构建脚本：${ignored.join(', ') || '(none)'}`);
  }
  const storeDir = path.join(deployDir, 'node_modules', '.pnpm');
  if (fs.existsSync(storeDir)) {
    const unexpected = fs.readdirSync(storeDir).filter((name) => name !== 'lock.yaml');
    if (unexpected.length) {
      throw new Error(`生产闭包仍含虚拟 store 条目：${unexpected.slice(0, 5).join(', ')}`);
    }
  }
  const firstLink = findFirstLink(path.join(deployDir, 'node_modules'));
  if (firstLink) {
    throw new Error(`生产闭包包含符号链接或 junction：${firstLink}`);
  }
  if (runtimeManifestPath) {
    const runtimeManifest = JSON.parse(fs.readFileSync(runtimeManifestPath, 'utf8'));
    for (const name of Object.keys(runtimeManifest.dependencies || {})) {
      const packageJson = path.join(deployDir, 'node_modules', ...name.split('/'), 'package.json');
      if (!fs.existsSync(packageJson)) {
        throw new Error(`生产闭包未物化根依赖 ${name}`);
      }
    }
  }
  return metadata;
}

function deployContract(projectDir) {
  const vendorDir = path.join(projectDir, 'vendor', 'deepseek-harness');
  const runtimeManifest = path.join(vendorDir, 'apps', 'power-desktop-runtime', 'package.json');
  const sharedLockfile = path.join(vendorDir, 'pnpm-lock.yaml');
  const cliDir = path.join(vendorDir, 'apps', 'cli');
  const webDir = path.join(vendorDir, 'apps', 'web');
  const localPackage = path.join(vendorDir, 'packages', 'subprocess', 'subprocess-local');
  const expectedIgnoredBuild = `@deepseek-ai/dsh-subprocess-local@${pathToFileURL(localPackage).href}`;
  return {
    cliDir,
    expectedIgnoredBuild,
    localPackage,
    runtimeManifest,
    sharedLockfile,
    vendorDir,
    webDir,
  };
}

function assertWebPackageContract(packageJson) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(packageJson, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取 Harness Web package.json：${error.message}`);
  }
  const files = manifest.files;
  if (!Array.isArray(files)
    || files.length !== 2
    || files[0] !== 'dist'
    || files[1] !== '!dist/**/*.map'
    || manifest.exports?.['./dist/*'] !== './dist/*') {
    throw new Error('Harness Web 发布契约必须固定为 dist、排除 source map 并导出 ./dist/*');
  }
}

function captureExactTree(root, label, mode = 'all') {
  const resolvedRoot = path.resolve(root);
  const entries = [];

  function walk(current, relative) {
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      throw new Error(`${label} 缺失或无法读取 ${current}: ${error.message}`);
    }
    if (mode === 'top-level-js' && relative) {
      if (relative.includes(path.sep) || !relative.endsWith('.js')) return;
    } else if (mode === 'published-web-dist' && relative.endsWith('.map') && stat.isFile()) {
      return;
    } else if (mode !== 'all'
      && mode !== 'top-level-js'
      && mode !== 'published-web-dist') {
      throw new Error(`${label} 使用未知的构建输入筛选模式：${mode}`);
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`${label} 包含符号链接或 junction：${current}`);
    }
    if (stat.isDirectory()) {
      if (mode === 'top-level-js' && relative) {
        throw new Error(`${label} 运行时入口不是普通文件：${current}`);
      }
      entries.push(Object.freeze({ kind: 'directory', relative }));
      const names = fs.readdirSync(current).sort();
      for (const name of names) {
        walk(path.join(current, name), path.join(relative, name));
      }
      return;
    }
    if (!stat.isFile()) {
      throw new Error(`${label} 包含不支持的文件类型：${current}`);
    }
    entries.push(Object.freeze({
      bytes: fs.readFileSync(current),
      kind: 'file',
      relative,
    }));
  }

  walk(resolvedRoot, '');
  return Object.freeze({ entries: Object.freeze(entries), label, mode, root: resolvedRoot });
}

function assertExactTree(
  targetRoot,
  expected,
  targetLabel = expected.label,
  actualMode = expected.mode,
) {
  const actual = captureExactTree(targetRoot, targetLabel, actualMode);
  if (actual.entries.length !== expected.entries.length) {
    throw new Error(`${targetLabel} 与本次构建输入不一致：文件数量已变化`);
  }
  for (let index = 0; index < expected.entries.length; index += 1) {
    const expectedEntry = expected.entries[index];
    const actualEntry = actual.entries[index];
    if (actualEntry.relative !== expectedEntry.relative
      || actualEntry.kind !== expectedEntry.kind
      || (expectedEntry.kind === 'file' && !actualEntry.bytes.equals(expectedEntry.bytes))) {
      const changed = actualEntry.relative || expectedEntry.relative || path.basename(targetRoot);
      throw new Error(`${targetLabel} 与本次构建输入不一致：${changed}`);
    }
  }
}

function captureDeployInputs(projectDir) {
  const resolvedProjectDir = fs.realpathSync(projectDir);
  const {
    cliDir,
    runtimeManifest,
    sharedLockfile,
    webDir,
  } = deployContract(resolvedProjectDir);
  assertWebPackageContract(path.join(webDir, 'package.json'));
  return Object.freeze({
    cliConfig: captureExactTree(path.join(cliDir, 'config'), 'Harness CLI config'),
    // @deepseek-ai/dsh publishes `lib/*.js`; tsc declarations, maps and tsbuildinfo are
    // build diagnostics rather than runtime payload and must not be compared to deploy output.
    cliLib: captureExactTree(path.join(cliDir, 'lib'), 'Harness CLI lib', 'top-level-js'),
    cliPackage: captureExactTree(path.join(cliDir, 'package.json'), 'Harness CLI package.json'),
    projectDir: resolvedProjectDir,
    runtimeManifest: captureExactTree(runtimeManifest, 'Power Desktop runtime manifest'),
    sharedLockfile: captureExactTree(sharedLockfile, 'Harness shared lockfile'),
    webPackage: captureExactTree(path.join(webDir, 'package.json'), 'Harness Web package.json'),
    webDist: captureExactTree(
      path.join(resolvedProjectDir, 'vendor', 'deepseek-harness', 'apps', 'web', 'dist'),
      'Harness Web frontend dist',
      'published-web-dist',
    ),
  });
}

function assertCurrentDeployInputs(snapshot) {
  const currentProjectDir = fs.realpathSync(snapshot.projectDir);
  if (!isSamePath(snapshot.projectDir, currentProjectDir)) {
    throw new Error('本次构建的 Desktop 项目根已变化');
  }
  assertExactTree(snapshot.runtimeManifest.root, snapshot.runtimeManifest);
  assertExactTree(snapshot.sharedLockfile.root, snapshot.sharedLockfile);
  assertExactTree(snapshot.cliPackage.root, snapshot.cliPackage);
  assertExactTree(snapshot.cliLib.root, snapshot.cliLib);
  assertExactTree(snapshot.cliConfig.root, snapshot.cliConfig);
  assertExactTree(snapshot.webPackage.root, snapshot.webPackage);
  assertExactTree(snapshot.webDist.root, snapshot.webDist);
}

function assertCliMatchesSnapshot(cliDir, snapshot, label) {
  assertExactTree(path.join(cliDir, 'package.json'), snapshot.cliPackage, `${label} package.json`);
  assertExactTree(path.join(cliDir, 'lib'), snapshot.cliLib, `${label} lib`, 'all');
  assertExactTree(path.join(cliDir, 'config'), snapshot.cliConfig, `${label} config`);
}

function applyReviewedPostinstallEffect(projectDir, deployDir) {
  const {
    expectedIgnoredBuild,
    localPackage,
    runtimeManifest,
  } = deployContract(projectDir);
  assertHoistedDeploy(deployDir, expectedIgnoredBuild, runtimeManifest);
  const sourceScript = path.join(localPackage, 'scripts', 'ensure-spawn-helper.mjs');
  const deployedScript = path.join(
    deployDir,
    'node_modules',
    '@deepseek-ai',
    'dsh-subprocess-local',
    'scripts',
    'ensure-spawn-helper.mjs',
  );
  if (!fs.existsSync(sourceScript) || !fs.existsSync(deployedScript)) {
    throw new Error(`生产闭包缺少已审查的 postinstall：${deployedScript}`);
  }
  if (!fs.readFileSync(sourceScript).equals(fs.readFileSync(deployedScript))) {
    throw new Error(`生产闭包 postinstall 与已审查源码不一致：${deployedScript}`);
  }
  // pnpm 对注入 workspace 使用绝对 file URL，原相对路径白名单无法命中；
  // 这里直接实现其唯一 chmod 效果，不执行 deploy 目录内的任何脚本。
  const subprocessPackage = path.join(
    deployDir,
    'node_modules',
    '@deepseek-ai',
    'dsh-subprocess-local',
    'package.json',
  );
  let nodePtyManifest;
  try {
    nodePtyManifest = createRequire(subprocessPackage).resolve('node-pty/package.json');
  } catch (error) {
    throw new Error(`生产闭包无法从 dsh-subprocess-local 解析 node-pty：${error.message}`);
  }
  const nodePtyRoot = path.dirname(nodePtyManifest);
  const nodeModulesRoot = path.resolve(deployDir, 'node_modules');
  const relativeNodePty = path.relative(nodeModulesRoot, nodePtyRoot);
  if (!relativeNodePty
    || relativeNodePty.startsWith('..')
    || path.isAbsolute(relativeNodePty)) {
    throw new Error(`生产闭包将 node-pty 解析到 deploy 外部：${nodePtyRoot}`);
  }
  const helpers = [
    path.join(nodePtyRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
    path.join(nodePtyRoot, 'build', 'Release', 'spawn-helper'),
  ];
  for (const helper of helpers) {
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  }
}

function verifyRuntimeClosure(projectDir) {
  const { runtimeManifest, vendorDir } = deployContract(projectDir);
  const verifier = path.join(vendorDir, 'scripts', 'verify-runtime-closure.ts');
  if (!fs.existsSync(runtimeManifest) || !fs.existsSync(verifier)) {
    throw new Error('随附 Harness 缺少 Power Desktop 运行时 manifest 或 closure verifier');
  }
  // Node 22.19+ can execute this erasable TypeScript directly. Avoid `pnpm exec` here:
  // a subtree checkout may have stale install metadata, and packaging must never trigger
  // an implicit workspace install or module purge merely to run the read-only verifier.
  execFileSync(process.execPath, [
    verifier,
    '--manifest',
    runtimeManifest,
  ], {
    cwd: vendorDir,
    env: { ...process.env, NO_COLOR: '1' },
    stdio: 'inherit',
    timeout: 120_000,
    windowsHide: true,
  });
}

function directoryIdentity(stat) {
  return Object.freeze({
    birthtimeMs: stat.birthtimeMs,
    dev: stat.dev,
    ino: stat.ino,
  });
}

function sameDirectoryIdentity(left, right) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.birthtimeMs === right.birthtimeMs;
}

function isPathInside(root, target, allowRoot = false) {
  const relative = path.relative(root, target);
  const escapes = relative === '..'
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative);
  return (allowRoot && !relative)
    || Boolean(relative && !escapes);
}

function isSamePath(left, right) {
  return !path.relative(left, right) && !path.relative(right, left);
}

function createOwnedDeployHandle(ownerRoot, sourceSnapshot, deployDir = ownerRoot) {
  const resolved = path.resolve(ownerRoot);
  const resolvedDeploy = path.resolve(deployDir);
  const tempRoot = fs.realpathSync(os.tmpdir());
  const parent = fs.realpathSync(path.dirname(resolved));
  const stat = fs.lstatSync(resolved);
  if (!isSamePath(parent, tempRoot)
    || !path.basename(resolved).startsWith('dsh-power-deploy-')
    || stat.isSymbolicLink()
    || !stat.isDirectory()) {
    throw new Error(`拒绝接管非本次构建普通临时目录：${resolved}`);
  }
  const canonical = fs.realpathSync(resolved);
  if (!isPathInside(tempRoot, canonical)
    || !isSamePath(path.dirname(canonical), tempRoot)
    || !isSamePath(canonical, resolved)) {
    throw new Error(`本次构建临时目录解析到意外位置：${canonical}`);
  }
  if (!isSamePath(resolvedDeploy, resolved)
    && !isSamePath(path.dirname(resolvedDeploy), resolved)) {
    throw new Error(`生产闭包目标不在本次构建所有权根内：${resolvedDeploy}`);
  }
  return Object.freeze({
    canonical,
    deployIdentity: isSamePath(resolvedDeploy, resolved) ? directoryIdentity(stat) : undefined,
    deployDir: resolvedDeploy,
    identity: directoryIdentity(stat),
    ownerRoot: resolved,
    sourceSnapshot,
    token: OWNED_DEPLOY,
  });
}

function assertOwnedDeployRoot(ownedDeploy) {
  if (!ownedDeploy || ownedDeploy.token !== OWNED_DEPLOY) {
    throw new Error('拒绝使用非本次进程创建的生产闭包');
  }
  const stat = fs.lstatSync(ownedDeploy.ownerRoot);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`生产闭包所有权根已被链接或非目录替换：${ownedDeploy.ownerRoot}`);
  }
  if (!sameDirectoryIdentity(ownedDeploy.identity, directoryIdentity(stat))) {
    throw new Error(`生产闭包所有权根身份已变化：${ownedDeploy.ownerRoot}`);
  }
  const canonical = fs.realpathSync(ownedDeploy.ownerRoot);
  if (!isSamePath(canonical, ownedDeploy.canonical)) {
    throw new Error(`生产闭包所有权根解析位置已变化：${canonical}`);
  }
  return stat;
}

function assertOwnedRootContainsOnlyTarget(ownedDeploy) {
  if (isSamePath(ownedDeploy.ownerRoot, ownedDeploy.deployDir)) return;
  const names = fs.readdirSync(ownedDeploy.ownerRoot);
  if (names.length !== 1
    || !isSamePath(path.join(ownedDeploy.ownerRoot, names[0]), ownedDeploy.deployDir)) {
    throw new Error(`生产闭包所有权根包含意外条目：${ownedDeploy.ownerRoot}`);
  }
}

function assertOwnedDeployTarget(ownedDeploy) {
  assertOwnedDeployRoot(ownedDeploy);
  if (!ownedDeploy.deployIdentity) {
    throw new Error('生产闭包目标尚未封印身份');
  }
  assertOwnedRootContainsOnlyTarget(ownedDeploy);
  const stat = fs.lstatSync(ownedDeploy.deployDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`生产闭包目标已被链接或非目录替换：${ownedDeploy.deployDir}`);
  }
  const canonical = fs.realpathSync(ownedDeploy.deployDir);
  if (!isPathInside(ownedDeploy.canonical, canonical, true)
    || !isSamePath(canonical, ownedDeploy.deployDir)) {
    throw new Error(`生产闭包目标解析到所有权根外：${canonical}`);
  }
  if (!sameDirectoryIdentity(ownedDeploy.deployIdentity, directoryIdentity(stat))) {
    throw new Error(`生产闭包目标身份已变化：${ownedDeploy.deployDir}`);
  }
}

function sealOwnedDeployHandle(ownedDeploy) {
  assertOwnedDeployRoot(ownedDeploy);
  assertOwnedRootContainsOnlyTarget(ownedDeploy);
  const stat = fs.lstatSync(ownedDeploy.deployDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`生产闭包目标不是普通目录：${ownedDeploy.deployDir}`);
  }
  const canonical = fs.realpathSync(ownedDeploy.deployDir);
  if (!isPathInside(ownedDeploy.canonical, canonical, true)
    || !isSamePath(canonical, ownedDeploy.deployDir)) {
    throw new Error(`生产闭包目标解析到所有权根外：${canonical}`);
  }
  const checked = fs.lstatSync(ownedDeploy.deployDir);
  const identity = directoryIdentity(stat);
  if (checked.isSymbolicLink()
    || !checked.isDirectory()
    || !sameDirectoryIdentity(identity, directoryIdentity(checked))) {
    throw new Error(`封印时生产闭包目标身份已变化：${ownedDeploy.deployDir}`);
  }
  return Object.freeze({
    ...ownedDeploy,
    deployIdentity: identity,
  });
}

function assertDeployProvenance(ownedDeploy) {
  assertOwnedDeployTarget(ownedDeploy);
  assertCurrentDeployInputs(ownedDeploy.sourceSnapshot);
  const {
    expectedIgnoredBuild,
    runtimeManifest,
  } = deployContract(ownedDeploy.sourceSnapshot.projectDir);
  assertHoistedDeploy(ownedDeploy.deployDir, expectedIgnoredBuild, runtimeManifest);
  assertCliMatchesSnapshot(
    path.join(ownedDeploy.deployDir, 'node_modules', '@deepseek-ai', 'dsh'),
    ownedDeploy.sourceSnapshot,
    '生产闭包内 Harness CLI',
  );
  assertExactTree(
    path.join(
      ownedDeploy.deployDir,
      'node_modules',
      '@deepseek-ai',
      'dsh-web-frontend',
      'dist',
    ),
    ownedDeploy.sourceSnapshot.webDist,
    '生产闭包内 Harness Web frontend dist',
    'all',
  );
  assertExactTree(
    path.join(
      ownedDeploy.deployDir,
      'node_modules',
      '@deepseek-ai',
      'dsh-web-frontend',
      'package.json',
    ),
    ownedDeploy.sourceSnapshot.webPackage,
    '生产闭包内 Harness Web package.json',
    'all',
  );
}

function createProductionDeploy(projectDir, pnpmBin, sourceSnapshot) {
  const { vendorDir } = deployContract(projectDir);
  const ownerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-power-deploy-'));
  const deployDir = path.join(ownerRoot, 'runtime');
  let ownedDeploy = createOwnedDeployHandle(ownerRoot, sourceSnapshot, deployDir);
  console.log(`生成 hoisted 生产依赖闭包 ${deployDir}`);
  try {
    execFileSync(process.execPath, [
      pnpmBin,
      '--config.node-linker=hoisted',
      '--config.inject-workspace-packages=true',
      '--config.strict-dep-builds=false',
      '--frozen-lockfile',
      '--filter',
      'dsh-power-desktop-runtime-pkg',
      'deploy',
      '--prod',
      deployDir,
    ], {
      cwd: vendorDir,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: 'inherit',
      timeout: 300_000,
      windowsHide: true,
    });

    ownedDeploy = sealOwnedDeployHandle(ownedDeploy);
    applyReviewedPostinstallEffect(projectDir, deployDir);
    assertDeployProvenance(ownedDeploy);
    return ownedDeploy;
  } catch (error) {
    if (fs.existsSync(ownerRoot)) {
      try {
        removeOwnedDeploy(ownedDeploy);
      } catch (cleanupError) {
        console.error(`生产闭包失败后无法清理 ${ownerRoot}: ${cleanupError.message}`);
      }
    }
    throw error;
  }
}

function assertStableDirectory(ownedDeploy, target, expectedIdentity) {
  assertOwnedDeployRoot(ownedDeploy);
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`清理遇到符号链接、junction 或非目录，已保留残余：${target}`);
  }
  if (!sameDirectoryIdentity(expectedIdentity, directoryIdentity(stat))) {
    throw new Error(`清理时目录身份发生变化，已保留残余：${target}`);
  }
  const canonical = fs.realpathSync(target);
  if (!isPathInside(ownedDeploy.canonical, canonical, true)) {
    throw new Error(`清理目录解析到生产闭包外，已保留残余：${target}`);
  }
}

function removeOwnedDeploy(ownedDeploy) {
  assertOwnedDeployRoot(ownedDeploy);
  if (!ownedDeploy.deployIdentity) {
    const names = fs.readdirSync(ownedDeploy.ownerRoot);
    if (names.length) {
      throw new Error(`未封印的生产闭包保留诊断残余：${ownedDeploy.ownerRoot}`);
    }
    fs.rmdirSync(longPath(ownedDeploy.ownerRoot));
    return;
  }
  assertOwnedDeployTarget(ownedDeploy);

  function removeDirectory(current, expectedIdentity) {
    assertStableDirectory(ownedDeploy, current, expectedIdentity);
    const names = fs.readdirSync(current).sort();
    for (const name of names) {
      assertStableDirectory(ownedDeploy, current, expectedIdentity);
      const child = path.join(current, name);
      let stat;
      try {
        stat = fs.lstatSync(child);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (!isSamePath(ownedDeploy.ownerRoot, ownedDeploy.deployDir)
        && isSamePath(current, ownedDeploy.ownerRoot)
        && !isSamePath(child, ownedDeploy.deployDir)) {
        throw new Error(`清理遇到所有权根意外条目，已保留残余：${child}`);
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`清理遇到符号链接或 junction，已保留残余：${child}`);
      }
      if (stat.isDirectory()) {
        const identity = directoryIdentity(stat);
        if (isSamePath(child, ownedDeploy.deployDir)
          && !sameDirectoryIdentity(ownedDeploy.deployIdentity, identity)) {
          throw new Error(`清理时生产闭包目标身份已变化，已保留残余：${child}`);
        }
        removeDirectory(child, identity);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error(`清理遇到不支持的文件类型，已保留残余：${child}`);
      }
      const canonical = fs.realpathSync(child);
      if (!isPathInside(ownedDeploy.canonical, canonical)) {
        throw new Error(`清理文件解析到生产闭包外，已保留残余：${child}`);
      }
      const checked = fs.lstatSync(child);
      if (checked.isSymbolicLink()
        || !checked.isFile()
        || checked.dev !== stat.dev
        || checked.ino !== stat.ino) {
        throw new Error(`清理时文件身份发生变化，已保留残余：${child}`);
      }
      fs.unlinkSync(longPath(child));
    }
    assertStableDirectory(ownedDeploy, current, expectedIdentity);
    fs.rmdirSync(longPath(current));
  }

  removeDirectory(ownedDeploy.ownerRoot, ownedDeploy.identity);
}

function assertFreshTarget(root, target) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`运行时目标不在 resources 内：${resolvedTarget}`);
  }
  const rootStat = fs.lstatSync(resolvedRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`resources 不是本次构建的普通目录：${resolvedRoot}`);
  }
  let current = resolvedRoot;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw new Error(`无法检查运行时目标 ${current}: ${error.message}`);
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`运行时目标路径包含符号链接或 junction：${current}`);
    }
    if (current === resolvedTarget) {
      throw new Error(`运行时目标已存在，拒绝混入旧构建文件：${current}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`运行时目标父路径不是目录：${current}`);
    }
  }
}

function assertFreshRuntimeDestination(resources) {
  const executable = process.platform === 'win32' ? 'node.exe' : 'node';
  const targets = [
    path.join(resources, 'vendor', 'deepseek-harness'),
    path.join(resources, 'vendor', 'deepseek-harness.tar'),
    path.join(resources, executable),
    path.join(resources, 'pnpm'),
    path.join(resources, RUNTIME_RELEASE_FILE),
  ];
  for (const target of targets) assertFreshTarget(resources, target);
}

function copyBundledNode(destDir) {
  const src = [
    process.env.NODE_BINARY,
    process.execPath,
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
  ].find((candidate) => candidate && fs.existsSync(candidate) && !/electron/i.test(candidate));
  if (!src) {
    throw new Error('打包时未找到 node.exe，安装包将无法启动官方 Web UI');
  }
  const dest = path.join(destDir, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.copyFileSync(src, dest);
  return dest;
}

function copyBundledPnpm(projectDir, destDir) {
  const src = path.join(projectDir, 'node_modules', 'pnpm');
  if (!fs.existsSync(path.join(src, 'bin', 'pnpm.cjs'))) {
    throw new Error('打包时未找到 pnpm，请先 npm install');
  }
  const dest = path.join(destDir, 'pnpm');
  fs.cpSync(src, dest, { recursive: true, dereference: true });
  return dest;
}

function assertNoExternalDeployOverride(env) {
  const override = Object.keys(env).find((name) => name.toUpperCase() === 'DSH_DEPLOY_DIR');
  if (override) {
    throw new Error(
      'DSH_DEPLOY_DIR 外部生产闭包注入已禁用；正式打包只接受本次进程从当前 vendor 创建的闭包',
    );
  }
}

module.exports = async function afterPack(context) {
  const projectDir = context.packager.projectDir;
  const resources = path.join(context.appOutDir, 'resources');
  const harnessDest = path.join(resources, 'vendor', 'deepseek-harness');
  assertNoExternalDeployOverride(process.env);
  assertFreshRuntimeDestination(resources);
  const pnpmBin = path.join(projectDir, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  if (!fs.existsSync(pnpmBin)) {
    throw new Error('打包时未找到固定版本 pnpm，请先 npm install');
  }
  const sourceSnapshot = captureDeployInputs(projectDir);
  verifyRuntimeClosure(projectDir);
  assertCurrentDeployInputs(sourceSnapshot);

  const started = Date.now();
  let ownedDeploy;
  let mainError;
  try {
    const deployStarted = Date.now();
    ownedDeploy = createProductionDeploy(projectDir, pnpmBin, sourceSnapshot);
    assertDeployProvenance(ownedDeploy);
    console.log(`生产闭包就绪 ${((Date.now() - deployStarted) / 1000).toFixed(1)}s`);

    const copyStarted = Date.now();
    const copied = await assembleFromDeploy(projectDir, ownedDeploy.deployDir, harnessDest);
    assertDeployProvenance(ownedDeploy);
    assertCliMatchesSnapshot(
      path.join(harnessDest, 'apps', 'cli'),
      sourceSnapshot,
      '安装包内 Harness CLI',
    );
    assertExactTree(
      path.join(harnessDest, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist'),
      sourceSnapshot.webDist,
      '安装包内 Harness Web frontend dist',
      'all',
    );
    assertExactTree(
      path.join(harnessDest, 'apps', 'web', 'dist'),
      sourceSnapshot.webDist,
      '安装包内 Harness Web dist',
      'all',
    );
    assertExactTree(
      path.join(
        harnessDest,
        'node_modules',
        '@deepseek-ai',
        'dsh-web-frontend',
        'package.json',
      ),
      sourceSnapshot.webPackage,
      '安装包内 Harness Web package.json',
      'all',
    );
    const release = runtimeRelease(
      context.packager.appInfo?.version || require('../package.json').version,
      randomUUID(),
    );
    writeRuntimeRelease(harnessDest, release);
    writeRuntimeInventory(harnessDest);
    writeRuntimeRelease(resources, release);
    const nodeDest = copyBundledNode(resources);
    const pnpmDest = copyBundledPnpm(projectDir, resources);
    console.log(`运行时复制完成 ${((Date.now() - copyStarted) / 1000).toFixed(1)}s`);

    const binJs = path.join(harnessDest, 'apps', 'cli', 'lib', 'bin.js');
    const webDist = path.join(harnessDest, 'apps', 'web', 'dist', 'index.html');
    if (!fs.existsSync(binJs) || !fs.existsSync(webDist)) {
      throw new Error('安装包缺少 dsh 构建产物，请先在 vendor/deepseek-harness 跑 pnpm run build');
    }

    const archiveStarted = Date.now();
    const archive = path.join(resources, 'vendor', 'deepseek-harness.tar');
    console.log('打包运行时为单个 tar，减少 NSIS 解压文件数…');
    execFileSync('tar', ['-cf', archive, '-C', harnessDest, '.'], {
      stdio: 'inherit',
      timeout: 300_000,
      windowsHide: true,
    });
    if (!fs.existsSync(archive) || fs.statSync(archive).size < 1024) {
      throw new Error('运行时 tar 生成失败');
    }
    console.log(`运行时归档完成 ${((Date.now() - archiveStarted) / 1000).toFixed(1)}s`);

    const cleanupStarted = Date.now();
    fs.rmSync(longPath(harnessDest), {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 250,
    });
    console.log(`临时运行时目录清理完成 ${((Date.now() - cleanupStarted) / 1000).toFixed(1)}s`);

    console.log(`已复制 ${copied} 个文件，写入 ${nodeDest} 与 ${pnpmDest}`);
    console.log(`运行时归档 ${((fs.statSync(archive).size / 1048576).toFixed(1))} MB`);
    console.log(`afterPack 完成 ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (error) {
    mainError = error;
    throw error;
  } finally {
    if (ownedDeploy && fs.existsSync(ownedDeploy.ownerRoot)) {
      try {
        removeOwnedDeploy(ownedDeploy);
      } catch (cleanupError) {
        if (!mainError) throw cleanupError;
        console.error(`afterPack 失败后无法清理 ${ownedDeploy.deployDir}: ${cleanupError.message}`);
      }
    }
  }
};

module.exports.collectFiles = collectFiles;
module.exports.copyFiles = copyFiles;
module.exports.assembleFromDeploy = assembleFromDeploy;
module.exports.assertCliMatchesSnapshot = assertCliMatchesSnapshot;
module.exports.assertCurrentDeployInputs = assertCurrentDeployInputs;
module.exports.assertDeployProvenance = assertDeployProvenance;
module.exports.assertHoistedDeploy = assertHoistedDeploy;
module.exports.assertFreshRuntimeDestination = assertFreshRuntimeDestination;
module.exports.assertNoExternalDeployOverride = assertNoExternalDeployOverride;
module.exports.captureDeployInputs = captureDeployInputs;
module.exports.createOwnedDeployHandle = createOwnedDeployHandle;
module.exports.findFirstLink = findFirstLink;
module.exports.readDeployMetadata = readDeployMetadata;
module.exports.removeOwnedDeploy = removeOwnedDeploy;
module.exports.sealOwnedDeployHandle = sealOwnedDeployHandle;
module.exports.verifyRuntimeClosure = verifyRuntimeClosure;
