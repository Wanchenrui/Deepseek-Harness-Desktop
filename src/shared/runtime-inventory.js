const fs = require('fs');
const path = require('path');

const RUNTIME_INVENTORY_FILE = '.dsh-runtime-inventory.json';
const RUNTIME_INVENTORY_SCHEMA_VERSION = 1;
const RUNTIME_RELEASE_FILE = 'dsh-runtime-release.json';
const RUNTIME_RELEASE_SCHEMA_VERSION = 1;
const FRONTEND_DIST = path.join(
  'node_modules',
  '@deepseek-ai',
  'dsh-web-frontend',
  'dist',
);
const MAX_RUNTIME_ENTRIES = 200_000;
const MAX_INVENTORY_BYTES = 32 * 1024 * 1024;
const COMPLETION_FILE = '.dsh-runtime-complete.json';

function ordinaryFile(target) {
  try {
    const stat = fs.lstatSync(target);
    return !stat.isSymbolicLink() && stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

function collectRuntimeInventory(root) {
  const dist = path.join(root, FRONTEND_DIST);
  const distStat = fs.lstatSync(dist);
  if (distStat.isSymbolicLink() || !distStat.isDirectory()) {
    throw new Error(`Web 前端 dist 不是普通目录：${dist}`);
  }
  const entries = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    const names = fs.readdirSync(current).sort().reverse();
    for (const name of names) {
      const target = path.join(current, name);
      const relative = path.relative(root, target).split(path.sep).join('/');
      if (relative === RUNTIME_INVENTORY_FILE || relative === COMPLETION_FILE) continue;
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        throw new Error(`运行时包含链接：${target}`);
      }
      if (stat.isDirectory()) {
        pending.push(target);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error(`运行时包含不支持的文件类型：${target}`);
      }
      entries.push({
        path: relative,
        size: stat.size,
      });
      if (entries.length > MAX_RUNTIME_ENTRIES) {
        throw new Error(`运行时条目超过安全上限 ${MAX_RUNTIME_ENTRIES}`);
      }
    }
  }
  entries.sort((left, right) => left.path.localeCompare(right.path, 'en'));
  const index = `${FRONTEND_DIST.split(path.sep).join('/')}/index.html`;
  if (!entries.some((entry) => entry.path === index && entry.size > 0)) {
    throw new Error('Web 前端 dist 缺少非空 index.html');
  }
  return entries;
}

function runtimeInventory(root) {
  return {
    schemaVersion: RUNTIME_INVENTORY_SCHEMA_VERSION,
    scope: 'power-desktop-runtime-tree',
    entries: collectRuntimeInventory(root),
  };
}

function runtimeInventoryText(root) {
  return `${JSON.stringify(runtimeInventory(root), null, 2)}\n`;
}

function writeRuntimeInventory(root) {
  const target = path.join(root, RUNTIME_INVENTORY_FILE);
  fs.writeFileSync(target, runtimeInventoryText(root), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return target;
}

function runtimeRelease(appVersion, releaseId) {
  const version = String(appVersion);
  const id = String(releaseId);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(version)) {
    throw new Error(`运行时发布版本无效：${version}`);
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{7,127}$/.test(id)) {
    throw new Error(`运行时发布标识无效：${id}`);
  }
  return {
    schemaVersion: RUNTIME_RELEASE_SCHEMA_VERSION,
    appVersion: version,
    releaseId: id,
  };
}

function runtimeReleaseText(document) {
  return `${JSON.stringify(runtimeRelease(document.appVersion, document.releaseId))}\n`;
}

function writeRuntimeRelease(root, document) {
  const target = path.join(root, RUNTIME_RELEASE_FILE);
  fs.writeFileSync(target, runtimeReleaseText(document), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return target;
}

function readRuntimeRelease(root) {
  const target = path.join(root, RUNTIME_RELEASE_FILE);
  const stat = ordinaryFile(target);
  if (!stat || stat.size <= 0 || stat.size > 4096) {
    throw new Error(`运行时发布标识缺失或无效：${target}`);
  }
  try {
    const raw = fs.readFileSync(target, 'utf8');
    const document = JSON.parse(raw);
    const validated = runtimeRelease(document?.appVersion, document?.releaseId);
    if (raw !== runtimeReleaseText(validated)) {
      throw new Error('发布标识包含未知或非规范字段');
    }
    return validated;
  } catch (error) {
    throw new Error(`运行时发布标识无法读取：${error.message}`);
  }
}

function assertRuntimeRelease(root, expected) {
  const actual = readRuntimeRelease(root);
  if (runtimeReleaseText(actual) !== runtimeReleaseText(expected)) {
    throw new Error('运行时归档的发布标识与安装包不一致');
  }
  return actual;
}

function assertRuntimeInventory(root) {
  const target = path.join(root, RUNTIME_INVENTORY_FILE);
  const stat = ordinaryFile(target);
  if (!stat || stat.size <= 0 || stat.size > MAX_INVENTORY_BYTES) {
    throw new Error(`运行时缺少路径/大小清单：${target}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
  } catch (error) {
    throw new Error(`运行时路径/大小清单无效：${error.message}`);
  }
  const expected = runtimeInventory(root);
  if (JSON.stringify(parsed) !== JSON.stringify(expected)) {
    throw new Error('运行时路径/大小清单与实际文件树不一致');
  }
  return expected;
}

module.exports = {
  FRONTEND_DIST,
  RUNTIME_INVENTORY_FILE,
  RUNTIME_RELEASE_FILE,
  assertRuntimeInventory,
  assertRuntimeRelease,
  collectRuntimeInventory,
  readRuntimeRelease,
  runtimeInventoryText,
  runtimeRelease,
  runtimeReleaseText,
  writeRuntimeInventory,
  writeRuntimeRelease,
};
