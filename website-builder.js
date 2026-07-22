// Pure (Electron-free) helpers for the "Website -> APK" flow.
//
// This module wraps a folder of static web files (HTML/CSS/JS) into a minimal
// Android WebView project. It deliberately avoids requiring 'electron' so it can
// be unit-tested / driven directly by Node.
//
// Safety model: the original website folder is NEVER modified — we only read
// from it. The scratch build dir is the caller's responsibility (see main.js),
// which keeps this module free of app-specific paths.

const path = require('path');
const fs = require('fs');

// AGP version pinned for the generated project. The managed-Gradle resolver
// (gradle-manager.js) maps AGP 8.9.x to Gradle 8.11.1 — the distribution
// bundled inside the installer — and the shipped dependency-cache seed is
// built from this exact project shape, so website builds are fully offline.
// No wrapper is generated; the build runs through the managed distribution.
const WEBSITE_AGP_VERSION = '8.9.1';

function timestampSlug(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

function sanitizeSegment(str) {
  let s = String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) s = 'app';
  if (/^[0-9]/.test(s)) s = `a${s}`;
  return s;
}

function suggestPackage(name) {
  return `com.apkexporter.${sanitizeSegment(name)}`;
}

function isValidPackage(pkg) {
  return /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(pkg || '');
}

function xmlEscape(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c])
  );
}

// Pick the newest installed platform + build-tools so the generated project
// targets whatever the resolved SDK actually contains. Falls back to 35.
function detectSdkTargets(sdkHome) {
  const fallback = { compileSdk: 35, buildTools: '35.0.0' };
  if (!sdkHome) return fallback;

  let compileSdk = 0;
  try {
    for (const entry of fs.readdirSync(path.join(sdkHome, 'platforms'))) {
      const m = entry.match(/^android-(\d+)$/);
      if (m) compileSdk = Math.max(compileSdk, parseInt(m[1], 10));
    }
  } catch (_) {}

  let buildTools = null;
  try {
    const versions = fs.readdirSync(path.join(sdkHome, 'build-tools'))
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (versions.length) buildTools = versions[versions.length - 1];
  } catch (_) {}

  return {
    compileSdk: compileSdk || fallback.compileSdk,
    buildTools: buildTools || fallback.buildTools,
  };
}

// Locate the entry HTML inside a folder. Prefer index.html; prefer the
// shallowest match. Returns a POSIX-style path relative to `root`, or null.
function findEntryHtml(root) {
  const matches = [];
  const walkHtml = (dir, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walkHtml(path.join(dir, entry.name), relPath);
      } else if (/\.html?$/i.test(entry.name)) {
        matches.push(relPath);
      }
    }
  };
  walkHtml(root, '');
  if (!matches.length) return null;

  const depth = (p) => p.split('/').length;
  matches.sort((a, b) => {
    const ai = /(^|\/)index\.html?$/i.test(a) ? 0 : 1;
    const bi = /(^|\/)index\.html?$/i.test(b) ? 0 : 1;
    if (ai !== bi) return ai - bi;
    return depth(a) - depth(b);
  });
  return matches[0];
}

// Common static-site / framework build output folder names, in priority order.
// These are the subfolders we will look inside when a user picks a "project"
// folder that is actually a framework source tree (Next.js, Vite, etc.) and
// we want to use its already-built output.
const STATIC_OUTPUT_CANDIDATES = [
  'out',        // Next.js `output: 'export'`
  'dist',       // Vite, Vue CLI, most bundlers
  'build',      // CRA, others
  'public',     // fallback static folder
  '_site',      // Eleventy
  'www',        // Ionic / Cordova
  'docs',       // some docs frameworks
];

// Return the first subfolder of `root` whose name matches a known static
// output candidate AND contains an index.html. Null if none found.
function findStaticOutputDir(root) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return null;
  }
  const names = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name.toLowerCase()));
  for (const cand of STATIC_OUTPUT_CANDIDATES) {
    if (names.has(cand)) {
      const candidateDir = path.join(root, cand);
      if (findEntryHtml(candidateDir)) return cand;
    }
  }
  return null;
}

