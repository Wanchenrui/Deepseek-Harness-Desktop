const test = require('node:test');
const assert = require('node:assert/strict');
const { createShellSurface } = require('./surface');

test('Power preload surface exposes read-only marketplace APIs without plugin mutation', () => {
  const ipcRenderer = {
    invoke: () => {},
    on: () => {},
    removeListener: () => {},
    send: () => {},
  };
  const surface = createShellSurface(ipcRenderer);

  assert.equal(typeof surface.listMarketplace, 'function');
  assert.equal(typeof surface.refreshMarketplace, 'function');
  assert.equal(typeof surface.listInstalledPlugins, 'function');
  assert.equal(Object.hasOwn(surface, 'installPlugin'), false);
  assert.equal(Object.hasOwn(surface, 'uninstallPlugin'), false);
  assert.equal(Object.hasOwn(surface, 'onPluginProgress'), false);
});
