# Apps

This reference describes the stack, folder structure, code conventions and code patterns of each app in the monorepo (API, admin, web); it is for developers who work inside one of the apps. For the overall architecture see [architecture.md](architecture.md); for setup and procedures see [development.md](development.md).

## Function style and exports

Each application has one function style; never mix styles within one application.

- **`apps/web` (Next.js):** `function` declarations for components, pages, layouts and named module functions; arrow functions for callbacks only.
- **`apps/admin` (Vite + React):** arrow functions (`const Name = () => …`) for components, hooks and module functions. The shadcn components in `src/components/ui/` keep the `function` style of shadcn and are not rewritten.
- **`apps/api` (NestJS):** classes as usual; arrow functions for module-level functions and callbacks.

**Exports.** Named exports everywhere, components included. `export default` only where a framework or tool loads the default export:

- Next.js `page`, `layout`, `route`, `error`, `global-error`, `not-found`, `loading`, `template`, `default`, the metadata files (`manifest`, `robots`, `sitemap`) and `middleware.ts`; next-intl `i18n/request.ts`; the Storybook `meta` of a story.
- Tool files: configs (`*.config.ts/mjs`, `.storybook/main.ts`, `.storybook/preview.tsx`), Jest `test/setup/global-{setup,teardown}.ts`, the Kubb custom client (`src/api/kubbClient.ts`, `src/api/axiosClient.ts`), NestJS `registerAs` configs and the SVGR module declarations (`svgr.d.ts`, `svg.d.ts`).

ESLint enforces named exports with `import/no-default-export`; the files above are its only exceptions (`eslint.config.mjs`). A new exception needs a framework or tool that loads the default export.

**Existing code.** New code follows the style of its application. Do not rewrite existing code only to change its style; fix a file that mixes styles when you touch it.

**Why per application.** Next.js (its docs, shadcn, the Vercel templates) writes `function`, the existing Vite admin and API are arrow-based, and a repository-wide change would be a large diff without any change in behaviour. The function style itself is a convention today; enforcement by an ESLint rule (`func-style` or `react/function-component-definition`) is planned in a separate pull request per application.

---

## API: `apps/api`

NestJS REST API, deployed to Railway.

### Tech stack

| Category        | Technology                                           |
| --------------- | ---------------------------------------------------- |
| Framework       | NestJS 11                                            |
| Language        | TypeScript                                           |
| ORM             | Prisma 7                                             |
| Database        | PostgreSQL (Neon)                                    |
| Validation      | class-validator + class-transformer                  |
| Authentication  | JWT (access and refresh tokens), bcrypt (`bcryptjs`) |
| File storage    | Cloudflare R2 (S3-compatible, `@aws-sdk/client-s3`)  |
| Email           | Resend                                               |
| API docs        | Swagger (`@nestjs/swagger`)                          |
| Background jobs | BullMQ + Redis (Aiven Valkey)                        |
| Build           | tsc (Nest CLI, `nest-cli.json` builder `tsc`)        |
| Tests           | Jest + Supertest + Testcontainers                    |
| Rate limiting   | `@nestjs/throttler`                                  |
| Health check    | `@nestjs/terminus`                                   |
| Logging         | `nestjs-pino` (Pino)                                 |

