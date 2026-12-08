/**
 * Compact BareHands settings shell — owns camera tracking for desktop control.
 */
import { useEffect } from "react";
import GestureOverlay from "../HUD/GestureOverlay";
import Settings from "../HUD/Settings";
import { getHealth } from "../../lib/api";
import { setBarehandsMode, setBarehandsPaused } from "../../lib/hands/desktopBridge";
import { useStore } from "../../lib/store";

export default function DesktopShell() {
  const undockPanel = useStore((s) => s.undockPanel);
  const setHealth = useStore((s) => s.setHealth);

  useEffect(() => {
    // Settings is the only panel — keep it open.
    undockPanel("settings");
  }, [undockPanel]);

  useEffect(() => {
    getHealth().then(setHealth).catch(() => undefined);
    const id = setInterval(() => {
      getHealth().then(setHealth).catch(() => undefined);
    }, 30_000);
    return () => clearInterval(id);
  }, [setHealth]);

  useEffect(() => {
    const onOverlayAction = (payload: unknown) => {
      const { action } = (payload ?? {}) as { action?: string };
      const st = useStore.getState();
      if (action === "toggle-pause") setBarehandsPaused(!st.desktopPaused);
      else if (action === "toggle-desktop") {
        setBarehandsMode(st.desktopControlEnabled && st.gestureEnabled ? "off" : "desktop");
      }
      // toggle-dictation is owned by the float orb window.
    };
    const onEmergency = () => {
      if (useStore.getState().desktopControlEnabled) setBarehandsMode("off");
    };
    const offAction = window.jarvis?.on?.("jarvis:desktop-overlay-action", onOverlayAction);
    const offStop = window.jarvis?.on?.("jarvis:desktop-emergency-stop", onEmergency);
    return () => {
      offAction?.();
      offStop?.();
    };
  }, []);

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#080D14] text-jarvis-ice">
      <header
        data-drag-handle
        className="flex h-11 shrink-0 items-center justify-between border-b border-white/10 px-4"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      >
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold tracking-[0.28em] text-cyan-300/80">
            JARVIS
          </span>
          <span className="text-xs text-jarvis-ice/55">BareHands Desktop</span>
        </div>
        <div className="flex items-center gap-1" style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>
          <button
            type="button"
            className="rounded-md px-2 py-1 text-xs text-jarvis-ice/70 hover:bg-white/10 hover:text-jarvis-ice"
            onClick={() => window.jarvis?.send?.("jarvis:hide")}
            title="Hide to tray"
          >
            Hide
          </button>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <Settings />
      </main>

      {/* Headless tracker — desktop overlay provides the visible feedback */}
      <GestureOverlay headless />
    </div>
  );
}
