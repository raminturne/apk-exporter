const pickBtn = document.getElementById('pickBtn');
const recheckBtn = document.getElementById('recheckBtn');
const prereqList = document.getElementById('prereqList');
const prereqCard = document.getElementById('prereqCard');
const togglePrereqBtn = document.getElementById('togglePrereqBtn');
const projectLabel = document.getElementById('projectLabel');
const projectStatus = document.getElementById('projectStatus');
const buildBtn = document.getElementById('buildBtn');
const cancelBtn = document.getElementById('cancelBtn');
const logEl = document.getElementById('log');
const clearLogBtn = document.getElementById('clearLogBtn');
const copyLogBtn = document.getElementById('copyLogBtn');
const spinner = document.getElementById('spinner');
const resultCard = document.getElementById('resultCard');
const resultBody = document.getElementById('resultBody');

let selectedProjectDir = null;
let projectValid = false;
let prereqsOk = false;
let selectedProjectIconPath = null;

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
    name: 'JDK 17+',
    ok: jdk.found,
    detail: jdk.found
      ? `Found Java ${jdk.major}${
          jdk.home ? ` at ${jdk.home}` : ' on PATH'
        } (${describeSource(jdk.source)})`
      : 'Not found on this system. Bundled JDK 21 will be used if available, otherwise set the path manually.',
    installKey: 'jdk',
    isManual: jdk.source === 'manual',
    isBundled: jdk.source === 'bundled',
    revealBundledKey: 'jdk',
    onBrowse: () => window.api.pickJdkFolder(),
    onClear: () => window.api.clearJdkPath(),
    onRevealBundled: () => window.api.revealBundled('jdk'),
  }));
  prereqList.appendChild(renderPrereqRow({
    name: 'Android SDK',
    ok: sdk.found,
    detail: sdk.found
      ? `Found at ${sdk.home} (${describeSource(sdk.source)})`
      : 'Not found on this system. Bundled Android SDK will be used if available, otherwise set the path manually.',
    installKey: 'sdk',
    isManual: sdk.source === 'manual',
    isBundled: sdk.source === 'bundled',
    revealBundledKey: 'sdk',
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
        <span class="prereq-name">${name}</span>
        <span class="prereq-detail">${detail}</span>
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

function renderPrereq(name, ok, detail, linkKey) {
  const row = document.createElement('div');
  row.className = 'prereq-item';
  row.innerHTML = `
    <div class="prereq-left">
      <span class="badge ${ok ? 'good' : 'bad'}">${ok ? 'OK' : 'MISSING'}</span>
      <span class="text">
        <span class="prereq-name">${name}</span>
        <span class="prereq-detail">${detail}</span>
      </span>
    </div>
    ${ok ? '' : `<button class="btn primary small install-btn" data-key="${linkKey}">Install</button>`}
  `;
  if (!ok) {
    row.querySelector('.install-btn').addEventListener('click', () => window.api.openGuidanceLink(linkKey));
  }
  return row;
}

function updateBuildButton() {
  buildBtn.disabled = !(selectedProjectDir && projectValid && prereqsOk);
}

recheckBtn.addEventListener('click', refreshPrereqs);

const pickProjectIconBtn = document.getElementById('pickProjectIconBtn');
const clearProjectIconBtn = document.getElementById('clearProjectIconBtn');
const projectIconLabel = document.getElementById('projectIconLabel');
const projectIconPreview = document.getElementById('projectIconPreview');

pickProjectIconBtn.addEventListener('click', async () => {
  const file = await window.api.pickIconFile();
  if (!file) return;
  selectedProjectIconPath = file;
  projectIconLabel.textContent = file;
  projectIconPreview.src = `file://${file.replace(/\\/g, '/')}`;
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

pickBtn.addEventListener('click', async () => {
  const result = await window.api.pickProjectFolder();
  if (!result) return;

  selectedProjectDir = result.dir;
  projectValid = result.valid;
  projectLabel.textContent = result.dir;

  projectStatus.classList.remove('hidden', 'ok', 'bad');
  if (result.valid) {
    projectStatus.classList.add('ok');
    const wrapperNote = result.hasWrapper ? '' : ' (Gradle wrapper missing — will be created automatically on build)';
    projectStatus.textContent = `Android project detected: ${result.projectName}${wrapperNote}`;
  } else {
    projectStatus.classList.add('bad');
    projectStatus.textContent = 'This does not look like an Android Gradle project (no app/build.gradle.kts found). Pick the project root folder.';
  }
  updateBuildButton();
});

buildBtn.addEventListener('click', async () => {
  if (!selectedProjectDir) return;
  const buildType = document.querySelector('input[name="buildType"]:checked').value;

  logEl.textContent = '';
  resultCard.classList.add('hidden');
  spinner.classList.remove('hidden');
  buildBtn.disabled = true;
  cancelBtn.classList.remove('hidden');

  const res = await window.api.startBuild(selectedProjectDir, buildType, selectedProjectIconPath);
  if (!res.ok) {
    appendLog(`\nError: ${res.error}\n`);
    finishUI();
  }
});

cancelBtn.addEventListener('click', async () => {
  await window.api.cancelBuild();
  appendLog('\nBuild cancelled by user.\n');
  finishUI();
});

window.api.onBuildLog((chunk) => appendLog(chunk));

window.api.onBuildDone((result) => {
  finishUI();
  resultCard.classList.remove('hidden');
  if (result.ok) {
    const apks = result.apks || [];
    const exported = (result.exported && result.exported.files) || [];
    if (!apks.length) {
      resultBody.innerHTML = '<p class="muted">Build succeeded but no APK file was found in app/build/outputs/apk.</p>';
      return;
    }
    const showExported = exported.length > 0;
    resultBody.innerHTML =
      (showExported
        ? `<p class="muted" style="margin:0 0 8px">Exported to: <span class="apk-path">${escapeHtml(result.exported.dir)}</span></p>`
        : '') +
      apks.map((apkPath, i) => {
        const exportedPath = exported[i] || '';
        return `
        <div class="apk-item">
          <div class="apk-paths">
            <span class="apk-path">${escapeHtml(apkPath)}</span>
            ${exportedPath ? `<span class="apk-path exported">→ ${escapeHtml(exportedPath)}</span>` : ''}
          </div>
          <button class="btn primary reveal-btn" data-path="${escapeAttr(exportedPath || apkPath)}">Show in Folder</button>
        </div>
      `;
      }).join('');
    resultBody.querySelectorAll('.reveal-btn').forEach((btn) => {
      btn.addEventListener('click', () => window.api.revealFile(btn.dataset.path));
    });
  } else {
    resultBody.innerHTML = `<p style="color:#ff8a8a">Build failed: ${escapeHtml(result.error || 'Unknown error')}</p>`;
  }
});

function appendLog(text) {
  logEl.textContent += text;
  logEl.scrollTop = logEl.scrollHeight;
}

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

togglePrereqBtn.addEventListener('click', () => {
  const collapsed = prereqCard.classList.toggle('collapsed');
  prereqList.classList.toggle('hidden', collapsed);
  togglePrereqBtn.textContent = collapsed ? 'Show' : 'Hide';
});

function finishUI() {
  spinner.classList.add('hidden');
  cancelBtn.classList.add('hidden');
  webCancelBtn.classList.add('hidden');
  updateBuildButton();
  updateWebBuildButton();
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) {
  return str.replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
//  Website → APK mode
// ---------------------------------------------------------------------------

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

let selectedWebsiteDir = null;
let websiteValid = false;
let packageEdited = false;
let selectedIconPath = null;
let websiteInspection = null;   // last inspectWebsiteFolder() result
let resolvedSiteDir = null;     // currently-selected source subfolder (or project root)

function selectTab(which) {
  const isProject = which === 'project';
  tabProject.classList.toggle('active', isProject);
  tabWebsite.classList.toggle('active', !isProject);
  panelProject.classList.toggle('hidden', !isProject);
  panelWebsite.classList.toggle('hidden', isProject);
}

// Allow opening directly to a specific tab via #project or #website in the URL
// (used by the screenshot script; harmless for normal use).
function selectTabFromHash() {
  const h = (window.location.hash || '').toLowerCase();
  if (h === '#website') selectTab('website');
  else selectTab('project');
}

tabProject.addEventListener('click', () => selectTab('project'));
tabWebsite.addEventListener('click', () => selectTab('website'));
window.addEventListener('hashchange', selectTabFromHash);

function isValidPackage(pkg) {
  return /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(pkg || '');
}

function updateWebBuildButton() {
  const pkgOk = isValidPackage(packageInput.value.trim());
  const nameOk = appNameInput.value.trim().length > 0;
  webBuildBtn.disabled = !(selectedWebsiteDir && websiteValid && prereqsOk && pkgOk && nameOk);
}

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
      ? `No built site found yet. Click "Build source first" to run npm install + build.`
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
  // Always offer "(project root)" for the user's convenience.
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

  // Pre-select the resolved site dir if it differs from project root.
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
  // renderer-side path join (no node access here)
  const sep = a.includes('\\') ? '\\' : '/';
  return a.replace(/[\\/]+$/, '') + sep + b.replace(/^[\\/]+/, '');
}

buildSourceBtn.addEventListener('click', async () => {
  if (!selectedWebsiteDir) return;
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
    appendLog(`[apk-exporter] Source ready. You can now build the APK.\n`);
  } else {
    webStatus.classList.remove('hidden', 'ok');
    webStatus.classList.add('bad');
    webStatus.textContent = `Build ran but no HTML file was found in any output folder.`;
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
  iconPreview.src = `file://${file.replace(/\\/g, '/')}`;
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
  if (!selectedWebsiteDir) return;
  const buildType = document.querySelector('input[name="buildTypeWeb"]:checked').value;

  logEl.textContent = '';
  resultCard.classList.add('hidden');
  spinner.classList.remove('hidden');
  webBuildBtn.disabled = true;
  buildBtn.disabled = true;
  webCancelBtn.classList.remove('hidden');

  const res = await window.api.buildWebsiteApk(
    resolvedSiteDir || selectedWebsiteDir,
    appNameInput.value.trim(),
    packageInput.value.trim(),
    buildType,
    selectedIconPath
  );
  if (!res.ok) {
    appendLog(`\nError: ${res.error}\n`);
    finishUI();
  }
});

webCancelBtn.addEventListener('click', async () => {
  await window.api.cancelBuild();
  appendLog('\nBuild cancelled by user.\n');
  finishUI();
});

// Initial load — run after all element refs above are initialized.
selectTabFromHash();
refreshPrereqs();
