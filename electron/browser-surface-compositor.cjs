"use strict";

// M07.02-M07.05 / ADR-0002 prototype: deterministic world-to-native bounds,
// clipping, stacking, hit testing and occlusion for future WebContentsView
// surfaces. Pure and Electron-free; wiring to BrowserWindow contentView is
// still behind the legacy webview adapter until native parity is proven.
const MAX_COORD = 10_000_000;
const MAX_DIMENSION = 100_000;

function finite(value, name, limit = MAX_COORD) {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > limit) {
    throw new TypeError(`${name} must be a finite bounded number`);
  }
  return value;
}
function dimension(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_DIMENSION) {
    throw new TypeError(`${name} must be a non-negative bounded size`);
  }
  return value;
}
function rect(x, y, width, height) {
  return { x, y, width, height };
}
function intersect(a, b) {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return null;
  return rect(left, top, right - left, bottom - top);
}
function contains(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;
}
function intersects(a, b) {
  return !!intersect(a, b);
}

function validateViewport(viewport) {
  if (!viewport || typeof viewport !== "object") throw new TypeError("viewport required");
  const width = dimension(viewport.width, "viewport.width");
  const height = dimension(viewport.height, "viewport.height");
  if (width === 0 || height === 0) throw new TypeError("viewport must be non-empty");
  const left = finite(viewport.left ?? 0, "viewport.left");
  const top = finite(viewport.top ?? 0, "viewport.top");
  const dpr = viewport.devicePixelRatio ?? 1;
  if (typeof dpr !== "number" || !Number.isFinite(dpr) || dpr <= 0 || dpr > 8) {
    throw new TypeError("viewport.devicePixelRatio is invalid");
  }
  return { left, top, width, height, devicePixelRatio: dpr };
}

function validateCamera(camera) {
  if (!camera || typeof camera !== "object") throw new TypeError("camera required");
  const zoom = camera.zoom;
  if (typeof zoom !== "number" || !Number.isFinite(zoom) || zoom <= 0 || zoom > 100) {
    throw new TypeError("camera.zoom must be positive and bounded");
  }
  return { x: finite(camera.x ?? 0, "camera.x"), y: finite(camera.y ?? 0, "camera.y"), zoom };
}

function validateViews(views) {
  if (!Array.isArray(views) || views.length > 1000) throw new TypeError("views must be a bounded array");
  const ids = new Set();
  const out = [];
  for (const view of views) {
    if (!view || typeof view !== "object" || typeof view.id !== "string" ||
        !view.id || view.id.length > 128 || ids.has(view.id)) {
      throw new TypeError("view requires a unique bounded id");
    }
    ids.add(view.id);
    const zOrder = view.zOrder ?? view.zIndex ?? 0;
    if (!Number.isFinite(zOrder)) throw new TypeError("view zOrder must be finite");
    out.push({
      id: view.id,
      x: finite(view.x ?? view.left ?? 0, "view.x"),
      y: finite(view.y ?? view.top ?? 0, "view.y"),
      width: dimension(view.width ?? view.w ?? 0, "view.width"),
      height: dimension(view.height ?? view.h ?? 0, "view.height"),
      zOrder,
      maximized: view.maximized === true,
    });
  }
  return out;
}

/** Convert one world-space widget into viewport (DIP) and device-pixel bounds. */
function computeViewBounds(view, camera, viewport) {
  const vp = validateViewport(viewport);
  const cam = validateCamera(camera);
  const item = validateViews([view])[0];
  const maximized = item.maximized;
  const zoom = maximized ? 1 : cam.zoom;
  const worldLeft = maximized ? 0 : item.x;
  const worldTop = maximized ? 0 : item.y;
  const width = maximized ? vp.width : item.width * zoom;
  const height = maximized ? vp.height : item.height * zoom;
  const x = maximized ? vp.left : vp.left + (worldLeft - cam.x) * zoom;
  const y = maximized ? vp.top : vp.top + (worldTop - cam.y) * zoom;
  const bounds = {
    x: Math.round((x + Number.EPSILON) * 1000) / 1000,
    y: Math.round((y + Number.EPSILON) * 1000) / 1000,
    width: Math.round((width + Number.EPSILON) * 1000) / 1000,
    height: Math.round((height + Number.EPSILON) * 1000) / 1000,
  };
  const viewportRect = rect(vp.left, vp.top, vp.width, vp.height);
  const clipped = maximized ? rect(vp.left, vp.top, vp.width, vp.height) : intersect(bounds, viewportRect);
  const pixelBounds = clipped ? {
    x: Math.round(clipped.x * vp.devicePixelRatio),
    y: Math.round(clipped.y * vp.devicePixelRatio),
    width: Math.round(clipped.width * vp.devicePixelRatio),
    height: Math.round(clipped.height * vp.devicePixelRatio),
  } : null;
  return {
    bounds, clippedBounds: clipped, pixelBounds,
    visible: !!clipped && clipped.width > 0 && clipped.height > 0,
    fullyClipped: !clipped, zoom,
  };
}

