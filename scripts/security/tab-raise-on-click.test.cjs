"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Pressing a tab anywhere raises it: host chrome clicks and guest focus both reorder z-order", () => {
  const canvas = read("src/components/SpaceCanvasPage.tsx");
  // One raise function, used by the widget wrapper and the guest-focus bridge.
  assert.match(canvas, /const raiseWidget = useCallback/);
  assert.match(canvas, /onPointerDownCapture=\{handleActivate\}/);
  assert.match(canvas, /onFocusCapture=\{handleActivate\}/);
  assert.match(canvas, /onActivate=\{raiseWidget\}/);
  // Guest clicks never reach the host DOM, so map the focused guest by id.
  assert.match(canvas, /onGuestFocus/);
  assert.match(canvas, /getWebContentsId/);
  assert.match(canvas, /data-widget-id/);
});

test("Guest focus notification is main-originated, approved-guest-only and numeric", () => {
  const main = read("electron/main.js");
  assert.match(main, /guest\.on\("focus"/);
  assert.match(main, /host\.send\("cubics:guest-focus", guest\.id\)/);
  // Only guests that passed the issued-session check register this listener.
  const attach = main.slice(main.indexOf('on("did-attach-webview"'), main.indexOf('on("did-navigate", remember)'));
  assert.match(attach, /isIssuedGuestSession\(guest\)/);
  assert.match(attach, /approvedGuestIds\.add\(guest\.id\)/);
  assert.match(attach, /guest\.on\("focus"/);

  const preload = read("electron/preload.js");
  assert.match(preload, /onGuestFocus\(callback\)/);
  assert.match(preload, /Number\.isSafeInteger\(id\)/);

  // One-way main->renderer notifications are not ipcMain.handle channels, so
  // they stay out of the invoke inventory (which must match handlers exactly).
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  assert.equal(inventory.ipc.find(x => x.event === "cubics:guest-focus"), undefined);
});