/**
 * J.A.R.V.I.S. — Electron shell.
 *
 * Background-resident: closing the window hides to the tray instead of
 * quitting. The renderer keeps running, so the mic and wake-word loop
 * survive across show/hide cycles. Single visual mode: 1600x1000 frameless
 * workstation HUD.
 *
 * Global hotkey CommandOrControl+Shift+Space toggles visibility. Wake-word
 * detection in the renderer ALSO opens the window (via IPC) so the user
 * can speak from anywhere.
 */
const { app, BrowserWindow, Menu, Tray, globalShortcut, ipcMain, nativeImage, screen, session, shell, powerSaveBlocker } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const http = require("http");

// Keep MediaPipe / RAF alive when JARVIS is occluded, minimized, or in the tray.
// Without these, Chromium throttles the HUD to ~1fps and the desktop overlay
// reports "no signal" as soon as another app is focused.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");

const BACKEND_PORT = process.env.JARVIS_PORT ? parseInt(process.env.JARVIS_PORT, 10) : 7341;
const BACKEND_URL  = `http://127.0.0.1:${BACKEND_PORT}`;
const PROJECT_ROOT = path.resolve(__dirname, "..");
const TRAY_ICON_PATH = path.resolve(PROJECT_ROOT, "web", "public", "favicon.png");
const TRAY_ICON_FALLBACK_SVG = path.resolve(PROJECT_ROOT, "web", "public", "favicon.svg");

const FULL_W = 1600;
const FULL_H = 1000;

let mainWindow = null;
let overlayWindow = null;
let voiceOverlayWindow = null;
let backend = null;
let tray = null;
let isQuiting = false;
let overlayWanted = false;
let voiceOverlayWanted = false;
let handsPowerBlockerId = null;
let injectProc = null;
let injectArmed = false;
let injectBuf = "";
let backendExitCode = null;   // set if the spawned backend dies before it's healthy

// ── backend lifecycle ─────────────────────────────────────────────────────

