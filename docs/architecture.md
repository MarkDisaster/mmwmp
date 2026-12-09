# Architecture

This document explains how the parts of the monorepo work together: hosting, the data model, the API modules and the cross-cutting rules (ordering, trash, preview, permissions, limits, errors, background jobs). It is for developers who change the API or need to understand why it behaves as it does. Per-app structure is in [apps.md](apps.md), procedures are in [development.md](development.md) and the AI assistant is in [ai-chat.md](ai-chat.md).

## Architecture decisions

The reasons behind the main choices (class-validator, Prisma, Resend, Cloudflare R2, Turborepo, RBAC in the database, native PostgreSQL enums, BullMQ, trash instead of hard delete) are recorded as architecture decision records (private). This document describes how the resulting system works.

The stack relies on open standards (PostgreSQL, the Redis protocol, the S3 API), so each hosted service can be replaced by another provider of the same protocol.

## Hosting

| App           | Provider         | Used for                                     |
| ------------- | ---------------- | -------------------------------------------- |
| API (backend) | Railway          | NestJS API container built from `Dockerfile` |
| Admin (SPA)   | Cloudflare Pages | Static build of `apps/admin`                 |
| Web (SSR)     | Vercel           | Next.js app `apps/web`                       |
| Database      | Neon             | PostgreSQL 17                                |
| Redis         | Aiven Valkey     | BullMQ jobs, cache, rate limits, live events |
| File storage  | Cloudflare R2    | Uploaded files and image variants            |
| E-mail        | Resend           | Invitation and password reset e-mails        |

How CI deploys the apps is in [ci.md](ci.md).

### API container and health check

The root `Dockerfile` builds the API image for Railway and for the local Docker stack. The image contains production dependencies only (`pnpm deploy --prod`, including the Prisma CLI for migrations), runs as the `node` user and sets `NODE_ENV=production`. The `docker.yml` workflow builds, starts and scans the image on pull requests to `main` that change files of the image, so a broken image blocks the merge, not the deploy.

`apps/api/docker-entrypoint.sh` applies the migrations (`prisma migrate deploy`) before it starts the application. `GET /health` (`@nestjs/terminus`, no token) checks the database connection and returns `200`, or `503` when the database is down. The repository has no `railway.toml`; the health check path of the Railway service is set in the Railway service settings. The root path `/` has no endpoint.

### Local Docker stack

