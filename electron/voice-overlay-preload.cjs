/**
 * Preload for the floating voice chip overlay.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("jarvisVoiceOverlay", {
  onState: (cb) => {
    const wrapped = (_e, state) => cb(state);
    ipcRenderer.on("jarvis:voice-overlay-state", wrapped);
    return () => ipcRenderer.removeListener("jarvis:voice-overlay-state", wrapped);
  },
  send: (action, payload) => {
    ipcRenderer.send("jarvis:voice-overlay-action", { action, ...(payload || {}) });
  },
});
