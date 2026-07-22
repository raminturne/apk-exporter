const { app, BrowserWindow, ipcMain, dialog, shell, net, Notification, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const web = require('./website-builder');
const gm = require('./gradle-manager');
const fhints = require('./failure-hints');

// Needed for Windows toast notifications to be attributed to the app.
app.setAppUserModelId('com.lion.apkexporter');

let mainWindow;

// While a build (or its Gradle download / cache-seed phase) is active this
// holds { child, cancelled, flow, startedAt }. `child` is null until the
// Gradle JVM has actually been spawned.
let currentBuild = null;

// ---------- Bundled resource paths ----------
//
// When packaged via electron-builder, extraResources/ ends up at
//   <installDir>/resources/extras/{jdk,android-sdk}/
// During `npm start` (dev), we look at build/extras/ in the repo so the
// same code paths work without an install.

function extrasRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'extras');
  return path.join(__dirname, 'build', 'extras');
}

function bundledJdkRoot() {
  return path.join(extrasRoot(), 'jdk');
}

function bundledSdkRoot() {
  return path.join(extrasRoot(), 'android-sdk');
}

// Managed Gradle distributions shipped inside the installer (extras/gradle/<v>).
function bundledGradleRoot() {
  return path.join(extrasRoot(), 'gradle');
}

// Pre-seeded dependency cache shipped inside the installer.
function gradleSeedRoot() {
  return path.join(extrasRoot(), 'gradle-home-seed');
}

// Gradle distributions downloaded on demand — persist forever.
function gradleDistsCacheRoot() {
  return path.join(app.getPath('userData'), 'gradle-dists');
}

// Persistent GRADLE_USER_HOME every build runs against, so nothing is ever
// downloaded twice.
function gradleHomeDir() {
  return path.join(app.getPath('userData'), 'gradle-home');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 860,
    minWidth: 820,
    minHeight: 600,
    backgroundColor: '#0b0e11',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Allow opening directly to a specific tab via CLI flag, e.g.
  // `electron . --tab=website` loads index.html with hash so renderer.js
  // activates the Website → APK panel on startup. Defaults to project tab.
  const tabArg = process.argv.find((a) => a.startsWith('--tab='));
  const tabName = tabArg ? tabArg.slice('--tab='.length) : 'project';
  mainWindow.loadFile('index.html', { hash: tabName });
}

app.whenReady().then(() => {
  createWindow();
  // Non-blocking update check after the UI is up. All failures are silent —
  // an offline machine should never see an error from this.
  mainWindow.webContents.once('did-finish-load', async () => {
    try {
      const result = await checkForUpdates();
      if (result.status === 'update-available' && loadConfig().skippedVersion !== result.latest) {
        mainWindow.webContents.send('update-available', result);
      }
    } catch (_) {}
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------- Persisted config (manual SDK path override) ----------

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(getConfigPath(), 'utf-8'));
  } catch (_) {
    return {};
  }
}

function saveConfig(config) {
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2));
}

// ---------- JDK detection ----------

function readJavaVersion(javaExe) {
  const res = spawnSync(javaExe, ['-version'], { encoding: 'utf-8' });
  const text = `${res.stdout || ''}${res.stderr || ''}`;
  const match = text.match(/version "(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  let major = parseInt(match[1], 10);
  if (major === 1 && match[2]) major = parseInt(match[2], 10); // handles "1.8.0_xxx"
  return major;
}

function candidateJdkDirs() {
  const dirs = [];
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env['LOCALAPPDATA'] || '';

  const roots = [
    path.join(pf, 'Android', 'Android Studio', 'jbr'),
    path.join(pf, 'Java'),
    path.join(pf, 'Eclipse Adoptium'),
    path.join(pf, 'Microsoft'),
    path.join(pf86, 'Java'),
    path.join(localAppData, 'Programs', 'Eclipse Adoptium'),
  ];

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    if (fs.existsSync(path.join(root, 'bin', 'java.exe'))) {
      dirs.push(root);
      continue;
    }
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) dirs.push(path.join(root, entry.name));
      }
    } catch (_) {}
  }
  return dirs;
}

function jdkHomeMajor(home) {
  const exe = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (!fs.existsSync(exe)) return null;
  return readJavaVersion(exe);
}

// Every usable JDK on this machine, in build-selection priority order:
// manual override -> bundled JDK (known-good version) -> JAVA_HOME -> scans.
// The per-build pick then filters by what the target Gradle version can
// actually run on (see gradle-manager.pickJdkForBuild).
function listJdkCandidates() {
  const out = [];
  const seen = new Set();
  const add = (home, source) => {
    if (!home) return;
    let norm;
    try { norm = path.resolve(home).toLowerCase(); } catch (_) { return; }
    if (seen.has(norm)) return;
    seen.add(norm);
    const major = jdkHomeMajor(home);
    if (!major) return;
    out.push({ home, major, source });
  };
  add(loadConfig().jdkHome, 'manual');
  add(bundledJdkRoot(), 'bundled');
  add(process.env.JAVA_HOME, 'JAVA_HOME');
  for (const dir of candidateJdkDirs()) add(dir, 'scan');
  return out;
}

function detectJdk() {
  for (const cand of listJdkCandidates()) {
    if (cand.major >= 17) return { found: true, ...cand };
  }

  const pathExe = process.platform === 'win32' ? 'java.exe' : 'java';
  const pathMajor = readJavaVersion(pathExe);
  if (pathMajor && pathMajor >= 17) {
    return { found: true, home: null, major: pathMajor, source: 'PATH' };
  }

  return { found: false };
}

// ---------- Android SDK detection ----------

function looksLikeSdk(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  return ['platform-tools', 'build-tools', 'platforms', 'cmdline-tools'].some((sub) =>
    fs.existsSync(path.join(dir, sub))
  );
}

function detectAndroidSdk() {
  const manualHome = loadConfig().sdkHome;
  if (looksLikeSdk(manualHome)) return { found: true, home: manualHome, source: 'manual' };

  const envHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (looksLikeSdk(envHome)) return { found: true, home: envHome, source: 'env' };

  const localAppData = process.env['LOCALAPPDATA'] || '';
  const defaultDir = path.join(localAppData, 'Android', 'Sdk');
  if (looksLikeSdk(defaultDir)) return { found: true, home: defaultDir, source: 'default' };

  const bundled = bundledSdkRoot();
  if (looksLikeSdk(bundled)) return { found: true, home: bundled, source: 'bundled' };

  return { found: false };
}

ipcMain.handle('check-prereqs', async () => {
  return {
    jdk: detectJdk(),
    sdk: detectAndroidSdk(),
  };
});

ipcMain.handle('pick-jdk-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select your JDK 17+ home folder (contains a bin folder with java.exe)',
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const dir = result.filePaths[0];
  const major = jdkHomeMajor(dir);
  if (!major) {
    return { ok: false, error: 'This folder does not look like a JDK home (expected bin/java.exe inside it).' };
  }
  if (major < 17) {
    return { ok: false, error: `Found Java ${major} in this folder, but JDK 17 or newer is required.` };
  }

  const config = loadConfig();
  config.jdkHome = dir;
  saveConfig(config);
  return { ok: true, home: dir };
});

