// ---------------------------------------------------------------------------
//  Element refs
// ---------------------------------------------------------------------------

const pickBtn = document.getElementById('pickBtn');
const recheckBtn = document.getElementById('recheckBtn');
const prereqList = document.getElementById('prereqList');
const prereqCard = document.getElementById('prereqCard');
const togglePrereqBtn = document.getElementById('togglePrereqBtn');
const checkUpdatesBtn = document.getElementById('checkUpdatesBtn');
const clearCacheBtn = document.getElementById('clearCacheBtn');
const projectLabel = document.getElementById('projectLabel');
const projectStatus = document.getElementById('projectStatus');
const buildBtn = document.getElementById('buildBtn');
const cancelBtn = document.getElementById('cancelBtn');
const logEl = document.getElementById('log');
const clearLogBtn = document.getElementById('clearLogBtn');
const copyLogBtn = document.getElementById('copyLogBtn');
const resultCard = document.getElementById('resultCard');
const resultBody = document.getElementById('resultBody');
const resultFlowBadge = document.getElementById('resultFlowBadge');

const updateBanner = document.getElementById('updateBanner');
const updateText = document.getElementById('updateText');
const updateDownloadBtn = document.getElementById('updateDownloadBtn');
const updateSkipBtn = document.getElementById('updateSkipBtn');
const updateDismissBtn = document.getElementById('updateDismissBtn');

const statusBar = document.getElementById('buildStatusBar');
const statusFlow = document.getElementById('statusFlow');
const statusPhase = document.getElementById('statusPhase');
const statusTask = document.getElementById('statusTask');
const statusElapsed = document.getElementById('statusElapsed');
const progressStrip = document.getElementById('progressStrip');
const progressFill = document.getElementById('progressFill');

const recentProjects = document.getElementById('recentProjects');
const recentList = document.getElementById('recentList');

const offlineProject = document.getElementById('offlineProject');
const offlineWebsite = document.getElementById('offlineWebsite');

const signingSection = document.getElementById('signingSection');
const signingEnabled = document.getElementById('signingEnabled');
const signingFields = document.getElementById('signingFields');
const pickKeystoreBtn = document.getElementById('pickKeystoreBtn');
const createKeystoreBtn = document.getElementById('createKeystoreBtn');
const keystoreLabel = document.getElementById('keystoreLabel');
const aliasInput = document.getElementById('aliasInput');
const storePassInput = document.getElementById('storePassInput');
const keyPassInput = document.getElementById('keyPassInput');
const rememberPassCheck = document.getElementById('rememberPassCheck');

const tabProject = document.getElementById('tabProject');
const tabWebsite = document.getElementById('tabWebsite');
const panelProject = document.getElementById('panelProject');
const panelWebsite = document.getElementById('panelWebsite');
const pickWebBtn = document.getElementById('pickWebBtn');
const webLabel = document.getElementById('webLabel');
const webStatus = document.getElementById('webStatus');
const sourceRow = document.getElementById('sourceRow');
const sourceSelect = document.getElementById('sourceSelect');
const sourceHint = document.getElementById('sourceHint');
const buildSourceBtn = document.getElementById('buildSourceBtn');
const appNameInput = document.getElementById('appNameInput');
const packageInput = document.getElementById('packageInput');
const webBuildBtn = document.getElementById('webBuildBtn');
const webCancelBtn = document.getElementById('webCancelBtn');
const pickIconBtn = document.getElementById('pickIconBtn');
const clearIconBtn = document.getElementById('clearIconBtn');
const iconLabel = document.getElementById('iconLabel');
const iconPreview = document.getElementById('iconPreview');
const pickProjectIconBtn = document.getElementById('pickProjectIconBtn');
const clearProjectIconBtn = document.getElementById('clearProjectIconBtn');
const projectIconLabel = document.getElementById('projectIconLabel');
const projectIconPreview = document.getElementById('projectIconPreview');

// ---------------------------------------------------------------------------
//  State
// ---------------------------------------------------------------------------

let selectedProjectDir = null;
let projectValid = false;
let prereqsOk = false;
let selectedProjectIconPath = null;

let selectedWebsiteDir = null;
let websiteValid = false;
let packageEdited = false;
let selectedIconPath = null;
let websiteInspection = null;
let resolvedSiteDir = null;

let selectedKeystorePath = null;
let latestUpdate = null;

// The single source of truth for "is something building". Only 'build-done'
// from main ends a build — cancel just requests it and waits.
const buildState = {
  running: false,
  flow: null,          // 'project' | 'website'
  startedAt: 0,
  timerId: null,
};

