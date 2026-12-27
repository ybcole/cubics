"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript");
function load() {
  const cache = new Map();
  function req(name) {
    if (name === "@/lib/cloud/contracts") return { CUBICS_API_VERSION: 1 };
    if (cache.has(name)) return cache.get(name);
    const file = path.resolve(__dirname, "../../src/lib/sync", name.replace(/^\.\//, "") + ".ts");
    const source = fs.readFileSync(file, "utf8");
    const context = { exports: {}, require: req, console, URL };
    vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
    } }).outputText, context);
    cache.set(name, context.exports);
    return context.exports;
  }
  return req("revision-outbox");
}
const mod = load();
const geometry = (x) => ({ x, y: 10, width: 800, height: 600, zIndex: 1 });
function entry(op, overrides = {}) {
  return { protocolVersion: 1, operationId: "op-" + Math.random().toString(36).slice(2, 10), workspaceId: "room-1",
    baseRevision: 1, payload: op, createdAt: 100, attempts: 0, status: "pending", ...overrides };
}

test("M14.03 operation envelope is validated and pending geometry coalesces", () => {
  let seq = 0; const box = mod.createOutbox({ workspaceId: "room-1", createId: () => "op-" + (++seq), now: () => 5 });
  assert.throws(() => box.enqueue({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(1) }, -1), /non-negative/);
  const a = box.enqueue({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(1) }, 1);
  const b = box.enqueue({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(2) }, 1);
  assert.equal(box.list().length, 1);
  assert.notEqual(a.operationId, b.operationId);
  assert.equal(box.list()[0].payload.geometry.x, 2);
  const sent = box.startNext();
  assert.equal(sent.status, "sending");
  box.enqueue({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(3) }, 1);
  assert.equal(box.list().length, 2, "sending geometry is not coalesced");
  box.fail(sent.operationId, "timeout");
  assert.equal(box.retryFailed(), 1);
  assert.equal(box.list("pending").length, 2);
  assert.equal(box.acknowledge(sent.operationId), true);
  assert.equal(box.list().length, 1);
});

test("M14.04/M15.05 duplicate server acknowledges are removed exactly once and rebased in order", () => {
  const pending = [
    entry({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(3) }),
    entry({ type: "workspace.rename", name: "New name" }),
  ];
  pending[0].operationId = "op-1"; pending[1].operationId = "op-2";
  const result = mod.reconcileOutbox({
    workspaceId: "room-1", serverRevision: 4, outbox: pending,
    serverCommits: [{ revision: 2, operationId: "op-1", payload: pending[0].payload }],
  });
  assert.equal(JSON.stringify(result.acknowledged), '["op-1"]');
  assert.equal(result.remaining.length, 1);
  assert.equal(result.remaining[0].operationId, "op-2");
  assert.equal(result.remaining[0].baseRevision, 4);
  assert.equal(result.conflicts.length, 0);
});

test("M14.05 geometry conflicts surface instead of silently overwriting another edit", () => {
  const local = entry({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(300) }, { operationId: "op-local" });
  const result = mod.reconcileOutbox({
    workspaceId: "room-1", serverRevision: 5, outbox: [local],
    serverCommits: [{ revision: 3, payload: { type: "widget.geometry", widgetId: "widget-1", geometry: geometry(200) } }],
  });
  assert.equal(result.remaining.length, 0);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].reason, "geometry-conflict");
  assert.equal(result.conflicts[0].serverRevision, 3);
  assert.equal(result.conflicts[0].entry.status, "conflict");
});

