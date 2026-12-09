# Concurrent editing

This page explains how the API and the admin handle several people (and AURORA) editing the same
content: row locks that serialize writes, the record version that rejects a save based on stale
data, the soft edit lock that shows who is editing, and the live refresh of the admin. It is for
developers who change write paths in the API or editors in the admin.

## Concurrent writes of a project or a service

Every write of a project or a service runs in a transaction that first locks the row of the project
or the service (`lockProject` and `lockService` in `apps/api/src/prisma/aggregate-lock.helper.ts`,
`SELECT ... FOR NO KEY UPDATE`). This covers the save of the whole form and the granular endpoints:
tags, translations, media, links, the projects of a service, the status and the deletion. Writes of
one project therefore run one after the other and never mix.

`FOR NO KEY UPDATE` does not conflict with the `FOR KEY SHARE` lock that a foreign key check takes
(PostgreSQL documentation, section 13.3.2), so saving a service that links to a project does not
wait for a save of that project.

A write waits at most 5 seconds for the lock (`lock_timeout`). After that, and on a deadlock, the
API answers `409` and the client can repeat the request; nothing of it was saved.

### Error codes of a save

One function maps database errors of a save (`withSaveErrors` in
`apps/api/src/prisma/save-error.helper.ts`). A `409` body carries a machine-readable `code` next to
`message` (`ApiErrorCode` in `apps/api/src/common/enum/api-error-code.enum.ts`, documented on
`ErrorResponseDto` in Swagger):

