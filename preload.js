const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Prerequisites / paths
  pickProjectFolder: () => ipcRenderer.invoke('pick-project-folder'),
  checkPrereqs: () => ipcRenderer.invoke('check-prereqs'),
  pickJdkFolder: () => ipcRenderer.invoke('pick-jdk-folder'),
  clearJdkPath: () => ipcRenderer.invoke('clear-jdk-path'),
  pickSdkFolder: () => ipcRenderer.invoke('pick-sdk-folder'),
  clearSdkPath: () => ipcRenderer.invoke('clear-sdk-path'),
  getExportPath: () => ipcRenderer.invoke('get-export-path'),
  pickExportPath: () => ipcRenderer.invoke('pick-export-folder'),
  clearExportPath: () => ipcRenderer.invoke('clear-export-path'),
  clearGradleCache: () => ipcRenderer.invoke('clear-gradle-cache'),

  // Builds
  startBuild: (projectDir, buildType, iconPath, offline, signing) =>
    ipcRenderer.invoke('start-build', { projectDir, buildType, iconPath, offline, signing }),
  pickWebsiteFolder: () => ipcRenderer.invoke('pick-website-folder'),
  buildWebsiteSource: (projectDir) => ipcRenderer.invoke('build-website-source', { projectDir }),
  pickIconFile: () => ipcRenderer.invoke('pick-icon-file'),
  buildWebsiteApk: (websiteDir, appName, packageName, buildType, iconPath, offline, signing) =>
    ipcRenderer.invoke('build-website-apk', { websiteDir, appName, packageName, buildType, iconPath, offline, signing }),
  cancelBuild: () => ipcRenderer.invoke('cancel-build'),

  // Files / links
  revealFile: (filePath) => ipcRenderer.invoke('reveal-file', filePath),
  openFolder: (dirPath) => ipcRenderer.invoke('open-folder', dirPath),
  openGuidanceLink: (key) => ipcRenderer.invoke('open-guidance-link', key),
  bundledPaths: () => ipcRenderer.invoke('bundled-paths'),
  revealBundled: (which) => ipcRenderer.invoke('reveal-bundled', which),

  // App info + updates
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  skipUpdateVersion: (version) => ipcRenderer.invoke('skip-update-version', version),
  openReleasePage: (url) => ipcRenderer.invoke('open-release-page', url),

  // History / recents
  getHistory: () => ipcRenderer.invoke('get-history'),
  removeRecent: (path, flow) => ipcRenderer.invoke('remove-recent', { path, flow }),
  selectRecentProject: (path) => ipcRenderer.invoke('select-recent-project', { path }),

  // Devices (adb)
  listDevices: () => ipcRenderer.invoke('list-devices'),
  installApk: (serial, apkPath) => ipcRenderer.invoke('install-apk', { serial, apkPath }),

  // Signing
  getSigningConfig: () => ipcRenderer.invoke('get-signing-config'),
  setSigningConfig: (cfg) => ipcRenderer.invoke('set-signing-config', cfg),
  pickKeystoreFile: () => ipcRenderer.invoke('pick-keystore-file'),
  createKeystore: (opts) => ipcRenderer.invoke('create-keystore', opts),

  // Events (main -> renderer)
  onBuildLog: (callback) => ipcRenderer.on('build-log', (_event, chunk) => callback(chunk)),
  onBuildStatus: (callback) => ipcRenderer.on('build-status', (_event, payload) => callback(payload)),
  onBuildDone: (callback) => ipcRenderer.on('build-done', (_event, result) => callback(result)),
  onUpdateAvailable: (callback) => ipcRenderer.on('update-available', (_event, info) => callback(info)),
});
