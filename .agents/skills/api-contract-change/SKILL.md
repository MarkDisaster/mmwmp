---
name: api-contract-change
description: Carries a change of the NestJS API (apps/api) through the OpenAPI contract and the generated Kubb clients of the admin and the web, in the commit order that CI and the reviews expect. Use when adding or changing an endpoint, a DTO, a response entity, an enum, an error code (ApiErrorCode) or a Swagger decorator, when the admin or the web needs a field the API does not return yet, or when the CI step "API contract and clients" fails. Not for a Prisma schema change alone (prisma-schema-change) and not for API code that leaves requests and responses as they are.
---

# API change with contract regeneration

The general rules are in `docs/apps.md` § NestJS conventions and `AGENTS.md` § Generated API contract and clients. This skill adds the order of work and the traps that past PRs hit. Background, when a step is unclear: `docs/tooling.md` § API contract and clients.

## Before you start

- Work on a feature branch from current `origin/main` (`mm-be-…`, `AGENTS.md` § Git Flow, step 1), never on `main` or `test`.
- Find the module: feature modules live flat under `apps/api/src/<module>/` (`project/`, `service/`, `tag/`, `file/`, `contact/`, …) with `controller`, `service`, `module`, `dto/`, `entity/`, `enum`, tests in `__tests__/` and AI tools in `tools/`. Shared primitives (decorators, DTOs, guards, sanitizers) are in `src/common/`; a new folder with its own `*.module.ts` goes top level, anything else in `src/common/<kind>/`.
- Read the existing endpoint closest to yours and copy its shape; do not invent a new pattern.

## Traps this API already has

- **Public vs admin shape.** Public routes (`*-public.controller.ts`, `/public/*`) return `Public*Entity` without `version` and are cached; admin routes return the full entity. A new field needed on the web goes to the public entity explicitly.
- **Writes of a project or service** run in a transaction that first locks the row (`lockProject` / `lockService` in `src/prisma/aggregate-lock.helper.ts`), then `incrementVersion` (`src/common/concurrency/record-version.ts`), and map database errors with `withSaveErrors` (`src/prisma/save-error.helper.ts`). A 409 carries a machine `code` from `ApiErrorCode` (`SLUG_TAKEN`, `CONCURRENT_CHANGE`, `BUSY`, `VERSION_CONFLICT`); the admin decides by `code`, never by `message`.
- **`version` is optional (expand).** A new write endpoint of a versioned record accepts an optional `version`, as the others do (`docs/concurrency.md` § Record version).
- **Web freshness.** After a mutation that the public web shows, the API calls the web's `/api/revalidate` (tags of `unstable_cache`); a new public resource needs its tag.
- **AI tools (AURORA).** A tool in `src/<module>/tools/` checks the caller's permission, audits who did what to which resource (never the payload) and asks for approval before a destructive action. A new or changed tool follows `docs/development.md` § Add an AI chat tool: `chat-tool-rbac.spec.ts` fails without its entry there and without its entry in `apps/admin/src/features/ai-chat/utils/writeToolCacheInvalidation.ts`.
- **Copies that tests compare.** Sortable columns of the admin service list must be API sort keys (`apps/admin/src/features/services/constants.ts`); the URL rule in `apps/admin/src/utils/url.ts` is a copy of the API's; `update-file-dto.copies.spec.ts` compares `UpdateFileDto` in the contract and the admin client; the admin form tests compare validation limits with the contract. Change both sides in the same PR.
- **ESLint and DI.** `consistent-type-imports` is off in controllers, services, modules, guards, filters, interceptors and middleware (decorator metadata needs runtime imports) and on in DTO, entity and enum files.
- **Swagger.** DTO properties come from the `@nestjs/swagger` CLI plugin at compile time (`nest-cli.json`), so the contract is generated from a build; never hand-edit `openapi.json` and never generate it with `tsx`.
- **The build does not check the tests.** `nest build` excludes `test/` and the specs; only `typecheck` (`tsconfig.spec.json`) compiles them, and CI runs it. A changed DTO that breaks an e2e test passes the build and fails CI.

## Steps

Copy this checklist into your answer and tick it off as you go:

```text
- [ ] 1. API change
- [ ] 2. API build, lint, typecheck, unit tests
- [ ] 3. Commit the API change
- [ ] 4. Regenerate the contract and the clients
- [ ] 5. Read the generated diff
- [ ] 6. Commit the contract, the admin client, the web client
- [ ] 7. Contract check is up to date
- [ ] 8. Adapt the admin and the web, typecheck and lint them
- [ ] 9. Tests in their own commits
- [ ] 10. Hand over to prepare-pr
```

1. Change the API. Every mutating route has a permission guard; DTOs validate input; nothing writes tokens, passwords, e-mails or payloads to logs, audit rows or client errors.
2. Verify: `pnpm turbo build lint --filter=@mm/api --force` (zero errors and warnings), `pnpm turbo typecheck --filter=@mm/api`, then `pnpm turbo test:unit --filter=@mm/api`.
3. Commit the API change: `[BE] feature: …` or `[BE] fix: …`.
4. Regenerate and check in one command: `.github/scripts/check-api-contract.sh`. It runs `pnpm turbo generate:api` (builds the API, writes `packages/api-contract/openapi.json`, regenerates `apps/admin/src/api/generated/**` and `apps/web/src/api/generated/**`; no database, Redis or Docker), lists the files that differ from the commit and exits with 1. After a change of the API shape that failure is expected: the listed files are what you commit next. CI runs the same script.
5. Read the diff (`git diff -- packages/api-contract apps/admin/src/api/generated apps/web/src/api/generated`, plus the new files the script listed). Only changes that follow from step 1 belong there. Anything else (unrelated schemas, removed endpoints) means a stale base or a wrong branch: stop and report it, do not commit it.
6. Commit the generated files on their own, one commit each, nothing hand-written in them, in this order:
   - `[BE] chore: regenerate API contract` (`packages/api-contract/`)
   - `[FE] chore: regenerate admin API client` (`apps/admin/src/api/generated/`)
   - `[FE] chore: regenerate web API client` (`apps/web/src/api/generated/`), only when it changed
7. Run `.github/scripts/check-api-contract.sh` again. It must exit with 0 and print "API contract and clients are up to date."; if it does not, go back to step 5.
8. Adapt the hand-written admin or web code to the new types in the next commit (`[FE] fix: …` or `[FE] feature: …`). Use the generated Kubb types, not hand-written copies. Then run `NEXT_PUBLIC_API_URL=http://localhost:3247 NEXT_PUBLIC_SITE_URL=http://localhost:3047 pnpm turbo typecheck lint:ci --filter=@mm/admin --filter=@mm/web` (the web typecheck validates both variables; use these local values, never production ones).
9. Tests in their own commits after build, lint and tests pass: `[BE] test: …` (unit with mocked I/O in `__tests__/`, e2e on Testcontainers in `apps/api/test/src/`), `[FE] test: …`.
10.   Tell the user: this PR is merged with a merge commit, not squashed, because the regeneration commit may not typecheck on its own (`git bisect --first-parent` on `main`). Do not push; continue with the `prepare-pr` skill.

## Done when

- [ ] `.github/scripts/check-api-contract.sh` exits with 0 ("up to date").
- [ ] Build, lint, typecheck and the unit tests of every touched app pass with zero warnings.
- [ ] `git log --oneline origin/main..HEAD` reads: API change, contract, admin client, web client (if any), adaptation, tests.
