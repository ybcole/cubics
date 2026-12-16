# Prisma migrations — legacy, not the hosted authority

The single migration in this folder (`20260726064047_init`) and
`migration_lock.toml` (`provider = "sqlite"`) are **legacy SQLite artifacts**.
They are **not** the schema history of the hosted Cubics PostgreSQL database
and must not be applied to it.

## Forward migration authority

For the hosted Supabase/PostgreSQL project, schema changes live in
[`supabase/migrations/`](../../supabase/migrations/) as reviewed, timestamped
SQL. This is the single forward authority (ADR-0007 §4, ADR-0017).

- Never run `prisma db push`, `prisma migrate reset`, or the SQLite `init`
  migration against a populated database. `npm run db:push` is guarded and
  refuses by default.
- Add a reviewed `supabase/migrations/<version>_<name>.sql` for every schema
  change, with a rollback note, and test it on an isolated staging database
  before production.

## Why the mismatch exists

`prisma/schema.prisma` is the canonical model and targets PostgreSQL. The
model is kept in sync with the SQL, but the historical Prisma migration chain
predates the PostgreSQL move and is retained only for reference. Reconciling or
re-baselining this folder is a staged, backed-up task (ADR-0007), not a
`db:push`.