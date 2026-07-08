const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

let mainWindow;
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

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 760,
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
  mainWindow.loadFile('index.html');
}

app.whenReady().then(createWindow);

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

function detectJdk() {
  const tried = [];

  const manualHome = loadConfig().jdkHome;
  if (manualHome) {
    const major = jdkHomeMajor(manualHome);
    if (major && major >= 17) return { found: true, home: manualHome, major, source: 'manual' };
  }

  if (process.env.JAVA_HOME) {
    const exe = path.join(process.env.JAVA_HOME, 'bin', 'java.exe');
    if (fs.existsSync(exe)) {
      const major = readJavaVersion(exe);
      tried.push({ home: process.env.JAVA_HOME, major });
      if (major && major >= 17) return { found: true, home: process.env.JAVA_HOME, major, source: 'JAVA_HOME' };
    }
  }

  for (const dir of candidateJdkDirs()) {
    const exe = path.join(dir, 'bin', 'java.exe');
    if (!fs.existsSync(exe)) continue;
    const major = readJavaVersion(exe);
    tried.push({ home: dir, major });
    if (major && major >= 17) return { found: true, home: dir, major, source: 'scan' };
  }

  const pathExe = process.platform === 'win32' ? 'java.exe' : 'java';
  const pathMajor = readJavaVersion(pathExe);
  if (pathMajor && pathMajor >= 17) {
    return { found: true, home: null, major: pathMajor, source: 'PATH' };
  }

  const bundled = bundledJdkRoot();
  const bundledExe = path.join(bundled, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (fs.existsSync(bundledExe)) {
    const major = readJavaVersion(bundledExe);
    tried.push({ home: bundled, major });
    if (major && major >= 17) return { found: true, home: bundled, major, source: 'bundled' };
  }

  return { found: false, tried };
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

// ---------- Gradle wrapper bootstrap ----------

function hasGradleWrapper(dir) {
  return fs.existsSync(path.join(dir, 'gradlew.bat')) || fs.existsSync(path.join(dir, 'gradlew'));
}

function ensureWrapperFiles(projectDir) {
  if (hasGradleWrapper(projectDir)) return { created: false };

  const templateDir = path.join(__dirname, 'wrapper-template');
  const copies = [
    ['gradlew', 'gradlew'],
    ['gradlew.bat', 'gradlew.bat'],
    [path.join('gradle', 'wrapper', 'gradle-wrapper.jar'), path.join('gradle', 'wrapper', 'gradle-wrapper.jar')],
    [path.join('gradle', 'wrapper', 'gradle-wrapper.properties'), path.join('gradle', 'wrapper', 'gradle-wrapper.properties')],
  ];

  for (const [src, dest] of copies) {
    const srcPath = path.join(templateDir, src);
    const destPath = path.join(projectDir, dest);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, fs.readFileSync(srcPath));
  }

  return { created: true };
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

ipcMain.handle('pick-project-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select any Android Gradle project folder',
  });
  if (result.canceled || result.filePaths.length === 0) return null;

  const dir = result.filePaths[0];
  const hasAppModule = fs.existsSync(path.join(dir, 'app', 'build.gradle.kts')) ||
    fs.existsSync(path.join(dir, 'app', 'build.gradle'));

  let projectName = path.basename(dir);
  try {
    const metaPath = path.join(dir, 'metadata.json');
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      if (meta.name) projectName = meta.name;
    }
  } catch (_) {}

  return {
    dir,
    valid: hasAppModule,
    hasWrapper: hasGradleWrapper(dir),
    projectName,
  };
});

