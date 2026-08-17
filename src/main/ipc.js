const { ipcMain, dialog, shell, nativeTheme, BrowserWindow } = require('electron');
const { loadConfig, saveConfig, publicConfig } = require('./config');
const {
  getMainWindow,
  openHarnessSettings,
  openMarketplace,
  requireRendererRole,
} = require('./window');
const { listThemes, resolveTheme } = require('../shared/themes');
const { checkUpdate, installUpdate, currentVersion, REPO_URL, RELEASES_PAGE } = require('./update');
const { listMarketplace } = require('./marketplace-catalog');
const { listInstalledPlugins } = require('./plugins');
const { isExternalUrl } = require('./security');
const { registerSealedMarketplaceMutations } = require('./sealed-marketplace');

function configLocale(config = loadConfig()) {
  return config.locale === 'en' ? 'en' : 'zh';
}

function configPayload(config) {
  const publicLayer = publicConfig(config);
  return {
    hasApiKey: publicLayer.hasApiKey,
    hasGithubToken: publicLayer.hasGithubToken,
    locale: configLocale(config),
    theme: config.theme || 'midnight',
    themes: listThemes(),
    themeTokens: resolveTheme(config, {
      systemDark: Boolean(nativeTheme && nativeTheme.shouldUseDarkColors),
    }),
    appVersion: currentVersion(),
    repoUrl: REPO_URL,
    releasesUrl: RELEASES_PAGE,
  };
}

function senderWindow(event) {
  return BrowserWindow.fromWebContents(event.sender) || getMainWindow() || undefined;
}

async function confirmNative(event, options) {
  const result = await dialog.showMessageBox(senderWindow(event), {
    type: 'warning',
    noLink: true,
    defaultId: 1,
    cancelId: 1,
    buttons: [options.accept, '取消'],
    title: options.title,
    message: options.message,
    detail: options.detail,
  });
  return result.response === 0;
}

function registerIpc({ dsh, startHarness }) {
  ipcMain.handle('shell:get-state', (event) => {
    requireRendererRole(event, ['boot', 'harness', 'marketplace']);
    return dsh.snapshot();
  });

  ipcMain.handle('shell:get-config', (event) => {
    requireRendererRole(event, ['boot', 'harness', 'marketplace']);
    return configPayload(loadConfig());
  });

  ipcMain.handle('shell:save-config', async (event, patch) => {
    requireRendererRole(event, ['harness', 'marketplace']);
    const keys = patch && typeof patch === 'object' ? Object.keys(patch) : [];
    if (keys.length !== 1 || keys[0] !== 'githubToken' || typeof patch.githubToken !== 'string') {
      throw new Error('Only the GitHub marketplace token can be changed from web content');
    }
    const githubToken = patch.githubToken.trim();
    if (githubToken.length > 512) {
      throw new Error('GitHub token is too long');
    }
    const accepted = await confirmNative(event, {
      title: '保存 GitHub Token',
      message: githubToken ? '允许桌面端保存新的 GitHub Token？' : '清除已保存的 GitHub Token？',
      detail: 'Token 仅由桌面主进程用于读取 GitHub 插件目录，不会返回给 Web UI 或插件安装子进程。',
      accept: githubToken ? '保存 Token' : '清除 Token',
    });
    if (!accepted) {
      return configPayload(loadConfig());
    }
    const next = saveConfig({ githubToken });
    return configPayload(next);
  });

  ipcMain.handle('shell:open-external', async (event, url) => {
    requireRendererRole(event, ['boot', 'harness', 'marketplace']);
    if (!isExternalUrl(url)) {
      throw new Error('Invalid URL');
    }
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('shell:pick-workspace', async (event) => {
    requireRendererRole(event, ['boot']);
    const win = getMainWindow();
    const result = await dialog.showOpenDialog(win || undefined, {
      title: configLocale() === 'en' ? 'Choose workspace' : '选择工作区',
      defaultPath: loadConfig().workspace,
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('shell:restart', async (event) => {
    requireRendererRole(event, ['boot', 'harness']);
    await startHarness();
    return dsh.snapshot();
  });

  ipcMain.handle('shell:open-settings', (event) => {
    requireRendererRole(event, ['harness']);
    return openHarnessSettings();
  });

  ipcMain.handle('shell:check-update', (event) => {
    requireRendererRole(event, ['harness']);
    return checkUpdate();
  });

  ipcMain.handle('shell:list-marketplace', async (event, options = {}) => {
    requireRendererRole(event, ['harness', 'marketplace']);
    const config = loadConfig();
    return listMarketplace({
      token: config.githubToken,
      refresh: Boolean(options && options.refresh),
    });
  });

  ipcMain.handle('shell:refresh-marketplace', async (event) => {
    requireRendererRole(event, ['harness', 'marketplace']);
    const config = loadConfig();
    return listMarketplace({ token: config.githubToken, refresh: true });
  });

  ipcMain.handle('shell:list-installed-plugins', (event) => {
    requireRendererRole(event, ['harness', 'marketplace']);
    return listInstalledPlugins();
  });

  registerSealedMarketplaceMutations(ipcMain, requireRendererRole);

  ipcMain.handle('shell:open-marketplace', (event) => {
    requireRendererRole(event, ['harness']);
    return openMarketplace();
  });

  ipcMain.handle('shell:install-update', async (event) => {
    requireRendererRole(event, ['harness']);
    try {
      const update = await checkUpdate();
      if (update.status !== 'available' || !update.assetUrl) {
        return update;
      }
      const accepted = await confirmNative(event, {
        title: '安装桌面更新',
        message: `下载并运行 ${update.assetName || update.latest}？`,
        detail: `来源：${update.repoUrl}\n版本：${update.latest}\n\nWindows 代码签名状态会在安装器启动时由系统显示。`,
        accept: '下载更新',
      });
      if (!accepted) {
        return { ...update, launched: false, cancelled: true };
      }
      return await installUpdate((payload) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('shell:update-progress', payload);
        }
      }, update);
    } catch (error) {
      return {
        status: 'error',
        current: currentVersion(),
        repoUrl: REPO_URL,
        releasesUrl: RELEASES_PAGE,
        htmlUrl: RELEASES_PAGE,
        latest: '',
        assetName: '',
        assetUrl: '',
        launched: false,
        message: error.message || String(error),
      };
    }
  });
}

module.exports = { registerIpc };
