const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, dialog, session } = require("electron");
const path = require("node:path");
const { registerGeminiLive } = require("./gemini-live.cjs");
const { runTask, cancelDraft } = require("./tasks.cjs");

const URL = "http://localhost:3000/?desktop=1";
const ORIGIN = "http://localhost:3000";
let win = null, tray = null, quitting = false, ignoreMouse = false;
let alwaysOnTop = true;
let closeLive = () => {};
app.setName("Serie");
const isLocal = url => {
  try { return new URLConstructor(url).origin === ORIGIN; } catch { return false; }
};
const URLConstructor = globalThis.URL;

function authorized(event) {
  return win && !win.isDestroyed() && event.sender === win.webContents &&
    isLocal(event.senderFrame?.url || "");
}
function setClickThrough(enabled) {
  ignoreMouse = enabled;
  if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(enabled);
  refreshTray();
}
function hideWindow() {
  if (!win || win.isDestroyed()) return;
  closeLive();
  win.webContents.send("serie:hidden");
  win.hide();
}
function showWindow() {
  if (win && !win.isDestroyed()) {
    setClickThrough(false);
    win.show();
  }
}
function sizeWindow(width, height) {
  if (!win || win.isDestroyed()) return;
  const old = win.getBounds();
  const a = screen.getDisplayMatching(old).workArea;
  width = Math.min(width, a.width - 12);
  height = Math.min(height, a.height - 12);
  win.setBounds({
    x: Math.max(a.x, Math.min(old.x + old.width - width, a.x + a.width - width)),
    y: Math.max(a.y, Math.min(old.y + old.height - height, a.y + a.height - height)),
    width, height,
  });
}
function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Show Serie", click: showWindow },
    { label: "Hide Serie", click: hideWindow },
    { type: "separator" },
    { label: "Always on top", type: "checkbox", checked: alwaysOnTop, click: item => {
      alwaysOnTop = item.checked;
      if (win && !win.isDestroyed()) win.setAlwaysOnTop(alwaysOnTop);
    }},
    { label: "Click-through (use tray to undo)", type: "checkbox", checked: ignoreMouse,
      click: item => setClickThrough(item.checked) },
    { label: "Size", submenu: [
      { label: "Small", click: () => sizeWindow(285, 350) },
      { label: "Normal", click: () => sizeWindow(350, 420) },
      { label: "Large", click: () => sizeWindow(430, 510) },
    ]},
    { type: "separator" },
    { label: "Quit Serie", click: () => { quitting = true; app.quit(); }},
  ]));
}
function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  // Serie desktop portrait v1
  const width = Math.min(350, area.width - 16);
  const height = Math.min(420, area.height - 16);
  win = new BrowserWindow({
    title: "Serie",
    x: area.x + area.width - width - 12,
    y: area.y + area.height - height - 12,
    width, height,
    frame: false, transparent: true, backgroundColor: "#00000000",
    alwaysOnTop, resizable: false, maximizable: false, fullscreenable: false,
    hasShadow: false, skipTaskbar: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      backgroundThrottling: true, webSecurity: true,
    },
  });
  // Never allow arbitrary remote sites, privileged webviews or popups.
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!isLocal(url)) event.preventDefault();
  });
  win.webContents.on("will-attach-webview", event => event.preventDefault());
  win.on("close", event => {
    if (!quitting) { event.preventDefault(); hideWindow(); }
  });
  win.webContents.on("did-start-loading", closeLive);
  win.webContents.on("render-process-gone", closeLive);
  win.on("closed", () => { closeLive(); win = null; });

  win.loadURL(URL).then(() => {
    if (win && !win.isDestroyed()) win.showInactive();
  }).catch(() => {
    dialog.showErrorBox("Serie could not connect",
      "Start npm run dev in anime-assistant first, then run npm run desktop again. Keep Kokoro running too.");
    quitting = true; app.quit();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const types = details?.mediaTypes || [];
      const origin = details?.requestingUrl || contents.getURL();
      callback(contents === win?.webContents && isLocal(origin) &&
        permission === "media" && types.includes("audio") && !types.includes("video"));
    });
    session.defaultSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
      contents === win?.webContents && isLocal(requestingOrigin) &&
      permission === "media" && details?.mediaType === "audio");
    closeLive = registerGeminiLive(ipcMain, event => authorized(event) && event.senderFrame === event.sender.mainFrame);
    ipcMain.handle("serie:run-task", (event, text) => {
  console.log("Desktop task diagnostic:", {
    allowed: authorized(event),
    sender: event.sender.id,
    expected: win?.webContents.id,
    frameUrl: event.senderFrame?.url,
    currentUrl: event.sender.getURL()
  });

  if (!authorized(event)) {
    return {
      ok: false,
      message: "Desktop authorization failed."
    };
  }

  return runTask(text, win);
});
    ipcMain.on("serie:cancel-draft", (event, clearPending) => { if (authorized(event)) cancelDraft(clearPending === true); });
    ipcMain.on("serie:hide", event => { if (authorized(event)) hideWindow(); });
    ipcMain.on("serie:top", event => {
      if (!authorized(event)) return;
      alwaysOnTop = !alwaysOnTop; win.setAlwaysOnTop(alwaysOnTop); refreshTray();
    });
    const icon = nativeImage.createFromPath(path.join(__dirname, "icon.png"));
    tray = new Tray(icon);
    tray.setToolTip("Serie — desktop companion");
    tray.on("click", () => win?.isVisible() ? hideWindow() : showWindow());
    refreshTray();
    createWindow();
  });
  app.on("before-quit", () => { closeLive(); quitting = true; });
  app.on("window-all-closed", () => app.quit());
}