ipcMain.handle('clear-jdk-path', async () => {
  const config = loadConfig();
  delete config.jdkHome;
  saveConfig(config);
  return { ok: true };
});

ipcMain.handle('pick-sdk-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select your Android SDK folder (contains platform-tools, build-tools, etc.)',
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const dir = result.filePaths[0];
  if (!looksLikeSdk(dir)) {
    return { ok: false, error: 'This folder does not look like an Android SDK (expected platform-tools, build-tools, platforms, or cmdline-tools inside it).' };
  }

  const config = loadConfig();
  config.sdkHome = dir;
  saveConfig(config);
  return { ok: true, home: dir };
});

ipcMain.handle('clear-sdk-path', async () => {
  const config = loadConfig();
  delete config.sdkHome;
  saveConfig(config);
  return { ok: true };
});

// ---------- Export path (where finished APKs get copied) ----------

function defaultExportPath() {
  return path.join(app.getPath('documents'), 'APK Exporter', 'Exports');
}

function getExportPath() {
  const cfg = loadConfig();
  return cfg.exportPath || defaultExportPath();
}

function exportPathIsManual() {
  return typeof loadConfig().exportPath === 'string';
}

ipcMain.handle('get-export-path', async () => {
  return { dir: getExportPath(), isManual: exportPathIsManual() };
});

ipcMain.handle('pick-export-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Select the folder where finished APKs should be saved',
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const dir = result.filePaths[0];
  const config = loadConfig();
  config.exportPath = dir;
  saveConfig(config);
  return { ok: true, dir };
});

ipcMain.handle('clear-export-path', async () => {
  const config = loadConfig();
  delete config.exportPath;
  saveConfig(config);
  return { ok: true, dir: defaultExportPath() };
});

// Copy every produced APK into the export folder with a timestamped filename
// so repeated builds don't overwrite each other. Returns { dir, files }.
function copyApksToExport(apks) {
  const exportDir = getExportPath();
  fs.mkdirSync(exportDir, { recursive: true });
  const ts = web.timestampSlug();
  const files = [];
  for (const apk of apks) {
    const base = path.basename(apk, path.extname(apk));
    const destName = `${base}-${ts}${path.extname(apk)}`;
    const destPath = path.join(exportDir, destName);
    fs.copyFileSync(apk, destPath);
    files.push(destPath);
  }
  return { dir: exportDir, files };
}

// ---------- Project inspection ----------
//
// NOTE: we deliberately do NOT create wrapper files in user projects anymore.
// The old approach injected a wrapper pinned to one Gradle version, which
// broke every project whose AGP needed a different one. Builds now run
// through a managed Gradle distribution picked per project (gradle-manager).

function hasGradleWrapper(dir) {
  return fs.existsSync(path.join(dir, 'gradlew.bat')) || fs.existsSync(path.join(dir, 'gradlew'));
}

function ensureDebugKeystore(projectDir, jdkHome) {
  const keystorePath = path.join(projectDir, 'debug.keystore');
  if (fs.existsSync(keystorePath) || !jdkHome) return false;

  const keytool = path.join(jdkHome, 'bin', 'keytool.exe');
  if (!fs.existsSync(keytool)) return false;

  const res = spawnSync(keytool, [
    '-genkey', '-v',
    '-keystore', keystorePath,
    '-storepass', 'android',
    '-alias', 'androiddebugkey',
    '-keypass', 'android',
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10000',
    '-dname', 'CN=Android Debug,O=Android,C=US',
  ]);

  return res.status === 0 && fs.existsSync(keystorePath);
}

function ensureLocalProperties(projectDir, sdkHome) {
  if (!sdkHome) return false;
  const target = path.join(projectDir, 'local.properties');
  const sdkLine = `sdk.dir=${sdkHome.replace(/\\/g, '/')}`;

  if (fs.existsSync(target)) {
    const existing = fs.readFileSync(target, 'utf-8');
    const match = existing.match(/^sdk\.dir=(.*)$/m);
    if (match && looksLikeSdk(match[1].trim().replace(/\//g, '\\'))) return false;
    const updated = match ? existing.replace(/^sdk\.dir=.*$/m, sdkLine) : `${existing}\n${sdkLine}\n`;
    fs.writeFileSync(target, updated);
    return true;
  }

  fs.writeFileSync(target, `${sdkLine}\n`);
  return true;
}

// ---------- Custom launcher icon for an existing Android project ----------
//
// Copies a user-supplied PNG/JPG into every mipmap density bucket as
// ic_launcher and rewrites AndroidManifest.xml so the project's
// android:icon attribute points at it. Existing icons in those folders are
// overwritten; the roundIcon attribute (if any) is also repointed to the
// same resource so the launcher badge is consistent.

const MIPMAP_BUCKETS = [
  'mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi',
  'mipmap-xxhdpi', 'mipmap-xxxhdpi',
];

function findAppMainDir(projectDir) {
  return path.join(projectDir, 'app', 'src', 'main');
}

function setManifestIcon(manifestPath, iconAttr, roundIconAttr) {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`AndroidManifest.xml not found at ${manifestPath}`);
  }
  let manifest = fs.readFileSync(manifestPath, 'utf-8');

  // Remove any existing android:icon / android:roundIcon on <application>.
  manifest = manifest.replace(
    /<application\b([^>]*?)\/?>/i,
    (m, attrs) => {
      const cleaned = attrs
        .replace(/\s+android:icon\s*=\s*"[^"]*"/gi, '')
        .replace(/\s+android:roundIcon\s*=\s*"[^"]*"/gi, '');
      const isSelfClosing = m.endsWith('/>');
      const ins = `${iconAttr}${roundIconAttr}`;
      return isSelfClosing
        ? `<application${cleaned}${ins} />`
        : `<application${cleaned}${ins}>`;
    }
  );

  // If the file has no <application> tag at all (very rare), bail out.
  if (!/<application\b/i.test(manifest)) {
    throw new Error('AndroidManifest.xml has no <application> tag to attach the icon to.');
  }

  fs.writeFileSync(manifestPath, manifest);
}

function applyLauncherIcon(projectDir, iconPath) {
  if (!iconPath || !fs.existsSync(iconPath)) return null;
  const mainDir = findAppMainDir(projectDir);
  if (!fs.existsSync(mainDir)) {
    throw new Error(`Cannot find app module at ${mainDir}. Make sure the project has an "app" folder.`);
  }

  const ext = /\.jpe?g$/i.test(iconPath) ? 'jpg' : 'png';
  const copied = [];
  for (const bucket of MIPMAP_BUCKETS) {
    const dir = path.join(mainDir, 'res', bucket);
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `ic_launcher.${ext}`);
    fs.copyFileSync(iconPath, dest);
    copied.push(path.relative(projectDir, dest));
  }

  // Prefer round icon support if the bucket happens to contain one — we
  // re-use the same image for both so the result is consistent.
  const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
  setManifestIcon(manifestPath,
    '\n        android:icon="@mipmap/ic_launcher"',
    '\n        android:roundIcon="@mipmap/ic_launcher_round"');

  return { copied };
}

