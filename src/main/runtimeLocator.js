'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

function isFile(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isFile();
  } catch (_) {
    return false;
  }
}

function getRuntimeRoots(isPackaged, resourcesPath, appRoot) {
  if (isPackaged && resourcesPath) {
    return {
      binDir: path.join(resourcesPath, 'runtime', 'bin'),
      commonDir: path.join(resourcesPath, 'runtime', 'common'),
    };
  }
  const platformFolder = IS_WIN ? 'win-x64' : (IS_MAC ? 'mac-arm64' : 'linux-x64');
  return {
    binDir: path.join(appRoot, 'runtime', platformFolder),
    commonDir: path.join(appRoot, 'runtime', 'common'),
  };
}

class RuntimeLocator {
  constructor({ isPackaged = false, resourcesPath = '', appRoot = path.resolve(__dirname, '../..'), settingsPath = null } = {}) {
    this.isPackaged = isPackaged;
    this.resourcesPath = resourcesPath;
    this.appRoot = appRoot;
    this.settingsPath = settingsPath;
    this.settings = this._loadSettings();
  }

  _loadSettings() {
    if (!this.settingsPath || !isFile(this.settingsPath)) {
      return {
        customAdbPath: '',
        customJavaPath: '',
        customBundletoolJar: '',
        aabKeystorePath: '',
        aabKeystorePassword: '',
        aabKeyAlias: '',
        aabKeyPassword: '',
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
      return {
        customAdbPath: parsed.customAdbPath || '',
        customJavaPath: parsed.customJavaPath || '',
        customBundletoolJar: parsed.customBundletoolJar || '',
        aabKeystorePath: parsed.aabKeystorePath || '',
        aabKeystorePassword: parsed.aabKeystorePassword || '',
        aabKeyAlias: parsed.aabKeyAlias || '',
        aabKeyPassword: parsed.aabKeyPassword || '',
      };
    } catch (_) {
      return {
        customAdbPath: '',
        customJavaPath: '',
        customBundletoolJar: '',
        aabKeystorePath: '',
        aabKeystorePassword: '',
        aabKeyAlias: '',
        aabKeyPassword: '',
      };
    }
  }

  saveSettings(next) {
    this.settings = {
      customAdbPath: (next.customAdbPath || '').trim(),
      customJavaPath: (next.customJavaPath || '').trim(),
      customBundletoolJar: (next.customBundletoolJar || '').trim(),
      aabKeystorePath: (next.aabKeystorePath || '').trim(),
      aabKeystorePassword: next.aabKeystorePassword || '',
      aabKeyAlias: (next.aabKeyAlias || '').trim(),
      aabKeyPassword: next.aabKeyPassword || '',
    };
    if (this.settingsPath) {
      fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true });
      fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8');
    }
    return this.getStatus();
  }

  getSettings() {
    return { ...this.settings };
  }

  _roots() {
    return getRuntimeRoots(this.isPackaged, this.resourcesPath, this.appRoot);
  }

  findAdb() {
    const { binDir } = this._roots();
    const exe = IS_WIN ? 'adb.exe' : 'adb';
    const home = os.homedir();
    const env = process.env;

    const candidates = [
      { path: this.settings.customAdbPath, source: 'custom' },
      { path: path.join(binDir, exe), source: 'bundled' },
      { path: env.ANDROID_HOME ? path.join(env.ANDROID_HOME, 'platform-tools', exe) : '', source: 'system' },
      { path: env.ANDROID_SDK_ROOT ? path.join(env.ANDROID_SDK_ROOT, 'platform-tools', exe) : '', source: 'system' },
      ...(IS_WIN ? [
        { path: path.join(env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', exe), source: 'system' },
      ] : [
        { path: '/opt/homebrew/bin/adb', source: 'system' },
        { path: '/usr/local/bin/adb', source: 'system' },
        { path: path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', exe), source: 'system' },
      ]),
    ];

    for (const dir of (env.PATH || '').split(path.delimiter)) {
      if (dir) candidates.push({ path: path.join(dir, exe), source: 'system' });
    }

    for (const c of candidates) {
      if (isFile(c.path)) {
        return { found: true, path: c.path, source: c.source };
      }
    }
    return { found: false, path: null, source: 'missing' };
  }

  findJava() {
    const { binDir } = this._roots();
    const exe = IS_WIN ? 'java.exe' : 'java';
    const env = process.env;

    const candidates = [
      { path: this.settings.customJavaPath, source: 'custom' },
      { path: path.join(binDir, 'jre', 'bin', exe), source: 'bundled' },
      { path: env.JAVA_HOME ? path.join(env.JAVA_HOME, 'bin', exe) : '', source: 'system' },
      ...(IS_WIN ? [] : [
        { path: '/opt/homebrew/opt/openjdk/bin/java', source: 'system' },
        { path: '/opt/homebrew/opt/openjdk@21/bin/java', source: 'system' },
        { path: '/opt/homebrew/opt/openjdk@17/bin/java', source: 'system' },
        { path: '/opt/homebrew/bin/java', source: 'system' },
        { path: '/usr/bin/java', source: 'system' },
      ]),
    ];

    for (const dir of (env.PATH || '').split(path.delimiter)) {
      if (dir) candidates.push({ path: path.join(dir, exe), source: 'system' });
    }

    for (const c of candidates) {
      if (isFile(c.path)) {
        return { found: true, path: c.path, source: c.source };
      }
    }
    return { found: false, path: null, source: 'missing' };
  }

  findBundletoolJar() {
    const { commonDir } = this._roots();
    const candidates = [
      { path: this.settings.customBundletoolJar, source: 'custom' },
      { path: path.join(commonDir, 'bundletool-all.jar'), source: 'bundled' },
    ];

    // Fallback: Homebrew bundletool jar on macOS dev machine
    if (IS_MAC) {
      const cellarDir = '/opt/homebrew/Cellar/bundletool';
      try {
        if (fs.existsSync(cellarDir)) {
          for (const ver of fs.readdirSync(cellarDir).sort().reverse()) {
            candidates.push({
              path: path.join(cellarDir, ver, 'libexec', 'bundletool-all.jar'),
              source: 'system',
            });
          }
        }
      } catch (_) {}
    }

    for (const c of candidates) {
      if (isFile(c.path)) {
        return { found: true, path: c.path, source: c.source };
      }
    }
    return { found: false, path: null, source: 'missing' };
  }

  findKeystore() {
    // 1. User custom keystore
    if (isFile(this.settings.aabKeystorePath) && this.settings.aabKeyAlias) {
      return {
        isCustom: true,
        path: this.settings.aabKeystorePath,
        storePass: this.settings.aabKeystorePassword,
        alias: this.settings.aabKeyAlias,
        keyPass: this.settings.aabKeyPassword || this.settings.aabKeystorePassword,
      };
    }

    // 2. Bundled debug.keystore (out-of-the-box!)
    const { commonDir } = this._roots();
    const bundledKs = path.join(commonDir, 'debug.keystore');
    if (isFile(bundledKs)) {
      return {
        isCustom: false,
        path: bundledKs,
        storePass: 'android',
        alias: 'androiddebugkey',
        keyPass: 'android',
      };
    }

    // 3. ~/.android/debug.keystore
    const homeDebugKs = path.join(os.homedir(), '.android', 'debug.keystore');
    if (isFile(homeDebugKs)) {
      return {
        isCustom: false,
        path: homeDebugKs,
        storePass: 'android',
        alias: 'androiddebugkey',
        keyPass: 'android',
      };
    }

    return null;
  }

  getStatus() {
    const adb = this.findAdb();
    const java = this.findJava();
    const bundletool = this.findBundletoolJar();
    const keystore = this.findKeystore();
    return {
      platform: process.platform,
      arch: process.arch,
      adb,
      java,
      bundletool,
      aabReady: java.found && bundletool.found,
      allReady: adb.found && java.found && bundletool.found,
      keystoreMode: keystore ? (keystore.isCustom ? 'custom' : 'debug') : 'none',
      keystorePath: keystore ? keystore.path : null,
      settings: this.getSettings(),
    };
  }
}

module.exports = { RuntimeLocator };
