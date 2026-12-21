"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M18 membership authority coalesces bursts instead of exhausting the pool", () => {
  const route = read("src/app/api/internal/realtime/membership/route.ts");
  // Same-fact requests share one answer and one in-flight database lookup.
  assert.match(route, /const ANSWER_TTL_MS = 2000;/);
  assert.match(route, /const answers = new Map/);
  assert.match(route, /const inflight = new Map/);
  assert.match(route, /let pending = inflight\.get\(key\)/);
  assert.match(route, /value = await pending/);
  // Room and widget reads are one parallel round trip, not sequential.
  assert.match(route, /await Promise\.all\(\[/);
  // Malformed input is rejected before any query can queue behind the pool.
  assert.ok(route.indexOf("Invalid action") < route.indexOf("resolveAnswer(userId"), "validate before querying");
  assert.ok(route.indexOf("Widget ID required") < route.indexOf("resolveAnswer(userId"), "validate widget before querying");
});

test("M18 socket authorizes an action with one authority round trip", () => {
  const socket = read("socket-server.cjs");
  // The action check already verifies membership, so the separate room lookup
  // is skipped for action events (half the queries per drag/SDP burst).
  assert.match(socket, /if \(!cached && action === undefined &&/);
  assert.match(socket, /const OPERATION_CACHE_MS = 5000;/);
  assert.match(socket, /memberCheckedAt < 10_000/);
  assert.match(socket, /membershipRecheckMs = 10_000/);
  // A transient authority outage is never a revocation.
  assert.match(socket, /error\?\.retryable === true\) return;/);
});

test("M18 the connection pool fails fast instead of parking requests for 20s", () => {
  const env = read(".env.example");
  assert.match(env, /connection_limit=10&pool_timeout=5/);
  const adr = read("docs/adr/0017-database-efficiency-and-connection-baseline.md");
  assert.match(adr, /connection_limit=10&pool_timeout=5/);
  const client = read("src/lib/security/realtime-membership.cjs");
  // The socket never waits longer than the pool before deciding it is an outage.
  assert.match(client, /signal: AbortSignal\.timeout\(5000\)/);
  assert.match(client, /new MembershipAuthorityError\("AUTHORITY_UNAVAILABLE", true\)/);
});
