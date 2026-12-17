'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

function runProcess(executable, args, { onOutput = null, env = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true,
      env: { ...process.env, ...(env || {}) },
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (onOutput) onOutput(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      if (onOutput) onOutput(text);
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
      resolve({ exitCode: code ?? -1, stdout, stderr, combined });
    });
  });
}

function densityToBucket(density) {
  if (!density) return null;
  if (density < 140) return 'ldpi';
  if (density < 190) return 'mdpi';
  if (density < 225) return 'tvdpi';
  if (density < 280) return 'hdpi';
  if (density < 400) return 'xhdpi';
  if (density < 560) return 'xxhdpi';
  return 'xxxhdpi';
}

function stateDescription(state) {
  switch (state) {
    case 'device': return '已连接';
    case 'unauthorized': return '未授权（请在手机上允许 USB 调试）';
    case 'offline': return '离线';
    default: return state;
  }
}

function explainInstallError(output) {
  if (output.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE')) {
    return `签名冲突（INSTALL_FAILED_UPDATE_INCOMPATIBLE）：手机上已存在不同签名的同包名应用，请先卸载旧版本后再安装。\n\n原始输出：\n${output}`;
  }
  if (output.includes('INSTALL_FAILED_VERSION_DOWNGRADE')) {
    return `版本降级被拒绝（INSTALL_FAILED_VERSION_DOWNGRADE）：手机上已安装更高版本。请勾选“允许降级 (-d)”或先卸载旧版本。\n\n原始输出：\n${output}`;
  }
  if (output.includes('INSTALL_FAILED_NO_MATCHING_ABIS')) {
    return `CPU 架构不兼容（INSTALL_FAILED_NO_MATCHING_ABIS）：安装包不包含当前手机支持的原生库架构。\n\n原始输出：\n${output}`;
  }
  if (output.includes('INSTALL_FAILED_OLDER_SDK')) {
    return `Android 系统版本过低（INSTALL_FAILED_OLDER_SDK）：当前设备系统低于此安装包要求的最低版本。\n\n原始输出：\n${output}`;
  }
  if (output.includes('INSTALL_FAILED_USER_RESTRICTED')) {
    return `用户或系统拦截（INSTALL_FAILED_USER_RESTRICTED）：请在手机屏幕确认允许 USB 安装，或在开发者选项中开启“USB 安装”。\n\n原始输出：\n${output}`;
  }
  if (output.includes('INSTALL_FAILED_INSUFFICIENT_STORAGE')) {
    return `手机存储空间不足（INSTALL_FAILED_INSUFFICIENT_STORAGE）。\n\n原始输出：\n${output}`;
  }
  return `安装失败：\n${output || '未知错误'}`;
}

async function queryDeviceDetails(adbPath, serial) {
  const shellCmd = [
    'echo "MODEL=$(getprop ro.product.model)"',
    'echo "BRAND=$(getprop ro.product.brand)"',
    'echo "RELEASE=$(getprop ro.build.version.release)"',
    'echo "SDK=$(getprop ro.build.version.sdk)"',
    'echo "ABIS=$(getprop ro.product.cpu.abilist)"',
    'echo "LOCALE=$(getprop persist.sys.locale)"',
    'echo "LOCALE2=$(getprop ro.product.locale)"',
    'wm density',
  ].join('; ');

  const res = await runProcess(adbPath, ['-s', serial, 'shell', shellCmd]);
  if (res.exitCode !== 0) {
    return { model: '', androidVersion: '', sdkVersion: null, abis: [], density: null, locale: '' };
  }

  let brand = '';
  let rawModel = '';
  let androidVersion = '';
  let sdkVersion = null;
  let abis = [];
  let locale = '';
  let locale2 = '';
  let physicalDensity = null;
  let overrideDensity = null;

  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('MODEL=')) rawModel = line.slice(6);
    else if (line.startsWith('BRAND=')) brand = line.slice(6);
    else if (line.startsWith('RELEASE=')) androidVersion = line.slice(8);
    else if (line.startsWith('SDK=')) {
      const n = parseInt(line.slice(4), 10);
      if (!Number.isNaN(n)) sdkVersion = n;
    } else if (line.startsWith('ABIS=')) {
      abis = line.slice(5).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (line.startsWith('LOCALE=')) {
      const v = line.slice(7);
      if (v) locale = v;
    } else if (line.startsWith('LOCALE2=')) {
      locale2 = line.slice(8);
    } else if (line.startsWith('Override density:')) {
      const n = parseInt(line.replace('Override density:', '').trim(), 10);
      if (!Number.isNaN(n)) overrideDensity = n;
    } else if (line.startsWith('Physical density:')) {
      const n = parseInt(line.replace('Physical density:', '').trim(), 10);
      if (!Number.isNaN(n)) physicalDensity = n;
    }
  }

  if (!locale) locale = locale2;
  const density = overrideDensity ?? physicalDensity;
  const capBrand = brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : '';
  const model = capBrand && rawModel && !rawModel.toLowerCase().startsWith(capBrand.toLowerCase())
    ? `${capBrand} ${rawModel}`
    : rawModel;

  return { model, androidVersion, sdkVersion, abis, density, locale };
}

