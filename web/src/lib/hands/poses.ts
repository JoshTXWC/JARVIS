/**
 * Shared hand pose classification for HUD + Precision control.
 *
 * point  = index extended, other fingers folded (click-hold)
 * fist   = all fingers folded (drag / dual-fist resize)
 * pinch  = thumb–index close (scroll while moving)
 * open   = anything else
 */

export type HandPose = "point" | "fist" | "pinch" | "open";

export type Pt = { x: number; y: number };

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function tip(lm: Array<{ x: number; y: number }>, i: number): Pt {
  return { x: lm[i].x, y: lm[i].y };
}

/** Hand size proxy: wrist → middle MCP. */
export function handSize(lm: Array<{ x: number; y: number }>): number {
  return Math.max(1e-4, dist(tip(lm, 0), tip(lm, 9)));
}

/** Pinch distance normalized by hand size. */
export function normalizedPinch(lm: Array<{ x: number; y: number }>): number {
  return dist(tip(lm, 8), tip(lm, 4)) / handSize(lm);
}

export function isFingerFolded(
  lm: Array<{ x: number; y: number }>,
  tipIdx: number,
  mcpIdx: number,
): boolean {
  const t = tip(lm, tipIdx);
  const m = tip(lm, mcpIdx);
  const w = tip(lm, 0);
  return dist(t, w) < dist(m, w);
}

/**
 * Index fingertip (landmark 8). Keep extend at 0 so the cursor sits on the
 * tip — any forward bias reads as “off target.”
 */
export function indexPointer(
  lm: Array<{ x: number; y: number }>,
  extend = 0,
): Pt {
  const tip8 = tip(lm, 8);
  if (!extend) return tip8;
  const pip = tip(lm, 6);
  return {
    x: tip8.x + (tip8.x - pip.x) * extend,
    y: tip8.y + (tip8.y - pip.y) * extend,
  };
}

/** Pinch midpoint (thumb tip + index tip) in landmark space. */
export function pinchMid(lm: Array<{ x: number; y: number }>): Pt {
  const a = tip(lm, 4);
  const b = tip(lm, 8);
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
}

export function classifyHandPose(
  lm: Array<{ x: number; y: number }>,
  pinchActivate = 0.28,
): HandPose {
  if (!lm || lm.length < 21) return "open";
  if (normalizedPinch(lm) <= pinchActivate) return "pinch";

  const indexUp = !isFingerFolded(lm, 8, 5);
  const midFold = isFingerFolded(lm, 12, 9);
  const ringFold = isFingerFolded(lm, 16, 13);
  const pinkyFold = isFingerFolded(lm, 20, 17);

  if (!indexUp && midFold && ringFold && pinkyFold) return "fist";
  // Classic point: only index extended.
  if (indexUp && midFold && ringFold && pinkyFold) return "point";
  return "open";
}

/** Find nearest scrollable ancestor and apply deltaY (px). */
export function scrollAtPoint(x: number, y: number, deltaY: number): boolean {
  if (!Number.isFinite(deltaY) || Math.abs(deltaY) < 0.5) return false;
  const start = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!start) {
    window.scrollBy({ top: deltaY, left: 0, behavior: "auto" });
    return true;
  }
  let node: HTMLElement | null = start;
  while (node && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    const oy = style.overflowY;
    const canY =
      (oy === "auto" || oy === "scroll" || oy === "overlay") &&
      node.scrollHeight > node.clientHeight + 1;
    if (canY) {
      const prev = node.scrollTop;
      node.scrollTop = prev + deltaY;
      if (node.scrollTop !== prev) return true;
    }
    node = node.parentElement;
  }
  start.dispatchEvent(
    new WheelEvent("wheel", {
      deltaY,
      deltaMode: 0,
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      view: window,
    }),
  );
  window.scrollBy({ top: deltaY, left: 0, behavior: "auto" });
  return true;
}

/** Fire a DOM click at screen coords (HUD). */
export function clickAtPoint(x: number, y: number): void {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return;
  const clickable = el.closest(
    "button, a, input, select, textarea, [role='button'], [data-floating-id], [data-reticle]",
  ) as HTMLElement | null;
  const target = clickable || el;
  if (typeof (target as HTMLElement).click === "function") {
    (target as HTMLElement).click();
  }
  window.dispatchEvent(
    new CustomEvent("jarvis:hands-click", { detail: { x, y } }),
  );
}