// Shared between the folder picker and the recents list, so a recent entry
// gets revalidated exactly like a freshly picked folder.
function inspectProjectDir(dir) {
  const hasAppModule = fs.existsSync(path.join(dir, 'app', 'build.gradle.kts')) ||
    fs.existsSync(path.join(dir, 'app', 'build.gradle'));
  const hasSettings = fs.existsSync(path.join(dir, 'settings.gradle.kts')) ||
    fs.existsSync(path.join(dir, 'settings.gradle'));

  let projectName = path.basename(dir);
  try {
    const metaPath = path.join(dir, 'metadata.json');
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      if (meta.name) projectName = meta.name;
    }
  } catch (_) {}

  const toolchain = gm.detectProjectToolchain(dir);
  return {
    dir,
    // Multi-module projects don't always have an "app" module; a settings
    // file is enough to try building.
    valid: hasAppModule || hasSettings,
    hasWrapper: hasGradleWrapper(dir),
    projectName,
    toolchain: {
      wantedGradle: toolchain.wantedGradle,
      agpVersion: toolchain.agpVersion,
      wrapperVersion: toolchain.wrapperVersion,
      source: toolchain.source,
      tooOld: toolchain.tooOld,
    },
  };
}

ipcMain.handle('pick-project-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select any Android Gradle project folder',
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const info = inspectProjectDir(result.filePaths[0]);
  if (info.valid) {
    touchRecentProject({ path: info.dir, name: info.projectName, flow: 'project' });
  }
  return info;
});

ipcMain.handle('start-build', async (event, { projectDir, buildType, iconPath, offline, signing }) => {
  if (currentBuild) {
    return { ok: false, error: 'A build is already running.' };
  }
  if (!projectDir || !fs.existsSync(projectDir)) {
    return { ok: false, error: 'The selected project folder no longer exists.' };
  }
  const log = (msg) => mainWindow.webContents.send('build-log', msg);
  if (iconPath && fs.existsSync(iconPath)) {
    try {
      log(`[apk-exporter] Applying custom launcher icon: ${iconPath}\n`);
      const result = applyLauncherIcon(projectDir, iconPath);
      if (result) {
        log(`[apk-exporter] Icon copied to ${result.copied.length} mipmap density folders.\n`);
      }
    } catch (err) {
      return { ok: false, error: `Failed to apply launcher icon: ${err.message}` };
    }
  }

  let signingOptions = null;
  if (buildType === 'release' && signing && signing.enabled) {
    signingOptions = resolveSigningOptions(signing);
    if (signingOptions.error) return { ok: false, error: signingOptions.error };
  }

  const info = inspectProjectDir(projectDir);
  return runGradleBuild(projectDir, buildType, {
    flow: 'project',
    offline: !!offline,
    signing: signingOptions,
    history: { path: projectDir, name: info.projectName, flow: 'project' },
  });
});

