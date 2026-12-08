/**
 * J.A.R.V.I.S. — Electron shell (BareHands Desktop).
 *
 * Two interactive surfaces plus a click-through hands viz overlay:
 *   • Settings window — BareHands + dictation prefs (hide-to-tray)
 *   • Float window — always-on-top draggable orb + mic for OS dictation
 *   • Desktop overlay — skeleton / cursor feedback (click-through)
 *
 * Global hotkey CommandOrControl+Shift+Space toggles the settings window.
 */
const { app, BrowserWindow, Menu, Tray, globalShortcut, ipcMain, nativeImage, screen, session, shell, powerMonitor, powerSaveBlocker } = require("electron");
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

const SETTINGS_W = 440;
const SETTINGS_H = 720;
const FLOAT_W = 280;
const FLOAT_H = 280;

let mainWindow = null;
let floatWindow = null;
let overlayWindow = null;
let backend = null;
let tray = null;
let isQuiting = false;
let overlayWanted = false;
let floatWanted = true;
let handsPowerBlockerId = null;
let injectProc = null;
let injectArmed = false;
let injectWatchdog = null;
let lastHandsFrameAt = 0;
let gestureInputHeld = false;
let overlayMeta = null;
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
    if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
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
  const floatVisible = floatWindow && !floatWindow.isDestroyed() && floatWindow.isVisible();
  const menu = Menu.buildFromTemplate([
    {
      label: isVisible ? "Hide settings" : "Show settings",
      click: () => (isVisible ? hideWindow() : showWindow()),
    },
    {
      label: floatVisible ? "Hide orb" : "Show orb",
      click: () => (floatVisible ? hideFloatWindow() : showFloatWindow()),
    },
    { type: "separator" },
    {
      label: "Toggle settings (Ctrl+Shift+Space)",
      click: () => toggleVisibility(),
    },
    {
      label: "Toggle dictation mic (Ctrl+Shift+Alt+D)",
      click: () => desktopAction("toggle-dictation"),
    },
    ...(process.platform === "win32" ? [
      {
        label: "Toggle BareHands Desktop (Ctrl+Shift+Alt+M)",
        click: () => desktopAction("toggle-desktop"),
      },
      {
        label: "Pause / resume BareHands (Ctrl+Shift+Alt+P)",
        click: () => desktopAction("toggle-pause"),
      },
      { label: "Stop BareHands", click: stopDesktopFromShell },
    ] : []),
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
    tray.setToolTip("JARVIS BareHands");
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
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
  try {
    const b = mainWindow.getBounds();
    saveStoredBounds({ settings: b });
  } catch { /* noop */ }
}

function persistFloatBounds() {
  if (!floatWindow || floatWindow.isDestroyed()) return;
  try {
    saveStoredBounds({ float: floatWindow.getBounds() });
  } catch { /* noop */ }
}

/** Center a sized window on the primary work area. */
function centeredOnPrimary(width = SETTINGS_W, height = SETTINGS_H, minW = 360, minH = 480) {
  const a = screen.getPrimaryDisplay().workArea;
  const w = Math.min(Math.max(width, minW), a.width);
  const h = Math.min(Math.max(height, minH), a.height);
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
function clampBoundsToDisplays(b, fallbackW = SETTINGS_W, fallbackH = SETTINGS_H) {
  const width = Math.max(280, b.width || fallbackW);
  const height = Math.max(160, b.height || fallbackH);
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

  const minVisibleW = Math.min(120, width);
  const minVisibleH = Math.min(80, height);
  if (!best || bestArea < minVisibleW * minVisibleH) {
    return centeredOnPrimary(width, height, 120, 80);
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
  const saved = store.settings && store.settings.width ? store.settings
    : (store.full && store.full.width ? null : null);
  if (!saved) return centeredOnPrimary(SETTINGS_W, SETTINGS_H);
  // Ignore legacy fullscreen HUD saves — force compact settings size.
  if (saved.width >= 1000 || saved.height >= 800) {
    return centeredOnPrimary(SETTINGS_W, SETTINGS_H);
  }
  return clampBoundsToDisplays(saved, SETTINGS_W, SETTINGS_H);
}

function pickFloatBounds() {
  const store = loadStoredBounds();
  const saved = store.float && store.float.width ? store.float : null;
  if (saved) return clampBoundsToDisplays(
    { ...saved, width: FLOAT_W, height: FLOAT_H },
    FLOAT_W,
    FLOAT_H,
  );
  const a = screen.getPrimaryDisplay().workArea;
  return {
    width: FLOAT_W,
    height: FLOAT_H,
    x: a.x + a.width - FLOAT_W - 28,
    y: a.y + a.height - FLOAT_H - 48,
  };
}

function ensureMainWindowOnScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
  try {
    const cur = mainWindow.getBounds();
    const next = clampBoundsToDisplays(cur, SETTINGS_W, SETTINGS_H);
    if (
      next.x !== cur.x ||
      next.y !== cur.y ||
      next.width !== cur.width ||
      next.height !== cur.height
    ) {
      mainWindow.setBounds(next, false);
      saveStoredBounds({ settings: next });
      console.log("[electron] repositioned settings on-screen", next);
    }
  } catch (e) {
    console.warn("[electron] ensureMainWindowOnScreen failed", e);
  }
}

function createWindow() {
  const bounds = pickInitialBounds();
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 380,
    minHeight: 520,
    backgroundColor: "#080D14",
    show: false,
    frame: false,
    transparent: false,
    fullscreen: false,
    titleBarStyle: "hidden",
    autoHideMenuBar: true,
    resizable: true,
    maximizable: false,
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
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("render-process-gone", () => {
    disarmDesktop();
    closeDesktopOverlay();
  });
  mainWindow.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (!inPlace && mainFrame) {
      disarmDesktop();
      closeDesktopOverlay();
    }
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

  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; persistCurrentBounds(); }, 250);
  };
  mainWindow.on("resize", scheduleSave);
  mainWindow.on("move", scheduleSave);

  mainWindow.webContents.on("context-menu", (e) => {
    e.preventDefault();
  });
}

