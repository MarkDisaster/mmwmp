---
name: prisma-schema-change
description: Changes the Prisma schema of apps/api and writes its SQL migration so that the API version still running during the deploy keeps working (expand and contract). For a new or changed model, column, index, enum, relation or constraint, and for a data migration. Use before editing prisma/schema.prisma or a migration, or when the CI step "Migrations (api)" or "ERD in sync" fails. Not for API code that leaves the schema as it is.
---

# Prisma schema change and migration

A migration in this repository runs on the production Neon database: Railway starts the new API container with `apps/api/docker-entrypoint.sh`, which runs `prisma migrate deploy` before the app, and switches traffic only after the health check. Between the `COMMIT` of the migration and the switch, the **previous API version serves requests against the new schema**. Every rule below follows from that.

Sources, read the section a step names when you reach it: `docs/development.md` § Database migrations (§ Create a migration, § Change an enum, § Constraints that Prisma does not model, § Drop or rename a column (expand and contract), § Recover from a failed migration) and § Open contract steps (worked examples), `docs/apps.md` § NestJS conventions, `.github/workflows/ci.yml` (step "Migrations (api)"), `.github/workflows/docker.yml`. If a source and this skill disagree, the source and the existing migrations win: tell the user.

## Never

- Never run a Prisma command against the database of `apps/api/.env`: it may be staging or production. `prisma.config.ts` loads `dotenv/config` and prefers `DATABASE_URL_UNPOOLED`, so both variables must be set on the command line. The guard hook blocks any database command (`migrate dev|deploy|reset|resolve|status`, `migrate diff --from-config-datasource`, `db push|pull|execute|seed`, `studio`, the `seed` script) unless both point at `localhost`, `127.0.0.1` or `::1`.
- Never apply anything to staging or production, never run `migrate resolve` there; Railway applies migrations on deploy after the owner merges. Recovery steps (`P3009`, `--rolled-back`) are the owner's.
- Never edit or delete an applied migration (everything up to the newest one on `main`). The history starts at `20261025000000_baseline`; older migrations are gone on purpose.
- Never `db push` instead of a migration: CI fails when `schema.prisma` and the migrations differ.

## Design first (write it down for the user before any code)

1. What changes, and which code reads or writes it today (`grep` the model in `apps/api/src`, the AI tools in `src/*/tools/`, the seed `prisma/seed.ts`).
2. Additive or destructive. Prisma selects every column of the model, so the previous version breaks when a column it knows disappears (`P2022`), and a new `NOT NULL` column without a default breaks its inserts.
3. The plan:
   - **Additive** (one PR): nullable column or one with a default, `ADD COLUMN IF NOT EXISTS`, no `NOT NULL` without a default. Example: `20261110130000_contact_about_title`.
   - **Rename, removal, type narrowing, a new required column** (expand and contract over several PRs): add and backfill first, switch the code, remove only when no running version reads it. Rules: `docs/development.md` § Drop or rename a column (expand and contract); example: § Open contract steps, Refresh token plaintext column.
   - **Enum value** added, removed or renamed, or a `String` column turned into an enum: Prisma's generated SQL can lose data; follow `docs/development.md` § Change an enum.
   - **Irreversible** (`DROP TABLE`, dropping an enum value): owner's approval, a Neon backup and a copy of the data before staging and production, a deploy order and a rollback that returns only the image, never the database. Write them into the PR description.
4. Locks: `ALTER TABLE` takes `ACCESS EXCLUSIVE` briefly; an index build takes `SHARE` (writes wait). Ask the owner to measure the table size on a Neon branch before a backfill or an index on a large table.

## Steps

Copy this checklist into your answer and tick it off as you go:

```text
- [ ] 1. Branch from origin/main
- [ ] 2. Local Postgres up
- [ ] 3. schema.prisma changed
- [ ] 4. Migration created (--create-only)
- [ ] 5. SQL read and edited, risky statements reported
- [ ] 6. Replayed on an empty database, migrate diff clean
- [ ] 7. Client generated, code, seed and AI tools updated
- [ ] 8. docs/erd.dbml updated, ERD check passes
- [ ] 9. API build, lint, typecheck, tests
- [ ] 10-12. Contract, deploy notes, commits
```