`docker-compose.yml` replaces the shared services with local equivalents that speak the same protocols (PostgreSQL, Redis, an S3 mock, the same API image), so you can run the backend without access to shared data. How to start it and its limits: [Local backend in Docker](development.md#local-backend-in-docker).

## Data model

`apps/api/prisma/schema.prisma` defines 25 models and 8 enums:

- **RBAC:** `Role`, `RolePermission`
- **Users:** `User`, `Auth`, `RefreshToken`
- **Projects:** `Project`, `ProjectTranslation`, `ProjectMedia`, `ProjectLink`, `ProjectTag`
- **Services:** `Service`, `ServiceTranslation`, `ServiceProject`
- **Slug redirects:** `SlugRedirect` (a former public slug of a project or service; no foreign key, `target_id` is the record id)
- **Tags:** `Tag`, `TagTranslation`
- **Files:** `File`, `FileVariant`
- **Contact:** `Contact`, `ContactTranslation` (`aboutTitle` is the editable heading of the About section, `description` its text; AURORA reads them with `getContact` and changes them with `updateContact`)
- **Runner game:** `RunnerScore`
- **AI chat and audit:** `Conversation`, `Message`, `AiInteraction`, `AuditLog`
- **Enums** (native PostgreSQL): `entity_status`, `language`, `file_processing_status`, `file_variant_type`, `permission_action`, `permission_resource`, `slug_redirect_resource`, `audit_actor_type`

The ERD is in [erd.dbml](erd.dbml) (dbdiagram.io). Its types, defaults, enums, indexes, CHECK constraints and delete rules match the database built from the migrations.

### Project metadata

A project has `company`, `start_year`, `end_year` and `ongoing` ("still running"). They give three states:

- Start year only: the web shows one year.
- Start and end year: the web shows a range.
- Start year and `ongoing`: the web shows a range up to the current year, which it computes itself.

The API answers `400` when `ongoing: true` comes without a start year or with an end year. It checks the resulting state, so for `PATCH` it merges the request with the stored values: to give a running project an end year, send `ongoing: false` in the same request. An omitted `ongoing` keeps the stored value; a new project gets `false`. The CHECK constraint `projects_year_range_check` allows an end year only with a start year and not before it. Prisma does not model it; it exists only in the migration.

The project's role is translated (`project_translations.role`). A project has up to 11 links in `project_links` (`MAX_PROJECT_LINKS`); the first link (`sort_order` 0) is the main link of the project. `PUT /projects/:id/links` replaces the whole list.

## API modules

| Module               | Prefix                  | Description                                                                                                                                               |
| -------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth                 | `/auth`                 | Login, refresh, logout, forgot and reset password                                                                                                         |
| Users                | `/users`                | CRUD, invitations, profile (`/users/me`), avatar, password change, role change, account deactivation and reactivation                                     |
| Roles                | `/roles`                | Role CRUD, permission settings                                                                                                                            |
| Projects             | `/projects`             | CRUD, translations (including AI-generated translation), media, tags (including media and tag order), links, manual order (`move`), status, preview URL   |
| Public projects      | `/public/projects`      | Published list, detail by slug (drafts too in preview), `GET /public/projects/redirect/:slug` (current slug of a renamed project)                         |
| Services             | `/services`             | CRUD, translations (including AI-generated translation), assigned projects, manual order (`move`), status, preview URL                                    |
| Public services      | `/public/services`      | List and detail by slug (drafts too in preview), `GET /public/services/redirect/:slug` (current slug of a renamed service)                                |
| Tags                 | `/tags`                 | CRUD with translated names (`cs` required, `en` optional), global manual order (`move`), trash; a tag has no status and no publishing                     |
| Public tags          | `/public/tags`          | All tags outside the trash in manual order, with translations `{ language, name }`                                                                        |
| Files                | `/files`                | Upload (multipart), metadata, variants                                                                                                                    |
| Contact info         | `/contact`              | Contact details and the About translations, `aboutTitle` (heading) and `description` (text) per language (singleton upsert)                               |
| Public contact       | `/public/contact`       | Contact for the web; the About heading is `translations[].aboutTitle` (`null` means the web uses its default heading)                                     |
| Chat (AURORA)        | `/chat`                 | Conversations, message history, streamed answer                                                                                                           |
| AI voice             | `/ai/voice`             | Speech to text (`transcribe`) and text to speech (`synthesize`)                                                                                           |
| AI observability     | `/ai/observability`     | Summary and list of model calls (tokens, latency, errors)                                                                                                 |
| Audit log            | `/audit/logs`           | List of audit records                                                                                                                                     |
| Runner scores        | `/runner-scores`        | Admin: list scores, hide or show, delete                                                                                                                  |
| Public runner scores | `/public/runner-scores` | Leaderboard (`top`), score rank (`rank`), run start (`runs`), score submission                                                                            |
| Slug redirects       | `/slug-redirects`       | Admin: list former slugs of projects and services (`GET /slug-redirects/projects` and `/services`) and delete them (`publish` permission of the resource) |
| Edit locks           | `/edit-locks`           | Record edit lock (`PUT`, `GET` and `DELETE /edit-locks/:entity/:id`): who is editing the record, renewed by a heartbeat                                   |
| Admin events         | `/admin`                | `GET /admin/events`: stream of changes made by other admins and AURORA (Server-Sent Events: `change`, `resync`, `ping`)                                   |
| Revalidation         | `/revalidation`         | `POST /revalidation`: immediate refresh of the public web cache by tag (`projects.publish` permission)                                                    |
| Health               | `/health`               | Health check (database connection), used as the deployment health check                                                                                   |

Record versions (`409 VERSION_CONFLICT`), edit locks and the live refresh of admin data are explained in [concurrency.md](concurrency.md).

## Manual ordering

`services`, `projects` and `tags` have a `sort_order` column (lower comes first). No DTO accepts it; only a move changes it.

### Move endpoints

`POST /services/:id/move`, `POST /projects/:id/move` and `POST /tags/:id/move` take `{ targetId, position: 'before' | 'after' }` (`common/dto/move-item.dto.ts`) and place the record directly before or after the target.

- They require the `update` permission of the resource and write the audit actions `service.move`, `project.move` and `tag.move`.
- They answer `204`; `400` for an invalid body, a missing target or a target equal to the moved record; `404` when the moved record does not exist.
- `@ApiMoveEndpoint('<entity>')` (`common/decorators/api-move-endpoint.decorator.ts`) builds the Swagger documentation of these responses and accepts only `service`, `project` and `tag`. The route, audit, permission and `@HttpCode(204)` stay on the controller method itself: the Swagger CLI plugin reads `@HttpCode` from the source code and would document `201` for a composed decorator.

### How a move is written

The logic is shared in `apps/api/src/common/sort/ordered-table.ts`:

- A move runs in a transaction under `pg_advisory_xact_lock(hashtext('<table>.sort_order'))`, for example `services.sort_order`. Concurrent moves therefore run one after another, and each sees the order the previous one left.
- It reads the whole order (`ORDER BY sort_order, id`) and computes the new positions as indexes, which also repairs ties and gaps in older data.
- One `UPDATE ... FROM (VALUES ...)` writes only the rows whose position changed and sets their `updated_at` (UTC).
- The moved row gets a new `version` (with an optional check of the `version` from the request, see [concurrency.md](concurrency.md)); rows that only shift do not.
- The transaction has a 15 s timeout (`INTERACTIVE_TRANSACTION_OPTIONS` in `prisma/transaction.helper.ts`) because it can wait for the lock.
- A new record goes to the end (`createAtEnd`): under the same lock it gets `MAX(sort_order) + 1`, so two records created at the same time never share a position.

### Sorting lists

Without `sortBy`, admin and public lists are sorted by `sortOrder` and then by `id`. Each list has an allowlist of `sortBy` values (`buildOrderBy` in `apps/api/src/prisma/pagination.helper.ts`). The API ignores an unknown value, including inherited object keys such as `constructor` that `Object.hasOwn` rejects, and sorts by `sortOrder` instead of answering `500`. The admin must therefore offer sorting only by allowlisted columns:

- Services: the route takes the sortable columns from `SERVICE_SORT_FIELDS` (`apps/admin/src/features/services/constants.ts`). `ServiceTable.test.tsx` checks that they match the `ServiceTable` columns, and `service-sort-fields.copies.spec.ts` checks that they match `SERVICE_ORDER_BY` in the API.
- Projects: the allowlist is inline in `ProjectService.findAll`, and the admin route has its own list; no test compares them.

The tag order is global. The order of tags inside one project (`project_tags.sort_order`, `PUT /projects/:id/tags/sort`) is independent of it.

### Reordering in the admin

The admin moves rows by drag and drop in `DataTable` and project cards in the card view (`components/common/SortableCardGrid.tsx`). Both share the rules, the handles and the sent move through `useListReorder`, `getDropMove` and `useReorderAccessibility`.

- Handles are active only in a list shown in the stored order (not sorted by another column; search or a status filter only hides rows), with more than one row, and they wait while a move is in progress (`hooks/useListReorder.ts`).
- A row moves only within the displayed page. `components/common/ReorderHints.tsx` explains why the handles are off or that the move applies to the page.
- The shared mutation `api/createMoveMutation.ts` moves the row in the loaded lists at once, restores them on an error and refetches them when the move completes.

## Trash

Projects, services, tags and files are not deleted at once: `DELETE /<resource>/:id` moves the record to the trash (`deleted_at`, `deleted_by_id`). Users (deactivation instead), roles (they have users), contact (a single record) and runner scores (hide and delete) have no trash.

### Trash permissions

Listing the trash, restoring and permanent deletion all require the `delete` permission of the resource: whoever may delete a record may bring it back. Files are the exception: moving a file to the trash or restoring it requires `files.delete` and, like any change of a file, `projects.publish` when the file is shown by a published project.

### Trash endpoints

The same endpoints exist for `projects`, `services`, `tags` and `files`:

| Endpoint                    | What it does                                                                                                                                                                                                                                          | Audit                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `DELETE /<r>/:id`           | Moves the record to the trash, `204`. The record disappears from lists, counts, public endpoints, preview, AI search and from links (service, tag, project)                                                                                           | `<r>.trash`             |
| `GET /<r>/trash`            | Paginated (`page`, `limit`, `search`, `sortBy` = `deletedAt` \| `title`), most recently deleted first: `id`, `title`, `originalSlug`, `deletedAt`, `deletedBy`, `daysLeft`                                                                            |                         |
| `POST /<r>/:id/restore`     | Restores the record: a project or service **as a draft** (restoring never publishes), a tag without status, at the end of the manual order, with its original slug. `409` when the slug is taken meanwhile; `404` when the record is not in the trash | `<r>.restore`           |
| `DELETE /<r>/:id/permanent` | Deletes a trashed record for good (`404` for a live record, move it to the trash first). A project with its translations, tags, links and media; a file with its row, variants and then the objects in R2. `409` for a file still used by a project   | `<r>.deletePermanently` |

### What a move to the trash does

- `deleted_at` and (for projects, services and tags) `original_slug` are set and cleared together (CHECK `*_trash_check`).
- A project or service always returns to draft when it moves to the trash. The trash never holds a published record, so even a mistake in a filter cannot leak published content. A tag has no status; only the trash decides whether it is visible.
- **Slug and uniqueness.** `slug` stays `UNIQUE` across all rows. A trashed row gets `<slug>--trashed-<id>`: a valid slug cannot contain `--` (`SLUG_REGEX`), so it never collides with a live record, and the `id` separates trashed records from each other. The original value returns on restore, or the restore answers `409`.
- A tag slug must therefore match `SLUG_REGEX` too (`400` otherwise). `TagService` enforces this for every caller (REST and the AI tools `createTag` and `updateTag`, which do not use the DTO), and on update only for a slug that changes, so a tag with an older non-conforming slug can still be saved unchanged.
- The check that a slug is free is not atomic with the write, so creating, updating, trashing and restoring a tag run in `withSaveErrors` (`TAG_SAVE_ERRORS`): a concurrent write of the same slug (P2002) is `409` "Tag with this slug already exists", not `500`.
- A tag name is a translation and is not unique, so it is not renamed in the trash (the trash list shows the Czech name). Files have no unique column.

### Relations stay

`project_tags` (trashed tag), `service_projects` (trashed project), translations, media and `thumbnail_id` (trashed file) are kept, so a restore brings everything back. Reads hide them with `NOT_TRASHED` in the relation `where`, for example `tags: { where: { tag: NOT_TRASHED } }`, `media: { where: { file: NOT_TRASHED } }` and `projects: { where: { project: NOT_TRASHED } }`.

A full replacement (`assignTags`, `assignProjects`, an editor save) deletes only relations to live records, so a hidden relation survives. The admin sees a trashed file of a project (`thumbnail.deletedAt`, `media[].file.deletedAt`) and shows a warning; the public DTO leaves it out (thumbnail `null`, the medium is missing).

### Trashed files and storage

The objects of a file (variants included) stay in R2 at their public CDN address until permanent deletion, at the latest when the retention period ends. The trash hides a file only from the library and the web, not from storage. To remove it at once, use `DELETE /files/:id/permanent` (admin: Delete permanently).

Permanent deletion of a file runs in a transaction under a row lock and only while the file is in the trash (a concurrent restore cancels it); the R2 objects are deleted after the commit. `projects.thumbnail_id` has `ON DELETE SET NULL` in the database, so a file that is a thumbnail or medium of a project (live or trashed) is refused with `409` before deletion, and the purge job skips it.

### Row locks

The aggregate row lock (`lockProject`, `lockService`, `lockTag`) finds only live rows, so a write to a trashed record answers `404`; restore and permanent deletion look for trashed rows. A restore takes the order lock before the row lock, like `moveInTable` and `createAtEnd`. A move to the trash changes `slug`, a column with a unique index, and takes `FOR UPDATE`, so a service save that references the project waits for it.

### Trash filter

The shared `NOT_TRASHED`, `IN_TRASH` and `trashedSlug` live in `common/trash/trash.ts`, not in a Prisma client extension:

- `PrismaService` extends `PrismaClient` and is injected everywhere, including transaction clients, while `$extends` returns a new object.
- An extension `query` sees only top-level operations, not nested `include` or `findUnique` (prisma/prisma#3398), and those are where leaks happen.

The safety net is `common/trash/__tests__/trash-filter.spec.ts`: it fails when a read of `project`, `service`, `tag` or `file` (or raw SQL on their tables) has no filter (`NOT_TRASHED`, `IN_TRASH`, `deletedAt`, `deleted_at`) and no `// trash-ok: <reason>` comment. The e2e tests in `test/src/trash` cover nested reads.

### Automatic purge

The BullMQ job `trash-purge` (`src/trash/`) runs daily at 04:15 UTC and permanently deletes records that have been in the trash longer than `TRASH_RETENTION_DAYS` (default 30). One code path handles all four types through `findExpiredTrashIds` and the `removePermanently` method of each service.

- It deletes at most 500 records of each type per run, oldest first; the rest waits for the next day and the log warns.
- Each record is deleted in its own transaction under its own lock, so a record restored meanwhile is skipped.
- A file still used by a project stays in the trash, and the log lists it as skipped.
- Each deleted record gets the audit action `<type>.purge` with `actorType: system`.

`TRASH_PURGE_ENABLED=false` turns the job off. Both variables are described in [configuration.md](configuration.md).

### Trash in AURORA and the admin

AURORA moves records to the trash and restores them through the same services; the tools are listed in [ai-chat.md](ai-chat.md#trash-tools).

The admin page `/trash` ("Koš", a menu item with the `Trash2` icon after the content items) is visible with any of `projects.delete`, `services.delete`, `tags.delete` or `files.delete`. It has a tab for each type the user may delete (Projects, Services, Tags, Files) and one table: name, deleted at, deleted by, days left, Restore, Delete permanently.

## Tag translations

A tag name is a translation, like the title of a project or service: the table `tag_translations` has `tag_id` (`ON DELETE CASCADE`), `language` and `name`, with `UNIQUE (tag_id, language)`. `tags.slug` is the language-independent identity of the tag and is unique, the way WordPress, Polylang and WPML translate a term name and keep the slug as its identity. `color` and `sort_order` stay on the tag.

Every tag has a `cs` name; `en` is optional, and the web falls back to `cs` without it (`getTagName`). A name is not unique: two tags can have the same name, and the slug tells them apart.

- **Write.** `CreateTagDto.translations` requires `cs` (non-empty, at most 100 characters, each language once). `UpdateTagDto.translations` is the complete set: a language that is missing or has an empty name is removed (English can be removed, `cs` cannot); without `translations` the names stay unchanged. The write runs in one transaction under the tag row lock.
- **Read.** `TagEntity.translations` is `[{ language, name }]` with `cs` first. Tags in public and admin project payloads carry the same shape (`PUBLIC_TAG_SELECT`, `include`).
- **Search and sort.** `search` looks in the slug and in the names of both languages. Sorting by name (`sortBy=name`, `title` in the trash) uses the Czech name with Czech collation. Prisma cannot sort by a column of a to-many relation and the name is not denormalized onto the tag, so the API sorts the (few) matching tags in the application and slices the page from them.

## Draft preview

`GET /projects/:id/preview-url` and `GET /services/:id/preview-url` (optional `?locale=`, default `cs`) return `${WEB_URL}/api/draft?token=<token>`.

- `PreviewService` (`apps/api/src/preview/`) signs the token with `PREVIEW_URL_SIGNING_KEY`: `base64url(JSON {resource, id, slug, locale, exp}).base64url(HMAC-SHA256)`, valid for 5 minutes (`PREVIEW_TOKEN_TTL_SECONDS`). The admin requests a new link on every click (`usePreviewUrl`), so the short lifetime does not matter.
- The route `apps/web/src/app/api/draft/route.ts` verifies the token (`apps/web/src/features/draft-preview/utils/previewToken.ts`, `timingSafeEqual`, `exp` check), enables Next.js draft mode and redirects by the signed content, not by free URL parameters.

Where it redirects:

- `resource=projects` → `/{locale}/projects/{slug}`. The detail page loads the project through `GET /public/projects/:slug` with `Authorization: Bearer <PREVIEW_API_TOKEN>`, so it gets drafts too.
- `resource=services` → `/{locale}/about#{slug}`. A service has no page of its own; it is a card on the About page (anchor `id` = slug). In draft mode the About page loads services through `GET /public/services` with `Bearer <PREVIEW_API_TOKEN>`; the API then returns drafts too and bypasses the Redis cache. The page shows a preview bar.
- An invalid, foreign-signed or expired token → `401`; an unknown `locale` → the default language of the web. `/api/draft/disable` turns draft mode off.

`PREVIEW_URL_SIGNING_KEY` and `PREVIEW_API_TOKEN` are two different values, both set on the API and on the web. Neither appears in the URL: a link from browser history, a log or a forwarded message opens nothing after five minutes and never grants access to drafts in the API. The legacy `PREVIEW_SECRET` (one value for both, sent in the link as `?secret=&slug=&type=&locale=`) works only as a fallback; see [configuration.md](configuration.md).

On the API, the `@PreviewMode()` decorator (`common/decorators/preview-mode.decorator.ts`) reads the token. Only `GET /public/projects/:slug`, `GET /public/services` and `GET /public/services/:slug` honor preview; the project list is always published-only.

## Roles and permissions (RBAC)

Roles live in the database. Each role has a set of permissions, each a pair of resource and action.

- **Resources:** `projects`, `services`, `tags`, `files`, `users`, `roles`, `contact`, `audit_logs`, `runner_scores`
- **Actions:** `read`, `create`, `update`, `delete`, `publish`

The `admin` role (`isAdmin = true`) has full access and bypasses every permission check. All other roles are configurable in the admin. `AuthGuard` reads the permissions from the database on every request, so a change of a role or its permissions applies at once. AI tools have the same permissions as REST and call the same services, so all rules below apply to them too.

Sessions, tokens and account deactivation are explained in [auth-architecture.md](auth-architecture.md).

### Privilege escalation rules

The rules live in one place, `apps/api/src/role/role-privilege.ts`, and the services enforce them for REST and AI tools alike. The caller's state is read from the database at the moment of the change. A violation answers `403` and changes nothing. The rules follow Kubernetes RBAC privilege escalation prevention (you may create or update a role only with permissions you have), Keycloak (map only roles you have), GitHub (an owner does not change their own role) and Strapi (permission ceiling, last super admin).

The permission catalog, the resource and action pairs a role can be granted, is in `apps/api/src/role/permission-catalog.ts`; the role matrix in the admin shows the same table. The service refuses a pair outside the catalog (`400`, REST and AI tools), so no permission that checks nothing is stored (for example `publish` for a tag or file, which have no status). The e2e test `test/src/role/permission-catalog.test.ts` compares the catalog with the permissions that REST routes (`@RequirePermission`) and AI tools declare at runtime; checks written directly in services (`hasPermission`) are covered only by code review.

"Within the caller's permissions" means that the caller has every permission of the role (an admin has all of them).

| Action                                                                                                                                     | Rule                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Set, add or remove role permissions (`PUT /roles/:id/permissions`, AI `setRolePermissions`, `grantRolePermission`, `revokeRolePermission`) | Not your own role; only a role within your permissions; the new set only from permissions you have. The admin role is immutable (`400`)         |
| Rename or delete a role                                                                                                                    | Not your own role; only a role within your permissions; not a system role (`400`). A new role records its author (`createdById`)                |
| Assign a role to a user (`POST /users`, invitation, `PATCH /users/:id` with `roleId`, `PATCH /users/:id/role`)                             | Only a role within your permissions; never the admin role (`400`)                                                                               |
| Update, delete, deactivate or reactivate a user, resend an invitation                                                                      | Not yourself (your own account only through `/users/me/*`, `403`); not an admin user (`400`); only a user whose role is within your permissions |
| Change another user's e-mail                                                                                                               | Admin only (whoever sets the e-mail can take over the account through "forgot password"); the change ends that user's sessions                  |
| Set another user's password                                                                                                                | Nobody, not even an admin (`PATCH /users/:id` has no `password` field; ASVS 5.0 V6.4.6). Users reset their own password                         |

Users are deactivated, not deleted (`PATCH /users/:id/deactivate`, `users.update`): the account stays for the audit log and authorship, cannot sign in, and its sessions end at once. `DELETE /users/:id` refuses an account with content or audit records (`409`).

The last admin cannot be removed: an admin user cannot be deleted, changed or given another role, and the admin role cannot be assigned to anyone or changed. The admin role therefore always has the users it got from the seed.

### Published content

A published project or service is on the web, so **every change to it requires the `publish` permission** of the resource, like a status change (as with WordPress `edit_published_posts` and the Strapi `publish` action). A draft stays editable with `update`.

- The rule is in `common/save/publication.ts`: `assertEditAllowed` (edit), `assertSaveAllowed` (a whole editor save: edit and status change) and `assertStatusChangeAllowed` (status). It is evaluated under the row lock against the status read there (`editProject`, `editService`), so a concurrent publish cannot bypass it.
- It applies to the editor save (`PUT /:id/save`), `PATCH /:id`, translations, media, links, project tags and their order, the projects of a service, and the manual order (`POST /:id/move` of a published record). Moving a draft between published records does not change their relative order, so the rule lets it through. AI tools call the same services, so the rule applies to them too.
- The response is `403` with the message `Changing published content requires the publish permission`. The admin shows a Czech message for it and opens the editor of a published record read-only.
- Deleting a project, service or tag requires `delete` and does not depend on `publish`: deletion is a separate permission that a role gets explicitly.
- **Tags are outside this rule.** A tag has no status and no publishing (plain CRUD, like a WordPress taxonomy); the `tags` permissions are `read`, `create`, `update` and `delete`, and its translations change with `update`. A tag outside the trash is on the web; the only way to hide it is the trash.

### Public endpoints

`/public/*` returns only what is on the web: all tags outside the trash (project counts include only published projects), the tags of a project outside the trash, and only the published projects of a service (in preview, draft projects too).

Public responses carry no author (`createdById`). Files use the public shape `PublicFileEntity` (id, `displayName`, `altText`, type, dimensions, language, variants with `publicUrl`) without `storagePath`, the original name, the author or the processing status (OWASP API3). Projects have their own schema, `PublicProjectEntity`.

Admin endpoints send a file as `FileEntity` with the `publicUrl` of the file (the URL of the `original` variant, or the object at `storagePath` for a file without it) and of each variant. A single function, `toFileWithUrls` (`apps/api/src/file/file-public-urls.ts`), maps it for the file endpoints and for files nested in a project (`thumbnail` and `media[].file` in `GET /projects`, `GET /projects/:id` and the save responses).

## SEO fields and slug redirects

- **File alt text:** `files.alt_text` describes the image in the file's language (at most 300 characters, trimmed; an empty string is stored as `null`). It changes through `PATCH /files/:id` (`UpdateFileDto.altText`) and the AURORA tool `updateFile`, under the same rule as other file metadata (a file of a published project requires `projects.publish`). It is public in `PublicFileEntity.altText` (thumbnail and project media). `displayName` stays an internal name.
- **Plain-text description:** the `description` of a project and service is plain text; `content` is rich text. `description` goes through `sanitizePlainText`, which strips tags and keeps an ampersand as `&`, because the web prints it as text (`sanitizeRichText` would encode it as `&amp;`).
- **Service meta title and description:** `service_translations.meta_title` and `meta_description` are the same columns with the same validation as in project translations (no length limit in the API; the editor checks the length). They are written by the form save (`POST /services/save`, `PUT /services/:id/save`; a field that is missing or empty in a translation is cleared), by `POST /services/:id/translations/:language` (an omitted field stays, an empty one is stored as `null`) and by the tool `upsertServiceTranslation`.

### Slug redirects

The table `slug_redirects` has `resource` (`project` | `service`), `old_slug`, `target_id` and `created_at`, unique on `(resource, old_slug)`.

- When the slug of a **published** project or service changes by any path (form save, `PATCH /projects/:id`, `PATCH /services/:id`, tools), a redirect from the old slug is written in the same transaction under the row lock (`common/slug-redirect/slug-redirect.ts`). Renaming a draft writes nothing, because it was never public.
- A row points to the record `id`, not to the new slug, so another rename creates no chain: all older slugs lead to the current one.
- Returning to a former slug deletes the redirect from it. A new record whose slug is in a redirect deletes that redirect too. Deleting a record deletes its redirects (no foreign key; the table serves both resources).
- `GET /public/projects/redirect/:slug` and `GET /public/services/redirect/:slug` (no authentication, global throttler like the other public GETs) return `{ slug }` of the current **published** record, otherwise `404`. The web calls them after a `404` of a detail page and answers `308`.
- The answer is cached for 5 minutes (only found slugs) under the cache prefix of `project.service.ts` or `service.service.ts`. Every write drops it together with the other `projects:*` and `services:*` entries, including the deletion of a redirect (`DELETE /slug-redirects/:resource/:id`). The e2e test does not build the cache key by hand: it fills and checks the cache through the public endpoint.

## Rich text (`content`)

The `content` of projects and services and the `description` of contact translations go through `sanitizeRichText` (`common/sanitize/sanitize-rich-text.ts`, library `sanitize-html`) on every write. The web renders the stored HTML and cleans nothing more.

- **Allowed tags:** `p`, `br`, `strong`, `em`, `u`, `s`, `h1`–`h6`, `blockquote`, `ul`, `ol`, `li`, `a`, `img`, `code`, `pre` and tables (`table`, `thead`, `tbody`, `tfoot`, `tr`, `th`, `td`, `colgroup`, `col`). Any other tag is removed; tables have no `<caption>`. The admin editor offers only H2 and H3 headings (the page has its own `<h1>`); the sanitizer keeps `h1`–`h6`.
- **Attributes:** `a` (`href`, `title`, `target`, `rel`), `img` (`src`, `alt`, `title`, `width`, `height`), `th` and `td` (`colspan`, `rowspan`), `col` (`span`). A link always gets `rel="noopener noreferrer"` (it overrides any other `rel`), and `target` passes only as `_blank`.
- **URL schemes:** `http`, `https`, `mailto`, `tel`; `img src` may also use `data:` (an image embedded in the text).
- **Tables:** `colspan` and `rowspan` accept only an integer of 1 to 4 digits without a leading zero; `colspan` is capped at 1000 (the HTML limit), any other value is dropped and the cell spans one. A table needs a header (`<thead>` with `<th>`) and a `<tbody>`; AURORA gets the same hint (`RICH_TEXT_HTML_HINT`).

The `description` of projects and services is plain text instead (`sanitizePlainText`, see [SEO fields and slug redirects](#seo-fields-and-slug-redirects)). The editor and the rendering on the web: [apps.md](apps.md).

## Limits

### Upload size

Every upload sets multer `limits` (`config/upload-limits.ts`): files 10 MB, avatar 5 MB, a recording for speech to text 25 MB, one file per request. Multer stops reading a larger file, and the API answers `413`.

### Upload type

The bytes decide the type of an uploaded file, not the client.

- `DetectedFileTypePipe` (`file/pipes/`, after `ParseFilePipe` with the size limit) detects the type with `file-type` (`fileTypeFromBuffer`, `file/detect-file-type.ts`; the package is ESM-only and loads through `load-esm`, as in Nest). It refuses (`400`) a file without a detected type or with a type outside the allowlist (`file/allowed-file-types.ts`).
- The rest of the upload uses only the detected type (`detectedMimeType`): whether it is an image, the stored `Content-Type`, the key extension and `mimeType` in the database. The type the client claims is neither checked nor used. A false claim therefore changes nothing (a JPEG sent as `application/pdf` or `text/html` is stored as `image/jpeg`), and a strict check of the claim would refuse real files (browsers on Windows send `application/x-zip-compressed` for ZIP, and an empty type for `.7z` and `.rar` without a registered program).
- SVG, `text/plain` and `.doc` are not on the allowlist: `file-type` cannot find them in the bytes, and SVG runs scripts. `file-type` detects animated PNG as `image/apng`, which is not on the allowlist, so it is refused. The Office types (`.docx`, `.xlsx`, `.pptx`) are listed in full because their subtype contains a dot.
- The admin does not check the file type; the API decides. `getFileError` checks only the size and, for image-only fields, the `image/` prefix (a hint in the form). A `400` from the API shows in the upload dialog as an unsupported type (`invalidType`).

### Images

`sharp` reads every image, and the stored type is the one it found (`image/jpeg|png|webp|gif`).

- The header is read without a limit, and an image over 50 Mpx (`MAX_INPUT_PIXELS`) is refused before it is decoded. Decoding has the limit `SHARP_INPUT`: the default `sharp` limit is about 268 Mpx, and a few kilobytes of PNG could decode to about 1 GB in the API process.
- The avatar has the same limit (`user.service.ts`). Its type (`image/jpeg|png|apng|webp|gif`) is read from the file signature (`FileTypeValidator` in the controller's `ParseFilePipe`, not from the type the client sends), so another format (TIFF, SVG, HEIF) never reaches `sharp` and is `400`.
- `failOn` stays at its default `'warning'`, the strictest level: it refuses even a file for which the decoder only warns.
- An unreadable, damaged or too large image is `400`. `StorageService` throws the domain error `InvalidImageError` because it also runs in the worker; `FileService` turns it into `400`.

### EXIF and metadata

The public original is re-encoded at upload so that its metadata (GPS location, device, time) is removed:

- JPEG with the orientation applied (`.rotate()`), quality 92 and the color profile kept (otherwise a Display P3 photo would be converted to sRGB).
- PNG losslessly: the same pixels, the color profile and 16 bits per channel kept, `compressionLevel: 9` with adaptive filtering (with the defaults a palette PNG would grow several times). `eXIf`, `tEXt`, `iTXt` and XMP are removed.
- WebP and GIF are stored as uploaded, metadata included. Lossless re-encoding of a lossy WebP would make the file several times larger, lossy re-encoding would lower the quality, and re-encoding a GIF would drop the animation.

Re-encoding happens only at upload. Originals stored in R2 before the re-encoding existed keep their metadata, and no job re-encodes stored originals. The variants (thumbnail, medium, large) are generated one at a time and with `.rotate()`, so a portrait photo from a phone is not left rotated. The S3 client has timeouts (connection 5 s, request 60 s).

### AI chat and voice

Each user (whatever the role) gets at most 10 chat turns per minute and 300 per day, then `429` with `retryAfterSeconds`. Voice has its own limit of 20 requests per minute (`429`). Details: [ai-chat.md](ai-chat.md#rate-limits).

## Error handling and logging

`GlobalExceptionFilter` (`common/filters/http-exception.filter.ts`) answers every error.

- It replaces Nest's filter, which is the only place that logs unexpected errors, so it logs every `5xx` response itself (method, route pattern, status, stack).
- It logs the route pattern (`/users/invitations/:token/accept`), not the URL, so no token in the path and no query value end up in the log. `main.ts` passes the logs to pino through `app.useLogger(app.get(Logger))`; otherwise `bufferLogs` would print them to Nest's default logger.
- `http-errors` errors (`413` from the body parser, invalid JSON) keep their `4xx` status instead of `500`. Client `4xx` errors are not logged.

`5xx` responses and finally failed BullMQ jobs are reported to Sentry; without `SENTRY_DSN` nothing is sent. Every processor extends `ReportingWorkerHost` (`common/sentry/reporting-worker-host.ts`), whose `@OnWorkerEvent('failed')` handler reports a job that will not be retried (`common/sentry/report-failed-job.ts`). The filter calls `captureException` itself, for `5xx` only. What is reported, why `@SentryExceptionCaptured()` is not used, privacy and settings, also for the web and the admin: [sentry.md](sentry.md).

## AI chat (AURORA)

The admin's AI assistant runs in the `chat` and `ai` modules. Its tools are Nest classes discovered at startup, and a central registry enforces permissions, approval of risky writes and the audit log for every tool. See [ai-chat.md](ai-chat.md).

## Background jobs (BullMQ)

Background jobs run on BullMQ with a Redis backend (Aiven Valkey). BullMQ (ioredis) needs a TCP connection, not a REST API. `REDIS_URL` is described in [configuration.md](configuration.md).

Workers use a longer `drainDelay` (60 s) and `stalledInterval` (2 min) from `queue/queue.constants.ts` (`IDLE_WORKER_OPTIONS`), so they do not poll Redis needlessly while the queues are empty. A new job wakes a worker at once; only the recovery of a stalled job is slower. On shutdown the workers close before the HTTP server, the database pool and Redis, so a running job finishes including its database writes (`queue/worker-shutdown.service.ts`; connection and timeout settings are in [configuration.md](configuration.md)).

`queue/queue.module.ts` sets the default job options of every queue: `removeOnComplete: 100` and `removeOnFail: 50`.

### E-mail queue

The `email` queue sends invitation and password reset e-mails through Resend. Sending goes through the queue, so a slow Resend API never blocks the HTTP request. Jobs have 3 attempts with exponential backoff (2 s, 4 s, 8 s).

The worker (`email/email.processor.ts`) handles three jobs:

- `password-reset` (`{ userId }`) and `invitation` (`{ userId, invitedAt }`) carry no address and no link. The worker reads the address and signs the link when it sends the e-mail. It skips an invitation that a newer one replaced (different `invitedAt`) and an e-mail to a deleted or deactivated user.
- `send` carries a ready message `{ to, subject, body }` (`email/email.types.ts`).

The producers enqueue only `send`: `AuthService.forgotPassword` (`auth/auth.service.ts`) and `UserInvitationService.queueInvitation` (`user/user-invitation.service.ts`) build the message and call `emailQueue.send(message)`. Redis and Bull Board therefore hold the recipient address and a valid reset or invitation link for every e-mail job, including the last 100 completed jobs. `TODO` comments at both call sites and at `EMAIL_JOB_SEND` mark the next steps: the producers switch to `sendPasswordReset` and `sendInvitation`, and later the worker stops handling `send`.

- An unknown job fails (BullMQ retries it) instead of completing without an e-mail.
- Resend does not throw on an API error; it resolves with `{ data: null, error }`. `EmailService.sendEmail` throws that error; otherwise the job would succeed, BullMQ would not retry it and the e-mail would be lost silently.
- The log names only the job id and name, never the recipient.

### File thumbnail queue

After an image upload, a `file-thumbnail` job downloads the original from R2, generates the `sharp` variants (thumbnail, medium, large as WebP) and stores them. `File.processingStatus` (`PENDING`, `PROCESSING`, `READY`, `FAILED`) tracks the state, and the admin polls until all files are `READY`. Jobs have 3 attempts with exponential backoff and are idempotent (running one on a `READY` file does nothing).

### Daily cleanup jobs

Each cleanup queue has one `upsertJobScheduler` shared by all API instances (times in UTC):

| Queue                   | Time  | What it does                                                                                                           |
| ----------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------- |
| `runner-score-cleanup`  | 03:30 | Deletes runner game scores after their retention ([runner-game.md](runner-game.md))                                    |
| `trash-purge`           | 04:15 | Permanently deletes records from the trash ([Automatic purge](#automatic-purge))                                       |
| `refresh-token-cleanup` | 04:45 | Deletes expired refresh tokens. A revoked token that has not expired stays, because presenting it again detects misuse |

### Key files

| File                                                  | Role                                                                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/queue/queue.module.ts`                  | Global `BullModule.forRootAsync` (shared Redis connection, default job options); `@Global()`, so feature modules register queues without re-importing it |
| `apps/api/src/queue/queue.constants.ts`               | `IDLE_WORKER_OPTIONS` (`drainDelay`, `stalledInterval`)                                                                                                  |
| `apps/api/src/queue/bull-board-auth.middleware.ts`    | JWT authentication of the Bull Board UI (admin role only)                                                                                                |
| `apps/api/src/common/sentry/reporting-worker-host.ts` | Base class of every processor; reports finally failed jobs to Sentry                                                                                     |
| `apps/api/src/email/email.queue.ts`                   | Producer (`send`, `sendPasswordReset(userId)`, `sendInvitation(userId, invitedAt)`)                                                                      |
| `apps/api/src/email/email.processor.ts`               | Consumer (`@Processor('email')`; `AuthService` or `UserInvitationService` builds the message, `EmailService.sendEmail` sends it)                         |
| `apps/api/src/email/email-worker.module.ts`           | E-mail worker module, separate from `EmailModule`, which the auth and user modules import (otherwise the modules would form a cycle)                     |
| `apps/api/src/file/file-thumbnail.queue.ts`           | Producer (`FileThumbnailQueue.process(fileId)`)                                                                                                          |
| `apps/api/src/file/file-thumbnail.processor.ts`       | Consumer (`@Processor('file-thumbnail')`: R2 download, `sharp`, database update)                                                                         |

To add a queue, follow the procedure in [development.md](development.md).

### Bull Board

The Bull Board UI at `/queues` requires a JWT in `Authorization: Bearer <token>` and the admin role: `401` without a valid token, `403` for a signed-in user without the admin role, `5xx` when the database is down. The same functions as in `AuthGuard` verify the token (`verifyAccessToken` and `extractBearerToken` in `auth/access-token.ts`), so the session rules live in one place.

The middleware is passed through the `middleware` option of `BullBoardModule.forRootAsync`. The library applies it in the same `consumer.apply()` call before the dashboard router, so the order does not depend on the order in which modules register. The e2e test `test/src/queue/bull-board.test.ts` guards this.
