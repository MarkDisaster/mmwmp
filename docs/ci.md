# CI and deployment

This reference describes the GitHub Actions workflows, their jobs and checks, the API image, and how
the web, the admin and the API deploy. It is for developers who change workflows or need to know
what runs on a pull request and after a merge.

## Workflows

| Workflow                                       | Triggers                                                 | What it does                                                                                               |
| ---------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ci.yml` (CI)                                  | Pull request to `main`, push to `main` or `test`, manual | Checks, build and tests (`build`); deploys the web (`deploy-web`) and the admin (`deploy-admin`) on a push |
| `docker.yml` (Docker image)                    | Pull request to `main` that changes image files, manual  | Builds and checks the API image, starts the Docker stack from it, scans it with Trivy                      |
| `gitleaks.yml` (Gitleaks)                      | Pull request to `main`, manual                           | Scans the new commits for secrets ([secret-scanning.md](secret-scanning.md))                               |
| `chromatic-web.yml` (Chromatic (web))          | Manual only                                              | Publishes the web Storybook to Chromatic ([design-system.md](design-system.md))                            |
| `chromatic-admin.yml` (Chromatic (admin))      | Manual only                                              | Placeholder: its only job has `if: false` and never runs                                                   |
| `publish-public.yml` (Public snapshot dry run) | Manual, on `main` only                                   | Builds and checks the public snapshot without pushing it ([public-release.md](public-release.md))          |

All jobs run on the runner in the repository variable `CI_RUNNER` (for example `self-hosted`), or on
`ubuntu-latest` when it is unset.

Run a manual workflow on a branch with `gh workflow run <workflow>.yml --ref <branch>`. Run Chromatic
on the branch before you approve visual changes, and on `main` after a production merge so that the
baseline stays current.

## CI workflow (`ci.yml`)

### Triggers

- **Pull request to `main`** (opened, new commit, reopened): the `build` job, no deploy.
- **Push to `main` or `test`:** the `build` job, then `deploy-web` and `deploy-admin`.
- **Manual (`workflow_dispatch`) on any branch:** the `build` job, no deploy. The input `full`
  (default `true`) also runs the slow game simulations of the web.

`ci.yml` has no pull request trigger for `test`: branches are merged into `test` directly (Git flow
in `AGENTS.md`). The `build` job skips pull requests from forks.

The workflow has `permissions: contents: read`. The `build` job also has `pull-requests: read`,
because `dorny/paths-filter` reads the changed files of a pull request from the API.

### Concurrency

The workflow has one concurrency group per ref and event:
`ci-<workflow>-<ref>-<event>` (for a pull request the ref is `refs/pull/<number>/merge`, so one
group per pull request). One run per push runs on a branch at a time, `main` and `test` are separate
groups, and a manual run (which deploys nothing) is separate from pushes, so it cannot push out a
waiting deploy.

- A run after a push is never cancelled; it could be in the middle of `vercel deploy` or
  `wrangler pages deploy`.
- A pull request run deploys nothing, so a new commit of the same pull request cancels it, even
  while it runs (`cancel-in-progress` only for `pull_request`).
- GitHub keeps at most one waiting run per group and cancels the older waiting run
  ([GitHub Actions: using concurrency](https://docs.github.com/en/actions/using-jobs/using-concurrency)).
  After a burst of pushes, only the running run and the last one deploy. GitHub does not guarantee
  the order of waiting runs, so after a series of merges check that production runs the last commit.
- A cancelled waiting run shows as `cancelled` in Actions. It is not an error.
- With a single self-hosted runner, the groups of `main` and `test` are separate but still queue on
  the same runner.
- **Trade-off on `main`:** on a push to `main`, `paths-filter` compares only the commits of that
  push. When a middle run is cancelled, the next run does not build or test the changes of the
  cancelled merge. The deploy is not affected (it builds whole apps), and the changes were tested
  before: on `test`, `paths-filter` compares against `main`, so a run on `test` tests everything not
  yet merged to `main`.

### `build` job

Runs on every trigger, with `timeout-minutes: 45`. Steps in order:

| Step                     | Command                                                                           | What it does                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Checkout                 | `actions/checkout`                                                                | Checks out the code.                                                                                                                                                                                                                                                                                                                                   |
| Action pins              | `.github/scripts/check-action-pins.sh`                                            | Lists every `uses:` under `.github/` and fails when an action or reusable workflow is not pinned to a full commit SHA (local `./` paths are allowed, `docker://` only with a digest).                                                                                                                                                                  |
| Secrets in run scripts   | `.github/scripts/check-secrets-in-run.sh`                                         | Fails on a `${{ ... secrets ... }}` expression in a `run:` script. A secret belongs in the `env:` of the step: a value interpolated into the script is on the command line of the process, which other processes on a self-hosted runner can see.                                                                                                      |
| Branch name              | `.github/scripts/check-branch-name.sh`                                            | Pull requests only. Fails when the branch name breaks the naming rule of AGENTS.md § Git and is not listed in `.github/branch-name-exceptions.txt` (branches from before the rule), or when the pull request adds a line to that list (it only shrinks). Branches of bots and cloud agents (`dependabot/`, `claude/`, `codex/`) keep their own prefix. |
| ERD in sync              | `.github/scripts/check-erd-sync.sh`                                               | Pull requests only. Fails when the pull request changes the Prisma schema (more than comments) or a migration but not `docs/erd.dbml`.                                                                                                                                                                                                                 |
| Detect affected packages | `dorny/paths-filter`                                                              | Sets the outputs `api`, `admin`, `web` and `game` from the changed files: the files of a pull request; for a push to `test` or a manual run on a branch, the diff against `main`; for a push to `main`, the commits of the push.                                                                                                                       |
| pnpm and Node.js setup   | `pnpm/action-setup`, `actions/setup-node`                                         | pnpm from `packageManager` of the root `package.json`, Node.js from `.nvmrc`, with the pnpm store cache.                                                                                                                                                                                                                                               |
| Install                  | `pnpm install --frozen-lockfile`                                                  | Clean install from `pnpm-lock.yaml`.                                                                                                                                                                                                                                                                                                                   |
| Turbo root config        | `.github/scripts/check-turbo-root-config.sh`                                      | Fails when a root tool configuration file does not change the hash of every cached task ([tooling.md](tooling.md#turbo-cache-and-root-configuration)).                                                                                                                                                                                                 |
| Turbo generate task      | `.github/scripts/check-turbo-generate.sh`                                         | Fails when `prisma generate` runs outside the `generate` task or the task dependencies are wrong ([tooling.md](tooling.md#turbo-generate-task)).                                                                                                                                                                                                       |
| Agent hook tests         | `npm ci` and `npm test --prefix scripts/agent-hooks`                              | Installs the own package of the agent hooks (outside the pnpm workspace) and runs their tests ([agentic-setup.md](agentic-setup.md)).                                                                                                                                                                                                                  |
| Lint                     | `pnpm turbo lint:ci`                                                              | Blocking. No `--fix`, so drift of formatting or import order fails instead of being fixed on the runner; `--max-warnings 0` in every app.                                                                                                                                                                                                              |
| Typecheck                | `pnpm turbo typecheck`                                                            | Blocking, all apps, without a build: the API through `tsconfig.spec.json` (also `test/` and the Jest configs), the admin `tsc --noEmit`, the web `next typegen && tsc --noEmit` (needs `NEXT_PUBLIC_*`).                                                                                                                                               |
| Knip                     | `pnpm turbo run generate --filter=@mm/api`, `pnpm knip --reporter github-actions` | Not blocking (`continue-on-error`); findings are annotations ([tooling.md](tooling.md#knip)). `generate` first restores the gitignored Prisma client of the API (from the turbo cache of the Typecheck step), because the API imports it.                                                                                                              |
| Build                    | `pnpm turbo build --filter=...`                                                   | Builds only the affected apps. A change of shared root files (`package.json`, lockfile, `pnpm-workspace.yaml`, `tsconfig.base.json`, `turbo.json`, workflows) or of `packages/api-contract` builds all three.                                                                                                                                          |
| API contract and clients | `.github/scripts/check-api-contract.sh`                                           | When the API, the admin or the web changed: the script runs `pnpm turbo generate:api`, which regenerates the contract and the clients, and fails when `git status --porcelain` shows a difference from the committed files ([tooling.md](tooling.md#api-contract-and-clients)).                                                                        |
| Start Postgres (api)     | `docker run ... postgres:17-alpine`                                               | When the API changed: a throwaway Postgres 17 on a free port, started with `docker run` because macOS runners do not support `services:`.                                                                                                                                                                                                              |
| Migrations (api)         | `prisma migrate deploy`, `prisma migrate diff --exit-code`                        | When the API changed: replays every migration on the empty database and fails when the result differs from `schema.prisma`.                                                                                                                                                                                                                            |
| Unit tests (api)         | `pnpm turbo test:unit --filter=@mm/api`                                           | When the API changed. Jest unit suite (`jest.unit.config.ts`), all I/O mocked, no Docker.                                                                                                                                                                                                                                                              |
| Unit tests (web)         | `pnpm turbo test:unit --filter=@mm/web` or `test:unit:fast`                       | When the web changed. Vitest, no browser or API. The slow game simulations (`course-bot-*`, `course-fair-*`, about 3 minutes) run on every push to `main` and `test`, on a manual run with `full=true`, and when the game changed; otherwise the fast set runs.                                                                                        |
| Unit tests (admin)       | `pnpm turbo test:unit --filter=@mm/admin`                                         | When the admin changed. Vitest with the projects `unit` (node) and `dom` (jsdom and Testing Library).                                                                                                                                                                                                                                                  |
| E2E tests (api)          | `node --no-compilation-cache node_modules/jest/bin/jest.js`                       | When the API changed. Testcontainers suite (`jest.config.ts`): the whole API against real Postgres and Redis, with the database in the time zone `Europe/Prague`. Runs last, so its failure never hides the unit tests. Step timeout 30 minutes.                                                                                                       |
| Stop Postgres (api)      | `docker rm -f`                                                                    | Always removes the Postgres container of the run.                                                                                                                                                                                                                                                                                                      |

When `build` fails, the deploy jobs do not run (`needs: build`).

### `deploy-web` job

Runs after a green `build` on a push to `main` or `test`, in the GitHub environment `production`
(`main`) or `staging` (`test`). It uses the prebuilt pattern: CI builds the web and Vercel receives
the finished `.vercel/output/`.

| Step                            | Command                                                                 | What it does                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Install                         | `pnpm install --frozen-lockfile`                                        | Installs the dependencies, including the Vercel CLI (a dev dependency of the web).                      |
| Pull Vercel environment         | `apps/web/node_modules/.bin/vercel pull --yes --environment=production` | Downloads the environment variables and the project settings from Vercel.                               |
| Build web (prebuilt for Vercel) | `apps/web/node_modules/.bin/vercel build --prod`                        | Builds Next.js into `.vercel/output/`. Without `VERCEL_TOKEN`: it does not need it after `vercel pull`. |
| Deploy to Vercel                | `apps/web/node_modules/.bin/vercel deploy --prebuilt --prod`            | Uploads the prebuilt output without a rebuild.                                                          |

Both branches deploy to the production target of their Vercel project: `main` to the production
project (`VERCEL_PROJECT_ID_PROD`), `test` to the staging project (`VERCEL_PROJECT_ID`), whose
production branch is `test` and which serves the staging domain. `NEXT_PUBLIC_API_URL` and
`NEXT_PUBLIC_SITE_URL` come from the environment variables `API_URL` and `SITE_URL` of the GitHub
environment.

- **Only this job deploys the web.** `apps/web/vercel.json` has `git.deploymentEnabled: false`, so
  the Vercel Git integration builds nothing after a push or for a pull request
  ([Vercel: turning off all automatic deployments](https://vercel.com/docs/project-configuration/git-configuration#turning-off-all-automatic-deployments)).
  A deploy happens only after a green `build`. To check a change of the web before a merge, run it
  locally (`pnpm turbo dev --filter=@mm/web`).
- **After a change of a Vercel variable,** deploy again: push, or re-run the `deploy-web` job of the
  last CI run of the branch ("Re-run job" in Actions uses the same commit and ref).
- **Vercel CLI:** a dev dependency of the web, so CI runs the lockfile version; Dependabot proposes
  updates. The steps call it by path from the repository root, not with `pnpm exec` in `apps/web`:
  the CLI reads `vercel.json` from the working directory as the root configuration (also with
  `--cwd`), and only from the root does the Root Directory setting of the project apply. Knip cannot
  link a call by path to the workspace, so `vercel` has an exception in `knip.jsonc`. It is not a
  root dev dependency, because `turbo prune @mm/api` keeps root dev dependencies and the API Docker
  build would install it.
- **Token:** the CLI reads `VERCEL_TOKEN` from `env:`, not from `--token`, because other processes
  on the runner can see command-line arguments
  ([Vercel CLI: global options](https://vercel.com/docs/cli/global-options#token)).
- **Secrets:** `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` (staging) and
  `VERCEL_PROJECT_ID_PROD` (production).

Build-time variables of the web (`ROBOTS_NOINDEX`, `ENABLE_DOMAIN_REDIRECTS`, the build guard):
[configuration.md](configuration.md#web-variables).

### `deploy-admin` job

Runs after a green `build` on a push to `main` or `test`, in the GitHub environment `production`
(`main`) or `staging` (`test`). It builds the admin with `pnpm turbo build --filter=@mm/admin` and
deploys `apps/admin/dist` to Cloudflare Pages with Wrangler. Cloudflare Pages has no Git
integration; only this job deploys the admin.

| Build variable            | Source                                                          |
| ------------------------- | --------------------------------------------------------------- |
| `VITE_API_URL`            | Environment variable `API_URL` of the GitHub environment        |
| `VITE_SENTRY_DSN`         | Environment variable `SENTRY_DSN` of the GitHub environment     |
| `VITE_SENTRY_ENVIRONMENT` | `production` for `main`, otherwise `staging`                    |
| `VITE_SENTRY_RELEASE`     | `github.sha`                                                    |
| `SENTRY_AUTH_TOKEN`       | Repository secret; uploads source maps ([sentry.md](sentry.md)) |

`SENTRY_AUTH_TOKEN` is in `passThroughEnv` of the `build` task in `turbo.json`: turbo in strict mode
passes a task no other variable, and a pass-through variable is not hashed.

The Pages project, the manual deploy and the Wrangler details:
[cloudflare-pages-deploy.md](cloudflare-pages-deploy.md).

### Self-hosted runner and secrets

With `CI_RUNNER` set to a self-hosted runner, the deploy jobs run on that machine with the deploy
secrets (`VERCEL_TOKEN`, `CF_API_TOKEN`) and the code of the branch that started the run. The code
of every pull request also runs there (the `build` job, which uses no secret; deploy jobs do not run
on pull requests).

- A pull request from the same repository runs `ci.yml` in the version of its branch, so it could
  request repository-level secrets, as a manual run on any branch can.
- Keep the secrets of the deploy jobs in the GitHub environments `production` and `staging`, and
  restrict each environment to its branch (`main`, `test`) with deployment branch rules, so that a
  run of another branch cannot read them.
- The trigger is `pull_request`, not `pull_request_target`, which would run in the context of the
  target branch with secrets and a write token. The `build` job skips pull requests from forks.
- Remove `CI_RUNNER` before the repository becomes public.

### Actions and dependency updates

Every action in the workflows is pinned to a full commit SHA with the version in a comment
(`actions/checkout@11d5960... # v4.4.0`). A tag can be moved to other code, a SHA cannot
([GitHub: secure use reference](https://docs.github.com/en/actions/reference/security/secure-use)).
The step "Action pins" rejects an unpinned action. Pin a new action to the commit of its release tag:
`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`; for an annotated tag (`object.type` is `tag`), also
`gh api repos/<owner>/<repo>/git/tags/<sha>` and take `object.sha`.

Dependabot (`.github/dependabot.yml`) proposes updates weekly as pull requests to `main`:

- **Actions:** one pull request for all (at most one open). Dependabot moves the SHA and the version
  comment.
- **npm (the whole pnpm workspace from the root):** all minor and patch updates in one pull request
  (group `minor-and-patch`), each major in its own, at most three open pull requests. Majors of
  `eslint`, `@eslint/*`, `typescript`, `typescript-eslint`, `@typescript-eslint/*`, `next`,
  `@next/*`, `eslint-config-next` and `@types/node` (which follows `.nvmrc`) are ignored and upgraded
  by hand.
- **Cooldown of 7 days:** a release is proposed a week after it is published, so a compromised
  release is usually caught first.

A Dependabot pull request goes through the same flow as any other (CI, review, staging). A workflow
started by Dependabot gets no GitHub Actions secrets and a read-only `GITHUB_TOKEN`
([GitHub: Dependabot on GitHub Actions](https://docs.github.com/en/code-security/dependabot/troubleshooting-dependabot/troubleshooting-dependabot-on-github-actions));
the `build` job needs none.

## API image (`Dockerfile`)

The root `Dockerfile` builds the API image for Railway (staging and production) and for the local
Docker stack. It has three stages: `pruned` (`turbo prune @mm/api --docker`), `builder` (full
install, `prisma generate`, `nest build` and `pnpm --filter=@mm/api --prod deploy /prod/api`), and
the runtime image. The entrypoint `apps/api/docker-entrypoint.sh` runs `prisma migrate deploy` and
then starts the API.

- **Production dependencies only.** The runtime image gets `node_modules` from
  `pnpm deploy --prod`: no `jest`, `tsx`, `ts-node`, Nest CLI or `testcontainers`. The install
  scripts run again, so `sharp` has its Alpine binaries and Prisma its schema engine.
- **What must be in `dependencies`:** everything the API loads at runtime, also outside production.
  That is why `prisma` and `dotenv` are there (the entrypoint runs `prisma migrate deploy`, which
  reads `prisma.config.ts`), and `pino-pretty` (the logger uses it when `NODE_ENV` is not
  `production`, for example in the local stack). A package imported by the API but left in
  `devDependencies` passes locally and in CI, but the image does not start. The `docker.yml`
  workflow catches it.
- **User `node` (uid 1000)** of the official Node.js image, not root. The application files belong
  to root: the process can read and run them, not change them.
- **`NODE_ENV=production`** is the default of the image. The environment of the service overrides
  it; the local stack sets `development`.
- **Pinned turbo version:** `turbo prune` runs before the install, so the `Dockerfile` calls
  `pnpm dlx turbo@${TURBO_VERSION}`. When you update turbo, change `ARG TURBO_VERSION` too; the
  `docker.yml` workflow fails when it differs from `pnpm-lock.yaml`.

## Docker image workflow (`docker.yml`)

The workflow builds the image, checks it, starts the Docker stack from it and scans it.

1. Checks that `TURBO_VERSION` of the `Dockerfile` is the turbo version in `pnpm-lock.yaml`.
2. Builds the image.
3. Checks the runtime image: user `1000`, `NODE_ENV=production`, a working Prisma CLI (without it
   the entrypoint would fetch `prisma@latest` through `npx`), and no dev dependencies.
4. Starts the Docker stack from it (the commands of `be:up` and `be:seed`: all migrations on an empty
   Postgres, `/health`, the seed) and checks that the admin user exists.
5. Scans the image with Trivy. Fixable `HIGH` and `CRITICAL` findings go to the job summary; they do
   not fail the job. The scan runs whenever the image was built, also when a check or the stack
   failed.

When it runs:

- On a pull request to `main` that changes the `Dockerfile`, `.dockerignore`, `docker-compose.yml`,
  the entrypoint, `apps/api/prisma.config.ts`, `apps/api/prisma/**`, `apps/api/package.json`, the API
  build configuration (`apps/api/tsconfig.json`, `tsconfig.build.json`, `nest-cli.json`), the root
  `package.json`, the lockfile, `pnpm-workspace.yaml`, `tsconfig.base.json`, `turbo.json` or the
  workflow itself.
- By hand (`gh workflow run docker.yml --ref <branch>`), for example when a change starts importing
  a package at runtime. A manual run works once the workflow is on `main`.

It blocks the merge, not the deploy: commits on `main` and `test` have no check suite of this
workflow, and Railway's "Wait for CI" does not wait for it.

On a self-hosted runner each run has its own Compose project `mm-ci-<run_id>`
(`COMPOSE_PROJECT_NAME` takes precedence over `name: mm-local`) and publishes no ports
(`.github/compose.ci.yml`, `ports: !reset []`). The developer's local stack `mm-local`, its volumes
and ports stay untouched, and the cleanup (`down -v`) deletes only the data of the run. A
self-hosted Mac builds `linux/arm64`, while Railway runs `linux/amd64`, so the checks and Trivy see
the arm64 binaries of `sharp` and Prisma there.

## API deploy and the Railway "Wait for CI" gate

Railway deploys the API from GitHub: the staging service from `test`, the production service from
`main`. Railway builds the root `Dockerfile` itself. The repository has no Railway configuration
file (`railway.json` or `railway.toml`); the settings below live in the Railway service settings.

- **Healthcheck:** set the healthcheck path to `/health`. The container applies the migrations
  before the app starts, so Railway switches traffic to a new deployment only after the migrations
  finished and the database is reachable.
- **Wait for CI:** with this service setting on, Railway deploys a commit only after its GitHub
  Actions workflows finished, and skips the deploy when they failed (`railway deployment list --json`
  shows `SKIPPED` with `skippedReason: "CI check suite failed"`). The setting cannot be set in a
  Railway config file, so turn it on again when you create a service.

Rules of "Wait for CI"
([Railway: GitHub autodeploys](https://docs.railway.com/guides/github-autodeploys#wait-for-ci)):

- **All** GitHub Actions workflows on the commit count, not only `ci.yml`. A new workflow with
  `on: push` for `main` or `test` becomes part of the gate. Checks of other GitHub apps (Vercel,
  Cloudflare Pages, CodeRabbit) are ignored. For this reason `gitleaks.yml` has no `push`
  trigger, and `docker.yml` runs only on pull requests and by hand.
- Railway judges the result of the whole workflow run, not of single jobs. A failed `deploy-web` or
  `deploy-admin` therefore skips the API deploy too, and the API deploy starts only after the whole
  `ci.yml` run, deploy jobs included.
- A skipped or neutral workflow does not block. A cancelled one blocks only when no other workflow
  on the same commit succeeded. When the workflows do not finish within two hours, the deploy is
  skipped.

A skipped deploy does not start by itself after a green re-run of the workflow
([Railway Help Station](https://station.railway.com/questions/unskip-failed-ci-1f366134)). Deploy the
commit with **Deploy Latest Commit** (Railway dashboard, command palette of the service), or wait for
the next push. Do not use **Redeploy**: it reuses the snapshot of the original deployment.

## Deploy flow

```
pull request → CI on the pull request (build, lint, tests)
  → merge to test → CI build → web staging (Vercel, staging project)
                             → admin staging (Cloudflare Pages, branch test)
                             → API staging (Railway, from test)
  → check staging
  → merge to main → CI build → web production (Vercel, production project)
                             → admin production (Cloudflare Pages, branch main)
                             → API production (Railway, from main)
```

Before you merge to `main`, check that the `build` check of the pull request is green and that the
change works on staging.

## What to check after a merge to `test`

| Changed      | Check                                              |
| ------------ | -------------------------------------------------- |
| API only     | Railway deployment of the staging service          |
| Admin        | `deploy-admin` job in Actions and Cloudflare Pages |
| Web          | `deploy-web` job in Actions and Vercel             |
| API and apps | Railway, Cloudflare Pages and Vercel               |
