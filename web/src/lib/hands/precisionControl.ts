import {
  cameraToControl,
  cameraToDesktop,
  clamp,
  clamp01,
  controlToDesktop,
  desktopToUv,
  edgeProximity,
  type CalibrationRect,
  type Pt,
  type ScreenRect,
  DEFAULT_CALIBRATION,
} from "./coords";
import { DesktopMenu, type DesktopMenuViz } from "./desktopMenu";
import { OneEuroFilter2D } from "./oneEuro";
import { DEFAULT_TRACKING, type TrackingQualitySettings } from "./trackingSettings";

export type { Pt, ScreenRect };

type Button = "left" | "right";
export type InjectOp =
  | { op: "move" | "win_grab" | "win_drag"; x: number; y: number }
  | { op: "down" | "up" | "click"; button: Button }
  | { op: "scroll"; dx: number; dy: number }
  | { op: "shortcut"; action: string }
  | { op: "release" | "win_drop" };

type CursorPhase =
  | "point" | "ready" | "approach" | "locked" | "drag_ready" | "dragging"
  | "right_pinch" | "scroll" | "fist" | "menu_ready" | "menu" | "releasing" | "lost";

type CursorViz = {
  phase: CursorPhase;
  u: number;
  v: number;
  approach: number;
  hold: number;
};

type Landmarks = Array<{ x: number; y: number }>;
type DesktopTarget = {
  /** Control area and overlay bounds are in Electron device-independent pixels. */
  area: ScreenRect;
  overlay: ScreenRect;
  displays: ScreenRect[];
};
type FrameResult = {
  ops: InjectOp[];
  pose: CursorPhase;
  cursor: Pt | null;
  viz: CursorViz | null;
  menu: DesktopMenuViz | null;
  pause: boolean;
};
type Pinch = {
  button: Button;
  since: number;
  target: Pt;
  anchor: Pt;
  openSince: number | null;
  dragging: boolean;
};
type PoseHold = { since: number; wrist: Pt };

const RELEASE_CONFIRM_MS = 32;
const RELEASE_BLEND_MS = 125;
const TRACKING_GAP_MS = 250;
const MODE_HOLD_MS = 140;
const MENU_TIMEOUT_MS = 18000;

function dist(a: Pt, b: Pt, aspect = 1) {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

function folded(lm: Landmarks, tip: number, joint: number, aspect: number) {
  return dist(lm[tip], lm[0], aspect) <= dist(lm[joint], lm[0], aspect);
}

/** Hand size proxy, used to keep pinch thresholds consistent at different distances. */
export function handSize(lm: Landmarks, aspect = 1): number {
  return Math.max(1e-4, dist(lm[0], lm[9], aspect));
}

export function normalizedPinch(lm: Landmarks, aspect = 1): number {
  return dist(lm[8], lm[4], aspect) / handSize(lm, aspect);
}

/** @deprecated Prefer cameraToDesktop. */
export function landmarkToScreen(
  nx: number, ny: number, screen: ScreenRect, cal: CalibrationRect = DEFAULT_CALIBRATION,
): Pt {
  return cameraToDesktop(nx, ny, screen, cal);
}

function clampToRect(p: Pt, rect: ScreenRect): Pt {
  return {
    x: clamp(p.x, rect.x, rect.x + rect.width - 1),
    y: clamp(p.y, rect.y, rect.y + rect.height - 1),
  };
}

function nearestDisplay(p: Pt, displays: ScreenRect[]): ScreenRect {
  return displays.reduce((best, next) =>
    dist(p, clampToRect(p, next)) < dist(p, clampToRect(p, best)) ? next : best,
  );
}

function samePoint(a: Pt | null, b: Pt): boolean {
  return !!a && Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y);
}

