"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M10/M12 right-drag marquee selects tabs with a Windows-style blue outline", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  const css = read("src/app/globals.css");
  assert.match(page, /if \(e\.button === 2\) \{ startMarquee\(e\); return; \}/);
  assert.match(page, /if \(e\.button !== undefined && e\.button !== 0\) return;/);
  assert.match(page, /const startMarquee = \(e: React\.PointerEvent\) => \{/);
  assert.match(page, /isSelectingRef\.current = true/);
  assert.match(page, /setMarquee\(\{ x: e\.clientX, y: e\.clientY, w: 0, h: 0 \}\)/);
  assert.match(page, /const hits = widgetsRef\.current\.filter/);
  assert.match(page, /selected=\{selectedIds\.has\(widget\.id\)\}/);
  assert.match(page, /widget-selected/);
  assert.match(css, /\.canvas-selection-box \{[\s\S]*?border: 1px solid #0078d7;[\s\S]*?background: rgba\(0, 120, 215, 0\.18\);/);
  assert.match(css, /\.react-rnd\.widget-selected \{[\s\S]*?outline: 2px solid #0078d7;/);
  assert.match(page, /cursor: marquee \? "crosshair"/);
});

test("M10/M12 right-click on a selection opens a menu whose first action deletes selected tabs", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(page, /const handleCanvasContextMenu = \(e: React\.MouseEvent\) => \{/);
  assert.match(page, /const inSelection = \(targetId && selectedIdsRef\.current\.has\(targetId\)\)/);
  assert.match(page, /onContextMenu=\{handleCanvasContextMenu\}/);
  assert.match(page, /className="menu canvas-context-menu"/);
  assert.match(page, /role="menuitem" className="menu-item menu-item-danger" onClick=\{deleteSelection\}/);
  assert.match(page, /Delete \$\{selectedIds\.size\} tabs/);
  assert.match(page, /const deleteSelection = useCallback\(\(\) => \{/);
  assert.match(page, /for \(const id of ids\) deleteWidget\(id\);/);
  assert.match(page, /onPointerDownCapture=\{handleActivate\}/);
  assert.match(page, /data-widget-id=\{widget\.id\}/);
});

test("M10/M12 right-click inside a selected guest page opens the same selection menu", () => {
  const main = read("electron/main.js");
  const preload = read("electron/preload.js");
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(main, /guest\.on\("context-menu", \(_event, params\) => \{/);
  assert.match(main, /host\.send\("cubics:guest-context-menu", \{ webContentsId: guest\.id, x, y \}\)/);
  assert.match(preload, /onGuestContextMenu\(callback\)/);
  assert.match(page, /bridge\.onGuestContextMenu\(\(\{ webContentsId, x, y \}\) => \{/);
  assert.match(page, /selectedIdsRef\.current\.has\(widgetId\)/);
  assert.match(page, /const scaleX = rect\.width \/ Math\.max\(1, view\.clientWidth \|\| rect\.width\)/);
});

test("M12 canvas panning keeps HUD/search/chat enabled; tab interaction hides chrome smoothly", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  const header = read("src/components/AppHeader.tsx");
  const css = read("src/app/globals.css");
  assert.doesNotMatch(page, /cubics:collapse-sidebar/);
  assert.doesNotMatch(page.slice(page.indexOf("const handlePanStart"), page.indexOf("const handlePanMove")), /setChatOpen\(false\)/);
  assert.match(page, /const hideCanvasChrome = useCallback\(\(\) => \{/);
  assert.match(page, /const raiseWidget = useCallback\(\(id: string\) => \{[\s\S]*?hideCanvasChrome\(\);/);
  assert.match(page, /if \(\(e\.target as Element \| null\)\?\.closest\?\.\("\.react-rnd, \.widget-card"\)\) setChatOpen\(false\)/);
  assert.match(header, /if \(target\?\.closest\?\.\("\.react-rnd, \.widget-card"\)\) onClose\(\)/);
  assert.match(header, /hud-root/);
  assert.match(css, /\.hud-root\.is-closed \{[\s\S]*?opacity: 0;[\s\S]*?transition: opacity 180ms ease/);
});