// ---------------------------------------------------------------------------
//  Small helpers
// ---------------------------------------------------------------------------

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) {
  return String(str).replace(/"/g, '&quot;');
}
function toFileUrl(file) {
  return `file:///${encodeURI(file.replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
}
function formatElapsed(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function timeAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
function flowLabel(flow) {
  return flow === 'website' ? 'Website' : 'Android Project';
}

function appendLog(text) {
  logEl.textContent += text;
  logEl.scrollTop = logEl.scrollHeight;
}

// ---------------------------------------------------------------------------
//  Prerequisites
// ---------------------------------------------------------------------------

function describeSource(source) {
  switch (source) {
    case 'manual':   return 'manually set';
    case 'JAVA_HOME':return 'from JAVA_HOME';
    case 'scan':     return 'auto-detected';
    case 'PATH':     return 'on PATH';
    case 'env':      return 'from ANDROID_HOME';
    case 'default':  return 'default install';
    case 'bundled':  return 'bundled with APK Exporter';
    default:         return '';
  }
}

async function refreshPrereqs() {
  const { jdk, sdk } = await window.api.checkPrereqs();
  const exportPath = await window.api.getExportPath();

  prereqList.innerHTML = '';
  prereqList.appendChild(renderPrereqRow({
    name: 'Java (JDK)',
    ok: jdk.found,
    detail: jdk.found
      ? `Java ${jdk.major}${jdk.home ? ` at ${jdk.home}` : ' on PATH'} (${describeSource(jdk.source)}) — the right JDK is picked per build automatically`
      : 'Not found. The bundled JDK is used when available; otherwise set a path manually.',
    installKey: 'jdk',
    isManual: jdk.source === 'manual',
    isBundled: jdk.source === 'bundled',
    onBrowse: () => window.api.pickJdkFolder(),
    onClear: () => window.api.clearJdkPath(),
    onRevealBundled: () => window.api.revealBundled('jdk'),
  }));
  prereqList.appendChild(renderPrereqRow({
    name: 'Android SDK',
    ok: sdk.found,
    detail: sdk.found
      ? `Found at ${sdk.home} (${describeSource(sdk.source)})`
      : 'Not found. The bundled Android SDK is used when available; otherwise set a path manually.',
    installKey: 'sdk',
    isManual: sdk.source === 'manual',
    isBundled: sdk.source === 'bundled',
    onBrowse: () => window.api.pickSdkFolder(),
    onClear: () => window.api.clearSdkPath(),
    onRevealBundled: () => window.api.revealBundled('sdk'),
  }));
  prereqList.appendChild(renderPrereqRow({
    name: 'Export Folder',
    ok: true,
    detail: `Finished APKs are copied to ${exportPath.dir} (${exportPath.isManual ? 'custom location' : 'default location'})`,
    isManual: exportPath.isManual,
    onBrowse: () => window.api.pickExportPath(),
    onClear: () => window.api.clearExportPath(),
  }));

  prereqsOk = jdk.found && sdk.found;
  updateBuildButton();
  updateWebBuildButton();
}

function renderPrereqRow({ name, ok, detail, installKey, isManual, isBundled, onBrowse, onClear, onRevealBundled }) {
  const row = document.createElement('div');
  row.className = 'prereq-item';
  const actions = [];
  if (!ok) actions.push('<button class="btn primary small install-btn">Install</button>');
  if (isBundled) actions.push('<button class="btn ghost small bundled-btn">Show in Folder</button>');
  actions.push('<button class="btn ghost small browse-btn">Set Path Manually</button>');
  if (isManual) actions.push('<button class="btn ghost small reset-btn">Auto-detect</button>');

  row.innerHTML = `
    <div class="prereq-left">
      <span class="badge ${ok ? 'good' : 'bad'}">${ok ? 'OK' : 'MISSING'}</span>
      <span class="text">
        <span class="prereq-name">${escapeHtml(name)}</span>
        <span class="prereq-detail">${escapeHtml(detail)}</span>
      </span>
    </div>
    <div class="prereq-actions">
      ${actions.join('')}
    </div>
  `;

  if (!ok) {
    row.querySelector('.install-btn').addEventListener('click', () => window.api.openGuidanceLink(installKey));
  }
  if (isBundled) {
    row.querySelector('.bundled-btn').addEventListener('click', onRevealBundled);
  }
  row.querySelector('.browse-btn').addEventListener('click', async () => {
    const result = await onBrowse();
    if (!result) return;
    if (!result.ok) {
      alert(result.error);
      return;
    }
    refreshPrereqs();
  });
  if (isManual) {
    row.querySelector('.reset-btn').addEventListener('click', async () => {
      await onClear();
      refreshPrereqs();
    });
  }
  return row;
}

recheckBtn.addEventListener('click', refreshPrereqs);

togglePrereqBtn.addEventListener('click', () => {
  const collapsed = prereqCard.classList.toggle('collapsed');
  prereqList.classList.toggle('hidden', collapsed);
  togglePrereqBtn.textContent = collapsed ? 'Show' : 'Hide';
});

clearCacheBtn.addEventListener('click', async () => {
  if (!confirm('Clear the downloaded-dependency cache? The next build re-copies the bundled cache and re-downloads anything extra.')) return;
  const res = await window.api.clearGradleCache();
  if (!res.ok) alert(res.error);
  else appendLog('[apk-exporter] Dependency cache cleared. It will be rebuilt on the next build.\n');
});

// ---------------------------------------------------------------------------
//  Update banner
// ---------------------------------------------------------------------------

function showUpdateBanner(info) {
  latestUpdate = info;
  updateText.innerHTML = `New version available: <b>v${escapeHtml(info.latest)}</b> (you have v${escapeHtml(info.current)})`;
  updateBanner.classList.remove('hidden');
}

window.api.onUpdateAvailable(showUpdateBanner);

updateDownloadBtn.addEventListener('click', () => {
  window.api.openReleasePage(latestUpdate && latestUpdate.url);
});
updateSkipBtn.addEventListener('click', async () => {
  if (latestUpdate) await window.api.skipUpdateVersion(latestUpdate.latest);
  updateBanner.classList.add('hidden');
});
updateDismissBtn.addEventListener('click', () => updateBanner.classList.add('hidden'));

checkUpdatesBtn.addEventListener('click', async () => {
  checkUpdatesBtn.disabled = true;
  const orig = checkUpdatesBtn.textContent;
  checkUpdatesBtn.textContent = 'Checking...';
  const res = await window.api.checkUpdates();
  checkUpdatesBtn.disabled = false;
  checkUpdatesBtn.textContent = orig;
  if (res.status === 'update-available') {
    showUpdateBanner(res);
  } else if (res.status === 'up-to-date') {
    alert(`You are up to date (v${res.current}).`);
  } else {
    alert('Could not reach GitHub to check for updates. Try again when you are online.');
  }
});

// ---------------------------------------------------------------------------
//  Build status bar
// ---------------------------------------------------------------------------

const PHASE_TEXT = {
  'preparing': 'Preparing',
  'downloading-gradle': 'Downloading Gradle',
  'seeding-cache': 'Preparing offline cache',
  'starting': 'Starting Gradle',
  'running': 'Building',
  'signing': 'Signing APK',
  'cancelling': 'Cancelling...',
};

function setStatusIdle() {
  statusBar.className = 'status-bar idle';
  statusFlow.classList.add('hidden');
  statusPhase.textContent = 'Ready';
  statusTask.textContent = '';
  statusElapsed.textContent = '';
  progressStrip.className = 'progress-strip idle';
  progressFill.style.width = '0%';
}

function beginBuildUI(flow) {
  buildState.running = true;
  buildState.flow = flow;
  buildState.startedAt = Date.now();

  logEl.textContent = '';
  resultCard.classList.add('hidden');

  statusBar.className = 'status-bar running';
  statusFlow.textContent = flowLabel(flow);
  statusFlow.classList.remove('hidden');
  statusPhase.textContent = 'Preparing';
  statusTask.textContent = '';
  progressStrip.className = 'progress-strip indeterminate';
  progressFill.style.width = '';

  if (buildState.timerId) clearInterval(buildState.timerId);
  buildState.timerId = setInterval(() => {
    statusElapsed.textContent = formatElapsed(Date.now() - buildState.startedAt);
  }, 1000);
  statusElapsed.textContent = '00:00';

  buildBtn.disabled = true;
  webBuildBtn.disabled = true;
  const isProject = flow === 'project';
  (isProject ? cancelBtn : webCancelBtn).classList.remove('hidden');
  cancelBtn.disabled = false;
  webCancelBtn.disabled = false;
}

function endBuildUI(result) {
  buildState.running = false;
  if (buildState.timerId) {
    clearInterval(buildState.timerId);
    buildState.timerId = null;
  }
  const elapsed = formatElapsed(Date.now() - buildState.startedAt);
  statusElapsed.textContent = elapsed;
  statusTask.textContent = '';

  if (result.cancelled) {
    statusBar.className = 'status-bar cancelled';
    statusPhase.textContent = 'Cancelled';
    progressStrip.className = 'progress-strip idle';
  } else if (result.ok) {
    statusBar.className = 'status-bar success';
    statusPhase.textContent = `Done in ${elapsed}`;
    progressStrip.className = 'progress-strip done';
  } else {
    statusBar.className = 'status-bar failed';
    statusPhase.textContent = 'Failed';
    progressStrip.className = 'progress-strip failed';
  }

  cancelBtn.classList.add('hidden');
  webCancelBtn.classList.add('hidden');
  updateBuildButton();
  updateWebBuildButton();
}

window.api.onBuildStatus((payload) => {
  if (!buildState.running) return;
  const text = PHASE_TEXT[payload.phase] || payload.phase;
  statusPhase.textContent = payload.detail ? `${text} — ${payload.detail}` : text;
  if (payload.phase === 'downloading-gradle' && payload.progress && payload.progress.total) {
    const pct = Math.min(100, (payload.progress.received / payload.progress.total) * 100);
    progressStrip.className = 'progress-strip';
    progressFill.style.width = `${pct.toFixed(1)}%`;
  } else if (payload.phase !== 'cancelling') {
    progressStrip.className = 'progress-strip indeterminate';
    progressFill.style.width = '';
  }
});

window.api.onBuildLog((chunk) => {
  appendLog(chunk);
  if (!buildState.running) return;
  // Surface build phases from the raw Gradle output.
  const taskMatch = chunk.match(/^> Task (:\S+)/m);
  if (taskMatch) {
    statusPhase.textContent = 'Building';
    statusTask.textContent = taskMatch[1];
  } else if (/^Download(?:ing)? https?:\/\//m.test(chunk)) {
    statusTask.textContent = 'downloading dependencies...';
  }
});

// ---------------------------------------------------------------------------
//  Build buttons / gating
// ---------------------------------------------------------------------------

function updateBuildButton() {
  buildBtn.disabled = buildState.running || !(selectedProjectDir && projectValid && prereqsOk);
}

function isValidPackage(pkg) {
  return /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(pkg || '');
}

function updateWebBuildButton() {
  const pkgOk = isValidPackage(packageInput.value.trim());
  const nameOk = appNameInput.value.trim().length > 0;
  webBuildBtn.disabled = buildState.running || !(selectedWebsiteDir && websiteValid && prereqsOk && pkgOk && nameOk);
}

// ---------------------------------------------------------------------------
//  Signing
// ---------------------------------------------------------------------------

function activeBuildType() {
  const name = tabWebsite.classList.contains('active') ? 'buildTypeWeb' : 'buildType';
  const checked = document.querySelector(`input[name="${name}"]:checked`);
  return checked ? checked.value : 'debug';
}

function updateSigningVisibility() {
  signingSection.classList.toggle('hidden', activeBuildType() !== 'release');
  signingFields.classList.toggle('hidden', !signingEnabled.checked);
}

document.querySelectorAll('input[name="buildType"], input[name="buildTypeWeb"]').forEach((el) => {
  el.addEventListener('change', updateSigningVisibility);
});
signingEnabled.addEventListener('change', updateSigningVisibility);

pickKeystoreBtn.addEventListener('click', async () => {
  const file = await window.api.pickKeystoreFile();
  if (!file) return;
  selectedKeystorePath = file;
  keystoreLabel.textContent = file;
});

createKeystoreBtn.addEventListener('click', async () => {
  const alias = aliasInput.value.trim() || 'release';
  const storePass = storePassInput.value;
  if (!storePass || storePass.length < 6) {
    alert('Enter a keystore password first (at least 6 characters) — it will be used for the new keystore.');
    return;
  }
  const res = await window.api.createKeystore({
    alias,
    storePass,
    keyPass: keyPassInput.value || storePass,
    commonName: appNameInput.value.trim() || 'APK Exporter User',
  });
  if (!res) return;
  if (!res.ok) {
    alert(res.error);
    return;
  }
  selectedKeystorePath = res.keystorePath;
  keystoreLabel.textContent = res.keystorePath;
  aliasInput.value = alias;
  appendLog(`[apk-exporter] Created keystore: ${res.keystorePath}\n`);
});

async function loadSigningConfig() {
  const cfg = await window.api.getSigningConfig();
  if (cfg.keystorePath) {
    selectedKeystorePath = cfg.keystorePath;
    keystoreLabel.textContent = cfg.keystorePath;
  }
  if (cfg.alias) aliasInput.value = cfg.alias;
  rememberPassCheck.checked = !!cfg.rememberPasswords;
  if (cfg.hasStoredPasswords) {
    storePassInput.placeholder = '(saved — leave blank to use it)';
    keyPassInput.placeholder = '(saved)';
  }
}

function collectSigningOptions(buildType) {
  if (buildType !== 'release' || !signingEnabled.checked) return null;
  // Persist path/alias (and passwords when opted in) for next time.
  window.api.setSigningConfig({
    keystorePath: selectedKeystorePath || '',
    alias: aliasInput.value.trim(),
    rememberPasswords: rememberPassCheck.checked,
    storePass: rememberPassCheck.checked ? storePassInput.value : '',
    keyPass: rememberPassCheck.checked ? keyPassInput.value : '',
  });
  return {
    enabled: true,
    keystorePath: selectedKeystorePath || '',
    alias: aliasInput.value.trim(),
    storePass: storePassInput.value,
    keyPass: keyPassInput.value,
  };
}

// ---------------------------------------------------------------------------
//  Recents
// ---------------------------------------------------------------------------

async function loadRecents() {
  try {
    const { recentProjects: items } = await window.api.getHistory();
    const projects = (items || []).filter((r) => r.flow === 'project');
    if (!projects.length) {
      recentProjects.classList.add('hidden');
      return;
    }
    recentProjects.classList.remove('hidden');
    recentList.innerHTML = '';
    for (const item of projects.slice(0, 5)) {
      const row = document.createElement('div');
      row.className = 'recent-item';
      row.title = item.path;
      row.innerHTML = `
        <span class="recent-dot ${item.lastResult || ''}"></span>
        <span class="recent-name">${escapeHtml(item.name || '')}</span>
        <span class="recent-path">${escapeHtml(item.path)}</span>
        <span class="recent-time">${item.lastBuiltAt ? timeAgo(item.lastBuiltAt) : ''}</span>
        <button class="recent-remove" title="Remove from list" aria-label="Remove">✕</button>
      `;
      row.addEventListener('click', async (e) => {
        if (e.target.closest('.recent-remove')) return;
        const res = await window.api.selectRecentProject(item.path);
        if (!res.ok) {
          alert(res.error);
          loadRecents();
          return;
        }
        applyProjectInfo(res);
      });
      row.querySelector('.recent-remove').addEventListener('click', async () => {
        await window.api.removeRecent(item.path, 'project');
        loadRecents();
      });
      recentList.appendChild(row);
    }
  } catch (_) {}
}

// ---------------------------------------------------------------------------
//  Android Project flow
// ---------------------------------------------------------------------------

function describeToolchain(tc) {
  if (!tc) return '';
  if (tc.source === 'wrapper') return `Gradle ${tc.wantedGradle} (from the project's wrapper)`;
  if (tc.source === 'agp') return `AGP ${tc.agpVersion} → Gradle ${tc.wantedGradle}`;
  return `default Gradle ${tc.wantedGradle}`;
}

function applyProjectInfo(result) {
  selectedProjectDir = result.dir;
  projectValid = result.valid && !(result.toolchain && result.toolchain.tooOld);
  projectLabel.textContent = result.dir;

  projectStatus.classList.remove('hidden', 'ok', 'bad');
  if (result.toolchain && result.toolchain.tooOld) {
    projectStatus.classList.add('bad');
    projectStatus.textContent = `This project's toolchain is too old (AGP ${result.toolchain.agpVersion || '?'} / Gradle ${result.toolchain.wrapperVersion || '?'}). Open it once in Android Studio and accept the upgrade suggestions, then pick it again.`;
  } else if (result.valid) {
    projectStatus.classList.add('ok');
    projectStatus.textContent = `Android project detected: ${result.projectName} — ${describeToolchain(result.toolchain)}`;
  } else {
    projectStatus.classList.add('bad');
    projectStatus.textContent = 'This does not look like an Android Gradle project (no app module or settings.gradle found). Pick the project root folder.';
  }
  updateBuildButton();
}

pickBtn.addEventListener('click', async () => {
  const result = await window.api.pickProjectFolder();
  if (!result) return;
  applyProjectInfo(result);
  loadRecents();
});

pickProjectIconBtn.addEventListener('click', async () => {
  const file = await window.api.pickIconFile();
  if (!file) return;
  selectedProjectIconPath = file;
  projectIconLabel.textContent = file;
  projectIconPreview.src = toFileUrl(file);
  projectIconPreview.classList.remove('hidden');
  clearProjectIconBtn.classList.remove('hidden');
});

clearProjectIconBtn.addEventListener('click', () => {
  selectedProjectIconPath = null;
  projectIconLabel.textContent = "No icon selected (project's existing icon will be used)";
  projectIconPreview.removeAttribute('src');
  projectIconPreview.classList.add('hidden');
  clearProjectIconBtn.classList.add('hidden');
});

buildBtn.addEventListener('click', async () => {
  if (!selectedProjectDir || buildState.running) return;
  const buildType = document.querySelector('input[name="buildType"]:checked').value;
  const signing = collectSigningOptions(buildType);

  beginBuildUI('project');
  const res = await window.api.startBuild(
    selectedProjectDir, buildType, selectedProjectIconPath, offlineProject.checked, signing
  );
  if (!res.ok) {
    appendLog(`\nError: ${res.error}\n`);
    endBuildUI({ ok: false });
    renderResult({ ok: false, error: res.error, flow: 'project' });
  }
});

async function requestCancel() {
  if (!buildState.running) return;
  cancelBtn.disabled = true;
  webCancelBtn.disabled = true;
  statusPhase.textContent = 'Cancelling...';
  appendLog('\n[apk-exporter] Cancelling build...\n');
  await window.api.cancelBuild();
  // The UI stays in "cancelling" until main confirms with build-done.
}

cancelBtn.addEventListener('click', requestCancel);
webCancelBtn.addEventListener('click', requestCancel);

// ---------------------------------------------------------------------------
//  Build results (+ install to device)
// ---------------------------------------------------------------------------

window.api.onBuildDone((result) => {
  endBuildUI(result);
  renderResult(result);
  loadRecents();
});

function renderResult(result) {
  resultCard.classList.remove('hidden');
  resultFlowBadge.textContent = flowLabel(result.flow);
  resultFlowBadge.classList.remove('hidden');

  if (result.cancelled) {
    resultBody.innerHTML = '<p class="muted" style="margin:0">Build cancelled — nothing was produced. Anything already downloaded stays cached for the next run.</p>';
    return;
  }

  if (!result.ok) {
    const hintHtml = (result.hints || []).map((h) => `
      <div class="hint-item">
        <span dir="auto">${escapeHtml(h.en)}</span>
        <span class="fa-line" dir="rtl">${escapeHtml(h.fa)}</span>
      </div>
    `).join('');
    resultBody.innerHTML = `
      <p class="result-error">Build failed: ${escapeHtml(result.error || 'Unknown error')}</p>
      ${hintHtml ? `<div class="hint-list">${hintHtml}</div>` : ''}
    `;
    return;
  }

  const apks = result.apks || [];
  const exported = (result.exported && result.exported.files) || [];
  if (!apks.length) {
    resultBody.innerHTML = '<p class="muted">Build succeeded but no APK file was found in the build outputs.</p>';
    return;
  }

  const showExported = exported.length > 0;
  resultBody.innerHTML =
    (showExported
      ? `<p class="muted" style="margin:0 0 6px">Exported to: <span class="apk-path">${escapeHtml(result.exported.dir)}</span>${result.signed ? ' <span class="status-chip">release-signed</span>' : ''}</p>`
      : '') +
    `<div class="device-row">
      <select id="deviceSelect"><option value="">No phone detected</option></select>
      <button id="refreshDevicesBtn" class="btn ghost small">Refresh Devices</button>
      <span id="deviceHint" class="device-hint"></span>
    </div>` +
    apks.map((apkPath, i) => {
      const exportedPath = exported[i] || '';
      const installPath = exportedPath || apkPath;
      return `
      <div class="apk-item">
        <div class="apk-paths">
          <span class="apk-path">${escapeHtml(apkPath)}</span>
          ${exportedPath ? `<span class="apk-path exported">→ ${escapeHtml(exportedPath)}</span>` : ''}
        </div>
        <div class="apk-actions">
          <span class="install-status" data-slot="${i}"></span>
          <button class="btn ghost small install-apk-btn" data-path="${escapeAttr(installPath)}" data-slot="${i}" disabled>Install on Phone</button>
          <button class="btn primary small reveal-btn" data-path="${escapeAttr(installPath)}">Show in Folder</button>
        </div>
      </div>
    `;
    }).join('');

  resultBody.querySelectorAll('.reveal-btn').forEach((btn) => {
    btn.addEventListener('click', () => window.api.revealFile(btn.dataset.path));
  });
  resultBody.querySelectorAll('.install-apk-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const select = document.getElementById('deviceSelect');
      const serial = select && select.value;
      if (!serial) return;
      const slot = resultBody.querySelector(`.install-status[data-slot="${btn.dataset.slot}"]`);
      btn.disabled = true;
      if (slot) { slot.textContent = 'installing...'; slot.className = 'install-status'; }
      const res = await window.api.installApk(serial, btn.dataset.path);
      btn.disabled = false;
      if (slot) {
        slot.textContent = res.ok ? 'installed ✓' : res.error;
        slot.className = `install-status ${res.ok ? 'ok' : 'bad'}`;
      }
    });
  });
  document.getElementById('refreshDevicesBtn').addEventListener('click', refreshDevices);
  refreshDevices();
}