// Shared Gradle runner used by BOTH the "existing project" flow and the
// "website -> APK" flow. Resolves a managed Gradle distribution + compatible
// JDK for the project, prepares keystore/local.properties, spawns Gradle
// directly (no wrapper), streams stdout/stderr via 'build-log' and phase info
// via 'build-status', and emits 'build-done'.
// Returns { ok } once the process has been spawned (or an error object for
// failures before the spawn — the renderer shows those inline).
async function runGradleBuild(projectDir, buildType, opts = {}) {
  const flow = opts.flow || 'project';
  const log = (msg) => mainWindow.webContents.send('build-log', msg);
  const status = (payload) => mainWindow.webContents.send('build-status', { flow, ...payload });
  const done = (result) => {
    recordBuildOutcome(opts.history, result);
    notifyBuildFinished(result, opts.history && opts.history.name);
    mainWindow.webContents.send('build-done', { flow, ...result });
  };

  const build = { child: null, cancelled: false, flow, startedAt: Date.now() };
  currentBuild = build;

  const failEarly = (error) => {
    currentBuild = null;
    return { ok: false, error };
  };
  const cancelledEarly = () => {
    currentBuild = null;
    done({ ok: false, cancelled: true });
    return { ok: true };
  };

  try {
    status({ phase: 'preparing' });

    const sdk = detectAndroidSdk();
    if (!sdk.found) {
      return failEarly('No Android SDK found on this system. Install Android Studio (or the SDK command-line tools) and click Recheck.');
    }

    // 1) What Gradle does this project want?
    const toolchain = gm.detectProjectToolchain(projectDir);
    if (toolchain.tooOld && !opts.forceGradleVersion) {
      return failEarly(
        `This project uses a very old toolchain (AGP ${toolchain.agpVersion || 'unknown'} / Gradle ${toolchain.wrapperVersion || 'unknown'}). ` +
        'Projects older than AGP 7.0 / Gradle 7 are not supported — open the project once in Android Studio, accept its upgrade suggestions, then try again.'
      );
    }
    const wanted = opts.forceGradleVersion || toolchain.wantedGradle;
    const sourceLabel = opts.forceGradleVersion
      ? 'required by the previous attempt'
      : toolchain.source === 'wrapper' ? "pinned by the project's own wrapper"
        : toolchain.source === 'agp' ? `derived from AGP ${toolchain.agpVersion}`
          : 'default toolchain';
    log(`[apk-exporter] Project wants Gradle ${wanted} (${sourceLabel}).\n`);

    // 2) Find a local distribution (bundled or previously downloaded), or
    //    download the exact version once — it then persists forever.
    let dist = gm.resolveGradleDist(wanted, {
      bundledRoot: bundledGradleRoot(),
      cacheRoot: gradleDistsCacheRoot(),
    });
    if (dist) {
      log(`[apk-exporter] Using managed Gradle ${dist.version} (${dist.distDir.startsWith(extrasRoot()) ? 'bundled with APK Exporter' : 'downloaded earlier'}).\n`);
    } else if (opts.offline) {
      // Offline mode: never reach out. Explain which versions ARE available.
      const have = gm.listDistDirs(bundledGradleRoot())
        .concat(gm.listDistDirs(gradleDistsCacheRoot()))
        .map((d) => d.version);
      return failEarly(
        `Offline mode is on and this project needs Gradle ${wanted}, which is not bundled or cached yet. ` +
        `Available locally: ${have.join(', ') || 'none'}. Turn off Offline mode and build once to fetch it (kept forever), ` +
        'or open the project in Android Studio and set its Gradle version to a bundled one.'
      );
    } else {
      log(`[apk-exporter] Gradle ${wanted} is newer than the bundled versions — downloading it once (kept forever)...\n`);
      status({ phase: 'downloading-gradle', detail: `Gradle ${wanted}` });
      let lastPct = -1;
      try {
        dist = await gm.downloadGradleDist(wanted, gradleDistsCacheRoot(), {
          shouldCancel: () => build.cancelled,
          onProgress: ({ received, total }) => {
            status({ phase: 'downloading-gradle', detail: `Gradle ${wanted}`, progress: { received, total } });
            const pct = total ? Math.floor((received / total) * 10) * 10 : -1;
            if (pct >= 0 && pct !== lastPct) {
              lastPct = pct;
              log(`[apk-exporter] Downloading Gradle ${wanted}: ${pct}%\n`);
            }
          },
        });
      } catch (err) {
        if (build.cancelled) return cancelledEarly();
        return failEarly(
          `This project needs Gradle ${wanted}, which is newer than the versions bundled with APK Exporter, ` +
          `and it could not be downloaded (${err.message}). Connect to the internet once to fetch it (it is then kept forever), ` +
          'or open the project in Android Studio and set its Gradle version to a bundled one.'
        );
      }
      if (build.cancelled) return cancelledEarly();
      log(`[apk-exporter] Gradle ${wanted} ready.\n`);
    }

    // 3) Pick a JDK that can RUN this Gradle version and satisfies the AGP.
    const jdkPick = gm.pickJdkForBuild(dist.version, toolchain.agpVersion, listJdkCandidates());
    if (jdkPick.none) {
      const [min, max] = jdkPick.requiredRange;
      return failEarly(
        `No compatible JDK found: Gradle ${dist.version} needs Java ${min}-${max}. ` +
        'The JDK bundled with APK Exporter should cover this — reinstall the app, or set a compatible JDK path manually in Prerequisites.'
      );
    }
    log(`[apk-exporter] Using JDK ${jdkPick.major} (${jdkPick.source === 'bundled' ? 'bundled with APK Exporter' : jdkPick.home}).\n`);

    // 4) One-time merge of the shipped dependency cache into the persistent
    //    gradle home (makes common builds work without any network).
    status({ phase: 'seeding-cache' });
    try {
      await gm.ensureSeededGradleHome(gradleHomeDir(), gradleSeedRoot(), log);
    } catch (err) {
      log(`[apk-exporter] Warning: could not prepare the offline dependency cache (${err.message}). Continuing without it.\n`);
    }
    if (build.cancelled) return cancelledEarly();

    // 5) Project prep (same behavior as before — the ONLY files we ever
    //    touch in a user project are local.properties and debug.keystore).
    ensureLocalProperties(projectDir, sdk.home);
    // Generated for every build type: many templates point their release
    // signingConfig at this same debug.keystore convention.
    const keystoreCreated = ensureDebugKeystore(projectDir, jdkPick.home);
    if (keystoreCreated) {
      log('[apk-exporter] debug.keystore was missing — generated a standard Android debug keystore automatically.\n');
    }

    if (sdk.source === 'bundled') {
      const ready = await ensureSdkReady(sdk.home, jdkPick.home, log);
      if (!ready.ok) {
        return failEarly(ready.error || 'Bundled SDK setup failed.');
      }
    }

    // 6) Spawn Gradle through its launcher jar: no wrapper, no shell, array
    //    args (paths with spaces are a non-issue) and a real JVM pid so
    //    cancellation can taskkill the whole tree.
    const launcherJar = gm.findLauncherJar(dist.distDir);
    if (!launcherJar) {
      return failEarly(`The Gradle distribution at ${dist.distDir} is missing its launcher jar. Delete that folder and try again.`);
    }
    const javaExe = path.join(jdkPick.home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    const task = buildType === 'release' ? 'assembleRelease' : 'assembleDebug';
    const gradleHome = gradleHomeDir();
    fs.mkdirSync(gradleHome, { recursive: true });

    const env = { ...process.env };
    env.JAVA_HOME = jdkPick.home;
    env.GRADLE_USER_HOME = gradleHome;
    env.ANDROID_HOME = sdk.home;
    env.ANDROID_SDK_ROOT = sdk.home;
    const ptBin = path.join(sdk.home, 'platform-tools');
    if (fs.existsSync(ptBin)) {
      env.PATH = `${ptBin}${path.delimiter}${env.PATH || ''}`;
    }

    const args = [
      '-Xmx64m', '-Xms64m',
      '-Dorg.gradle.appname=gradle',
      '-cp', launcherJar,
      'org.gradle.launcher.GradleMain',
      task,
      '--console=plain',
      // Single-use daemon inside our process tree: cancellation actually
      // kills the build and no stale daemons pile up across JDK switches.
      '--no-daemon',
      '--gradle-user-home', gradleHome,
      // CLI -D beats the project's gradle.properties, so a stray
      // org.gradle.java.home in there can never point the build at a
      // missing/incompatible JDK. We never edit the user's files.
      `-Dorg.gradle.java.home=${jdkPick.home}`,
      // Fail fast on blocked networks instead of hanging for many minutes.
      '-Dorg.gradle.internal.http.connectionTimeout=15000',
      '-Dorg.gradle.internal.http.socketTimeout=15000',
    ];
    if (opts.offline) {
      args.push('--offline');
      log('[apk-exporter] Offline mode: building from the local dependency cache only.\n');
    }

    log(`[apk-exporter] Running ${task} with Gradle ${dist.version}...\n`);
    status({ phase: 'starting', detail: `Gradle ${dist.version} · JDK ${jdkPick.major}` });

    const child = spawn(javaExe, args, { cwd: projectDir, env, windowsHide: true });
    build.child = child;

    // Ring buffer of the log tail for the failure summarizer + auto-retry.
    const tail = [];
    const pushTail = (text) => {
      for (const line of text.split(/\r?\n/)) {
        tail.push(line);
        if (tail.length > 250) tail.shift();
      }
    };

    // Stall detection: warn (never kill) after 3 minutes of silence.
    let lastOutputAt = Date.now();
    let stallWarned = false;
    const stallTimer = setInterval(() => {
      if (!stallWarned && Date.now() - lastOutputAt > 3 * 60 * 1000) {
        stallWarned = true;
        log(`\n${fhints.STALL_HINT.en}\n${fhints.STALL_HINT.fa}\n\n`);
      }
    }, 30 * 1000);

    const onChunk = (data) => {
      const text = data.toString();
      lastOutputAt = Date.now();
      stallWarned = false;
      pushTail(text);
      log(text);
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    status({ phase: 'running' });

    child.on('error', (err) => {
      clearInterval(stallTimer);
      currentBuild = null;
      done({ ok: false, error: err.message });
    });

    child.on('exit', async (code) => {
      clearInterval(stallTimer);
      const tailText = tail.join('\n');

      if (build.cancelled) {
        currentBuild = null;
        done({ ok: false, cancelled: true });
        return;
      }

      if (code !== 0) {
        // One automatic retry when AGP told us the exact Gradle it needs
        // (covers projects whose AGP version we could not detect statically).
        const required = fhints.requiredGradleVersion(tailText);
        if (required && !opts.retried && gm.compareVersions(required, dist.version) > 0) {
          log(`\n[apk-exporter] The project needs Gradle ${required} — retrying automatically with that version...\n\n`);
          currentBuild = null;
          const retry = await runGradleBuild(projectDir, buildType, {
            ...opts,
            forceGradleVersion: required,
            retried: true,
          });
          if (!retry.ok) done({ ok: false, error: retry.error });
          return;
        }

        const matched = fhints.summarize(tailText);
        for (const h of matched) {
          log(`\n[hint] ${h.en}\n[راهنما] ${h.fa}\n`);
        }
        currentBuild = null;
        done({ ok: false, error: `Gradle exited with code ${code}`, hints: matched });
        return;
      }

      // Success: collect APKs, optionally re-sign, export.
      let apks = findApks(projectDir);
      try {
        if (buildType === 'release' && opts.signing && opts.signing.enabled && apks.length) {
          status({ phase: 'signing' });
          apks = await signApks(apks, opts.signing, jdkPick.home, sdk.home, log);
        }
      } catch (err) {
        currentBuild = null;
        done({ ok: false, error: `Build succeeded but signing failed: ${err.message}` });
        return;
      }
      let exported = null;
      try {
        exported = copyApksToExport(apks);
        log(`[apk-exporter] Exported ${apks.length} APK(s) to:\n    ${exported.dir}\n`);
      } catch (err) {
        log(`[apk-exporter] Warning: could not export APKs (${err.message}). Originals are still in the build output folder.\n`);
      }
      currentBuild = null;
      done({
        ok: true,
        apks,
        exported,
        signed: !!(buildType === 'release' && opts.signing && opts.signing.enabled),
      });
    });

    return { ok: true };
  } catch (err) {
    currentBuild = null;
    return { ok: false, error: err.message };
  }
}

ipcMain.handle('cancel-build', async () => {
  const build = currentBuild;
  if (!build) return { ok: false };

  build.cancelled = true;
  mainWindow.webContents.send('build-status', { flow: build.flow, phase: 'cancelling' });

  // The Gradle client JVM forks a single-use daemon; taskkill /T takes the
  // whole tree down. The exit handler then emits the single 'build-done'.
  if (build.child && build.child.pid) {
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/PID', String(build.child.pid), '/T', '/F'], { windowsHide: true });
      } catch (_) {}
    } else {
      try { build.child.kill('SIGKILL'); } catch (_) {}
    }
  }
  return { ok: true };
});

