"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { computeViewBounds, computeSurfaceLayouts, hitTestLayouts } = require("../../electron/browser-surface-compositor.cjs");

const viewport = { left: 72, top: 0, width: 1000, height: 700, devicePixelRatio: 2 };
const camera = { x: 100, y: 50, zoom: 0.5 };
const view = (id, x, y, w = 800, h = 600, zOrder = 0) => ({ id, x, y, width: w, height: h, zOrder });

test("M07.02 world coordinates map to DIP/device bounds with sidebar and zoom", () => {
  const bounds = computeViewBounds(view("a", 300, 250), camera, viewport);
  // x = 72 + (300-100)*0.5 = 172; y = 0 + (250-50)*0.5 = 100; 800x600 -> 400x300
  assert.deepEqual(bounds.bounds, { x: 172, y: 100, width: 400, height: 300 });
  assert.deepEqual(bounds.clippedBounds, { x: 172, y: 100, width: 400, height: 300 });
  assert.deepEqual(bounds.pixelBounds, { x: 344, y: 200, width: 800, height: 600 });
  assert.equal(bounds.visible, true);
  assert.equal(bounds.zoom, 0.5);
});

test("M07.03 offscreen and partially clipped tabs expose bounded native rects", () => {
  const off = computeViewBounds(view("off", -5000, -5000), camera, viewport);
  assert.equal(off.visible, false);
  assert.equal(off.clippedBounds, null);
  assert.equal(off.fullyClipped, true);
  // Starts left of the sidebar edge (x=72): screen x = 72 + (0-100)*0.5 = 22.
  const clipped = computeViewBounds(view("edge", 0, 0, 800, 600), camera, viewport);
  assert.equal(clipped.bounds.x, 22);
  assert.deepEqual(clipped.clippedBounds, { x: 72, y: 0, width: 350, height: 275 });
  assert.equal(clipped.visible, true);
});

test("M07.03 maximized tab occupies the full viewport at scale 1 and hides others", () => {
  const result = computeSurfaceLayouts({
    views: [view("back", 0, 0, 800, 600, 1), { ...view("front", 999, 999, 10, 10, 2), maximized: true }],
    camera, viewport,
  });
  const front = result.layouts.find((item) => item.id === "front");
  const back = result.layouts.find((item) => item.id === "back");
  assert.deepEqual(front.clippedBounds, { x: 72, y: 0, width: 1000, height: 700 });
  assert.equal(front.zoom, 1);
  assert.equal(front.visible, true);
  assert.equal(back.visible, false);
  assert.deepEqual(result.visibleIds, ["front"]);
  assert.equal(result.topmostId, "front");
  assert.equal(hitTestLayouts(result, { x: 100, y: 100 }), "front");
});

test("M07.03 z-order, overlap diagnostics and hit testing are deterministic", () => {
  const result = computeSurfaceLayouts({
    views: [view("b", 300, 250, 800, 600, 5), view("a", 300, 250, 400, 300, 2), view("c", -9999, 0, 100, 100, 9)],
    camera, viewport,
  });
  assert.deepEqual(result.visibleIds, ["a", "b"]);
  assert.equal(result.topmostId, "b");
  const a = result.layouts.find((item) => item.id === "a");
  assert.deepEqual(a.occludedBy, ["b"]);
  assert.equal(a.fullyOccluded, true);
  assert.equal(hitTestLayouts(result, { x: 200, y: 150 }), "b");
  assert.equal(hitTestLayouts(result, { x: 10, y: 10 }), null);
  // Equal zOrder breaks ties by id so peers converge on the same order.
  const tie = computeSurfaceLayouts({ views: [view("z", 300, 250, 100, 100, 1), view("a", 300, 250, 100, 100, 1)], camera, viewport });
  assert.deepEqual(tie.visibleIds, ["a", "z"]);
});

test("M07.02 invalid geometry, zoom and duplicate/multiple maximized views fail closed", () => {
  assert.throws(() => computeViewBounds(view("x", 0, 0), { x: 0, y: 0, zoom: 0 }, viewport), /zoom/);
  assert.throws(() => computeViewBounds({ ...view("x", 0, 0), width: -1 }, camera, viewport), /width/);
  assert.throws(() => computeSurfaceLayouts({ views: [view("a", 0, 0), view("a", 1, 1)], camera, viewport }), /unique/);
  assert.throws(() => computeSurfaceLayouts({ views: [
    { ...view("a", 0, 0), maximized: true }, { ...view("b", 0, 0), maximized: true },
  ], camera, viewport }), /maximized/);
});
