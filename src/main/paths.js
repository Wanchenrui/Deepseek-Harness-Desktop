const path = require('path');
const { app } = require('electron');

function projectRoot() {
  if (app.isPackaged) {
    return process.resourcesPath;
  }
  return path.join(__dirname, '..', '..');
}

function harnessRoot() {
  if (app.isPackaged) {
    const { packagedHarnessRoot } = require('./harness-extract');
    return packagedHarnessRoot();
  }
  return path.join(projectRoot(), 'vendor', 'deepseek-harness');
}

function installationOwnedRoots() {
  const roots = [projectRoot(), harnessRoot()];
  if (app.isPackaged) {
    const { extractedHarnessRoot } = require('./harness-extract');
    roots.push(process.resourcesPath, extractedHarnessRoot());
  }
  return [...new Set(roots)];
}

function rendererFile(name) {
  return path.join(__dirname, '..', 'renderer', name);
}

function assetFile(name) {
  return path.join(__dirname, '..', '..', 'assets', name);
}

function preloadFile() {
  return path.join(__dirname, '..', 'preload', 'index.js');
}

module.exports = {
  projectRoot,
  harnessRoot,
  installationOwnedRoots,
  rendererFile,
  assetFile,
  preloadFile,
};
