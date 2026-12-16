"use strict";
// `prisma db push` can silently drop/alter columns against a populated
// database. ADR-0007 and ADR-0017 make `supabase/migrations/` the forward
// migration authority for the hosted Cubics project. This guard refuses
// unless an operator explicitly opts in for a throwaway local database.
const { spawnSync } = require("node:child_process");

if (process.env.CUBICS_ALLOW_DB_PUSH !== "1") {
  console.error(
    [
      "Refusing `prisma db push`.",
      "",
      "Hosted/staging/production schema changes must go through",
      "  supabase/migrations/  (reviewed SQL, backup, isolated-staging test).",
      "See docs/adr/0017-database-efficiency-and-connection-baseline.md.",
      "",
      "If this is a throwaway local database, re-run with:",
      "  CUBICS_ALLOW_DB_PUSH=1 npm run db:push",
    ].join("\n"),
  );
  process.exit(1);
}

const result = spawnSync("npx", ["prisma", "db", "push"], { stdio: "inherit" });
process.exit(result.status ?? 1);
