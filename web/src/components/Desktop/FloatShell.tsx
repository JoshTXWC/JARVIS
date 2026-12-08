/**
 * Always-on-top draggable orb. Listens quietly until "Hey JARVIS".
 */
import { useEffect, useState } from "react";
import Orb from "../Orb/Orb";
import { dictation, type DictationState } from "../../lib/dictation";

export default function FloatShell() {
  const [phase, setPhase] = useState<DictationState>("asleep");
  const awake = phase !== "asleep";

  useEffect(() => dictation.onChange((s) => setPhase(s)), []);

  useEffect(() => {
    void dictation.start();
    return () => dictation.stop();
  }, []);

  return (
    <div className="relative flex h-screen w-screen items-center justify-center overflow-hidden bg-transparent select-none">
      <div
        title="Hey JARVIS"
        className="h-full w-full"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
        onDoubleClick={() => window.jarvis?.send?.("jarvis:show")}
      >
        <div className="pointer-events-none h-full w-full">
          <Orb variant="inline" className="!h-full !w-full" enableVoiceControl={awake} />
        </div>
      </div>
    </div>
  );
}
