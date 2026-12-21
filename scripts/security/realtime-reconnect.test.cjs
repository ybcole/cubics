"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M18 a routine reconnect never flashes streaming tabs back to loading", () => {
  const hub = read("src/lib/live/hub.ts");
  // The snapshot is cleared once per page/room attach, not on every reconnect.
  assert.match(hub, /useHub\.setState\(\{ socketId: next\.id \?\? null, snapshotLoaded: false, hostStates: \{\}, viewerCounts: \{\} \}\)/);
  assert.match(hub, /const onConnect = \(\) => \{\s*\/\/[\s\S]*?useHub\.setState\(\{ socketId: next\.id \?\? null \}\);/);
  assert.match(hub, /const onDisconnect = \(\) => useHub\.setState\(\{ socketId: null \}\);/);
  assert.doesNotMatch(hub, /onDisconnect = \(\) => useHub\.setState\(\{ socketId: null, snapshotLoaded: false \}\)/);
});

test("M18 expired sessions renew in place instead of rejoining the room", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  const start = page.indexOf('socket.on("auth:expired"');
  assert.ok(start > 0);
  const block = page.slice(start, start + 700);
  assert.match(block, /const token = await getToken\(\)/);
  assert.match(block, /socket\.emit\("auth:refresh", \{ token \}\)/);
  assert.match(block, /socket\.disconnect\(\)\.connect\(\)/);
  // Refresh must be attempted before the fallback reconnect.
  assert.ok(block.indexOf("auth:refresh") < block.indexOf("disconnect().connect()"));
});

test("M18 direct viewers re-request their peer connection after a reconnect", () => {
  const view = read("src/components/StreamedTabView.tsx");
  assert.match(view, /const socketId = useHub\(\(s\) => s\.socketId\)/);
  // The P2P effect depends on the socket id, so the server-side peer registry
  // being cleared on reconnect cannot leave a dead video.
  const p2pEffect = view.slice(view.indexOf("TAB_TRANSPORT !== \"p2p\""));
  assert.match(p2pEffect.slice(0, 2600), /\[streaming, widget\.id, attachStream, socketId\]/);
});
