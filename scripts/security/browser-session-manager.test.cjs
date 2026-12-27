"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBrowserSessionManager, STATES } = require("../../electron/browser-session-manager.cjs");

function baseManager(extra = {}) {
  let time = 1000;
  return createBrowserSessionManager({ now: () => ++time, ...extra });
}
function created(manager, overrides = {}) {
  const result = manager.create({
    tabId: "tab-1", roomId: "room-1", ownerId: "owner-1", profileId: "bp1_abc",
    kind: "tab", url: "https://example.com/start", ...overrides,
  });
  assert.equal(result.ok, true);
  return result.session;
}

test("M06.01/M06.06 stable tab id and generation survive view detach and offscreen movement", () => {
  const manager = baseManager();
  const session = created(manager);
  assert.equal(session.state, STATES.UNINITIALIZED);
  assert.equal(session.generation, 1);
  assert.equal(manager.attach("tab-1", { generation: 1, webContentsId: 7 }).ok, true);
  assert.equal(manager.markActive("tab-1", 1).ok, true);
  assert.equal(manager.recordFromNative("tab-1", {
    generation: 1, webContentsId: 7, url: "https://example.com/next", title: "Next", loading: false,
  }).ok, true);
  assert.equal(manager.get("tab-1").url, "https://example.com/next");
  // The React view detaches; the native session must stay alive in background.
  const detached = manager.detach("tab-1", { generation: 1, webContentsId: 7 });
  assert.equal(detached.ok, true);
  assert.equal(detached.session.state, STATES.BACKGROUND);
  assert.equal(detached.session.webContentsId, null);
  assert.equal(manager.get("tab-1").url, "https://example.com/next");
  // Reattaching a fresh view uses the same generation and never resets state.
  const reattached = manager.attach("tab-1", { generation: 1, webContentsId: 9 });
  assert.equal(reattached.ok, true);
  assert.equal(reattached.session.state, STATES.WARMING);
  assert.equal(reattached.session.generation, 1);
  assert.equal(manager.get("tab-1").url, "https://example.com/next");
  assert.equal(manager.markActive("tab-1", 1).session.state, STATES.ACTIVE);
});

test("M06.03 lifecycle transitions are explicit and invalid moves are rejected", () => {
  const manager = baseManager();
  created(manager);
  assert.equal(manager.markActive("tab-1", 1).error, "not-attached");
  manager.attach("tab-1", { generation: 1, webContentsId: 2 });
  assert.equal(manager.markActive("tab-1", 1).ok, true);
  assert.equal(manager.markBackground("tab-1", 1).session.state, STATES.BACKGROUND);
  assert.equal(manager.suspend("tab-1", 1).session.state, STATES.SUSPENDED);
  const resumed = manager.resume("tab-1", 1);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.session.state, STATES.WARMING);
  assert.equal(manager.resume("tab-1", 1).error, "invalid-transition:warming->resume");
  assert.equal(manager.attach("tab-1", { generation: 1, webContentsId: 3 }).error, "already-attached");
});

test("M06.04/M06.07 stale generation and stale webContents cannot mutate a recreated session", () => {
  const manager = baseManager();
  created(manager);
  manager.attach("tab-1", { generation: 1, webContentsId: 4 });
  manager.markActive("tab-1", 1);
  const crashed = manager.crash("tab-1", { generation: 1, reason: "oom" });
  assert.equal(crashed.ok, true);
  assert.equal(crashed.session.state, STATES.CRASHED);
  assert.equal(crashed.session.generation, 2);
  assert.equal(manager.get("tab-1").generation, 2);
  // Old surface and old generation are both dead.
  assert.equal(manager.markBackground("tab-1", 1).error, "stale-generation");
  assert.equal(manager.recordFromNative("tab-1", { generation: 1, webContentsId: 4, url: "https://bad.example" }).error, "stale-generation");
  assert.equal(manager.detach("tab-1", { generation: 1, webContentsId: 4 }).error, "stale-generation");
  const recovered = manager.attach("tab-1", { generation: 2, webContentsId: 5 });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.session.state, STATES.WARMING);
  assert.equal(recovered.session.crashedReason, "");
  assert.equal(manager.recordFromNative("tab-1", { generation: 2, webContentsId: 4, url: "https://bad.example" }).error, "stale-webcontents");
  assert.equal(manager.recordFromNative("tab-1", { generation: 2, webContentsId: 5, url: "https://good.example" }).session.url, "https://good.example/");
});

