/** Main tools — always have a dock slot; no close (X). Put away only by docking. */
export const MAIN_DOCK_IDS = ["chat", "health", "settings"] as const;

/** Workspace tools — floating windows; dock for later or dismiss with X.
 *  Browser/GitHub intentionally omitted — those open the device's apps. */
export const WORKSPACE_DOCK_IDS = [
  "media",
  "code",
  "terminal",
  "files",
  "plan",
  "model3d",
] as const;

export const DOCKABLE_IDS = [...MAIN_DOCK_IDS, ...WORKSPACE_DOCK_IDS] as const;

export type MainDockId = (typeof MAIN_DOCK_IDS)[number];
export type WorkspaceDockId = (typeof WORKSPACE_DOCK_IDS)[number];
export type DockableId = (typeof DOCKABLE_IDS)[number];

export function isDockable(id: string): id is DockableId {
  return (DOCKABLE_IDS as readonly string[]).includes(id);
}

export function isMainDock(id: string): id is MainDockId {
  return (MAIN_DOCK_IDS as readonly string[]).includes(id);
}

export function isWorkspaceDock(id: string): id is WorkspaceDockId {
  return (WORKSPACE_DOCK_IDS as readonly string[]).includes(id);
}

/** Settings starts docked at bottom; Chat + Health open on-canvas. */
export const DEFAULT_DOCKED: string[] = ["settings"];

/** Panels that always occupy a dock slot (empty when undocked). */
export const ALWAYS_SLOTTED: string[] = ["chat", "health", "settings"];

export type DockSizeMeta = {
  label: string;
  title: string;
  w: number;
  h: number;
  minW: number;
  minH: number;
  maxW?: number;
  maxH?: number;
};

export const DOCK_META: Record<DockableId, DockSizeMeta> = {
  chat: {
    label: "Chat",
    title: "Chat",
    w: 520,
    h: 640,
    minW: 400,
    minH: 420,
  },
  health: {
    label: "Health",
    title: "System Health",
    w: 339,
    h: 390,
    minW: 339,
    minH: 390,
    maxW: 339,
    maxH: 390,
  },
  settings: {
    label: "Set",
    title: "Settings",
    w: 400,
    h: 480,
    minW: 400,
    minH: 300,
    maxW: 400,
    maxH: 600,
  },
  media: {
    label: "Media",
    title: "Media",
    w: 560,
    h: 520,
    minW: 360,
    minH: 280,
    maxW: 960,
    maxH: 860,
  },
  code: {
    label: "Code",
    title: "Code",
    w: 520,
    h: 480,
    minW: 360,
    minH: 280,
    maxW: 900,
    maxH: 800,
  },
  terminal: {
    label: "Term",
    title: "Terminal",
    w: 560,
    h: 420,
    minW: 320,
    minH: 240,
    maxW: 900,
    maxH: 720,
  },
  files: {
    label: "Files",
    title: "Files",
    w: 420,
    h: 480,
    minW: 320,
    minH: 300,
    maxW: 720,
    maxH: 800,
  },
  plan: {
    label: "Plan",
    title: "Plan",
    w: 400,
    h: 420,
    minW: 300,
    minH: 260,
    maxW: 640,
    maxH: 720,
  },
  model3d: {
    label: "3D",
    title: "3D / Memory",
    w: 560,
    h: 520,
    minW: 360,
    minH: 300,
    maxW: 960,
    maxH: 860,
  },
};

/** Ephemeral AI media / browser / tool windows — each has min + max. */
export const MEDIA_WINDOW_SIZES = {
  page: { w: 720, h: 640, minW: 420, minH: 320, maxW: 1100, maxH: 900 },
  search: { w: 480, h: 520, minW: 340, minH: 280, maxW: 720, maxH: 800 },
  image: { w: 560, h: 480, minW: 320, minH: 260, maxW: 900, maxH: 800 },
  video: { w: 640, h: 480, minW: 360, minH: 280, maxW: 1000, maxH: 800 },
  app: { w: 640, h: 560, minW: 360, minH: 300, maxW: 1000, maxH: 860 },
  terminal: { w: 560, h: 420, minW: 320, minH: 240, maxW: 900, maxH: 720 },
  default: { w: 520, h: 460, minW: 320, minH: 260, maxW: 860, maxH: 780 },
} as const;

export type MediaWindowKind = keyof typeof MEDIA_WINDOW_SIZES;

export function mediaWindowSize(kind?: string) {
  if (kind && kind in MEDIA_WINDOW_SIZES) {
    return MEDIA_WINDOW_SIZES[kind as MediaWindowKind];
  }
  return MEDIA_WINDOW_SIZES.default;
}
