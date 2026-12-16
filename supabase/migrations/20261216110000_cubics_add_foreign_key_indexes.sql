-- M02.03/M02.06: caller-path indexes for the authoritative Prisma tables.
-- STATUS: APPLIED 2026-12-16 to the populated Cubics project (project was
-- restored from a pause; tables tiny: 2 users / 10 rooms / 11 members /
-- 18 widgets). Applied directly because creation is additive + idempotent and
-- the size made it instant; the ideal path remains isolated staging first.
-- Verified: indexes present in pg_indexes and used by the planner (index scan
-- on Widget(roomId,createdAt) and Room(ownerId,updatedAt) when seqscan off).
--
-- Why: PostgreSQL does NOT auto-index foreign keys, and the original SQLite
-- init migration (prisma/migrations/20260726064047_init) created none. As a
-- result Room."ownerId", RoomMember."roomId", Widget."roomId" and
-- Widget."createdBy" were unindexed, so workspace listing, widget listing,
-- membership counts and cascade deletes were sequential scans.
--
-- RoomMember."userId" is intentionally NOT added: it is already the leftmost
-- column of the existing unique index RoomMember_userId_roomId_key.
--
-- Index names match Prisma's @@index naming so `prisma db pull`/diff stays
-- stable. All statements are idempotent (IF NOT EXISTS).
--
-- Rollback: DROP INDEX IF EXISTS the four indexes below (safe; no data change).

CREATE INDEX IF NOT EXISTS "Room_ownerId_updatedAt_idx"
  ON public."Room" ("ownerId", "updatedAt");

CREATE INDEX IF NOT EXISTS "RoomMember_roomId_idx"
  ON public."RoomMember" ("roomId");

CREATE INDEX IF NOT EXISTS "Widget_roomId_createdAt_idx"
  ON public."Widget" ("roomId", "createdAt");

CREATE INDEX IF NOT EXISTS "Widget_createdBy_idx"
  ON public."Widget" ("createdBy");
