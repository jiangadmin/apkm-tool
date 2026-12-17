'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { ZipArchive } = require('./zipReader');
const { parseAxml } = require('./axmlParser');
const { ResourceTable } = require('./arscParser');
const { parsePbXmlNode, AabResourceTable } = require('./aabProtoParser');
const { resolvePermission, sortPermissions } = require('./permissionCatalog');
const androidVersions = require('./androidVersions');

const SUPPORTED_FORMATS = new Set(['apk', 'apkm', 'apkx', 'xapk', 'apks', 'aab']);

const KNOWN_ABIS = [
  ['arm64_v8a', 'arm64-v8a'],
  ['arm64-v8a', 'arm64-v8a'],
  ['armeabi_v7a', 'armeabi-v7a'],
  ['armeabi-v7a', 'armeabi-v7a'],
  ['armeabi', 'armeabi'],
  ['x86_64', 'x86_64'],
  ['x86-64', 'x86_64'],
  ['x86', 'x86'],
  ['mips64', 'mips64'],
  ['mips', 'mips'],
];

const KNOWN_DPIS = ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi', 'tvdpi', 'mdpi', 'ldpi', 'nodpi', 'anydpi'];

const SPLIT_KIND_META = {
  base: { label: '主包 (Base)', order: 0 },
  abi: { label: '架构 (ABI)', order: 1 },
  dpi: { label: '屏幕密度 (DPI)', order: 2 },
  language: { label: '语言包', order: 3 },
  feature: { label: '功能模块', order: 4 },
};

function detectFormat(filePath) {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  if (!SUPPORTED_FORMATS.has(ext)) return null;
  return ext.toUpperCase();
}

function isRasterPath(p) {
  return /\.(png|webp|jpe?g)$/i.test(p || '');
}

function bufferToDataUrl(buf, hintPath = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  let mime = 'image/png';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    mime = 'image/png';
  } else if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    mime = 'image/webp';
  } else if (buf[0] === 0xff && buf[1] === 0xd8) {
    mime = 'image/jpeg';
  } else if (/\.webp$/i.test(hintPath)) {
    mime = 'image/webp';
  } else if (/\.jpe?g$/i.test(hintPath)) {
    mime = 'image/jpeg';
  } else {
    return null; // Not a valid raster image
  }
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function extractManifestFields(rootNode) {
  if (!rootNode || rootNode.tag !== 'manifest') {
    throw new Error('未能解析有效的 AndroidManifest.xml');
  }

  const attrs = rootNode.attrs || {};
  const packageName = typeof attrs.package === 'string' ? attrs.package : '';
  const versionCode = attrs.versionCode != null ? String(attrs.versionCode) : '';
  const versionName = attrs.versionName != null ? String(attrs.versionName) : '';
  const compileSdk = attrs.compileSdkVersion != null && !Number.isNaN(Number(attrs.compileSdkVersion))
    ? Number(attrs.compileSdkVersion)
    : null;

  let minSdk = null;
  let targetSdk = null;
  const seenPerms = new Map();
  let appLabel = null;
  let appIcon = null;
  let appRoundIcon = null;
  let launchableActivity = null;

  for (const child of rootNode.children || []) {
    if (child.tag === 'uses-sdk') {
      const ca = child.attrs || {};
      if (ca.minSdkVersion != null && !Number.isNaN(Number(ca.minSdkVersion))) {
        minSdk = Number(ca.minSdkVersion);
      }
      if (ca.targetSdkVersion != null && !Number.isNaN(Number(ca.targetSdkVersion))) {
        targetSdk = Number(ca.targetSdkVersion);
      }
    } else if (child.tag === 'uses-permission' || child.tag === 'uses-permission-sdk-23') {
      const ca = child.attrs || {};
      const permName = typeof ca.name === 'string' ? ca.name : '';
      if (permName && !seenPerms.has(permName)) {
        const maxSdk = ca.maxSdkVersion != null && !Number.isNaN(Number(ca.maxSdkVersion))
          ? Number(ca.maxSdkVersion)
          : null;
        seenPerms.set(permName, maxSdk);
      }
    } else if (child.tag === 'application') {
      const aa = child.attrs || {};
      appLabel = aa.label ?? null;
      appIcon = aa.icon ?? null;
      appRoundIcon = aa.roundIcon ?? null;

      for (const comp of child.children || []) {
        if (comp.tag !== 'activity' && comp.tag !== 'activity-alias') continue;
        const isLauncher = (comp.children || []).some((f) => {
          if (f.tag !== 'intent-filter') return false;
          const hasMain = (f.children || []).some(
            (n) => n.tag === 'action' && n.attrs && n.attrs.name === 'android.intent.action.MAIN'
          );
          const hasCat = (f.children || []).some(
            (n) => n.tag === 'category' && n.attrs && n.attrs.name === 'android.intent.category.LAUNCHER'
          );
          return hasMain && hasCat;
        });
        if (isLauncher && comp.attrs && typeof comp.attrs.name === 'string') {
          const rawName = comp.attrs.name;
          launchableActivity = rawName.startsWith('.') && packageName ? packageName + rawName : rawName;
          break;
        }
      }
    }
  }

  const permissions = sortPermissions(
    Array.from(seenPerms.entries()).map(([rawName, maxSdk]) => resolvePermission(rawName, maxSdk))
  );

  return {
    packageName,
    versionCode,
    versionName,
    minSdk,
    targetSdk,
    compileSdk,
    appLabel,
    appIcon,
    appRoundIcon,
    launchableActivity,
    permissions,
  };
}

