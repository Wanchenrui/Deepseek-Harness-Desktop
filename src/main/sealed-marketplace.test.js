const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MUTATION_CHANNELS,
  registerSealedMarketplaceMutations,
} = require('./sealed-marketplace');

test('sealed Power marketplace keeps both mutation IPC endpoints fail-closed', () => {
  const handlers = new Map();
  const ipcMain = {
    handle: (channel, handler) => handlers.set(channel, handler),
  };
  const checked = [];
  registerSealedMarketplaceMutations(ipcMain, (event, roles) => {
    checked.push({ event, roles });
  });

  assert.deepEqual([...handlers.keys()], MUTATION_CHANNELS);
  for (const channel of MUTATION_CHANNELS) {
    const event = { channel };
    assert.deepEqual(handlers.get(channel)(event), {
      ok: false,
      code: 'POWER_PROFILE_SEALED',
      error: 'Power 产品使用固定 power profile，禁止安装或卸载插件',
    });
    assert.deepEqual(checked.at(-1), {
      event,
      roles: ['harness', 'marketplace'],
    });
  }
});

test('sealed mutation IPC checks renderer authority before returning a denial', () => {
  const handlers = new Map();
  registerSealedMarketplaceMutations({
    handle: (channel, handler) => handlers.set(channel, handler),
  }, () => {
    throw new Error('Desktop shell IPC denied for this document');
  });

  for (const handler of handlers.values()) {
    assert.throws(
      () => handler({}),
      /Desktop shell IPC denied/,
    );
  }
});
