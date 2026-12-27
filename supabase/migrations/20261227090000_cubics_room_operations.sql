-- M13.03-M13.05 / M14.03-M15.05: additive revisioned operations and widget versions.
-- STATUS: prepared candidate. Do not apply to the populated Cubics project before
-- backup, isolated-staging verification, an operation-log backfill and security review.
-- Legacy unversioned writes remain active until the outbox path is enabled.
--
-- Rollback: ALTER TABLE "Room" DROP COLUMN "revision";
--           ALTER TABLE "Widget" DROP COLUMN "version", DROP COLUMN "zIndex";
--           DROP TABLE "RoomOperation";

ALTER TABLE public."Room"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public."Widget"
  ADD COLUMN "zIndex" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE public."RoomOperation" (
  "id" TEXT NOT NULL,
  "roomId" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "actorId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RoomOperation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RoomOperation_revision_check" CHECK ("revision" > 0)
);

CREATE UNIQUE INDEX "RoomOperation_roomId_operationId_key"
  ON public."RoomOperation"("roomId", "operationId");
CREATE UNIQUE INDEX "RoomOperation_roomId_revision_key"
  ON public."RoomOperation"("roomId", "revision");
CREATE INDEX "RoomOperation_roomId_revision_idx"
  ON public."RoomOperation"("roomId", "revision");

ALTER TABLE public."RoomOperation"
  ADD CONSTRAINT "RoomOperation_roomId_fkey" FOREIGN KEY ("roomId")
  REFERENCES public."Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."RoomOperation" ENABLE ROW LEVEL SECURITY;
