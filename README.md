# ApkmTool

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

开箱即用的跨平台 Android 安装包分析与安装桌面工具（支持 **macOS Apple Silicon `arm64`** 与 **Windows `x64`**）。

**无需用户预先安装 Android SDK、`adb`、`aapt2`、`bundletool` 或 `Java`** —— 解压/双击即可解析安装包并一键安装到通过 USB 连接的 Android 手机。

---

## 核心特性

### 1. 全格式安装包支持
| 格式 | 说明 | 解析方式 | 安装方式 |
| --- | --- | --- | --- |
| **`.apk`** | 标准 Android 安装包 | 纯内置 AXML / ARSC 解析 | `adb install` |
| **`.apkm`** | APKMirror Split 分包格式 | 纯内置解析 + 分包分类 | 按手机规格自动匹配 `adb install-multiple` |
| **`.apkx` / `.xapk`** | APKPure Split + OBB 格式 | 纯内置解析 + OBB 识别 | `adb install-multiple` + 自动推送 OBB |
| **`.apks`** | Bundletool APK Set 格式 | 纯内置解析 + 分包分类 | 按手机规格自动匹配 `adb install-multiple` |
| **`.aab`** | Android App Bundle | 纯内置 Protobuf 解析 | 内置 `bundletool` + 精简 JRE 动态构建签名安装 |

### 2. 安装包深度分析（零外部依赖）
- **应用图标**：支持 PNG / WebP、APKM/XAPK 内置图标以及 Android Adaptive Icon XML 解析。
- **核心信息**：应用名称（优先展示简体中文资源）、包名（一键复制）、`versionName` / `versionCode`、入口 Activity、支持的 CPU 架构与模块列表。
- **最低支持系统**：解析 `minSdkVersion` / `targetSdkVersion` 并映射为 Android 系统版本，自动校验与当前连接手机的兼容性。
- **中文权限风险分析**：解析全部 `uses-permission`（含 `maxSdkVersion`），内置中文说明并按 **高危权限 / 特殊权限 / 普通权限 / 厂商与自定义** 分级筛选、支持关键词搜索与复制。

### 3. 开箱即用安装到手机
- 自动检测通过 USB 连接的 Android 设备（型号、系统版本、CPU ABI、屏幕 DPI、系统语言）。
- 支持覆盖安装 (`-r`)、允许降级 (`-d`)、自动授予运行时权限 (`-g`) 与实时安装日志。
- `.aab` 默认使用内置 Debug 证书自动签名，也支持在 **运行环境** 设置中配置自定义 Release `.jks` / `.keystore` 证书。
- 自动适配系统深色 / 浅色模式，支持点击选择、窗口拖拽或右键打开安装包。

---

## 下载使用

前往本仓库的 **Releases** 页面下载对应平台的免安装压缩包：

- **macOS (Apple Silicon `arm64`)**：下载 `ApkmTool-*-arm64-mac.zip`，解压后双击 `ApkmTool.app`（首次打开如遇未签名提示，可在系统设置 → 隐私与安全性中允许，或执行 `xattr -cr ApkmTool.app`）。
- **Windows (`x64`)**：下载 `ApkmTool-*-win.zip`，解压后双击 `ApkmTool.exe` 即可运行。

> 连接手机前，请在 Android 手机的“开发者选项”中开启 **USB 调试** 并在弹窗中允许当前电脑调试。

---

## 本地开发与自行构建

环境要求：Node.js 20+（构建内置运行时需 `curl` / `unzip`，构建 macOS 精简 JRE 需 JDK 17+ 或由脚本自动下载 Temurin JRE）。

```bash
# 1. 安装依赖
npm install

# 2. 运行解析器单元测试
npm run test:parsers

# 3. 准备内置运行时（adb + bundletool-all.jar + 精简 JRE + debug.keystore）
npm run prepare:runtimes

# 4. 本地开发运行
npm start

# 5. 打包开箱即用成品
npm run build:mac   # 输出至 dist/mac-arm64/
npm run build:win   # 输出至 dist/win-x64/
```

---

## 项目结构

```text
├── src/
│   ├── main/
│   │   ├── main.js              # Electron 主进程与 IPC
│   │   ├── preload.js           # 安全预加载桥接
│   │   ├── zipReader.js         # 零依赖 ZIP 随机读取器
│   │   ├── axmlParser.js        # 纯 JS 二进制 AndroidManifest 解析器
│   │   ├── arscParser.js        # 纯 JS resources.arsc 解析器
│   │   ├── aabProtoParser.js    # 纯 JS AAB Protobuf 解析器
│   │   ├── packageAnalyzer.js   # APK/APKM/APKX/XAPK/APKS/AAB 统一解析
│   │   ├── permissionCatalog.js # Android 权限中文说明与风险分级
│   │   ├── runtimeLocator.js    # 内置/系统运行时与证书定位
│   │   └── adbManager.js        # 跨平台设备识别、分包匹配与安装
│   └── renderer/                # 跨平台桌面界面（HTML/CSS/JS）
├── scripts/
│   ├── generate-icons.js        # 生成 .png / .icns / .ico 图标
│   └── prepare-runtimes.js      # 准备 macOS & Windows 内置运行时
├── test/
│   └── verify-parsers.js        # 解析器单元测试与合成包集成测试
└── .github/workflows/release.yml # GitHub Actions 自动测试与双平台发布
```

## License

[MIT](LICENSE)
