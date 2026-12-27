"use strict";
// M21/M09/M11 headless baseline: 10/25/100 tabs across spatial navigation,
// z-order raising, session lifecycle and outbox reconciliation. This is a
// deterministic Node baseline, not an Electron frame-rate certification.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { createBrowserSessionManager } = require("../electron/browser-session-manager.cjs");

function loadTs(relative, mocks = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, "..", relative), "utf8");
  const context = { exports: {}, console, performance, process, URL, ...mocks };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, context);
  return context.exports;
}
const nav = loadTs("src/lib/canvas/directional-navigation.ts");
const outbox = loadTs("src/lib/sync/revision-outbox.ts", {
  require: (name) => name === "@/lib/cloud/contracts" ? { CUBICS_API_VERSION: 1 } : require(name),
});

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)))];
}
function measure(iterations, fn, warmup = 8) {
  for (let i = 0; i < warmup; i += 1) fn(i);
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    fn(i);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return {
    iterations,
    medianMs: +quantile(samples, 0.5).toFixed(4),
    p95Ms: +quantile(samples, 0.95).toFixed(4),
    maxMs: +samples[samples.length - 1].toFixed(4),
  };
}

const rows = [];
for (const count of [10, 25, 100]) {
  const widgets = Array.from({ length: count }, (_, i) => ({
    id: `tab-${i}`, x: (i % 10) * 900, y: Math.floor(i / 10) * 700, w: 800, h: 600,
  }));
  let zOrder = widgets.map((widget) => widget.id);
  const origin = { x: (count > 50 ? 5000 : 2200), y: (count > 50 ? 3500 : 1500) };
  const lookup = measure(400, () => nav.findDirectionalTab(widgets, origin, "up"));
  const raise = measure(1000, (i) => {
    const id = widgets[i % widgets.length].id;
    zOrder = [...zOrder.filter((item) => item !== id), id];
  });
  const manager = createBrowserSessionManager({ now: () => Date.now() });
  const lifecycleStart = performance.now();
  for (const widget of widgets) {
    const created = manager.create({
      tabId: widget.id, roomId: "benchmark-room", ownerId: "benchmark-owner",
      profileId: "bp1_benchmark", kind: "tab", url: "https://example.com/start",
    });
    manager.attach(widget.id, { generation: created.session.generation, webContentsId: 100 + Number(widget.id.slice(4)) });
    manager.markActive(widget.id, created.session.generation);
    manager.recordFromNative(widget.id, {
      generation: created.session.generation, webContentsId: 100 + Number(widget.id.slice(4)),
      url: "https://example.com/next", title: "Benchmark tab", loading: false,
    });
    manager.detach(widget.id, { generation: created.session.generation, webContentsId: 100 + Number(widget.id.slice(4)) });
  }
  const lifecycleMs = performance.now() - lifecycleStart;
  const pending = widgets.map((widget, i) => ({
    protocolVersion: 1, operationId: `op-${i}`, workspaceId: "benchmark-room", baseRevision: 1,
    payload: { type: "widget.geometry", widgetId: widget.id, geometry: { x: widget.x + 4, y: widget.y + 4, width: 820, height: 620, zIndex: 1 } },
    createdAt: i, attempts: 0, status: "pending",
  }));
  const reconcile = measure(20, () => outbox.reconcileOutbox({
    workspaceId: "benchmark-room", serverRevision: 7, outbox: pending,
    serverCommits: [{ revision: 4, payload: { type: "workspace.rename", name: "Renamed" } }],
  }));
  const memory = process.memoryUsage();
  rows.push({
    tabs: count,
    spatialLookup: lookup,
    raiseTopmost: raise,
    sessionLifecycleMs: +lifecycleMs.toFixed(3),
    outboxReconcile: reconcile,
    rssMB: +(memory.rss / 1024 / 1024).toFixed(1),
    heapUsedMB: +(memory.heapUsed / 1024 / 1024).toFixed(1),
  });
}

const gates = {
  spatialLookupP95Under2ms: rows.every((row) => row.spatialLookup.p95Ms < 2),
  raiseTopmostP95Under0_5ms: rows.every((row) => row.raiseTopmost.p95Ms < 0.5),
  sessionLifecycleUnder200ms: rows.every((row) => row.sessionLifecycleMs < 200),
  outboxReconcileP95Under200ms: rows.every((row) => row.outboxReconcile.p95Ms < 200),
};
const report = {
  date: new Date().toISOString(), node: process.version, platform: process.platform,
  kind: "headless-baseline", note: "Not an Electron frame-rate or multi-display certification; M21 still requires real-device benchmarks.",
  rows, gates, passed: Object.values(gates).every(Boolean),
};
console.log(JSON.stringify(report, null, 2));
if (!report.passed) process.exitCode = 1;
