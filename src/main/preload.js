'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('apkmApi', {
  pickPackage: () => ipcRenderer.invoke('dialog:pick-package'),
  pickFile: (title) => ipcRenderer.invoke('dialog:pick-file', title),
  analyzePackage: (filePath) => ipcRenderer.invoke('package:analyze', filePath),
  listDevices: () => ipcRenderer.invoke('adb:list-devices'),
  matchSplits: (splits, device) => ipcRenderer.invoke('adb:match-splits', { splits, device }),
  installPackage: (payload) => ipcRenderer.invoke('adb:install', payload),
  getRuntimeStatus: () => ipcRenderer.invoke('runtime:status'),
  saveSettings: (settings) => ipcRenderer.invoke('runtime:save-settings', settings),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onInstallLog: (cb) => {
    const listener = (_evt, line) => cb(line);
    ipcRenderer.on('install:log', listener);
    return () => ipcRenderer.removeListener('install:log', listener);
  },
  onOpenFile: (cb) => {
    const listener = (_evt, filePath) => cb(filePath);
    ipcRenderer.on('app:open-file', listener);
    return () => ipcRenderer.removeListener('app:open-file', listener);
  },
});
