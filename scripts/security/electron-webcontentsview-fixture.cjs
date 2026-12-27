"use strict";
// M07.01/M07.04/M07.05 spike: real WebContentsView children mounted and laid
// out by the M07 compositor (bounds/clipping/hidden/maximized). Test-only
// fixture; production still uses the legacy webview adapter until parity.
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, WebContentsView } = require("electron");
const { computeSurfaceLayouts } = require("../../electron/browser-surface-compositor.cjs");

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "cubics-m07-")));
app.commandLine.appendSwitch("disable-renderer-backgrounding");

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const id = req.url.slice(1) || "a";
      res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
      res.end(`<!doctype html><title>M07 ${id}</title><body style="margin:0;background:hsl(${id.charCodeAt(0)*40} 40% 70%);font:20px sans-serif">${id}</body>`);
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}
async function run() {
  const server = await serve();
  const origin = "http://127.0.0.1:" + server.address().port;
  const win = new BrowserWindow({ show: true, width: 1000, height: 700, backgroundColor: "#222" });
  const views = new Map();
  for (const id of ["a", "b", "c"]) {
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: `persist:cubics-m07-${id}` },
    });
    view.setBackgroundColor("#ffffff");
    win.contentView.addChildView(view);
    await view.webContents.loadURL(`${origin}/${id}`);
    views.set(id, view);
  }
  const viewport = { left: 0, top: 0, width: 1000, height: 700, devicePixelRatio: 2 };
  const camera = { x: 50, y: 20, zoom: 0.5 };
  const items = [
    { id: "a", x: 100, y: 100, width: 800, height: 600, zOrder: 1 },
    { id: "b", x: 1700, y: 900, width: 800, height: 600, zOrder: 2 },
    { id: "c", x: 10_000, y: 10_000, width: 800, height: 600, zOrder: 3 },
  ];
  function apply(layout) {
    for (const item of layout.layouts) {
      const view = views.get(item.id);
      view.setVisible(item.visible);
      if (!item.visible) continue;
      const b = item.clippedBounds;
      view.setBounds({
        x: Math.round(b.x), y: Math.round(b.y),
        width: Math.max(1, Math.round(b.width)), height: Math.max(1, Math.round(b.height)),
      });
    }
  }
  const first = computeSurfaceLayouts({ views: items, camera, viewport });
  apply(first);
  const a = views.get("a").getBounds();
  const b = views.get("b").getBounds();
  const c = views.get("c");
  if (a.x !== 25 || a.y !== 40 || a.width !== 400 || a.height !== 300) throw new Error("M07 bounds mismatch: " + JSON.stringify(a));
  // b is clipped at the viewport right/bottom: x=(1700-50)*.5=825, y=(900-20)*.5=440.
  if (b.x !== 825 || b.y !== 440 || b.width !== 175 || b.height !== 260) throw new Error("M07 clipping mismatch: " + JSON.stringify(b));
  if (first.layouts.find((x) => x.id === "c").visible) throw new Error("Offscreen view should be hidden");
  // Bring c into view by moving the camera and verify its native bounds update.
  const moved = computeSurfaceLayouts({ views: items, camera: { x: 9900, y: 9900, zoom: 1 }, viewport });
  apply(moved);
  const movedC = c.getBounds();
  if (movedC.x !== 100 || movedC.y !== 100 || movedC.width !== 800 || movedC.height !== 600) {
    throw new Error("Offscreen view did not receive bounds when panned in: " + JSON.stringify(movedC));
  }
  // Maximized surface covers the viewport and hides peers.
  const max = computeSurfaceLayouts({ views: items.map((item) => item.id === "a" ? { ...item, maximized: true } : item), camera, viewport });
  apply(max);
  if (!max.visibleIds || max.visibleIds.join() !== "a") throw new Error("Maximized z-order failed");
  const maxA = views.get("a").getBounds();
  if (maxA.x !== 0 || maxA.y !== 0 || maxA.width !== 1000 || maxA.height !== 700) throw new Error("Maximized bounds mismatch: " + JSON.stringify(maxA));
  for (const view of views.values()) view.webContents.close();
  console.log("M07_WEBVIEW_VIEW_PASS: native WebContentsView bounds, clipping, offscreen hiding, pan-in and maximized layout applied by compositor");
  win.destroy();
  server.close();
  app.exit(0);
}
app.whenReady().then(run).catch((error) => {
  console.error("M07_WEBVIEW_VIEW_FAIL:", error?.stack || String(error));
  app.exit(1);
});