export class PrecisionController {
  private settings = { ...DEFAULT_TRACKING };
  private filter = new OneEuroFilter2D(DEFAULT_TRACKING.cursorFilter);
  private cursor: Pt | null = null;
  private lastSent: Pt | null = null;
  private lastMs: number | null = null;
  private priorUv: Pt | null = null;
  private canAct = false;
  private pinch: Pinch | null = null;
  private menuHold: PoseHold | null = null;
  private palmArmed = true;
  private menu: DesktopMenu | null = null;
  private menuMovement: Pt | null = null;
  private scrollHold: PoseHold | null = null;
  private scrollAxis: "x" | "y" | null = null;
  private fistHold: PoseHold | null = null;
  private windowGrab: { target: Pt; anchor: Pt } | null = null;
  private releaseBlend: { cursor: Pt; since: number } | null = null;

  configure(partial: Partial<TrackingQualitySettings>) {
    this.settings = { ...this.settings, ...partial };
    if (partial.cursorFilter) this.filter.setParams(partial.cursorFilter);
  }

  reset(): InjectOp[] {
    const ops: InjectOp[] = this.pinch?.dragging || this.windowGrab ? [{ op: "release" }] : [];
    this.filter.reset();
    this.cursor = null;
    this.lastSent = null;
    this.lastMs = null;
    this.priorUv = null;
    this.canAct = false;
    this.pinch = null;
    this.menuHold = null;
    this.palmArmed = true;
    this.menu = null;
    this.menuMovement = null;
    this.scrollHold = null;
    this.scrollAxis = null;
    this.fistHold = null;
    this.windowGrab = null;
    this.releaseBlend = null;
    return ops;
  }

  private move(ops: InjectOp[], cursor: Pt, force = false) {
    if (!force && samePoint(this.lastSent, cursor)) return;
    ops.push({ op: "move", x: Math.round(cursor.x), y: Math.round(cursor.y) });
    this.lastSent = cursor;
  }