async function refreshDevices() {
  const select = document.getElementById('deviceSelect');
  const hint = document.getElementById('deviceHint');
  if (!select) return;
  select.innerHTML = '<option value="">Looking for phones...</option>';
  const res = await window.api.listDevices();
  const devices = (res && res.devices) || [];
  const ready = devices.filter((d) => d.state === 'device');
  const unauthorized = devices.filter((d) => d.state === 'unauthorized');

  select.innerHTML = '';
  if (!ready.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = devices.length ? 'No authorized phone' : 'No phone detected';
    select.appendChild(opt);
  }
  for (const d of ready) {
    const opt = document.createElement('option');
    opt.value = d.serial;
    opt.textContent = d.model ? `${d.model} (${d.serial})` : d.serial;
    select.appendChild(opt);
  }

  if (hint) {
    if (unauthorized.length) {
      hint.textContent = 'Phone found but unauthorized — confirm the "Allow USB debugging" prompt on it, then Refresh.';
    } else if (!devices.length) {
      hint.textContent = 'Connect a phone with USB debugging enabled to install directly.';
    } else {
      hint.textContent = '';
    }
  }
  resultBody.querySelectorAll('.install-apk-btn').forEach((btn) => {
    btn.disabled = !ready.length;
  });
}

// ---------------------------------------------------------------------------
//  Log actions
// ---------------------------------------------------------------------------

