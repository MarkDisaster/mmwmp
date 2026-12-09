# Tooling

This reference describes the shared developer tooling of the monorepo: Prettier, ESLint, Turbo, the
API contract and generated clients, Knip, and the rules for API e2e tests. It is for developers who
change code or tool configuration. Git hooks are in [development.md](development.md#git-hooks); the
CI steps that run these tools are in [ci.md](ci.md).

## Prettier

The configuration is `.prettierrc` in the repository root and applies to all apps and packages.

| Option          | Value    | Meaning                                  |
| --------------- | -------- | ---------------------------------------- |
| `semi`          | `true`   | Semicolons at the end of statements      |
| `singleQuote`   | `true`   | Single quotes                            |
| `trailingComma` | `all`    | Trailing comma after the last item       |
| `printWidth`    | `100`    | Maximum line length                      |
| `tabWidth`      | `3`      | Indentation of three spaces              |
| `arrowParens`   | `always` | Parentheses around arrow function params |
| `endOfLine`     | `lf`     | Unix line endings                        |

`apps/admin` and `apps/web` also use `prettier-plugin-tailwindcss`. It sorts Tailwind classes in
`className` and in strings passed to `cn()`, `clsx()` and `cva()`. It reads the order from the
`globals.css` of the app (`tailwindStylesheet`), so it knows the app's tokens (`bg-background`,
`text-brand`). The API does not use it. The rule `prettier/prettier` checks the order; `pnpm lint`
sorts the classes.

## ESLint

The flat configuration is `eslint.config.mjs` in the repository root. Each app runs ESLint with
its own directory as the working directory (`lint` and `lint:ci` scripts).

### Plugins

| Package                            | Applies to | Purpose                                                    |
| ---------------------------------- | ---------- | ---------------------------------------------------------- |
| `@eslint/js`                       | All        | Recommended ESLint rules (`recommended`)                   |
| `typescript-eslint`                | All        | Parser, TypeScript rules and `recommended` (without types) |
| `eslint-config-prettier`           | All        | Turns off rules that conflict with Prettier                |
| `eslint-plugin-prettier`           | All        | Runs Prettier as an ESLint rule                            |
| `eslint-plugin-import`             | All        | Import rules (duplicates; cycles in admin and web)         |
| `eslint-plugin-simple-import-sort` | All        | Sorts imports and exports                                  |
| `eslint-plugin-react`              | Admin, web | React rules (keys, JSX)                                    |
| `eslint-plugin-react-hooks`        | Admin, web | Rules of hooks, exhaustive dependencies                    |
| `eslint-plugin-react-refresh`      | Admin, web | Exports compatible with hot module replacement             |
| `eslint-plugin-jsx-a11y`           | Admin, web | Accessibility (alt text, ARIA, interactive elements)       |
| `eslint-plugin-sonarjs`            | Admin, web | Cognitive complexity, duplicated strings                   |

### Levels

