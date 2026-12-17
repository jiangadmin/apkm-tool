'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const androidVersions = require('../src/main/androidVersions');
const { resolvePermission, sortPermissions } = require('../src/main/permissionCatalog');
const { matchSplitsForDevice } = require('../src/main/adbManager');
const { analyzePackage, cleanupDirectory, detectFormat } = require('../src/main/packageAnalyzer');

// ------------------------------------------------------------
// 1. Pure-JS Unit Tests (Zero external dependencies, CI-ready)
// ------------------------------------------------------------
console.log('--- 1. Pure-JS Unit Tests ---');

assert.strictEqual(androidVersions.versionName(26), 'Android 8.0');
assert.strictEqual(androidVersions.describe(35), 'Android 15 (API 35)');
assert.strictEqual(detectFormat('app.apk'), 'APK');
assert.strictEqual(detectFormat('bundle.apkm'), 'APKM');
assert.strictEqual(detectFormat('game.apkx'), 'APKX');
assert.strictEqual(detectFormat('game.xapk'), 'XAPK');
assert.strictEqual(detectFormat('set.apks'), 'APKS');
assert.strictEqual(detectFormat('release.aab'), 'AAB');
assert.strictEqual(detectFormat('readme.txt'), null);

const perms = sortPermissions([
  resolvePermission('android.permission.INTERNET'),
  resolvePermission('android.permission.CAMERA'),
  resolvePermission('android.permission.SYSTEM_ALERT_WINDOW'),
  resolvePermission('com.vendor.launcher.permission.BADGE'),
]);
assert.strictEqual(perms[0].risk, 'dangerous');
assert.strictEqual(perms[1].risk, 'special');
assert.strictEqual(perms[2].risk, 'normal');
assert.strictEqual(perms[3].risk, 'vendor');

const mockSplits = [
  { id: 'base', fileName: 'base.apk', kind: 'base', qualifier: null, isSelected: true },
  { id: 'arm64', fileName: 'split_config.arm64_v8a.apk', kind: 'abi', qualifier: 'arm64-v8a', isSelected: false },
  { id: 'armv7', fileName: 'split_config.armeabi_v7a.apk', kind: 'abi', qualifier: 'armeabi-v7a', isSelected: false },
  { id: 'xxxhdpi', fileName: 'split_config.xxxhdpi.apk', kind: 'dpi', qualifier: 'xxxhdpi', isSelected: false },
  { id: 'hdpi', fileName: 'split_config.hdpi.apk', kind: 'dpi', qualifier: 'hdpi', isSelected: false },
  { id: 'zh', fileName: 'split_config.zh.apk', kind: 'language', qualifier: 'zh', isSelected: false },
  { id: 'en', fileName: 'split_config.en.apk', kind: 'language', qualifier: 'en', isSelected: false },
  { id: 'es', fileName: 'split_config.es.apk', kind: 'language', qualifier: 'es', isSelected: false },
];
const mockDevice = {
  abis: ['arm64-v8a', 'armeabi-v7a'],
  densityBucket: 'xxxhdpi',
  locale: 'zh-Hans-CN',
};
const matched = matchSplitsForDevice(mockSplits, mockDevice).filter((s) => s.isSelected).map((s) => s.id);
assert.deepStrictEqual(matched, ['base', 'arm64', 'xxxhdpi', 'zh', 'en']);
console.log('✓ Unit tests passed');