1. Branch from current `origin/main` (`mm-be-…`).
2. Start the local Postgres yourself: `docker compose up -d --wait db` (Postgres 17 on `127.0.0.1:5432`, user, password and database `mm` from `docker-compose.yml`, throwaway data). `pnpm be:start` (the whole stack, no build) works as well; both run without a prompt in Claude Code. Run them from the repository root and never with `-f`, `--env-file` or a volume: the guard hook blocks foreign compose files and host mounts. Never edit `docker-compose.yml` or `.github/compose.ci.yml` (`docs/agentic-setup.md` § Local database and Docker Compose). Below, `<local>` stands for `postgresql://mm:mm@127.0.0.1:5432/mm`; write it out literally (the guard refuses a URL in a shell variable such as `$LOCAL`, because it cannot tell where it points) and never take a URL from `.env`.
3. Change `apps/api/prisma/schema.prisma`: closed value sets as native enums, relations with an explicit `onDelete`, an index on every queried and foreign-key column, the `version Int` column on records the admin edits concurrently.
4. Create the migration on the local database only, without applying it:
   `cd apps/api && DATABASE_URL=<local> DATABASE_URL_UNPOOLED=<local> pnpm prisma migrate dev --create-only --name <snake_case_name>`
   Folder names are `YYYYMMDDHHMMSS_<name>` and sort after the newest migration on `main`. When Prisma warns about data loss, `migrate dev` needs an interactive terminal and stops in an agent's shell (Prisma 7: "the environment is non-interactive"); then ask the user to run the same command in their terminal.
5. Read and edit the generated `migration.sql` as the existing migrations do (`docs/development.md` § Create a migration):
   - Start it with a comment that says why it is safe during the deploy and why a second run is harmless.
   - Wrap it in `BEGIN;` … `COMMIT;` with `SET LOCAL lock_timeout = '5s';` right after `BEGIN`: `prisma migrate deploy` does not wrap a migration in a transaction, so a failure would leave it half applied. Do not add a second `BEGIN`/`COMMIT` when Prisma already generated them (removing or renaming an enum value).
   - `IF NOT EXISTS` / `IF EXISTS` and a backfill limited to the rows that need it, so a retry is safe.
   - No `CREATE INDEX CONCURRENTLY` (it cannot run in a transaction): for a large table the owner builds the index by hand before the deploy, and the migration uses `CREATE INDEX IF NOT EXISTS`.
   - Report every `DROP`, `TRUNCATE`, narrowed type and new `NOT NULL` to the user.
6. Replay all migrations on an empty database, as CI does (job `build`, step "Migrations (api)"). `pnpm be:reset` deletes every local volume (database and uploaded files), so ask the user first (Claude Code also asks for approval before `pnpm be:reset`); then start the database again with `docker compose up -d --wait db` from the repository root, and from `apps/api`:
   `DATABASE_URL=<local> DATABASE_URL_UNPOOLED=<local> pnpm exec prisma migrate deploy`
   `DATABASE_URL=<local> DATABASE_URL_UNPOOLED=<local> pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`
   Both must exit with 0. If one fails, fix the SQL or the schema and repeat this step.
7. `pnpm turbo run generate --filter=@mm/api` (the generated client in `apps/api/prisma/generated/` is gitignored), then update the code, the seed and the AI tools that use the model.
8. Update `docs/erd.dbml` (it mirrors the schema: types as Postgres stores them, native enums), then run `.github/scripts/check-erd-sync.sh origin/main`; CI runs the same check.
9. Verify: `pnpm turbo build lint --filter=@mm/api --force`, `pnpm turbo typecheck --filter=@mm/api`, `pnpm turbo test:unit --filter=@mm/api`, and the e2e suite on Testcontainers (`pnpm --filter @mm/api test`; it replays the migrations). Run it yourself (Docker must be running); in Codex it asks for approval to leave the sandbox. If Docker is not available, ask the user to run it, or rely on the CI step "E2E tests (api)" and say so in your answer. `docker.yml` runs on the PR because `apps/api/prisma/**` changed: it builds the image and runs every migration on an empty Postgres.
10.   If an API response changes, continue with the `api-contract-change` skill.
11.   When the deploy needs an order of steps, a backup or a check, write it into the PR description: state before, order, failure, rollback. A contract step that stays for a later PR goes to `docs/development.md` § Open contract steps.
12.   Commits: `[BE] feature: …` (schema, migration, code, ERD), `[BE] test: …` separately, `[BE] docs: …` when only docs change. Do not push; continue with the `prepare-pr` skill and tell the user which steps the deploy needs from the owner.

## Done when

- [ ] The migrations replay on an empty Postgres 17 and `migrate diff --exit-code` reports no difference.
- [ ] The previous API version keeps working between the migration and the switch, and the PR description says why.
- [ ] Build, lint, typecheck and tests of the API pass; `check-erd-sync.sh` passes and the deploy notes match the change.
