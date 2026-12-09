# Development

This guide shows developers how to set up the monorepo, run the apps and tests, run the local
backend in Docker, write database migrations and extend the API. For the architecture, see
[architecture.md](architecture.md); for the apps, see [apps.md](apps.md); for every environment
variable, see [configuration.md](configuration.md).

## Requirements

- **Node.js:** the version in `.nvmrc` (22). CI and the `Dockerfile` use the same major version;
  Prisma 7 needs Node `^20.19`, `^22.12` or `>=24`.
- **pnpm:** the version in `packageManager` of the root `package.json` (`pnpm@9.15.0`). Run
  `corepack enable` once, and pnpm uses that version in this repository.
- **Docker:** for the local backend and for the API e2e tests (Testcontainers).

## Quick start

1. Clone the repository and install the dependencies:

   ```bash
   git clone https://github.com/MarkDisaster/mmwmp.git
   cd mm-website-monorepo
   pnpm install
   ```

   `pnpm install` also installs the Git hook, see [Git hooks](#git-hooks).

2. Copy the example environment files:

   ```bash
   cp apps/api/.env.example apps/api/.env
   cp apps/admin/.env.example apps/admin/.env
   cp apps/web/.env.example apps/web/.env
   ```

3. Choose where the API runs:
   - **In Docker (recommended for frontend work):** follow
     [Local backend in Docker](#local-backend-in-docker). You need no shared service.
   - **On your machine:** fill in `apps/api/.env` with a database, Redis, R2 and the other required
     values ([configuration.md](configuration.md)). Set `PORT=3247`: the admin and web example
     files point to `http://localhost:3247`, and without `PORT` the API listens on port 3000.

4. Start the apps:

   ```bash
   pnpm turbo dev
   ```

   With the API in Docker, start only the frontends:
   `pnpm turbo dev --filter=@mm/web --filter=@mm/admin`.

The apps listen on these ports:

| App   | Address                                                             |
| ----- | ------------------------------------------------------------------- |
| Web   | `http://localhost:3047`                                             |
| Admin | `http://localhost:3147`                                             |
| API   | `http://localhost:3247` (Swagger at `/api/docs` outside production) |

## Local backend in Docker

Use the local backend when you work on the admin or the web and do not want to use the shared
staging services. `docker-compose.yml` starts PostgreSQL 17 (the same major version as Neon),
Redis, an S3 mock in place of Cloudflare R2, and the API built from the production `Dockerfile`.
Nothing in the stack talks to Neon, Aiven, R2 or Resend, and all credentials are throwaway local
values.

### Start the local backend

1. Install the dependencies:

   ```bash
   pnpm install
   ```

2. Build and start the stack. The command waits until the API is healthy; the first start builds
   the image and takes several minutes.

   ```bash
   pnpm be:up
   ```

3. Create the local admin user `admin@local.test` with the password `local-dev-password`:

   ```bash
   pnpm be:seed
   ```

4. Copy the frontend environment files. Their defaults point to the local API.

   ```bash
   cp apps/web/.env.example apps/web/.env
   cp apps/admin/.env.example apps/admin/.env
   ```

5. Start only the frontends:

   ```bash
   pnpm turbo dev --filter=@mm/web --filter=@mm/admin
   ```

   Without the filter, `turbo dev` also starts `@mm/api` on your machine. It then competes with
   Docker for port 3247, or fails on missing environment variables.

### Commands

| Command         | What it does                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm be:up`    | Builds the API image and starts everything. Use it after a change of the API code.                                     |
| `pnpm be:start` | Starts the stack without building (seconds).                                                                           |
| `pnpm be:seed`  | Creates the local admin. Runs in the `seed` container, so you generate nothing on the host. The stack must be running. |
| `pnpm be:down`  | Stops the stack and keeps the data.                                                                                    |
| `pnpm be:reset` | Stops the stack and deletes the database (volume `db-data`) and the uploaded files (`s3-data`). Redis keeps nothing.   |

`SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` of the local account are set only in the `be:seed`
script of the root `package.json`.

An AI agent runs these commands too: `be:start` without a prompt, `be:reset` and the building
commands after your approval
([agentic-setup.md](agentic-setup.md#local-database-and-docker-compose)).

### Addresses

| Service  | Address                                                                            |
| -------- | ---------------------------------------------------------------------------------- |
| API      | `http://localhost:3247` (Swagger at `/api/docs`)                                   |
| S3 mock  | `http://localhost:9090`, bucket `mm-media`; files are publicly readable like on R2 |
| Postgres | `localhost:5432`; user, password and database are `mm`                             |
| Redis    | Not published; only the API connects to it.                                        |

The published ports of the stack are bound to `127.0.0.1` only. The web dev server (`next dev`)
listens on `0.0.0.0`, so port 3047 is reachable from your local network; the admin (Vite) listens
on localhost only.

### Worktrees

A worktree made by `pnpm worktree:new <name>` (or set up with `pnpm worktree:setup`) runs its own
copy of the stack: its own Compose project and database volume, and host ports shifted by its slot
× 10 (slot 1: Postgres `5442`, S3 mock `9100`, API `3257`). The values are in the worktree's root
`.env`; `pnpm be:*` there works the same and never touches the stack of the main checkout. The
frontend dev servers keep ports 3047 and 3147, so run them in one checkout at a time. Details:
[agentic-setup.md](agentic-setup.md#agents-and-worktrees).

### Troubleshoot the local backend

- **Logs:** run `docker compose logs -f api` (or `db`, `s3`, `redis`).
- **`Bind for 127.0.0.1:3247 failed`:** another process holds the port, often an old local API or
  another Postgres on 5432. Stop it, or change the host side of the port mapping in
  `docker-compose.yml`.
- **API code changes do not show:** run `pnpm be:up`, which rebuilds the image. `be:start` does
  not.
- **Why the seed has its own container:** the API image contains production dependencies only, and
  the seed runs with `tsx`. The `seed` service (profile `tools`, never started by
  `docker compose up`) uses the `builder` stage of the same `Dockerfile`, so it shares the layers of
  the API image and builds in seconds after `be:up`.

### Limits of the local backend

- **The database is empty.** Staging and production data contain personal data and are not copied.
  Create content in the admin.
- **The API cannot revalidate the web.** `WEB_URL` points to `localhost`, which inside the API
  container is the container itself. Outside production the web caches data for 60 seconds
  (`apps/web/src/utils/cacheConfig.ts`), so an edit shows on the second reload after a minute. The
  preview link from the admin works, because the browser on your machine opens it; this is also why
  `WEB_URL` cannot simply be `host.docker.internal`.
- **E-mails are not sent.** The Resend key is fake, so invitations and password resets fail in the
  background queue.
- **The AI chat needs your own key.** Export it before `pnpm be:up`
  (`export GOOGLE_GENERATIVE_AI_API_KEY=...`); Compose passes it to the API. Without it the chat
  answers with an error and everything else works.
- **Uploads use the S3 mock** with `R2_FORCE_PATH_STYLE=true`.

How the API image is built and checked: [ci.md](ci.md).

## Database migrations

The database is PostgreSQL (Neon on staging and production) with Prisma ORM. The schema is
`apps/api/prisma/schema.prisma`, the migrations are in `apps/api/prisma/migrations/`. The first
migration, `20261025000000_baseline`, creates the whole schema and the system roles `admin` and
`editor` with their default permissions, so `prisma migrate deploy` alone builds an empty database.

The deployed API applies pending migrations on every start: `apps/api/docker-entrypoint.sh` runs
`prisma migrate deploy` before it starts the app. CI replays all migrations on an empty Postgres 17
and fails when the result differs from `schema.prisma` ([ci.md](ci.md)).

Prisma Migrate uses `DATABASE_URL_UNPOOLED` (a direct connection) and falls back to `DATABASE_URL`,
see [configuration.md](configuration.md#database-connection-urls).

### Create a migration

1. Start a database, for example the [local backend](#local-backend-in-docker), and point
   `DATABASE_URL` in `apps/api/.env` to it (`postgresql://mm:mm@localhost:5432/mm`).
2. Change `apps/api/prisma/schema.prisma`.
3. Create the migration:

   ```bash
   cd apps/api
   pnpm prisma migrate dev --name <name>
   ```

4. Read the generated `migration.sql`. Prisma can generate data loss (see
   [Change an enum](#change-an-enum)).
5. If the migration has more than one statement, wrap it in `BEGIN; ... COMMIT;` and add
   `SET LOCAL lock_timeout = '5s';` after `BEGIN`. `prisma migrate deploy` does not wrap a migration
   in a transaction, so without it a failure leaves a half-applied state. Do not add a second
   `BEGIN`/`COMMIT` to a migration that Prisma already generated with them (it does for removing or
   renaming an enum value): the inner `COMMIT` ends the transaction early and the rest runs outside
   it.
6. If the migration drops or renames a column or a table, follow
   [Drop or rename a column (expand and contract)](#drop-or-rename-a-column-expand-and-contract).

### Apply migrations

```bash
cd apps/api
pnpm prisma migrate deploy
```

You do not run this on staging or production by hand: the API container runs it on start.

### Change an enum

Closed sets of values are native PostgreSQL enums defined in `schema.prisma`. The value names are
the stored values (no `@map` on values), so the client, the API and the database use the same
strings. Import the TypeScript types from `@/generated/prisma/enums`.

- **Add a value:** `prisma migrate dev` generates `ALTER TYPE ... ADD VALUE`. Do not use the new
  value in the same migration. The default permissions of the system role `editor` come from
  hand-written SQL in the baseline, so a new `PermissionResource` that `editor` should get needs its
  own data migration.
- **Remove a value:** first rewrite the rows that hold it, then create the migration. Prisma
  generates a new type and a cast.
- **Rename a value:** Prisma generates a new type, which fails on existing rows. Replace it by hand
  with `ALTER TYPE ... RENAME VALUE`. The value in the API changes too.
- **Convert a `String` column to an enum:** Prisma generates `DROP COLUMN` and `ADD COLUMN`, which
  loses the data. Rewrite it to `ALTER COLUMN ... TYPE ... USING (...)`, as in
  `20261106150000_native_enums`. For a column with a default, run `DROP DEFAULT` first and
  `SET DEFAULT` after.

### Constraints that Prisma does not model

Prisma does not model `CHECK` constraints or expression indexes. A `CHECK` constraint lives only in
the SQL migration and in a comment at the field in `schema.prisma`. Examples:

- `projects_year_range_check` (`20261106140000_project_year_range_check`).
- `users_email_normalized_check` (`20261111150000_user_email_normalized`): keeps e-mails trimmed and
  lowercase, so that the unique index `users_email_key` ignores letter case
  ([auth-architecture.md](auth-architecture.md)).

Rules:

- `prisma migrate diff` ignores `CHECK` constraints, so the drift check in CI does not see them.
  Cover each one with an e2e test that tries an invalid write; the e2e database is built from the
  migrations.
- An expression index (such as a unique index on `lower(email)`) or a partial index cannot be
  written in `schema.prisma`, so `migrate diff` would drop it. Prefer a `CHECK` constraint plus a
  plain unique index.
- Apart from foreign keys, `NOT NULL`, unique indexes and these constraints, the application
  validates values.

### Drop or rename a column (expand and contract)

A migration that drops or renames a column breaks the API that runs during the deploy. The new
container applies the migration before it starts, and Railway switches traffic to it only after its
healthcheck passes. Until then the old container serves requests against the new schema. Prisma
selects every column of a model, so the old code fails on the missing column
(`column "..." does not exist`, Prisma error `P2022`). A rollback to the previous image fails the
same way.

Split the change into releases
([Prisma: expand and contract](https://www.prisma.io/docs/guides/database/data-migration)):

1. **Expand.** Add the new column or table as nullable, without a default that rewrites the table,
   and backfill it in the same migration. The new code writes and reads the new shape; the old code
   ignores it. To stop the client from reading a column that stays for now, mark the field `@ignore`
   in `schema.prisma` and give the column a `DEFAULT` in the migration, so that rows written without
   it stay valid.
2. **Deploy the expand release** to staging, then to production. Check that no older API instance
   runs (Railway, Deployments: the previous deployment is `Removed`).
3. **Contract.** In a later release, drop the old column or make the new one `NOT NULL`. Wait as
   long as the data written by the old code can matter, for example the refresh token lifetime
   (`JWT_REFRESH_EXPIRATION`) for token columns.
4. **Before the contract deploy,** back up the database (a Neon branch). After the contract step you
   cannot roll back to an image older than the expand step.

Rules for migrations that take locks:

- Take the strictest lock first, for example `LOCK TABLE ... IN ACCESS EXCLUSIVE MODE` when
  `ALTER TABLE ... ADD CONSTRAINT` needs that lock anyway. Upgrading a weaker lock in the middle of
  the transaction can deadlock with the running API
  ([PostgreSQL: explicit locking](https://www.postgresql.org/docs/17/explicit-locking.html)).
- `lock_timeout` applies to each lock separately (at most 5 seconds per lock), not to the whole
  migration. Do not keep a manual transaction open on the affected tables during a deploy.
- `CREATE INDEX CONCURRENTLY` cannot run in a transaction, and Prisma has no support for it
  ([prisma/prisma#9154](https://github.com/prisma/prisma/issues/9154)). For a large table, build the
  index by hand with `CONCURRENTLY` before the deploy and use `CREATE INDEX IF NOT EXISTS` in the
  migration.
- Make data migrations idempotent (`IF NOT EXISTS`, update only the rows that still need it), so
  that a retry after a failure is safe.

After a deploy that changes what the public endpoints return, refresh the web cache: call
`POST /api/revalidate` of the web with `{ "tag": "<tag>", "secret": "<REVALIDATE_SECRET>" }` for each
affected tag (`projects`, `services`, `tags`, `contact`), or deploy the web again. After a deploy
that changes the admin forms, reload the open admin tabs.

To roll back after a migration that succeeded, prefer a forward fix: re-create what the old image
needs (for example, add the dropped columns back), then roll back the image. Restoring a Neon branch
also restores `_prisma_migrations`, so the next start of the new image applies the migration again.

### Recover from a failed migration

When a migration fails, its transaction rolls back (if it has `BEGIN`/`COMMIT`), but Prisma records
the attempt as failed. Every later `prisma migrate deploy`, and so every start of the API container,
stops with `P3009` and applies nothing.

1. Find the real error. Prisma often shows only
   `current transaction is aborted, commands ignored until end of transaction block`. Read the
   Postgres log (Neon: Monitoring, Logs), or run the migration on a Neon branch with
   `psql -v ON_ERROR_STOP=1 -f migration.sql`.
2. Fix the cause (the data or the migration).
3. Mark the migration as rolled back, with `DATABASE_URL_UNPOOLED` of the affected database:

   ```bash
   pnpm --filter @mm/api exec prisma migrate resolve --rolled-back <migration_name>
   ```

4. Deploy again, or run `pnpm prisma migrate deploy`.

If the database already has the full result of the migration (for example, it was applied by hand),
mark it as applied instead: `prisma migrate resolve --applied <migration_name>`.

### Seed the first administrator

The seed creates the first administrator; the roles `admin` and `editor` come from the baseline
migration. The credentials come from the environment, the repository has none:
`SEED_ADMIN_PASSWORD` is required (at least 12 characters), `SEED_ADMIN_EMAIL` is optional (default
`marek@marek.media`).

```bash
cd apps/api
SEED_ADMIN_PASSWORD='...' pnpm prisma db seed   # or: pnpm seed
```

### Generate the Prisma client

The turbo task `generate` generates the Prisma client to `apps/api/prisma/generated/` (gitignored);
`build`, `typecheck` and `test:unit` depend on it. When you run `pnpm --filter @mm/api dev` without
turbo after a change of `schema.prisma`, run:

```bash
pnpm turbo run generate --filter=@mm/api
```

Details: [tooling.md](tooling.md#turbo-generate-task).

## Open contract steps

These expand and contract changes have their expand step in the code; their contract step is not
applied.

### Refresh token plaintext column

Refresh tokens are stored as SHA-256 hashes in families with reuse detection
([auth-architecture.md](auth-architecture.md)). Migration `20261112100000_refresh_token_hash_family`
added `token_hash`, `family_id`, `session_started_at` and `rotated_at`, made `token` nullable and
hashed the tokens that could still be valid. The API reads and writes only `token_hash`.

State of the code: `refresh_tokens.token` exists, and `token_hash`, `family_id` and
`session_started_at` are nullable (`TODO` at the `RefreshToken` model in `schema.prisma`). The
contract step deletes the rows without a hash, drops `token` and makes the three columns
`NOT NULL`. The daily job `refresh-token-cleanup` (04:45 UTC) deletes expired tokens.

### E-mail jobs without links

The worker of the `email` queue handles three jobs. `password-reset` and `invitation` carry only
`userId` (and `invitedAt`); the worker builds the address and the signed link when it sends the
e-mail. `send` carries a ready message with the address and the link. An unknown job fails and
BullMQ retries it, so a job is never completed without an e-mail.

State of the code: the producers queue `send` (`AuthService.forgotPassword` in
`apps/api/src/auth/auth.service.ts`, `UserInvitationService.queueInvitation` in
`apps/api/src/user/user-invitation.service.ts`, both marked `TODO`), so Redis and Bull Board hold
addresses and invitation links. The remaining steps:

1. **Switch the producers** to `emailQueue.sendPasswordReset(user.id)` and
   `emailQueue.sendInvitation(userId, invitedAt)`, remove `EmailQueue.send`, and test that the job
   data has no address or link. Deploy it only when no API older than the worker that handles the
   new jobs runs in any environment. While a `password-reset` or `invitation` job waits or retries,
   roll back only to a version whose worker handles these jobs.
2. **After the switch,** clean the completed `send` jobs, which still hold links and addresses (Bull
   Board, queue `email`, Completed, Clean; the same for Failed). Deleting production data is the
   owner's decision.
3. **Contract:** remove the handling of `send` (`EMAIL_JOB_SEND` in
   `apps/api/src/email/email.constants.ts`) when no `send` job is waiting, delayed or failed with a
   retry left in any environment.

### AI cost columns

The API does not compute, store or return the cost of model calls. State of the code: the columns
`input_cost_cents`, `output_cost_cents` and `total_cost_cents` of `ai_interactions` exist with
`DEFAULT 0` (migration `20261112120000_ai_interaction_cost_defaults`) and are `@ignore` in
`schema.prisma` (`TODO` at the `AiInteraction` model). The contract step removes the three fields
from `schema.prisma`, drops the columns in a migration (in a transaction with `lock_timeout`) and
updates `docs/erd.dbml`.

## Run the tests

| Tests                | Command                                    | Needs                   |
| -------------------- | ------------------------------------------ | ----------------------- |
| All unit tests       | `pnpm turbo test:unit`                     | Nothing                 |
| API unit tests       | `pnpm turbo test:unit --filter=@mm/api`    | Nothing (I/O is mocked) |
| API e2e tests        | `cd apps/api && pnpm test`                 | Docker                  |
| Web unit tests, fast | `pnpm --filter @mm/web run test:unit:fast` | Nothing                 |
| Admin unit tests     | `pnpm turbo test:unit --filter=@mm/admin`  | Nothing                 |
| Lint                 | `pnpm turbo lint:ci`                       | Nothing                 |
| Typecheck            | `pnpm turbo typecheck`                     | Nothing                 |

- The API e2e suite (`apps/api/test/`, `jest.config.ts`) starts Postgres and Redis with
  Testcontainers and runs the whole API against them.
- The web unit tests include slow simulations of the runner game (`course-bot-*`, `course-fair-*`,
  about 3 minutes). `test:unit:fast` skips them.
- To write an API e2e test that can fail, follow
  [tooling.md](tooling.md#e2e-tests-of-the-api-so-a-test-can-fail).

## Regenerate the API contract and clients

After a change of the API that changes its OpenAPI document, regenerate the committed contract and
the Kubb clients of the admin and the web:

```bash
pnpm generate:api
```

The command needs no database, Redis or Docker. Commit the contract and each client separately, as
`AGENTS.md` describes. How it works and how CI checks it:
[tooling.md](tooling.md#api-contract-and-clients).

## Add an AI chat tool

Server-side tools of the AI chat (AURORA) are classes that the tool registry discovers at start. How
the registry works: [ai-chat.md](ai-chat.md).

1. Create `apps/api/src/<domain>/tools/<kebab-name>.tool.ts` with an `@Injectable()` class that
   `extends AiToolHandler<Input>` and implements `execute(ctx, input)`. `ctx` is an authorized
   `ToolContext` and `input` is the validated input. Return what the model should see, and translate
   domain exceptions (`NotFoundException`) to an `Error` with a clear message.
2. Add `@AiTool({ ... })` (`apps/api/src/ai/tools/ai-tool.decorator.ts`):
   - `name`: the camelCase name that matches the file name (`delete-user.tool.ts` is `deleteUser`).
     The admin cache invalidation, the persona prompt (`apps/api/src/ai/prompts/aurora-admin.md`)
     and the audit rows use it, so a rename is a breaking change.
   - `description` and `inputSchema` (Zod).
   - `permission`: `{ resource, action }`, the same as the REST endpoint.
   - `behavior`: `readonly`, `mutating` (default) or `destructive`. A tool with a `delete`
     permission must be `destructive`.
   - `needsApproval` or `publishedTarget` for a write that can change the public website, and
     `editTarget` for a write to a record that has an edit lock.
   - `audit`: `{ action, resourceType }`, required unless the tool is `readonly`.
3. Add the class to `providers` of its domain module (not to `exports`).
4. Add the tool to `EXPECTED_TOOLS` (and, when it asks for approval, to `EXPECTED_APPROVAL`) in
   `apps/api/src/chat/__tests__/chat-tool-rbac.spec.ts`, and update the tool counts asserted there.
5. For a `mutating` or `destructive` tool, add the query keys that the admin refetches after it to
   `WRITE_TOOL_INVALIDATIONS` in
   `apps/admin/src/features/ai-chat/utils/writeToolCacheInvalidation.ts`.
6. If the tool covers a new endpoint, update the route table of
   `apps/api/src/ai/tools/__tests__/endpoint-tool-parity.spec.ts`.
7. Run `pnpm turbo test:unit --filter=@mm/api`. The API also refuses to start when the tool metadata
   is invalid; on success it logs `Discovered N AI tools`.

## Add a BullMQ queue

Background jobs run on BullMQ with Redis. How the queues work: [architecture.md](architecture.md).

1. Create `<name>.constants.ts` in the feature folder with the queue name and the job names.
2. Create the producer `<name>.queue.ts`: an `@Injectable()` class with `@InjectQueue(NAME)` and one
   method per job. For a daily job, call `queue.upsertJobScheduler(...)` with a fixed scheduler id
   and `{ pattern, tz: 'UTC' }`, as `apps/api/src/trash/trash-purge.queue.ts` does.
3. Create the processor `<name>.processor.ts`: a class with `@Processor(NAME, IDLE_WORKER_OPTIONS)`
   that `extends ReportingWorkerHost` (`apps/api/src/common/sentry/reporting-worker-host.ts`) and
   implements `process(job)`. The base class reports jobs that failed for good to Sentry.
   `IDLE_WORKER_OPTIONS` (`apps/api/src/queue/queue.constants.ts`) keeps an idle worker from polling
   Redis.
4. In the feature module, add `BullModule.registerQueue({ name: NAME })`,
   `BullBoardModule.forFeature({ name: NAME, adapter: BullMQAdapter })`, and the producer and the
   processor as providers.

`WorkerShutdownService` finds every processor and closes it on shutdown before the HTTP server and
the database pool; you do not register the processor anywhere else.

## Git hooks

`pnpm install` installs a `pre-commit` hook ([lefthook](https://lefthook.dev), `lefthook.yml`)
through the `prepare` script of the root `package.json`. The hook runs
[lint-staged](https://github.com/lint-staged/lint-staged) (`lint-staged.config.mjs`) on the staged
files only:

| Files                                                                                       | Tasks                                                                                          |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `apps/web/src/**/*.{ts,tsx}`, `apps/admin/src/**/*.{ts,tsx}`, `apps/api/{src,test}/**/*.ts` | `prettier --write`, then `eslint --fix --max-warnings 0` with the app as the working directory |
| `packages/**/*.{ts,tsx}`, root `*.ts`                                                       | `prettier --write`                                                                             |
| `*.{json,jsonc,md,yml,yaml,css,mjs}`                                                        | `prettier --write`                                                                             |

lint-staged stashes unstaged changes while it runs and re-stages what the tasks changed. An ESLint
error stops the commit and restores the previous state.

The hook does not replace CI: `lint:ci` and the typecheck run on the whole code of a pull request.
The hook has no typecheck, because a typecheck of the whole project takes tens of seconds.

- **Installation:** `prepare` runs `[ -n "$CI" ] || lefthook install || echo '...'`. CI
  (`CI=true`) skips it. Without `.git` (the Docker build) `lefthook install` fails, `echo` prints a
  note, and the exit code stays 0. The root `prepare` script installs the hook explicitly. The
  `postinstall` script of the `lefthook` package also runs `lefthook install` under pnpm 9 (the
  version in `packageManager`), but the setup does not rely on it: pnpm 10 skips install scripts of
  dependencies that are not allowed in `onlyBuiltDependencies`, and the project has no such list.
- **`core.hooksPath` is set:** lefthook does not install and prints what to do. Run
  `git config --unset-all --local core.hooksPath`, then `pnpm exec lefthook install`.
- **Run the hook by hand:** `pnpm exec lefthook run pre-commit`.
- **Skip the hook once:** `LEFTHOOK=0 git commit ...`. Use it only in exceptional cases; CI catches
  the error anyway.

## Related documents

- [configuration.md](configuration.md): environment variables and runtime settings
- [tooling.md](tooling.md): Prettier, ESLint, Turbo, the API contract and Knip
- [ci.md](ci.md): GitHub Actions workflows, the API image and deploys
- [cloudflare-pages-deploy.md](cloudflare-pages-deploy.md): admin deploy to Cloudflare Pages
- [secret-scanning.md](secret-scanning.md): gitleaks and what to do on a finding
- [concurrency.md](concurrency.md): concurrent writes, record versions, edit locks and live refresh
- [runner-game.md](runner-game.md): runner game scores and their cleanup
- [public-release.md](public-release.md): the public snapshot of `main`