  frame(
    lm: Landmarks | null, target: DesktopTarget, now: number, aspect = 1, menuEnabled = true,
  ): FrameResult {
    const ops: InjectOp[] = [];
    const result = (phase: CursorPhase, hold = 0, approach = 0, pause = false): FrameResult => {
      const uv = this.cursor && desktopToUv(this.cursor, target.overlay);
      return {
        ops, pose: phase, cursor: this.cursor,
        viz: uv && { phase, u: uv.x, v: uv.y, hold, approach },
        menu: this.menu?.viz(this.cursor) ?? null,
        pause,
      };
    };
    if (!lm || lm.length < 21 || lm.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
      ops.push(...this.reset());
      return result("lost");
    }
    if (this.lastMs !== null && now - this.lastMs > TRACKING_GAP_MS) ops.push(...this.reset());
    this.lastMs = now;

    const s = this.settings;
    const uv = cameraToControl(lm[8].x, lm[8].y, s.calibration, s);
    const edge = Math.max(edgeProximity(lm[8].x, lm[8].y, 0.09), edgeProximity(lm[0].x, lm[0].y, 0.06));
    if (this.priorUv && dist(uv, this.priorUv) > s.maxUvJump && edge > 0.4) {
      ops.push(...this.reset());
      return result("lost");
    }
    this.priorUv = uv;
    if (this.menu && (!menuEnabled || !s.palmMenuHoldMs || now - this.menu.lastActive > MENU_TIMEOUT_MS)) {
      this.menu = null;
      this.pinch = null;
      this.canAct = false;
    }

    const raw = controlToDesktop(uv.x, uv.y, target.area);
    const anchor = cameraToDesktop(lm[9].x, lm[9].y, target.area, s.calibration, s);
    const confine = (p: Pt) => clampToRect(p, nearestDisplay(p, target.displays));
    const freeze = () => {
      this.cursor ??= confine(raw);
      this.filter.reset(this.cursor);
    };
    const moveDrag = (grab: { target: Pt; anchor: Pt }) => {
      const filtered = this.filter.filter(
        grab.target.x + anchor.x - grab.anchor.x, grab.target.y + anchor.y - grab.anchor.y, now,
      );
      this.cursor = confine(filtered);
      return { x: Math.round(this.cursor.x), y: Math.round(this.cursor.y) };
    };

    const size = handSize(lm, aspect);
    const index = dist(lm[8], lm[4], aspect) / size;
    const middle = dist(lm[12], lm[4], aspect) / size;
    const close = s.pinchActivate;
    const release = Math.max(s.pinchRelease, close + 0.06);
    const approach = Math.max(s.pinchApproach, close + 0.04);
    const indexUp = !folded(lm, 8, 6, aspect);
    const middleUp = !folded(lm, 12, 10, aspect);
    const ringUp = !folded(lm, 16, 14, aspect);
    const pinkyUp = !folded(lm, 20, 18, aspect);
    const fist = !indexUp && !middleUp && !ringUp && !pinkyUp;
    const twoFingers = indexUp && middleUp && !ringUp && !pinkyUp && index > release && middle > release;
    const palm = indexUp && middleUp && ringUp && pinkyUp && index > approach && middle > approach &&
      dist(lm[4], lm[5], aspect) / size > 0.45;
    const actionable = edge < 0.85;
    if (!palm) this.palmArmed = true;
    const indexPinch = index <= close && index <= middle &&
      (!fist || (dist(lm[4], lm[0], aspect) > size * 0.82 && dist(lm[4], lm[5], aspect) > size * 0.23));

    if (this.pinch) {
      const pinch = this.pinch;
      if (!actionable && !pinch.dragging) {
        this.pinch = null;
        this.canAct = false;
        return result(this.menu ? "menu" : "ready");
      }
      const ratio = pinch.button === "left" ? index : middle;
      if (ratio > release) pinch.openSince ??= now;
      else pinch.openSince = null;

      if (pinch.openSince !== null && now - pinch.openSince >= RELEASE_CONFIRM_MS) {
        this.pinch = null;
        this.canAct = true;
        if (pinch.dragging) {
          ops.push({ op: "up", button: "left" });
        } else if (pinch.openSince - pinch.since >= s.pinchConfirmMs) {
          if (this.menu && pinch.button === "left") {
            const action = this.menu.select(pinch.target, now);
            if (action) {
              this.menu = null;
              this.canAct = false;
              this.lastSent = null;
              if (action === "pause") return result("ready", 0, 0, true);
              if (action !== "cancel") ops.push({ op: "shortcut", action });
            }
          } else if (!this.menu) {
            this.move(ops, pinch.target, true);
            ops.push({ op: "click", button: pinch.button });
          }
        }
        if (this.cursor) this.releaseBlend = { cursor: this.cursor, since: now };
        this.filter.reset(this.cursor ?? undefined);
        return result(this.menu ? "menu" : "releasing");
      }

      const held = (pinch.openSince ?? now) - pinch.since;
      const canDrag = pinch.button === "left" && !this.menu;
      if (canDrag && !pinch.dragging && pinch.openSince === null && actionable &&
          held >= s.dragArmMs && dist(anchor, pinch.anchor) >= s.dragMovePx) {
        pinch.dragging = true;
        pinch.anchor = anchor;
        this.move(ops, pinch.target, true);
        ops.push({ op: "down", button: "left" });
      }
      if (pinch.dragging) {
        if (pinch.openSince === null) this.move(ops, moveDrag(pinch));
        return result("dragging", 1, 1);
      }
      return result(pinch.button === "right" ? "right_pinch" : canDrag && held >= s.dragArmMs ? "drag_ready" : "locked",
        clamp01(held / (canDrag ? s.dragArmMs : s.pinchConfirmMs)), 1);
    }

    if (this.windowGrab) {
      if (fist) {
        const previous = this.cursor;
        const pos = moveDrag(this.windowGrab);
        if (!samePoint(previous, pos)) ops.push({ op: "win_drag", ...pos });
        return result("fist", 1);
      }
      ops.push({ op: "win_drop" });
      this.windowGrab = null;
      this.lastSent = null;
      this.filter.reset(this.cursor ?? undefined);
    }

    if (twoFingers && !this.menu && actionable && this.canAct) {
      freeze();
      this.scrollHold ??= { since: now, wrist: { ...lm[0] } };
      this.fistHold = this.menuHold = null;
      const hold = this.scrollHold;
      const dx = (hold.wrist.x - lm[0].x) * aspect;
      const dy = lm[0].y - hold.wrist.y;
      const step = 0.018 / s.scrollSpeed;
      if (now - hold.since >= MODE_HOLD_MS) {
        if (!this.scrollAxis && Math.max(Math.abs(dx), Math.abs(dy)) >= step) {
          this.scrollAxis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        }
        const horizontal = this.scrollAxis === "x";
        const ticks = this.scrollAxis ? clamp(Math.trunc((horizontal ? dx : dy) / step), -5, 5) : 0;
        if (ticks) {
          this.move(ops, this.cursor!, true);
          ops.push({ op: "scroll", dx: horizontal ? ticks : 0, dy: horizontal ? 0 : ticks });
          if (horizontal) hold.wrist.x -= ticks * step / aspect;
          else hold.wrist.y += ticks * step;
        }
      }
      return result("scroll", clamp01((now - hold.since) / MODE_HOLD_MS));
    }
    this.scrollHold = this.scrollAxis = null;

    if (fist && !indexPinch && !this.menu && s.fistWindowDrag && actionable && this.canAct && this.cursor) {
      freeze();
      this.fistHold ??= { since: now, wrist: lm[0] };
      const hold = clamp01((now - this.fistHold.since) / 300);
      if (hold >= 1) {
        this.windowGrab = { target: this.cursor, anchor };
        ops.push({ op: "win_grab", x: Math.round(this.cursor.x), y: Math.round(this.cursor.y) });
      }
      this.menuHold = null;
      return result("fist", hold);
    }
    this.fistHold = null;

    if (actionable && this.canAct && this.cursor) {
      const button = indexPinch ? "left"
        : !this.menu && indexUp && middle <= close ? "right" : null;
      if (button) {
        this.releaseBlend = null;
        this.pinch = { button, since: now, target: this.cursor, anchor, openSince: null, dragging: false };
        this.menuHold = null;
        freeze();
        return result(button === "right" ? "right_pinch" : "locked", 0, 1);
      }
    }

    if (index > release && middle > release && indexUp) this.canAct = true;
    const closing = !palm && (index <= approach || (indexUp && middle <= close + 0.08));
    if (fist || !indexUp || closing || (twoFingers && !this.menu)) {
      this.menuHold = null;
      return result(closing && !fist && this.cursor ? "approach" : "ready", 0,
        clamp01((approach - index) / (approach - close)));
    }

    // Low-speed smoothing keeps small targets steady. The filter never follows
    // fingertips while closing, so a pinch keeps the point the user aimed at.
    const filtered = this.filter.filter(raw.x, raw.y, now);
    let next = confine(filtered);
    if (this.releaseBlend) {
      const { cursor, since } = this.releaseBlend;
      const blend = clamp01((now - since) / RELEASE_BLEND_MS);
      next = confine({
        x: cursor.x + (next.x - cursor.x) * blend,
        y: cursor.y + (next.y - cursor.y) * blend,
      });
      if (blend === 1) this.releaseBlend = null;
    }
    if (!this.cursor || dist(this.cursor, next) >= 2) this.cursor = next;
    if (this.menu) {
      if (!this.menuMovement || dist(this.menuMovement, this.cursor) >= 12) {
        this.menu.lastActive = now;
        this.menuMovement = this.cursor;
      }
      return result("menu");
    }
    if (this.releaseBlend) {
      this.move(ops, this.cursor);
      return result("releasing");
    }

    if (palm && this.palmArmed && actionable && menuEnabled && s.palmMenuHoldMs > 0) {
      if (!this.menuHold || dist(this.menuHold.wrist, lm[0], aspect) > size * 0.22) {
        this.menuHold = { since: now, wrist: lm[0] };
      }
      const hold = clamp01((now - this.menuHold.since) / s.palmMenuHoldMs);
      if (hold >= 1) {
        this.menu = new DesktopMenu(nearestDisplay(this.cursor, target.displays), now);
        this.menuHold = null;
        this.menuMovement = this.cursor;
        this.palmArmed = false;
        this.canAct = false;
        return result("menu");
      }
      this.move(ops, this.cursor);
      return result("menu_ready", hold);
    }

    this.menuHold = null;
    this.move(ops, this.cursor);
    return result("point");
  }
}