function pingBackend() {
  return new Promise((resolve) => {
    const req = http.get(`${BACKEND_URL}/api/health`, { timeout: 800 }, (res) => {
      resolve(res.statusCode === 200);
      res.resume();
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}

async function waitForBackend(timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await pingBackend()) return true;
    if (backendExitCode !== null) return false;   // crashed on startup: fail fast
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function startBackend() {
  pingBackend().then((alive) => {
    if (alive) {
      console.log("[electron] backend already running, skipping spawn");
      return;
    }
    const venvPython = process.platform === "win32"
      ? path.join(PROJECT_ROOT, "venv", "Scripts", "python.exe")
      : path.join(PROJECT_ROOT, "venv", "bin", "python");
    console.log("[electron] spawning backend:", venvPython);
    // --no-browser: Electron IS the UI (loads BACKEND_URL in-window). Without
    // this the backend would also pop a separate browser tab on the web app.
    backend = spawn(venvPython, ["-m", "jarvis.main", "--port", String(BACKEND_PORT), "--no-browser"], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
      stdio: "inherit",
    });
    backend.on("exit", (code) => {
      console.log("[electron] backend exited", code);
      backend = null;
      backendExitCode = code === null ? -1 : code;
    });
    backend.on("error", (err) => {
      console.error("[electron] backend spawn error:", err);
      backendExitCode = -1;
    });
  });
}

// ── window helpers ────────────────────────────────────────────────────────

function pickTrayIcon() {
  // Prefer PNG if available, fall back to bundled SVG rendered at runtime.
  if (fs.existsSync(TRAY_ICON_PATH)) {
    const img = nativeImage.createFromPath(TRAY_ICON_PATH);
    if (!img.isEmpty()) return img.resize({ width: 18, height: 18 });
  }
  if (fs.existsSync(TRAY_ICON_FALLBACK_SVG)) {
    // Electron can't render SVG directly to a tray icon on Windows; fall
    // back to a tiny solid-cyan PNG generated at runtime if SVG is all
    // that's bundled. Caller still gets a visible tray entry.
    const buf = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAFklEQVR4nGMUEhJiYmBgYBgFo2AYAAAEGAACQX1+xQAAAABJRU5ErkJggg==",
      "base64",
    );
    return nativeImage.createFromBuffer(buf);
  }
  return nativeImage.createEmpty();
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  try {
    if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
  } catch { /* noop */ }
  mainWindow.show();
  mainWindow.focus();
  try { mainWindow.webContents.send("jarvis:visibility-changed", true); } catch { /* noop */ }
}

function hideWindow() {
  if (!mainWindow) return;
  mainWindow.hide();
  try { mainWindow.webContents.send("jarvis:visibility-changed", false); } catch { /* noop */ }
}

function toggleVisibility() {
  if (!mainWindow) return;
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    hideWindow();
  } else {
    showWindow();
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const isVisible = mainWindow ? mainWindow.isVisible() : false;
  const menu = Menu.buildFromTemplate([
    {
      label: isVisible ? "Hide JARVIS" : "Show JARVIS",
      click: () => (isVisible ? hideWindow() : showWindow()),
    },
    { type: "separator" },
    {
      label: "Toggle visibility (Ctrl+Shift+Space)",
      click: () => toggleVisibility(),
    },
    { type: "separator" },
    {
      label: "Quit JARVIS",
      click: () => { isQuiting = true; app.quit(); },
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  try {
    tray = new Tray(pickTrayIcon());
    tray.setToolTip("J.A.R.V.I.S.");
    tray.on("click", () => toggleVisibility());
    tray.on("double-click", () => showWindow());
    rebuildTrayMenu();
  } catch (e) {
    console.warn("[electron] tray init failed:", e);
  }
}

// ── permissions ───────────────────────────────────────────────────────────

function installPermissionHandlers() {
  const ALLOWED = new Set([
    "media",
    "audioCapture",
    "videoCapture",
    "microphone",
    "camera",
    "display-capture",
    "clipboard-read",
    "clipboard-sanitized-write",
    "notifications",
  ]);
  /** Only the app backend origin — not arbitrary localhost / file / data. */
  const isAppOrigin = (urlStr) => {
    if (!urlStr) return false;
    return urlStr.startsWith(BACKEND_URL) || urlStr === `${BACKEND_URL}/`;
  };
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents?.getURL?.() || "";
    callback(isAppOrigin(url) && ALLOWED.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const url = webContents?.getURL?.() || requestingOrigin || "";
    return isAppOrigin(url) && ALLOWED.has(permission);
  });

  // CSP for the loaded app page (loopback backend serves the HUD).
  // Skip the desktop hands overlay — it is a transparent local viz surface.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const url = details.url || "";
    if (url.includes("desktop-overlay")) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    const headers = { ...details.responseHeaders };
    // MediaPipe Hands loads vision WASM + JS from jsDelivr; without these
    // connect/script allowances the camera boots but landmarks never arrive
    // and the desktop overlay stays stuck on "idle".
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' blob: mediastream:",
      "font-src 'self' data:",
      `connect-src 'self' blob: data: ws://127.0.0.1:${BACKEND_PORT} ws://localhost:${BACKEND_PORT} http://127.0.0.1:${BACKEND_PORT} http://localhost:${BACKEND_PORT} https://cdn.jsdelivr.net`,
      "worker-src 'self' blob: https://cdn.jsdelivr.net",
      "child-src 'self' blob:",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join("; ");
    headers["Content-Security-Policy"] = [csp];
    callback({ responseHeaders: headers });
  });
}

// ── main window ───────────────────────────────────────────────────────────

function boundsStorePath() {
  return path.join(app.getPath("userData"), "window-bounds.json");
}

function loadStoredBounds() {
  try {
    const raw = fs.readFileSync(boundsStorePath(), "utf-8");
    const j = JSON.parse(raw);
    if (j && typeof j === "object") return j;
  } catch { /* missing or corrupt — ignore */ }
  return {};
}

function saveStoredBounds(patch) {
  try {
    const cur = loadStoredBounds();
    const next = { ...cur, ...patch };
    fs.writeFileSync(boundsStorePath(), JSON.stringify(next));
  } catch { /* disk full / readonly — non-fatal */ }
}

function persistCurrentBounds() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
  try {
    const b = mainWindow.getBounds();
    saveStoredBounds({ full: b });
  } catch { /* noop */ }
}

/** Center a sized window on the primary work area. */
function centeredOnPrimary(width = FULL_W, height = FULL_H) {
  const a = screen.getPrimaryDisplay().workArea;
  const w = Math.min(Math.max(width, 1024), a.width);
  const h = Math.min(Math.max(height, 700), a.height);
  return {
    width: w,
    height: h,
    x: a.x + Math.round((a.width - w) / 2),
    y: a.y + Math.round((a.height - h) / 2),
  };
}

/**
 * Keep the window usable on a real display.
 * A 1px intersection is not enough — require a visible title-bar region,
 * then clamp into the best work area (fixes DPI / monitor-change restores).
 */
function clampBoundsToDisplays(b) {
  const width = Math.max(1024, b.width || FULL_W);
  const height = Math.max(700, b.height || FULL_H);
  const x = Number.isFinite(b.x) ? b.x : 0;
  const y = Number.isFinite(b.y) ? b.y : 0;

  const displays = screen.getAllDisplays();
  let best = null;
  let bestArea = 0;
  for (const d of displays) {
    const a = d.workArea;
    const x1 = Math.max(x, a.x);
    const y1 = Math.max(y, a.y);
    const x2 = Math.min(x + width, a.x + a.width);
    const y2 = Math.min(y + height, a.y + a.height);
    const area = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    if (area > bestArea) {
      bestArea = area;
      best = a;
    }
  }

  const minVisibleW = Math.min(280, width);
  const minVisibleH = Math.min(120, height);
  if (!best || bestArea < minVisibleW * minVisibleH) {
    return centeredOnPrimary(width, height);
  }

  let w = Math.min(width, best.width);
  let h = Math.min(height, best.height);
  let nx = x;
  let ny = y;
  if (nx + w > best.x + best.width) nx = best.x + best.width - w;
  if (ny + h > best.y + best.height) ny = best.y + best.height - h;
  if (nx < best.x) nx = best.x;
  if (ny < best.y) ny = best.y;
  return { x: nx, y: ny, width: w, height: h };
}

function pickInitialBounds() {
  const store = loadStoredBounds();
  // Prefer the flat "full" key; also accept a legacy top-level bounds object
  // that has width/height directly (older single-mode saves).
  const saved = store.full && store.full.width ? store.full
    : (store.width ? store : null);
  if (!saved) return centeredOnPrimary();
  return clampBoundsToDisplays(saved);
}

function ensureMainWindowOnScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
  try {
    const cur = mainWindow.getBounds();
    const next = clampBoundsToDisplays(cur);
    if (
      next.x !== cur.x ||
      next.y !== cur.y ||
      next.width !== cur.width ||
      next.height !== cur.height
    ) {
      mainWindow.setBounds(next, false);
      saveStoredBounds({ full: next });
      console.log("[electron] repositioned window on-screen", next);
    }
  } catch (e) {
    console.warn("[electron] ensureMainWindowOnScreen failed", e);
  }
}

