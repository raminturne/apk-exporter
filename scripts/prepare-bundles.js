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
const CACHE_DIR = path.join(os.homedir(), '.cache', 'apk-exporter-bundles');

const IS_WIN = process.platform === 'win32';
const IS_CLEAN = process.argv.includes('--clean');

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

function adoptiumJdk21Url() {
  return 'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse?project=jdk';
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
  'build-tools;34.0.0',
  'build-tools;35.0.0',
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

async function main() {
  if (fs.existsSync(path.join(JDK_DIR, 'bin', IS_WIN ? 'java.exe' : 'java'))) {
    log('JDK already present at', JDK_DIR);
  } else {
    step(1, 'JDK 21 (Temurin)');
    const zipPath = path.join(CACHE_DIR, 'jdk21.zip');
    await download(adoptiumJdk21Url(), zipPath, 'JDK 21');
    extract(zipPath, JDK_DIR);

    const entries = fs.readdirSync(JDK_DIR);
    const nested = entries.find(e =>
      e.startsWith('jdk-') && fs.statSync(path.join(JDK_DIR, e)).isDirectory()
    );
    if (nested && entries.length === 1) {
      const nestedPath = path.join(JDK_DIR, nested);
      log(`Promoting nested JDK folder "${nested}" -> ${JDK_DIR}`);
      for (const f of fs.readdirSync(nestedPath)) {
        fs.renameSync(path.join(nestedPath, f), path.join(JDK_DIR, f));
      }
      fs.rmdirSync(nestedPath);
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
    fs.existsSync(path.join(SDK_DIR, 'build-tools', '34.0.0'));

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
        fs.rmSync(cmdsLatest, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(cmdsLatest), { recursive: true });
        fs.renameSync(found, cmdsLatest);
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

  console.log('');
  log('Bundles ready:');
  console.log('  JDK:', JDK_DIR);
  console.log('  SDK:', SDK_DIR);
  log('Next: npm run dist');
}

main().catch(err => {
  console.error('[prepare-bundles] FATAL:', err);
  process.exit(1);
});