| Status | `code`              | Cause                                                                          |
| ------ | ------------------- | ------------------------------------------------------------------------------ |
| `409`  | `SLUG_TAKEN`        | Another live record has the slug.                                              |
| `409`  | `CONCURRENT_CHANGE` | Another unique constraint was violated by an overlapping write.                |
| `409`  | `BUSY`              | Lock timeout, deadlock, serialization failure or an expired transaction.       |
| `409`  | `VERSION_CONFLICT`  | The request carries an older `version`, see [Record version](#record-version). |
| `404`  | None                | A file, tag or project was deleted between the check and the write.            |

The admin decides by `code` (`getSaveFailure` in `apps/admin/src/utils/saveFailure.ts`): only
`SLUG_TAKEN` marks the slug field; any other `409` (also without `code`) asks the user to save
again. `message` is for people only; clients never branch on it.

### Saving a whole form

`POST /projects/save` and `PUT /projects/:id/save` (and the same for services,
`POST /services/save` and `PUT /services/:id/save`) write the whole editable state of the record in
one transaction, or nothing: the fields, the translations, the tags, the links, the full media list
(or the order of the projects of a service) and optionally the status. Rows not listed are removed.
Without `version`, sending the same body again leaves the same state. Cache invalidation and web
revalidation run once after the commit. The granular endpoints stay for AURORA tools and other
clients.

### Role permissions

The permissions of a role are protected the same way. `setPermissions` (deletes and inserts the
whole set), `grantPermission` and `revokePermission` (REST and AURORA tools) first lock the row of
the role (`lockRole`). Without the lock, two concurrent replacements would leave the union of both
sets, and a revoke concurrent with a replacement would miss the row the replacement inserted. The
admin role is refused under the lock.

Permissions are never cached: `AuthGuard` reads them from the database on every request, so a change
applies from the next request. The admin reloads its own `users.me` (which decides what the UI
shows) after it saves the permissions of a role and after an AURORA tool.

## Record version

Projects, services, tags, files and the contact have a `version` column. The detail endpoint and the
answer to a save return it.

**What increases the version.** Every write of the record increases it by 1: a form save, a partial
action (status, move in the order, translations, media, links, tags, projects of a service), moving
to and restoring from the trash, and AURORA tools, including bulk tools (they call the same service
methods). For a project or a service, writes of their parts increase the version of the root. A file
upload, the generation of file variants, and the neighbor rows that only shift during a move do not
increase it.

**How a conflict is detected.** The client sends the `version` it loaded. When the stored version
differs, the API writes nothing and answers `409` with `code: VERSION_CONFLICT` and the stored
version in `currentVersion`. The check and the increase are one statement,
`UPDATE ... SET version = version + 1 ... RETURNING version` (`incrementVersion` in
`apps/api/src/common/concurrency/record-version.ts`), right after the row lock and before the other
writes of the transaction; on a conflict the whole transaction rolls back. Of two concurrent saves
with the same version exactly one passes: in Read Committed, Postgres reads the new version of the
row after waiting for its lock.

- An integer instead of `updatedAt`: timestamps can collide within a millisecond and container
  clocks can differ (Prisma documentation, optimistic concurrency control).
- The version in the body instead of `If-Match` and `412` (RFC 9110, section 13.1.1): the generated
  Kubb clients handle a body field without extra code.

**Optional `version`.** The API accepts requests without `version` everywhere. Such a write is not
checked, only increments the version, and the last write wins. The admin sends `version` with the
forms of the project, the service, the tag and the contact and with the file detail
(`useRecordVersion`), and on a `409` it shows a conflict dialog
(`apps/admin/src/components/common/VersionConflictDialog.tsx`) that can load the current version.
Endpoints without a body (move to trash, restore, `DELETE` of a project translation, medium or tag,
`DELETE` of a service translation) do not accept a version; they only increase it.

During a deploy the old API instance runs for a while; a conflict with its writes is not detected.

**Where the version is not exposed.** The public endpoints (`/public/*`) do not return `version`
(`PublicProjectEntity`, `PublicServiceEntity`, `PublicTagEntity`, `PublicContactEntity`). The admin
`GET /contact` reads the contact directly from the database. Only the public endpoint uses the cache
(`contact:public`); otherwise the admin could read an older version than the stored one and every
save would end in a `409`.

**Lock order.** A file write locks the projects that use the file first, and only then the file
(`incrementVersion` after `assertProjectsEditable`). The bulk file edit of AURORA locks files in id
order. The opposite order could deadlock.

## Edit lock

A soft lock warns that someone else has the record open. It forbids nothing; the record version
still protects against lost data. It covers the records with a version: projects, services, tags,
files and the contact (a single record whose lock has id `0`).

- **Storage:** Redis key `<REDIS_KEY_PREFIX>edit-lock:<entity>:<id>` with the value
  `{ userId, name, since, sessionId }` and a TTL of 90 seconds (`EDIT_LOCK_TTL_SECONDS`). Chrome runs
  the timers of a long hidden tab about once a minute, and the TTL must outlast that. The name and
  the user id are the only personal data and disappear with the TTL. Nothing is written to the
  database.
- **Endpoints** (`apps/api/src/edit-lock/`, permission `<entity>.update`, otherwise `403`):
   - `PUT /edit-locks/:entity/:id` creates or renews the lock of the tab and returns
     `{ heldBy, mine }`. It does not take over another valid lock unless the body has
     `takeOver: true`.
   - `DELETE /edit-locks/:entity/:id` deletes only the lock of the same `sessionId` and user.
   - `GET /edit-locks/:entity/:id` returns who holds the lock.
- **Ownership:** a lock belongs to whoever matches both `sessionId` and `userId`; the client chooses
  `sessionId`, so it is not enough on its own. Writing and deleting are one Lua script each
  (compare-and-set, compare-and-delete, loaded with `defineCommand` and called with `EVALSHA`), so
  two concurrent requests never both get the lock.
- **Heartbeat:** the admin renews the lock every 20 seconds (`apps/admin/src/hooks/useRecordLock.ts`)
  and right after the tab becomes visible again. `sessionId` is a random id of the tab. Another tab
  of the same user does not take over the lock and shows no banner. Closing the tab releases the lock
  on a best-effort basis (`fetch` with `keepalive` on `pagehide`); the browser may not send such a
  cross-origin request with `Authorization`, and the lock then expires after the TTL.
- **AURORA:** a write tool on these records (`editTarget` in `@AiTool`) asks for approval when
  another user is editing the record, and the approval tile names that user. The user's own lock
  needs no approval. An error while reading the lock asks for approval (fail-closed).
- **Redis outage:** the endpoints answer `503`, the admin shows no banner, and the editor keeps
  working without locks. The API does not need the locks to run.
- **Load:** one open editor sends 3 `PUT` requests a minute (the global limit is 60 a minute per
  handler), each one Redis command (`EVAL`).

## Live refresh of the admin

Lists and details in the admin refresh themselves when another user or AURORA changes a record. An
event says only "record X changed" (an invalidation, not data); the admin then reloads the data with
its own permissions (TkDodo, "Using WebSockets with React Query").

- **Event:** `{ entity, id, action, version }` with `action` one of `created`, `updated`, `deleted`,
  `restored`, `moved`; `version` is `null` after a permanent deletion. No record data, names or
  e-mails. The services of projects, services, tags, files and the contact publish it **after the
  commit** (`AdminEventsService.publish` in `apps/api/src/realtime/`, with the version from
  `incrementVersion`), so an admin that reloads on the event sees the change. The e2e test
  `apps/api/test/src/concurrency/version-write-paths.test.ts` requires an event for every route and
  every AI tool that increases the version.
- **Redis pub/sub:** the channel is `<REDIS_KEY_PREFIX>admin-events`. ioredis adds `keyPrefix` only
  to keys; `PUBLISH` and `SUBSCRIBE` have no key, so `AdminEventsService` adds the prefix to the
  channel name itself, and the handler drops messages from other channels. Staging and production on
  one Valkey instance therefore never exchange events. A write publishes on the shared connection.
  Each API instance has **one** subscriber connection (`duplicate()`; a subscribed connection cannot
  send other commands) and passes the events to the clients of that instance, so a client gets an
  event even when another instance did the write.
- **Redis unavailable:** writes still pass; publishing only logs an error, and the clients of the
  same instance still get the event. Others learn about the change on the next refetch
  (`refetchOnWindowFocus`, `staleTime` 30 seconds). When the subscriber reconnects, the instance
  sends its clients `resync`.
- **Endpoint:** `GET /admin/events` (SSE, `text/event-stream`, `@Sse` of NestJS) behind
  `AuthGuard`. The admin uses `fetch` with the `Authorization` header (`EventSource` cannot send it),
  so no token goes into a query string or a log. Events: `change` (only for users with
  `<entity>.read`), `resync`, and `ping` every 25 seconds. `ping` is a named event because the Nest
  `SseStream` cannot send a comment line; it keeps the connection open through idle proxies
  (Railway closes after 5 minutes without data, Cloudflare after 125 seconds).
- **Authorization while open:** every 60 seconds the stream is checked again with the same code as
  every request (`AuthGuard.authenticate`). A deleted or deactivated user, a password change and a
  reactivation end the stream, and permissions are read again. At the `exp` of the access token the
  stream closes and the client reconnects with a new token. On logout the client closes the stream.
- **Limits:** at most 10 open streams per user and instance (`MAX_STREAMS_PER_USER`; a tab holds
  one); the next one gets `429`. Each instance uses one extra Redis connection.
- **Deploy and restart:** on `SIGTERM` the streams end in `onModuleDestroy`; otherwise
  `app.close()` would wait for connections that never end. The client reconnects to the new instance
  with a growing delay (1 to 30 seconds with jitter) and reloads the lists after every reconnect.
- **Admin side:** `apps/admin/src/realtime/adminEvents.ts` runs outside React, one connection per tab
  after login. It closes on logout and is replaced when another user logs in. A connection that
  delivers nothing (not even `ping`) for 60 seconds is closed and opened again; the same happens on
  `online` and when a tab hidden for at least 30 seconds becomes visible. An event invalidates the
  same query keys as AURORA tools: both maps come from `getEntityInvalidationKeys`
  (`apps/admin/src/utils/entityInvalidation.ts`). An open form with unsaved changes is not
  overwritten (`useEntityFormSync`, `useRecordVersion`).