ipcMain.handle('start-build', async (event, { projectDir, buildType }) => {
  if (currentBuild) {
    return { ok: false, error: 'A build is already running.' };
  }

  const jdk = detectJdk();
  const sdk = detectAndroidSdk();
  if (!jdk.found) {
    return { ok: false, error: 'No JDK 17+ found on this system. Install one and click Recheck.' };
  }
  if (!sdk.found) {
    return { ok: false, error: 'No Android SDK found on this system. Install Android Studio (or the SDK command-line tools) and click Recheck.' };
  }

  const wrapperResult = ensureWrapperFiles(projectDir);
  ensureLocalProperties(projectDir, sdk.home);
  // Generated for every build type: many templates point their release signingConfig
  // at this same debug.keystore convention, so release builds need it too.
  const keystoreCreated = ensureDebugKeystore(projectDir, jdk.home);

  // First-run setup of a bundled SDK (auto-accept licenses).
  if (sdk.source === 'bundled') {
    const ready = await ensureSdkReady(sdk.home, jdk.home, (chunk) => {
      mainWindow.webContents.send('build-log', chunk);
    });
    if (!ready.ok) {
      currentBuild = null;
      return { ok: false, error: ready.error || 'Bundled SDK setup failed.' };
    }
  }

  const isWin = process.platform === 'win32';
  const gradlewPath = path.join(projectDir, isWin ? 'gradlew.bat' : 'gradlew');

  const task = buildType === 'release' ? 'assembleRelease' : 'assembleDebug';

  const env = { ...process.env };
  if (jdk.home) env.JAVA_HOME = jdk.home;
  if (sdk.home) {
    env.ANDROID_HOME = sdk.home;
    env.ANDROID_SDK_ROOT = sdk.home;
    if (sdk.source === 'bundled') {
      // Make platform-tools/adb available to Gradle without polluting PATH globally.
      const ptBin = path.join(sdk.home, 'platform-tools');
      env.PATH = `${ptBin}${path.delimiter}${env.PATH || ''}`;
    }
  }

  // Quoting the whole command as one string avoids cmd.exe mis-splitting paths
  // that contain spaces (e.g. "E:\Claude Code\Project\gradlew.bat").
  const child = isWin
    ? spawn(`"${gradlewPath}" ${task} --console=plain`, { cwd: projectDir, env, shell: true })
    : spawn('./gradlew', [task, '--console=plain'], { cwd: projectDir, env });
  currentBuild = child;

  if (wrapperResult.created) {
    mainWindow.webContents.send('build-log', '[apk-exporter] Gradle wrapper was missing — created it automatically.\n');
  }
  if (keystoreCreated) {
    mainWindow.webContents.send('build-log', '[apk-exporter] debug.keystore was missing — generated a standard Android debug keystore automatically.\n');
  }

  child.stdout.on('data', (data) => {
    mainWindow.webContents.send('build-log', data.toString());
  });
  child.stderr.on('data', (data) => {
    mainWindow.webContents.send('build-log', data.toString());
  });

  child.on('error', (err) => {
    mainWindow.webContents.send('build-done', { ok: false, error: err.message });
    currentBuild = null;
  });

  child.on('exit', (code) => {
    currentBuild = null;
    if (code !== 0) {
      mainWindow.webContents.send('build-done', { ok: false, error: `Gradle exited with code ${code}` });
      return;
    }
    const apks = findApks(projectDir);
    mainWindow.webContents.send('build-done', { ok: true, apks });
  });

  return { ok: true };
});

ipcMain.handle('cancel-build', async () => {
  if (currentBuild) {
    currentBuild.kill();
    currentBuild = null;
    return { ok: true };
  }
  return { ok: false };
});

function findApks(projectDir) {
  const results = [];
  const outputsRoot = path.join(projectDir, 'app', 'build', 'outputs', 'apk');
  if (!fs.existsSync(outputsRoot)) return results;
  walk(outputsRoot, results);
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

ipcMain.handle('reveal-file', async (event, filePath) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle('open-folder', async (event, dirPath) => {
  shell.openPath(dirPath);
});

const TRUSTED_LINKS = {
  jdk: 'https://adoptium.net/temurin/releases/?version=21',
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
