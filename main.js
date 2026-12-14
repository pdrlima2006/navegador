// main.js
// Processo principal do PE Browser.
//
// Este arquivo é responsável por:
//  - aplicar o perfil gráfico (AUTO / PERFORMANCE / COMPATIBILITY) ANTES de app.whenReady(),
//    pois flags de GPU do Chromium só podem ser definidas nesse momento;
//  - criar a janela, a barra de ferramentas (BrowserView própria) e as abas de conteúdo
//    (uma BrowserView por aba, incluindo a aba de diagnóstico);
//  - expor, via IPC, os dados reais de diagnóstico coletados em src/diagnostics/*.
//
// Requisito 7 (regras obrigatórias) é respeitado explicitamente aqui:
//  - nenhuma flag de sandbox/segurança do Chromium é tocada;
//  - nenhuma flag experimental é usada por padrão (só as duas flags documentadas
//    abaixo, e somente nos perfis PERFORMANCE/COMPATIBILITY, nunca em AUTO);
//  - nenhum driver do Windows é instalado, modificado ou substituído (os módulos de
//    diagnóstico fazem apenas leitura via WMI/PowerShell).

const { app, BrowserWindow, BrowserView, ipcMain, Menu } = require('electron');
const path = require('path');

const { loadProfile, saveProfile } = require('./src/profiles/profileManager');
const gpuDetect = require('./src/diagnostics/gpuDetect');
const systemMonitor = require('./src/diagnostics/systemMonitor');

const CONFIG_PATH = path.join(app.getPath('userData'), 'pe-browser-config.json');
const TOOLBAR_HEIGHT = 84;

let config = loadProfile(CONFIG_PATH);

// --- 1. Flags de linha de comando (somente antes de app.whenReady) ------------------
//
// AUTO: nenhuma flag extra. O Chromium decide sozinho; nós apenas diagnosticamos.
//
// PERFORMANCE: duas flags padrão e não-experimentais do Chromium, relacionadas apenas
// à forma como a PÁGINA é composta na tela (rasterização via GPU / zero-copy de
// texturas). Não afetam a decodificação de vídeo nem a sandbox.
//
// COMPATIBILITY: desativa apenas a RASTERIZAÇÃO via GPU da interface (volta a desenhar
// a página via software). Isso é diferente de desativar a "aceleração de hardware" como
// um todo: a decodificação de vídeo continua podendo usar o decodificador de hardware
// da GPU normalmente. Usamos essa flag apenas quando o usuário escolhe explicitamente
// este perfil — nunca automaticamente, conforme exigido.
function applyProfileSwitches(profileName) {
  if (profileName === 'PERFORMANCE') {
    app.commandLine.appendSwitch('enable-gpu-rasterization');
    app.commandLine.appendSwitch('enable-zero-copy');
  } else if (profileName === 'COMPATIBILITY') {
    app.commandLine.appendSwitch('disable-gpu-rasterization');
  }
}
applyProfileSwitches(config.profile);

let mainWindow = null;
let chromeView = null;
let tabs = [];                 // { id, view, url, title }
let activeTabId = null;
let lastContentTabId = null;   // última aba de CONTEÚDO (não a de diagnóstico) ativa
let diagnosticsTabId = null;

function createTabView() {
  // backgroundThrottling:false em todas as abas — decisão deliberada: o requisito
  // define "prioridade máxima" para a estabilidade de reprodução de vídeo, então
  // nenhuma aba de vídeo deve ter seus timers reduzidos ao perder o foco da janela.
  return new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
}

function layoutActiveView() {
  if (!mainWindow || !activeTabId) return;
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab) return;
  const [w, h] = mainWindow.getContentSize();
  tab.view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: w, height: Math.max(0, h - TOOLBAR_HEIGHT) });
  tab.view.setAutoResize({ width: true, height: true });
}

function notifyTabsChanged() {
  if (!chromeView) return;
  chromeView.webContents.send('tabs-updated', {
    tabs: tabs.map(t => ({ id: t.id, title: t.title, url: t.url })),
    activeTabId
  });
}

function createTab(url = 'https://www.google.com') {
  const view = createTabView();
  const id = Date.now() + Math.random();
  const tab = { id, view, url, title: 'Nova aba' };
  tabs.push(tab);

  view.webContents.loadURL(url);

  view.webContents.on('page-title-updated', (_e, title) => {
    tab.title = title;
    notifyTabsChanged();
  });
  view.webContents.on('did-navigate', (_e, navUrl) => {
    tab.url = navUrl;
    notifyTabsChanged();
  });
  view.webContents.on('did-navigate-in-page', (_e, navUrl) => {
    tab.url = navUrl;
    notifyTabsChanged();
  });

  // Reprodução em tela cheia (requisito 3): quando a página pede HTML5 fullscreen
  // (ex.: botão de tela cheia do player do YouTube), a aba de conteúdo deve ocupar
  // a janela inteira, escondendo a barra de ferramentas — e a janela do SO também
  // deve ir para tela cheia, para não deixar a barra de tarefas do Windows visível
  // competindo por composição com o vídeo.
  view.webContents.on('enter-html-full-screen', () => {
    const [w, h] = mainWindow.getContentSize();
    view.setBounds({ x: 0, y: 0, width: w, height: h });
    mainWindow.setFullScreen(true);
  });
  view.webContents.on('leave-html-full-screen', () => {
    mainWindow.setFullScreen(false);
    layoutActiveView();
  });

  switchToTab(id);
  return id;
}

