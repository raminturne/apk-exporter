# APK Exporter

A small Electron desktop app that turns any Android Gradle project folder into an installable APK — no Android Studio required.

![APK Exporter screenshot](build/screenshot-main.png)

## Features

- Detects JDK 17+ and the Android SDK automatically, with a manual path override for either one if auto-detection fails
- Auto-generates a missing Gradle wrapper and debug keystore so projects build out of the box
- Builds debug or release APKs with a live Gradle log
- One click to reveal the generated APK in its folder

## Requirements

- Windows
- JDK 17+ (e.g. [Temurin](https://adoptium.net/temurin/releases/?version=21))
- Android SDK (e.g. via [Android Studio](https://developer.android.com/studio))

## Usage

```bash
npm install
npm start
```

1. Pick an Android Gradle project folder (must contain `app/build.gradle` or `app/build.gradle.kts`).
2. Choose Debug or Release.
3. Click **Build APK** and watch the log.
4. Click **Show in Folder** on the result to grab the APK.

## Build a distributable

```bash
npm run dist
```

---

Created by Ramin Turne — Telegram: **Fast_Amozesh**
