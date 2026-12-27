"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), ts = require("typescript");
function load() {
  const cache = new Map();
  function req(name) {
    if (name === "@/lib/cloud/contracts") return { CUBICS_API_VERSION: 1 };
    const base = name.replace(/^\.\//, "").replace(/^@\/lib\/sync\//, "");
    if (cache.has(base)) return cache.get(base);
    const file = path.resolve(__dirname, "../../src/lib/sync", base + ".ts");
    const context = { exports: {}, require: req, console, URL };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
    } }).outputText, context);
    cache.set(base, context.exports);
    return context.exports;
  }
  return { revision: req("revision-outbox"), store: req("outbox-store"), engine: req("outbox-engine") };
}
const { revision, store, engine } = load();
const geometry = (x) => ({ type: "widget.geometry", widgetId: "widget-1", geometry: { x, y: 0, width: 100, height: 100, zIndex: 1 } });

test("M14.03/M14.06 outbox persists pending entries before network and hydrates after reload", async () => {
  const memory = store.createMemoryOutboxStore();
  let id = 0;
  const boxEngine = engine.createOutboxEngine({
    workspaceId: "room-1", store: memory, transport: {
      submitOperation: async () => ({ revision: 1, operationId: "op-1" }),
      getSnapshot: async () => ({ revision: 0 }),
    },
    createId: () => "op-" + (++id), now: () => 10,
  });
  await boxEngine.hydrate();
  const entry = await boxEngine.enqueue(geometry(5), 0);
  assert.equal(entry.operationId, "op-1");
  assert.equal((await memory.load("room-1")).length, 1);
  const reloaded = engine.createOutboxEngine({
    workspaceId: "room-1", store: memory, transport: {
      submitOperation: async () => ({ revision: 1, operationId: "op-1" }),
      getSnapshot: async () => ({ revision: 0 }),
    },
    createId: () => "op-new",
  });
  assert.equal((await reloaded.hydrate()).length, 1);
  assert.equal(reloaded.list()[0].operationId, "op-1");
});

test("M14.04/M15.05 flush replays idempotently, rebases queued work and clears outbox", async () => {
  const memory = store.createMemoryOutboxStore();
  const sent = [];
  let serverRevision = 3;
  const client = {
    getSnapshot: async () => ({ revision: serverRevision }),
    listOperations: async (_id, since) => ({ revision: serverRevision, operations: since < 3
      ? [{ operationId: "server-1", revision: 3, payload: { type: "workspace.rename", name: "Preserved" } }]
      : [] }),
    submitOperation: async (_id, envelope) => {
      sent.push(envelope);
      // A rename commit at rev 3 is immutable; geometry does not conflict with it.
      serverRevision += 1;
      return { revision: serverRevision, operationId: envelope.operationId };
    },
  };
  const boxEngine = engine.createOutboxEngine({
    workspaceId: "room-1", store: memory, transport: client, createId: (() => { let n = 0; return () => "op-" + (++n); })(),
  });
  await boxEngine.hydrate();
  await boxEngine.enqueue(geometry(1), 2);
  await boxEngine.enqueue(geometry(2), 2);
  const result = await boxEngine.flush();
  assert.equal(result.conflicts.length, 0);
  assert.equal(sent.length, 1, "pending geometry edits coalesced before sending");
  assert.equal(sent[0].baseRevision, 3, "replayed operation rebased onto snapshot");
  assert.equal(boxEngine.list().length, 0);
  assert.equal((await memory.load("room-1")).length, 0);
  assert.equal(boxEngine.state(), "idle");
});

test("M14.05/M15.05 reconnect conflict stops replay and exposes explicit resolution", async () => {
  const memory = store.createMemoryOutboxStore({
    "room-1": [{
      protocolVersion: 1, operationId: "op-local", workspaceId: "room-1", baseRevision: 1,
      payload: geometry(99), createdAt: 1, attempts: 0, status: "pending",
    }],
  });
  const boxEngine = engine.createOutboxEngine({
    workspaceId: "room-1", store: memory, transport: {
      getSnapshot: async () => ({ revision: 4 }),
      listOperations: async () => ({ revision: 4, operations: [
        { operationId: "server-geo", revision: 2, payload: geometry(5) },
      ] }),
      submitOperation: async () => { throw new Error("must not submit conflicting edit"); },
    },
  });
  await boxEngine.hydrate();
  const result = await boxEngine.flush();
  assert.equal(result.conflicts.length, 1);
  assert.equal(boxEngine.state(), "conflict");
  assert.equal(boxEngine.list().length, 1);
  assert.equal(boxEngine.list()[0].status, "conflict");
  assert.equal(await boxEngine.resolveConflict("op-local", "discard"), true);
  assert.equal(boxEngine.state(), "idle");
  assert.equal(boxEngine.list().length, 0);
});

test("M14.06 IndexedDB adapter validates records and clears corrupt queues", async () => {
  const records = new Map();
  const factory = { open: () => {
    const request = {};
    queueMicrotask(() => {
      request.result = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => {},
        transaction: () => {
          const tx = {};
          const done = () => queueMicrotask(() => tx.oncomplete?.());
          tx.objectStore = () => ({
            get: (key) => {
              const r = {};
              queueMicrotask(() => { r.result = records.get(key); r.onsuccess?.(); done(); });
              return r;
            },
            put: (record) => {
              records.set(record.workspaceId, record);
              const r = {}; queueMicrotask(() => { r.onsuccess?.(); done(); }); return r;
            },
            delete: (key) => {
              records.delete(key);
              const r = {}; queueMicrotask(() => { r.onsuccess?.(); done(); }); return r;
            },
          });
          return tx;
        },
      };
      request.onsuccess?.();
    });
    return request;
  } };
  const idb = store.createIndexedDbOutboxStore(factory);
  await idb.save("room-1", [{
    protocolVersion: 1, operationId: "op-1", workspaceId: "room-1", baseRevision: 0,
    payload: geometry(1), createdAt: 1, attempts: 0, status: "pending",
  }]);
  assert.equal((await idb.load("room-1")).length, 1);
  records.set("room-1", { version: 0, workspaceId: "room-1", entries: [{ bad: true }] });
  assert.equal((await idb.load("room-1")).length, 0);
  assert.equal(records.has("room-1"), false);
});
