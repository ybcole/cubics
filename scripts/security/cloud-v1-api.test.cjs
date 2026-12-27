"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const read = rel => fs.readFileSync(path.join(root,rel),"utf8");
test("v1 read endpoints explicitly verify identity and room membership", () => {
  for (const p of ["src/app/v1/workspaces/route.ts","src/app/v1/identity/route.ts"]) {
    assert.match(read(p), /await auth\(\)/);
    assert.match(read(p), /UNAUTHORIZED/);
  }
  for (const p of ["src/app/v1/workspaces/[id]/route.ts",
    "src/app/v1/workspaces/[id]/widgets/route.ts"]) {
    assert.match(read(p), /getRoomAccess/);
    assert.match(read(p), /!canView/);
    assert.match(read(p), /NOT_FOUND/);
  }
});
test("v1 compatibility exposes no fake room revision or private tab URL", () => {
  assert.match(read("src/app/v1/workspaces/route.ts"), /revision: null/);
  assert.match(read("src/app/v1/workspaces/[id]/route.ts"), /revision: null/);
  const w = read("src/app/v1/workspaces/[id]/widgets/route.ts");
  assert.match(w, /redactWidgetForViewer\(widget, userId\)/);
  assert.match(w, /title:visible.title/);
  assert.match(w, /safeUrl = url.origin;/);
  assert.doesNotMatch(w, /url\.origin \+ url\.pathname/);
  assert.doesNotMatch(w, /return v1Json\(widgets\)/);
});
test("M15 cloud client supports bounded operation-log pagination", () => {
  const source = read("src/lib/cloud/client.ts");
  assert.match(source, /listOperations: \(id: string, since = 0/);
  assert.match(source, /\/operations\?since=/);
  assert.match(read("src/lib/cloud/contracts.ts"), /WorkspaceOperationLogPage/);
});
test("cloud bearer tokens never travel over production HTTP", () => {
  const source = read("src/lib/cloud/client.ts");
  assert.match(source, /process\.env\.NODE_ENV !== "production"/);
  assert.match(source, /Authorization:/);
  assert.match(source, /credentials: "omit"/);
  assert.match(source, /redirect: "error"/);
});
test("hosted API remains opt-in, never silently enabled", () => {
  const config = read("src/lib/cloud/feature-flags.ts");
  assert.match(config, /NEXT_PUBLIC_CUBICS_HOSTED_API_ENABLED === "true"/);
  assert.match(config, /throw new Error\("Hosted Cubics API has not been enabled/);
});

test("M15 staged hosted outbox only activates behind explicit flag", () => {
  const hook = read("src/lib/sync/useWorkspaceOutbox.ts");
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(hook, /if \(!useHostedCubicsApi/);
  assert.match(hook, /createIndexedDbOutboxStore\(\)/);
  assert.match(hook, /engine\.hydrate\(\)\.then\(\(\) => engine\.flush\(\)\)/);
  assert.match(page, /const queuedHostedDelete = persistDelete\(id\)/);
  assert.match(page, /if \(persistGeometry\?\.\(widget\.id/);
  assert.match(page, /if \(!useHostedCubicsApi\) return false/);
  assert.match(page, /type: "widget\.create"/);
  assert.match(page, /type: "widget\.url"/);
});
