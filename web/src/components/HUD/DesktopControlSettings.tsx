import { setBarehandsMode, setBarehandsPaused } from "../../lib/hands/desktopBridge";
import { useStore } from "../../lib/store";
import TrackingPrecisionPanel from "./TrackingPrecisionPanel";

const gestures = [
  ["Move", "Point with your index finger."],
  ["Click or double-click", "Pinch thumb and index, then release. Repeat quickly to double-click."],
  ["Right-click", "Keep your index pointed and pinch thumb and middle finger."],
  ["Drag or select", "Hold an index pinch until the ring fills, then move your hand. Release to drop."],
  ["Scroll", "Hold a V with your index and middle fingers, then move up, down, left, or right."],
  ["Move a window", "Point at the window, then hold a fist briefly. Move your hand and open it to drop."],
  ["Desktop actions", "Hold an open palm still. Point at a tile and pinch to select it."],
];

export default function DesktopControlSettings() {
  const hands = useStore((s) => s.gestureEnabled);
  const desktopEnabled = useStore((s) => s.desktopControlEnabled);
  const paused = useStore((s) => s.desktopPaused);
  const overlay = useStore((s) => s.desktopOverlayEnabled);
  const viz = useStore((s) => s.desktopVizMode);
  const setOverlay = useStore((s) => s.setDesktopOverlayEnabled);
  const setViz = useStore((s) => s.setDesktopVizMode);
  const status = useStore((s) => s.gestureStatus);
  const supported = !!window.jarvis?.desktopSupported;
  const current = hands ? desktopEnabled ? "desktop" : "hud" : "off";

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2" aria-label="BareHands mode" role="group">
        <Choice active={current === "off"} onClick={() => setBarehandsMode("off")}>Off</Choice>
        <Choice active={current === "hud"} onClick={() => setBarehandsMode("hud")}>JARVIS</Choice>
        <Choice active={current === "desktop"} disabled={!supported} onClick={() => setBarehandsMode("desktop")}>Desktop</Choice>
      </div>
      {!supported && <p className="text-xs text-jarvis-ice/75">Desktop gestures are available in the Windows app.</p>}
      {hands && status && <div className="text-xs text-jarvis-ice/70" role="status">{status}</div>}

      {supported && (
        <>
          <p className="text-xs leading-relaxed text-jarvis-ice/80">
            Desktop mode keeps working when you switch apps or hide JARVIS. Use Ctrl + Shift + Alt + M to toggle it, P to pause or resume, or Esc to stop.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Choice disabled={current !== "desktop"} active={paused} onClick={() => setBarehandsPaused(!paused)}>
              {paused ? "Resume desktop" : "Pause desktop"}
            </Choice>
            <Choice disabled={current !== "desktop"} onClick={() => setBarehandsMode("off")}>Stop BareHands</Choice>
          </div>

          <details className="rounded-xl border border-jarvis-cyan/20 p-3">
            <summary className="cursor-pointer text-sm font-semibold text-jarvis-ice">Desktop gesture guide</summary>
            <dl className="mt-3 space-y-2 text-xs leading-relaxed">
              {gestures.map(([label, description]) => (
                <div key={label} className="grid grid-cols-[minmax(6rem,30%)_1fr] gap-3">
                  <dt className="font-semibold text-jarvis-ice">{label}</dt>
                  <dd className="text-jarvis-ice/75">{description}</dd>
                </div>
              ))}
            </dl>
          </details>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-jarvis-ice">Desktop overlay</h3>
            <div className="grid grid-cols-4 gap-2" role="group" aria-label="Desktop overlay appearance">
              {([
                ["minimal", "Cursor"],
                ["skeleton", "Hand"],
                ["hidden", "Status"],
                ["off", "Hide"],
              ] as const).map(([id, label]) => (
                <Choice
                  key={id}
                  active={id === "off" ? !overlay : overlay && viz === id}
                  onClick={() => {
                    if (id !== "off") setViz(id);
                    setOverlay(id !== "off");
                  }}
                >
                  {label}
                </Choice>
              ))}
            </div>
            {!overlay && <p className="text-xs text-jarvis-ice/70">Show the overlay to use the desktop actions menu.</p>}
          </div>
        </>
      )}

      <details className="rounded-xl border border-jarvis-cyan/20 p-3">
        <summary className="cursor-pointer text-sm font-semibold text-jarvis-ice">Tracking and calibration</summary>
        <div className="mt-3"><TrackingPrecisionPanel /></div>
      </details>
    </div>
  );
}

function Choice({ children, active, disabled, onClick }: {
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-lg border px-2 py-2.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
        active ? "border-cyan-300/70 bg-cyan-300/15 text-cyan-100"
          : "border-jarvis-cyan/15 bg-black/25 text-jarvis-ice/75 hover:bg-cyan-300/10"
      }`}
    >
      {children}
    </button>
  );
}