function createWindow() {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  mainWindow = new BrowserWindow({
    width,
    height,
    x: display.bounds.x,
    y: display.bounds.y,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: "#121417",
    show: false,
    frame: false,
    transparent: false,
    fullscreen: true,
    simpleFullscreen: process.platform === "darwin",
    titleBarStyle: "hidden",
    autoHideMenuBar: true,
    resizable: true,
    maximizable: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  try {
    mainWindow.webContents.setBackgroundThrottling(false);
  } catch { /* older Electron */ }

  mainWindow.once("ready-to-show", () => {
    try { mainWindow.setFullScreen(true); } catch { /* noop */ }
    mainWindow.show();
    mainWindow.focus();
  });

  // Stay borderless fullscreen whenever shown.
  mainWindow.on("show", () => {
    try {
      if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
    } catch { /* noop */ }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // External https only via OS browser; never navigate the app shell away.
    if (/^https:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(BACKEND_URL)) {
      e.preventDefault();
      if (/^https:\/\//i.test(url)) shell.openExternal(url);
    }
  });

  // Close → hide to tray. Quit only via tray menu / isQuiting flag.
  mainWindow.on("close", (e) => {
    if (!isQuiting) {
      e.preventDefault();
      hideWindow();
    }
  });

  mainWindow.on("show", rebuildTrayMenu);
  mainWindow.on("hide", rebuildTrayMenu);
  mainWindow.on("closed", () => { mainWindow = null; });

  // Persist bounds — debounced via setTimeout to coalesce the rapid stream
  // of `resize` / `move` events Windows fires during a drag.
  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; persistCurrentBounds(); }, 250);
  };
  mainWindow.on("resize", scheduleSave);
  mainWindow.on("move", scheduleSave);
  mainWindow.on("maximize", scheduleSave);
  mainWindow.on("unmaximize", scheduleSave);

  // HUD interaction: no OS context menu on right-click / long-press.
  mainWindow.webContents.on("context-menu", (e) => {
    e.preventDefault();
  });
}

