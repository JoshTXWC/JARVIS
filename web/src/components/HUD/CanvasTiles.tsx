/**
 * Floating windows for undocked tools. Drag onto the dock to store.
 * Workspace tools can also be dismissed with the red X.
 */
import { lazy, Suspense } from "react";
import ChatPanel from "../Chat/ChatPanel";
import CommandBar from "../Chat/CommandBar";
import Floating from "./Floating";
import Settings from "./Settings";
import SystemHealth from "./SystemHealth";
import MediaHub from "../Media/MediaHub";
import PlanPanel from "./PlanPanel";
import TerminalPanel from "./TerminalPanel";
import WorkspacePanel from "./WorkspacePanel";
import ToolFeed from "../Tools/ToolFeed";
import {
  DOCK_META,
  DOCKABLE_IDS,
  isMainDock,
  isWorkspaceDock,
  type DockableId,
} from "../../lib/dockCatalog";
import { useStore } from "../../lib/store";
import { cn } from "@/lib/utils";

const Model3DViewer = lazy(() => import("../Media/Model3DViewer"));
const NeuralGalaxy = lazy(() => import("../Media/NeuralGalaxy"));

function defaultBox(id: DockableId, index: number) {
  const meta = DOCK_META[id];
  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  if (id === "chat") {
    return { x: Math.max(100, Math.round(vw * 0.48)), y: 64, w: meta.w, h: meta.h };
  }
  if (id === "health") {
    return { x: Math.max(84, Math.round(vw * 0.18)), y: 96, w: meta.w, h: meta.h };
  }
  return {
    x: 100 + (index % 5) * 36,
    y: 64 + (index % 4) * 32,
    w: meta.w,
    h: meta.h,
  };
}

export default function CanvasTiles() {
  const docked = useStore((s) => s.dockedPanels);
  const known = useStore((s) => s.knownPanels);
  const closePanel = useStore((s) => s.closePanel);

  const open = DOCKABLE_IDS.filter((id) => {
    if (docked.includes(id)) return false;
    // Workspace tools only render if known (opened at least once).
    if (isWorkspaceDock(id) && !known.includes(id)) return false;
    return true;
  });

  return (
    <>
      {open.map((id, i) => {
        const meta = DOCK_META[id];
        const main = isMainDock(id);
        return (
          <Floating
            key={id}
            id={id}
            defaultBox={defaultBox(id, i)}
            minW={meta.minW}
            minH={meta.minH}
            maxW={meta.maxW}
            maxH={meta.maxH}
            z={50 + i}
            overflowVisible={id === "chat"}
            removable={!main}
            onClose={main ? undefined : () => closePanel(id)}
          >
            <WidgetWindow id={id} />
          </Floating>
        );
      })}
    </>
  );
}

function WidgetWindow({ id }: { id: DockableId }) {
  return (
    <div
      className={cn(
        "glass-tile flex h-full min-h-0 flex-col rounded-xl backdrop-blur-lg",
        id === "chat" ? "overflow-visible" : "overflow-hidden",
        "border border-border",
        "shadow-[var(--shadow-panel)]",
      )}
    >
      <div
        data-drag-handle
        className="shrink-0 flex items-center gap-2 px-4 h-11 border-b border-border cursor-grab active:cursor-grabbing bg-muted/40 rounded-t-xl pr-10"
      >
        <h3 className="text-sm font-semibold text-foreground/95 flex-1 truncate">
          {DOCK_META[id].title}
        </h3>
      </div>

      <div
        className={cn(
          "relative min-h-0 flex-1 flex flex-col bg-transparent",
          id === "chat" ? "overflow-visible" : "overflow-hidden",
        )}
      >
        <WindowBody id={id} />
      </div>
    </div>
  );
}

function WindowBody({ id }: { id: DockableId }) {
  const media = useStore((s) => s.media);
  const plan = useStore((s) => s.plan);
  const model3d = media.find((m) => m.kind === "model3d" && m.items[0]);
  const galaxy = media.find((m) => m.kind === "galaxy");

  if (id === "chat") {
    return (
      <>
        <div className="min-h-0 flex-1 overflow-hidden">
          <ChatPanel embedded />
        </div>
        <div className="shrink-0 overflow-visible border-t border-border bg-background/70 px-3 py-3 backdrop-blur-xl">
          <CommandBar embedded compactStatus />
        </div>
      </>
    );
  }

  if (id === "health") return <SystemHealth />;

  if (id === "settings") {
    return (
      <div className="h-full overflow-y-auto p-4">
        <Settings />
      </div>
    );
  }

  if (id === "media") {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2">
        <MediaHub kinds={["image", "images"]} title="Images" accent="#5b9fd4" />
        <MediaHub kinds={["video", "videos"]} title="Videos" accent="#e6b84d" />
        <MediaHub kinds={["webcam"]} title="Camera" accent="#e85d6a" />
        {!media.some((m) =>
          ["image", "images", "video", "videos", "webcam"].includes(m.kind),
        ) && <Empty body="Generated media appears here." />}
      </div>
    );
  }

  if (id === "code") {
    return (
      <div className="h-full min-h-0 overflow-hidden p-2">
        <ToolFeed />
      </div>
    );
  }

  if (id === "terminal") {
    return (
      <div className="h-full min-h-0 overflow-hidden p-2">
        <TerminalPanel />
      </div>
    );
  }

  if (id === "files") {
    return (
      <div className="h-full min-h-0 overflow-hidden">
        <WorkspacePanel />
      </div>
    );
  }

  if (id === "plan") {
    return (
      <div className="h-full min-h-0 overflow-y-auto p-2">
        {plan ? <PlanPanel /> : <Empty body="Multi-step plans appear here." />}
      </div>
    );
  }

  if (id === "model3d") {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2">
        {model3d?.items[0] && (
          <div className="min-h-[240px] flex-1 overflow-hidden rounded-xl border border-border bg-card">
            <Suspense fallback={null}>
              <Model3DViewer item={model3d.items[0]} />
            </Suspense>
          </div>
        )}
        {galaxy?.galaxy && (
          <div className="min-h-[240px] flex-1 overflow-hidden rounded-xl border border-border bg-card">
            <Suspense fallback={null}>
              <NeuralGalaxy card={galaxy} />
            </Suspense>
          </div>
        )}
        <MediaHub kinds={["model3d", "galaxy"]} title="3D / Memory" accent="#8b7cf6" />
        {!model3d && !galaxy && <Empty body="3D models and memory galaxy open here." />}
      </div>
    );
  }

  return null;
}

function Empty({ body }: { body: string }) {
  return (
    <div className="flex h-full min-h-[160px] items-center justify-center px-6 text-center text-[13px] text-muted-foreground">
      {body}
    </div>
  );
}