// Scan every module's build/outputs/apk (not just app/) so multi-module
// projects and non-standard module names still produce results. Depth-limited
// to module dirs directly under the root and one level below that.
function findApks(projectDir) {
  const results = [];
  const seen = new Set();
  const SKIP = new Set(['build', '.git', '.gradle', '.idea', 'node_modules', 'gradle', 'src']);

  const addOutputs = (moduleDir) => {
    const outputsRoot = path.join(moduleDir, 'build', 'outputs', 'apk');
    if (!seen.has(outputsRoot) && fs.existsSync(outputsRoot)) {
      seen.add(outputsRoot);
      walk(outputsRoot, results);
    }
  };

  addOutputs(projectDir);
  try {
    for (const e1 of fs.readdirSync(projectDir, { withFileTypes: true })) {
      if (!e1.isDirectory() || SKIP.has(e1.name)) continue;
      const d1 = path.join(projectDir, e1.name);
      addOutputs(d1);
      try {
        for (const e2 of fs.readdirSync(d1, { withFileTypes: true })) {
          if (!e2.isDirectory() || SKIP.has(e2.name)) continue;
          addOutputs(path.join(d1, e2.name));
        }
      } catch (_) {}
    }
  } catch (_) {}
  return results.filter((f) => f.endsWith('.apk'));
}

// ---------- Bundled SDK first-run setup ----------

async function ensureSdkReady(sdkHome, jdkHome, onLog) {
  if (!sdkHome) return { ok: true, alreadyReady: true };
  const flagPath = path.join(app.getPath('userData'), 'sdk-initialized.flag');
  if (fs.existsSync(flagPath)) return { ok: true, alreadyReady: true };

  const sdkmanager = path.join(
    sdkHome, 'cmdline-tools', process.platform === 'win32' ? 'latest\\bin\\sdkmanager.bat' : 'latest/bin/sdkmanager'
  );

  // If licenses/ already contains accepted hashes (i.e. this SDK was prepared
  // by scripts/prepare-bundles.js), trust them and write the flag immediately.
  const licensesDir = path.join(sdkHome, 'licenses');
  let preAccepted = false;
  try {
    if (fs.existsSync(licensesDir) && fs.readdirSync(licensesDir).length > 0) {
      preAccepted = true;
    }
  } catch (_) {}

  if (!fs.existsSync(sdkmanager) || preAccepted) {
    fs.mkdirSync(path.dirname(flagPath), { recursive: true });
    fs.writeFileSync(flagPath, new Date().toISOString());
    return { ok: true, alreadyReady: true };
  }

  onLog && onLog('[apk-exporter] First-time setup: accepting Android SDK licenses (bundled)...\n');

  const env = { ...process.env };
  if (jdkHome) env.JAVA_HOME = jdkHome;

  try {
    let out = '';
    if (process.platform === 'win32') {
      const child = spawn(
        'cmd.exe',
        ['/c', `""${sdkmanager}" --licenses --sdk_root="${sdkHome}""`],
        { cwd: sdkHome, env, stdio: ['pipe', 'pipe', 'pipe'] }
      );
      child.stdin.write(Buffer.from('y\n'.repeat(50)));
      child.stdin.end();
      const so = [];
      const se = [];
      child.stdout.on('data', (d) => so.push(d));
      child.stderr.on('data', (d) => se.push(d));
      await new Promise((resolve) => child.on('exit', () => resolve()));
      out = Buffer.concat(so).toString('utf-8') + Buffer.concat(se).toString('utf-8');
    } else {
      const res = spawnSync(sdkmanager, ['--licenses', '--sdk_root=' + sdkHome], {
        cwd: sdkHome,
        env,
        input: 'y\n'.repeat(50),
      });
      out = `${res.stdout || ''}${res.stderr || ''}`;
    }

    fs.mkdirSync(path.dirname(flagPath), { recursive: true });
    fs.writeFileSync(flagPath, new Date().toISOString());
    if (out.toLowerCase().includes('all sdk package licenses accepted')) {
      onLog && onLog('[apk-exporter] SDK licenses accepted.\n');
    }
    return { ok: true, alreadyReady: false };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function walk(dir, results) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, results);
    else if (entry.name.endsWith('.apk')) results.push(full);
  }
}

// ============================================================================
//  Website -> APK
//
//  Wraps a folder of static web files (HTML/CSS/JS) into a minimal Android
//  WebView app and builds it with the same Gradle pipeline as normal projects.
//
//  Safety model:
//    * The original website folder is NEVER modified — we only read from it.
//    * The generated Android project lives in a separate scratch dir, so the
//      user's folder structure stays exactly as it was.
// ============================================================================

function websiteWorkRoot() {
  return path.join(app.getPath('userData'), 'website-builds');
}

