'use strict';

(() => {
  const api = window.apkmApi;

  const state = {
    packageInfo: null,
    splits: [],
    devices: [],
    selectedDeviceSerial: null,
    runtimeStatus: null,
    activeTab: 'permissions',
    riskFilter: 'all',
    searchQuery: '',
    isInstalling: false,
    logs: [],
  };

  const $ = (id) => document.getElementById(id);

  // Format bytes neatly
  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '-';
    const units = ['B', 'KB', 'MB', 'GB'];
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function appendLog(line) {
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    state.logs.push(`[${ts}] ${line}`);
    if (state.logs.length > 500) state.logs.splice(0, state.logs.length - 500);
    const out = $('logs-output');
    out.textContent = state.logs.join('\n');
    out.scrollTop = out.scrollHeight;
  }

  function getSelectedDevice() {
    if (state.selectedDeviceSerial) {
      const found = state.devices.find((d) => d.serial === state.selectedDeviceSerial);
      if (found) return found;
    }
    return state.devices.find((d) => d.isOnline) || state.devices[0] || null;
  }

  function riskBadgeClass(risk) {
    switch (risk) {
      case 'dangerous': return 'badge-danger';
      case 'special': return 'badge-warn';
      case 'normal': return 'badge-info';
      default: return 'badge-muted';
    }
  }

  function splitBadgeClass(kind) {
    switch (kind) {
      case 'base': return 'badge-info';
      case 'abi': return 'badge-brand';
      case 'dpi': return 'badge-warn';
      case 'language': return 'badge-ok';
      default: return 'badge-muted';
    }
  }

  // ---- Runtime Status & Settings Dialog ----

  function badgeForTool(info) {
    if (!info || !info.found) return { text: '未找到', cls: 'badge-danger' };
    if (info.source === 'bundled') return { text: '内置就绪', cls: 'badge-ok' };
    if (info.source === 'custom') return { text: '自定义路径', cls: 'badge-info' };
    return { text: '系统检测', cls: 'badge-brand' };
  }

  async function refreshRuntimeStatus() {
    const status = await api.getRuntimeStatus();
    state.runtimeStatus = status;

    const dot = $('runtime-dot');
    dot.className = `status-dot ${status.allReady ? 'status-ok' : (status.adb.found ? 'status-warn' : 'status-muted')}`;

    const setToolUI = (prefix, tool) => {
      const b = badgeForTool(tool);
      const badgeEl = $(`status-${prefix}`);
      badgeEl.textContent = b.text;
      badgeEl.className = `badge ${b.cls}`;
      $(`path-${prefix}`).textContent = tool.path ? `当前路径：${tool.path}` : '未检测到路径';
    };

    setToolUI('adb', status.adb);
    setToolUI('java', status.java);
    setToolUI('bundletool', status.bundletool);

    const ksEl = $('status-keystore');
    if (status.keystoreMode === 'custom') {
      ksEl.textContent = '已启用自定义签名';
      ksEl.className = 'badge badge-info';
    } else if (status.keystoreMode === 'debug') {
      ksEl.textContent = '默认内置 Debug 证书';
      ksEl.className = 'badge badge-ok';
    } else {
      ksEl.textContent = '由 bundletool 默认处理';
      ksEl.className = 'badge badge-muted';
    }
  }

  function openSettingsDialog() {
    const s = state.runtimeStatus?.settings || {};
    $('input-adb').value = s.customAdbPath || '';
    $('input-java').value = s.customJavaPath || '';
    $('input-bundletool').value = s.customBundletoolJar || '';
    $('input-ks-path').value = s.aabKeystorePath || '';
    $('input-ks-alias').value = s.aabKeyAlias || '';
    $('input-ks-pass').value = s.aabKeystorePassword || '';
    $('input-key-pass').value = s.aabKeyPassword || '';
    $('settings-dialog').showModal();
  }

  // ---- Devices ----

  async function refreshDevices() {
    $('refresh-icon').classList.add('spin');
    try {
      const res = await api.listDevices();
      if (!res.ok) {
        state.devices = [];
        state.selectedDeviceSerial = null;
        appendLog(`⚠️ 设备检测失败：${res.error}`);
      } else {
        state.devices = res.data || [];
        if (!state.devices.some((d) => d.serial === state.selectedDeviceSerial)) {
          const online = state.devices.find((d) => d.isOnline);
          state.selectedDeviceSerial = online ? online.serial : (state.devices[0]?.serial || null);
        }
      }

      if (state.splits.length > 0) {
        state.splits = await api.matchSplits(state.splits, getSelectedDevice());
      }
      renderDevices();
      renderInstallBar();
      renderMinSdkCompat();
      if (state.activeTab === 'splits') renderSplitsAndDetails();
    } finally {
      $('refresh-icon').classList.remove('spin');
    }
  }

  function renderDevices() {
    const sel = $('device-select');
    const dot = $('device-dot');
    const dev = getSelectedDevice();

    if (state.devices.length === 0) {
      sel.innerHTML = '<option value="">未检测到手机</option>';
      dot.className = 'status-dot status-muted';
      return;
    }

    sel.innerHTML = state.devices.map((d) =>
      `<option value="${escapeHtml(d.serial)}">${escapeHtml(d.displayName)}</option>`
    ).join('');
    if (dev) {
      sel.value = dev.serial;
      dot.className = `status-dot ${dev.isOnline ? 'status-ok' : 'status-warn'}`;
    }
  }

  // ---- Package Loading & Rendering ----

  async function loadPackage(filePath) {
    if (!filePath) return;
    $('empty-error').classList.add('hidden');
    $('workspace-error').classList.add('hidden');
    $('empty-view').classList.add('hidden');
    $('workspace-view').classList.add('hidden');
    $('loading-view').classList.remove('hidden');

    appendLog(`▶ 开始解析：${filePath}`);

    const res = await api.analyzePackage(filePath);
    $('loading-view').classList.add('hidden');

    if (!res.ok) {
      appendLog(`✗ 解析失败：${res.error}`);
      if (state.packageInfo) {
        $('workspace-view').classList.remove('hidden');
        const errEl = $('workspace-error');
        errEl.textContent = res.error;
        errEl.classList.remove('hidden');
      } else {
        $('empty-view').classList.remove('hidden');
        const errEl = $('empty-error');
        errEl.textContent = res.error;
        errEl.classList.remove('hidden');
      }
      return;
    }

    state.packageInfo = res.data;
    state.splits = await api.matchSplits(res.data.splits || [], getSelectedDevice());
    state.riskFilter = 'all';
    state.searchQuery = '';
    $('perm-search').value = '';
    setInstallBanner(null);

    if (res.data.isAppBundle) {
      appendLog(`✓ 解析完成 [AAB]：${res.data.appName} (${res.data.packageName}) v${res.data.versionName} [${res.data.versionCode}]，共 ${res.data.permissions.length} 项权限，${res.data.aabModules.length} 个模块`);
    } else {
      appendLog(`✓ 解析完成 [${res.data.format}]：${res.data.appName} (${res.data.packageName}) v${res.data.versionName} [${res.data.versionCode}]，共 ${res.data.permissions.length} 项权限，${res.data.splits.length} 个 APK`);
    }

    $('workspace-view').classList.remove('hidden');
    renderHeader();
    renderInstallBar();
    setActiveTab('permissions');
    renderPermissions();
    renderSplitsAndDetails();
  }

  function renderHeader() {
    const info = state.packageInfo;
    if (!info) return;

    const img = $('app-icon-img');
    const fallback = $('app-icon-fallback');
    if (info.iconDataUrl) {
      img.src = info.iconDataUrl;
      img.classList.remove('hidden');
      fallback.classList.add('hidden');
    } else {
      img.classList.add('hidden');
      fallback.textContent = info.format;
      fallback.classList.remove('hidden');
    }

    $('app-name').textContent = info.appName;
    $('app-format-badge').textContent = info.format;
    $('app-filesize').textContent = formatBytes(info.fileSize);
    $('app-package').textContent = info.packageName;
    $('app-filename').textContent = info.fileName;

    $('meta-version').textContent = `v${info.versionName}`;
    $('meta-version-code').textContent = `versionCode: ${info.versionCode}`;
    $('meta-min-android').textContent = info.minAndroidVersion;
    renderMinSdkCompat();

    $('meta-target-android').textContent = info.targetAndroidVersion;
    $('meta-target-sub').textContent = info.targetSdk != null ? `targetSdk: API ${info.targetSdk}` : '-';

    $('meta-perm-count').textContent = `${info.permissions.length} 项`;
    $('meta-perm-sub').textContent = `高危 ${info.dangerousPermissionCount} · 特殊 ${info.specialPermissionCount}`;

    $('tab-permissions').textContent = `权限分析 (${info.permissions.length})`;
    $('tab-splits').textContent = info.isAppBundle
      ? `模块与详情 (${info.aabModules.length})`
      : `分包与详情 (${info.splits.length})`;
  }

  function renderMinSdkCompat() {
    const info = state.packageInfo;
    if (!info) return;
    const sub = $('meta-min-sub');
    sub.className = 'meta-sub';
    if (info.minSdk == null) {
      sub.textContent = '-';
      return;
    }
    const dev = getSelectedDevice();
    if (dev && dev.isOnline && dev.sdkVersion != null) {
      if (dev.sdkVersion >= info.minSdk) {
        sub.textContent = `API ${info.minSdk} · 当前设备兼容`;
        sub.classList.add('compat-ok');
      } else {
        sub.textContent = `API ${info.minSdk} · 高于当前设备!`;
        sub.classList.add('compat-bad');
      }
    } else {
      sub.textContent = `minSdkVersion: API ${info.minSdk}`;
    }
  }

  function renderInstallBar() {
    const info = state.packageInfo;
    const dev = getSelectedDevice();
    const lineEl = $('install-device-line');
    const hintEl = $('install-split-hint');
    const btn = $('btn-install');

    if (dev) {
      const specs = dev.isOnline
        ? ` [${dev.primaryAbi}${dev.density ? ` · ${dev.density}dpi` : ''}${dev.locale ? ` · ${dev.locale}` : ''}]`
        : '';
      lineEl.textContent = `${dev.isOnline ? '● ' : '▲ '}${dev.displayName}${specs}`;
      lineEl.style.color = dev.isOnline ? 'var(--text-primary)' : 'var(--warn)';
    } else {
      lineEl.textContent = '请通过 USB 连接 Android 手机并开启“USB 调试”';
      lineEl.style.color = 'var(--text-secondary)';
    }

    const selectedCount = state.splits.filter((s) => s.isSelected).length;
    if (!info) {
      hintEl.textContent = '';
    } else if (info.isAppBundle) {
      hintEl.textContent = '安装时由内置 bundletool 自动构建适配分包';
    } else if (state.splits.length > 1) {
      hintEl.textContent = `已勾选 ${selectedCount}/${state.splits.length} 个分包`;
    } else {
      hintEl.textContent = '单 APK 直接安装';
    }

    const canInstall = Boolean(
      info
      && dev
      && dev.isOnline
      && !state.isInstalling
      && (info.isAppBundle || selectedCount > 0)
    );
    btn.disabled = !canInstall;
    btn.textContent = state.isInstalling ? '正在安装...' : '安装到手机';
  }

  function setInstallBanner(type, message) {
    const el = $('install-status-banner');
    if (!type) {
      el.classList.add('hidden');
      return;
    }
    el.className = `banner banner-${type}`;
    el.textContent = message;
  }

  function renderPermissions() {
    const info = state.packageInfo;
    if (!info) return;
    const perms = info.permissions || [];

    // Filter chips
    const counts = {
      all: perms.length,
      dangerous: perms.filter((p) => p.risk === 'dangerous').length,
      special: perms.filter((p) => p.risk === 'special').length,
      normal: perms.filter((p) => p.risk === 'normal').length,
      vendor: perms.filter((p) => p.risk === 'vendor').length,
    };

    const defs = [
      { key: 'all', label: `全部 (${counts.all})`, cls: '' },
      { key: 'dangerous', label: `高危权限 (${counts.dangerous})`, cls: 'chip-danger' },
      { key: 'special', label: `特殊权限 (${counts.special})`, cls: 'chip-warn' },
      { key: 'normal', label: `普通权限 (${counts.normal})`, cls: 'chip-info' },
      { key: 'vendor', label: `厂商/自定义 (${counts.vendor})`, cls: '' },
    ];

    $('perm-filters').innerHTML = defs
      .filter((d) => d.key === 'all' || counts[d.key] > 0)
      .map((d) => `<button type="button" class="chip ${d.cls} ${state.riskFilter === d.key ? 'active' : ''}" data-risk="${d.key}">${d.label}</button>`)
      .join('');

    const q = state.searchQuery.trim().toLowerCase();
    const filtered = perms.filter((p) => {
      if (state.riskFilter !== 'all' && p.risk !== state.riskFilter) return false;
      if (!q) return true;
      return p.rawName.toLowerCase().includes(q)
        || p.title.toLowerCase().includes(q)
        || p.description.toLowerCase().includes(q)
        || p.group.toLowerCase().includes(q);
    });

    const listEl = $('perm-list');
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="empty-list-msg">${perms.length === 0 ? '此安装包未声明任何权限' : '没有匹配的权限项'}</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((p) => `
      <div class="perm-row">
        <div class="perm-risk-col">
          <span class="badge ${riskBadgeClass(p.risk)}">${escapeHtml(p.riskLabel)}</span>
        </div>
        <div class="perm-body">
          <div class="perm-head">
            <span class="perm-title">${escapeHtml(p.title)}</span>
            <span class="badge badge-muted">${escapeHtml(p.group)}</span>
            ${p.maxSdkVersion != null ? `<span class="badge badge-info">仅限 ≤ API ${p.maxSdkVersion}</span>` : ''}
          </div>
          <div class="perm-desc">${escapeHtml(p.description)}</div>
          <div class="perm-raw">${escapeHtml(p.rawName)}</div>
        </div>
        <button type="button" class="btn-ghost btn-copy-perm" data-perm="${escapeHtml(p.rawName)}">复制</button>
      </div>
    `).join('');
  }

  function renderSplitsAndDetails() {
    const info = state.packageInfo;
    if (!info) return;

    const rows = [
      ['包名 (Package)', info.packageName, true],
      ['版本', `${info.versionName} (versionCode ${info.versionCode})`, false],
      ['最低支持系统', info.minAndroidDisplay, false],
      ['目标适配系统', info.targetAndroidDisplay, false],
    ];
    if (info.compileAndroidDisplay) rows.push(['编译 SDK', info.compileAndroidDisplay, false]);
    if (info.launchableActivity) rows.push(['入口 Activity', info.launchableActivity, true]);
    if (info.supportedAbis.length > 0) rows.push(['支持 CPU 架构', info.supportedAbis.join(', '), true]);
    rows.push(['文件路径', info.sourcePath, true]);

    let html = `
      <div>
        <div class="section-head"><span>安装包详细信息</span></div>
        <div class="detail-table">
          ${rows.map(([k, v, mono]) => `
            <div class="detail-row">
              <div class="detail-key">${escapeHtml(k)}</div>
              <div class="detail-val ${mono ? 'mono' : ''}">${escapeHtml(v)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    if (info.obbFiles && info.obbFiles.length > 0) {
      html += `
        <div>
          <div class="section-head"><span>OBB 数据包 (${info.obbFiles.length})</span></div>
          ${info.obbFiles.map((p) => `<div class="split-row"><span class="badge badge-brand">OBB</span><span class="split-name">${escapeHtml(p)}</span></div>`).join('')}
        </div>
      `;
    }

    if (info.isAppBundle) {
      html += `
        <div>
          <div class="section-head"><span>AAB 包含的模块 (${info.aabModules.length})</span></div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${info.aabModules.map((m) => `
              <div class="split-row">
                <span class="badge ${m === 'base' ? 'badge-info' : 'badge-ok'}">${m === 'base' ? '主模块' : '动态模块'}</span>
                <span class="split-name">${escapeHtml(m)}</span>
              </div>
            `).join('')}
          </div>
          ${info.notes.length ? `<div class="banner banner-info" style="margin-top:8px;">${escapeHtml(info.notes.join('\n'))}</div>` : ''}
        </div>
      `;
    } else {
      const selectedCount = state.splits.filter((s) => s.isSelected).length;
      html += `
        <div>
          <div class="section-head">
            <span>包含的 APK 分包 (${selectedCount}/${state.splits.length} 已勾选)</span>
            ${state.splits.length > 1 ? '<button type="button" id="btn-rematch" class="btn btn-secondary btn-sm">按当前手机自动匹配</button>' : ''}
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${state.splits.map((s) => `
              <label class="split-row ${s.isSelected ? '' : 'dimmed'}">
                <input type="checkbox" class="split-toggle" data-split-id="${escapeHtml(s.id)}" ${s.isSelected ? 'checked' : ''} ${s.kind === 'base' ? 'disabled' : ''} />
                <span class="badge ${splitBadgeClass(s.kind)}">${escapeHtml(s.kindLabel)}</span>
                <span class="split-name">${escapeHtml(s.fileName)}</span>
                ${s.qualifier ? `<span class="muted-text">${escapeHtml(s.qualifier)}</span>` : ''}
                <span class="muted-text">${formatBytes(s.fileSize)}</span>
              </label>
            `).join('')}
          </div>
        </div>
      `;
    }

    $('splits-content').innerHTML = html;
  }

  function setActiveTab(tab) {
    state.activeTab = tab;
    for (const key of ['permissions', 'splits', 'logs']) {
      const btn = $(`tab-${key}`);
      const panel = $(`panel-${key}`);
      const active = key === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
      panel.classList.toggle('hidden', !active);
    }
  }

  // ---- Install Flow ----

  async function runInstall() {
    const info = state.packageInfo;
    const dev = getSelectedDevice();
    if (!info || !dev || !dev.isOnline || state.isInstalling) return;

    state.isInstalling = true;
    renderInstallBar();
    appendLog('────────────────────────────');
    setInstallBanner(
      'info',
      info.isAppBundle
        ? `正在通过内置 bundletool 构建适配分包并安装 ${info.appName} 到 ${dev.model}...`
        : `正在安装 ${info.appName} 到 ${dev.model}...`
    );

    const selectedApkPaths = state.splits.filter((s) => s.isSelected).map((s) => s.filePath);
    const options = {
      replaceExisting: $('opt-replace').checked,
      allowDowngrade: $('opt-downgrade').checked,
      grantAllPermissions: $('opt-grant').checked,
    };

    const res = await api.installPackage({
      selectedApkPaths,
      device: dev,
      options,
    });

    state.isInstalling = false;
    renderInstallBar();

    if (res.ok) {
      setInstallBanner('ok', `✓ 已成功安装到 ${dev.model || dev.serial}`);
    } else {
      appendLog(`✗ ${res.error}`);
      setInstallBanner('error', res.error);
    }
  }

  // ---- Event Wiring ----

  async function handlePickPackage() {
    const filePath = await api.pickPackage();
    if (filePath) await loadPackage(filePath);
  }

  $('btn-pick-pkg').addEventListener('click', handlePickPackage);
  $('btn-empty-pick').addEventListener('click', handlePickPackage);
  $('btn-refresh-devices').addEventListener('click', refreshDevices);
  $('btn-settings').addEventListener('click', openSettingsDialog);
  $('btn-install').addEventListener('click', runInstall);

  $('device-select').addEventListener('change', async (e) => {
    state.selectedDeviceSerial = e.target.value;
    if (state.splits.length > 0) {
      state.splits = await api.matchSplits(state.splits, getSelectedDevice());
    }
    renderDevices();
    renderInstallBar();
    renderMinSdkCompat();
    if (state.activeTab === 'splits') renderSplitsAndDetails();
  });

  $('btn-copy-pkg').addEventListener('click', async () => {
    if (!state.packageInfo) return;
    await api.copyText(state.packageInfo.packageName);
    const btn = $('btn-copy-pkg');
    btn.textContent = '已复制';
    setTimeout(() => { btn.textContent = '复制'; }, 1400);
  });

  $('tab-permissions').addEventListener('click', () => setActiveTab('permissions'));
  $('tab-splits').addEventListener('click', () => { setActiveTab('splits'); renderSplitsAndDetails(); });
  $('tab-logs').addEventListener('click', () => setActiveTab('logs'));

  $('perm-search').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderPermissions();
  });

  $('perm-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-risk]');
    if (!btn) return;
    const risk = btn.dataset.risk;
    state.riskFilter = state.riskFilter === risk ? 'all' : risk;
    renderPermissions();
  });

  $('perm-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button.btn-copy-perm');
    if (!btn) return;
    await api.copyText(btn.dataset.perm);
    btn.textContent = '已复制';
    setTimeout(() => { btn.textContent = '复制'; }, 1200);
  });

  $('splits-content').addEventListener('change', (e) => {
    const cb = e.target.closest('input.split-toggle');
    if (!cb) return;
    const id = cb.dataset.splitId;
    const target = state.splits.find((s) => s.id === id);
    if (target && target.kind !== 'base') {
      target.isSelected = cb.checked;
      renderInstallBar();
      renderSplitsAndDetails();
    }
  });

  $('splits-content').addEventListener('click', async (e) => {
    if (e.target.closest('#btn-rematch')) {
      state.splits = await api.matchSplits(state.splits, getSelectedDevice());
      renderInstallBar();
      renderSplitsAndDetails();
    }
  });

  $('btn-copy-logs').addEventListener('click', async () => {
    await api.copyText(state.logs.join('\n'));
  });
  $('btn-clear-logs').addEventListener('click', () => {
    state.logs = [];
    $('logs-output').textContent = '';
  });

  // Settings Dialog actions
  const dialog = $('settings-dialog');
  dialog.addEventListener('close', async () => {
    const action = dialog.returnValue;
    dialog.returnValue = '';
    if (action === 'save') {
      const next = {
        customAdbPath: $('input-adb').value,
        customJavaPath: $('input-java').value,
        customBundletoolJar: $('input-bundletool').value,
        aabKeystorePath: $('input-ks-path').value,
        aabKeyAlias: $('input-ks-alias').value,
        aabKeystorePassword: $('input-ks-pass').value,
        aabKeyPassword: $('input-key-pass').value,
      };
      await api.saveSettings(next);
      await refreshRuntimeStatus();
      await refreshDevices();
    }
  });

  $('btn-reset-settings').addEventListener('click', async () => {
    $('input-adb').value = '';
    $('input-java').value = '';
    $('input-bundletool').value = '';
    $('input-ks-path').value = '';
    $('input-ks-alias').value = '';
    $('input-ks-pass').value = '';
    $('input-key-pass').value = '';
    await api.saveSettings({});
    await refreshRuntimeStatus();
  });

  const wireBrowse = (btnId, inputId, title) => {
    $(btnId).addEventListener('click', async () => {
      const picked = await api.pickFile(title);
      if (picked) $(inputId).value = picked;
    });
  };
  wireBrowse('browse-adb', 'input-adb', '选择 ADB 可执行文件');
  wireBrowse('browse-java', 'input-java', '选择 Java 可执行文件');
  wireBrowse('browse-bundletool', 'input-bundletool', '选择 bundletool-all.jar');
  wireBrowse('browse-ks', 'input-ks-path', '选择 Keystore 证书文件 (.jks / .keystore)');

  // Drag & Drop anywhere on window
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    $('drop-overlay').classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('drop-overlay').classList.add('hidden');
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('drop-overlay').classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const filePath = api.getPathForFile(file);
    if (filePath) await loadPackage(filePath);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      handlePickPackage();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      refreshDevices();
    }
  });

  // Push events from main process
  api.onInstallLog((line) => appendLog(line));
  api.onOpenFile((filePath) => loadPackage(filePath));

  // Initial load
  refreshRuntimeStatus();
  refreshDevices();
})();
