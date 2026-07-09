const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pickProjectFolder: () => ipcRenderer.invoke('pick-project-folder'),
  checkPrereqs: () => ipcRenderer.invoke('check-prereqs'),
  pickJdkFolder: () => ipcRenderer.invoke('pick-jdk-folder'),
  clearJdkPath: () => ipcRenderer.invoke('clear-jdk-path'),
  pickSdkFolder: () => ipcRenderer.invoke('pick-sdk-folder'),
  clearSdkPath: () => ipcRenderer.invoke('clear-sdk-path'),
  getExportPath: () => ipcRenderer.invoke('get-export-path'),
  pickExportPath: () => ipcRenderer.invoke('pick-export-folder'),
  clearExportPath: () => ipcRenderer.invoke('clear-export-path'),
  startBuild: (projectDir, buildType, iconPath) => ipcRenderer.invoke('start-build', { projectDir, buildType, iconPath }),
  pickWebsiteFolder: () => ipcRenderer.invoke('pick-website-folder'),
  buildWebsiteSource: (projectDir) => ipcRenderer.invoke('build-website-source', { projectDir }),
  pickIconFile: () => ipcRenderer.invoke('pick-icon-file'),
  buildWebsiteApk: (websiteDir, appName, packageName, buildType, iconPath) =>
    ipcRenderer.invoke('build-website-apk', { websiteDir, appName, packageName, buildType, iconPath }),
  cancelBuild: () => ipcRenderer.invoke('cancel-build'),
  revealFile: (filePath) => ipcRenderer.invoke('reveal-file', filePath),
  openFolder: (dirPath) => ipcRenderer.invoke('open-folder', dirPath),
  openGuidanceLink: (key) => ipcRenderer.invoke('open-guidance-link', key),
  bundledPaths: () => ipcRenderer.invoke('bundled-paths'),
  revealBundled: (which) => ipcRenderer.invoke('reveal-bundled', which),
  onBuildLog: (callback) => ipcRenderer.on('build-log', (_event, chunk) => callback(chunk)),
  onBuildDone: (callback) => ipcRenderer.on('build-done', (_event, result) => callback(result)),
});