function classifySplit(fileName, isBase) {
  if (isBase) {
    return { kind: 'base', kindLabel: SPLIT_KIND_META.base.label, qualifier: null };
  }
  const stem = path.basename(fileName, path.extname(fileName)).toLowerCase();
  let token = stem;
  const cfgIdx = stem.indexOf('config.');
  if (cfgIdx >= 0) {
    token = stem.slice(cfgIdx + 'config.'.length);
  } else if (stem.startsWith('base-')) {
    token = stem.slice(5);
  }

  for (const [pattern, normalized] of KNOWN_ABIS) {
    if (token === pattern || token.endsWith(`.${pattern}`) || token.endsWith(`-${pattern}`)) {
      return { kind: 'abi', kindLabel: SPLIT_KIND_META.abi.label, qualifier: normalized };
    }
  }
  for (const dpi of KNOWN_DPIS) {
    if (token === dpi || token.endsWith(`.${dpi}`) || token.endsWith(`-${dpi}`)) {
      return { kind: 'dpi', kindLabel: SPLIT_KIND_META.dpi.label, qualifier: dpi };
    }
  }

  const isConfigSplit = stem.includes('config.') || stem.startsWith('base-');
  if (isConfigSplit && /^[a-z]{2,3}([_-][a-z0-9]{2,4})?$/.test(token)) {
    return { kind: 'language', kindLabel: SPLIT_KIND_META.language.label, qualifier: token.replace(/_/g, '-') };
  }

  return { kind: 'feature', kindLabel: SPLIT_KIND_META.feature.label, qualifier: token };
}

function selectBaseApk(apkPaths, hintPackageName) {
  const exact = apkPaths.find((p) => {
    const base = path.basename(p).toLowerCase();
    return base === 'base.apk' || base === 'base-master.apk';
  });
  if (exact) return exact;

  if (hintPackageName) {
    const hint = hintPackageName.toLowerCase();
    const matched = apkPaths.find((p) => path.basename(p, '.apk').toLowerCase() === hint);
    if (matched) return matched;
  }

  const nonConfig = apkPaths.filter((p) => {
    const lower = path.basename(p).toLowerCase();
    return !lower.startsWith('split_config.') && !lower.startsWith('config.') && !lower.includes('-config.');
  });
  const pool = nonConfig.length > 0 ? nonConfig : apkPaths;
  return pool.slice().sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
}

function orderedApksForIcon(baseApkPath, allApkPaths) {
  const dpiOrder = ['xxxhdpi', 'xxhdpi', 'xhdpi', 'hdpi', 'mdpi', 'tvdpi', 'ldpi'];
  const others = allApkPaths.filter((p) => p !== baseApkPath).sort((a, b) => {
    const na = path.basename(a).toLowerCase();
    const nb = path.basename(b).toLowerCase();
    const ra = dpiOrder.findIndex((d) => na.includes(d));
    const rb = dpiOrder.findIndex((d) => nb.includes(d));
    return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb);
  });
  return [baseApkPath, ...others];
}

