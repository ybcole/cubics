"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M13/M14/M15 operation API is authenticated, idempotent, revision-checked and transactional", () => {
  const source = read("src/app/v1/workspaces/[id]/operations/route.ts");
  assert.match(source, /getRoomAccess/);
  assert.match(source, /validateOperationEnvelope/);
  assert.match(source, /validateWorkspaceOperation/);
  assert.match(source, /canRoomAction/);
  assert.match(source, /prisma\.\$transaction/);
  assert.match(source, /roomId_operationId/);
  assert.match(source, /baseRevision !== room\.revision/);
  assert.match(source, /kind: "conflict"/);
  assert.match(source, /currentRevision/);
  assert.match(source, /revision: \{ gt: since \}/);
  assert.match(source, /version: \{ increment: 1 \}/);
  assert.match(source, /payload\.type === "widget\.delete" \? "widget\.delete" : "widget\.modify"/);
  assert.match(source, /payload\.type === "widget\.url"/);
  assert.match(source, /validLiveUrl\(payload\.url\)/);
  assert.match(source, /roomOperation\.create/);
  // Personal create must never smuggle a private destination into cloud rows.
  assert.match(source, /widget\.kind === "personal".*widget\.safeUrl !== undefined/);
  assert.match(source, /url = summary\.kind === "live" \? \(summary\.url \?\? summary\.safeUrl \?\? "about:blank"\) : "about:blank"/);
  // Concurrent duplicate insert is resolved by operation id, not a second apply.
  assert.match(source, /code === "P2002"/);
  assert.match(source, /kind: "duplicate"/);
  assert.match(source, /existing\.actorId !== userId/);
  assert.match(source, /Operation ID was reused with a different payload/);
});

test("M13 migration is additive, unapplied, RLS-enabled and has rollback notes", () => {
  const sql = read("supabase/migrations/20261227090000_cubics_room_operations.sql");
  assert.match(sql, /prepared candidate/i);
  assert.match(sql, /Rollback:/);
  assert.match(sql, /ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql, /ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql, /CREATE TABLE public\."RoomOperation"/);
  assert.match(sql, /UNIQUE INDEX "RoomOperation_roomId_operationId_key"/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  const schema = read("prisma/schema.prisma");
  assert.match(schema, /model RoomOperation/);
  assert.match(schema, /@@unique\(\[roomId, operationId\]\)/);
  assert.match(schema, /revision\s+Int\s+@default\(0\)/);
});
