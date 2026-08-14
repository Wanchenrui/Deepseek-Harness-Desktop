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
const {
  listInstalledPlugins,
  installPlugin,
  pinInstallSpec,
  uninstallPlugin,
} = require('./marketplace-install');
const {
  isExternalUrl,
  isPluginPackageName,
  normalizeAllowBuildKeys,
  parseGithubInstallSpec,
  sameStringSet,
} = require('./security');

const ALLOW_BUILD_CHALLENGE_MS = 5 * 60 * 1000;
const pendingAllowBuilds = new Map();
let mutationActive = false;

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

function sendPluginProgress(event, payload) {
  if (event?.sender && !event.sender.isDestroyed()) {
    event.sender.send('shell:plugin-progress', payload);
  }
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

function challengeId(event) {
  return event.sender.id;
}

function rememberAllowBuilds(event, value) {
  const id = challengeId(event);
  pendingAllowBuilds.set(id, value);
  event.sender.once('destroyed', () => pendingAllowBuilds.delete(id));
}

function installedPlugin(name) {
  return listInstalledPlugins().plugins.some((row) => row.name === name);
}

async function runMutation(action) {
  if (mutationActive) {
    return { ok: false, error: '另一项桌面变更正在执行，请稍后重试' };
  }
  mutationActive = true;
  try {
    return await action();
  } finally {
    mutationActive = false;
  }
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

  ipcMain.handle('shell:install-plugin', (event, spec, options = {}) => runMutation(async () => {
    requireRendererRole(event, ['harness', 'marketplace']);
    const parsed = parseGithubInstallSpec(spec);
    if (!parsed) {
      return { ok: false, error: '桌面插件市场只接受 github:owner/repo 安装规格' };
    }
    const config = loadConfig();
    const requestedAllowBuilds = normalizeAllowBuildKeys(options?.allowBuilds);
    let pinned = '';
    if (requestedAllowBuilds.length) {
      const challenge = pendingAllowBuilds.get(challengeId(event));
      if (!challenge
        || challenge.expiresAt < Date.now()
        || challenge.requestedSpec !== parsed.spec
        || !sameStringSet(challenge.keys, requestedAllowBuilds)) {
        pendingAllowBuilds.delete(challengeId(event));
        return { ok: false, error: '允许构建脚本的确认已失效，请重新安装' };
      }
      pinned = challenge.pinnedSpec;
      const accepted = await confirmNative(event, {
        title: '允许插件构建脚本',
        message: `允许 ${pinned} 在本机执行以下构建脚本？`,
        detail: requestedAllowBuilds.join('\n'),
        accept: '允许并重试',
      });
      if (!accepted) {
        return { ok: false, cancelled: true, error: '用户取消允许构建脚本' };
      }
      pendingAllowBuilds.delete(challengeId(event));
    } else {
      pinned = await pinInstallSpec(parsed.spec, config.githubToken);
      const pinnedSpec = parseGithubInstallSpec(pinned);
      if (!pinnedSpec || !/^[0-9a-f]{40}$/i.test(pinnedSpec.ref)) {
        return { ok: false, error: '无法把插件来源锁定到完整 Git commit，安装已中止' };
      }
      const accepted = await confirmNative(event, {
        title: '安装社区插件',
        message: `从固定 Git commit 安装插件？`,
        detail: `${pinned}\n\n插件代码会以当前用户权限在本机运行；安装阶段不会继承桌面 API Key、Token、密码或其他凭据环境变量。安装后插件进入 Harness 进程，可能访问工作区与已授权能力。只安装你信任的仓库。`,
        accept: '安装插件',
      });
      if (!accepted) {
        return { ok: false, cancelled: true, error: '用户取消安装' };
      }
    }
    const result = await installPlugin(pinned, {
      token: config.githubToken,
      allowBuilds: requestedAllowBuilds,
      onProgress: (payload) => sendPluginProgress(event, payload),
    });
    if (result.needsAllowBuilds) {
      const keys = normalizeAllowBuildKeys(result.allowBuilds);
      if (!keys.length) {
        return {
          ...result,
          needsAllowBuilds: false,
          error: 'pnpm 请求执行构建脚本，但未能安全识别 allowBuilds key；安装已停止',
        };
      }
      rememberAllowBuilds(event, {
        requestedSpec: parsed.spec,
        pinnedSpec: pinned,
        keys,
        expiresAt: Date.now() + ALLOW_BUILD_CHALLENGE_MS,
      });
      result.allowBuilds = keys;
    }
    if (result.ok && typeof startHarness === 'function') {
      sendPluginProgress(event, { phase: 'restart', line: '正在重启 Harness' });
      await startHarness();
    }
    return result;
  }));

  ipcMain.handle('shell:uninstall-plugin', (event, name) => runMutation(async () => {
    requireRendererRole(event, ['harness', 'marketplace']);
    if (!isPluginPackageName(name) || !installedPlugin(name)) {
      return { ok: false, error: '只能卸载当前 web profile 中已安装的插件' };
    }
    const accepted = await confirmNative(event, {
      title: '卸载社区插件',
      message: `从 web profile 卸载 ${name}？`,
      detail: '卸载完成后 Harness 将自动重启。',
      accept: '卸载插件',
    });
    if (!accepted) {
      return { ok: false, cancelled: true, error: '用户取消卸载' };
    }
    const result = await uninstallPlugin(name, {
      onProgress: (payload) => sendPluginProgress(event, payload),
    });
    if (result.ok && typeof startHarness === 'function') {
      sendPluginProgress(event, { phase: 'restart', line: '正在重启 Harness' });
      await startHarness();
    }
    return result;
  }));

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