clearLogBtn.addEventListener('click', () => {
  logEl.textContent = '';
});

copyLogBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(logEl.textContent || '');
    const orig = copyLogBtn.textContent;
    copyLogBtn.textContent = 'Copied!';
    setTimeout(() => { copyLogBtn.textContent = orig; }, 1200);
  } catch (_) {}
});

// ---------------------------------------------------------------------------
//  Tabs
// ---------------------------------------------------------------------------

function selectTab(which) {
  const isProject = which === 'project';
  tabProject.classList.toggle('active', isProject);
  tabWebsite.classList.toggle('active', !isProject);
  panelProject.classList.toggle('hidden', !isProject);
  panelWebsite.classList.toggle('hidden', isProject);
  updateSigningVisibility();
}

function selectTabFromHash() {
  const h = (window.location.hash || '').toLowerCase();
  if (h === '#website') selectTab('website');
  else selectTab('project');
}

tabProject.addEventListener('click', () => selectTab('project'));
tabWebsite.addEventListener('click', () => selectTab('website'));
window.addEventListener('hashchange', selectTabFromHash);

// ---------------------------------------------------------------------------
//  Website → APK flow
// ---------------------------------------------------------------------------

pickWebBtn.addEventListener('click', async () => {
  const result = await window.api.pickWebsiteFolder();
  if (!result) return;

  selectedWebsiteDir = result.dir;
  websiteInspection = result.inspection;
  resolvedSiteDir = result.resolvedSiteDir || result.dir;
  websiteValid = result.valid;
  webLabel.textContent = result.dir;

  if (!appNameInput.value.trim()) appNameInput.value = result.suggestedName || '';
  if (!packageEdited) packageInput.value = result.suggestedPackage || '';

  webStatus.classList.remove('hidden', 'ok', 'bad');
  if (result.valid) {
    webStatus.classList.add('ok');
    webStatus.textContent = result.entry
      ? `Website detected — entry page: ${result.entry}`
      : 'Folder selected.';
  } else {
    webStatus.classList.add('bad');
    webStatus.textContent = websiteInspection.buildable
      ? 'No built site found yet. Click "Build source first" to run npm install + build.'
      : 'No HTML file found in this folder. Pick the folder that contains your index.html.';
  }

  renderSourceRow();
  updateWebBuildButton();
});

