#!/usr/bin/env node
/**
 * Prepares the JDK + Android SDK bundles that get shipped inside the
 * APK Exporter installer (see package.json -> build.extraResources).
 *
 * Run:   npm run prepare-bundles
 * Reset: npm run clean-bundles
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const EXTRAS_DIR = path.join(ROOT, 'build', 'extras');
const JDK_DIR = path.join(EXTRAS_DIR, 'jdk');
const SDK_DIR = path.join(EXTRAS_DIR, 'android-sdk');
const GRADLE_DIR = path.join(EXTRAS_DIR, 'gradle');
const SEED_DIR = path.join(EXTRAS_DIR, 'gradle-home-seed');
const CACHE_DIR = path.join(os.homedir(), '.cache', 'apk-exporter-bundles');

const IS_WIN = process.platform === 'win32';
const IS_CLEAN = process.argv.includes('--clean');
const SKIP_SEED = process.argv.includes('--skip-seed');

const gm = require('../gradle-manager');

// Gradle distributions shipped inside the installer. We bundle the newest
// stable release of Gradle 7.x, 8.x and 9.x. Because the runtime picks the
// highest bundled distribution of the same major that is >= what a project
// wants (same-major-upgrade policy in gradle-manager.js), one distribution per
// major covers every project of that major — so no Gradle version ever needs
// to be downloaded at build time. The exact versions are resolved live from
// services.gradle.org during this step; this list is only the offline
// fallback if that request fails.
let GRADLE_VERSIONS = ['8.11.1', '7.6.4'];

// The Gradle used to build the dependency-cache seed — the newest bundled 8.x
// (resolved in main once GRADLE_VERSIONS is known).
let SEED_GRADLE_VERSION = '8.11.1';

if (IS_CLEAN) {
  if (fs.existsSync(EXTRAS_DIR)) {
    fs.rmSync(EXTRAS_DIR, { recursive: true, force: true });
    console.log('[clean] Removed', EXTRAS_DIR);
  }
  process.exit(0);
}

fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.mkdirSync(EXTRAS_DIR, { recursive: true });

function log(...args) {
  console.log('[prepare-bundles]', ...args);
}

function step(n, msg) {
  console.log('');
  console.log(`── Step ${n}: ${msg} ──`);
}

function fail(msg) {
  console.error('[prepare-bundles] ERROR:', msg);
  process.exit(1);
}

function download(url, dest, label) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1_000_000) {
    log(`Cache hit: ${label} (${(fs.statSync(dest).size / 1024 / 1024).toFixed(1)} MB)`);
    return Promise.resolve(dest);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  return new Promise((resolve, reject) => {
    log(`Downloading ${label} from ${url}`);
    const makeRequest = (reqUrl, redirectsLeft = 5) => {
      https.get(reqUrl, (response) => {
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
          response.resume();
          return makeRequest(response.headers.location, redirectsLeft - 1);
        }
        if (response.statusCode !== 200) {
          try { fs.unlinkSync(dest); } catch (_) {}
          return reject(new Error(`HTTP ${response.statusCode} for ${reqUrl}`));
        }
        const file = fs.createWriteStream(dest);
        const total = parseInt(response.headers['content-length'] || '0', 10);
        let received = 0;
        let lastLog = 0;
        response.on('data', (chunk) => {
          received += chunk.length;
          if (total && Date.now() - lastLog > 2000) {
            lastLog = Date.now();
            const pct = ((received / total) * 100).toFixed(1);
            log(`  ${label}: ${pct}%  (${(received / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} MB)`);
          }
        });
        response.pipe(file);
        file.on('finish', () => file.close(() => resolve(dest)));
        response.on('error', (err) => {
          try { fs.unlinkSync(dest); } catch (_) {}
          reject(err);
        });
      }).on('error', (err) => {
        try { fs.unlinkSync(dest); } catch (_) {}
        reject(err);
      });
    };
    makeRequest(url);
  });
}

function extract(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  log(`Extracting ${path.basename(zipPath)} -> ${destDir}`);
  if (IS_WIN) {
    const res = spawnSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath "${zipPath}" -DestinationPath "${destDir}" -Force`,
    ], { stdio: 'inherit' });
    if (res.status !== 0) fail('Expand-Archive failed');
  } else {
    const res = spawnSync('unzip', ['-q', '-o', zipPath, '-d', destDir], { stdio: 'inherit' });
    if (res.status !== 0) fail('unzip failed (install unzip on macOS/Linux or run on Windows)');
  }
}

// Synchronous sleep — prepare-bundles is a linear script.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Windows Defender (and the search indexer) briefly lock files right after they
// are extracted, which makes an immediate renameSync throw EPERM/EBUSY/EACCES.
// Retry a few times so a transient scan can't fail the whole build.
function robustRename(src, dest) {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      const transient = err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES';
      if (transient && attempt < 11) { sleepSync(500); continue; }
      throw err;
    }
  }
}

// JDK 17, not 21: Gradle < 8.5 cannot RUN on Java 21 at all, while JDK 17
// runs every Gradle from 7.3 through 9.x AND satisfies AGP 8.x's Java-17
// requirement. Bundling 17 is what makes old and new projects both build.
function adoptiumJdkUrl() {
  return 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse?project=jdk';
}

function gradleDistUrl(version) {
  return `https://services.gradle.org/distributions/gradle-${version}-bin.zip`;
}

function httpGetJson(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'apk-exporter' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        return resolve(httpGetJson(res.headers.location, redirectsLeft - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

// Newest STABLE Gradle release for each requested major, from the official
// version index. Returns e.g. ['9.1.0', '8.14.3', '7.6.5'], or null on failure.
async function resolveGradleVersions(majors) {
  try {
    const all = await httpGetJson('https://services.gradle.org/versions/all');
    const latest = {};
    for (const e of all) {
      if (!e.version || e.snapshot || e.nightly || e.broken) continue;
      if (e.rcFor || e.milestoneFor) continue;
      const m = e.version.match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
      if (!m) continue;
      const maj = parseInt(m[1], 10);
      if (!majors.includes(maj)) continue;
      if (!latest[maj] || gm.compareVersions(e.version, latest[maj]) > 0) latest[maj] = e.version;
    }
    const out = majors.map((maj) => latest[maj]).filter(Boolean);
    return out.length ? out : null;
  } catch (err) {
    log(`Could not fetch the Gradle version list (${err.message}); using the offline fallback set.`);
    return null;
  }
}

const CMDLINE_TOOLS_URL = 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip';
// If Google retires this build, browse https://developer.android.com/studio
// or https://developer.android.com/sdk#command-line-tools-only for the new
// build number and update the URL above.

const KNOWN_LICENSE_HASHES = {
  'android-sdk-license': [
    '8933bad161af4178b1185d1a37fbf41ea92a256b',
    'd56f5187479451eabf01fb78af6dfcb131a6481e',
    '24333f8a63b6825ea9c5514f83c2829b004d1fee',
  ],
  'android-sdk-preview-license': [
    '8486b4a608f1f1d12b4d4adeb14ddfb8a5024c41',
  ],
  'intel-android-extra-license': [
    'd975f751698a77b662f1f04f014f6b2fe9f0f3a8',
  ],
  'android-googletv-license': [
    '601085b94cd77f0b54ff8d154c35ae6f88d9d4b4',
  ],
  'mips-android-sysimage-license': [
    'e9acab5b5fbb560d72c2d54fddb8be5f95bc12c3',
  ],
};

function writeLicenseFiles(sdkRoot) {
  const dir = path.join(sdkRoot, 'licenses');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, hashes] of Object.entries(KNOWN_LICENSE_HASHES)) {
    fs.writeFileSync(path.join(dir, name), hashes.join('\n') + '\n');
  }
  log('Pre-populated SDK licenses at', dir);
}

const SDK_PACKAGES = [
  'platform-tools',
  'platforms;android-33',
  'platforms;android-34',
  'platforms;android-35',
  'platforms;android-36',
  'build-tools;34.0.0',
  'build-tools;35.0.0',
  'build-tools;36.0.0',
];

function runSdkmanager(sdkRoot, jdkHome, args, opts = {}) {
  const sdkmanager = path.join(
    sdkRoot,
    'cmdline-tools',
    IS_WIN ? 'latest\\bin\\sdkmanager.bat' : 'latest/bin/sdkmanager'
  );
  if (!fs.existsSync(sdkmanager)) {
    fail(`sdkmanager not found at ${sdkmanager} - did extraction succeed?`);
  }
  const env = { ...process.env, JAVA_HOME: jdkHome };
  log(`Running sdkmanager: ${args.join(' ')}`);
  const stdio = opts.stdio || 'inherit';
  if (IS_WIN) {
    const cmd = `"${sdkmanager}" ${args.map(a => `"${a}"`).join(' ')}`;
    const res = spawnSync(cmd, {
      cwd: sdkRoot,
      env,
      shell: true,
      stdio,
    });
    return res;
  } else {
    const res = spawnSync(sdkmanager, args, {
      cwd: sdkRoot,
      env,
      stdio,
    });
    return res;
  }
}

async function autoAcceptLicenses(sdkRoot, jdkHome) {
  const sdkmanager = path.join(
    sdkRoot,
    'cmdline-tools',
    IS_WIN ? 'latest\\bin\\sdkmanager.bat' : 'latest/bin/sdkmanager'
  );
  const env = { ...process.env, JAVA_HOME: jdkHome };

  if (IS_WIN) {
    // On Windows, sdkmanager is a .bat. We invoke it via cmd.exe /c so we can
    // pipe stdin AND capture output without a TTY.
    const child = spawn('cmd.exe', ['/c', `""${sdkmanager}" --licenses --sdk_root="${sdkRoot}""`], {
      cwd: sdkRoot,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const yPayload = Buffer.from('y\n'.repeat(50));
    child.stdin.write(yPayload);
    child.stdin.end();
    const out = await new Promise((resolve) => {
      let so = '', se = '';
      child.stdout.on('data', (d) => so += d.toString());
      child.stderr.on('data', (d) => se += d.toString());
      child.on('exit', () => resolve({ so, se }));
    });
    return out;
  } else {
    const res = spawnSync(sdkmanager, ['--licenses', '--sdk_root=' + sdkRoot], {
      cwd: sdkRoot,
      env,
      input: 'y\n'.repeat(50),
    });
    return { so: (res.stdout || '').toString(), se: (res.stderr || '').toString() };
  }
}

// Verify which major version a JDK folder actually contains.
function jdkMajorOf(jdkDir) {
  const javaExe = path.join(jdkDir, 'bin', IS_WIN ? 'java.exe' : 'java');
  if (!fs.existsSync(javaExe)) return null;
  const res = spawnSync(javaExe, ['-version'], { encoding: 'utf-8' });
  const m = `${res.stdout || ''}${res.stderr || ''}`.match(/version "(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

async function main() {
  const existingMajor = jdkMajorOf(JDK_DIR);
  if (existingMajor === 17) {
    log('JDK 17 already present at', JDK_DIR);
  } else {
    if (existingMajor) {
      log(`Replacing bundled JDK ${existingMajor} with JDK 17 (needed to run Gradle 7.3-9.x)...`);
      fs.rmSync(JDK_DIR, { recursive: true, force: true });
    }
    step(1, 'JDK 17 (Temurin)');
    const zipPath = path.join(CACHE_DIR, 'jdk17.zip');
    await download(adoptiumJdkUrl(), zipPath, 'JDK 17');
    extract(zipPath, JDK_DIR);

    const entries = fs.readdirSync(JDK_DIR);
    const nested = entries.find(e =>
      e.startsWith('jdk-') && fs.statSync(path.join(JDK_DIR, e)).isDirectory()
    );
    if (nested && entries.length === 1) {
      const nestedPath = path.join(JDK_DIR, nested);
      log(`Promoting nested JDK folder "${nested}" -> ${JDK_DIR}`);
      for (const f of fs.readdirSync(nestedPath)) {
        robustRename(path.join(nestedPath, f), path.join(JDK_DIR, f));
      }
      fs.rmSync(nestedPath, { recursive: true, force: true });
    }

    const javaExe = path.join(JDK_DIR, 'bin', IS_WIN ? 'java.exe' : 'java');
    if (!fs.existsSync(javaExe)) {
      fail(`JDK extraction did not produce ${javaExe}`);
    }
    log('JDK ready:', javaExe);
  }
  const jdkHome = JDK_DIR;

  const sdkReady =
    fs.existsSync(path.join(SDK_DIR, 'platform-tools')) &&
    fs.existsSync(path.join(SDK_DIR, 'platforms', 'android-34')) &&
    fs.existsSync(path.join(SDK_DIR, 'platforms', 'android-36')) &&
    fs.existsSync(path.join(SDK_DIR, 'build-tools', '34.0.0')) &&
    fs.existsSync(path.join(SDK_DIR, 'build-tools', '36.0.0'));

  if (sdkReady) {
    log('Android SDK already populated at', SDK_DIR);
  } else {
    step(2, 'Android SDK packages');

    const cmdsLatest = path.join(SDK_DIR, 'cmdline-tools', 'latest');
    const sdkmanagerMarker = path.join(cmdsLatest, 'bin', IS_WIN ? 'sdkmanager.bat' : 'sdkmanager');
    if (!fs.existsSync(sdkmanagerMarker)) {
      const zipPath = path.join(CACHE_DIR, 'commandlinetools.zip');
      await download(CMDLINE_TOOLS_URL, zipPath, 'cmdline-tools');
      extract(zipPath, path.join(SDK_DIR, 'cmdline-tools'));

      const ctRoot = path.join(SDK_DIR, 'cmdline-tools');
      const sdkmanagerBin = IS_WIN ? 'sdkmanager.bat' : 'sdkmanager';

      function findCmdlineToolsRoot(start) {
        let foundBin = null;
        const stack = [start];
        while (stack.length) {
          const dir = stack.pop();
          let entries;
          try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
          let sawSubdirBin = false;
          for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
              stack.push(full);
              if (e.name === 'bin' && !foundBin) foundBin = full;
            } else if (e.name === sdkmanagerBin && !foundBin) {
              foundBin = path.dirname(full);
            }
            if (e.isDirectory() && e.name === 'bin') sawSubdirBin = true;
          }
        }
        if (!foundBin) return null;
        const parent = path.dirname(foundBin);
        // Prefer the parent that looks like a real cmdline-tools install
        // (has both bin/ and lib/, plus source.properties at the top).
        try {
          const sub = fs.readdirSync(parent);
          if (
            sub.includes('bin') &&
            sub.includes('lib') &&
            (sub.includes('source.properties') || sub.includes('NOTICE.txt'))
          ) {
            return parent;
          }
        } catch (_) {}
        return foundBin;
      }

      const found = findCmdlineToolsRoot(ctRoot);
      if (found && found !== cmdsLatest) {
        log(`Relocating ${path.relative(SDK_DIR, found)} -> cmdline-tools/latest`);
        fs.mkdirSync(path.dirname(cmdsLatest), { recursive: true });
        robustRename(found, cmdsLatest);
      }
      if (!fs.existsSync(sdkmanagerMarker)) {
        fail('Could not locate sdkmanager after extracting cmdline-tools');
      }
    }

    writeLicenseFiles(SDK_DIR);

    log('Installing SDK packages:');
    for (const pkg of SDK_PACKAGES) log('  -', pkg);
    const installRes = runSdkmanager(SDK_DIR, jdkHome, [...SDK_PACKAGES, '--sdk_root=' + SDK_DIR]);
    if (installRes.status !== 0) fail('sdkmanager install failed');

    log('Pre-accepting SDK licenses (writes current accepted hashes into the bundle)...');
    await autoAcceptLicenses(SDK_DIR, jdkHome);

    log('Writing known license hashes (belt + suspenders for offline use)...');
    writeLicenseFiles(SDK_DIR);
  }

  // ---- Step 3: Gradle distributions (extracted, ready to run) ----
  step(3, 'Gradle distributions (newest 7.x / 8.x / 9.x — full offline coverage)');
  const resolved = await resolveGradleVersions([7, 8, 9]);
  if (resolved) {
    GRADLE_VERSIONS = resolved;
    log('Bundling the newest Gradle of each major: ' + resolved.join(', '));
  } else {
    log('Bundling the fallback Gradle set: ' + GRADLE_VERSIONS.join(', '));
  }
  const eights = GRADLE_VERSIONS.filter((v) => gm.versionMajor(v) === 8)
    .sort((a, b) => gm.compareVersions(a, b));
  if (eights.length) SEED_GRADLE_VERSION = eights[eights.length - 1];

  for (const version of GRADLE_VERSIONS) {
    const destDir = path.join(GRADLE_DIR, version);
    if (fs.existsSync(path.join(destDir, 'bin', IS_WIN ? 'gradle.bat' : 'gradle'))) {
      log(`Gradle ${version} already extracted at ${destDir}`);
      continue;
    }
    const zipPath = path.join(CACHE_DIR, `gradle-${version}-bin.zip`);
    await download(gradleDistUrl(version), zipPath, `Gradle ${version}`);
    const tmpDir = path.join(GRADLE_DIR, `.extract-${version}`);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    extract(zipPath, tmpDir);
    const nested = fs.readdirSync(tmpDir).find((e) => fs.existsSync(path.join(tmpDir, e, 'bin')));
    if (!nested) fail(`gradle-${version} zip did not contain a distribution folder`);
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    robustRename(path.join(tmpDir, nested), destDir);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    log(`Gradle ${version} ready at ${destDir}`);
  }

  // ---- Step 4: pre-seeded dependency cache ----
  if (SKIP_SEED) {
    log('Skipping dependency-cache seed (--skip-seed).');
  } else if (fs.existsSync(path.join(SEED_DIR, 'caches', 'modules-2'))) {
    step(4, 'Dependency-cache seed');
    log('Seed already present at', SEED_DIR, '- delete it to rebuild.');
  } else {
    step(4, 'Dependency-cache seed (builds two throwaway projects — takes a while)');
    await buildDependencySeed(jdkHome);
  }

  console.log('');
  log('Bundles ready:');
  console.log('  JDK:    ', JDK_DIR, `(~${dirSizeMB(JDK_DIR)} MB)`);
  console.log('  SDK:    ', SDK_DIR, `(~${dirSizeMB(SDK_DIR)} MB)`);
  console.log('  Gradle: ', GRADLE_DIR, `(~${dirSizeMB(GRADLE_DIR)} MB)`);
  console.log('  Seed:   ', SEED_DIR, `(~${dirSizeMB(SEED_DIR)} MB)`);
  log('Next: npm run dist');
}

// ---------------------------------------------------------------------------
//  Dependency-cache seed
//
//  Builds (a) the exact website-template project the app generates and (b) a
//  minimal Kotlin/AndroidX app, against a staging GRADLE_USER_HOME, then
//  ships the portable part of the cache (caches/modules-2: content-addressed
//  artifact files + metadata) as extras/gradle-home-seed. At runtime this is
//  merged once into the persistent gradle home, so the website flow builds
//  fully offline and typical Android projects mostly hit the cache.
// ---------------------------------------------------------------------------

const SEED_KOTLIN_VERSION = '2.0.21';

function writeSeedKotlinApp(dir, agpVersion, compileSdk) {
  const appMain = path.join(dir, 'app', 'src', 'main');
  fs.mkdirSync(path.join(appMain, 'java', 'com', 'apkexporter', 'seedkt'), { recursive: true });
  fs.mkdirSync(path.join(appMain, 'res', 'layout'), { recursive: true });
  fs.mkdirSync(path.join(appMain, 'res', 'values'), { recursive: true });

  fs.writeFileSync(path.join(dir, 'settings.gradle'),
    'pluginManagement {\n    repositories {\n        google()\n        mavenCentral()\n        gradlePluginPortal()\n    }\n}\n' +
    'dependencyResolutionManagement {\n    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)\n    repositories {\n        google()\n        mavenCentral()\n    }\n}\n' +
    "rootProject.name = 'seedkt'\ninclude ':app'\n");

  fs.writeFileSync(path.join(dir, 'build.gradle'),
    'plugins {\n' +
    `    id 'com.android.application' version '${agpVersion}' apply false\n` +
    `    id 'org.jetbrains.kotlin.android' version '${SEED_KOTLIN_VERSION}' apply false\n` +
    '}\n');

  fs.writeFileSync(path.join(dir, 'gradle.properties'),
    'org.gradle.jvmargs=-Xmx2048m\nandroid.useAndroidX=true\nandroid.nonTransitiveRClass=true\n');

  fs.writeFileSync(path.join(dir, 'app', 'build.gradle'),
    "plugins {\n    id 'com.android.application'\n    id 'org.jetbrains.kotlin.android'\n}\n\n" +
    'android {\n' +
    "    namespace 'com.apkexporter.seedkt'\n" +
    `    compileSdk ${compileSdk}\n\n` +
    '    defaultConfig {\n' +
    "        applicationId 'com.apkexporter.seedkt'\n" +
    '        minSdk 24\n' +
    `        targetSdk ${compileSdk}\n` +
    '        versionCode 1\n' +
    "        versionName '1.0'\n" +
    '    }\n' +
    '    compileOptions {\n        sourceCompatibility JavaVersion.VERSION_17\n        targetCompatibility JavaVersion.VERSION_17\n    }\n' +
    "    kotlinOptions { jvmTarget = '17' }\n" +
    '}\n\n' +
    'dependencies {\n' +
    "    implementation 'androidx.core:core-ktx:1.15.0'\n" +
    "    implementation 'androidx.appcompat:appcompat:1.7.0'\n" +
    "    implementation 'com.google.android.material:material:1.12.0'\n" +
    "    implementation 'androidx.constraintlayout:constraintlayout:2.2.0'\n" +
    '}\n');

  fs.writeFileSync(path.join(appMain, 'AndroidManifest.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n' +
    '    <application android:label="seedkt" android:theme="@style/Theme.AppCompat">\n' +
    '        <activity android:name=".MainActivity" android:exported="true">\n' +
    '            <intent-filter>\n' +
    '                <action android:name="android.intent.action.MAIN" />\n' +
    '                <category android:name="android.intent.category.LAUNCHER" />\n' +
    '            </intent-filter>\n' +
    '        </activity>\n' +
    '    </application>\n' +
    '</manifest>\n');

  fs.writeFileSync(path.join(appMain, 'java', 'com', 'apkexporter', 'seedkt', 'MainActivity.kt'),
    'package com.apkexporter.seedkt\n\n' +
    'import android.os.Bundle\n' +
    'import androidx.appcompat.app.AppCompatActivity\n\n' +
    'class MainActivity : AppCompatActivity() {\n' +
    '    override fun onCreate(savedInstanceState: Bundle?) {\n' +
    '        super.onCreate(savedInstanceState)\n' +
    '        setContentView(R.layout.activity_main)\n' +
    '    }\n' +
    '}\n');

  fs.writeFileSync(path.join(appMain, 'res', 'layout', 'activity_main.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<androidx.constraintlayout.widget.ConstraintLayout\n' +
    '    xmlns:android="http://schemas.android.com/apk/res/android"\n' +
    '    android:layout_width="match_parent" android:layout_height="match_parent">\n' +
    '    <TextView android:layout_width="wrap_content" android:layout_height="wrap_content" android:text="seed" />\n' +
    '</androidx.constraintlayout.widget.ConstraintLayout>\n');
}

function runSeedGradle(projectDir, gradleUserHome, jdkHome) {
  const gradleBin = path.join(GRADLE_DIR, SEED_GRADLE_VERSION, 'bin', IS_WIN ? 'gradle.bat' : 'gradle');
  const env = {
    ...process.env,
    JAVA_HOME: jdkHome,
    GRADLE_USER_HOME: gradleUserHome,
    ANDROID_HOME: SDK_DIR,
    ANDROID_SDK_ROOT: SDK_DIR,
  };
  const args = 'assembleDebug assembleRelease --no-daemon --console=plain --stacktrace';
  const res = IS_WIN
    ? spawnSync(`"${gradleBin}" ${args}`, { cwd: projectDir, env, shell: true, stdio: 'inherit' })
    : spawnSync(gradleBin, args.split(' '), { cwd: projectDir, env, stdio: 'inherit' });
  return res.status === 0;
}

async function buildDependencySeed(jdkHome) {
  const web = require('../website-builder');
  const stagingRoot = path.join(CACHE_DIR, 'seed');
  const stagingHome = path.join(stagingRoot, 'gradle-home');
  fs.mkdirSync(stagingRoot, { recursive: true });

  // Seed project (a): the website template, exactly as the app generates it.
  const siteDir = path.join(stagingRoot, 'site');
  fs.rmSync(siteDir, { recursive: true, force: true });
  fs.mkdirSync(siteDir, { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'index.html'),
    '<!doctype html><html><head><title>seed</title></head><body><h1>seed</h1></body></html>');
  const webProject = path.join(stagingRoot, 'seed-website');
  const targets = web.detectSdkTargets(SDK_DIR);
  web.generateWebsiteProject(siteDir, webProject, 'SeedApp', 'com.apkexporter.seedweb', targets, '', () => {});
  // The generated project signs release with ./debug.keystore — create one.
  const keytool = path.join(jdkHome, 'bin', IS_WIN ? 'keytool.exe' : 'keytool');
  spawnSync(keytool, [
    '-genkey', '-v', '-keystore', path.join(webProject, 'debug.keystore'),
    '-storepass', 'android', '-alias', 'androiddebugkey', '-keypass', 'android',
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-dname', 'CN=Android Debug,O=Android,C=US',
  ], { stdio: 'ignore' });

  log('Seed build 1/2: website template (AGP ' + web.WEBSITE_AGP_VERSION + ')...');
  if (!runSeedGradle(webProject, stagingHome, jdkHome)) {
    fail('Website seed build failed — the cache seed needs one successful online build. Fix the error above (usually network) or rerun with --skip-seed.');
  }

  // Seed project (b): minimal Kotlin/AndroidX app (most common real-world deps).
  const ktProject = path.join(stagingRoot, 'seed-kotlin');
  fs.rmSync(ktProject, { recursive: true, force: true });
  writeSeedKotlinApp(ktProject, '8.9.1', targets.compileSdk);
  log('Seed build 2/2: Kotlin + AndroidX app...');
  if (!runSeedGradle(ktProject, stagingHome, jdkHome)) {
    fail('Kotlin seed build failed — see the error above, or rerun with --skip-seed.');
  }

  // Ship ONLY caches/modules-2 (portable content-addressed artifact store +
  // metadata). Locks/journals/version-private caches must never ship.
  const modules2 = path.join(stagingHome, 'caches', 'modules-2');
  if (!fs.existsSync(modules2)) fail('Seed builds did not produce caches/modules-2');
  const stripLocks = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stripLocks(full);
      else if (/\.lock$/i.test(e.name) || e.name === 'gc.properties') fs.unlinkSync(full);
    }
  };
  stripLocks(modules2);

  log('Copying pruned cache into the bundle (this can take a minute)...');
  fs.rmSync(SEED_DIR, { recursive: true, force: true });
  fs.cpSync(modules2, path.join(SEED_DIR, 'caches', 'modules-2'), { recursive: true });
  fs.writeFileSync(path.join(SEED_DIR, 'seed-version'),
    new Date().toISOString().slice(0, 10) + '\n');
  log(`Seed ready at ${SEED_DIR} (~${dirSizeMB(SEED_DIR)} MB)`);
}

function dirSizeMB(dir) {
  let total = 0;
  const walkSize = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walkSize(full);
      else {
        try { total += fs.statSync(full).size; } catch (_) {}
      }
    }
  };
  walkSize(dir);
  return Math.round(total / 1024 / 1024);
}

main().catch(err => {
  console.error('[prepare-bundles] FATAL:', err);
  process.exit(1);
});
