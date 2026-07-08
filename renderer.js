const pickBtn = document.getElementById('pickBtn');
const recheckBtn = document.getElementById('recheckBtn');
const prereqList = document.getElementById('prereqList');
const projectLabel = document.getElementById('projectLabel');
const projectStatus = document.getElementById('projectStatus');
const buildBtn = document.getElementById('buildBtn');
const cancelBtn = document.getElementById('cancelBtn');
const logEl = document.getElementById('log');
const spinner = document.getElementById('spinner');
const resultCard = document.getElementById('resultCard');
const resultBody = document.getElementById('resultBody');

let selectedProjectDir = null;
let projectValid = false;
let prereqsOk = false;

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

  prereqsOk = jdk.found && sdk.found;
  updateBuildButton();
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
refreshPrereqs();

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

  const res = await window.api.startBuild(selectedProjectDir, buildType);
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
    if (result.apks && result.apks.length) {
      resultBody.innerHTML = result.apks.map((apkPath) => `
        <div class="apk-item">
          <span class="apk-path">${apkPath}</span>
          <button class="btn primary reveal-btn" data-path="${escapeAttr(apkPath)}">Show in Folder</button>
        </div>
      `).join('');
      resultBody.querySelectorAll('.reveal-btn').forEach((btn) => {
        btn.addEventListener('click', () => window.api.revealFile(btn.dataset.path));
      });
    } else {
      resultBody.innerHTML = '<p class="muted">Build succeeded but no APK file was found in app/build/outputs/apk.</p>';
    }
  } else {
    resultBody.innerHTML = `<p style="color:#ff8a8a">Build failed: ${escapeHtml(result.error || 'Unknown error')}</p>`;
  }
});

function appendLog(text) {
  logEl.textContent += text;
  logEl.scrollTop = logEl.scrollHeight;
}

function finishUI() {
  spinner.classList.add('hidden');
  cancelBtn.classList.add('hidden');
  updateBuildButton();
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(str) {
  return str.replace(/"/g, '&quot;');
}