/** Deterministic layout for every tab: z-order, clipped bounds, visibility and
 * which higher surfaces overlap each tab. Maximized tab wins visibility. */
function computeSurfaceLayouts({ views, camera, viewport }) {
  const vp = validateViewport(viewport);
  const cam = validateCamera(camera);
  const items = validateViews(views);
  const ordered = items.slice().sort((a, b) => a.zOrder - b.zOrder || a.id.localeCompare(b.id));
  const maximized = ordered.filter((item) => item.maximized);
  if (maximized.length > 1) throw new Error("Only one maximized surface is allowed");
  const maxItem = maximized[0] ?? null;
  const layouts = ordered.map((item, order) => {
    const forceHidden = !!maxItem && maxItem.id !== item.id;
    const layout = computeViewBounds(item, cam, vp);
    const clipped = forceHidden ? null : layout.clippedBounds;
    return {
      id: item.id,
      zOrder: item.zOrder,
      order,
      maximized: item.maximized,
      bounds: layout.bounds,
      clippedBounds: clipped,
      pixelBounds: clipped ? {
        x: Math.round(clipped.x * vp.devicePixelRatio),
        y: Math.round(clipped.y * vp.devicePixelRatio),
        width: Math.round(clipped.width * vp.devicePixelRatio),
        height: Math.round(clipped.height * vp.devicePixelRatio),
      } : null,
      visible: !!clipped && clipped.width > 0 && clipped.height > 0 && !forceHidden,
      fullyClipped: layout.fullyClipped || forceHidden,
      zoom: layout.zoom,
    };
  });
  // Highest surfaces first for occlusion diagnostics.
  const active = layouts.filter((layout) => layout.visible);
  for (const layout of layouts) {
    if (!layout.visible || !layout.clippedBounds) {
      layout.occludedBy = [];
      layout.fullyOccluded = false;
      continue;
    }
    const higher = active.filter((other) => other.order > layout.order && intersects(other.clippedBounds, layout.clippedBounds));
    layout.occludedBy = higher.map((other) => other.id);
    layout.fullyOccluded = layout.occludedBy.length > 0 &&
      higher.some((other) => contains(other.clippedBounds, layout.clippedBounds));
  }
  return {
    viewport: vp,
    camera: cam,
    layouts,
    visibleIds: layouts.filter((layout) => layout.visible).map((layout) => layout.id),
    topmostId: layouts.filter((layout) => layout.visible).at(-1)?.id ?? null,
  };
}

/** Topmost visible surface containing a viewport (DIP) point. */
function hitTestLayouts(result, point) {
  if (!result || !Array.isArray(result.layouts)) throw new TypeError("layout required");
  if (!point || typeof point !== "object") throw new TypeError("point required");
  const x = finite(point.x, "point.x");
  const y = finite(point.y, "point.y");
  const visible = result.layouts.filter((layout) => layout.visible &&
    x >= layout.clippedBounds.x && y >= layout.clippedBounds.y &&
    x < layout.clippedBounds.x + layout.clippedBounds.width &&
    y < layout.clippedBounds.y + layout.clippedBounds.height);
  return visible.at(-1)?.id ?? null;
}

module.exports = { computeViewBounds, computeSurfaceLayouts, hitTestLayouts };
