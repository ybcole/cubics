# ADR-0017 — Database efficiency and serverless connection baseline

**Version:** 1.0.0 · **Date:** 2026-12-16 · **Status:** Indexes APPLIED to the Cubics project 2026-12-16 (verified); pooling in source; RLS candidate prepared (unapplied) and re-baseline remain gated.
**Related milestones:** M02.03, M02.06, M13.
**Related ADRs:** [ADR-0007](0007-supabase-postgres-baseline.md) (migration authority), [ADR-0008](0008-free-first-upgrade-path.md) (free-first stack).

## Context

A schema/query review of `prisma/schema.prisma` and the caller paths found three
efficiency gaps that would degrade long before provider limits:

1. **No foreign-key indexes.** PostgreSQL does not auto-index FKs and the
   legacy SQLite `init` migration created none. `Room."ownerId"`,
   `RoomMember."roomId"`, `Widget."roomId"` and `Widget."createdBy"` were
   unindexed, so workspace listing (`src/app/v1/workspaces/route.ts`,
   `src/app/api/spaces/route.ts`), widget listing
   (`src/app/api/spaces/[id]/widgets/route.ts`) and cascade deletes were
   sequential scans.
2. **Serverless connection handling.** Prisma 5.10 with no `adapter-pg` and the
   **session** pooler (`:5432`) opens one connection per Vercel instance,
   risking connection exhaustion under load.
3. **Split migration authority.** `prisma/migrations/migration_lock.toml` is
   `sqlite` while the datasource is `postgresql`; a `db:push` script was exposed.
   ADR-0007 §4 requires a single forward authority.

## Decision

- **Indexes.** Add `@@index([ownerId, updatedAt])` on `Room`,
  `@@index([roomId])` on `RoomMember` (userId is covered by the existing
  `(userId, roomId)` unique), and `@@index([roomId, createdAt])` plus
  `@@index([createdBy])` on `Widget`. Mirror them as reviewed, unapplied SQL in
  `supabase/migrations/20261216110000_cubics_add_foreign_key_indexes.sql`.
- **Pooling.** `DATABASE_URL` uses the **transaction** pooler (`:6543`) with
  `?pgbouncer=true&connection_limit=10&pool_timeout=5`; add `DIRECT_URL`
  (`:5432`) via `directUrl` for migrations only. Documented in `.env.example`.
  A limit of `1` (the earlier default) starved the realtime membership checks
  (Next and the socket service share the client): concurrent drags/cursor
  samples produced `Timed out fetching a new connection`, which surfaced as
  random live-tab pauses. A short `pool_timeout` fails fast instead of holding
  requests for 20s: the socket keeps transient authority outages non-fatal and
  the membership route coalesces duplicate lookups for 2s. An action check
  already verifies room membership, so the socket no longer makes a separate
  room lookup per event (half the queries). High-rate
  `cursor:move`/`widget:update`/`rtc:signal` authorization is cached for 5s
  and the passive recheck runs every 10s;
  revocation still runs on the periodic membership recheck, and a transient
  authority timeout is retried once and never treated as a revocation.
- **Migration authority.** `supabase/migrations/` is the forward authority
  (see `prisma/migrations/README.md`). `npm run db:push` now refuses unless
  `CUBICS_ALLOW_DB_PUSH=1`.
- **Row-Level Security.** `supabase/migrations/20261216110100_cubics_enable_core_rls.sql`
  is a **prepared candidate only**. It enables deny-by-default RLS on the four
  core tables (no Clerk `auth.uid()` policies; the hosting API remains the sole
  authorizer). It must not be applied to the populated project before a
  verified server role, backup and isolated-staging negative tests.

## Explicitly deferred (not cost-effective yet)

- **UUIDv7 primary keys.** Random CUIDs cause index locality write amplification
  but the payoff is marginal at current size and the migration is risky. Revisit
  before the tables grow large.
- **Operations/revision table.** Efficient incremental realtime sync requires an
  append-only operations log + per-room revision. This is real product work
  (M02/M03), gated by ADR-0003/ADR-0008 — not a config fix, and not included
  here.
- **Provider migration** to dedicated Postgres or Cloudflare Durable Objects.
  Deferred until a concrete threshold (sustained concurrency/cost where metered
  Realtime exceeds a fixed-cost worker), per ADR-0008.

## Rollback

- Indexes: `DROP INDEX IF EXISTS` the four indexes; no data change.
- RLS: `ALTER TABLE ... DISABLE ROW LEVEL SECURITY` on the four tables.
- Pooling: revert `DATABASE_URL` to the session/direct URL; removed `directUrl`
  and `DIRECT_URL` are additive and safe to drop.

## Verification / negative checks

- Apply index SQL on isolated staging; confirm `EXPLAIN` no longer shows
  `Seq Scan` on the listed queries and that row counts are unchanged.
- Confirm a serverless-configured Prisma client connects through `:6543` and a
  migration path resolves through `DIRECT_URL`.
- Prepare (do not apply) RLS; verify `anon`/`authenticated` still hold no table
  grants and that the PostgreSQL 17 project remains `ACTIVE_HEALTHY` in staging.
- `npm run plan:check`, `npm run typecheck` and `npm run brand:check` stay green.

The index SQL was applied to the populated Cubics project on 2026-12-16 after
it was restored from a pause (2 users / 10 rooms / 11 members / 18 widgets).
It was additive and idempotent, so staging was skipped given the size and
urgency; that is a recorded deviation from the ideal staging-first path. It is
verified by `pg_indexes` and forced-plan `EXPLAIN` (index scan on
`Widget(roomId,createdAt)` and `Room(ownerId,updatedAt)`). The RLS candidate
remains unapplied and still requires staging, backup and reviewer sign-off
(ADR-0007).