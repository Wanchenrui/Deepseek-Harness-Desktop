const { BrowserWindow, shell, nativeImage } = require('electron');
const { pathToFileURL } = require('url');
const { rendererFile, assetFile, preloadFile } = require('./paths');
const { windowChrome, attachIntegratedChrome, hideNativeMenu, prepareHarnessChrome } = require('./chrome');
const {
  classifyRendererUrl,
  isExternalUrl,
  normalizeHarnessOrigin,
} = require('./security');

let mainWindow = null;
let marketplaceWindow = null;
let harnessOrigin = '';

function rendererPages() {
  return {
    bootUrl: pathToFileURL(rendererFile('boot.html')).href,
    marketplaceUrl: pathToFileURL(rendererFile('marketplace/index.html')).href,
    harnessOrigin,
  };
}

function rendererRole(event) {
  const frame = event?.senderFrame;
  if (!frame || !event.sender || frame.parent) {
    return null;
  }
  return classifyRendererUrl(frame.url, rendererPages());
}

function requireRendererRole(event, allowed) {
  const role = rendererRole(event);
  if (!role || !allowed.includes(role)) {
    throw new Error('Desktop shell IPC denied for this document');
  }
  return role;
}

function openExternal(url) {
  if (isExternalUrl(url)) {
    void shell.openExternal(url);
  }
}

function attachNavigationPolicy(win, allowedRoles) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  const guard = (event, url) => {
    const role = classifyRendererUrl(url, rendererPages());
    const currentRole = classifyRendererUrl(win.webContents.getURL(), rendererPages());
    const returningToBoot = role === 'boot' && currentRole === 'harness';
    if (role && allowedRoles.includes(role) && !returningToBoot) {
      return;
    }
    event.preventDefault();
    openExternal(url);
  };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

function iconImage() {
  const png = nativeImage.createFromPath(assetFile('icon.png'));
  if (!png.isEmpty()) {
    return png;
  }
  const svg = nativeImage.createFromPath(assetFile('icon.svg'));
  return svg.isEmpty() ? undefined : svg;
}

function createMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    ...windowChrome({
      width: 1440,
      height: 920,
      minWidth: 960,
      minHeight: 640,
      show: false,
      icon: iconImage(),
    }),
    webPreferences: {
      preload: preloadFile(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      spellcheck: false,
    },
  });

  attachIntegratedChrome(mainWindow);
  mainWindow.once('ready-to-show', () => {
    hideNativeMenu(mainWindow);
    mainWindow.show();
  });

  attachNavigationPolicy(mainWindow, ['boot', 'harness']);

  return mainWindow;
}

function getMainWindow() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function showBoot() {
  const win = createMainWindow();
  harnessOrigin = '';
  return win.loadFile(rendererFile('boot.html'));
}

function showHarness(baseUrl) {
  const origin = normalizeHarnessOrigin(baseUrl);
  if (!origin) {
    throw new Error(`Harness must use an exact loopback HTTP origin: ${baseUrl}`);
  }
  harnessOrigin = origin;
  const win = createMainWindow();
  prepareHarnessChrome(win);
  return win.loadURL(baseUrl);
}

function showMain() {
  const win = getMainWindow();
  if (!win) {
    return null;
  }
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
  return win;
}

function isHarnessLoaded(win) {
  return Boolean(harnessOrigin)
    && classifyRendererUrl(win?.webContents.getURL(), rendererPages()) === 'harness';
}

function openHarnessSettings(sectionId) {
  const win = showMain();
  if (!win || !isHarnessLoaded(win)) {
    return Promise.resolve(false);
  }
  const section = JSON.stringify(sectionId || '');
  return win.webContents.executeJavaScript(`
    (() => {
      const trigger = document.querySelector('[data-dsh-settings-trigger]');
      if (!trigger) return false;
      if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
      const id = ${section};
      if (!id) return true;
      return new Promise((resolve) => {
        let n = 0;
        const tick = () => {
          const nav = document.querySelector('[data-dsh-settings-section="' + id + '"]');
          if (nav) {
            nav.click();
            resolve(true);
            return;
          }
          if (n++ > 40) {
            resolve(false);
            return;
          }
          requestAnimationFrame(tick);
        };
        tick();
      });
    })()
  `).catch(() => false);
}

function openMarketplaceWindow() {
  if (marketplaceWindow && !marketplaceWindow.isDestroyed()) {
    if (marketplaceWindow.isMinimized()) {
      marketplaceWindow.restore();
    }
    marketplaceWindow.show();
    marketplaceWindow.focus();
    return marketplaceWindow;
  }

  marketplaceWindow = new BrowserWindow({
    ...windowChrome({
      width: 1120,
      height: 780,
      minWidth: 880,
      minHeight: 600,
      show: false,
      icon: iconImage(),
    }),
    webPreferences: {
      preload: preloadFile(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
      spellcheck: false,
    },
  });

  attachIntegratedChrome(marketplaceWindow);
  marketplaceWindow.once('ready-to-show', () => {
    hideNativeMenu(marketplaceWindow);
    marketplaceWindow.show();
  });
  marketplaceWindow.on('closed', () => {
    marketplaceWindow = null;
  });
  attachNavigationPolicy(marketplaceWindow, ['marketplace']);
  marketplaceWindow.loadFile(rendererFile('marketplace/index.html'));
  return marketplaceWindow;
}

function openMarketplace() {
  const win = showMain();
  if (!win || !isHarnessLoaded(win)) {
    return openMarketplaceWindow();
  }
  return openHarnessSettings('plugins').then((opened) => {
    if (!opened) {
      return openMarketplaceWindow();
    }
    return win.webContents.executeJavaScript(`
      (() => {
        return new Promise((resolve) => {
          let n = 0;
          const tick = () => {
            const tab = document.querySelector('[data-dsh-settings-plugin-tab="marketplace"]');
            if (tab) {
              tab.click();
              resolve(true);
              return;
            }
            if (n++ > 60) {
              resolve(false);
              return;
            }
            requestAnimationFrame(tick);
          };
          tick();
        });
      })()
    `).then((selected) => {
      if (!selected) {
        return openMarketplaceWindow();
      }
      return true;
    }).catch(() => openMarketplaceWindow());
  });
}

function sendToBoot(channel, payload) {
  const win = getMainWindow();
  if (!win) {
    return;
  }
  if (classifyRendererUrl(win.webContents.getURL(), rendererPages()) === 'boot') {
    win.webContents.send(channel, payload);
  }
}

module.exports = {
  createMainWindow,
  getMainWindow,
  showBoot,
  showHarness,
  showMain,
  openHarnessSettings,
  openMarketplace,
  sendToBoot,
  iconImage,
  rendererRole,
  requireRendererRole,
};
