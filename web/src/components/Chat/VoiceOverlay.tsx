/**
 * Floating voice overlay — compact controls while JARVIS listens/speaks.
 * Works inside the main window; Expand restores focus via Electron show.
 */
import { Expand, MicOff, Square } from "lucide-react";
import { useStore } from "../../lib/store";
import { stopWakeListening } from "../../lib/wakeMic";
import { wsClient } from "../../lib/ws";
import Orb from "../Orb/Orb";
import { cn } from "@/lib/utils";

export default function VoiceOverlay({
  appHidden = false,
}: {
  /** True when the main Electron window is hidden/minimized. */
  appHidden?: boolean;
}) {
  const orbState = useStore((s) => s.orbState);
  const micEnabled = useStore((s) => s.micEnabled);
  const liveTranscript = useStore((s) => s.liveTranscript);
  const micMode = useStore((s) => s.micMode);

  const active =
    appHidden &&
    (micEnabled ||
      orbState === "listening" ||
      orbState === "speaking" ||
      orbState === "thinking" ||
      orbState === "executing" ||
      micMode === "speaking");

  if (!active) return null;

  const stop = () => {
    wsClient.killSwitch();
    stopWakeListening();
  };

  const expand = () => {
    window.jarvis?.send?.("jarvis:show");
  };

  const label =
    orbState === "listening"
      ? "Listening"
      : orbState === "speaking"
        ? "Speaking"
        : orbState === "thinking" || orbState === "executing"
          ? "Working"
          : "Voice";

  return (
    <div
      className={cn(
        "pointer-events-auto fixed bottom-6 right-6 z-[90]",
        "flex w-[min(340px,92vw)] items-center gap-3 rounded-2xl border border-border",
        "bg-card/95 p-3 shadow-[var(--shadow-panel)] backdrop-blur-xl",
      )}
      role="status"
      aria-live="polite"
    >
      <Orb variant="inline" className="!h-12 !w-12 shrink-0" enableVoiceControl />
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          {label}
        </div>
        <p className="mt-0.5 truncate text-[13px] text-foreground">
          {liveTranscript.trim() || "Hey JARVIS is active…"}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          title="Stop"
          onClick={stop}
          className="grid size-9 place-items-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {micEnabled ? <MicOff className="size-4" /> : <Square className="size-3.5" />}
        </button>
        <button
          type="button"
          title="Open JARVIS"
          onClick={expand}
          className="grid size-9 place-items-center rounded-xl bg-primary/15 text-foreground hover:bg-primary/25"
        >
          <Expand className="size-4" />
        </button>
      </div>
    </div>
  );
}
