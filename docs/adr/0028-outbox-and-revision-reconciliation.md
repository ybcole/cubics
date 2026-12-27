# ADR-0028: Outbox and deterministic revision reconciliation

- **Status:** Proposed implementation contract (extends ADR-0003; not wired to the legacy workspace routes)
- **Decision version:** 1.0.0
- **Date recorded:** 2026-12-27
- **Owner:** Cubics engineering
- **Related milestones:** M13, M14, M15, M21
- **Supersedes:** None

## Context
The current workspace path still uses optimistic API writes plus Socket.IO broadcasts. Offline edits are not durable, reconnecting clients do not replay an ordered operation log, and concurrent geometry writes can overwrite one another without a visible conflict. ADR-0003 already requires authenticated server-committed operations with per-room revisions; this record fixes the client-side contract so server and client cannot drift during M14–M15 implementation.

## Decision
1. **Operation envelope:** every durable mutation carries `protocolVersion: 1`, an opaque `operationId`, `workspaceId`, `baseRevision`, and a bounded typed payload (`widget.create`, `widget.geometry`, `widget.delete`, `workspace.rename`). IDs and revisions are validated before enqueue and again server-side. The server is the only allocator of committed revisions.
2. **Idempotent outbox:** an operation is persisted locally before sending with `pending`/`sending`/`failed` status and attempt count. Retries reuse the exact `operationId`. Re-sending an already committed operation must return the original revision, never apply a duplicate. Retry backoff is bounded exponential (500ms doubling, capped 30s, ±25% jitter).
3. **Coalescing:** only never-sent `widget.geometry` operations for the same widget coalesce; a `sending` operation is immutable, and the replacement receives a new `operationId`. Deletes, creates and renames never coalesce.
4. **Reconnect reconciliation:** after receiving a snapshot at revision `R` plus committed operations since the client's base revision:
   - entries whose `operationId` appears in the server commit log are acknowledged exactly once;
   - server tombstones dominate pending geometry (acknowledge a pending delete idempotently, supersede pending geometry for that widget);
   - geometry edits are rebased onto `R` only when the same widget was not changed by an overlapping server commit; a differing overlapping geometry edit is an explicit `geometry-conflict` requiring user resolution, never silent overwrite;
   - creates are acknowledged when an identical widget already exists and conflict (`create-exists`) when the server row differs;
   - identical rename/geometry/create replays acknowledge idempotently; a differing overlapping rename is an `operation-conflict`;
   - surviving operations preserve local order, receive `baseRevision = R`, and replay one at a time, updating `R` after each acknowledgment.
5. **Durable server rules (M13/M15):** the hosted API must validate the Clerk session and room role, reject stale `baseRevision` with `CONFLICT` and the current revision, persist the operation and allocated revision in one transaction, publish only a commit hint, and expose an ordered log/snapshot for gap recovery. Realtime channels stay hints/ephemeral events only.
6. **Privacy:** outbox payloads carry only safe workspace metadata. Personal URLs, cookies, browser storage, provider keys and AI images never enter the outbox.

## Implementation
- Pure contract and tests: [`src/lib/sync/revision-outbox.ts`](../../src/lib/sync/revision-outbox.ts), [`scripts/security/revision-outbox.test.cjs`](../../scripts/security/revision-outbox.test.cjs).
- Server contract added 2026-12-27: [`POST/GET /v1/workspaces/:id/operations`](../../src/app/v1/workspaces/[id]/operations/route.ts) with role checks, idempotent operation IDs, `baseRevision` CAS, transactional widget/room updates and ordered log recovery; additive Prisma model + unapplied SQL migration `20261227090000_cubics_room_operations.sql`; snapshot reports the room revision. See `revision-operations-api.test.cjs`.
- Client durable outbox added 2026-12-27: IndexedDB adapter with version/corruption quarantine ([`outbox-store.ts`](../../src/lib/sync/outbox-store.ts)), replay engine with snapshot/commit reconciliation, conflict persistence/resolution and bounded retry ([`outbox-engine.ts`](../../src/lib/sync/outbox-engine.ts)), covered by `outbox-engine.test.cjs`; cloud client can fetch the bounded operation log.
- **Staged UI wiring 2026-12-27:** `useWorkspaceOutbox` hydrates/replays the IndexedDB engine only when `NEXT_PUBLIC_CUBICS_HOSTED_API_ENABLED=true`; live-tab create, URL navigation, geometry commits and explicit deletes are enqueued to the revisioned operation API instead of legacy POST/PATCH/DELETE/socket writes on that flag. Workspace rename, realtime hints and server deployment remain on the legacy path until staging validation; the flag stays off by default.
- **Not yet wired:** the prepared migration has not been applied; legacy unversioned writes remain the active product path until staged server verification and rollback readiness.

## Considered alternatives
- Last-writer-wins on every geometry update (rejected: silent lost edits).
- Full CRDT for widget positions (rejected for now: unnecessary complexity; ADR-0003).
- Blocking sends while offline (rejected: breaks local-first canvas).
- Reusing a new operation ID for each retry (rejected: defeats idempotency).

## Consequences, rollback and verification
The client can keep a durable queue without changing widget domain shapes; conflicts become visible and testable. Before rollout, snapshot revision columns remain nullable and the legacy path stays behind a flag. Rollback disables outbox replay and keeps legacy writes; no client queue is discarded silently. Verification requires duplicate replay, stale `baseRevision`, same-widget conflict, tombstone dominance, network partition and two-client reconnect tests against the real hosted API before the legacy path is removed.
