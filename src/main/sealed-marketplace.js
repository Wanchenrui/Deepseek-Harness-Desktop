const { sealedPluginMutationResult } = require('../shared/power-product');

const MUTATION_CHANNELS = [
  'shell:install-plugin',
  'shell:uninstall-plugin',
];

function registerSealedMarketplaceMutations(ipcMain, requireRendererRole) {
  for (const channel of MUTATION_CHANNELS) {
    ipcMain.handle(channel, (event) => {
      requireRendererRole(event, ['harness', 'marketplace']);
      return sealedPluginMutationResult();
    });
  }
}

module.exports = {
  MUTATION_CHANNELS,
  registerSealedMarketplaceMutations,
};
