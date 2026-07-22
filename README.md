# APK Exporter

A small Electron desktop app that turns any Android Gradle project — **or any website folder** — into an installable APK. No Android Studio required.

![APK Exporter](build/screenshot-project.png)

## Features

### Reliable builds for any project (v1.3)
- **Managed Gradle toolchains** — the app reads each project's own wrapper pin (or its AGP version) and runs a *compatible* Gradle distribution directly. No wrapper files are ever injected into your project.
- **Fully offline toolchain** — JDK 17, Android SDK (platforms 33–36), the newest Gradle of each major (7.x, 8.x, 9.x), and a pre-seeded dependency cache all ship inside the installer. Because the runtime upgrades within a major, one distribution per major covers every project — **no Gradle version is ever downloaded at build time**. Website builds run entirely offline; typical Android projects hit the seeded cache.
- **Persistent dependency cache** — anything that does get downloaded is kept forever, so every retry gets further than the last (very helpful on filtered/slow networks).
- **Smart failure hints** — common Gradle failures (blocked repositories, missing SDK platform, JDK mismatch, out-of-memory, …) produce actionable English + فارسی hints instead of a bare exit code, and the app fails fast on blocked networks instead of hanging for 8 minutes.
- **Auto-retry** — if a project turns out to need a newer Gradle mid-build, the right version is fetched and the build retried automatically, once.

### Android Project mode
- Point it at any Gradle project folder and build Debug or Release
- Multi-module projects work (all `*/build/outputs/apk` are collected)
- **Recent projects** list for one-click re-selection
- **Custom launcher icon** — drop in any PNG/JPG and it overwrites `ic_launcher` in every mipmap density and rewrites the manifest automatically

### Website → APK mode
- Point it at **any** website folder — plain static HTML, Next.js `out/`, Vite `dist/`, CRA `build/`, Eleventy `_site/`, etc.
- Auto-detects known framework output directories and offers **Build source first** (`npm install` + `npm run build`) when needed
- Asset-path rewriter converts absolute `"/foo"` references so the WebView resolves everything from `file:///android_asset/www/`
- Builds **fully offline** thanks to the bundled dependency seed

### After the build
- **Install on Phone** — connect a phone with USB debugging and install the APK straight from the result card (adb is bundled)
- **Release signing with your own keystore** — pick or create a real keystore; APKs are zipaligned + re-signed with `apksigner`. Passwords are only stored if you opt in, encrypted with Windows DPAPI
- **Windows notification** when a build finishes while the app is in the background
- **Custom export folder** with timestamped filenames (defaults to `Documents\APK Exporter\Exports`)

### App updates
- On startup the app checks GitHub Releases (silently, 10 s timeout) and shows a banner with a **Download** button when a newer version exists. You can skip a version or check manually from the Prerequisites card.

## Requirements

- Windows
- Nothing else when using the installer — JDK 17, Android SDK, and Gradle are bundled.
  (For development runs without bundles: [Temurin JDK 17](https://adoptium.net/temurin/releases/?version=17) + [Android SDK](https://developer.android.com/studio).)

## Usage

```bash
npm install
npm start
```

1. Open the **Android Project** tab, pick a project folder, choose Debug or Release, optionally pick a launcher icon, and click **Build APK**.
2. Or open the **Website → APK** tab, pick a website folder, fill in the app name + package name, and click **Build APK from Website**.
3. Watch the status bar + Build Log. If the build fails, read the highlighted hints.
4. Click **Show in Folder** (or **Install on Phone**) on the result.

## Build a distributable

```bash
npm run dist
```

`npm run dist` runs `scripts/prepare-bundles.js` first, which downloads and stages everything that ships inside the installer:
JDK 17, SDK packages (platforms 33–36, build-tools 34–36), the newest Gradle of each major (resolved live from services.gradle.org — currently 7.6.x / 8.14.x / 9.6.x), and then **builds two throwaway projects to produce the offline dependency-cache seed** (needs a working connection to `dl.google.com` — run it on an unfiltered network or add `--skip-seed`).

## Release process

Releases are built and published automatically by GitHub Actions
([`.github/workflows/release.yml`](.github/workflows/release.yml)): the ~1.4 GB
installer is built **and uploaded on GitHub's runners**, so nothing large is
ever uploaded from your own connection.

1. Bump `version` in `package.json` (e.g. `1.4.0`), commit, and push.
2. Tag the release (the tag **must** match `package.json`) and push the tag:
   ```bash
   git tag v1.4.0
   git push origin v1.4.0
   ```
3. That's it. The workflow builds the Windows installer, creates the Release if
   it doesn't exist (with auto-generated notes), and attaches
   `APK Exporter Setup 1.4.0.exe`. You can also start it from the **Actions**
   tab, or `gh workflow run release.yml -f tag=v1.4.0`.

The in-app update check compares the release `tag_name` (minus the `v`) with the
running version, and the **Download** button opens the release page.

To build locally instead: `npm run dist` (needs ~2 GB of downloads and a working
connection to `dl.google.com`), then attach `dist/*.exe` to the release yourself.

---

Created by Ramin Turne — Telegram: **Fast_Amozesh**
