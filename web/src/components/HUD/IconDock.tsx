/**
 * Legacy tool dock — unused by the BareHands desktop shell.
 */
import type { ReactNode } from "react";
import { useStore } from "../../lib/store";
import { DOCK_META, DOCKABLE_IDS, type DockableId } from "../../lib/dockCatalog";
import JarvisLogo from "../Brand/JarvisLogo";
import { cn } from "@/lib/utils";

const ICONS: Record<DockableId, ReactNode> = {
  settings: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" strokeLinecap="round" />
    </svg>
  ),
};

export default function IconDock() {
  const docked = useStore((s) => s.dockedPanels);
  const undockPanel = useStore((s) => s.undockPanel);
  const dockHot = useStore((s) => s.dockHot);
  const visible = DOCKABLE_IDS.filter((id) => docked.includes(id));

  return (
    <aside
      id="jarvis-icon-dock"
      className={cn(
        "pointer-events-auto fixed left-0 top-0 bottom-0 z-[40] flex w-[68px] flex-col items-center gap-1 overflow-hidden border-r border-border bg-card py-3 transition-colors duration-150",
        dockHot && "border-primary bg-muted",
      )}
      style={{ pointerEvents: dockHot ? "none" : "auto" }}
    >
      <div className="mb-2 grid h-10 w-10 place-items-center overflow-hidden rounded-full">
        <JarvisLogo size={40} />
      </div>
      <nav className="flex w-full flex-col items-center gap-1 overflow-hidden px-2">
        {visible.map((id) => {
          const meta = DOCK_META[id];
          return (
            <button
              key={id}
              type="button"
              title={meta.title}
              onClick={() => {
                if (useStore.getState().dockHot) return;
                if (Date.now() < useStore.getState().dockDropLockUntil) return;
                undockPanel(id);
              }}
              className="group relative grid h-10 w-10 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {ICONS[id]}
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
