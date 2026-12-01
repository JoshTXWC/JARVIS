import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/lib/hands/precisionControl.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "node",
});
const { PrecisionController } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64")
);

const area = { x: 0, y: 0, width: 1000, height: 800 };
const target = { area, overlay: area, displays: [area] };

function hand(pose = "point", dx = 0, dy = 0) {
  const points = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.6 }));
  points[0] = { x: 0.5, y: 0.7 };
  points[4] = { x: 0.38, y: 0.54 };
  for (const [mcp, x, tipY, extended] of [
    [5, 0.46, 0.40, pose !== "fist"],
    [9, 0.50, 0.38, ["palm", "scroll", "right", "left"].includes(pose)],
    [13, 0.54, 0.40, pose === "palm"],
    [17, 0.58, 0.43, pose === "palm"],
  ]) {
    points[mcp] = { x, y: 0.56 };
    points[mcp + 1] = { x, y: 0.51 };
    points[mcp + 3] = { x, y: extended ? tipY : 0.62 };
  }
  if (pose === "left") points[4] = { x: 0.47, y: 0.41 };
  if (pose === "right") points[4] = { x: 0.515, y: 0.38 };
  if (pose === "fist") points[4] = { x: 0.43, y: 0.59 };
  return points.map((point) => ({ x: point.x + dx, y: point.y + dy }));
}

function tracker(layout = target, options = {}) {
  const controller = new PrecisionController();
  controller.configure(options);
  const events = [];
  return {
    frame(now, pose, dx, dy) {
      const result = controller.frame(pose === null ? null : hand(pose, dx, dy), layout, now);
      events.push(...result.ops);
      return result;
    },
    actions() { return events.filter(({ op }) => op !== "move"); },
  };
}

test("pinch debounce ignores a blip and consecutive left pinches remain left clicks", () => {
  const t = tracker();
  t.frame(0, "point");
  t.frame(16, "left");
  t.frame(32, "point");
  t.frame(64, "point");
  assert.deepEqual(t.actions(), []);

  for (const start of [95, 258]) {
    t.frame(start, "left");
    t.frame(start + 52, "left");
    t.frame(start + 76, "point");
    t.frame(start + 109, "point");
  }
  assert.deepEqual(t.actions(), [
    { op: "click", button: "left" }, { op: "click", button: "left" },
  ]);
});

test("middle finger pinch right-clicks and uses the point before the pinch", () => {
  const t = tracker();
  const pointing = t.frame(0, "point").cursor;
  t.frame(20, "right", 0.03);
  t.frame(110, "right", 0.03);
  t.frame(130, "point");
  const release = t.frame(165, "point");
  assert.deepEqual(release.ops, [
    { op: "move", x: Math.round(pointing.x), y: Math.round(pointing.y) },
    { op: "click", button: "right" },
  ]);
});

test("drag requires sustained pinch plus movement and drops immediately on loss", () => {
  const t = tracker();
  t.frame(0, "point");
  t.frame(20, "left");
  t.frame(180, "left", -0.05);
  t.frame(360, "left");
  assert.deepEqual(t.actions(), []);
  assert.equal(t.frame(440, "left", -0.055).pose, "dragging");
  assert.equal(t.frame(462, null).pose, "lost");
  t.frame(496, "left");
  t.frame(580, "point");
  t.frame(615, "point");
  assert.deepEqual(t.actions(), [{ op: "down", button: "left" }, { op: "release" }]);
});

test("scroll starts after a held V pose, freezes the cursor, and locks to one axis", () => {
  const t = tracker();
  const cursor = t.frame(0, "point").cursor;
  t.frame(20, "scroll");
  t.frame(90, "scroll", -0.06, 0.01);
  assert.deepEqual(t.actions(), []);
  const during = t.frame(170, "scroll", -0.06, 0.01);
  assert.deepEqual(during.cursor, cursor);
  assert.deepEqual(t.actions(), [{ op: "scroll", dx: 3, dy: 0 }]);
  t.frame(200, "scroll", -0.07, 0.05);
  t.frame(224, "point");
  assert.equal(t.actions().length, 1);
});

test("fist uses the last pointing target and ends its window grab on release", () => {
  const t = tracker();
  const cursor = t.frame(0, "point").cursor;
  t.frame(20, "fist");
  t.frame(210, "fist");
  assert.deepEqual(t.actions(), []);
  t.frame(330, "fist");
  t.frame(360, "fist", -0.06);
  t.frame(390, "point");
  const events = t.actions();
  assert.deepEqual(events[0], { op: "win_grab", x: Math.round(cursor.x), y: Math.round(cursor.y) });
  assert.equal(events[1].op, "win_drag");
  assert.equal(events[2].op, "win_drop");
});

test("open palm shows an action menu and selecting a tile never clicks the foreground app", () => {
  const t = tracker(target, { palmMenuHoldMs: 500 });
  t.frame(0, "point");
  t.frame(30, "palm");
  t.frame(200, "palm");
  t.frame(380, "palm");
  assert.equal(t.frame(550, "palm").menu.title, "Desktop actions");
  let result;
  // Aim at the lower-left on-screen keyboard tile and settle.
  for (let ms = 570; ms <= 870; ms += 30) result = t.frame(ms, "point", 0.21, 0.255);
  assert.equal(result.menu.selected, "keyboard");
  assert.deepEqual(result.ops, []);
  t.frame(890, "left", 0.21, 0.255);
  t.frame(970, "left", 0.21, 0.255);
  t.frame(990, "point", 0.21, 0.255);
  assert.equal(t.frame(1030, "point", 0.21, 0.255).menu, null);
  assert.deepEqual(t.actions(), [{ op: "shortcut", action: "keyboard" }]);
});

test("cursor stays on a real display and a selected monitor uses virtual overlay coordinates", () => {
  const secondary = { x: -900, y: 200, width: 900, height: 650 };
  const virtual = { x: -900, y: 0, width: 1900, height: 850 };
  const t = tracker({ area: secondary, overlay: virtual, displays: [secondary] });
  const { cursor, viz } = t.frame(0, "point");
  assert.ok(cursor.x < 0 && cursor.y >= 200);
  assert.ok(viz.u >= 0 && viz.u < 900 / 1900);

  const all = tracker({ area: virtual, overlay: virtual, displays: [area, secondary] });
  const point = all.frame(0, "point", 0.25, -0.25).cursor;
  assert.ok(point.x < 0 && point.y >= 200);
});