test("M06.02/M06.07 destroy invalidates commands and a reused id gets a new generation", () => {
  const manager = baseManager();
  created(manager);
  manager.attach("tab-1", { generation: 1, webContentsId: 1 });
  const destroyed = manager.destroy("tab-1", 1);
  assert.equal(destroyed.ok, true);
  assert.equal(destroyed.session.state, STATES.CLOSED);
  assert.equal(destroyed.session.generation, 2);
  assert.equal(destroyed.session.closedAt !== null, true);
  assert.equal(manager.attach("tab-1", { generation: 1, webContentsId: 1 }).error, "stale-generation");
  assert.equal(manager.destroy("tab-1", 1).error, "stale-generation");
  assert.equal(manager.list().length, 0);
  assert.equal(manager.list({ includeClosed: true }).length, 1);
  const recreated = created(manager, { url: "https://example.com/new" });
  assert.equal(recreated.generation, 3);
  assert.equal(recreated.state, STATES.UNINITIALIZED);
  assert.equal(recreated.url, "https://example.com/new");
  assert.equal(manager.attach("tab-1", { generation: 1, webContentsId: 2 }).error, "stale-generation");
  assert.equal(manager.attach("tab-1", { generation: 3, webContentsId: 2 }).ok, true);
});

test("M06.02 authorization is checked for create, attach, native updates, resize and destroy", () => {
  const denied = [];
  const manager = baseManager({ authorize: (action, session) => {
    if (action === "create") return session === null;
    return !denied.includes(action);
  } });
  created(manager);
  assert.equal(manager.attach("tab-1", { generation: 1, webContentsId: 1 }).ok, true);
  manager.markActive("tab-1", 1);
  denied.push("record");
  assert.equal(manager.recordFromNative("tab-1", { generation: 1, webContentsId: 1, title: "x" }).error, "unauthorized");
  denied.push("resize");
  assert.equal(manager.resize("tab-1", { generation: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } }).error, "unauthorized");
  denied.push("destroy");
  assert.equal(manager.destroy("tab-1", 1).error, "unauthorized");
  assert.equal(manager.get("tab-1").state, STATES.ACTIVE);
});

test("M06.02 input metadata is bounded and unsafe URLs are rejected", () => {
  const manager = baseManager();
  const session = created(manager, { title: "  hello\n\tworld  " });
  assert.equal(session.title, "hello world");
  assert.throws(() => manager.create({ tabId: "tab-2", roomId: "room", ownerId: "owner", profileId: "bp1_p", url: "javascript:alert(1)" }), /must use/);
  assert.equal(manager.get("tab-2"), null);
  manager.attach("tab-1", { generation: 1, webContentsId: 2 });
  assert.equal(manager.resize("tab-1", { generation: 1, bounds: { x: 1, y: 2, width: 800, height: 600 } }).session.bounds.width, 800);
  assert.throws(() => manager.resize("tab-1", { generation: 1, bounds: { x: 0, y: 0, width: -1, height: 1 } }), /negative/);
  assert.equal(manager.recordFromNative("tab-1", { generation: 1, webContentsId: 2, title: "x".repeat(500) }).session.title.length, 200);
  assert.equal(manager.recordFromNative("tab-1", { generation: 1, webContentsId: 2, audio: true }).session.audio, true);
});

test("M06.08 manager snapshots and stats are immutable and omit native objects", () => {
  const manager = baseManager();
  const session = created(manager);
  assert.throws(() => { session.url = "https://mutated.example/"; }, TypeError);
  manager.attach("tab-1", { generation: 1, webContentsId: 3 });
  const live = manager.get("tab-1");
  assert.equal(live.url, "https://example.com/start");
  const stats = manager.stats();
  assert.equal(stats.total, 1);
  assert.equal(stats.byState.uninitialized, 0);
  assert.equal(stats.byState.warming, 1);
  assert.doesNotMatch(JSON.stringify(manager.list()), /BrowserWindow|ipcMain|object Object/);
  assert.equal(typeof manager.get("tab-1").webContentsId, "number");
});