test("M14.05 delete dominates geometry and geometry on a deleted widget is superseded", () => {
  const del = entry({ type: "widget.delete", widgetId: "widget-1" }, { operationId: "op-del" });
  const deletedGeometry = entry({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(9) }, { operationId: "op-geo" });
  const result = mod.reconcileOutbox({
    workspaceId: "room-1", serverRevision: 6, outbox: [del, deletedGeometry],
    serverCommits: [{ revision: 4, payload: { type: "widget.geometry", widgetId: "widget-1", geometry: geometry(50) } },
      { revision: 5, payload: { type: "widget.delete", widgetId: "widget-1" } }],
  });
  // The server already deleted the widget, so the local delete is acknowledged
  // idempotently; local geometry on the deleted widget is superseded.
  assert.equal(result.remaining.length, 0);
  assert.equal(JSON.stringify(result.acknowledged), '["op-del"]');
  assert.equal(JSON.stringify(result.superseded), '["op-geo"]');
});

test("M14.05 create and rename conflicts are explicit; identical creates acknowledge", () => {
  const widget = { id: "widget-1", workspaceId: "room-1", kind: "live", title: "Tab", geometry: geometry(1), version: 1 };
  const create = entry({ type: "widget.create", widget }, { operationId: "op-create" });
  const same = mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 2, outbox: [create],
    serverCommits: [{ revision: 2, payload: { type: "widget.create", widget } }] });
  assert.equal(same.conflicts.length, 0);
  assert.equal(same.remaining.length, 0);
  const conflict = mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 2, outbox: [create],
    serverCommits: [{ revision: 2, payload: { type: "widget.create", widget: { ...widget, title: "Other" } } }] });
  assert.equal(conflict.conflicts[0].reason, "create-exists");
  const renameA = entry({ type: "workspace.rename", name: "Local" }, { operationId: "op-rename" });
  const renameB = mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 3, outbox: [renameA],
    serverCommits: [{ revision: 3, payload: { type: "workspace.rename", name: "Server" } }] });
  assert.equal(renameB.conflicts[0].reason, "operation-conflict");
});

test("M14.03 bounded exponential backoff and foreign workspace rejection", () => {
  assert.equal(mod.backoffDelay(1, () => 0), 375);
  assert.equal(mod.backoffDelay(1, () => 1), 625);
  assert.equal(mod.backoffDelay(20, () => 0), 22500);
  assert.equal(mod.backoffDelay(20, () => 1), 37500);
  assert.throws(() => mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 1,
    outbox: [entry({ type: "workspace.rename", name: "X" }, { workspaceId: "room-2" })], serverCommits: [] }), /mismatch/);
  assert.throws(() => mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 1,
    outbox: [entry({ type: "widget.geometry", widgetId: "widget-1", geometry: geometry(1) })],
    serverCommits: [{ revision: 1, operationId: "dup", payload: { type: "workspace.rename", name: "A" } },
      { revision: 2, operationId: "dup", payload: { type: "workspace.rename", name: "B" } }] }), /Duplicate/);
});

test("M14.05 widget URL operations validate, supersede on delete and conflict explicitly", () => {
  const urlOp = { type: "widget.url", widgetId: "widget-1", url: "https://example.com/a" };
  assert.throws(() => mod.createOutbox({ workspaceId: "room-1", createId: () => "op-x" }).enqueue({ type: "widget.url", widgetId: "widget-1", url: "https://u:p@example.com" }, 0), /without credentials/);
  const local = entry(urlOp, { operationId: "op-url" });
  const same = mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 2, outbox: [local],
    serverCommits: [{ revision: 2, payload: urlOp }] });
  assert.equal(same.remaining.length, 0);
  assert.equal(JSON.stringify(same.acknowledged), '["op-url"]');
  const conflict = mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 2, outbox: [local],
    serverCommits: [{ revision: 2, payload: { ...urlOp, url: "https://example.com/b" } }] });
  assert.equal(conflict.conflicts[0].reason, "url-conflict");
  const deleted = mod.reconcileOutbox({ workspaceId: "room-1", serverRevision: 2, outbox: [local],
    serverCommits: [{ revision: 2, payload: { type: "widget.delete", widgetId: "widget-1" } }] });
  assert.equal(JSON.stringify(deleted.superseded), '["op-url"]');
});
