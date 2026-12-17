'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const { analyzePackage, cleanupDirectory, detectFormat } = require('./packageAnalyzer');
const { RuntimeLocator } = require('./runtimeLocator');
const { listDevices, matchSplitsForDevice, installPackage } = require('./adbManager');

let mainWindow = null;
let runtimeLocator = null;
let currentPackageInfo = null;
let pendingOpenFile = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1020,
    height: 740,
    minWidth: 880,
    minHeight: 620,
    title: 'ApkmTool — Android 安装包分析与安装工具',
    backgroundColor: '#12151a',
    icon: path.join(__dirname, '../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingOpenFile) {
      const fileToOpen = pendingOpenFile;
      pendingOpenFile = null;
      mainWindow.webContents.send('app:open-file', fileToOpen);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Handle CLI arg file open (Windows double-click / drag onto exe)
function extractArgPackageFile(argv) {
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    if (detectFormat(arg)) return arg;
  }
  return null;
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const file = extractArgPackageFile(argv);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (file) mainWindow.webContents.send('app:open-file', file);
    }
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (!detectFormat(filePath)) return;
    if (mainWindow && mainWindow.webContents) {
      mainWindow.webContents.send('app:open-file', filePath);
    } else {
      pendingOpenFile = filePath;
    }
  });

  app.whenReady().then(() => {
    runtimeLocator = new RuntimeLocator({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appRoot: path.resolve(__dirname, '../..'),
      settingsPath: path.join(app.getPath('userData'), 'settings.json'),
    });

    pendingOpenFile = pendingOpenFile || extractArgPackageFile(process.argv);
    registerIpcHandlers();
    createWindow();
  });

  app.on('window-all-closed', () => {
    cleanupDirectory(currentPackageInfo?.extractedDirectory);
    currentPackageInfo = null;
    app.quit();
  });

  app.on('before-quit', () => {
    cleanupDirectory(currentPackageInfo?.extractedDirectory);
    currentPackageInfo = null;
  });
}

function registerIpcHandlers() {
  ipcMain.handle('dialog:pick-package', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Android 安装包',
      properties: ['openFile'],
      filters: [
        { name: 'Android 安装包', extensions: ['apk', 'apkm', 'apkx', 'xapk', 'apks', 'aab'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:pick-file', async (_evt, title) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: title || '选择文件',
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('package:analyze', async (_evt, filePath) => {
    const oldDir = currentPackageInfo?.extractedDirectory;
    try {
      const info = analyzePackage(filePath);
      currentPackageInfo = info;
      cleanupDirectory(oldDir);
      return { ok: true, data: info };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('adb:list-devices', async () => {
    try {
      const devices = await listDevices(runtimeLocator);
      return { ok: true, data: devices };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('adb:match-splits', async (_evt, { splits, device }) => {
    return matchSplitsForDevice(splits, device);
  });

  ipcMain.handle('adb:install', async (_evt, { selectedApkPaths, device, options }) => {
    if (!currentPackageInfo) {
      return { ok: false, error: '当前未加载任何安装包。' };
    }
    try {
      await installPackage({
        runtimeLocator,
        packageInfo: currentPackageInfo,
        selectedApkPaths,
        device,
        options,
        onLog: (line) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('install:log', line);
          }
        },
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('runtime:status', async () => {
    return runtimeLocator.getStatus();
  });

  ipcMain.handle('runtime:save-settings', async (_evt, nextSettings) => {
    return runtimeLocator.saveSettings(nextSettings);
  });

  ipcMain.handle('clipboard:write', async (_evt, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
}
