"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript");
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");
function load() {
  const source = read("src/lib/browser/navigation-history.ts");
  const context = { exports: {}, console };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  } }).outputText, context);
  return context.exports;
}
const nav = load();
function record(state, urls) { return urls.reduce((s, url) => nav.recordGuestNavigation(s, url), state); }

test("M10 same-document SPA navigation adds undo/redo entries like Chrome", () => {
  let state = nav.seedGuestNavigation(nav.createGuestNavigationState(), "https://video.example/");
  assert.equal(JSON.stringify(nav.guestHistoryAvailability(state)), '{"back":false,"forward":false}');
  state = record(state, ["https://video.example/watch?v=1", "https://video.example/watch?v=2"]);
  assert.equal(state.entries.length, 3);
  assert.equal(JSON.stringify(nav.guestHistoryAvailability(state)), '{"back":true,"forward":false}');
  const back = nav.startGuestHistoryMove(state, "back");
  assert.equal(back.method, "history.back()");
  state = nav.recordGuestNavigation(back.state, "https://video.example/watch?v=1");
  assert.equal(state.index, 1);
  assert.equal(JSON.stringify(nav.guestHistoryAvailability(state)), '{"back":true,"forward":true}');
  const forward = nav.startGuestHistoryMove(state, "forward");
  assert.equal(forward.method, "history.forward()");
  state = nav.recordGuestNavigation(forward.state, "https://video.example/watch?v=2");
  assert.equal(state.index, 2);
  assert.equal(JSON.stringify(nav.guestHistoryAvailability(state)), '{"back":true,"forward":false}');
});

test("M10 navigating to new content after undo clears redo, reloads/hashes do not add junk entries", () => {
  let state = nav.seedGuestNavigation(nav.createGuestNavigationState(), "https://video.example/");
  state = record(state, ["https://video.example/watch?v=1", "https://video.example/watch?v=2"]);
  state = nav.recordGuestNavigation(nav.startGuestHistoryMove(state, "back").state, "https://video.example/watch?v=1");
  state = record(state, ["https://video.example/watch?v=9"]);
  assert.equal(JSON.stringify(state.entries), JSON.stringify([
    "https://video.example/", "https://video.example/watch?v=1", "https://video.example/watch?v=9",
  ]));
  assert.equal(JSON.stringify(nav.guestHistoryAvailability(state)), '{"back":true,"forward":false}');
  assert.equal(nav.startGuestHistoryMove(state, "forward"), null);
  const before = state;
  assert.equal(nav.recordGuestNavigation(state, "https://video.example/watch?v=9").index, before.index);
  assert.equal(nav.recordGuestNavigation(state, "about:blank").index, before.index);
});

test("M10 site-initiated Back/Forward and redirects reconcile without duplicating entries", () => {
  let state = nav.seedGuestNavigation(nav.createGuestNavigationState(), "https://example.com/");
  state = record(state, ["https://example.com/a", "https://example.com/b"]);
  // Page's own history.back() (no pending action) moves index instead of pushing.
  state = nav.recordGuestNavigation(state, "https://example.com/a");
  assert.equal(state.index, 1);
  assert.equal(JSON.stringify(nav.guestHistoryAvailability(state)), '{"back":true,"forward":true}');
  state = nav.recordGuestNavigation(state, "https://example.com/b");
  assert.equal(state.index, 2);
  // A back navigation that redirects becomes a normal entry and clears pending.
  let pending = nav.startGuestHistoryMove(state, "back").state;
  pending = nav.recordGuestNavigation(pending, "https://example.com/redirected");
  assert.equal(pending.entries[pending.index], "https://example.com/redirected");
  assert.equal(pending.pending, null);
});

test("M10 tab views use History API back/forward and ignore subframe navigations", () => {
  const hook = read("src/lib/browser/useGuestHistory.ts");
  const pure = read("src/lib/browser/navigation-history.ts");
  assert.match(hook, /executeJavaScript\(started\.method\)/);
  assert.match(pure, /history\.back\(\)/);
  assert.match(pure, /history\.forward\(\)/);
  const streamed = read("src/components/StreamedTabView.tsx");
  const personal = read("src/components/PersonalTabView.tsx");
  for (const source of [streamed, personal]) {
    assert.match(source, /useGuestHistory/);
    assert.match(source, /isMainFrame === false/);
    assert.match(source, /resetHistory\(\)/);
    assert.doesNotMatch(source, /webviewRef\.current\?\.goBack|frameRef\.current\?\.goBack/);
  }
  assert.match(streamed, /onBack=\{started && ready \? \(\) => moveHistory\("back"\)/);
  assert.match(personal, /if \(action === "back"\) moveHistory\("back"\)/);
  assert.match(read("electron/main.js"), /history\.getAllEntries\(\)/);
});