async function listDevices(runtimeLocator) {
  const adb = runtimeLocator.findAdb();
  if (!adb.found) {
    throw new Error('未找到内置或系统 adb 工具，请检查工具设置。');
  }

  const res = await runProcess(adb.path, ['devices', '-l']);
  if (res.exitCode !== 0) {
    throw new Error(`执行 adb devices 失败：${res.combined}`);
  }

  const devices = [];
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;

    const serial = parts[0];
    const state = parts[1];
    let fallbackModel = '';
    let product = '';
    for (const token of parts.slice(2)) {
      if (token.startsWith('model:')) fallbackModel = token.slice(6).replace(/_/g, ' ');
      else if (token.startsWith('product:')) product = token.slice(8);
    }

    const isOnline = state === 'device';
    if (isOnline) {
      const details = await queryDeviceDetails(adb.path, serial);
      const model = details.model || fallbackModel || serial;
      const displayName = details.androidVersion ? `${model} · Android ${details.androidVersion}` : model;
      devices.push({
        serial,
        state,
        stateDescription: stateDescription(state),
        isOnline: true,
        model,
        product,
        androidVersion: details.androidVersion,
        sdkVersion: details.sdkVersion,
        abis: details.abis,
        primaryAbi: details.abis[0] || '未知',
        density: details.density,
        densityBucket: densityToBucket(details.density),
        locale: details.locale,
        displayName,
      });
    } else {
      devices.push({
        serial,
        state,
        stateDescription: stateDescription(state),
        isOnline: false,
        model: fallbackModel || serial,
        product,
        androidVersion: '',
        sdkVersion: null,
        abis: [],
        primaryAbi: '未知',
        density: null,
        densityBucket: null,
        locale: '',
        displayName: `${serial} (${stateDescription(state)})`,
      });
    }
  }
  return devices;
}