function createFloatWindow() {
  if (floatWindow && !floatWindow.isDestroyed()) return floatWindow;
  const bounds = pickFloatBounds();
  floatWindow = new BrowserWindow({
    ...bounds,
    width: FLOAT_W,
    height: FLOAT_H,
    minWidth: FLOAT_W,
    minHeight: FLOAT_H,
    maxWidth: FLOAT_W,
    maxHeight: FLOAT_H,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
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
      backgroundThrottling: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  try {
    floatWindow.setAlwaysOnTop(true, "screen-saver", 1);
  } catch {
    floatWindow.setAlwaysOnTop(true);
  }
  try {
    floatWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch { /* noop */ }
  ensureWindowCapturable(floatWindow);

  floatWindow.once("ready-to-show", () => {
    if (!floatWanted || !floatWindow || floatWindow.isDestroyed()) return;
    floatWindow.showInactive();
    ensureWindowCapturable(floatWindow);
  });

  floatWindow.on("close", (e) => {
    if (!isQuiting) {
      e.preventDefault();
      hideFloatWindow();
    }
  });
  floatWindow.on("show", rebuildTrayMenu);
  floatWindow.on("hide", rebuildTrayMenu);
  floatWindow.on("closed", () => { floatWindow = null; });

  let saveTimer = null;
  floatWindow.on("move", () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; persistFloatBounds(); }, 250);
  });

  floatWindow.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(BACKEND_URL)) e.preventDefault();
  });
  floatWindow.webContents.on("context-menu", (e) => e.preventDefault());

  return floatWindow;
}

function showFloatWindow() {
  floatWanted = true;
  const win = createFloatWindow();
  if (!win.webContents.getURL()) {
    // URL set in loadFloat after backend is up.
  }
  if (!win.isVisible()) win.showInactive();
  try { win.setAlwaysOnTop(true, "screen-saver", 1); } catch { win.setAlwaysOnTop(true); }
  rebuildTrayMenu();
}

