// Managed-Gradle toolchain resolver (Electron-free, like website-builder.js).
//
// Instead of injecting a Gradle wrapper into user projects (which pinned ONE
// Gradle version onto every project and broke anything older), we detect what
// each project actually needs and run a matching Gradle distribution directly:
//
//   1. detectProjectToolchain() - reads the project's own wrapper pin, or its
//      AGP version, and computes the "wanted" Gradle version.
//   2. resolveGradleDist()     - finds a compatible distribution among the
//      bundled ones (extras/gradle/<v>) and previously downloaded ones
//      (<userData>/gradle-dists/<v>). Same-major upgrades are allowed;
//      cross-major never (AGP <= 8.13 cannot run on Gradle 9).
//   3. downloadGradleDist()    - one-time download from services.gradle.org
//      when nothing compatible exists locally. Cached forever.
//   4. pickJdkForBuild()       - picks a JDK that can RUN that Gradle version
//      AND satisfies the AGP requirement (the bundled JDK 17 covers
//      Gradle 7.3 through 9.x and AGP 7.0 through 9.x).
//
// The build itself is spawned via
//   java -cp <dist>/lib/gradle-launcher-*.jar org.gradle.launcher.GradleMain
// (no wrapper, no cmd.exe quoting problems, real JVM pid for cancellation).

const path = require('path');
const fs = require('fs');
const https = require('https');
const { spawn } = require('child_process');

// ---------- Version helpers ----------

function parseVersion(str) {
  const m = String(str || '').match(/(\d+(?:\.\d+){0,3})/);
  if (!m) return null;
  return m[1].split('.').map((n) => parseInt(n, 10));
}