function renderSourceRow() {
  if (!websiteInspection) {
    sourceRow.classList.add('hidden');
    return;
  }
  sourceRow.classList.remove('hidden');
  sourceSelect.innerHTML = '';

  const inspection = websiteInspection;
  const rootOpt = document.createElement('option');
  rootOpt.value = '__root__';
  rootOpt.textContent = '(use this folder directly)';
  sourceSelect.appendChild(rootOpt);

  const outputDirs = (inspection.outputDirs || []).filter((d) => d.hasEntry);
  for (const d of outputDirs) {
    const opt = document.createElement('option');
    opt.value = d.name;
    opt.textContent = `${d.name}/  (detected site output)`;
    sourceSelect.appendChild(opt);
  }

  if (resolvedSiteDir && resolvedSiteDir !== selectedWebsiteDir) {
    const seg = resolvedSiteDir.slice(selectedWebsiteDir.length).replace(/^[\\/]/, '');
    if ([...sourceSelect.options].some((o) => o.value === seg)) {
      sourceSelect.value = seg;
    }
  }

  buildSourceBtn.classList.toggle('hidden', !inspection.buildable);
  if (inspection.buildable) {
    sourceHint.textContent = inspection.framework
      ? `${inspection.framework} project — click to run npm install + build before exporting.`
      : 'package.json has a build script — click to run npm install + build.';
  } else {
    sourceHint.textContent = '';
  }
}

