import type { Pt, ScreenRect } from "./coords";

const PAGES = {
  main: { title: "Desktop actions", items: [
    ["edit", "Edit"], ["windows", "Windows"], ["navigate", "Navigate"],
    ["keyboard", "On-screen keyboard"], ["pause", "Pause control"], ["cancel", "Close"],
  ] },
  edit: { title: "Edit", items: [
    ["copy", "Copy"], ["paste", "Paste"], ["cut", "Cut"],
    ["undo", "Undo"], ["select_all", "Select all"], ["back", "Back to actions"],
  ] },
  windows: { title: "Windows", items: [
    ["task_view", "Task view"], ["snap_left", "Snap left"], ["snap_right", "Snap right"],
    ["maximize", "Maximize"], ["show_desktop", "Show desktop"], ["back", "Back to actions"],
  ] },
  navigate: { title: "Navigate", items: [
    ["go_back", "Go back"], ["go_forward", "Go forward"], ["find", "Find"],
    ["page_up", "Page up"], ["page_down", "Page down"], ["back", "Back to actions"],
  ] },
} as const;
type Page = keyof typeof PAGES;

export type DesktopMenuViz = {
  title: string;
  bounds: ScreenRect;
  items: readonly (readonly [string, string])[];
  selected: string | null;
};

export class DesktopMenu {
  private page: Page = "main";
  readonly bounds: ScreenRect;
  lastActive: number;

  constructor(display: ScreenRect, now: number) {
    const width = Math.min(display.width * 0.8, 720);
    const height = Math.min(display.height * 0.58, 360);
    this.bounds = {
      x: display.x + (display.width - width) / 2,
      y: display.y + (display.height - height) / 2,
      width,
      height,
    };
    this.lastActive = now;
  }

  viz(cursor: Pt | null): DesktopMenuViz {
    const { x, y, width, height } = this.bounds;
    const { title, items } = PAGES[this.page];
    // The tiles occupy the lower 75% in a three-column, two-row grid.
    const u = cursor ? (cursor.x - x) / width : -1;
    const v = cursor ? (cursor.y - y) / height : -1;
    const cell = u >= 0 && u < 1 && v >= 0.25 && v < 1
      ? Math.floor((v - 0.25) / 0.375) * 3 + Math.floor(u * 3)
      : -1;
    return { title, bounds: this.bounds, items, selected: items[cell]?.[0] ?? null };
  }

  select(cursor: Pt, now: number): string | null {
    const id = this.viz(cursor).selected;
    this.lastActive = now;
    switch (id) {
      case "edit":
      case "windows":
      case "navigate":
        this.page = id;
        return null;
      case "back":
        this.page = "main";
        return null;
      default:
        return id;
    }
  }
}