function scoreRasterIconPath(entryPath, preferredStem) {
  const lower = entryPath.toLowerCase();
  const baseName = path.basename(lower, path.extname(lower));
  const matches = baseName === preferredStem
    || baseName === `${preferredStem}_round`
    || baseName === `${preferredStem}_foreground`
    || baseName.includes('ic_launcher');
  if (!matches) return -1;

  let score = 0;
  if (lower.startsWith('base/')) score += 50;
  if (baseName === preferredStem) score += 100;
  else if (baseName === `${preferredStem}_round`) score += 80;
  else if (baseName === 'ic_launcher') score += 70;
  else if (baseName.includes('foreground')) score += 40;
  else score += 30;

  if (lower.includes('mipmap')) score += 30;
  if (lower.includes('xxxhdpi')) score += 50;
  else if (lower.includes('xxhdpi')) score += 40;
  else if (lower.includes('xhdpi')) score += 30;
  else if (lower.includes('hdpi')) score += 20;
  else if (lower.includes('mdpi')) score += 10;
  return score;
}

function extractApkIcon(baseZip, otherApkPaths, resTable, iconRefs, rootIconDataUrl) {
  if (rootIconDataUrl) return rootIconDataUrl;

  const openZips = [baseZip];
  const extraZips = [];
  const ensureOtherZips = () => {
    if (extraZips.length > 0 || otherApkPaths.length === 0) return;
    for (const p of otherApkPaths) {
      try {
        const z = new ZipArchive(p);
        extraZips.push(z);
        openZips.push(z);
      } catch (_) {}
    }
  };

  const tryReadImage = (entryPath) => {
    if (!entryPath) return null;
    for (const z of openZips) {
      if (z.has(entryPath)) {
        const buf = z.readEntry(entryPath);
        const url = bufferToDataUrl(buf, entryPath);
        if (url) return url;
      }
    }
    ensureOtherZips();
    for (const z of extraZips) {
      if (z.has(entryPath)) {
        const buf = z.readEntry(entryPath);
        const url = bufferToDataUrl(buf, entryPath);
        if (url) return url;
      }
    }
    return null;
  };

  try {
    let xmlCandidates = [];
    let preferredStem = 'ic_launcher';

    // Stage 1: Direct paths from resources.arsc
    for (const ref of iconRefs) {
      if (typeof ref === 'string' && isRasterPath(ref)) {
        const img = tryReadImage(ref);
        if (img) return img;
      } else if (ref && typeof ref === 'object' && ref.resId && resTable) {
        const paths = resTable.resolveFilePaths(ref.resId);
        for (const item of paths) {
          if (isRasterPath(item.path)) {
            const img = tryReadImage(item.path);
            if (img) return img;
          } else if (/\.xml$/i.test(item.path)) {
            xmlCandidates.push(item.path);
          }
        }
      }
    }

    // Stage 2: Check adaptive-icon XML stem & foreground resource ID
    if (xmlCandidates.length > 0) {
      preferredStem = path.basename(xmlCandidates[0], '.xml').toLowerCase();
    }

    // Stage 2a: Search matching raster icon by stem across base + DPI splits
    ensureOtherZips();
    for (const z of openZips) {
      const scored = z.listEntries()
        .filter((e) => !e.isDirectory && isRasterPath(e.name))
        .map((e) => ({ score: scoreRasterIconPath(e.name, preferredStem), name: e.name }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);

      for (const cand of scored.slice(0, 4)) {
        const url = bufferToDataUrl(z.readEntry(cand.name), cand.name);
        if (url) return url;
      }
    }

    // Stage 2b: Parse adaptive-icon binary XML -> resolve foreground drawable resource ID (handles obfuscated filenames)
    if (resTable) {
      for (const xmlPath of xmlCandidates) {
        if (!baseZip.has(xmlPath)) continue;
        try {
          const xmlRoot = parseAxml(baseZip.readEntry(xmlPath));
          if (xmlRoot && xmlRoot.tag === 'adaptive-icon') {
            const fg = (xmlRoot.children || []).find((c) => c.tag === 'foreground');
            const drawableRef = fg && fg.attrs ? fg.attrs.drawable : null;
            if (drawableRef && drawableRef.resId) {
              const fgPaths = resTable.resolveFilePaths(drawableRef.resId);
              for (const item of fgPaths) {
                if (isRasterPath(item.path)) {
                  const img = tryReadImage(item.path);
                  if (img) return img;
                }
              }
            }
          }
        } catch (_) {}
      }
    }

    return null;
  } finally {
    for (const z of extraZips) z.close();
  }
}

function analyzeAab(filePath, fileSize) {
  const zip = new ZipArchive(filePath);
  try {
    const manifestBuf = zip.readEntry('base/manifest/AndroidManifest.xml');
    if (!manifestBuf) {
      throw new Error('AAB 包中未找到 base/manifest/AndroidManifest.xml');
    }

    const rootNode = parsePbXmlNode(manifestBuf);
    const fields = extractManifestFields(rootNode);

    const resBuf = zip.readEntry('base/resources.pb');
    const aabRes = resBuf ? new AabResourceTable(resBuf) : null;

    // Resolve localized app name
    let appName = '';
    if (typeof fields.appLabel === 'string' && !fields.appLabel.startsWith('@')) {
      appName = fields.appLabel;
    } else if (fields.appLabel && aabRes) {
      appName = aabRes.resolveString(fields.appLabel) || '';
    }
    if (!appName) {
      appName = path.basename(filePath, path.extname(filePath));
    }

    // Discover ABIs & modules
    const modulesSet = new Set();
    const abis = [];
    const entries = zip.listEntries();
    for (const e of entries) {
      const parts = e.name.split('/');
      if (parts.length >= 3 && parts[1] === 'manifest' && parts[2] === 'AndroidManifest.xml') {
        modulesSet.add(parts[0]);
      }
      if (parts.length >= 4 && parts[1] === 'lib' && parts[2]) {
        if (!abis.includes(parts[2])) abis.push(parts[2]);
      }
    }
    const aabModules = Array.from(modulesSet).sort((a, b) => {
      if (a === 'base') return -1;
      if (b === 'base') return 1;
      return a.localeCompare(b);
    });

    // Extract icon
    let iconDataUrl = null;
    const iconRefs = [fields.appIcon, fields.appRoundIcon].filter(Boolean);
    const xmlCandidates = [];
    let preferredStem = 'ic_launcher';

    if (aabRes) {
      for (const ref of iconRefs) {
        if (ref && ref.refName && ref.refName.includes('/')) {
          preferredStem = ref.refName.split('/').pop().toLowerCase();
        }
        const paths = aabRes.resolveFilePaths(ref);
        for (const item of paths) {
          const entryName = item.path.startsWith('base/') ? item.path : `base/${item.path}`;
          if (isRasterPath(entryName) && zip.has(entryName)) {
            iconDataUrl = bufferToDataUrl(zip.readEntry(entryName), entryName);
            if (iconDataUrl) break;
          } else if (/\.xml$/i.test(entryName)) {
            xmlCandidates.push(entryName);
          }
        }
        if (iconDataUrl) break;
      }
    }

    if (!iconDataUrl) {
      if (xmlCandidates.length > 0) {
        preferredStem = path.basename(xmlCandidates[0], '.xml').toLowerCase();
      }
      const scored = entries
        .filter((e) => !e.isDirectory && e.name.includes('/res/') && isRasterPath(e.name))
        .map((e) => ({ score: scoreRasterIconPath(e.name, preferredStem), name: e.name }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score);

      for (const cand of scored.slice(0, 4)) {
        iconDataUrl = bufferToDataUrl(zip.readEntry(cand.name), cand.name);
        if (iconDataUrl) break;
      }
    }

    // Fallback: adaptive-icon protobuf XML foreground
    if (!iconDataUrl && aabRes) {
      for (const xmlPath of xmlCandidates) {
        if (!zip.has(xmlPath)) continue;
        try {
          const xmlRoot = parsePbXmlNode(zip.readEntry(xmlPath));
          if (xmlRoot && xmlRoot.tag === 'adaptive-icon') {
            const fg = (xmlRoot.children || []).find((c) => c.tag === 'foreground');
            const drawableRef = fg && fg.attrs ? fg.attrs.drawable : null;
            if (drawableRef) {
              for (const item of aabRes.resolveFilePaths(drawableRef)) {
                const entryName = item.path.startsWith('base/') ? item.path : `base/${item.path}`;
                if (isRasterPath(entryName) && zip.has(entryName)) {
                  iconDataUrl = bufferToDataUrl(zip.readEntry(entryName), entryName);
                  if (iconDataUrl) break;
                }
              }
            }
          }
        } catch (_) {}
        if (iconDataUrl) break;
      }
    }

    return buildPackageResult({
      sourcePath: filePath,
      format: 'AAB',
      fileSize,
      extractedDirectory: null,
      appName,
      fields,
      supportedAbis: abis,
      iconDataUrl,
      splits: [],
      aabModules: aabModules.length > 0 ? aabModules : ['base'],
      obbFiles: [],
      notes: ['AAB 将在安装时通过内置 bundletool 按连接手机的架构、屏幕密度与语言动态生成并签名 APK 分包。'],
    });
  } finally {
    zip.close();
  }
}

function analyzeApkOrBundle(filePath, format, fileSize) {
  let extractedDir = null;
  let allApkPaths = [];
  let obbFiles = [];
  let metaAppName = null;
  let metaPackageName = null;
  let rootIconDataUrl = null;
  const notes = [];

  if (format === 'APK') {
    allApkPaths = [filePath];
  } else {
    const bundleZip = new ZipArchive(filePath);
    try {
      extractedDir = path.join(os.tmpdir(), 'ApkmToolCache', crypto.randomUUID());
      fs.mkdirSync(extractedDir, { recursive: true });

      for (const entry of bundleZip.listEntries()) {
        if (entry.isDirectory) continue;
        const lower = entry.name.toLowerCase();
        // Prevent zip-slip
        const safeRel = entry.name.replace(/^(\.\.[/\\])+/, '');
        if (lower.endsWith('.apk')) {
          const dest = path.join(extractedDir, safeRel);
          bundleZip.extractEntryTo(entry, dest);
          allApkPaths.push(dest);
        } else if (lower.endsWith('.obb')) {
          const dest = path.join(extractedDir, safeRel);
          bundleZip.extractEntryTo(entry, dest);
          obbFiles.push(dest);
        } else if (lower === 'info.json' || lower === 'manifest.json') {
          try {
            const json = JSON.parse(bundleZip.readEntry(entry).toString('utf8'));
            metaAppName = metaAppName || json.app_name || json.name || null;
            metaPackageName = metaPackageName || json.pname || json.package_name || null;
          } catch (_) {}
        } else if (!rootIconDataUrl && (lower === 'icon.png' || lower === 'icon.webp' || lower === 'icon.jpg')) {
          rootIconDataUrl = bufferToDataUrl(bundleZip.readEntry(entry), entry.name);
        }
      }
    } finally {
      bundleZip.close();
    }

    if (allApkPaths.length === 0) {
      cleanupDirectory(extractedDir);
      throw new Error('压缩包内未找到有效的 APK 文件。');
    }
    if (obbFiles.length > 0) {
      notes.push(`包含 ${obbFiles.length} 个 OBB 数据包，安装后将自动推送到设备。`);
    }
  }

  const baseApkPath = selectBaseApk(allApkPaths, metaPackageName);
  const baseZip = new ZipArchive(baseApkPath);

  try {
    const manifestBuf = baseZip.readEntry('AndroidManifest.xml');
    if (!manifestBuf) {
      throw new Error('APK 中未找到 AndroidManifest.xml');
    }
    const manifestRoot = parseAxml(manifestBuf);
    const fields = extractManifestFields(manifestRoot);

    const arscBuf = baseZip.readEntry('resources.arsc');
    const resTable = arscBuf ? new ResourceTable(arscBuf) : null;

    // Resolve localized app name (also inspect split_config.zh.apk if present!)
    let appName = '';
    if (typeof fields.appLabel === 'string' && fields.appLabel.trim()) {
      appName = fields.appLabel.trim();
    } else if (fields.appLabel && fields.appLabel.resId && resTable) {
      // Check zh split resources.arsc first if label is localized in language split
      const zhSplitPath = allApkPaths.find((p) => /config\.zh([._-]|$)/i.test(path.basename(p)));
      if (zhSplitPath) {
        try {
          const zhZip = new ZipArchive(zhSplitPath);
          const zhArsc = zhZip.readEntry('resources.arsc');
          zhZip.close();
          if (zhArsc) {
            const zhTable = new ResourceTable(zhArsc);
            appName = zhTable.resolveString(fields.appLabel.resId) || '';
          }
        } catch (_) {}
      }
      if (!appName) {
        appName = resTable.resolveString(fields.appLabel.resId) || '';
      }
    }
    if (!appName && metaAppName) appName = metaAppName;
    if (!appName) appName = path.basename(filePath, path.extname(filePath));

    // Discover ABIs from base.apk lib/ + split filenames
    const supportedAbis = [];
    for (const entry of baseZip.listEntries()) {
      const m = /^lib\/([^/]+)\//.exec(entry.name);
      if (m && !supportedAbis.includes(m[1])) {
        supportedAbis.push(m[1]);
      }
    }

    // Build split list
    const splits = allApkPaths.map((apkPath) => {
      const fileName = path.basename(apkPath);
      const isBase = apkPath === baseApkPath;
      const cls = classifySplit(fileName, isBase);
      if (cls.kind === 'abi' && cls.qualifier && !supportedAbis.includes(cls.qualifier)) {
        supportedAbis.push(cls.qualifier);
      }
      return {
        id: apkPath,
        fileName,
        filePath: apkPath,
        fileSize: fs.statSync(apkPath).size,
        kind: cls.kind,
        kindLabel: cls.kindLabel,
        qualifier: cls.qualifier,
        isSelected: isBase || cls.kind === 'feature',
      };
    }).sort((a, b) => {
      const oa = SPLIT_KIND_META[a.kind]?.order ?? 99;
      const ob = SPLIT_KIND_META[b.kind]?.order ?? 99;
      if (oa !== ob) return oa - ob;
      return a.fileName.localeCompare(b.fileName);
    });

    // Extract icon
    const otherApks = orderedApksForIcon(baseApkPath, allApkPaths).slice(1);
    const iconDataUrl = extractApkIcon(
      baseZip,
      otherApks,
      resTable,
      [fields.appIcon, fields.appRoundIcon].filter(Boolean),
      rootIconDataUrl
    );

    return buildPackageResult({
      sourcePath: filePath,
      format,
      fileSize,
      extractedDirectory: extractedDir,
      appName,
      fields: {
        ...fields,
        packageName: fields.packageName || metaPackageName || '未知包名',
      },
      supportedAbis,
      iconDataUrl,
      splits,
      aabModules: [],
      obbFiles,
      notes,
    });
  } finally {
    baseZip.close();
  }
}

function buildPackageResult({
  sourcePath,
  format,
  fileSize,
  extractedDirectory,
  appName,
  fields,
  supportedAbis,
  iconDataUrl,
  splits,
  aabModules,
  obbFiles,
  notes,
}) {
  const dangerousCount = fields.permissions.filter((p) => p.risk === 'dangerous').length;
  const specialCount = fields.permissions.filter((p) => p.risk === 'special').length;

  return {
    sourcePath,
    fileName: path.basename(sourcePath),
    format,
    isAppBundle: format === 'AAB',
    fileSize,
    extractedDirectory,
    appName,
    packageName: fields.packageName || '未知包名',
    versionName: fields.versionName || '未知',
    versionCode: fields.versionCode || '-',
    minSdk: fields.minSdk,
    targetSdk: fields.targetSdk,
    compileSdk: fields.compileSdk,
    minAndroidVersion: androidVersions.versionName(fields.minSdk),
    minAndroidDisplay: androidVersions.describe(fields.minSdk),
    targetAndroidVersion: androidVersions.versionName(fields.targetSdk),
    targetAndroidDisplay: androidVersions.describe(fields.targetSdk),
    compileAndroidDisplay: fields.compileSdk ? androidVersions.describe(fields.compileSdk) : null,
    launchableActivity: fields.launchableActivity,
    supportedAbis,
    iconDataUrl,
    permissions: fields.permissions,
    dangerousPermissionCount: dangerousCount,
    specialPermissionCount: specialCount,
    splits,
    aabModules,
    obbFiles,
    notes,
  };
}

function analyzePackage(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`文件不存在：${filePath}`);
  }
  const format = detectFormat(filePath);
  if (!format) {
    const ext = path.extname(filePath) || '(无扩展名)';
    throw new Error(`不支持的文件格式（${ext}），请选择 .apk、.apkm、.apkx、.xapk、.apks 或 .aab 文件。`);
  }
  const fileSize = fs.statSync(filePath).size;
  if (format === 'AAB') {
    return analyzeAab(filePath, fileSize);
  }
  return analyzeApkOrBundle(filePath, format, fileSize);
}

function cleanupDirectory(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (_) {}
}

module.exports = { analyzePackage, cleanupDirectory, detectFormat, SUPPORTED_FORMATS };