sourceSelect.addEventListener('change', () => {
  const v = sourceSelect.value;
  resolvedSiteDir = v === '__root__'
    ? selectedWebsiteDir
    : pathJoin(selectedWebsiteDir, v);
  const entry = websiteInspection.outputDirs.find((d) => d.name === v);
  if (entry && entry.hasEntry) websiteValid = true;
  updateWebBuildButton();
});

function pathJoin(a, b) {
  const sep = a.includes('\\') ? '\\' : '/';
  return a.replace(/[\\/]+$/, '') + sep + b.replace(/^[\\/]+/, '');
}

buildSourceBtn.addEventListener('click', async () => {
  if (!selectedWebsiteDir || buildState.running) return;
  buildSourceBtn.disabled = true;
  webBuildBtn.disabled = true;
  appendLog(`\n[apk-exporter] Building website source in ${selectedWebsiteDir}...\n`);
  const res = await window.api.buildWebsiteSource(selectedWebsiteDir);
  buildSourceBtn.disabled = false;
  if (!res.ok) {
    appendLog(`\n[apk-exporter] Build failed: ${res.error}\n`);
    webStatus.classList.remove('hidden', 'ok');
    webStatus.classList.add('bad');
    webStatus.textContent = `Build failed: ${res.error}`;
    updateWebBuildButton();
    return;
  }
  websiteInspection = res.inspection;
  if (websiteInspection.entry) {
    resolvedSiteDir = websiteInspection.suggestedSiteDir;
    websiteValid = true;
    webStatus.classList.remove('hidden', 'bad');
    webStatus.classList.add('ok');
    webStatus.textContent = `Build OK — site ready at: ${resolvedSiteDir}`;
    appendLog('[apk-exporter] Source ready. You can now build the APK.\n');
  } else {
    webStatus.classList.remove('hidden', 'ok');
    webStatus.classList.add('bad');
    webStatus.textContent = 'Build ran but no HTML file was found in any output folder.';
  }
  renderSourceRow();
  updateWebBuildButton();
});

