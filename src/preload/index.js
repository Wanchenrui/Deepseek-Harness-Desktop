const { contextBridge, ipcRenderer } = require('electron');
const { createShellSurface } = require('./surface');

contextBridge.exposeInMainWorld('shell', createShellSurface(ipcRenderer));
