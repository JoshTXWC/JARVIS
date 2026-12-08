# J.A.R.V.I.S.

**Just A Rather Very Intelligent System** — a Windows desktop app for hands-free computer control.

JARVIS combines **BareHands** gesture control (point, pinch-click, drag, scroll across any window) with a floating orb that listens for **“Hey JARVIS”** and types speech into the focused text field. Tracking runs locally through Electron + a Python backend; the hands overlay stays transparent over your desktop.

---

## How to run

### Requirements

- Windows 10 or 11
- Python 3.10–3.13 (3.12 recommended)
- [Node.js](https://nodejs.org/) 20 LTS or newer
- A webcam (for BareHands)
- Microphone (for “Hey JARVIS” dictation)

### First-time setup

```bat
git clone https://github.com/JoshTXWC/JARVIS.git
cd JARVIS
setup.bat
```

`setup.bat` creates the Python virtual environment, installs dependencies, and prepares the web UI / Electron shell. It is safe to re-run.

### Launch

```bat
run-app.bat
```

That starts the local backend and opens the JARVIS desktop shell (settings window + floating orb + optional transparent hands overlay).

| Command | What it does |
| --- | --- |
| `run-app.bat` | Full Electron desktop app (recommended) |
| `run.bat` | Backend only → http://127.0.0.1:7341 |
| `run-dev.bat` | Frontend hot-reload for UI work |

---

## Team

| Name | GitHub |
| --- | --- |
| Joshua Woodmansee | [JoshTXWC](https://github.com/JoshTXWC) |
| Dix01 | [Dix01](https://github.com/Dix01) |
| baikai | [baikai](https://github.com/baikai) |
| meaqua9420 | [meaqua9420](https://github.com/meaqua9420) |

Repository: [https://github.com/JoshTXWC/JARVIS](https://github.com/JoshTXWC/JARVIS)

---

## Important setup instructions

1. **Run `setup.bat` before the first launch.** Without the `venv` and Electron `node_modules`, `run-app.bat` will fail or try to repair itself.
2. **Grant camera and microphone permissions** when Windows / Electron prompts you. BareHands needs the webcam; wake-word dictation needs the mic.
3. **Enable Desktop mode in settings** (BareHands → Desktop) to control the cursor on other apps. Point to move; pinch thumb to index to click; raise **both open palms for 3 seconds** to open the actions menu (pause, on-screen keyboard, etc.).
4. **Say “Hey JARVIS”** to wake the orb, then speak — transcribed text is typed into whatever field is focused. Click a text field first.
5. **Optional:** copy `.env.example` to `.env` if you use cloud model keys or `GITHUB_TOKEN`. Local BareHands + dictation do not require cloud keys.
6. **STT** uses the local Whisper stack installed by setup. The first speech request may take longer while models load.
7. **Troubleshooting**
   - Backend won’t start: check `run-app.log` and `data\logs` in the project folder.
   - Port in use: close other JARVIS windows (default port `7341`).
   - Electron missing: from `electron\`, run `npm install`.
   - Stale UI: delete `web\dist` or set `JARVIS_FORCE_WEB_BUILD=1` and run `run-app.bat` again.

### Useful hotkeys

| Hotkey | Action |
| --- | --- |
| `Ctrl+Shift+Space` | Show / hide settings |
| `Ctrl+Shift+Alt+M` | Toggle BareHands Desktop |
| `Ctrl+Shift+Alt+P` | Pause / resume BareHands |
| `Ctrl+Shift+Alt+Esc` | Emergency stop |

Close the settings window to hide to the tray; quit from the tray menu.