To run the API with its services locally, see [local backend in Docker](development.md#local-backend-in-docker).

### NestJS conventions

- File naming: `name.type.ts` (e.g. `health.controller.ts`, `prisma.service.ts`, `http-exception.filter.ts`).
- Module structure: `controller`, `service`, `module`, `dto`, `entity`, `enum`.
- **Flat top-level structure:** feature modules live directly under `src/` (e.g. `src/auth/`, `src/health/`, `src/project/`).
- **Infrastructure modules** with their own `*.module.ts` are top level too (e.g. `src/email/`, `src/storage/`, `src/prisma/`).
- **`src/common/`** holds shared primitives only (decorators, dto, enum, filters, guards, sanitize): things that are not NestJS modules.
- Placement rule: has its own `*.module.ts` with DI? Top level under `src/`. Otherwise `src/common/<kind>/`.
- Two `prisma/` folders by design: `apps/api/prisma/` (Prisma CLI artifacts: schema, migrations, seed, generated client) and `apps/api/src/prisma/` (the NestJS `PrismaModule` wrapper).
- The generated Prisma client is written to `apps/api/prisma/generated/` (recommended since Prisma 6, gitignored). The TypeScript `rootDir` is `.` so that the compilation includes it; that is why the API starts with `node apps/api/dist/src/main` (`apps/api/docker-entrypoint.sh`).
- `consistent-type-imports` is off in the dependency injection files (controllers, services, modules, guards, …) and on in DTO, entity and enum files: [tooling.md § Key rules](tooling.md#key-rules).

### E2E tests

**Stack:** Jest + Supertest + Testcontainers.

**How a run works:**

1. `test/setup/global-setup.ts` starts the containers `postgres:16` and `redis:7-alpine` through Testcontainers and sets the test environment variables. The rest of the project (Docker stack, migration check in CI) uses Postgres 17; the older version in the e2e tests is the state of the code, not a deliberate choice.
2. It applies every `migration.sql` to the empty database with `pg`, in folder order, and sets the database time zone to `Europe/Prague`. SQL that writes the connection's local time instead of UTC (a bare `NOW()`) then fails in the tests.
3. `test/setup/init.ts` builds the whole `AppModule` with `@nestjs/testing`:
   - `StorageService` is replaced by `StorageTestService`.
   - The default throttler limit is raised to 10 000 requests per minute. The guard stays on, and the public content reads keep their own limit of 300 from `@Throttle`.
   - Redis is flushed before each test.
4. Suites run one at a time (`pnpm test` passes `--runInBand`, and `jest.config.ts` sets `maxWorkers: 1`), because they share one database and delete its tables before each test. Tests call the endpoints with Supertest and check the responses.
5. `test/setup/global-teardown.ts` stops both containers.

**Requirements:** Docker must be running locally. Run the suite with `pnpm test` in `apps/api`; it sets the Node flags the suite needs (see [Why the API tests run with special Node flags](#why-the-api-tests-run-with-special-node-flags)).

```bash
cd apps/api && pnpm test
```

To run one suite, add its path: `pnpm test test/src/auth`.

**Structure:**

```
apps/api/test/
├── setup/
│   ├── audit.ts             # Waits for an audit entry (written after the response)
│   ├── emails.ts            # Email queue and waiting for sent messages
│   ├── files.ts             # Test JPEG for uploads
│   ├── global-setup.ts      # Postgres and Redis containers, migrations, time zone
│   ├── global-teardown.ts   # Stops the containers
│   ├── init.ts              # NestJS test app, Redis flush before each test
│   ├── locks.ts             # Waits for a blocked advisory lock
│   ├── manual-order.ts      # Shared e2e cases of manual ordering (services, projects, tags)
│   ├── projects.ts          # Creates a project and changes its status through the API
│   ├── sse.ts               # Reads a Server-Sent Events stream (`/admin/events`)
│   ├── tags.ts              # Request bodies and translations of tags
│   └── users.ts             # Test users and sign-in
├── src/                     # *.test.ts suites, one folder per module
└── unit-setup.ts            # Setup of the unit tests (jest.unit.config.ts), not of the e2e suites
```

#### Why the API tests run with special Node flags

`pnpm test` runs `NODE_OPTIONS=--experimental-vm-modules node --no-compilation-cache node_modules/jest/bin/jest.js …`, and `global-setup.ts` refuses to start without both flags.

- **`--experimental-vm-modules`:** the file upload loads the ESM-only package `file-type` through a dynamic import (`src/file/detect-file-type.ts`), which Jest allows only with this flag. Without it every upload fails.
- **`--no-compilation-cache`:** with ESM modules enabled, the V8 compilation cache keeps the modules of every finished suite alive, about 50 MB per suite, and the whole suite outgrows the default 4 GB heap. Related issues: nodejs/node#63186 (vm modules stay in memory; a maintainer attributes it to the compilation cache), nodejs/node#65866 (the `vm` eval cache mixes up script origins; does not happen with `--no-compilation-cache`) and jestjs/jest#14605 (Jest memory leak in ESM mode). Node does not accept this flag in `NODE_OPTIONS`, so the script calls `node … node_modules/jest/bin/jest.js` instead of `jest`.
- **No `pino-pretty` under Jest:** with `NODE_ENV=test` the logger does not use the `pino-pretty` transport (`src/app.module.ts`). Its worker thread is never closed and, through its pipe to `process.stdout`/`stderr`, would keep the modules of every suite that starts the app.

Measured locally with 76 suites on Node 22.14: without these measures the heap after GC grows by about 53 MB per suite; with both it stays between 330 and 590 MB.

---

## Admin: `apps/admin`

React + Vite SPA for content management, deployed to Cloudflare Pages.

### Tech stack

| Category      | Technology                              |
| ------------- | --------------------------------------- |
| Framework     | React 19 + Vite 6                       |
| Language      | TypeScript                              |
| Routing       | TanStack Router (file-based)            |
| Data fetching | TanStack Query 5                        |
| Auth state    | TanStack Query + localStorage           |
| HTTP client   | Axios                                   |
| UI components | shadcn/ui (Radix UI)                    |
| Styling       | Tailwind CSS 4                          |
| Forms         | React Hook Form + @hookform/resolvers   |
| Validation    | Zod                                     |
| UI state      | Zustand                                 |
| i18n          | i18next + react-i18next (CZ/EN)         |
| Rich text     | Tiptap 3 (tables, Markdown)             |
| Icons         | lucide-react                            |
| Build         | Vite + SWC (`@vitejs/plugin-react-swc`) |
| Tests         | Vitest                                  |
| Deploy        | Cloudflare Pages                        |

How authentication works in the admin: [auth-architecture.md](auth-architecture.md).

### Folder structure

```
apps/admin/src/
├── @types/                 # Type declarations (SVGR, Vite env)
├── api/                    # API layer (Query Factory Pattern)
│   ├── endpoints/          # Query keys, queries and mutations per resource
│   ├── generated/          # Kubb output from packages/api-contract; never edit by hand
│   │   ├── clients/        # Plain async functions, one file per endpoint
│   │   ├── models/         # TypeScript types from OpenAPI
│   │   └── schemas/        # Schemas from OpenAPI
│   ├── createMoveMutation.ts # Shared move mutation for manual ordering
│   ├── detailCache.ts      # Removes the cached detail of a deleted record
│   ├── index.ts            # The `api` object that combines all endpoint files
│   ├── kubbClient.ts       # Client of the generated functions (the `api` axios instance)
│   ├── optimisticUpdate.ts # Shared `onMutate`/`onError` of optimistic updates
│   ├── trashKeys.ts        # Query keys of the trash lists
│   └── types.ts            # Types of the endpoint definitions
├── assets/
│   ├── flags/              # SVG flags (cz.svg, en.svg, …)
│   └── icons/              # SVG icons, imported through SVGR
├── components/
│   ├── common/             # Shared app components (DataTable, ReorderHints, dialogs, skeletons)
│   └── ui/                 # shadcn/ui and custom UI components
├── constants/              # App-wide constants (pagination)
├── features/               # Feature slices
│   ├── ai-chat/            # AURORA chat
│   ├── audit/              # Audit log
│   ├── auth/               # auth-query.ts, components, hooks, side-effects, utils, validation
│   ├── contact/            # Contact and the About section (`aboutTitle` heading and text per language)
│   ├── dashboard/
│   ├── editor/             # Tiptap rich text editor (see Content editor below)
│   ├── files/
│   ├── form/               # Shared form components
│   ├── layout/
│   ├── projects/
│   ├── roles/
│   ├── runner-scores/      # Runner game scores
│   ├── services/
│   ├── tags/
│   ├── trash/              # Trash (deleted projects, services, tags and files)
│   └── users/
├── hooks/                  # Global hooks
├── i18n/
│   └── locales/            # CZ/EN translations (cs.json, en.json)
├── realtime/               # Change stream from other admins (SSE `/admin/events`) and cache invalidation
├── routes/                 # TanStack Router file-based routes
│   └── _authenticated/     # Protected routes (behind the auth guard)
├── store/                  # Global UI state (Zustand: list view mode)
├── test/                   # Test helpers (QueryWrapper, fixtures, setup)
└── utils/                  # Pure utility functions
```

### File naming conventions (admin)

- Components: PascalCase files (`TagListPage.tsx`, `LoginForm.tsx`).
- Hooks: camelCase with the `use` prefix (`useAuth.ts`, `useAuthLogin.ts`, `useCreateTag.ts`).
- Utility functions: camelCase (`cn.ts`, `queryClient.ts`).
- Types: camelCase files (`auth.ts`).
- Constants: camelCase files (`colors.ts`).
- Folders: always kebab-case (`auth-query/`, `tag-editor/`).
- No `index.ts` barrel exports.

### Constants and helper functions (admin)

**Scope determines location.**

| Scope                          | Where                                                       |
| ------------------------------ | ----------------------------------------------------------- |
| Single component only          | inline in the component file, above the component           |
| Whole feature                  | `features/<name>/constants.ts`                              |
| App-wide / used in 2+ features | `utils/<domain>.ts` (e.g. `utils/file.ts`, `utils/user.ts`) |

- Extract to `utils/` or `constants.ts` only when used in **2+ places**; otherwise keep it inline.
- Pure utility functions (no React) always go to `utils/`.
- Local render helpers used only inside one component stay in the component file.
- Never create a file just for a single exported constant.

### Content editor (`features/editor/`)

The `content` field of projects and services (and the About text) is edited in Tiptap (`components/TextEditor.tsx`). Additions to the base editor:

- **Headings** only H2 and H3 (`Heading.configure({ levels: [2, 3] })`): the page has its own `<h1>`. The API (`sanitizeRichText`) allows `h1` to `h6`; the restriction is only in the editor.
- **Tables** through `TableKit` from `@tiptap/extension-table`, without column resizing (`resizable: false`). What the API keeps from a table is described in [architecture.md](architecture.md).
- **Images from Files** (`utils/imageContent.ts`) are inserted as `<a href="original" target="_blank"><img src="medium"></a>`: the text shows the `medium` variant and the link leads to the original. The link is left out when the API sanitizer would remove it anyway. An image dragged into the editor lands where the user drops it (`utils/dropPosition.ts`), not at the cursor.
- **Markdown paste** (`extensions/MarkdownPaste.ts`, `utils/markdownPaste.ts`): pasted text that looks like Markdown is converted to formatted content with the official `@tiptap/markdown`; heading levels are mapped to H2 and H3. Plain-text paste (`Cmd/Ctrl+Shift+V`) skips the conversion.
- **HTML view** (`components/HtmlSourceDialog.tsx`): a toolbar button shows the formatted HTML source of the content (`utils/formatHtml.ts`).

### API layer (Query Factory Pattern)

All communication with the API goes through the API layer in `apps/admin/src/api/`. It follows the Query Factory Pattern (TkDodo), extended with an API service layer:

- Each file in `api/endpoints/` defines the query keys of its resource and an object with `queries` and `mutations` (TanStack Query options). `api/index.ts` combines them into the `api` object.
- All cache logic (invalidation, `onSettled`, optimistic updates) lives in the endpoint file, not in components.
- Components never call the generated client functions from `@/api/generated` directly; they use the `api` object. They may import generated types and enums.

```ts
// In a component
const createRole = useMutation(api.roles.mutations.create);
const { data } = useQuery(api.roles.queries.all());

// UI-specific callbacks go to mutate()
deleteRole.mutate({ id }, { onSuccess: () => navigate({ to: '/roles' }) });
```

### Optimistic updates

Mutations whose result is predictable from the input update the cache before the request and restore it when the request fails (`optimisticUpdate` in `api/optimisticUpdate.ts`, or `createMoveMutation`):

| Mutation                                         | Optimistic change                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| `projects.updateStatus`, `services.updateStatus` | Switch `status` in the detail                                               |
| `projects.move`, `services.move`, `tags.move`    | Move the row in the lists ordered by the saved order (`createMoveMutation`) |
| `roles.update`                                   | Replace the name in the role detail                                         |
| `roles.setPermissions`                           | Replace the permissions in the role detail                                  |
| `users.updateName`                               | Replace `firstName` and `lastName` in `me`                                  |

All other mutations are not optimistic. The saves of projects and services (`saveNew`, `saveExisting`), `contact.upsert` and `tags.update` store the record the API returns (with its new `version`); the rest refetch the affected queries when they finish.

---

## Web: `apps/web`

Next.js 15 public website, deployed to Vercel through GitHub Actions (prebuilt deploy).

### Tech stack

| Category    | Technology                                                     |
| ----------- | -------------------------------------------------------------- |
| Framework   | Next.js 15 (App Router)                                        |
| Language    | TypeScript                                                     |
| Rendering   | React Server Components (RSC)                                  |
| API clients | Kubb, generated from `@mm/api-contract`, on Axios              |
| i18n        | next-intl (CZ/EN, locale routing `/cs`, `/en`)                 |
| Styling     | Tailwind CSS 4                                                 |
| Fonts       | Montserrat (the only typeface), self-hosted in `src/app/fonts` |
| Tests       | Vitest                                                         |
| Deploy      | Vercel (through GitHub Actions, prebuilt deploy)               |

### Structure (web)

`apps/web` is feature-based. Next.js leaves project organisation open and recommends one consistent strategy; feature-specific code in `features/<name>/` and app-wide code in top-level folders is the layout described in [bulletproof-react](https://github.com/alan2207/bulletproof-react/blob/master/docs/project-structure.md). **Scope determines location:**

| Scope                                                                                                                                                                                 | Where                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Single file                                                                                                                                                                           | inline in that file, above the component                    |
| One feature (domain code: knows `ProjectEntity`, `/projects`, ...)                                                                                                                    | `features/<name>/{api,components,utils,constants.ts}`       |
| App-wide pure function without UI and without domain knowledge, used by several features or pages (`getTranslation`, `cacheConfig`, site-level `jsonLd`; `cn` comes from `@mm/utils`) | `utils/<name>.ts`                                           |
| Markup or styling shared by several features (a grid, a layout, a Tailwind class string)                                                                                              | a component in `components/layout/` or `components/common/` |

- A helper starts in the file that needs it. A second file in the same feature moves it up to the feature, a second feature moves it to `utils/`.
- Add a subfolder to a feature only when it has content.
- `utils/` holds pure functions only. **Never put styling there**: a Tailwind class string, a `className` constant or a size that two features share is a component in `components/` that renders the markup (`DetailPageGrid`), not an exported constant; that keeps the classes in one place and the component documented in `react-docgen.json`.
- Domain code stays in its feature even when several `app/` routes use it, because routes only compose: the draft preview (paths, token check, credentials) lives in `features/draft-preview/utils/`, not in `utils/`. A file for one exported constant is a sign it belongs inline or in a component.
- `generateMetadata` stays inline in its `page.tsx` (as in the Next.js docs, vercel/commerce, shadcn/ui); extract it only when a second route needs it (`buildProjectsMetadata`).
- JSON-LD data are built by `build*JsonLd` functions outside `page.tsx`, placed by scope: shared by pages in `utils/jsonLd.ts`, domain-specific in `features/<name>/utils/`. The `JsonLd` component only renders the script.
- Team convention (not a framework rule): prefer composing features in `app/` over importing one feature from another. Existing exceptions (`ProjectsPageContent` → `features/contact`, home hero → `features/runner-game`, `features/service/api/getPreviewServices.ts` → `features/draft-preview`) are tolerated; new code follows the convention. Deliberate exception: `features/locale-content` aggregates which page exists in which locale (sitemap, hreflang, `robots`, language switcher), so it reads the data functions and types of other features (`features/contact`, `features/project`); only `app/` imports `locale-content`.
- A route with `generateStaticParams` is statically rendered. Do not export `revalidate = false` (it is the default, i.e. no time-based revalidation of its own). Time-based freshness comes from the TTL of the `unstable_cache` wrappers (`utils/cacheConfig.ts`), immediate freshness from `revalidateTag` (the API calls `/api/revalidate` after mutations).

### API layer (Repository Pattern)

The web fetches data on the server in React Server Components, without TanStack Query. Each feature has data functions in `src/features/<feature>/api/` that wrap a generated client call in `unstable_cache` and React `cache`. The generated clients use Axios, which the Next.js `fetch` cache does not cover, so `unstable_cache` does the caching.

```ts
// src/features/project/api/getProject.ts
export const getProject = cache(async (slug: string, locale: string) =>
   unstable_cache(
      () => nullOnNotFound(projectPublicControllerFindBySlug(slug, { 'Accept-Language': locale })),
      ['project', slug, locale, buildId],
      cacheOptions('projects'),
   )(),
);
```

A page calls the data function: `const project = await getProject(slug, locale);`.

- **Cache key.** The key includes every argument (locale, slug, page) and `buildId` (`VERCEL_GIT_COMMIT_SHA`, `dev` locally), so each deploy has its own cache entries. The locale goes to the API explicitly because a background revalidation has no request to read it from.
- **Options.** `cacheOptions(...tags)` (`src/utils/cacheConfig.ts`) sets one TTL for all data (86400 s in production, 60 s otherwise; a page expires at the lowest TTL it reads) and tags only from `CACHE_TAGS`. A typo in a tag is a type error. `POST /api/revalidate` accepts the same list; a test of the route checks that it matches the tags the API sends (`REVALIDATION_TAGS` in `apps/api/src/revalidation/revalidation.service.ts`).
- **404.** A read where 404 means "does not exist" wraps the client call in `nullOnNotFound` (`src/utils/http.ts`): a 404 is cached as `null`, any other error propagates and is not cached.
- **Draft preview.** A page in draft mode calls the generated client directly with the preview authorization and bypasses the shared cache (for example `fetchProject` in `src/app/[locale]/projects/[slug]/page.tsx`).

### Article rendering

- The content (`content`) is rendered by `RichText` (`src/components/common/rich-text/RichText.tsx`): the HTML sanitized by the API is inserted as received, with the classes `prose prose-lg` from `@tailwindcss/typography` (`@plugin` in `src/app/globals.css`; the `--tw-prose-*` palette is mapped to the web's tokens).
- After hydration every table and image gets a button that opens it full screen (`RichTextZoomDialog`). A plain click on an image opens the dialog too; a click with Cmd, Ctrl, Shift or Alt follows the link to the original.
- Below a project article, `ProjectMedia` (`src/features/project/components/ProjectMedia.tsx`) shows the project's files for the page language (items without a language and items of the page language, ordered by `sortOrder`): images in a 1, 2 or 3 column grid with a full-screen view, other files as a list of links.

### Admin and web compared

|           | Admin (SPA)                  | Web (Next.js RSC)            |
| --------- | ---------------------------- | ---------------------------- |
| Pattern   | Query Factory Pattern        | Repository Pattern           |
| Codegen   | Kubb (plain async functions) | Kubb (plain async functions) |
| Cache     | TanStack Query               | Next.js `unstable_cache`     |
| Rendering | Client-side                  | Server-side                  |
