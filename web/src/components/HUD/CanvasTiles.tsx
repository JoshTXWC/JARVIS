/**
 * Legacy floating tiles — desktop shell embeds Settings directly.
 * Kept for typecheck / optional reuse; not mounted by App.
 */
import Floating from "./Floating";
import Settings from "./Settings";
import { DOCK_META, DOCKABLE_IDS, type DockableId } from "../../lib/dockCatalog";
import { useStore } from "../../lib/store";
import { cn } from "@/lib/utils";

function defaultBox(id: DockableId, index: number) {
  const meta = DOCK_META[id];
  return {
    x: 100 + index * 36,
    y: 64 + index * 32,
    w: meta.w,
    h: meta.h,
  };
}

export default function CanvasTiles() {
  const docked = useStore((s) => s.dockedPanels);
  const open = DOCKABLE_IDS.filter((id) => !docked.includes(id));

  return (
    <>
      {open.map((id, i) => (
        <Floating
          key={id}
          id={id}
          defaultBox={defaultBox(id, i)}
          minW={320}
          minH={280}
          z={50 + i}
        >
          <WidgetWindow id={id} />
        </Floating>
      ))}
    </>
  );
}

function WidgetWindow({ id }: { id: DockableId }) {
  return (
    <div
      className={cn(
        "glass-tile flex h-full min-h-0 flex-col overflow-hidden rounded-xl",
        "border border-white/12",
        "shadow-[0_16px_48px_-16px_rgba(0,0,0,0.45),inset_0_1px_0_0_rgba(255,255,255,0.08)]",
      )}
    >
      <div
        data-drag-handle
        className="flex h-11 shrink-0 cursor-grab items-center gap-2 border-b border-white/10 bg-white/[0.04] px-4 active:cursor-grabbing rounded-t-xl"
      >
        <h3 className="text-sm font-semibold text-foreground/95">{DOCK_META[id].title}</h3>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent">
        <div className="h-full overflow-y-auto p-4">
          <Settings />
        </div>
      </div>
    </div>
  );
}
