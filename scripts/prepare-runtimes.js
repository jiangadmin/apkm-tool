'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const commonDir = path.join(projectRoot, 'runtime', 'common');
const macDir = path.join(projectRoot, 'runtime', 'mac-arm64');
const winDir = path.join(projectRoot, 'runtime', 'win-x64');

fs.mkdirSync(commonDir, { recursive: true });
fs.mkdirSync(macDir, { recursive: true });
fs.mkdirSync(winDir, { recursive: true });

function copyFileIfPresent(candidates, dest) {
  for (const src of candidates) {
    if (src && fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
      return src;
    }
  }
  return null;
}

const onlyMac = process.argv.includes('--mac-only');
const onlyWin = process.argv.includes('--win-only');
const wantMac = !onlyWin;
const wantWin = !onlyMac;

// 1. Common: bundletool-all.jar
const btDest = path.join(commonDir, 'bundletool-all.jar');
if (!fs.existsSync(btDest)) {
  const btCandidates = [];
  if (fs.existsSync('/opt/homebrew/Cellar/bundletool')) {
    for (const v of fs.readdirSync('/opt/homebrew/Cellar/bundletool').sort().reverse()) {
      btCandidates.push(`/opt/homebrew/Cellar/bundletool/${v}/libexec/bundletool-all.jar`);
    }
  }
  const copied = copyFileIfPresent(btCandidates, btDest);
  if (copied) {
    console.log('✓ Copied bundletool-all.jar from', copied);
  } else {
    console.log('! bundletool-all.jar not found locally — downloading from GitHub...');
    execFileSync('curl', ['-fL', '-o', btDest, 'https://github.com/google/bundletool/releases/download/1.18.1/bundletool-all-1.18.1.jar'], { stdio: 'inherit' });
  }
} else {
  console.log('✓ runtime/common/bundletool-all.jar already present');
}

// 2. Common: pre-generated debug.keystore
const ksDest = path.join(commonDir, 'debug.keystore');
if (!fs.existsSync(ksDest)) {
  const keytool = ['/opt/homebrew/opt/openjdk@17/bin/keytool', '/opt/homebrew/opt/openjdk/bin/keytool', 'keytool']
    .find((p) => p === 'keytool' || fs.existsSync(p));
  execFileSync(keytool, [
    '-genkeypair', '-noprompt',
    '-keystore', ksDest,
    '-storepass', 'android',
    '-alias', 'androiddebugkey',
    '-keypass', 'android',
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10000',
    '-dname', 'CN=Android Debug,O=Android,C=US',
  ], { stdio: 'inherit' });
  console.log('✓ Generated runtime/common/debug.keystore');
} else {
  console.log('✓ runtime/common/debug.keystore already present');
}

// 3. macOS arm64: adb + minimal jlink JRE
if (wantMac) {
const macAdbDest = path.join(macDir, 'adb');
if (!fs.existsSync(macAdbDest)) {
  const copied = copyFileIfPresent([
    '/opt/homebrew/Caskroom/android-platform-tools/35.0.2/platform-tools/adb',
    '/opt/homebrew/bin/adb',
    `${process.env.HOME}/Library/Android/sdk/platform-tools/adb`,
  ], macAdbDest);
  if (copied) {
    fs.chmodSync(macAdbDest, 0o755);
    console.log('✓ Copied macOS adb from', copied);
  } else {
    const tmpZip = '/tmp/platform-tools-darwin.zip';
    const tmpExtract = '/tmp/platform-tools-darwin';
    console.log('==> Downloading official macOS platform-tools (adb)...');
    execFileSync('curl', ['-fL', '-o', tmpZip, 'https://dl.google.com/android/repository/platform-tools-latest-darwin.zip'], { stdio: 'inherit' });
    fs.rmSync(tmpExtract, { recursive: true, force: true });
    execFileSync('unzip', ['-q', '-o', tmpZip, '-d', tmpExtract]);
    fs.copyFileSync(path.join(tmpExtract, 'platform-tools', 'adb'), macAdbDest);
    fs.chmodSync(macAdbDest, 0o755);
    fs.rmSync(tmpZip, { force: true });
    fs.rmSync(tmpExtract, { recursive: true, force: true });
    console.log('✓ Downloaded and bundled macOS adb');
  }
} else {
  console.log('✓ runtime/mac-arm64/adb already present');
}

const macJreDir = path.join(macDir, 'jre');
if (!fs.existsSync(path.join(macJreDir, 'bin', 'java'))) {
  const jlink = [
    process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'jlink') : '',
    '/opt/homebrew/opt/openjdk@17/bin/jlink',
    '/opt/homebrew/opt/openjdk/bin/jlink',
  ].find((p) => p && fs.existsSync(p));

  if (jlink) {
    fs.rmSync(macJreDir, { recursive: true, force: true });
    execFileSync(jlink, [
      '--add-modules', 'java.base,java.logging,java.xml,java.desktop,jdk.zipfs,jdk.crypto.ec',
      '--strip-debug',
      '--no-man-pages',
      '--no-header-files',
      '--compress=2',
      '--output', macJreDir,
    ], { stdio: 'inherit' });
    console.log('✓ Built minimal macOS arm64 JRE at runtime/mac-arm64/jre');
  } else {
    const tmpTar = '/tmp/temurin17-mac-arm64-jre.tar.gz';
    const tmpExtract = '/tmp/temurin17-mac-arm64-jre';
    console.log('==> Downloading official Adoptium Temurin 17 JRE (macOS arm64)...');
    execFileSync('curl', [
      '-fL', '-o', tmpTar,
      'https://api.adoptium.net/v3/binary/latest/17/ga/mac/aarch64/jre/hotspot/normal/eclipse',
    ], { stdio: 'inherit' });
    fs.rmSync(tmpExtract, { recursive: true, force: true });
    fs.mkdirSync(tmpExtract, { recursive: true });
    execFileSync('tar', ['-xzf', tmpTar, '-C', tmpExtract]);
    const topDir = fs.readdirSync(tmpExtract).find((d) => fs.statSync(path.join(tmpExtract, d)).isDirectory());
    const homeDir = path.join(tmpExtract, topDir, 'Contents', 'Home');
    fs.rmSync(macJreDir, { recursive: true, force: true });
    fs.cpSync(fs.existsSync(homeDir) ? homeDir : path.join(tmpExtract, topDir), macJreDir, { recursive: true });
    fs.rmSync(tmpTar, { force: true });
    fs.rmSync(tmpExtract, { recursive: true, force: true });
    console.log('✓ Downloaded macOS arm64 JRE at runtime/mac-arm64/jre');
  }
} else {
  console.log('✓ runtime/mac-arm64/jre already present');
}
}

