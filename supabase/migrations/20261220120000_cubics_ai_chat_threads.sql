-- M05.09/M05.10: server-side AI chat history (ADR-0021).
-- STATUS: prepared candidate. Do not apply to the populated Cubics project
-- before backup, isolated-staging verification and security review. The
-- server (Prisma, table owner) writes these rows after Clerk authorization;
-- anon/authenticated Data API access stays denied by zero RLS policies.
--
-- Bounds are enforced by the API, not the schema: 200 rolling messages per
-- thread, 100 threads per user, 12k chars per message.
--
-- Rollback: DROP TABLE "AiMessage"; DROP TABLE "AiThread";

CREATE TABLE public."AiThread" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "title" TEXT NOT NULL DEFAULT 'New chat',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiThread_pkey" PRIMARY KEY ("id")
);

CREATE TABLE public."AiMessage" (
  "id" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiMessage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AiMessage_role_check" CHECK ("role" IN ('user', 'assistant', 'system'))
);

CREATE INDEX "AiThread_userId_updatedAt_idx" ON public."AiThread"("userId", "updatedAt");
CREATE INDEX "AiMessage_threadId_createdAt_idx" ON public."AiMessage"("threadId", "createdAt");

ALTER TABLE public."AiThread"
  ADD CONSTRAINT "AiThread_userId_fkey" FOREIGN KEY ("userId")
  REFERENCES public."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."AiMessage"
  ADD CONSTRAINT "AiMessage_threadId_fkey" FOREIGN KEY ("threadId")
  REFERENCES public."AiThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public."AiThread" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AiMessage" ENABLE ROW LEVEL SECURITY;
