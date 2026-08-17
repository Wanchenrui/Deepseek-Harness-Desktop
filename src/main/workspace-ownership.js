const fs = require('fs');
const path = require('path');

// 对不存在的尾部路径，先解析最近的既存祖先，避免符号链接或 junction 绕过路径比较。
function canonicalPath(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('工作区和安装路径必须是非空路径');
  }
  const tail = [];
  let cursor = path.resolve(input);
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new Error(`无法解析路径：${input}`);
    }
    tail.unshift(path.basename(cursor));
    cursor = parent;
  }
  return path.resolve(fs.realpathSync.native(cursor), ...tail);
}

function containsPath(parent, candidate) {
  const rest = path.relative(parent, candidate);
  return rest === ''
    || (rest !== '..' && !rest.startsWith(`..${path.sep}`) && !path.isAbsolute(rest));
}

function assertWorkspaceDisjointFromInstallation(workspace, installationRoots) {
  const canonicalWorkspace = canonicalPath(workspace);
  const canonicalRoots = new Set(installationRoots.filter(Boolean).map(canonicalPath));
  for (const root of canonicalRoots) {
    if (containsPath(canonicalWorkspace, root) || containsPath(root, canonicalWorkspace)) {
      throw new Error(`工作区 ${canonicalWorkspace} 与安装所有路径 ${root} 重叠`);
    }
  }
  return canonicalWorkspace;
}

module.exports = {
  canonicalPath,
  assertWorkspaceDisjointFromInstallation,
};
