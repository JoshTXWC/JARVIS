/**
 * Combined desktop hand control (Mouse + Windows).
 *
 * Cursor = dominant-hand index pointer (landmark 8, slight finger bias)
 *   with One Euro filtering — glued to the tip while pointing / open.
 * Point (index only) held ≥ pointClickMs → left click (loading via viz.hold).
 * Fist → mouse-button drag (files / selections / window chrome).
 * Pinch + vertical move → scroll.
 * Dual-fist resize is handled in GestureOverlay (HUD) via secondary hand.
 */

import {
  cameraToControl,
  cameraToDesktop,
  clamp01,
  controlToDesktop,
  desktopToUv,
  edgeProximity,
  type CalibrationRect,
  type Pt,
  type ScreenRect,
  DEFAULT_CALIBRATION,
} from "./coords";
import { OneEuroFilter2D, type OneEuroParams, DEFAULT_CURSOR_EURO } from "./oneEuro";
import {
  classifyHandPose,
  indexPointer,
  normalizedPinch,
  type HandPose,
} from "./poses";
import type { TrackingQualitySettings } from "./trackingSettings";
import { DEFAULT_TRACKING } from "./trackingSettings";

export type { Pt, ScreenRect };
export {
  classifyHandPose as classifyPose,
  handSize,
  normalizedPinch,
  indexPointer,
} from "./poses";

export type InjectOp =
  | { op: "move"; x: number; y: number }
  | { op: "down"; button?: string }
  | { op: "up"; button?: string }
  | { op: "click"; button?: string }
  | { op: "scroll"; dy: number }
  | { op: "release" }
  | { op: "win_grab"; x: number; y: number }
  | { op: "win_drag"; x: number; y: number }
  | { op: "win_drop" }
  | { op: "cursor_hide" }
  | { op: "cursor_show" };

export type CursorPhase =
  | "point"
  | "point_hold"
  | "approach"
  | "locked"
  | "drag_ready"
  | "dragging"
  | "releasing"
  | "fist"
  | "scroll"
  | "lost";

export type CursorViz = {
  phase: CursorPhase;
  /** Overlay coords in 0–1 of the virtual screen. */
  u: number;
  v: number;
  /** 0 = far, 1 = at pinch threshold (legacy approach meter). */
  approach: number;
  /** 0–1 hold progress toward point-click. */
  hold: number;
  /** Optional lock indicator. */
  locked?: boolean;
  /** Edge / confidence quality 0–1. */
  quality?: number;
};

const SCROLL_THRESHOLD = 0.014;
const LOST_RESET_MS = 350;
const POINT_ARM_FRAMES = 3;

function dist(a: Pt, b: Pt) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function tip(lm: Array<{ x: number; y: number }>, i: number): Pt {
  return { x: lm[i].x, y: lm[i].y };
}

/** @deprecated Prefer cameraToDesktop — kept for callers/tests. */
export function landmarkToScreen(
  nx: number,
  ny: number,
  screen: ScreenRect,
  cal: CalibrationRect = DEFAULT_CALIBRATION,
): Pt {
  return cameraToDesktop(nx, ny, screen, cal);
}

export class PrecisionController {
  private wasFist = false;
  private mouseDown = false;
  private scrollAnchorY: number | null = null;

  private filter = new OneEuroFilter2D(DEFAULT_CURSOR_EURO);
  private cursor: Pt | null = null;
  private lastUv: Pt | null = null;

  private pointSince: number | null = null;
  private pointFrames = 0;
  private pointClicked = false;
  private lastPointClickAt = 0;

  private lostSince: number | null = null;
  private settings: TrackingQualitySettings = { ...DEFAULT_TRACKING };

  configure(partial: Partial<TrackingQualitySettings>) {
    this.settings = { ...this.settings, ...partial };
    if (partial.cursorFilter) {
      this.filter.setParams(partial.cursorFilter as OneEuroParams);
    }
    if (partial.calibration) {
      this.settings.calibration = { ...partial.calibration };
    }
  }

  getSettings(): TrackingQualitySettings {
    return this.settings;
  }

  reset() {
    const ops: InjectOp[] = [];
    if (this.mouseDown) {
      ops.push({ op: "up", button: "left" });
      this.mouseDown = false;
    }
    ops.push({ op: "release" });
    this.wasFist = false;
    this.scrollAnchorY = null;
    this.filter.reset();
    this.cursor = null;
    this.lastUv = null;
    this.pointSince = null;
    this.pointFrames = 0;
    this.pointClicked = false;
    this.lostSince = null;
    return ops;
  }

  /** Call when dominant hand identity changes to avoid cursor teleport. */
  onHandIdentityChange() {
    this.filter.reset(this.cursor ?? undefined);
    this.lastUv = null;
  }

  private mapOpts() {
    return {
      sensX: this.settings.sensX,
      sensY: this.settings.sensY,
      edgeCompress: this.settings.edgeCompress,
    };
  }

  private tipQuality(lm: Array<{ x: number; y: number }>): number {
    const tip8 = tip(lm, 8);
    const edge = edgeProximity(tip8.x, tip8.y, 0.1);
    const wristEdge = edgeProximity(lm[0].x, lm[0].y, 0.06);
    return clamp01(1 - Math.max(edge, wristEdge * 0.7));
  }

  private clearPointHold() {
    this.pointSince = null;
    this.pointFrames = 0;
    this.pointClicked = false;
  }

