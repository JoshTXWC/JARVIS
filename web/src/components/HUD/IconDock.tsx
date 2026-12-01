/**
 * Tool dock — fixed slots for known windows.
 * Filled = docked (click to open). Empty = out on the canvas.
 * Settings always sits at the bottom.
 */
import type { ReactNode } from "react";
import {
  Box,
  FolderOpen,
  ImageIcon,
  LayoutPanelLeft,
  ListTodo,
  MessageSquare,
  Settings2,
  Activity,
  SquareTerminal,
} from "lucide-react";
import { useStore } from "../../lib/store";
import {
  ALWAYS_SLOTTED,
  DOCK_META,
  isMainDock,
  type DockableId,
} from "../../lib/dockCatalog";
import JarvisLogo from "../Brand/JarvisLogo";
import { cn } from "@/lib/utils";

const ICONS: Record<DockableId, ReactNode> = {
  chat: <MessageSquare className="size-5" strokeWidth={1.75} />,
  health: <Activity className="size-5" strokeWidth={1.75} />,
  settings: <Settings2 className="size-5" strokeWidth={1.75} />,
  media: <ImageIcon className="size-5" strokeWidth={1.75} />,
  code: <LayoutPanelLeft className="size-5" strokeWidth={1.75} />,
  terminal: <SquareTerminal className="size-5" strokeWidth={1.75} />,
  files: <FolderOpen className="size-5" strokeWidth={1.75} />,
  plan: <ListTodo className="size-5" strokeWidth={1.75} />,
  model3d: <Box className="size-5" strokeWidth={1.75} />,
};

export default function IconDock() {
  const docked = useStore((s) => s.dockedPanels);
  const known = useStore((s) => s.knownPanels);
  const undockPanel = useStore((s) => s.undockPanel);
  const dockHot = useStore((s) => s.dockHot);

  const slotted = (() => {
    const ids = new Set<string>([...ALWAYS_SLOTTED, ...known]);
    // Stable order: main (sans settings) → workspace → settings last
    const main = ALWAYS_SLOTTED.filter((id) => id !== "settings");
    const workspace = [...ids].filter(
      (id) => !ALWAYS_SLOTTED.includes(id) && id !== "settings",
    ) as DockableId[];
    return [...main, ...workspace, "settings"] as DockableId[];
  })();

  const topSlots = slotted.filter((id) => id !== "settings");
  const settingsSlot = slotted.find((id) => id === "settings");

  const renderSlot = (id: DockableId) => {
    const meta = DOCK_META[id];
    const inDock = docked.includes(id);
    const empty = !inDock;

    return (
      <button
        key={id}
        type="button"
        title={
          empty
            ? `${meta.title} is on the canvas — drag it here to dock`
            : `Open ${meta.title}`
        }
        disabled={empty}
        onClick={() => {
          if (empty) return;
          if (useStore.getState().dockHot) return;
          if (Date.now() < useStore.getState().dockDropLockUntil) return;
          undockPanel(id);
        }}
        className={cn(
          "relative size-12 grid place-items-center rounded-xl transition-colors",
          empty
            ? "border border-dashed border-border/70 bg-transparent text-muted-foreground/35 cursor-default"
            : "text-foreground hover:bg-muted",
        )}
      >
        {empty ? (
          <span className="size-5 rounded-md border border-dashed border-border/50 opacity-50" />
        ) : (
          ICONS[id]
        )}
        {!empty && isMainDock(id) && (
          <span className="sr-only">Main tool</span>
        )}
      </button>
    );
  };

  return (
    <aside
      id="jarvis-icon-dock"
      className={cn(
        "pointer-events-auto fixed left-0 top-0 bottom-0 z-[40] w-[72px] flex flex-col items-center py-3 gap-1 border-r border-border bg-card transition-colors duration-150 overflow-hidden",
        dockHot && "bg-muted border-primary",
      )}
      style={{ pointerEvents: dockHot ? "none" : "auto" }}
      title={dockHot ? "Release to store" : "Open panel · drop here to dock"}
    >
      <div className="mb-2 w-10 h-10 grid place-items-center rounded-full overflow-hidden">
        <JarvisLogo size={40} />
      </div>

      <nav className="flex flex-col items-center gap-2 w-full px-2 overflow-y-auto overflow-x-hidden flex-1 min-h-0">
        {topSlots.map(renderSlot)}
      </nav>

      {settingsSlot && (
        <div className="mt-auto pt-2 border-t border-border w-full flex flex-col items-center px-2 pb-1">
          {renderSlot(settingsSlot)}
        </div>
      )}
    </aside>
  );
}