function switchToTab(id) {
  const tab = tabs.find(t => t.id === id);
  if (!tab) return;
  activeTabId = id;
  if (id !== diagnosticsTabId) lastContentTabId = id;
  mainWindow.setBrowserView(tab.view);
  layoutActiveView();
  notifyTabsChanged();
}

function closeTab(id) {
  const idx = tabs.findIndex(t => t.id === id);
  if (idx === -1) return;
  const [tab] = tabs.splice(idx, 1);
  if (mainWindow.getBrowserView() === tab.view) {
    mainWindow.setBrowserView(null);
  }
  try { tab.view.webContents.close(); } catch { /* aba já pode estar finalizando */ }

  if (activeTabId === id) {
    const next = tabs[idx] || tabs[idx - 1];
    activeTabId = null;
    if (next) switchToTab(next.id);
  }
  notifyTabsChanged();
}

function openDiagnosticsTab() {
  if (diagnosticsTabId && tabs.find(t => t.id === diagnosticsTabId)) {
    switchToTab(diagnosticsTabId);
    return diagnosticsTabId;
  }
  const id = createTab('file://' + path.join(__dirname, 'src/ui/diagnostics.html'));
  diagnosticsTabId = id;
  return id;
}

function activeContentView() {
  const tab = tabs.find(t => t.id === activeTabId);
  return tab ? tab.view : null;
}

function createMainWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'PE Browser',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  chromeView = new BrowserView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.addBrowserView(chromeView);
  chromeView.setBounds({ x: 0, y: 0, width: 1280, height: TOOLBAR_HEIGHT });
  chromeView.setAutoResize({ width: true });
  chromeView.webContents.loadFile(path.join(__dirname, 'src/ui/chrome.html'));

  mainWindow.on('resize', layoutActiveView);
  mainWindow.on('closed', () => { mainWindow = null; });

  createTab('https://www.youtube.com');
}

// --- IPC: navegação -----------------------------------------------------------------
ipcMain.handle('nav:go', (_e, raw) => {
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab) return;
  let target = (raw || '').trim();
  if (!target) return;

  if (target === 'pe://diagnostics') {
    openDiagnosticsTab();
    return;
  }
  if (/^chrome:\/\//i.test(target) || /^file:\/\//i.test(target)) {
    tab.view.webContents.loadURL(target);
    return;
  }
  if (!/^https?:\/\//i.test(target)) {
    target = (/\s/.test(target) || !target.includes('.'))
      ? 'https://www.google.com/search?q=' + encodeURIComponent(target)
      : 'https://' + target;
  }
  tab.view.webContents.loadURL(target);
});

ipcMain.handle('nav:back', () => activeContentView()?.webContents.goBack());
ipcMain.handle('nav:forward', () => activeContentView()?.webContents.goForward());
ipcMain.handle('nav:reload', () => activeContentView()?.webContents.reload());

// --- IPC: abas ------------------------------------------------------------------------
ipcMain.handle('tabs:new', (_e, url) => createTab(url || 'https://www.google.com'));
ipcMain.handle('tabs:switch', (_e, id) => switchToTab(id));
ipcMain.handle('tabs:close', (_e, id) => closeTab(id));
ipcMain.handle('tabs:open-diagnostics', () => openDiagnosticsTab());

// --- IPC: perfis gráficos e modo USB DISPLAY OPTIMIZATION -----------------------------
ipcMain.handle('profile:get', () => config);

ipcMain.handle('profile:set', (_e, profileName) => {
  if (!['AUTO', 'PERFORMANCE', 'COMPATIBILITY'].includes(profileName)) return { needsRelaunch: false };
  config.profile = profileName;
  saveProfile(CONFIG_PATH, config);
  // As flags de linha de comando só têm efeito em um novo processo — por isso o
  // requisito 6 pede explicitamente a possibilidade de reiniciar o navegador.
  return { needsRelaunch: true };
});

ipcMain.handle('app:relaunch', () => {
  app.relaunch();
  app.exit(0);
});

ipcMain.handle('ui:set-usb-optimization', (_e, enabled) => {
  config.usbOptimization = !!enabled;
  saveProfile(CONFIG_PATH, config);
  return config;
});

// --- IPC: diagnóstico completo (requisito 5) ------------------------------------------
ipcMain.handle('diagnostics:full', async () => {
  const [adapters, gpuInfoRaw] = await Promise.all([
    gpuDetect.getFullReport(),
    app.getGPUInfo('complete').catch(() => null)
  ]);

  const mem = systemMonitor.getMemoryUsage();
  const cpu = await systemMonitor.getCpuUsage();

  const sourceTab = tabs.find(t => t.id === lastContentTabId) || tabs.find(t => t.id === activeTabId);
  const playback = sourceTab
    ? await systemMonitor.getPlaybackQuality(sourceTab.view.webContents).catch(() => null)
    : null;

  return {
    adapters,
    gpuInfo: systemMonitor.summarizeGpuInfo(gpuInfoRaw),
    mem,
    cpu,
    playback,
    profile: config.profile,
    usbOptimization: !!config.usbOptimization
  };
});

app.whenReady().then(createMainWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
});