function hideFloatWindow() {
  floatWanted = false;
  if (floatWindow && !floatWindow.isDestroyed()) floatWindow.hide();
  rebuildTrayMenu();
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
  const stamp = Date.now();
  mainWindow.loadURL(`${BACKEND_URL}/?surface=settings&_=${stamp}`);
  createFloatWindow();
  if (floatWindow && !floatWindow.isDestroyed()) {
    floatWindow.loadURL(`${BACKEND_URL}/?surface=float&_=${stamp}`);
    if (floatWanted) {
      floatWindow.once("ready-to-show", () => {
        if (floatWanted && floatWindow && !floatWindow.isDestroyed()) {
          floatWindow.showInactive();
        }
      });
      // If already loaded from a prior session path, show now.
      if (!floatWindow.webContents.isLoading()) floatWindow.showInactive();
    }
  }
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

function sendOverlayMeta() {
  if (!overlayMeta || !overlayWindow || overlayWindow.isDestroyed()) return;
  const virtual = virtualDisplayBounds();
  const primary = screen.getPrimaryDisplay().workArea;
  overlayWindow.webContents.send("jarvis:overlay-meta", {
    ...overlayMeta,
    chipPosition: { x: primary.x - virtual.x + 16, y: primary.y - virtual.y + primary.height - 76 },
  });
}

function overlayHtmlCandidates() {
  return [
    path.join(PROJECT_ROOT, "web", "dist", "desktop-overlay.html"),
    path.join(PROJECT_ROOT, "web", "public", "desktop-overlay.html"),
  ];
}

/**
 * Transparent Electron windows set WS_EX_NOREDIRECTIONBITMAP on Windows, so
 * Desktop Duplication / Win+G / many OBS modes never see them. Use an opaque
 * black HWND + color-key (#000000) instead: landmarks stay visible and capturable,
 * black clears punch through to the desktop.
 */
function ensureOverlayCapturable(win) {
  if (!win || win.isDestroyed()) return;
  try { win.setContentProtection(false); } catch { /* noop */ }
  if (process.platform !== "win32") return;
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf || !buf.length) return;
    const hwnd = buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
    // Write a tiny script so here-strings / newlines stay intact.
    const scriptPath = path.join(require("os").tmpdir(), "jarvis-overlay-capture.ps1");
    const ps = [
      "Add-Type -TypeDefinition @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class JarvisOverlayWin {",
      "  [DllImport(\"user32.dll\")] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);",
      "  [DllImport(\"user32.dll\")] public static extern int GetWindowLong(IntPtr h, int n);",
      "  [DllImport(\"user32.dll\")] public static extern int SetWindowLong(IntPtr h, int n, int v);",
      "  [DllImport(\"user32.dll\")] public static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);",
      "}",
      "'@",
      `$h = [IntPtr]${hwnd}`,
      "[void][JarvisOverlayWin]::SetWindowDisplayAffinity($h, 0)",
      "$ex = [JarvisOverlayWin]::GetWindowLong($h, -20)",
      "$ex = $ex -bor 0x00080000 -bor 0x00000020 -bor 0x00000080 -bor 0x08000000",
      "[void][JarvisOverlayWin]::SetWindowLong($h, -20, $ex)",
      "[void][JarvisOverlayWin]::SetLayeredWindowAttributes($h, 0, 0, 1)",
    ].join("\n");
    fs.writeFileSync(scriptPath, ps, "utf8");
    spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], {
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    }).unref();
  } catch (e) {
    console.warn("[electron] ensureOverlayCapturable", e);
  }
}