test("M06.01 main binds only approved host-owned guests to stable tab sessions", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");
  const main = read("electron/main.js");
  const preload = read("electron/preload.js");
  const streamed = read("src/components/StreamedTabView.tsx");
  const personal = read("src/components/PersonalTabView.tsx");
  assert.match(main, /ipcMain\.handle\("cubics:register-browser-session"/);
  assert.match(main, /isTrustedRenderer\(event, mainWindow, appOrigin\)/);
  assert.match(main, /approvedGuestIds\.has\(guest\.id\)/);
  assert.match(main, /isIssuedGuestSession\(guest\)/);
  assert.match(main, /guest\.session !== session\.fromPartition\(partition\)/);
  assert.match(main, /guest\.hostWebContents !== event\.sender/);
  assert.match(main, /browserSessions\.create\(/);
  assert.match(main, /browserSessions\.attach\(/);
  assert.match(main, /browserSessions\.recordFromNative\(/);
  assert.match(main, /browserSessions\.crash\(/);
  assert.match(main, /closeAllBrowserSessions\(\)/);
  assert.match(preload, /registerBrowserSession\(kind, widgetId, roomId, expectedUserId, webContentsId\)/);
  assert.match(streamed, /registerBrowserSession\("tab", widget\.id, widget\.roomId, currentUserId, guestId\)/);
  assert.match(personal, /registerBrowserSession\("personal", widget\.id, widget\.roomId, userId, guestId\)/);
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  const entry = inventory.ipc.find((item) => item.event === "cubics:register-browser-session");
  assert.ok(entry && entry.permission.length > 30);
});

test("M06.07 explicit tab delete closes the owned session and guest", () => {
  const fs = require("node:fs"), path = require("node:path");
  const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");
  const main = read("electron/main.js");
  const preload = read("electron/preload.js");
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(main, /ipcMain\.handle\("cubics:close-browser-session"/);
  assert.match(main, /browserSessions\.destroy\(tabId, session\.generation\)/);
  assert.match(main, /binding\.tabId !== tabId/);
  assert.match(preload, /closeBrowserSession\(tabId, expectedUserId\)/);
  assert.match(page, /window\.cubics\?\.closeBrowserSession\?\.\(id, clerkUserId\)/);
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  assert.ok(inventory.ipc.some((item) => item.event === "cubics:close-browser-session"));
});

test("M08.06 recovery checkpoint omits personal URLs/tokens and restores honestly crashed sessions", () => {
  const manager = baseManager();
  created(manager, { tabId: "personal-1", kind: "personal", url: "https://private.example/secret-path?token=abc", title: "Private" });
  created(manager, { tabId: "live-1", kind: "tab", url: "https://example.com/private/path?token=abc", title: "Live" });
  manager.attach("live-1", { generation: 1, webContentsId: 9 });
  manager.markActive("live-1", 1);
  const exported = manager.exportRecovery();
  const personal = exported.find((entry) => entry.tabId === "personal-1");
  const live = exported.find((entry) => entry.tabId === "live-1");
  assert.equal(personal.url, "");
  assert.equal(live.url, "https://example.com");
  assert.doesNotMatch(JSON.stringify(exported), /token=abc|private\.example|secret-path/);

  const next = baseManager();
  assert.deepEqual(next.restoreRecovery(exported), { restored: 2 });
  const restored = next.get("live-1");
  assert.equal(restored.state, "crashed");
  assert.equal(restored.crashedReason, "app-restart");
  assert.equal(restored.generation, 2);
  assert.equal(restored.url, "https://example.com/");
  assert.equal(next.attach("live-1", { generation: 2, webContentsId: 12 }).session.state, "warming");
  assert.equal(next.restoreRecovery([null, { schemaVersion: 1, tabId: "bad" }, { ...exported[1], tabId: "live-1" }]).restored, 0);
  assert.equal(next.restoreRecovery([exported[0]]).restored, 0, "live session is not overwritten");
});
