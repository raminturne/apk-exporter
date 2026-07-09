# APK Exporter

A small Electron desktop app that turns any Android Gradle project — **or any website folder** — into an installable APK. No Android Studio required.

![APK Exporter — Android Project mode](build/screenshot-project.png)
![APK Exporter — Website → APK mode](build/screenshot-website.png)

## Features

### Core
- Detects JDK 17+ and the Android SDK automatically, with a manual path override for either one if auto-detection fails
- Auto-generates a missing Gradle wrapper and debug keystore so projects build out of the box
- Builds debug or release APKs with a live Gradle log
- One click to reveal the generated APK in its folder

### Android Project mode
- Point it at any Gradle project folder (`app/build.gradle` or `app/build.gradle.kts`) and build it
- **Custom launcher icon** — drop in any PNG/JPG and it overwrites `ic_launcher` in every mipmap density and rewrites `android:icon` / `android:roundIcon` in `AndroidManifest.xml` automatically

### Website → APK mode
- Point it at **any** website folder — plain static HTML, Next.js `out/`, Vite `dist/`, CRA `build/`, Eleventy `_site/`, etc.
- Auto-detects known framework build output directories (`out`, `dist`, `build`, `public`, …) and uses the first one that contains `index.html`
- **Build source first** button: runs `npm install` + `npm run build` for Next.js/Vite/CRA/etc. projects that don't have a static export yet
- **Custom launcher icon** for the generated app
- Asset-path rewriter converts absolute `"/foo"` references in HTML/CSS/JS into relative paths so the WebView can resolve them from `file:///android_asset/www/`
- WebView hardened for full-site fidelity: autoplay muted videos, WebGL canvas, hardware acceleration, file:// origin can load sibling assets + run XHR/fetch

### Output & polish
- **Custom export folder** — finished APKs are copied to a folder of your choice (defaults to `Documents\APK Exporter\Exports`) with a timestamped filename so repeat builds don't overwrite
- **Build log** is now tall and readable, with **Copy** and **Clear** buttons
- **Hide** the Prerequisites card to give the log more room
- All paths persist in `config.json` between launches

## Requirements

- Windows
- JDK 17+ (e.g. [Temurin](https://adoptium.net/temurin/releases/?version=21))
- Android SDK (e.g. via [Android Studio](https://developer.android.com/studio))

## Usage

```bash
npm install
npm start
```

1. Open the **Android Project** tab, pick a project folder, choose Debug or Release, optionally pick a launcher icon, and click **Build APK**.
2. Or open the **Website → APK** tab, pick a website folder, fill in the app name + package name, optionally pick a launcher icon, and click **Build APK from Website**.
3. Watch the Build Log at the bottom.
4. Click **Show in Folder** on the result to grab the APK (or it lands in your custom export folder).

## Build a distributable

```bash
npm run dist
```

---

Created by Ramin Turne — Telegram: **Fast_Amozesh**