  /**
   * Returns OS inject ops + viz for this frame.
   * Cursor tracks index pointer continuously (except lost).
   */
  frame(
    landmarks: Array<{ x: number; y: number }> | null,
    screen: ScreenRect,
    nowMs: number,
  ): { ops: InjectOp[]; pose: string; cursor: Pt | null; viz: CursorViz | null } {
    const s = this.settings;
    const cal = s.calibration;
    const opts = this.mapOpts();

    if (!landmarks || landmarks.length < 21) {
      if (this.lostSince == null) this.lostSince = nowMs;
      const ops: InjectOp[] = [];
      if (nowMs - (this.lostSince ?? nowMs) >= LOST_RESET_MS) {
        ops.push(...this.reset());
      }
      return {
        ops,
        pose: "lost",
        cursor: null,
        viz: { phase: "lost", u: 0.5, v: 0.5, approach: 0, hold: 0, quality: 0 },
      };
    }
    this.lostSince = null;

    const quality = this.tipQuality(landmarks);
    const poseClass: HandPose = classifyHandPose(landmarks, s.pinchActivate);
    const pinchNorm = normalizedPinch(landmarks);
    const approach = clamp01(
      1 -
        (pinchNorm - s.pinchActivate) /
          Math.max(1e-6, s.pinchApproach - s.pinchActivate),
    );

    const ptr = indexPointer(landmarks);
    const uvRaw = cameraToControl(ptr.x, ptr.y, cal, opts);

    if (this.lastUv) {
      const jump = dist(uvRaw, this.lastUv);
      if (jump > s.maxUvJump && quality < 0.55) {
        const held = this.cursor;
        if (held) {
          const uv = desktopToUv(held, screen);
          return {
            ops: [{ op: "move", x: Math.round(held.x), y: Math.round(held.y) }],
            pose: poseClass,
            cursor: held,
            viz: {
              phase: poseClass === "point" ? "point_hold" : "point",
              u: uv.x,
              v: uv.y,
              approach,
              hold: 0,
              quality,
            },
          };
        }
      }
    }
    this.lastUv = uvRaw;

    const rawTip = controlToDesktop(uvRaw.x, uvRaw.y, screen);
    const filtered = this.filter.filter(rawTip.x, rawTip.y, nowMs);
    const smoothed: Pt = { x: filtered.x, y: filtered.y };
    this.cursor = smoothed;

    const ops: InjectOp[] = [];
    ops.push({ op: "move", x: Math.round(smoothed.x), y: Math.round(smoothed.y) });

    // —— Fist = held left mouse button (drag icons / selections / title bars) ——
    if (poseClass === "fist") {
      this.clearPointHold();
      this.scrollAnchorY = null;
      if (!this.wasFist) {
        this.wasFist = true;
        ops.push({ op: "down", button: "left" });
        this.mouseDown = true;
      }
      const uv = desktopToUv(smoothed, screen);
      return {
        ops,
        pose: "fist",
        cursor: smoothed,
        viz: { phase: "fist", u: uv.x, v: uv.y, approach: 0, hold: 0, quality },
      };
    }
    if (this.wasFist) {
      this.wasFist = false;
      if (this.mouseDown) {
        ops.push({ op: "up", button: "left" });
        this.mouseDown = false;
      }
    }

    // —— Pinch + vertical move = scroll ——
    if (poseClass === "pinch") {
      this.clearPointHold();
      if (this.scrollAnchorY == null) {
        this.scrollAnchorY = landmarks[8].y;
      } else {
        const dy = landmarks[8].y - this.scrollAnchorY;
        if (Math.abs(dy) >= SCROLL_THRESHOLD) {
          const ticks = Math.round(dy / SCROLL_THRESHOLD);
          if (ticks) ops.push({ op: "scroll", dy: ticks });
          this.scrollAnchorY = landmarks[8].y;
        }
      }
      const uv = desktopToUv(smoothed, screen);
      return {
        ops,
        pose: "scroll",
        cursor: smoothed,
        viz: {
          phase: "scroll",
          u: uv.x,
          v: uv.y,
          approach: 1,
          hold: 0,
          quality,
        },
      };
    }
    this.scrollAnchorY = null;

    // —— Point hold ≥ 1s = click ——
    if (poseClass === "point") {
      this.pointFrames += 1;
      if (this.pointFrames < POINT_ARM_FRAMES) {
        const uv = desktopToUv(smoothed, screen);
        return {
          ops,
          pose: "point",
          cursor: smoothed,
          viz: { phase: "point", u: uv.x, v: uv.y, approach: 0, hold: 0, quality },
        };
      }
      if (this.pointSince == null) this.pointSince = nowMs;
      const holdMs = nowMs - this.pointSince;
      const need = Math.max(400, s.pointClickMs || 1000);
      const hold = clamp01(holdMs / need);
      const cooldown = s.pointClickCooldownMs || 700;
      if (
        !this.pointClicked &&
        holdMs >= need &&
        nowMs - this.lastPointClickAt >= cooldown
      ) {
        ops.push({ op: "click", button: "left" });
        this.pointClicked = true;
        this.lastPointClickAt = nowMs;
      }
      const uv = desktopToUv(smoothed, screen);
      return {
        ops,
        pose: this.pointClicked ? "point" : "point_hold",
        cursor: smoothed,
        viz: {
          phase: this.pointClicked ? "point" : "point_hold",
          u: uv.x,
          v: uv.y,
          approach: 0,
          hold: this.pointClicked ? 0 : hold,
          locked: hold > 0.05 && !this.pointClicked,
          quality,
        },
      };
    }

    this.clearPointHold();

    // —— Open / idle pointing ——
    const uv = desktopToUv(smoothed, screen);
    return {
      ops,
      pose: "point",
      cursor: smoothed,
      viz: { phase: "point", u: uv.x, v: uv.y, approach: 0, hold: 0, quality },
    };
  }
}