// Inspect a folder the user picked for the Website → APK flow. Returns:
//   - mode: 'static-folder' | 'framework-project' | 'empty'
//   - suggestedSiteDir: where the actual HTML lives (root or detected subfolder)
//   - framework: detected framework name (or null)
//   - buildable: whether a `package.json` with a `build` script exists
//   - outputDirs: list of detected static-output subfolders (even if no HTML inside)
//   - pkgScripts: build/start scripts (if any)
function inspectWebsiteFolder(root) {
  const result = {
    mode: 'empty',
    suggestedSiteDir: root,
    framework: null,
    buildable: false,
    outputDirs: [],
    pkgScripts: null,
    entry: null,
  };

  // 1) Direct static folder (has index.html in root)?
  const rootEntry = findEntryHtml(root);
  if (rootEntry) {
    result.mode = 'static-folder';
    result.suggestedSiteDir = root;
    result.entry = rootEntry;
    return result;
  }

  // 2) Look at known static-output subfolders.
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return result;
  }
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  for (const cand of STATIC_OUTPUT_CANDIDATES) {
    if (dirs.includes(cand)) {
      const candidateDir = path.join(root, cand);
      const entry = findEntryHtml(candidateDir);
      result.outputDirs.push({ name: cand, hasEntry: !!entry });
      if (!result.suggestedSiteDir || result.suggestedSiteDir === root) {
        if (entry) {
          result.mode = 'framework-project';
          result.suggestedSiteDir = candidateDir;
          result.entry = entry;
        }
      }
    }
  }
  if (result.entry) return result;

  // 3) Read package.json (if present) to identify the framework + build script.
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.next) result.framework = 'Next.js';
      else if (deps.vite) result.framework = 'Vite';
      else if (deps['@angular/core']) result.framework = 'Angular';
      else if (deps.nuxt) result.framework = 'Nuxt';
      else if (deps.vue) result.framework = 'Vue';
      else if (deps.react) result.framework = 'React';
      else if (deps.svelte) result.framework = 'Svelte';
      else if (deps.astro) result.framework = 'Astro';
      result.buildable = !!pkg.scripts && typeof pkg.scripts.build === 'string';
      result.pkgScripts = pkg.scripts || null;
      if (result.buildable) result.mode = 'framework-project';
    } catch (_) {}
  }

  return result;
}

// Copy a user-supplied launcher icon into the standard mipmap density buckets
// so every launcher/device resolves it. Returns the manifest icon attribute
// (empty string when no valid icon was provided → app uses the default icon).
function installLauncherIcon(mainDir, iconPath) {
  if (!iconPath || !fs.existsSync(iconPath)) return '';
  const ext = /\.jpe?g$/i.test(iconPath) ? 'jpg' : 'png';
  for (const bucket of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']) {
    const dir = path.join(mainDir, 'res', bucket);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(iconPath, path.join(dir, `ic_launcher.${ext}`));
  }
  return '\n        android:icon="@mipmap/ic_launcher"';
}

// ============================================================================
//  Asset-path rewriter
//
//  Static-site exports (Next.js, Vite, CRA, etc.) reference assets with
//  absolute paths like "/_next/static/css/foo.css" or "/logo.png". When the
//  generated APK loads index.html from file:///android_asset/www/, the WebView
//  resolves "/foo" against "file:///" (the filesystem root), so EVERY asset
//  404s and the page renders as unstyled inline text.
//
//  This walker rewrites every "/..." reference inside HTML/CSS/JS files to a
//  relative path that the WebView can resolve correctly. It only rewrites
//  paths whose rewritten target actually exists on disk — if we can't verify
//  the file is present, we leave the path alone so we never silently break
//  something we don't know about. External URLs (http/https/data/mailto/etc.)
//  are always left untouched.
// ============================================================================

const SKIP_SCHEMES = /^(?:https?:|data:|mailto:|tel:|javascript:|intent:|blob:|#|\/\/)/i;

function isExternalOrAnchor(p) {
  if (!p) return true;
  if (SKIP_SCHEMES.test(p)) return true;
  return false;
}

function fileExistsCaseInsensitive(absPath) {
  const dir = path.dirname(absPath);
  const base = path.basename(absPath);
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return false;
  }
  const lower = base.toLowerCase();
  return entries.some((e) => e.toLowerCase() === lower);
}

