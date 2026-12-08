/** Panels that live in the tool dock until opened onto the canvas. */
export const DOCKABLE_IDS = ["settings"] as const;

export type DockableId = (typeof DOCKABLE_IDS)[number];

export function isDockable(id: string): id is DockableId {
  return (DOCKABLE_IDS as readonly string[]).includes(id);
}

/** Settings stays open in the desktop shell. */
export const DEFAULT_DOCKED: string[] = [];

export const DOCK_META: Record<
  DockableId,
  { label: string; title: string; w: number; h: number }
> = {
  settings: { label: "Set", title: "Settings", w: 400, h: 560 },
};