function ensureWindowCapturable(win) {
  if (!win || win.isDestroyed()) return;
  try { win.setContentProtection(false); } catch { /* noop */ }
  if (process.platform !== "win32") return;
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf || !buf.length) return;
    const hwnd = buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
    const ps = [
      "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;",
      "public class JarvisCap{[DllImport(\"user32.dll\")]public static extern bool SetWindowDisplayAffinity(IntPtr h,uint a);}'",
      `;[void][JarvisCap]::SetWindowDisplayAffinity([IntPtr]${hwnd},0)`,
    ].join("");
    spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], {
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    }).unref();
  } catch (e) {
    console.warn("[electron] ensureWindowCapturable", e);
  }
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow;
  const bounds = virtualDisplayBounds();
  // Opaque HWND (not Electron transparent) so Windows includes it in screen capture.
  // Pure black is color-keyed out after show — only landmark pixels remain.
  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: Math.max(100, bounds.width),
    height: Math.max(100, bounds.height),
    frame: false,
    transparent: false,
    backgroundColor: "#000000",
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    fullscreen: false,
    simpleFullscreen: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "overlay-preload.cjs"),
      backgroundThrottling: false,
      offscreen: false,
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
    overlayWindow.setIgnoreMouseEvents(true);
    ensureOverlayCapturable(overlayWindow);
  };
  applyTopmost();

  overlayWindow.once("ready-to-show", () => {
    if (!overlayWanted || !overlayWindow || overlayWindow.isDestroyed()) return;
    try { overlayWindow.setBounds(virtualDisplayBounds()); } catch { /* noop */ }
    applyTopmost();
    overlayWindow.showInactive();
    // Color-key after the HWND exists and is visible.
    setTimeout(() => ensureOverlayCapturable(overlayWindow), 50);
    setTimeout(() => ensureOverlayCapturable(overlayWindow), 400);
    console.log("[electron] desktop hands overlay ready (capture-friendly)", overlayWindow.getBounds());
  });

  overlayWindow.webContents.on("did-finish-load", sendOverlayMeta);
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

function openDesktopOverlay() {
  overlayWanted = true;
  const win = createOverlayWindow();
  try { win.setBounds(virtualDisplayBounds()); } catch { /* noop */ }
  if (!win.isVisible()) {
    // Show now; ready-to-show also shows after first load.
    win.showInactive();
  }
  ensureOverlayCapturable(win);
  setTimeout(() => ensureOverlayCapturable(win), 100);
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
    overlayWindow.webContents.send("jarvis:overlay-frame", { lost: true });
    overlayWindow.hide();
  }
}

function venvPython() {
  return process.platform === "win32"
    ? path.join(PROJECT_ROOT, "venv", "Scripts", "python.exe")
    : path.join(PROJECT_ROOT, "venv", "bin", "python");
}

function ensureInjectWorker() {
  if (injectProc && injectProc.exitCode === null) return injectProc;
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
  const proc = injectProc;
  proc.stdout.on("data", (data) => console.log("[inject]", data.toString("utf8").trim()));
  proc.stderr.on("data", (data) => console.warn("[inject]", data.toString("utf8").trim()));
  const onError = (error) => console.warn("[electron] desktop input worker:", error);
  proc.stdin.on("error", onError);
  proc.on("error", onError);
  proc.on("close", () => {
    if (injectProc !== proc) return;
    injectProc = null;
    if (injectArmed) stopDesktopFromShell();
  });
  return proc;
}

function disarmDesktop() {
  injectArmed = false;
  gestureInputHeld = false;
  clearInterval(injectWatchdog);
  injectWatchdog = null;
  writeInjectRaw({ op: "release" });
}

function stopInjectWorker() {
  disarmDesktop();
  // Closing stdin lets the worker release any held input before exiting.
  injectProc?.stdin.end();
}

function writeInjectRaw(op) {
  if (injectProc?.stdin.writable) injectProc.stdin.write(JSON.stringify(op) + "\n");
}

function armDesktop() {
  if (injectArmed || process.platform !== "win32") return;
  if (!ensureInjectWorker()) {
    stopDesktopFromShell();
    return;
  }
  injectArmed = true;
  lastHandsFrameAt = Date.now();
  injectWatchdog = setInterval(() => {
    if (gestureInputHeld && Date.now() - lastHandsFrameAt > 450) stopDesktopFromShell();
  }, 100);
}

function isAppFrame(event) {
  const url = event?.senderFrame?.url || "";
  return typeof url === "string" && url.startsWith(BACKEND_URL + "/");
}

function inputFromHud(event) {
  return mainWindow && !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    isAppFrame(event);
}

function inputFromAppSurface(event) {
  if (!isAppFrame(event) || event.senderFrame !== event.sender.mainFrame) return false;
  if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) return true;
  if (floatWindow && !floatWindow.isDestroyed() && event.sender === floatWindow.webContents) return true;
  return false;
}