// Walk every regular file under `dir` whose extension matches `exts`.
function walkFiles(dir, exts, out) {
  out = out || [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (entry.isFile() && exts.includes(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

// Per-file rewriters. Each takes the file content, the file's directory AND
// the assets/www root (the site root). Absolute "/foo" paths in the original
// site resolve against the site root, not the file's directory, so we
// resolve them against `siteRoot` and then compute the path *relative* to
// `fileDir` for the rewritten URL.

// Verify a "/foo" path exists somewhere inside siteRoot. `absPath` is the
// candidate absolute path on disk.
function verifySiteAsset(siteRoot, absPath) {
  // Strip query / hash so we test the filesystem path.
  const clean = absPath.split('?')[0].split('#')[0];
  return fileExistsCaseInsensitive(path.join(siteRoot, clean));
}

// Convert "/foo" to a path relative to `fileDir`, where "/foo" is resolved
// against `siteRoot`.
function rewriteAbs(p, siteRoot, fileDir) {
  const absTarget = path.join(siteRoot, p);
  let rel = path.relative(fileDir, absTarget).replace(/\\/g, '/');
  if (!rel) return '';
  if (!rel.startsWith('.') && !rel.startsWith('/')) rel = './' + rel;
  return rel;
}

function rewriteHtml(content, fileDir, siteRoot) {
  const unresolved = [];
  let rewrites = 0;

  // Strip <base href="..."> first — it changes the base URL for every
  // relative reference and is the #1 silent killer for file:// origins.
  content = content.replace(/<base\b[^>]*\/?>(?:<\/base>)?/gi, '');

  const attrs = [
    'href', 'src', 'action', 'poster', 'data-src', 'data-href',
    'srcset', 'formaction', 'longdesc', 'usemap',
  ];
  for (const attr of attrs) {
    const re = new RegExp(`\\b${attr}\\s*=\\s*"([^"]*)"`, 'gi');
    content = content.replace(re, (m, val) => {
      if (isExternalOrAnchor(val)) return m;
      if (val.startsWith('/')) {
        if (verifySiteAsset(siteRoot, val)) {
          rewrites++;
          return `${attr}="${rewriteAbs(val, siteRoot, fileDir)}"`;
        }
        unresolved.push(val);
      }
      return m;
    });
    const reS = new RegExp(`\\b${attr}\\s*=\\s*'([^']*)'`, 'gi');
    content = content.replace(reS, (m, val) => {
      if (isExternalOrAnchor(val)) return m;
      if (val.startsWith('/')) {
        if (verifySiteAsset(siteRoot, val)) {
          rewrites++;
          return `${attr}='${rewriteAbs(val, siteRoot, fileDir)}'`;
        }
        unresolved.push(val);
      }
      return m;
    });
  }

  // <meta http-equiv="refresh" content="0; url=/foo">
  content = content.replace(
    /(<meta\s+http-equiv\s*=\s*["']refresh["']\s+content\s*=\s*["'][^"']*?url\s*=\s*)([^"']+)(["'])/gi,
    (m, pre, val, post) => {
      if (isExternalOrAnchor(val) || !val.startsWith('/')) return m;
      if (verifySiteAsset(siteRoot, val)) {
        rewrites++;
        return `${pre}${rewriteAbs(val, siteRoot, fileDir)}${post}`;
      }
      unresolved.push(val);
      return m;
    }
  );

  // srcset: "foo.png 1x, bar.png 2x"
  content = content.replace(
    /\bsrcset\s*=\s*"([^"]+)"/gi,
    (m, val) => {
      const parts = val.split(',').map((p) => p.trim());
      let touched = false;
      const rewritten = parts.map((part) => {
        const tokens = part.split(/\s+/);
        if (tokens.length === 0) return part;
        const url = tokens[0];
        if (!url || isExternalOrAnchor(url) || !url.startsWith('/')) return part;
        if (verifySiteAsset(siteRoot, url)) {
          touched = true;
          tokens[0] = rewriteAbs(url, siteRoot, fileDir);
          return tokens.join(' ');
        }
        unresolved.push(url);
        return part;
      });
      if (touched) {
        rewrites++;
        return `srcset="${rewritten.join(', ')}"`;
      }
      return m;
    }
  );

  return { content, rewrites, unresolved };
}

function rewriteCss(content, fileDir, siteRoot) {
  const unresolved = [];
  let rewrites = 0;
  // url(/foo) url('/foo') url("/foo")
  content = content.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (m, q, val) => {
    if (isExternalOrAnchor(val) || !val.startsWith('/')) return m;
    if (verifySiteAsset(siteRoot, val)) {
      rewrites++;
      return `url(${q}${rewriteAbs(val, siteRoot, fileDir)}${q})`;
    }
    unresolved.push(val);
    return m;
  });
  // @import "/foo";
  content = content.replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, val) => {
    if (isExternalOrAnchor(val) || !val.startsWith('/')) return m;
    if (verifySiteAsset(siteRoot, val)) {
      rewrites++;
      return `@import ${q}${rewriteAbs(val, siteRoot, fileDir)}${q}`;
    }
    unresolved.push(val);
    return m;
  });
  return { content, rewrites, unresolved };
}

