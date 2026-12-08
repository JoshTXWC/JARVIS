import { setBarehandsMode, setBarehandsPaused } from "../../lib/hands/desktopBridge";
import { useStore } from "../../lib/store";
import TrackingPrecisionPanel from "./TrackingPrecisionPanel";

const gestures = [
  ["Move", "Point with your index finger. Pointing alone never clicks."],
  ["Click or double-click", "Pinch thumb tip to index tip, then release. Repeat quickly to double-click."],
  ["Right-click", "Keep pointing and pinch thumb to your middle fingertip, then release."],
  ["Drag or select", "Hold a thumb–index pinch until the ring fills, then move. Release to drop."],
  ["Scroll", "Hold a V with your index and middle fingers, then move up, down, left, or right."],
  ["Move a window", "Point at the window, then hold a fist briefly. Move your hand and open it to drop."],
  ["Desktop actions", "Raise both hands with palms open and hold still for 3 seconds. Then point at a tile and pinch thumb to index to select."],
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
  const on = hands && desktopEnabled;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2" aria-label="BareHands mode" role="group">
        <Choice active={!on} onClick={() => setBarehandsMode("off")}>Off</Choice>
        <Choice
          active={on}
          disabled={!supported}
          onClick={() => setBarehandsMode("desktop")}
        >
          Desktop
        </Choice>
      </div>
      {!supported && (
        <p className="text-xs text-jarvis-ice/75">Desktop gestures are available in the Windows app.</p>
      )}
      {hands && status && (
        <div className="text-xs text-jarvis-ice/70" role="status">{status}</div>
      )}

      {supported && (
        <>
          <p className="text-xs leading-relaxed text-jarvis-ice/80">
            Desktop mode keeps controlling other apps when this settings window is hidden.
            Use Ctrl + Shift + Alt + M to toggle, P to pause, Esc to stop.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Choice disabled={!on} active={paused} onClick={() => setBarehandsPaused(!paused)}>
              {paused ? "Resume desktop" : "Pause desktop"}
            </Choice>
            <Choice disabled={!on} onClick={() => setBarehandsMode("off")}>
              Stop BareHands
            </Choice>
          </div>

          <details className="rounded-xl border border-jarvis-cyan/20 p-3">
            <summary className="cursor-pointer text-sm font-semibold text-jarvis-ice">
              Desktop gesture guide
            </summary>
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
            {!overlay && (
              <p className="text-xs text-jarvis-ice/70">
                Show the overlay to use the desktop actions menu.
              </p>
            )}
          </div>
        </>
      )}

      <details className="rounded-xl border border-jarvis-cyan/20 p-3">
        <summary className="cursor-pointer text-sm font-semibold text-jarvis-ice">
          Tracking and calibration
        </summary>
        <div className="mt-3">
          <TrackingPrecisionPanel />
        </div>
      </details>
    </div>
  );
}

function Choice({
  children,
  active,
  disabled,
  onClick,
}: {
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
        active
          ? "border-cyan-300/70 bg-cyan-300/15 text-cyan-100"
          : "border-jarvis-cyan/15 bg-black/25 text-jarvis-ice/75 hover:bg-cyan-300/10"
      }`}
    >
      {children}
    </button>
  );
}