function sendInjectFrame(payload) {
  if (!injectArmed) return;
  const ops = Array.isArray(payload) ? payload : [payload];
  if (ops.length > 8) return;
  lastHandsFrameAt = Date.now();
  for (const op of ops) {
    if (!op || typeof op !== "object") continue;
    if (["move", "win_grab", "win_drag"].includes(op.op)) {
      const hasUv = Number.isFinite(op.u) && Number.isFinite(op.v);
      if (hasUv) {
        const u = Math.max(0, Math.min(1, op.u));
        const v = Math.max(0, Math.min(1, op.v));
        if (op.op === "move") {
          writeInjectRaw({ op: "move_norm", u, v });
        } else if (op.op === "win_grab") {
          const handle = overlayWindow?.getNativeWindowHandle();
          const hwnd = handle?.length === 8 ? handle.readBigUInt64LE().toString() : handle?.readUInt32LE().toString();
          writeInjectRaw({ op: "win_grab_norm", u, v, overlay_hwnd: hwnd });
          gestureInputHeld = true;
        } else {
          writeInjectRaw({ op: "win_drag_norm", u, v });
        }
      } else if (Number.isInteger(op.x) && Number.isInteger(op.y)) {
      const point = screen.dipToScreenPoint({ x: op.x, y: op.y });
      if (op.op === "win_grab") {
        const handle = overlayWindow?.getNativeWindowHandle();
        const hwnd = handle?.length === 8 ? handle.readBigUInt64LE().toString() : handle?.readUInt32LE().toString();
        writeInjectRaw({ op: "win_grab", ...point, overlay_hwnd: hwnd });
        gestureInputHeld = true;
      } else {
        writeInjectRaw({ op: op.op, ...point });
      }
      }
    } else if (["click", "down", "up"].includes(op.op) && ["left", "right"].includes(op.button)) {
      if (op.op !== "click") gestureInputHeld = op.op === "down";
      writeInjectRaw({ op: op.op, button: op.button });
    } else if (op.op === "scroll" && [op.dx, op.dy].every((n) => Number.isInteger(n) && Math.abs(n) <= 5)) {
      writeInjectRaw({ op: "scroll", dx: op.dx, dy: op.dy });
    } else if (op.op === "shortcut" && typeof op.action === "string" && op.action.length <= 24) {
      writeInjectRaw({ op: "shortcut", action: op.action });
    } else if (op.op === "type_text" && typeof op.text === "string") {
      const text = op.text.slice(0, 2000);
      if (text) writeInjectRaw({ op: "type_text", text });
    } else if (op.op === "release" || op.op === "win_drop") {
      gestureInputHeld = false;
      writeInjectRaw({ op: op.op });
    }
  }
}

/** Type into the focused OS field — does not require BareHands armed. */
function typeTextIntoFocus(text) {
  if (typeof text !== "string") return;
  const clipped = text.slice(0, 2000);
  if (!clipped) return;
  // Keep keystrokes out of the orb/settings windows.
  try {
    if (floatWindow && !floatWindow.isDestroyed() && floatWindow.isFocused()) floatWindow.blur();
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) mainWindow.blur();
  } catch { /* noop */ }
  if (!ensureInjectWorker()) {
    console.warn("[electron] type-text: inject worker unavailable");
    return;
  }
  writeInjectRaw({ op: "type_text", text: clipped });
}

function broadcastToSurfaces(channel, payload) {
  for (const win of [mainWindow, floatWindow]) {
    if (win && !win.isDestroyed()) {
      try { win.webContents.send(channel, payload); } catch { /* noop */ }
    }
  }
}

function desktopAction(action) {
  broadcastToSurfaces("jarvis:desktop-overlay-action", { action });
}

function stopDesktopFromShell() {
  disarmDesktop();
  broadcastToSurfaces("jarvis:desktop-emergency-stop");
}