function matchSplitsForDevice(splits, device) {
  if (!splits || splits.length <= 1) {
    return (splits || []).map((s) => ({ ...s, isSelected: true }));
  }

  // 1. Best ABI
  const abiSplits = splits.filter((s) => s.kind === 'abi');
  let matchedAbiId = null;
  if (device && device.abis && device.abis.length > 0) {
    for (const devAbi of device.abis) {
      const found = abiSplits.find((s) => s.qualifier === devAbi);
      if (found) { matchedAbiId = found.id; break; }
    }
  }
  if (!matchedAbiId && abiSplits.length > 0) {
    matchedAbiId = (abiSplits.find((s) => s.qualifier === 'arm64-v8a') || abiSplits[0]).id;
  }

  // 2. Best DPI
  const dpiSplits = splits.filter((s) => s.kind === 'dpi');
  let matchedDpiId = null;
  const bucketOrder = ['ldpi', 'mdpi', 'tvdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
  if (device && device.densityBucket) {
    const exact = dpiSplits.find((s) => s.qualifier === device.densityBucket);
    if (exact) {
      matchedDpiId = exact.id;
    } else if (dpiSplits.length > 0) {
      const targetIdx = bucketOrder.indexOf(device.densityBucket);
      if (targetIdx >= 0) {
        let best = null;
        let bestDist = 999;
        for (const s of dpiSplits) {
          const idx = bucketOrder.indexOf(s.qualifier);
          const dist = idx >= 0 ? Math.abs(idx - targetIdx) : 99;
          if (dist < bestDist) { bestDist = dist; best = s; }
        }
        if (best) matchedDpiId = best.id;
      }
    }
  }
  if (!matchedDpiId && dpiSplits.length > 0) {
    matchedDpiId = (
      dpiSplits.find((s) => s.qualifier === 'xxxhdpi')
      || dpiSplits.find((s) => s.qualifier === 'xxhdpi')
      || dpiSplits[0]
    ).id;
  }

  // 3. Language splits (device primary language + English fallback)
  const langSplits = splits.filter((s) => s.kind === 'language');
  const matchedLangIds = new Set();
  const devLang = device && device.locale
    ? device.locale.split(/[-_]/)[0].toLowerCase()
    : null;

  for (const s of langSplits) {
    const q = (s.qualifier || '').toLowerCase();
    const primary = q.split(/[-_]/)[0];
    if (devLang && (q === devLang || primary === devLang)) matchedLangIds.add(s.id);
    if (q === 'en' || primary === 'en') matchedLangIds.add(s.id);
    if (!devLang && (q === 'zh' || primary === 'zh')) matchedLangIds.add(s.id);
  }

  return splits.map((s) => {
    let isSelected = true;
    if (s.kind === 'abi') isSelected = s.id === matchedAbiId;
    else if (s.kind === 'dpi') isSelected = s.id === matchedDpiId;
    else if (s.kind === 'language') isSelected = matchedLangIds.has(s.id);
    return { ...s, isSelected };
  });
}

function collectApksRecursive(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectApksRecursive(full));
    } else if (entry.name.toLowerCase().endsWith('.apk')) {
      results.push(full);
    }
  }
  return results.sort((a, b) => {
    const am = path.basename(a).toLowerCase().includes('master');
    const bm = path.basename(b).toLowerCase().includes('master');
    if (am !== bm) return am ? -1 : 1;
    return path.basename(a).localeCompare(path.basename(b));
  });
}

async function installApkList(adbPath, device, apkPaths, options, onLog) {
  const args = ['-s', device.serial, apkPaths.length === 1 ? 'install' : 'install-multiple'];
  if (options.replaceExisting) args.push('-r');
  if (options.allowDowngrade) args.push('-d');
  if (options.grantAllPermissions) args.push('-g');
  args.push(...apkPaths);

  const fileNames = apkPaths.map((p) => path.basename(p)).join(', ');
  onLog(`▶ 安装命令：adb ${args.slice(0, 4).join(' ')} (${apkPaths.length} 个文件: ${fileNames})`);

  const res = await runProcess(adbPath, args, {
    onOutput: (chunk) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) onLog(line.trim());
      }
    },
  });

  if (res.exitCode !== 0 || !res.combined.includes('Success')) {
    throw new Error(explainInstallError(res.combined));
  }
}