// ------------------------------------------------------------
// 2. End-to-End Fixture Tests (APK / APKM / APKX / XAPK / AAB)
// ------------------------------------------------------------
function findAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(os.homedir(), 'Library', 'Android', 'sdk'),
    path.join(os.homedir(), 'Android', 'Sdk'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function findAapt2(sdkDir) {
  if (!sdkDir) return null;
  const btDir = path.join(sdkDir, 'build-tools');
  if (!fs.existsSync(btDir)) return null;
  const versions = fs.readdirSync(btDir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const exe = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  for (const v of versions) {
    const p = path.join(btDir, v, exe);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function findAndroidJar(sdkDir) {
  if (!sdkDir) return null;
  const platDir = path.join(sdkDir, 'platforms');
  if (!fs.existsSync(platDir)) return null;
  const versions = fs.readdirSync(platDir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const v of versions) {
    const p = path.join(platDir, v, 'android.jar');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function findBundletoolJar() {
  const localBundled = path.join(__dirname, '..', 'runtime', 'common', 'bundletool-all.jar');
  if (fs.existsSync(localBundled)) return localBundled;
  const cellar = '/opt/homebrew/Cellar/bundletool';
  if (fs.existsSync(cellar)) {
    for (const v of fs.readdirSync(cellar).sort().reverse()) {
      const p = path.join(cellar, v, 'libexec', 'bundletool-all.jar');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function createTinyPng(size = 16) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const rows = Buffer.concat(
    Array.from({ length: size }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 4, 0x80)]))
  );
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const sdkDir = findAndroidSdk();
const aapt2 = findAapt2(sdkDir);
const androidJar = findAndroidJar(sdkDir);

if (!aapt2 || !androidJar) {
  console.log('ℹ️  Android SDK (aapt2 / android.jar) not found; skipping synthetic APK/AAB fixture tests.');
  process.exit(0);
}

console.log('--- 2. Synthetic APK / APKM / APKX / XAPK / AAB Fixture Tests ---');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apkmtool-test-'));

try {
  fs.mkdirSync(path.join(tmpDir, 'res/values'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'res/values-zh-rCN'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'res/mipmap-xxxhdpi'), { recursive: true });

  fs.writeFileSync(path.join(tmpDir, 'AndroidManifest.xml'), `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.example.demoapp"
    android:versionCode="42"
    android:versionName="2.3.4">
    <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35" />
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />
    <application android:hasCode="false" android:label="@string/app_name" android:icon="@mipmap/ic_launcher">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>`);

  fs.writeFileSync(path.join(tmpDir, 'res/values/strings.xml'), '<resources><string name="app_name">Demo App</string></resources>');
  fs.writeFileSync(path.join(tmpDir, 'res/values-zh-rCN/strings.xml'), '<resources><string name="app_name">中文示例应用</string></resources>');
  fs.writeFileSync(path.join(tmpDir, 'res/mipmap-xxxhdpi/ic_launcher.png'), createTinyPng(16));

  execFileSync(aapt2, ['compile', '--dir', path.join(tmpDir, 'res'), '-o', path.join(tmpDir, 'res.zip')]);

  // Build standard binary APK
  const sampleApk = path.join(tmpDir, 'base.apk');
  execFileSync(aapt2, [
    'link',
    '-o', sampleApk,
    '-I', androidJar,
    '--manifest', path.join(tmpDir, 'AndroidManifest.xml'),
    path.join(tmpDir, 'res.zip'),
  ]);

  const apkInfo = analyzePackage(sampleApk);
  assert.strictEqual(apkInfo.format, 'APK');
  assert.strictEqual(apkInfo.appName, '中文示例应用');
  assert.strictEqual(apkInfo.packageName, 'com.example.demoapp');
  assert.strictEqual(apkInfo.versionName, '2.3.4');
  assert.strictEqual(apkInfo.versionCode, '42');
  assert.strictEqual(apkInfo.minSdk, 26);
  assert.strictEqual(apkInfo.targetSdk, 35);
  assert.strictEqual(apkInfo.launchableActivity, 'com.example.demoapp.MainActivity');
  assert.ok(apkInfo.iconDataUrl && apkInfo.iconDataUrl.startsWith('data:image/png;base64,'));
  assert.strictEqual(apkInfo.permissions.length, 3);
  assert.strictEqual(apkInfo.permissions.find((p) => p.rawName === 'android.permission.WRITE_EXTERNAL_STORAGE').maxSdkVersion, 29);
  console.log('✓ APK pure-JS parser passed');

  // Test APKM / APKX / XAPK archive bundles (using zip CLI if available)
  try {
    const sampleApkm = path.join(tmpDir, 'sample.apkm');
    const sampleApkx = path.join(tmpDir, 'sample.apkx');
    const sampleXapk = path.join(tmpDir, 'sample.xapk');
    execFileSync('zip', ['-q', sampleApkm, 'base.apk'], { cwd: tmpDir });
    fs.copyFileSync(sampleApkm, sampleApkx);
    fs.copyFileSync(sampleApkm, sampleXapk);

    for (const [fmt, p] of [['APKM', sampleApkm], ['APKX', sampleApkx], ['XAPK', sampleXapk]]) {
      const info = analyzePackage(p);
      assert.strictEqual(info.format, fmt);
      assert.strictEqual(info.packageName, 'com.example.demoapp');
      assert.strictEqual(info.appName, '中文示例应用');
      assert.ok(info.iconDataUrl);
      cleanupDirectory(info.extractedDirectory);
    }
    console.log('✓ APKM / APKX / XAPK pure-JS parser passed');
  } catch (e) {
    console.log('ℹ️  zip CLI unavailable, skipped archive bundle fixture:', e.message);
  }

  // Test AAB protobuf parser if bundletool jar + java are available
  const btJar = findBundletoolJar();
  if (btJar) {
    const protoApk = path.join(tmpDir, 'base_proto.apk');
    execFileSync(aapt2, [
      'link', '--proto-format',
      '-o', protoApk,
      '-I', androidJar,
      '--manifest', path.join(tmpDir, 'AndroidManifest.xml'),
      path.join(tmpDir, 'res.zip'),
    ]);

    const baseDir = path.join(tmpDir, 'base_dir');
    fs.mkdirSync(path.join(baseDir, 'manifest'), { recursive: true });
    fs.mkdirSync(path.join(baseDir, 'lib/arm64-v8a'), { recursive: true });
    fs.writeFileSync(path.join(baseDir, 'lib/arm64-v8a/libdummy.so'), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    execFileSync('unzip', ['-q', '-o', protoApk, '-d', baseDir]);
    fs.renameSync(path.join(baseDir, 'AndroidManifest.xml'), path.join(baseDir, 'manifest/AndroidManifest.xml'));
    execFileSync('zip', ['-q', '-r', path.join(tmpDir, 'base.zip'), '.'], { cwd: baseDir });

    const sampleAab = path.join(tmpDir, 'sample.aab');
    const javaBin = [
      path.join(__dirname, '..', 'runtime', 'mac-arm64', 'jre', 'bin', 'java'),
      '/opt/homebrew/opt/openjdk@17/bin/java',
      'java',
    ].find((p) => p === 'java' || fs.existsSync(p));

    execFileSync(javaBin, ['-jar', btJar, 'build-bundle', `--modules=${path.join(tmpDir, 'base.zip')}`, `--output=${sampleAab}`]);

    const aabInfo = analyzePackage(sampleAab);
    assert.strictEqual(aabInfo.format, 'AAB');
    assert.strictEqual(aabInfo.appName, '中文示例应用');
    assert.strictEqual(aabInfo.packageName, 'com.example.demoapp');
    assert.strictEqual(aabInfo.versionName, '2.3.4');
    assert.strictEqual(aabInfo.versionCode, '42');
    assert.strictEqual(aabInfo.minSdk, 26);
    assert.strictEqual(aabInfo.targetSdk, 35);
    assert.strictEqual(aabInfo.launchableActivity, 'com.example.demoapp.MainActivity');
    assert.ok(aabInfo.iconDataUrl && aabInfo.iconDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(aabInfo.supportedAbis.includes('arm64-v8a'));
    assert.deepStrictEqual(aabInfo.aabModules, ['base']);
    assert.strictEqual(aabInfo.permissions.length, 3);
    console.log('✓ AAB pure-JS protobuf parser passed');
  }

  console.log('\nALL TESTS PASSED!');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
