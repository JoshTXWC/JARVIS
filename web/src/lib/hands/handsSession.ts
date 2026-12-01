/**
 * Start / stop Hands sessions with the correct desktop-control wiring.
 *
 * TopBar historically only flipped `gestureEnabled`, which opens the
 * desktop skeleton overlay (desktopOverlayEnabled defaults true) but
 * never arms OS injection — so users saw hands outside JARVIS with no
 * cursor / click / scroll. This helper keeps camera + inject in sync.
 */
import { useStore } from "../store";
import {
  requestDesktopOverlay,
  sendDesktopControlAction,
  setDesktopInjectArmed,
} from "./desktopBridge";

export type HandsSessionMode = "hud" | "precision";

/** Enable camera tracking + optional OS desktop control. */
export function startHandsSession(mode: HandsSessionMode = "precision") {
  const st = useStore.getState();
  st.setGestureEnabled(true);
  st.setDesktopPaused(false);

  if (mode === "precision") {
    st.setDesktopControlEnabled(true);
    st.setDesktopControlMode("precision");
    st.setDesktopOverlayEnabled(true);
    setDesktopInjectArmed(true);
    requestDesktopOverlay(true);
    void sendDesktopControlAction("enable", { enabled: true });
    void sendDesktopControlAction("mode", { mode: "precision" });
    void sendDesktopControlAction("pause", { paused: false });
    window.jarvis?.send?.("jarvis:desktop-overlay-meta", {
      mode: "precision",
      viz_mode: st.desktopVizMode,
      paused: false,
    });
  } else {
    // In-app DOM gestures only — no OS mouse injection.
    st.setDesktopControlEnabled(true);
    st.setDesktopControlMode("hud");
    st.setDesktopOverlayEnabled(false);
    setDesktopInjectArmed(false);
    requestDesktopOverlay(false);
    void sendDesktopControlAction("enable", { enabled: true });
    void sendDesktopControlAction("mode", { mode: "hud" });
  }
}

/** Tear down camera, overlay, and OS injection. */
export function stopHandsSession() {
  const st = useStore.getState();
  st.setGestureEnabled(false);
  st.setDesktopControlEnabled(false);
  st.setDesktopPaused(true);
  st.setDesktopOverlayEnabled(false);
  setDesktopInjectArmed(false);
  requestDesktopOverlay(false);
  void sendDesktopControlAction("pause", { paused: true });
  void sendDesktopControlAction("enable", { enabled: false });
  window.jarvis?.send?.("jarvis:desktop-overlay-meta", {
    mode: "hud",
    paused: true,
  });
}

/** Switch between HUD (in-app) and Precision (system-wide) while Hands stays on. */
export function setHandsControlMode(mode: HandsSessionMode) {
  const st = useStore.getState();
  if (!st.gestureEnabled) {
    startHandsSession(mode);
    return;
  }
  st.setDesktopControlEnabled(true);
  st.setDesktopControlMode(mode);
  st.setDesktopPaused(false);
  if (mode === "precision") {
    st.setDesktopOverlayEnabled(true);
    setDesktopInjectArmed(true);
    requestDesktopOverlay(true);
    void sendDesktopControlAction("enable", { enabled: true });
    void sendDesktopControlAction("mode", { mode: "precision" });
    void sendDesktopControlAction("pause", { paused: false });
  } else {
    st.setDesktopOverlayEnabled(false);
    setDesktopInjectArmed(false);
    requestDesktopOverlay(false);
    void sendDesktopControlAction("mode", { mode: "hud" });
  }
  window.jarvis?.send?.("jarvis:desktop-overlay-meta", {
    mode,
    viz_mode: st.desktopVizMode,
    paused: false,
  });
}
