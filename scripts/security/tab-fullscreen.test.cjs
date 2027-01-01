"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Maximize fills the device screen: native window fullscreen + scale-1 layout", () => {
  const canvas = read("src/components/SpaceCanvasPage.tsx");
  // One tab at a time; the camera transform is neutralized while maximized.
  assert.match(canvas, /const \[maximizedId, setMaximizedId\] = useState<string \| null>\(null\)/);
  assert.match(canvas, /maximizedRef\.current/);
  assert.match(canvas, /\? "none"/);
  // Laid out at the measured viewport, at scale 1, above the other tabs.
  assert.match(canvas, /scale=\{maximized \? 1 : zoom\}/);
  assert.match(canvas, /disableDragging=\{maximized\}/);
  assert.match(canvas, /1_000_000/);
  // Maximize is a local view change: no shared geometry rewrite or broadcast.
  assert.doesNotMatch(canvas, /maximizedGeometryRef/);
  assert.doesNotMatch(canvas, /maximizedIds/);
  // Native fullscreen goes through the versioned bridge, with a browser fallback.
  assert.match(canvas, /setFullscreen\(on\)/);
  assert.match(canvas, /requestFullscreen/);
  // Restoring a tab only restores the tab: the Electron window stays fullscreen.
  assert.match(canvas, /if \(next\) \{\s*applyDesktopFullscreen\(true\);\s*\} else if \(!window\.cubics\?\.isElectron\) \{/s);
});

test("A new tab opens at the viewport dimensions it would have maximized", () => {
  const canvas = read("src/components/SpaceCanvasPage.tsx");
  assert.match(canvas, /const getNewTabSize = useCallback\(\(\) => \{/);
  assert.match(canvas, /const \{ width, height \} = viewportSizeRef\.current;/);
  assert.match(canvas, /w: Math\.round\(width > 0 \? width : DEFAULT_W\)/);
  assert.match(canvas, /h: Math\.round\(height > 0 \? height : DEFAULT_H\)/);
  assert.match(canvas, /const \{ w, h \} = getNewTabSize\(\);\s*\n\s*await addWidgetFromUrl\(\{ title, url, w, h \}\);/);
  assert.doesNotMatch(canvas, /addWidgetFromUrl\(\{ title, url, w: DEFAULT_W, h: DEFAULT_H \}\)/);
});

test("Native fullscreen IPC is sender-validated, boolean-only and presentation-only", () => {
  const main = read("electron/main.js");
  assert.match(main, /ipcMain\.handle\("cubics:set-fullscreen"/);
  assert.match(main, /isTrustedRenderer\(event, mainWindow, appOrigin\)/);
  assert.match(main, /typeof on !== "boolean"/);
  // One native transition only, guarded, never the HTML fallback alongside it.
  assert.match(main, /mainWindow\.setFullScreen\(on\)/);
  assert.doesNotMatch(main, /setSimpleFullScreen|setKiosk/);
  assert.doesNotMatch(main, /cubics:set-fullscreen[\s\S]{0,500}(requestFullscreen|getURL|clearData|sendInputEvent)/);

  const preload = read("electron/preload.js");
  assert.match(preload, /setFullscreen\(on\)/);
  assert.match(preload, /onFullscreenChange\(callback\)/);
  assert.match(preload, /Invalid fullscreen state/);

  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  const entry = inventory.ipc.find(x => x.event === "cubics:set-fullscreen");
  assert.ok(entry && entry.permission.length > 30);
});

test("Streamed viewers request the tab's real on-screen resolution, never the world size", () => {
  const view = read("src/components/StreamedTabView.tsx");
  assert.match(view, /getBoundingClientRect/);
  assert.match(view, /new ResizeObserver/);
  assert.match(view, /window\.devicePixelRatio/);
  assert.doesNotMatch(view, /widget\.w \* lodZoom \* dpr/);
});