// preload.js
// Ponte segura (contextBridge) entre a interface (chrome.html / diagnostics.html) e o
// processo principal. nodeIntegration permanece desativado e contextIsolation ativado
// nas janelas/abas (ver main.js) — a segurança padrão do Chromium não é tocada.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('peBrowser', {
  go: (url) => ipcRenderer.invoke('nav:go', url),
  back: () => ipcRenderer.invoke('nav:back'),
  forward: () => ipcRenderer.invoke('nav:forward'),
  reload: () => ipcRenderer.invoke('nav:reload'),

  newTab: (url) => ipcRenderer.invoke('tabs:new', url),
  switchTab: (id) => ipcRenderer.invoke('tabs:switch', id),
  closeTab: (id) => ipcRenderer.invoke('tabs:close', id),
  openDiagnostics: () => ipcRenderer.invoke('tabs:open-diagnostics'),
  onTabsUpdated: (cb) => ipcRenderer.on('tabs-updated', (_e, data) => cb(data)),

  getProfile: () => ipcRenderer.invoke('profile:get'),
  setProfile: (name) => ipcRenderer.invoke('profile:set', name),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
  setUsbOptimization: (enabled) => ipcRenderer.invoke('ui:set-usb-optimization', enabled),

  getDiagnostics: () => ipcRenderer.invoke('diagnostics:full')
});