function installIpc() {
  ipcMain.on("jarvis:set-window-mode", () => {
    showWindow();
  });
  ipcMain.on("jarvis:wake", () => {
    showWindow();
  });
  ipcMain.on("jarvis:show", () => showWindow());
  ipcMain.on("jarvis:hide", () => hideWindow());
  ipcMain.on("jarvis:toggle-visibility", () => toggleVisibility());
  ipcMain.on("jarvis:float-show", () => showFloatWindow());
  ipcMain.on("jarvis:float-hide", () => hideFloatWindow());
  ipcMain.on("jarvis:float-blur", (event) => {
    if (!inputFromAppSurface(event)) return;
    if (floatWindow && !floatWindow.isDestroyed()) {
      try { floatWindow.blur(); } catch { /* noop */ }
    }
  });
  ipcMain.on("jarvis:dictation-toggle", (event) => {
    if (!inputFromAppSurface(event)) return;
    showFloatWindow();
    desktopAction("toggle-dictation");
  });
  ipcMain.on("jarvis:type-text", (event, payload) => {
    if (!inputFromAppSurface(event)) return;
    typeTextIntoFocus(payload?.text);
  });

  ipcMain.on("jarvis:desktop-overlay-open", () => openDesktopOverlay());
  ipcMain.on("jarvis:desktop-overlay-close", () => closeDesktopOverlay());
  ipcMain.handle("jarvis:desktop-layout", (event) => inputFromHud(event) ? {
    bounds: virtualDisplayBounds(),
    primaryId: screen.getPrimaryDisplay().id,
    displays: screen.getAllDisplays().map(({ id, bounds }) => ({ id, ...bounds })),
  } : null);
  ipcMain.on("jarvis:desktop-inject-arm", (event, payload) => {
    if (!inputFromHud(event)) return;
    if (payload?.armed === true) armDesktop();
    else disarmDesktop();
  });
  ipcMain.on("jarvis:desktop-input", (event, frame) => {
    if (inputFromHud(event)) sendInjectFrame(frame);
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
  ipcMain.on("jarvis:desktop-overlay-meta", (event, meta) => {
    if (!inputFromHud(event)) return;
    overlayMeta = { ...overlayMeta, ...meta };
    sendOverlayMeta();
  });
}

// ── global shortcuts ─────────────────────────────────────────────────────

function installShortcuts() {
  const accel = "CommandOrControl+Shift+Space";
  const ok = globalShortcut.register(accel, toggleVisibility);
  if (!ok) console.warn("[electron] failed to register", accel);

  if (process.platform === "win32") {
    const shortcuts = [
      ["Control+Shift+Alt+Escape", stopDesktopFromShell],
      ["Control+Shift+Alt+P", () => desktopAction("toggle-pause")],
      ["Control+Shift+Alt+M", () => desktopAction("toggle-desktop")],
      ["Control+Shift+Alt+D", () => desktopAction("toggle-dictation")],
    ];
    for (const [key, action] of shortcuts) {
      if (!globalShortcut.register(key, action)) console.warn("[electron] failed to register", key);
    }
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
    const stopActiveHands = () => { if (injectArmed) stopDesktopFromShell(); };
    powerMonitor.on("suspend", stopActiveHands);
    powerMonitor.on("lock-screen", stopActiveHands);
    loadApp();

    const refitOverlay = () => {
      if (overlayWanted && overlayWindow && !overlayWindow.isDestroyed()) {
        try { overlayWindow.setBounds(virtualDisplayBounds()); } catch { /* noop */ }
      }
    };
    const onDisplayChange = () => {
      if (injectArmed) disarmDesktop();
      mainWindow?.webContents.send("jarvis:desktop-layout-changed");
      refitOverlay();
      sendOverlayMeta();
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
  persistFloatBounds();
  stopInjectWorker();
  closeDesktopOverlay();
  floatWanted = false;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try { overlayWindow.destroy(); } catch { /* ignore */ }
    overlayWindow = null;
  }
  if (floatWindow && !floatWindow.isDestroyed()) {
    try { floatWindow.destroy(); } catch { /* ignore */ }
    floatWindow = null;
  }
  if (backend) {
    try { backend.kill(); } catch { /* ignore */ }
    backend = null;
  }
});