async function loadApp() {
  if (!mainWindow) return;
  const ok = await waitForBackend(60000);
  if (!ok) {
    mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(
      `<html><body style="background:#03070f;color:#7dd3fc;font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;">
        <div style="text-align:center">
          <div style="font-size:14px;letter-spacing:0.4em;opacity:0.6">J.A.R.V.I.S.</div>
          <div style="font-size:22px;margin-top:12px">${backendExitCode !== null
            ? `backend stopped during startup (exit code ${backendExitCode})`
            : `backend not responding on ${BACKEND_URL}`}</div>
          <div style="font-size:12px;margin-top:24px;opacity:0.7;line-height:1.8">
            Details: run-app.log and data\\logs in the JARVIS folder.<br/>
            Common fixes: re-run setup.bat &middot; close other JARVIS windows (port ${BACKEND_PORT}) &middot; run.bat to see errors live.<br/>
            Then reload with Ctrl+R.</div>
        </div>
      </body></html>`
    )}`);
    return;
  }
  // Bust Chromium HTTP cache so web/dist rebuilds always show up.
  try {
    await mainWindow.webContents.session.clearCache();
  } catch (e) {
    console.warn("[electron] clearCache failed", e);
  }
  mainWindow.loadURL(`${BACKEND_URL}/?_=${Date.now()}`);
}

// ── IPC ───────────────────────────────────────────────────────────────────

function virtualDisplayBounds() {
  const displays = screen.getAllDisplays();
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const d of displays) {
    const b = d.bounds;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (!Number.isFinite(minX)) {
    const p = screen.getPrimaryDisplay().bounds;
    return { x: p.x, y: p.y, width: p.width, height: p.height };
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function overlayHtmlCandidates() {
  return [
    path.join(PROJECT_ROOT, "web", "dist", "desktop-overlay.html"),
    path.join(PROJECT_ROOT, "web", "public", "desktop-overlay.html"),
  ];
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow;
  const bounds = virtualDisplayBounds();
  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: Math.max(100, bounds.width),
    height: Math.max(100, bounds.height),
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // focusable:true — Windows often fails to paint transparent always-on-top
    // windows that are created focusable:false.
    focusable: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    fullscreen: false,
    simpleFullscreen: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "overlay-preload.cjs"),
      backgroundThrottling: false,
    },
  });

  const applyTopmost = () => {
    try {
      overlayWindow.setAlwaysOnTop(true, "screen-saver", 1);
    } catch {
      try { overlayWindow.setAlwaysOnTop(true, "screen-saver"); }
      catch { overlayWindow.setAlwaysOnTop(true); }
    }
    try {
      overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch { /* noop */ }
    // Click-through except CSS pointer-events:auto (control chip).
    try {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    } catch {
      overlayWindow.setIgnoreMouseEvents(true);
    }
  };
  applyTopmost();

  overlayWindow.once("ready-to-show", () => {
    if (!overlayWanted || !overlayWindow || overlayWindow.isDestroyed()) return;
    try { overlayWindow.setBounds(virtualDisplayBounds()); } catch { /* noop */ }
    applyTopmost();
    overlayWindow.showInactive();
    console.log("[electron] desktop hands overlay ready", overlayWindow.getBounds());
  });

  overlayWindow.webContents.on("did-fail-load", (_e, code, desc, url) => {
    console.error("[electron] overlay failed to load", code, desc, url);
  });

  // Prefer local file (works even if backend SPA routing hiccups), else HTTP.
  const local = overlayHtmlCandidates().find((p) => fs.existsSync(p));
  if (local) {
    overlayWindow.loadFile(local);
  } else {
    overlayWindow.loadURL(`${BACKEND_URL}/desktop-overlay.html`);
  }
  overlayWindow.on("closed", () => { overlayWindow = null; });
  return overlayWindow;
}

function voiceOverlayHtmlCandidates() {
  return [
    path.join(PROJECT_ROOT, "web", "dist", "voice-overlay.html"),
    path.join(PROJECT_ROOT, "web", "public", "voice-overlay.html"),
  ];
}

function createVoiceOverlayWindow() {
  if (voiceOverlayWindow && !voiceOverlayWindow.isDestroyed()) return voiceOverlayWindow;
  const display = screen.getPrimaryDisplay();
  const { width, height, x, y } = display.workArea;
  const w = 380;
  const h = 96;
  voiceOverlayWindow = new BrowserWindow({
    x: x + width - w - 12,
    y: y + height - h - 12,
    width: w,
    height: h,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "voice-overlay-preload.cjs"),
      backgroundThrottling: false,
    },
  });

  try {
    voiceOverlayWindow.setAlwaysOnTop(true, "screen-saver", 1);
  } catch {
    try { voiceOverlayWindow.setAlwaysOnTop(true, "screen-saver"); }
    catch { voiceOverlayWindow.setAlwaysOnTop(true); }
  }
  try {
    voiceOverlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch { /* noop */ }

  const local = voiceOverlayHtmlCandidates().find((p) => fs.existsSync(p));
  if (local) voiceOverlayWindow.loadFile(local);
  else voiceOverlayWindow.loadURL(`${BACKEND_URL}/voice-overlay.html`);

  voiceOverlayWindow.on("closed", () => { voiceOverlayWindow = null; });
  return voiceOverlayWindow;
}

function openVoiceOverlay() {
  voiceOverlayWanted = true;
  const win = createVoiceOverlayWindow();
  if (!win.isVisible()) win.showInactive();
}

function closeVoiceOverlay() {
  voiceOverlayWanted = false;
  if (voiceOverlayWindow && !voiceOverlayWindow.isDestroyed()) {
    voiceOverlayWindow.hide();
  }
}

function openDesktopOverlay() {
  overlayWanted = true;
  const win = createOverlayWindow();
  try { win.setBounds(virtualDisplayBounds()); } catch { /* noop */ }
  if (!win.isVisible()) {
    // Show now; ready-to-show also shows after first load.
    win.showInactive();
  }
  try {
    win.setAlwaysOnTop(true, "screen-saver", 1);
  } catch {
    win.setAlwaysOnTop(true);
  }
  console.log("[electron] desktop hands overlay open requested");
}

function closeDesktopOverlay() {
  overlayWanted = false;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.hide();
  }
}

function venvPython() {
  return process.platform === "win32"
    ? path.join(PROJECT_ROOT, "venv", "Scripts", "python.exe")
    : path.join(PROJECT_ROOT, "venv", "bin", "python");
}

function ensureInjectWorker() {
  if (injectProc && injectProc.exitCode == null) return injectProc;
  const py = venvPython();
  if (!fs.existsSync(py)) {
    console.error("[electron] inject worker: venv python missing", py);
    return null;
  }
  injectProc = spawn(py, ["-m", "jarvis.integrations.desktop_control.inject_worker"], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    // CREATE_NO_WINDOW — keep a console from flashing on each restart.
    ...(process.platform === "win32" ? { creationFlags: 0x08000000 } : {}),
  });
  injectBuf = "";
  injectProc.stdout.on("data", (chunk) => {
    injectBuf += chunk.toString("utf8");
    let idx;
    while ((idx = injectBuf.indexOf("\n")) >= 0) {
      const line = injectBuf.slice(0, idx).trim();
      injectBuf = injectBuf.slice(idx + 1);
      if (line) console.log("[inject]", line);
    }
  });
  injectProc.stderr.on("data", (chunk) => {
    console.warn("[inject:err]", chunk.toString("utf8"));
  });
  injectProc.on("exit", (code) => {
    console.log("[electron] inject worker exited", code);
    injectProc = null;
  });
  console.log("[electron] inject worker started pid=", injectProc.pid);
  return injectProc;
}

function stopInjectWorker() {
  injectArmed = false;
  if (!injectProc) return;
  try {
    injectProc.stdin.write(JSON.stringify({ op: "release" }) + "\n");
    injectProc.stdin.write(JSON.stringify({ op: "cursor_show" }) + "\n");
  } catch { /* noop */ }
  try {
    injectProc.kill();
  } catch { /* noop */ }
  injectProc = null;
}

function writeInjectRaw(op) {
  if (!op || !op.op) return;
  const proc = ensureInjectWorker();
  if (!proc || !proc.stdin || !proc.stdin.writable) return;
  try {
    proc.stdin.write(JSON.stringify(op) + "\n");
  } catch (e) {
    console.warn("[electron] inject write failed", e);
  }
}

function sendInjectOp(op) {
  if (!injectArmed) return;
  writeInjectRaw(op);
}

function installIpc() {
  ipcMain.on("jarvis:wake", () => {
    // Renderer detected the wake word — bring the HUD forward.
    showWindow();
  });
  ipcMain.on("jarvis:show", () => showWindow());
  ipcMain.on("jarvis:hide", () => hideWindow());
  ipcMain.on("jarvis:toggle-visibility", () => toggleVisibility());

  ipcMain.on("jarvis:desktop-overlay-open", () => openDesktopOverlay());
  ipcMain.on("jarvis:desktop-overlay-close", () => closeDesktopOverlay());
  ipcMain.handle("jarvis:virtual-screen", () => virtualDisplayBounds());
  ipcMain.on("jarvis:desktop-inject-arm", (_e, payload) => {
    const armed = !!(payload && payload.armed);
    injectArmed = armed;
    if (armed) {
      ensureInjectWorker();
      writeInjectRaw({ op: "cursor_hide" });
      console.log("[electron] desktop inject ARMED");
    } else {
      writeInjectRaw({ op: "release" });
      writeInjectRaw({ op: "win_drop" });
      writeInjectRaw({ op: "cursor_show" });
      console.log("[electron] desktop inject disarmed");
    }
  });
  ipcMain.on("jarvis:desktop-input", (_e, op) => {
    sendInjectOp(op);
  });
  ipcMain.on("jarvis:hands-active", (_e, active) => {
    // Prevent OS/app suspension while the webcam tracker must keep running.
    try {
      if (active && handsPowerBlockerId == null) {
        handsPowerBlockerId = powerSaveBlocker.start("prevent-app-suspension");
      } else if (!active && handsPowerBlockerId != null) {
        powerSaveBlocker.stop(handsPowerBlockerId);
        handsPowerBlockerId = null;
      }
    } catch (e) {
      console.warn("[electron] powerSaveBlocker", e);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.setBackgroundThrottling(false); } catch { /* noop */ }
    }
  });
  ipcMain.on("jarvis:hands-overlay-frame", (_e, frame) => {
    if (!overlayWanted) return;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send("jarvis:overlay-frame", frame);
    }
  });
  ipcMain.on("jarvis:desktop-overlay-meta", (_e, meta) => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send("jarvis:overlay-meta", meta);
    }
  });
  ipcMain.on("jarvis:overlay-action", (_e, payload) => {
    // Forward overlay chip actions to the main HUD renderer.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("jarvis:desktop-overlay-action", payload);
    }
  });

  ipcMain.on("jarvis:voice-overlay-open", () => openVoiceOverlay());
  ipcMain.on("jarvis:voice-overlay-close", () => closeVoiceOverlay());
  ipcMain.on("jarvis:voice-overlay-state", (_e, state) => {
    const active = !!(state && state.active);
    if (active) openVoiceOverlay();
    else closeVoiceOverlay();
    if (voiceOverlayWindow && !voiceOverlayWindow.isDestroyed()) {
      voiceOverlayWindow.webContents.send("jarvis:voice-overlay-state", state || { active: false });
    }
  });
  ipcMain.on("jarvis:voice-overlay-action", (_e, payload) => {
    const action = payload && payload.action;
    if (action === "expand") {
      showWindow();
      closeVoiceOverlay();
    } else if (action === "stop") {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("jarvis:voice-overlay-action", { action: "stop" });
      }
    }
  });
}

// ── global shortcuts ─────────────────────────────────────────────────────

function installShortcuts() {
  const accel = "CommandOrControl+Shift+Space";
  const ok = globalShortcut.register(accel, toggleVisibility);
  if (!ok) console.warn("[electron] failed to register", accel);

  // Barehands 2.0 emergency stop — always available while Electron is running.
  const stopAccel = "CommandOrControl+Shift+Alt+Escape";
  if (!globalShortcut.register(stopAccel, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("jarvis:desktop-emergency-stop");
    }
  })) {
    console.warn("[electron] failed to register", stopAccel);
  }

  const pauseAccel = "CommandOrControl+Shift+Alt+P";
  if (!globalShortcut.register(pauseAccel, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("jarvis:desktop-overlay-action", {
        action: "toggle-pause",
      });
    }
  })) {
    console.warn("[electron] failed to register", pauseAccel);
  }

  const modeAccel = "CommandOrControl+Shift+Alt+M";
  if (!globalShortcut.register(modeAccel, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("jarvis:desktop-overlay-action", {
        action: "cycle-mode",
      });
    }
  })) {
    console.warn("[electron] failed to register", modeAccel);
  }
}

// ── lifecycle ─────────────────────────────────────────────────────────────

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());

    app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    installPermissionHandlers();
    installIpc();
    startBackend();
    createWindow();
    createTray();
    installShortcuts();
    loadApp();

    const refitOverlay = () => {
      if (overlayWanted && overlayWindow && !overlayWindow.isDestroyed()) {
        try { overlayWindow.setBounds(virtualDisplayBounds()); } catch { /* noop */ }
      }
    };
    const onDisplayChange = () => {
      refitOverlay();
      ensureMainWindowOnScreen();
    };
    screen.on("display-added", onDisplayChange);
    screen.on("display-removed", onDisplayChange);
    screen.on("display-metrics-changed", onDisplayChange);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        loadApp();
      } else {
        showWindow();
      }
    });
  });
}

app.on("window-all-closed", (e) => {
  // Do NOT quit when window closes — tray keeps the app alive.
  e.preventDefault?.();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("before-quit", () => {
  isQuiting = true;
  persistCurrentBounds();
  stopInjectWorker();
  closeDesktopOverlay();
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try { overlayWindow.destroy(); } catch { /* ignore */ }
    overlayWindow = null;
  }
  if (backend) {
    try { backend.kill(); } catch { /* ignore */ }
    backend = null;
  }
});