// 4. Windows x64: adb.exe + DLLs + minimal Temurin 17 JRE (requires network if not cached)
if (wantWin) {
const winAdbDest = path.join(winDir, 'adb.exe');
if (!fs.existsSync(winAdbDest)) {
  const tmpZip = '/tmp/platform-tools-windows.zip';
  const tmpExtract = '/tmp/platform-tools-windows';
  console.log('==> Downloading official Windows platform-tools (adb.exe)...');
  execFileSync('curl', ['-fL', '-o', tmpZip, 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip'], { stdio: 'inherit' });
  fs.rmSync(tmpExtract, { recursive: true, force: true });
  execFileSync('unzip', ['-q', '-o', tmpZip, '-d', tmpExtract]);
  for (const file of ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll']) {
    fs.copyFileSync(path.join(tmpExtract, 'platform-tools', file), path.join(winDir, file));
  }
  fs.rmSync(tmpZip, { force: true });
  fs.rmSync(tmpExtract, { recursive: true, force: true });
  console.log('✓ Bundled Windows adb.exe + DLLs');
} else {
  console.log('✓ runtime/win-x64/adb.exe already present');
}

const winJreDir = path.join(winDir, 'jre');
if (!fs.existsSync(path.join(winJreDir, 'bin', 'java.exe'))) {
  const tmpZip = '/tmp/temurin17-win-x64-jre.zip';
  const tmpExtract = '/tmp/temurin17-win-x64-jre';
  console.log('==> Downloading official Adoptium Temurin 17 JRE (Windows x64)...');
  execFileSync('curl', [
    '-fL', '-o', tmpZip,
    'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jre/hotspot/normal/eclipse',
  ], { stdio: 'inherit' });
  fs.rmSync(tmpExtract, { recursive: true, force: true });
  execFileSync('unzip', ['-q', '-o', tmpZip, '-d', tmpExtract]);
  const topDir = fs.readdirSync(tmpExtract).find((d) => fs.statSync(path.join(tmpExtract, d)).isDirectory());
  if (!topDir) throw new Error('Unexpected Windows JRE archive layout');
  fs.rmSync(winJreDir, { recursive: true, force: true });
  fs.cpSync(path.join(tmpExtract, topDir), winJreDir, { recursive: true });
  // Trim legal/man docs to keep package lean
  for (const trim of ['legal', 'man']) {
    fs.rmSync(path.join(winJreDir, trim), { recursive: true, force: true });
  }
  fs.rmSync(tmpZip, { force: true });
  fs.rmSync(tmpExtract, { recursive: true, force: true });
  console.log('✓ Bundled Windows x64 JRE at runtime/win-x64/jre');
} else {
  console.log('✓ runtime/win-x64/jre already present');
}
}

console.log('\nRuntime preparation step complete!');