`.ts` and `.tsx` files get `js.configs.recommended` and `tseslint.configs.recommended`
([typescript-eslint: shared configs](https://typescript-eslint.io/users/configs/#recommended)). The
blocks after them add to them and win when they set the same rule. The base does not use type
information (`recommendedTypeChecked`).

All rules are `error`. Use `warn` only while you introduce a new rule: list the findings in the pull
request description and switch the rule to `error` in a follow-up pull request. `lint` and `lint:ci`
run with `--max-warnings 0`, so a warning fails both locally and in CI. `lint` fixes what it can
(`--fix`); `lint:ci` does not.

### Key rules

| Rule                                         | Notes                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `prettier/prettier`                          | Prettier formatting.                                                                                                                                                                                                                                                                                   |
| `@typescript-eslint/no-unused-vars`          | Unused variables; a `_` prefix is allowed.                                                                                                                                                                                                                                                             |
| `@typescript-eslint/no-explicit-any`         | No `any`.                                                                                                                                                                                                                                                                                              |
| `@typescript-eslint/consistent-type-imports` | Requires `import type`. Off for NestJS dependency injection files (`*.controller.ts`, `*.service.ts`, `*.module.ts`, `*.guard.ts`, `*.filter.ts`, `*.interceptor.ts`, `*.middleware.ts`, `*.tool.ts`, `*.provider.ts`, `*.processor.ts`, `*.queue.ts`): `emitDecoratorMetadata` needs runtime imports. |
| `simple-import-sort/imports`, `/exports`     | Sorted imports and exports.                                                                                                                                                                                                                                                                            |
| `import/no-duplicates`                       | No duplicate imports.                                                                                                                                                                                                                                                                                  |
| `import/no-cycle`                            | No import cycles in the admin and the web.                                                                                                                                                                                                                                                             |
| `no-console`                                 | No `console.log`; `console.warn` and `console.error` are allowed.                                                                                                                                                                                                                                      |
| `no-debugger`                                | No `debugger`.                                                                                                                                                                                                                                                                                         |
| `prefer-const`                               | `const` instead of `let` where possible.                                                                                                                                                                                                                                                               |

The runner game of the web has two extra rules: its engine and drawing code cannot use browser
globals (`no-restricted-globals`), and none of its files can import `@/env`
(`no-restricted-imports`), which would put Zod into the client bundle.

### Editor integration

`.vscode/settings.json` formats with Prettier on save and runs the ESLint fixes
(`source.fixAll.eslint`). Install the VS Code extensions `dbaeumer.vscode-eslint` and
`esbenp.prettier-vscode`.

## Turbo cache and root configuration

Turbo hashes only the files of a package, the root `package.json` and the lockfile. Root files that
the tools of every app read (`eslint.config.mjs`, `.prettierrc`, `tsconfig.base.json`) are therefore
listed in `globalDependencies` of `turbo.json`
([Turborepo: globalDependencies](https://turborepo.dev/docs/reference/configuration#globaldependencies)).
A change of one of them runs every task again instead of returning an old result from the cache.
This applies to `build` too, because `next build` of the web runs ESLint.

Add a new root configuration file that a tool reads (for example `.editorconfig`, which Prettier
reads) to `globalDependencies` too. The CI step "Turbo root config"
(`.github/scripts/check-turbo-root-config.sh`) finds such files in the root (`eslint.config.*`,
`.prettierrc*`, `prettier.config.*`, `.editorconfig`, `tsconfig*.json`), appends a line to each, and
fails when the hash of a cached task does not change.

The outputs of `build` leave out `.next/cache/**` and `.next/dev/**`, as in the Turborepo example
([outputs](https://turborepo.dev/docs/reference/configuration#outputs)): the Next.js compile cache
does not belong in the turbo cache.

## Turbo generate task

Only the `generate` script of `apps/api` runs `prisma generate`, through the turbo task `generate`.

- The task is cached. Its inputs are `prisma/schema.prisma` and `prisma.config.ts` (turbo hashes the
  Prisma version from the lockfile), its output is `prisma/generated/**`. With an unchanged hash,
  turbo restores the client from the cache.
- `build`, `typecheck` and `test:unit` depend on it (`dependsOn: ["generate"]`, as in the Turborepo
  [with-prisma](https://github.com/vercel/turborepo/tree/main/examples/with-prisma) example), so
  `pnpm turbo build typecheck test:unit` generates once, before all of them.
- `test:unit` depends on `^build` and `generate`, not on `build`: Jest and Vitest test the source
  code, so `turbo test:unit` runs no `nest build`, `vite build` or `next build`.
- Apps without a `generate` script (web, admin) skip the task.
- The web runs `typecheck` before `build` (`apps/web/turbo.json`): `next build` empties `.next/` at
  its start, so a parallel `next typegen` would miss the route types (TS6053).

The CI step "Turbo generate task" (`.github/scripts/check-turbo-generate.sh`) reads
`turbo run build typecheck test:unit --dry=json` and fails when a package with a `prisma` dependency
has no `generate` script, when another script runs `prisma generate`, when `build`, `typecheck` or
`test:unit` does not depend on `generate`, or when `test:unit` depends on `build`.

## API contract and clients

The OpenAPI document of the API is the committed file `packages/api-contract/openapi.json` (package
`@mm/api-contract`). The admin and the web generate their Kubb clients from it (`input.path` in
`kubb.config.ts`): the admin into `apps/admin/src/api/generated`, the web into
`apps/web/src/api/generated` with the Axios client `apps/web/src/api/axiosClient.ts`.

```bash
pnpm generate:api   # build the API, write packages/api-contract/openapi.json, regenerate both clients
```

- **Generation:** the turbo task `generate:openapi` of `apps/api` (depends on `build`) runs
  `node dist/src/generate-openapi`. The script creates the Nest application, builds the document with
  the same function as Swagger UI (`buildOpenApiDocument` in `src/config/swagger.ts`) and writes it
  ([NestJS: OpenAPI](https://docs.nestjs.com/openapi/other-features)). The task `generate:api` of
  the apps depends on it (`dependsOn: ["@mm/api#generate:openapi"]`). Neither task is cached; they
  take seconds.
- **No database or Docker:** the application is only created; `app.init()` (and `onModuleInit`,
  where Prisma connects) does not run. The script sets the variables that `validateEnv` requires to
  placeholder values and overrides the local `.env`, so the contract does not depend on your machine.
  Redis points to an unused port, and the ioredis clients connect nowhere.
- **Why from the build:** the `@nestjs/swagger` CLI plugin (`nest-cli.json`) adds the DTO properties
  at compile time; `tsx` would not.
- **Commits:** the contract and each client are separate commits
  (`[BE] chore: regenerate API contract`, `[FE] chore: regenerate <admin|web> API client`), see
  `AGENTS.md`.
- **CI check:** the step "API contract and clients" of the `build` job (when the API, the admin, the
  web or the contract changed) runs `pnpm turbo generate:api` and fails when the committed contract
  or a client differs, new files included.
- **Tests:** the admin form tests import `@mm/api-contract/openapi.json`; the API test
  `update-file-dto.copies.spec.ts` compares `UpdateFileDto` in the contract and in the admin client.

## Knip

[Knip](https://knip.dev) finds unused files, exports and dependencies in all workspaces at once. The
configuration is `knip.jsonc` in the root; its plugins (Nest, Next, Vite, Vitest, Storybook, Prisma,
TanStack Router and others) turn on from the dependencies.

```bash
pnpm turbo run generate --filter=@mm/api   # once: the API imports the generated Prisma client
pnpm knip                              # exit code 0 means no finding
```

- The `knip` script sets placeholder `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL`: Knip loads
  `next.config.ts`, which validates them through `src/env.ts`.
- Fix a finding by deleting the code or the dependency. An export used only in its own file stops
  being an export (delete `export`).
- Exceptions are in `knip.jsonc`, each with a reason: the generated Kubb clients and
  `routeTree.gen.ts`, the shadcn/ui components of the admin (they export every part of the upstream
  component), the Jest entries of the API listed by hand (Knip loads the Jest config from the root,
  where `path.resolve('tsconfig.json')` fails), and dependencies loaded by name (`pino-pretty`,
  `ts-node`, the global types `@types/multer`).
- `pnpm knip --production` reports exports used only by tests; CI does not run it.
- In CI the Knip step does not block (`continue-on-error: true`); its findings are annotations of the
  run.

## E2E tests of the API: so a test can fail

An e2e test (`apps/api/test/`) must fail when the behavior it tests breaks. Follow these rules:

- **A setup request asserts its status** (create, publish, assign, rename), inline with supertest
  `.expect(201)`. Create projects through the shared `test/setup/projects.ts` (`createProject`,
  `setProjectStatus`), which checks the status itself. When a setup fails, the `id` is `undefined`,
  the request goes to `/projects/undefined/...` and returns 400 (`ParseIntPipe`) or 404, so a test
  that expects 400 or 404 passes without the tested behavior.
- **A deletion test checks the starting state first.** Put `toBe(1)` before
  `expect(await prisma.x.count()).toBe(0)`, otherwise the test passes when the row never existed.
- **A 403 test calls an action that the service would do without the guard:** another user's record
  with the same role, not your own account (the service refuses that always). Check the `message`
  and that the data did not change.
- **Public endpoints use the Redis cache.** A test that must read from the database twice clears the
  cache between the requests (`CacheService.delPattern('projects:*')`), otherwise the second answer
  is a copy of the first.
- **Test the order of equal rows on a table whose physical order contradicts the expected one.**
  Rows inserted one after another lie in id order, so a tiebreaker test would pass without the
  tiebreaker. Empty the table (`TRUNCATE`, a new table file without dead rows) and insert rows with
  descending ids.

The e2e database runs in the time zone `Europe/Prague`, so a write of local time instead of UTC
shows up.