ipcMain.handle('pick-website-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select the website folder (or the framework project folder)',
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const dir = result.filePaths[0];
  const inspection = web.inspectWebsiteFolder(dir);
  const name = path.basename(dir);

  return {
    dir,
    inspection,
    valid: !!inspection.entry,
    entry: inspection.entry,
    suggestedName: name,
    suggestedPackage: web.suggestPackage(name),
    resolvedSiteDir: inspection.suggestedSiteDir,
  };
});

ipcMain.handle('build-website-source', async (event, { projectDir }) => {
  if (!projectDir || !fs.existsSync(projectDir)) {
    return { ok: false, error: 'The selected project folder no longer exists.' };
  }
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return { ok: false, error: 'No package.json found in this folder — nothing to build.' };
  }
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  } catch (err) {
    return { ok: false, error: `Could not read package.json: ${err.message}` };
  }
  const buildScript = pkg.scripts && pkg.scripts.build;
  if (!buildScript) {
    return { ok: false, error: 'package.json has no "build" script.' };
  }

  const log = (msg) => mainWindow.webContents.send('build-log', msg);
  log(`[apk-exporter] Installing dependencies (npm install) in:\n    ${projectDir}\n`);

  const isWin = process.platform === 'win32';
  const env = { ...process.env };

  const runCmd = (cmdLine) => new Promise((resolve) => {
    const child = isWin
      ? spawn(cmdLine, { cwd: projectDir, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(cmdLine, { cwd: projectDir, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => log(d.toString()));
    child.stderr.on('data', (d) => log(d.toString()));
    child.on('error', (err) => resolve({ code: -1, error: err.message }));
    child.on('exit', (code) => resolve({ code }));
  });

  // 1) npm install (skip if node_modules already populated)
  if (!fs.existsSync(path.join(projectDir, 'node_modules'))) {
    const installCmd = isWin ? 'npm.cmd install --no-audit --no-fund' : 'npm install --no-audit --no-fund';
    const r = await runCmd(installCmd);
    if (r.code !== 0) {
      return { ok: false, error: `npm install exited with code ${r.code}` };
    }
  } else {
    log('[apk-exporter] node_modules already present, skipping install.\n');
  }

  // 2) npm run build
  log(`[apk-exporter] Running: npm run build\n`);
  const buildCmd = isWin ? 'npm.cmd run build' : 'npm run build';
  const r = await runCmd(buildCmd);
  if (r.code !== 0) {
    return { ok: false, error: `npm run build exited with code ${r.code}` };
  }

  // 3) Re-inspect so the caller knows which output dir to use.
  const inspection = web.inspectWebsiteFolder(projectDir);
  log(`[apk-exporter] Source built successfully. Site root: ${inspection.suggestedSiteDir}\n`);
  return { ok: true, inspection };
});

ipcMain.handle('pick-icon-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    title: 'Select a launcher icon (PNG or JPG, square recommended)',
    filters: [
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('build-website-apk', async (event, { websiteDir, appName, packageName, buildType, iconPath, offline, signing }) => {
  if (currentBuild) {
    return { ok: false, error: 'A build is already running.' };
  }
  if (!websiteDir || !fs.existsSync(websiteDir)) {
    return { ok: false, error: 'The selected website folder no longer exists.' };
  }

  const name = (appName || '').trim() || path.basename(websiteDir);
  const pkg = (packageName || '').trim() || web.suggestPackage(name);
  if (!web.isValidPackage(pkg)) {
    return { ok: false, error: `"${pkg}" is not a valid package name. Use something like com.example.myapp (lowercase, at least two segments).` };
  }
  if (!web.findEntryHtml(websiteDir)) {
    return { ok: false, error: 'No HTML file was found in that folder. Pick the folder that contains your index.html.' };
  }

  const log = (msg) => mainWindow.webContents.send('build-log', msg);

  let signingOptions = null;
  if (buildType === 'release' && signing && signing.enabled) {
    signingOptions = resolveSigningOptions(signing);
    if (signingOptions.error) return { ok: false, error: signingOptions.error };
  }

  try {
    // 1) Generate the Android WebView project in a scratch dir.
    const sdk = detectAndroidSdk();
    const targets = web.detectSdkTargets(sdk.home);
    const workDir = path.join(websiteWorkRoot(), web.sanitizeSegment(name));
    log(`[apk-exporter] Generating Android project (compileSdk ${targets.compileSdk}, build-tools ${targets.buildTools})...\n`);
    const { entry } = web.generateWebsiteProject(websiteDir, workDir, name, pkg, targets, iconPath || '', log);
    if (iconPath && fs.existsSync(iconPath)) {
      log(`[apk-exporter] Using custom launcher icon: ${iconPath}\n`);
    }
    log(`[apk-exporter] Web entry point: www/${entry}\n`);
    log(`[apk-exporter] Building "${name}" (${pkg})...\n`);
    touchRecentProject({ path: websiteDir, name, flow: 'website' });

    // 2) Run the shared Gradle pipeline against the generated project.
    return await runGradleBuild(workDir, buildType, {
      flow: 'website',
      offline: !!offline,
      signing: signingOptions,
      history: { path: websiteDir, name, flow: 'website' },
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('reveal-file', async (event, filePath) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle('open-folder', async (event, dirPath) => {
  shell.openPath(dirPath);
});

const TRUSTED_LINKS = {
  jdk: 'https://adoptium.net/temurin/releases/?version=17',
  sdk: 'https://developer.android.com/studio',
};

ipcMain.handle('open-guidance-link', async (event, key) => {
  const url = TRUSTED_LINKS[key];
  if (url) shell.openExternal(url);
});

ipcMain.handle('bundled-paths', async () => {
  return {
    jdk: bundledJdkRoot(),
    sdk: bundledSdkRoot(),
    packaged: app.isPackaged,
  };
});

ipcMain.handle('reveal-bundled', async (_event, which) => {
  const dir = which === 'sdk' ? bundledSdkRoot() : bundledJdkRoot();
  if (!fs.existsSync(dir)) return { ok: false, error: `Path not found: ${dir}` };
  shell.openPath(dir);
  return { ok: true, dir };
});

// ---------- Small async tool runner (zipalign/apksigner/adb/keytool) ----------

function runToolAsync(exe, args, opts = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { windowsHide: true, ...opts });
    } catch (err) {
      return resolve({ code: -1, out: err.message });
    }
    let out = '';
    if (child.stdout) child.stdout.on('data', (d) => { out += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('error', (err) => resolve({ code: -1, out: out + err.message }));
    child.on('exit', (code) => resolve({ code, out }));
  });
}

// ---------- App info + update notification (GitHub Releases) ----------

const UPDATE_REPO = { owner: 'raminturne', repo: 'apk-exporter' };

ipcMain.handle('get-app-info', async () => ({
  version: app.getVersion(),
  packaged: app.isPackaged,
}));

function fetchLatestRelease() {
  return new Promise((resolve, reject) => {
    // Electron net respects system proxy settings — matters on filtered networks.
    const request = net.request(
      `https://api.github.com/repos/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases/latest`
    );
    request.setHeader('User-Agent', 'apk-exporter');
    request.setHeader('Accept', 'application/vnd.github+json');
    const timer = setTimeout(() => {
      try { request.abort(); } catch (_) {}
      reject(new Error('timeout'));
    }, 10000);
    request.on('response', (res) => {
      let body = '';
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        res.on('data', () => {});
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      res.on('data', (d) => { body += d.toString(); });
      res.on('end', () => {
        clearTimeout(timer);
        try {
          const json = JSON.parse(body);
          resolve({
            version: String(json.tag_name || '').replace(/^v/i, '').trim(),
            url: json.html_url,
            name: json.name || json.tag_name,
          });
        } catch (err) {
          reject(err);
        }
      });
      res.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
    request.on('error', (err) => { clearTimeout(timer); reject(err); });
    request.end();
  });
}

async function checkForUpdates() {
  const current = app.getVersion();
  try {
    const latest = await fetchLatestRelease();
    if (!latest.version) return { ok: true, status: 'unknown', current };
    if (gm.compareVersions(latest.version, current) > 0) {
      return { ok: true, status: 'update-available', current, latest: latest.version, url: latest.url, name: latest.name };
    }
    return { ok: true, status: 'up-to-date', current, latest: latest.version };
  } catch (err) {
    return { ok: false, status: 'error', current, error: err.message };
  }
}

ipcMain.handle('check-updates', async () => checkForUpdates());

ipcMain.handle('skip-update-version', async (_event, version) => {
  const config = loadConfig();
  config.skippedVersion = String(version || '');
  saveConfig(config);
  return { ok: true };
});

ipcMain.handle('open-release-page', async (_event, url) => {
  const repoPrefix = `https://github.com/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}`;
  const safe = typeof url === 'string' && url.startsWith(repoPrefix);
  shell.openExternal(safe ? url : `${repoPrefix}/releases/latest`);
  return { ok: true };
});

// ---------- Windows toast on build finish ----------

function notifyBuildFinished(result, label) {
  try {
    if (result.cancelled) return; // the user did it themselves, in-app
    if (!Notification.isSupported()) return;
    if (mainWindow && mainWindow.isFocused() && !mainWindow.isMinimized()) return;
    const n = new Notification({
      title: result.ok ? 'APK ready' : 'Build failed',
      body: result.ok
        ? `${label || 'Your project'} was built successfully.`
        : `${label || 'Your project'} failed to build — open APK Exporter for details.`,
      icon: path.join(__dirname, 'build', 'icon.png'),
    });
    n.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    });
    n.show();
  } catch (_) {}
}

// ---------- History / recents ----------

function touchRecentProject(entry) {
  if (!entry || !entry.path) return;
  const config = loadConfig();
  const list = Array.isArray(config.recentProjects) ? config.recentProjects : [];
  const existing = list.find((r) => r.path === entry.path && r.flow === entry.flow);
  const merged = { ...(existing || {}), ...entry };
  config.recentProjects = [
    merged,
    ...list.filter((r) => !(r.path === entry.path && r.flow === entry.flow)),
  ].slice(0, 10);
  saveConfig(config);
}

function recordBuildOutcome(history, result) {
  if (!history || !history.path) return;
  try {
    const config = loadConfig();
    const list = Array.isArray(config.recentProjects) ? config.recentProjects : [];
    const idx = list.findIndex((r) => r.path === history.path && r.flow === history.flow);
    const entry = idx >= 0 ? list[idx] : { path: history.path, name: history.name, flow: history.flow };
    entry.lastBuiltAt = Date.now();
    entry.lastResult = result.cancelled ? 'cancelled' : result.ok ? 'ok' : 'failed';
    if (idx >= 0) list.splice(idx, 1);
    list.unshift(entry);
    config.recentProjects = list.slice(0, 10);

    if (result.ok && result.exported && Array.isArray(result.exported.files)) {
      const outs = Array.isArray(config.recentOutputs) ? config.recentOutputs : [];
      for (const f of result.exported.files) {
        outs.unshift({ path: f, builtAt: Date.now(), flow: history.flow });
      }
      config.recentOutputs = outs.slice(0, 10);
    }
    saveConfig(config);
  } catch (_) {}
}

ipcMain.handle('get-history', async () => {
  const config = loadConfig();
  return {
    recentProjects: (config.recentProjects || []).filter((r) => r.path && fs.existsSync(r.path)),
    recentOutputs: (config.recentOutputs || []).filter((o) => o.path && fs.existsSync(o.path)),
  };
});

ipcMain.handle('remove-recent', async (_event, { path: entryPath, flow }) => {
  const config = loadConfig();
  config.recentProjects = (config.recentProjects || [])
    .filter((r) => !(r.path === entryPath && (!flow || r.flow === flow)));
  saveConfig(config);
  return { ok: true };
});

ipcMain.handle('select-recent-project', async (_event, { path: entryPath }) => {
  if (!entryPath || !fs.existsSync(entryPath)) {
    return { ok: false, error: 'That folder no longer exists.' };
  }
  return { ok: true, ...inspectProjectDir(entryPath) };
});

// ---------- ADB: install onto a connected phone ----------

function adbPath() {
  const sdk = detectAndroidSdk();
  if (!sdk.found) return null;
  const p = path.join(sdk.home, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  return fs.existsSync(p) ? p : null;
}

ipcMain.handle('list-devices', async () => {
  const adb = adbPath();
  if (!adb) return { ok: false, error: 'adb not found in the SDK platform-tools.', devices: [] };
  // First call auto-starts the adb server, which can take a few seconds.
  const res = await runToolAsync(adb, ['devices', '-l']);
  const devices = [];
  for (const line of (res.out || '').split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+(device|unauthorized|offline)\b(.*)$/);
    if (!m || /^List/i.test(line)) continue;
    const detail = m[3] || '';
    const model = (detail.match(/model:(\S+)/) || [])[1] || '';
    devices.push({ serial: m[1], state: m[2], model: model.replace(/_/g, ' ') });
  }
  return { ok: true, devices };
});

ipcMain.handle('install-apk', async (_event, { serial, apkPath }) => {
  const adb = adbPath();
  if (!adb) return { ok: false, error: 'adb not found in the SDK platform-tools.' };
  if (!serial) return { ok: false, error: 'No device selected.' };
  if (!apkPath || !fs.existsSync(apkPath)) return { ok: false, error: 'APK file not found.' };

  const res = await runToolAsync(adb, ['-s', serial, 'install', '-r', apkPath]);
  const out = res.out || '';
  if (res.code === 0 && /Success/i.test(out)) return { ok: true };

  let error = (out.trim().split(/\r?\n/).filter(Boolean).pop() || `adb exited with code ${res.code}`);
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(out)) {
    error += ' — the app is already installed with a different signature. Uninstall it from the phone first, then install again.';
  } else if (/unauthorized/i.test(out)) {
    error += ' — confirm the "Allow USB debugging" prompt on the phone.';
  }
  return { ok: false, error };
});

// ---------- Release signing with a user keystore (apksigner) ----------
//
// We can't inject signingConfigs into an arbitrary project's build.gradle, so
// release APKs are re-signed AFTER the build: zipalign, then apksigner with
// the user's keystore. Passwords go to apksigner via environment variables
// (never argv) and are persisted only when the user opts in — encrypted with
// Electron safeStorage (Windows DPAPI).

function resolveSigningOptions(signingReq) {
  const stored = loadConfig().signing || {};
  const keystorePath = signingReq.keystorePath || stored.keystorePath;
  const alias = signingReq.alias || stored.alias;
  let storePass = signingReq.storePass || '';
  let keyPass = signingReq.keyPass || '';

  if (!storePass && stored.encStorePass && safeStorage.isEncryptionAvailable()) {
    try {
      storePass = safeStorage.decryptString(Buffer.from(stored.encStorePass, 'base64'));
      if (!keyPass && stored.encKeyPass) {
        keyPass = safeStorage.decryptString(Buffer.from(stored.encKeyPass, 'base64'));
      }
    } catch (_) {}
  }

  if (!keystorePath || !alias || !storePass) {
    return { error: 'Custom signing needs a keystore file, key alias and password. Fill them in the Signing section.' };
  }
  if (!fs.existsSync(keystorePath)) {
    return { error: `Keystore not found: ${keystorePath}` };
  }
  return { enabled: true, keystorePath, alias, storePass, keyPass: keyPass || storePass };
}

function latestBuildToolsDir(sdkHome) {
  try {
    const versions = fs.readdirSync(path.join(sdkHome, 'build-tools'))
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return versions.length ? path.join(sdkHome, 'build-tools', versions[versions.length - 1]) : null;
  } catch (_) {
    return null;
  }
}

async function signApks(apks, signing, jdkHome, sdkHome, log) {
  const bt = latestBuildToolsDir(sdkHome);
  if (!bt) throw new Error('No build-tools found in the SDK (needed for zipalign/apksigner).');
  const zipalign = path.join(bt, process.platform === 'win32' ? 'zipalign.exe' : 'zipalign');
  const apksignerJar = path.join(bt, 'lib', 'apksigner.jar');
  if (!fs.existsSync(apksignerJar)) throw new Error(`apksigner.jar not found in ${bt}`);
  const javaExe = path.join(jdkHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');

  const signed = [];
  for (const apk of apks) {
    const dir = path.dirname(apk);
    const base = path.basename(apk, '.apk');
    const alignedPath = path.join(dir, `${base}.aligned.tmp`);
    const signedPath = path.join(dir, `${base}-signed.apk`);
    log(`[apk-exporter] Signing ${path.basename(apk)} with your keystore...\n`);

    if (fs.existsSync(zipalign)) {
      const za = await runToolAsync(zipalign, ['-f', '-p', '4', apk, alignedPath]);
      if (za.code !== 0) throw new Error(`zipalign failed: ${za.out.slice(0, 300)}`);
    } else {
      fs.copyFileSync(apk, alignedPath);
    }

    const env = {
      ...process.env,
      APK_KS_PASS: signing.storePass,
      APK_KEY_PASS: signing.keyPass,
    };
    const sig = await runToolAsync(javaExe, [
      '-jar', apksignerJar, 'sign',
      '--ks', signing.keystorePath,
      '--ks-key-alias', signing.alias,
      '--ks-pass', 'env:APK_KS_PASS',
      '--key-pass', 'env:APK_KEY_PASS',
      '--out', signedPath,
      alignedPath,
    ], { env });
    try { fs.unlinkSync(alignedPath); } catch (_) {}
    if (sig.code !== 0) {
      throw new Error(`apksigner failed: ${sig.out.slice(0, 400)}`);
    }
    signed.push(signedPath);
    log(`[apk-exporter] Signed: ${signedPath}\n`);
  }
  return signed;
}

ipcMain.handle('get-signing-config', async () => {
  const stored = loadConfig().signing || {};
  return {
    keystorePath: stored.keystorePath || '',
    alias: stored.alias || '',
    rememberPasswords: !!stored.rememberPasswords,
    hasStoredPasswords: !!stored.encStorePass,
  };
});

ipcMain.handle('set-signing-config', async (_event, cfg) => {
  const config = loadConfig();
  if (!cfg || (!cfg.keystorePath && !cfg.alias)) {
    delete config.signing;
    saveConfig(config);
    return { ok: true };
  }
  const previous = config.signing || {};
  const signing = {
    keystorePath: cfg.keystorePath || '',
    alias: cfg.alias || '',
    rememberPasswords: !!cfg.rememberPasswords,
  };
  if (cfg.rememberPasswords) {
    if (cfg.storePass) {
      if (!safeStorage.isEncryptionAvailable()) {
        return { ok: false, error: 'Encrypted storage is not available on this system — passwords were not saved.' };
      }
      signing.encStorePass = safeStorage.encryptString(cfg.storePass).toString('base64');
      signing.encKeyPass = safeStorage.encryptString(cfg.keyPass || cfg.storePass).toString('base64');
    } else if (previous.encStorePass) {
      // No new password typed — keep the previously stored (encrypted) ones.
      signing.encStorePass = previous.encStorePass;
      signing.encKeyPass = previous.encKeyPass;
    }
  }
  config.signing = signing;
  saveConfig(config);
  return { ok: true };
});

ipcMain.handle('pick-keystore-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    title: 'Select your keystore file',
    filters: [
      { name: 'Keystores', extensions: ['jks', 'keystore', 'p12', 'pfx'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('create-keystore', async (_event, { alias, storePass, keyPass, commonName }) => {
  if (!alias || !storePass) return { ok: false, error: 'Alias and password are required.' };
  const saveTo = await dialog.showSaveDialog(mainWindow, {
    title: 'Save new keystore as',
    defaultPath: path.join(app.getPath('documents'), 'APK Exporter', 'release.jks'),
    filters: [{ name: 'Keystore', extensions: ['jks'] }],
  });
  if (saveTo.canceled || !saveTo.filePath) return null;

  const candidates = listJdkCandidates();
  if (!candidates.length) return { ok: false, error: 'No JDK available for keytool.' };
  const keytool = path.join(candidates[0].home, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool');

  fs.mkdirSync(path.dirname(saveTo.filePath), { recursive: true });
  const dname = `CN=${String(commonName || 'APK Exporter User').replace(/[,=+<>#;"\\]/g, ' ')},O=APK Exporter,C=US`;
  const res = await runToolAsync(keytool, [
    '-genkeypair', '-v',
    '-keystore', saveTo.filePath,
    '-alias', alias,
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-storepass', storePass,
    '-keypass', keyPass || storePass,
    '-dname', dname,
  ]);
  if (res.code !== 0 || !fs.existsSync(saveTo.filePath)) {
    return { ok: false, error: `keytool failed: ${res.out.slice(0, 300)}` };
  }
  return { ok: true, keystorePath: saveTo.filePath };
});

// ---------- Dependency cache maintenance ----------

ipcMain.handle('clear-gradle-cache', async () => {
  if (currentBuild) return { ok: false, error: 'Cannot clear the cache while a build is running.' };
  try {
    fs.rmSync(gradleHomeDir(), { recursive: true, force: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