appNameInput.addEventListener('input', updateWebBuildButton);
packageInput.addEventListener('input', () => {
  packageEdited = true;
  updateWebBuildButton();
});

pickIconBtn.addEventListener('click', async () => {
  const file = await window.api.pickIconFile();
  if (!file) return;
  selectedIconPath = file;
  iconLabel.textContent = file;
  iconPreview.src = toFileUrl(file);
  iconPreview.classList.remove('hidden');
  clearIconBtn.classList.remove('hidden');
});

clearIconBtn.addEventListener('click', () => {
  selectedIconPath = null;
  iconLabel.textContent = 'No icon selected (default will be used)';
  iconPreview.removeAttribute('src');
  iconPreview.classList.add('hidden');
  clearIconBtn.classList.add('hidden');
});

webBuildBtn.addEventListener('click', async () => {
  if (!selectedWebsiteDir || buildState.running) return;
  const buildType = document.querySelector('input[name="buildTypeWeb"]:checked').value;
  const signing = collectSigningOptions(buildType);

  beginBuildUI('website');
  const res = await window.api.buildWebsiteApk(
    resolvedSiteDir || selectedWebsiteDir,
    appNameInput.value.trim(),
    packageInput.value.trim(),
    buildType,
    selectedIconPath,
    offlineWebsite.checked,
    signing
  );
  if (!res.ok) {
    appendLog(`\nError: ${res.error}\n`);
    endBuildUI({ ok: false });
    renderResult({ ok: false, error: res.error, flow: 'website' });
  }
});

// ---------------------------------------------------------------------------
//  Init
// ---------------------------------------------------------------------------

async function init() {
  selectTabFromHash();
  setStatusIdle();
  refreshPrereqs();
  loadRecents();
  loadSigningConfig();
  updateSigningVisibility();
  try {
    const info = await window.api.getAppInfo();
    document.getElementById('appVersion').textContent = info.version;
  } catch (_) {}
}

init();
