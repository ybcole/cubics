-- M02.06/M13: deny-by-default RLS on the four core Cubics tables.
-- STATUS: prepared candidate. DO NOT apply to the populated Cubics project
-- before: (1) verified server DB role, (2) backup, (3) isolated-staging
-- negative tests, (4) owner/security review per ADR-0007 and ADR-0017.
--
-- Context: Cubics identity comes from Clerk, not Supabase Auth, so no
-- auth.uid()/auth.jwt() policy is added here. Application access stays
-- authorized exclusively by the hosted Clerk/Prisma API. `anon` and
-- `authenticated` already hold NO table grants (see SUPABASE_CUBICS_REVIEW.md),
-- so enabling RLS with zero policies is pure defense-in-depth: it changes
-- nothing for the Prisma role (the table owner, which bypasses RLS) and keeps
-- the Data API locked out.
--
-- Gate before applying: confirm the implementation-time DATABASE_URL role owns
-- or bypasses RLS on these tables (the Supabase `postgres.<ref>` role does).
-- If any non-owner/non-bypass role serves traffic, this migration would block
-- it until scoped policies exist.
--
-- Rollback: ALTER TABLE ... DISABLE ROW LEVEL SECURITY for the four tables.

ALTER TABLE public."User"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Room"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RoomMember" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."Widget"     ENABLE ROW LEVEL SECURITY;