function compareVersions(a, b) {
  const va = Array.isArray(a) ? a : parseVersion(a);
  const vb = Array.isArray(b) ? b : parseVersion(b);
  if (!va || !vb) return 0;
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const x = va[i] || 0;
    const y = vb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function versionMajor(str) {
  const v = parseVersion(str);
  return v ? v[0] : null;
}

// ---------- Compatibility tables ----------
//
// AGP series ("major.minor") -> minimum compatible Gradle + minimum JDK for
// the plugin itself. Source: AGP release notes compatibility table.
const AGP_GRADLE_TABLE = {
  '7.0': { gradle: '7.0.2', jdk: 11 },
  '7.1': { gradle: '7.2', jdk: 11 },
  '7.2': { gradle: '7.3.3', jdk: 11 },
  '7.3': { gradle: '7.4', jdk: 11 },
  '7.4': { gradle: '7.5', jdk: 11 },
  '8.0': { gradle: '8.0', jdk: 17 },
  '8.1': { gradle: '8.0', jdk: 17 },
  '8.2': { gradle: '8.2', jdk: 17 },
  '8.3': { gradle: '8.4', jdk: 17 },
  '8.4': { gradle: '8.6', jdk: 17 },
  '8.5': { gradle: '8.7', jdk: 17 },
  '8.6': { gradle: '8.7', jdk: 17 },
  '8.7': { gradle: '8.9', jdk: 17 },
  '8.8': { gradle: '8.10.2', jdk: 17 },
  '8.9': { gradle: '8.11.1', jdk: 17 },
  '8.10': { gradle: '8.11.1', jdk: 17 },
  '8.11': { gradle: '8.13', jdk: 17 },
  '8.12': { gradle: '8.13', jdk: 17 },
  '8.13': { gradle: '8.13', jdk: 17 },
  '9.0': { gradle: '9.1', jdk: 17 },
};

// Gradle version -> range of JDK majors that can RUN it (launcher/daemon JVM).
// Ordered newest-first; the first entry whose `min` is <= the version wins.
const GRADLE_JDK_RANGES = [
  { min: '9.0', range: [17, 24] },
  { min: '8.14', range: [8, 24] },
  { min: '8.10', range: [8, 23] },
  { min: '8.8', range: [8, 22] },
  { min: '8.5', range: [8, 21] },
  { min: '8.3', range: [8, 20] },
  { min: '8.0', range: [8, 19] },
  { min: '7.6', range: [8, 19] },
  { min: '7.5', range: [8, 18] },
  { min: '7.3', range: [8, 17] },
  { min: '7.0', range: [8, 16] },
  { min: '0', range: [8, 15] },
];

const DEFAULT_GRADLE_VERSION = '8.11.1';

// Oldest toolchain we support. AGP < 7.0 needs Gradle 5/6 which cannot run on
// any JDK >= 17, so supporting it would mean bundling a second JDK. We fail
// fast with a clear hint instead.
const MIN_SUPPORTED_AGP_MAJOR = 7;

function jdkRangeForGradle(gradleVersion) {
  for (const entry of GRADLE_JDK_RANGES) {
    if (compareVersions(gradleVersion, entry.min) >= 0) return entry.range;
  }
  return [8, 15];
}

function agpSeriesInfo(agpVersion) {
  const v = parseVersion(agpVersion);
  if (!v) return null;
  const key = `${v[0]}.${v[1] || 0}`;
  if (AGP_GRADLE_TABLE[key]) return AGP_GRADLE_TABLE[key];
  // Unknown (newer) series: use the highest known entry for that major and
  // rely on the "Minimum supported Gradle version" auto-retry to correct us.
  let best = null;
  for (const [series, info] of Object.entries(AGP_GRADLE_TABLE)) {
    if (versionMajor(series) !== v[0]) continue;
    if (!best || compareVersions(info.gradle, best.gradle) > 0) best = info;
  }
  if (best) return best;
  // Unknown major beyond the table (e.g. AGP 10): treat like the newest row.
  return AGP_GRADLE_TABLE['9.0'];
}

// ---------- Project toolchain detection ----------

function readFileSafe(p) {
  try {
    return fs.readFileSync(p, 'utf-8');
  } catch (_) {
    return null;
  }
}

// Parse "gradle-8.7-bin.zip" / "gradle-8.7.2-all.zip" / rc/milestone suffixes
// out of a distributionUrl (any host, including mirrors).
function parseWrapperDistributionVersion(propsContent) {
  if (!propsContent) return null;
  const m = propsContent.match(/distributionUrl\s*=\s*(.+)/);
  if (!m) return null;
  const url = m[1].trim();
  const fm = url.match(/gradle-(\d+(?:\.\d+){0,3})(?:-(?:rc|milestone)-\d+)?-(?:bin|all)\.zip/i);
  return fm ? fm[1] : null;
}

const AGP_PLUGIN_ID_RE = /id\s*[("]*['"]com\.android\.(?:application|library)['"][)"]*\s+version\s+['"]([^'"]+)['"]/;
const AGP_CLASSPATH_RE = /classpath\s*[("]?['"]com\.android\.tools\.build:gradle:([^'")]+)['"][)]?/;

function agpFromBuildscript(content) {
  if (!content) return null;
  const p = content.match(AGP_PLUGIN_ID_RE);
  if (p) return p[1];
  const c = content.match(AGP_CLASSPATH_RE);
  if (c) return c[1];
  return null;
}

// gradle/libs.versions.toml: direct keys first, then [plugins] entries whose
// id is com.android.application/library with version.ref into [versions].
function agpFromVersionCatalog(content) {
  if (!content) return null;

  const versions = {};
  const versionsSection = content.match(/\[versions\]([\s\S]*?)(?:\n\[|$)/);
  if (versionsSection) {
    const re = /^\s*([A-Za-z0-9_-]+)\s*=\s*['"]([^'"]+)['"]/gm;
    let m;
    while ((m = re.exec(versionsSection[1])) !== null) versions[m[1]] = m[2];
  }

  for (const key of ['agp', 'androidGradlePlugin', 'android-gradle-plugin', 'agpVersion']) {
    if (versions[key]) return versions[key];
  }

  const pluginsSection = content.match(/\[plugins\]([\s\S]*?)(?:\n\[|$)/);
  if (pluginsSection) {
    const re = /id\s*=\s*['"]com\.android\.(?:application|library)['"][^\n]*/g;
    let m;
    while ((m = re.exec(pluginsSection[1])) !== null) {
      const line = m[0];
      const ref = line.match(/version\.ref\s*=\s*['"]([^'"]+)['"]/);
      if (ref && versions[ref[1]]) return versions[ref[1]];
      const direct = line.match(/version\s*=\s*['"]([^'"]+)['"]/);
      if (direct) return direct[1];
    }
  }
  return null;
}

// Returns { wrapperVersion, agpVersion, wantedGradle, source, tooOld }.
// source: 'wrapper' | 'agp' | 'default'. The wrapper (author intent) wins.
function detectProjectToolchain(projectDir) {
  const wrapperProps = readFileSafe(
    path.join(projectDir, 'gradle', 'wrapper', 'gradle-wrapper.properties')
  );
  const wrapperVersion = parseWrapperDistributionVersion(wrapperProps);

  let agpVersion = null;
  const candidates = [
    path.join(projectDir, 'settings.gradle.kts'),
    path.join(projectDir, 'settings.gradle'),
    path.join(projectDir, 'build.gradle.kts'),
    path.join(projectDir, 'build.gradle'),
  ];
  for (const file of candidates) {
    agpVersion = agpFromBuildscript(readFileSafe(file));
    if (agpVersion) break;
  }
  if (!agpVersion) {
    agpVersion = agpFromVersionCatalog(
      readFileSafe(path.join(projectDir, 'gradle', 'libs.versions.toml'))
    );
  }
  if (!agpVersion) {
    for (const file of [
      path.join(projectDir, 'app', 'build.gradle.kts'),
      path.join(projectDir, 'app', 'build.gradle'),
    ]) {
      agpVersion = agpFromBuildscript(readFileSafe(file));
      if (agpVersion) break;
    }
  }

  const tooOld =
    (agpVersion && versionMajor(agpVersion) < MIN_SUPPORTED_AGP_MAJOR) ||
    (wrapperVersion && versionMajor(wrapperVersion) < 7);

  let wantedGradle;
  let source;
  if (wrapperVersion) {
    wantedGradle = wrapperVersion;
    source = 'wrapper';
  } else if (agpVersion) {
    const info = agpSeriesInfo(agpVersion);
    wantedGradle = info ? info.gradle : DEFAULT_GRADLE_VERSION;
    source = 'agp';
  } else {
    wantedGradle = DEFAULT_GRADLE_VERSION;
    source = 'default';
  }

  return { wrapperVersion, agpVersion, wantedGradle, source, tooOld };
}

// ---------- Distribution resolution ----------

function listDistDirs(root) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!parseVersion(entry.name)) continue;
    const distDir = path.join(root, entry.name);
    if (fs.existsSync(path.join(distDir, 'bin', 'gradle.bat')) ||
        fs.existsSync(path.join(distDir, 'bin', 'gradle'))) {
      out.push({ version: entry.name, distDir });
    }
  }
  return out;
}

// Policy: highest local candidate with the SAME MAJOR as wanted AND >= wanted.
// Same-major upgrades are safe (AGP declares only a minimum Gradle); a major
// jump is not (AGP <= 8.13 breaks on Gradle 9). Returns null when nothing
// local qualifies (caller then downloads exactly the wanted version).
function resolveGradleDist(wantedGradle, { bundledRoot, cacheRoot }) {
  const wantedMajor = versionMajor(wantedGradle);
  const all = [...listDistDirs(bundledRoot), ...listDistDirs(cacheRoot)];
  let best = null;
  for (const cand of all) {
    if (versionMajor(cand.version) !== wantedMajor) continue;
    if (compareVersions(cand.version, wantedGradle) < 0) continue;
    if (!best || compareVersions(cand.version, best.version) > 0) best = cand;
  }
  return best;
}

function gradleDistUrl(version) {
  return `https://services.gradle.org/distributions/gradle-${version}-bin.zip`;
}

function httpDownload(url, destFile, { onProgress, shouldCancel, redirectsLeft = 5 }) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'apk-exporter' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        return resolve(httpDownload(res.headers.location, destFile, {
          onProgress, shouldCancel, redirectsLeft: redirectsLeft - 1,
        }));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let received = 0;
      const file = fs.createWriteStream(destFile);
      res.on('data', (chunk) => {
        received += chunk.length;
        if (shouldCancel && shouldCancel()) {
          req.destroy(new Error('cancelled'));
          return;
        }
        if (onProgress) onProgress({ received, total });
      });
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(destFile)));
      res.on('error', reject);
      file.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error('Connection timed out')));
    req.on('error', reject);
  });
}

function expandZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(destDir, { recursive: true });
    const child = spawn('powershell.exe', [
      '-NoProfile', '-Command',
      `Expand-Archive -LiteralPath "${zipPath}" -DestinationPath "${destDir}" -Force`,
    ], { windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Expand-Archive failed (${code}): ${err.slice(0, 300)}`));
    });
  });
}

// Download gradle-<version>-bin.zip into cacheRoot/<version>/ (one-time; the
// folder persists forever). Download goes to a .part file first so an
// interrupted download never leaves a half-registered dist behind.
async function downloadGradleDist(version, cacheRoot, { onProgress, shouldCancel } = {}) {
  const finalDir = path.join(cacheRoot, version);
  if (fs.existsSync(path.join(finalDir, 'bin', 'gradle.bat'))) {
    return { version, distDir: finalDir, downloaded: false };
  }

  fs.mkdirSync(cacheRoot, { recursive: true });
  // Temp name keeps interrupted downloads from being mistaken for a finished
  // dist; must end in .zip because Expand-Archive rejects other extensions.
  const partFile = path.join(cacheRoot, `.part-gradle-${version}.zip`);
  const tmpExtract = path.join(cacheRoot, `.extract-${version}`);
  try {
    await httpDownload(gradleDistUrl(version), partFile, { onProgress, shouldCancel });
    if (shouldCancel && shouldCancel()) throw new Error('cancelled');

    fs.rmSync(tmpExtract, { recursive: true, force: true });
    await expandZip(partFile, tmpExtract);

    // The zip contains a single "gradle-<version>" folder; promote it.
    const nested = fs.readdirSync(tmpExtract).find((e) =>
      fs.existsSync(path.join(tmpExtract, e, 'bin'))
    );
    if (!nested) throw new Error('Downloaded archive did not contain a Gradle distribution.');
    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(path.join(tmpExtract, nested), finalDir);

    if (!fs.existsSync(path.join(finalDir, 'bin', 'gradle.bat'))) {
      throw new Error('Extracted distribution is missing bin/gradle.bat.');
    }
    return { version, distDir: finalDir, downloaded: true };
  } finally {
    fs.rmSync(tmpExtract, { recursive: true, force: true });
    try { fs.unlinkSync(partFile); } catch (_) {}
  }
}

// Locate the launcher jar inside a distribution. Every Gradle 7/8/9
// distribution ships lib/gradle-launcher-<version>.jar (what bin/gradle.bat
// itself puts on the classpath).
function findLauncherJar(distDir) {
  const libDir = path.join(distDir, 'lib');
  let entries;
  try {
    entries = fs.readdirSync(libDir);
  } catch (_) {
    return null;
  }
  const jar = entries.find((e) => /^gradle-launcher-.*\.jar$/.test(e)) ||
    entries.find((e) => /^gradle-cli-.*\.jar$/.test(e));
  return jar ? path.join(libDir, jar) : null;
}

// ---------- JDK selection ----------

// candidates: [{ home, major, source }] in priority order (manual first, then
// bundled 17, then system scans). Returns the first candidate whose major is
// inside [max(minJdkForAgp, minJdkForGradle), maxJdkForGradle], or null.
function pickJdkForBuild(gradleVersion, agpVersion, candidates) {
  const [gradleMin, gradleMax] = jdkRangeForGradle(gradleVersion);
  const agpInfo = agpVersion ? agpSeriesInfo(agpVersion) : null;
  const min = Math.max(gradleMin, agpInfo ? agpInfo.jdk : 0);
  for (const cand of candidates || []) {
    if (cand.major >= min && cand.major <= gradleMax) {
      return { ...cand, requiredRange: [min, gradleMax] };
    }
  }
  return { none: true, requiredRange: [min, gradleMax] };
}

// ---------- Seeded persistent GRADLE_USER_HOME ----------

// One-time merge of the shipped dependency cache (extras/gradle-home-seed)
// into the persistent gradle home. Only caches/modules-2 (content-addressed
// artifact store + metadata) is shipped/merged — locks, journals and
// version-private caches are never part of the seed. Existing files are
// never overwritten so a user's newer cache entries always win.
async function ensureSeededGradleHome(gradleHome, seedDir, onLog) {
  fs.mkdirSync(gradleHome, { recursive: true });

  const seedCaches = path.join(seedDir, 'caches');
  if (!fs.existsSync(seedCaches)) return { seeded: false, reason: 'no-seed' };

  const versionFile = path.join(seedDir, 'seed-version');
  const seedVersion = readFileSafe(versionFile) ? readFileSafe(versionFile).trim() : '1';
  const marker = path.join(gradleHome, '.seed-version');
  const current = readFileSafe(marker);
  if (current && current.trim() === seedVersion) return { seeded: false, reason: 'already' };

  if (onLog) onLog('[apk-exporter] Preparing offline dependency cache (one-time copy, may take a minute)...\n');
  await fs.promises.cp(seedCaches, path.join(gradleHome, 'caches'), {
    recursive: true,
    force: false,
    errorOnExist: false,
  });
  fs.writeFileSync(marker, seedVersion);
  if (onLog) onLog('[apk-exporter] Offline dependency cache ready.\n');
  return { seeded: true };
}

module.exports = {
  AGP_GRADLE_TABLE,
  GRADLE_JDK_RANGES,
  DEFAULT_GRADLE_VERSION,
  MIN_SUPPORTED_AGP_MAJOR,
  parseVersion,
  compareVersions,
  versionMajor,
  jdkRangeForGradle,
  agpSeriesInfo,
  parseWrapperDistributionVersion,
  detectProjectToolchain,
  listDistDirs,
  resolveGradleDist,
  gradleDistUrl,
  downloadGradleDist,
  findLauncherJar,
  pickJdkForBuild,
  ensureSeededGradleHome,
};