function rewriteJs(content, fileDir, siteRoot) {
  const unresolved = [];
  let rewrites = 0;

  // Be conservative in JS: only rewrite absolute paths that appear in clearly
  // string-literal contexts AND look like asset paths. Identifiers, comments,
  // regex literals etc. are left alone.
  const STRING_RE = /(["'`])((?:\\.|(?!\1).)*)\1/g;
  content = content.replace(STRING_RE, (m, q, val) => {
    if (!val.startsWith('/')) return m;
    if (isExternalOrAnchor(val)) return m;
    const looksLikeAsset =
      /\.[a-z0-9]{1,6}(?:\?|#|$)/i.test(val) || // has .ext
      /^\/_(?:next|nuxt|static|assets|dist|build)/i.test(val) ||
      /^\/(?:logo|public|static|assets|images?|img|fonts?|media|videos?|css|js|chunks?|webpack-runtime|polyfills?)\//i.test(val);
    if (!looksLikeAsset) return m;
    if (verifySiteAsset(siteRoot, val)) {
      rewrites++;
      return `${q}${rewriteAbs(val, siteRoot, fileDir)}${q}`;
    }
    unresolved.push(val);
    return m;
  });

  // new URL("/foo", ...) — base URL stays the same, just rewrite the path.
  content = content.replace(
    /new\s+URL\(\s*(['"`])([^'"`]+)\1/g,
    (m, q, val) => {
      if (!val.startsWith('/') || isExternalOrAnchor(val)) return m;
      if (verifySiteAsset(siteRoot, val)) {
        rewrites++;
        return `new URL(${q}${rewriteAbs(val, siteRoot, fileDir)}${q}`;
      }
      unresolved.push(val);
      return m;
    }
  );

  return { content, rewrites, unresolved };
}

// Public entry: walk the entire `wwwDir` (assets root) and rewrite every
// HTML/CSS/JS file in place. `onWarn` is called with a short message for any
// "/foo" reference we couldn't verify. Returns a summary { rewrites, files, unresolved }.
function rewriteAssetPaths(wwwDir, onWarn) {
  const summary = { rewrites: 0, files: 0, unresolved: [] };
  const htmlFiles = walkFiles(wwwDir, ['.html', '.htm']);
  const cssFiles = walkFiles(wwwDir, ['.css']);
  const jsFiles = walkFiles(wwwDir, ['.js', '.mjs']);

  const process = (files, rewriter, kind) => {
    for (const file of files) {
      const orig = fs.readFileSync(file, 'utf-8');
      const rel = path.relative(wwwDir, file).replace(/\\/g, '/');
      const dir = path.dirname(file);
      const { content, rewrites, unresolved } = rewriter(orig, dir, wwwDir);
      if (content !== orig) {
        fs.writeFileSync(file, content);
        summary.files++;
        summary.rewrites += rewrites;
      }
      for (const u of unresolved) {
        summary.unresolved.push(`${rel}: ${u}`);
        if (onWarn) onWarn(`[rewriter] ${rel}: could not verify ${u} on disk; left unchanged`);
      }
    }
  };

  process(htmlFiles, rewriteHtml, 'html');
  process(cssFiles, rewriteCss, 'css');
  process(jsFiles, rewriteJs, 'js');
  return summary;
}

// Write a complete, self-contained Android WebView project into workDir.
// `iconPath` is optional — a PNG/JPG used as the launcher icon.
// `onWarn` is an optional callback (msg) for rewriter warnings.
// Returns { entry } — the POSIX path (relative to assets/www) that gets loaded.
function generateWebsiteProject(websiteDir, workDir, appName, packageName, targets, iconPath, onWarn) {
  // Start from a clean scratch dir so stale files never leak between builds.
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const mainDir = path.join(workDir, 'app', 'src', 'main');
  const assetsDir = path.join(mainDir, 'assets', 'www');
  const javaDir = path.join(mainDir, 'java', ...packageName.split('.'));
  const resValuesDir = path.join(mainDir, 'res', 'values');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(javaDir, { recursive: true });
  fs.mkdirSync(resValuesDir, { recursive: true });

  // Copy the website content into assets (original folder is untouched).
  fs.cpSync(websiteDir, assetsDir, { recursive: true });

  // Rewrite absolute "/foo" asset paths to relative paths so they resolve
  // correctly when index.html is loaded from file:///android_asset/www/.
  // Only paths whose target file actually exists on disk get rewritten; the
  // rest are left alone and reported via onWarn.
  const rewriteSummary = rewriteAssetPaths(assetsDir, onWarn);
  if (onWarn && rewriteSummary.rewrites > 0) {
    onWarn(`[rewriter] rewrote ${rewriteSummary.rewrites} absolute path(s) across ${rewriteSummary.files} file(s)`);
  }

  const entry = findEntryHtml(assetsDir) || 'index.html';

  // --- settings.gradle ---
  fs.writeFileSync(path.join(workDir, 'settings.gradle'),
    'pluginManagement {\n' +
    '    repositories {\n' +
    '        google()\n' +
    '        mavenCentral()\n' +
    '        gradlePluginPortal()\n' +
    '    }\n' +
    '}\n' +
    'dependencyResolutionManagement {\n' +
    '    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)\n' +
    '    repositories {\n' +
    '        google()\n' +
    '        mavenCentral()\n' +
    '    }\n' +
    '}\n' +
    `rootProject.name = '${sanitizeSegment(appName)}'\n` +
    "include ':app'\n"
  );

  // --- root build.gradle ---
  fs.writeFileSync(path.join(workDir, 'build.gradle'),
    'plugins {\n' +
    `    id 'com.android.application' version '${WEBSITE_AGP_VERSION}' apply false\n` +
    '}\n'
  );

  // --- gradle.properties ---
  fs.writeFileSync(path.join(workDir, 'gradle.properties'),
    'org.gradle.jvmargs=-Xmx2048m\n' +
    'android.useAndroidX=true\n' +
    'android.nonTransitiveRClass=true\n'
  );

  // --- app/build.gradle ---
  fs.writeFileSync(path.join(workDir, 'app', 'build.gradle'),
    'plugins {\n' +
    "    id 'com.android.application'\n" +
    '}\n\n' +
    'android {\n' +
    `    namespace '${packageName}'\n` +
    `    compileSdk ${targets.compileSdk}\n` +
    `    buildToolsVersion '${targets.buildTools}'\n\n` +
    '    defaultConfig {\n' +
    `        applicationId '${packageName}'\n` +
    '        minSdk 24\n' +
    `        targetSdk ${targets.compileSdk}\n` +
    '        versionCode 1\n' +
    "        versionName '1.0'\n" +
    '    }\n\n' +
    '    signingConfigs {\n' +
    '        debug {\n' +
    "            storeFile file('../debug.keystore')\n" +
    "            storePassword 'android'\n" +
    "            keyAlias 'androiddebugkey'\n" +
    "            keyPassword 'android'\n" +
    '        }\n' +
    '    }\n\n' +
    '    buildTypes {\n' +
    '        release {\n' +
    '            minifyEnabled false\n' +
    '            signingConfig signingConfigs.debug\n' +
    '        }\n' +
    '    }\n\n' +
    '    compileOptions {\n' +
    '        sourceCompatibility JavaVersion.VERSION_17\n' +
    '        targetCompatibility JavaVersion.VERSION_17\n' +
    '    }\n' +
    '}\n'
  );

  // Install the user-supplied launcher icon (if any) and get the manifest
  // attribute fragment to splice into <application>. Empty string = use default.
  const iconAttr = installLauncherIcon(mainDir, iconPath);

  // --- AndroidManifest.xml ---
  fs.writeFileSync(path.join(mainDir, 'AndroidManifest.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n' +
    '    <uses-permission android:name="android.permission.INTERNET" />\n\n' +
    '    <application\n' +
    '        android:label="@string/app_name"' +
    iconAttr + '\n' +
    '        android:usesCleartextTraffic="true"\n' +
    '        android:hardwareAccelerated="true"\n' +
    '        android:largeHeap="true"\n' +
    '        android:theme="@android:style/Theme.DeviceDefault.NoActionBar">\n' +
    '        <activity\n' +
    '            android:name=".MainActivity"\n' +
    '            android:exported="true">\n' +
    '            <intent-filter>\n' +
    '                <action android:name="android.intent.action.MAIN" />\n' +
    '                <category android:name="android.intent.category.LAUNCHER" />\n' +
    '            </intent-filter>\n' +
    '        </activity>\n' +
    '    </application>\n' +
    '</manifest>\n'
  );

  // --- strings.xml ---
  fs.writeFileSync(path.join(resValuesDir, 'strings.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<resources>\n' +
    `    <string name="app_name">${xmlEscape(appName)}</string>\n` +
    '</resources>\n'
  );

  // --- MainActivity.java (plain Activity + WebView, no AndroidX needed) ---
  fs.writeFileSync(path.join(javaDir, 'MainActivity.java'),
    `package ${packageName};\n\n` +
    'import android.app.Activity;\n' +
    'import android.content.Intent;\n' +
    'import android.net.Uri;\n' +
    'import android.os.Bundle;\n' +
    'import android.view.KeyEvent;\n' +
    'import android.webkit.WebChromeClient;\n' +
    'import android.webkit.WebSettings;\n' +
    'import android.webkit.WebView;\n' +
    'import android.webkit.WebViewClient;\n\n' +
    'public class MainActivity extends Activity {\n' +
    '    private WebView webView;\n\n' +
    '    @Override\n' +
    '    protected void onCreate(Bundle savedInstanceState) {\n' +
    '        super.onCreate(savedInstanceState);\n' +
    '        webView = new WebView(this);\n' +
    '        WebSettings settings = webView.getSettings();\n' +
    '        settings.setJavaScriptEnabled(true);\n' +
    '        settings.setDomStorageEnabled(true);\n' +
    '        settings.setAllowFileAccess(true);\n' +
    '        settings.setAllowContentAccess(true);\n' +
    '        // file:// origin can resolve other file:// URLs (CSS/JS/images).\n' +
    '        settings.setAllowFileAccessFromFileURLs(true);\n' +
    '        // Same-origin XHR/fetch from file:// (needed for SPA routing + APIs).\n' +
    '        settings.setAllowUniversalAccessFromFileURLs(true);\n' +
    '        // Allow <video autoplay muted playsInline> without user gesture.\n' +
    '        settings.setMediaPlaybackRequiresUserGesture(false);\n' +
    '        settings.setUseWideViewPort(true);\n' +
    '        settings.setLoadWithOverviewMode(true);\n' +
    '        settings.setCacheMode(WebSettings.LOAD_DEFAULT);\n' +
    '        // WebChromeClient enables <video> fullscreen + console.log + alerts.\n' +
    '        webView.setWebChromeClient(new WebChromeClient());\n' +
    '        // WebViewClient with URL override so external links (http/https,\n' +
    '        // intent://, tg://, mailto:, tel:) open in the system browser\n' +
    '        // instead of being rendered by the WebView.\n' +
    '        webView.setWebViewClient(new WebViewClient() {\n' +
    '            @Override\n' +
    '            public boolean shouldOverrideUrlLoading(WebView view, String url) {\n' +
    '                if (url == null) return false;\n' +
    '                if (url.startsWith("file://")) {\n' +
    '                    // A link to a folder (e.g. .../www/promptpad) must load\n' +
    '                    // that folder\'s index.html, exactly as a web server\n' +
    '                    // serves a directory. Loading the full index.html URL\n' +
    '                    // also keeps the folder\'s own relative asset paths\n' +
    '                    // resolving correctly.\n' +
    '                    String indexUrl = resolveAssetIndex(url);\n' +
    '                    if (indexUrl != null) {\n' +
    '                        view.loadUrl(indexUrl);\n' +
    '                        return true;\n' +
    '                    }\n' +
    '                    return false;\n' +
    '                }\n' +
    '                if (url.startsWith("http://") || url.startsWith("https://")\n' +
    '                        || url.startsWith("intent://") || url.startsWith("tg://")\n' +
    '                        || url.startsWith("mailto:") || url.startsWith("tel:")\n' +
    '                        || url.startsWith("market://")) {\n' +
    '                    try {\n' +
    '                        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));\n' +
    '                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);\n' +
    '                        startActivity(intent);\n' +
    '                    } catch (Exception ignored) {}\n' +
    '                    return true;\n' +
    '                }\n' +
    '                return false;\n' +
    '            }\n' +
    '        });\n' +
    '        // Enable WebView remote debugging when running debug builds, so\n' +
    '        // chrome://inspect can show console + network failures.\n' +
    '        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {\n' +
    '            WebView.setWebContentsDebuggingEnabled(true);\n' +
    '        }\n' +
    '        setContentView(webView);\n' +
    '        if (savedInstanceState == null) {\n' +
    `            webView.loadUrl("file:///android_asset/www/${entry}");\n` +
    '        }\n' +
    '    }\n\n' +
    '    // Map a folder URL under assets to its index.html. Returns null when\n' +
    '    // `url` is not a folder that contains an index.html, so the WebView\n' +
    '    // loads the URL unchanged. This is what lets links like "promptpad/"\n' +
    '    // work the same way they do on a real web server.\n' +
    '    private String resolveAssetIndex(String url) {\n' +
    '        int marker = url.indexOf("/android_asset/");\n' +
    '        if (marker < 0) return null;\n' +
    '        String tail = url.substring(marker + "/android_asset/".length());\n' +
    '        String suffix = "";\n' +
    '        for (int i = 0; i < tail.length(); i++) {\n' +
    '            char c = tail.charAt(i);\n' +
    '            if (c == \'?\' || c == \'#\') { suffix = tail.substring(i); tail = tail.substring(0, i); break; }\n' +
    '        }\n' +
    '        while (tail.endsWith("/")) tail = tail.substring(0, tail.length() - 1);\n' +
    '        if (tail.isEmpty()) return null;\n' +
    '        String last = tail.substring(tail.lastIndexOf(\'/\') + 1);\n' +
    '        if (last.indexOf(\'.\') >= 0) return null; // has a file extension -> a file, not a folder\n' +
    '        try {\n' +
    '            String[] children = getAssets().list(tail);\n' +
    '            if (children != null) {\n' +
    '                for (String child : children) {\n' +
    '                    if (child.equals("index.html") || child.equals("index.htm")) {\n' +
    '                        return "file:///android_asset/" + tail + "/" + child + suffix;\n' +
    '                    }\n' +
    '                }\n' +
    '            }\n' +
    '        } catch (java.io.IOException ignored) {}\n' +
    '        return null;\n' +
    '    }\n\n' +
    '    @Override\n' +
    '    public boolean onKeyDown(int keyCode, KeyEvent event) {\n' +
    '        if (keyCode == KeyEvent.KEYCODE_BACK && webView.canGoBack()) {\n' +
    '            webView.goBack();\n' +
    '            return true;\n' +
    '        }\n' +
    '        return super.onKeyDown(keyCode, event);\n' +
    '    }\n\n' +
    '    @Override\n' +
    '    protected void onSaveInstanceState(Bundle outState) {\n' +
    '        super.onSaveInstanceState(outState);\n' +
    '        webView.saveState(outState);\n' +
    '    }\n\n' +
    '    @Override\n' +
    '    protected void onRestoreInstanceState(Bundle savedInstanceState) {\n' +
    '        super.onRestoreInstanceState(savedInstanceState);\n' +
    '        webView.restoreState(savedInstanceState);\n' +
    '    }\n' +
    '}\n'
  );

  return { entry };
}

module.exports = {
  WEBSITE_AGP_VERSION,
  STATIC_OUTPUT_CANDIDATES,
  timestampSlug,
  sanitizeSegment,
  suggestPackage,
  isValidPackage,
  xmlEscape,
  detectSdkTargets,
  findEntryHtml,
  findStaticOutputDir,
  inspectWebsiteFolder,
  rewriteAssetPaths,
  generateWebsiteProject,
};