async function installPackage({ runtimeLocator, packageInfo, selectedApkPaths, device, options, onLog }) {
  const adb = runtimeLocator.findAdb();
  if (!adb.found) {
    throw new Error('未找到内置或系统 adb 工具，请检查工具设置。');
  }
  if (!device || !device.isOnline) {
    throw new Error('未检测到已授权连接的 Android 设备。请检查 USB 连接并开启“USB 调试”。');
  }

  onLog(`▶ 目标设备：${device.displayName} [${device.serial}]`);

  if (packageInfo.isAppBundle) {
    const java = runtimeLocator.findJava();
    const btJar = runtimeLocator.findBundletoolJar();
    if (!java.found || !btJar.found) {
      throw new Error('缺少内置 Java 或 bundletool-all.jar，无法构建并安装 .aab。请在“工具设置”中检查路径。');
    }

    const tempOutDir = path.join(os.tmpdir(), 'ApkmToolAabBuild', crypto.randomUUID());
    fs.mkdirSync(path.dirname(tempOutDir), { recursive: true });

    try {
      onLog('▶ 正在调用内置 bundletool 按当前手机规格构建并签名 APK 分包...');
      const btArgs = [
        '-jar', btJar.path,
        'build-apks',
        `--bundle=${packageInfo.sourcePath}`,
        `--output=${tempOutDir}`,
        '--output-format=DIRECTORY',
        '--connected-device',
        `--device-id=${device.serial}`,
        `--adb=${adb.path}`,
      ];

      const ks = runtimeLocator.findKeystore();
      if (ks) {
        onLog(`▶ 使用${ks.isCustom ? '自定义' : '内置 Debug '}签名证书：${path.basename(ks.path)} (alias: ${ks.alias})`);
        btArgs.push(
          `--ks=${ks.path}`,
          `--ks-pass=pass:${ks.storePass}`,
          `--ks-key-alias=${ks.alias}`,
          `--key-pass=pass:${ks.keyPass}`
        );
      }

      const buildRes = await runProcess(java.path, btArgs, {
        onOutput: (chunk) => {
          for (const line of chunk.split(/\r?\n/)) {
            if (line.trim()) onLog(line.trim());
          }
        },
      });
      if (buildRes.exitCode !== 0) {
        throw new Error(`bundletool 构建分包失败：\n${buildRes.combined}`);
      }

      const splitsDir = path.join(tempOutDir, 'splits');
      const standalonesDir = path.join(tempOutDir, 'standalones');
      const searchDir = fs.existsSync(splitsDir)
        ? splitsDir
        : (fs.existsSync(standalonesDir) ? standalonesDir : tempOutDir);

      const generatedApks = collectApksRecursive(searchDir);
      if (generatedApks.length === 0) {
        throw new Error('bundletool 执行完成，但未生成可安装的 APK 文件。');
      }
      onLog(`✓ 已生成 ${generatedApks.length} 个适配分包：${generatedApks.map((p) => path.basename(p)).join(', ')}`);

      await installApkList(adb.path, device, generatedApks, options, onLog);
      onLog('✅ AAB 安装成功！');
      return;
    } finally {
      try { fs.rmSync(tempOutDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  if (!selectedApkPaths || selectedApkPaths.length === 0) {
    throw new Error('未勾选任何要安装的 APK 文件。');
  }

  await installApkList(adb.path, device, selectedApkPaths, options, onLog);

  // Push OBB files if present (.xapk / .apkx games)
  if (packageInfo.obbFiles && packageInfo.obbFiles.length > 0) {
    const remoteDir = `/sdcard/Android/obb/${packageInfo.packageName}`;
    onLog(`▶ 正在推送 ${packageInfo.obbFiles.length} 个 OBB 数据包到 ${remoteDir}...`);
    await runProcess(adb.path, ['-s', device.serial, 'shell', `mkdir -p "${remoteDir}"`]);
    for (const obbPath of packageInfo.obbFiles) {
      const name = path.basename(obbPath);
      onLog(`  推送 ${name}...`);
      const pushRes = await runProcess(adb.path, ['-s', device.serial, 'push', obbPath, `${remoteDir}/${name}`]);
      if (pushRes.exitCode !== 0) {
        onLog(`⚠️ OBB 推送失败：${pushRes.combined}`);
      } else {
        onLog(`  ✓ ${name} 推送完成`);
      }
    }
  }

  onLog('✅ 安装成功！');
}

module.exports = { listDevices, matchSplitsForDevice, installPackage };
