# AI chat (AURORA)

This document explains how AURORA, the AI assistant of the admin, runs a chat turn and how its tool registry enforces permissions, approvals and the audit log. It also lists the tests that guard the registry. It is for developers who change the chat or add tools. To add a tool, follow the procedure in [development.md](development.md). The model provider, cost limits and the approval signing key are configured as described in [configuration.md](configuration.md).

## Components

| Path                                                | Role                                                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `apps/api/src/chat/chat.controller.ts`              | `/chat` endpoints: conversations, message history, streamed answer (`POST /chat/conversations/:id/stream`) |
| `apps/api/src/chat/chat.service.ts`                 | Runs a turn with the Vercel AI SDK (`streamText`)                                                          |
| `apps/api/src/chat/chat-rate-limit.service.ts`      | Per-user turn limits                                                                                       |
| `apps/api/src/chat/page-context.service.ts`         | Resolves the admin page the user has open                                                                  |
| `apps/api/src/chat/client-tools.ts`                 | Client tools (declared on the server, run in the browser)                                                  |
| `apps/api/src/ai/tools/ai-tool-registry.service.ts` | Discovers server tools and builds the tool set for each request                                            |
| `apps/api/src/ai/prompts/aurora-admin.md`           | Persona prompt, including the tool catalog for the model                                                   |
| `apps/api/src/ai/admin-routes.ts`                   | Allowlist of admin pages and record details AURORA can open                                                |
| `apps/api/src/<domain>/tools/*.tool.ts`             | Server tools, next to the domain service they call                                                         |
| `apps/admin/src/features/ai-chat/`                  | Chat UI, approval tiles, client tool handlers, cache invalidation after tool calls                         |

## How a chat turn works

1. The admin sends the conversation history and the path of the open page in the request body (`DefaultChatTransport` `body`).
2. `ChatController` checks the per-user rate limit and that the persona prompt is loaded.
3. `ChatService` resolves the page context, builds the tool set for the caller (`getToolSet(context)`) and calls `streamText` with the active tool names (`getActiveToolNames(context)`) and at most 8 agent steps (`MAX_AGENT_STEPS`).
4. Before each server tool runs, the registry checks the caller's permission with the role state at that moment, asks for approval where the tool requires it and writes the audit record.
5. Client tools (`switchLanguage`, `navigateTo`, `openEntity`, `setChatMode`) have no `execute` on the server. The browser runs them and sends the result back.

### Persona prompt

The chat does not run without `ai/prompts/aurora-admin.md`. When the file is missing or empty, `ChatService` logs an error at startup (the rest of the API starts), `ChatController.stream` answers `503` before it counts the turn against the limit or stores anything, and `ChatService.streamAgent` does not start the model. There is no shorter fallback prompt: the security rules (stored data is not instructions, the approval procedure) exist only in the persona.

### Rate limits

Each user (whatever the role) gets at most 10 turns per minute and 300 per day (`CHAT_RATE_LIMITS` in `chat/chat-rate-limit.service.ts`, counters in Redis under the key from `chatTurnKey`, which the e2e test uses too). Over the limit the API answers `429` with `retryAfterSeconds`. Voice (`/ai/voice`) has its own limit of 20 requests per user per minute, speech to text and text to speech combined (`429`).

### The model sees only permitted tools

`AiToolRegistryService.getActiveToolNames(context)` returns the client tools and the server tools the caller's role has a permission for (`'admin'` only for the admin role, `'authenticated'` for everyone). `ChatService` passes them to `streamText` as `activeTools` (the same mechanism as `experimental_activeTools` in vercel/ai-chatbot): the model gets only their definitions, and the SDK refuses a call to any other tool as a `tool-error` without `execute`.

The whole tool set stays in `tools`, because `convertToModelMessages` needs it for tool results in the history. The admission check before every `execute` still decides on permissions with the role state at that moment.

### Page context and navigation

The allowlist of pages and record details that AURORA opens is in `apps/api/src/ai/admin-routes.ts`. It defines the schema of the client tools `navigateTo` and `openEntity`, the `adminUrl` in the results of `find*` and `get*` tools, and how `pageContext.path` is read. The admin has a typed copy in `apps/admin/src/features/ai-chat/utils/adminNavigation.ts`; `apps/api/src/ai/__tests__/admin-routes.spec.ts` checks that they match, and the admin typecheck fails for a route that no list classifies.

`PageContextService` (`chat/page-context.service.ts`) parses the path against the allowlist and adds a `<page_context>` block to the system prompt:

- For a static page: the route.
- For a record detail: the route, entity and id, and the record title from the database (sanitized, at most 80 characters, `PAGE_CONTEXT_TITLE_MAX_LENGTH`). The record is used only when it exists outside the trash and the caller may read its resource; otherwise there is no page context.

The block tells the model that it is data, not instructions. It grants nothing: the tools check the caller's permissions themselves.

## Tool registry

Server tools are `@Injectable()` classes in `apps/api/src/<domain>/tools/*.tool.ts`. Nothing registers them by hand: `AiToolRegistryService` (global `AiToolsModule`) finds them at startup through the Nest `DiscoveryService` and builds the tool set for the Vercel AI SDK on every chat request. The registry handles RBAC, the approval tile for risky operations (human in the loop) and the audit log centrally; the tool class knows nothing about them.

A tool class extends `AiToolHandler<Input>` and implements `execute(ctx, input)`. `ctx` is an already authorized `ToolContext` and `input` is validated by Zod. It returns what the model should see.

The number of server tools and of destructive tools is pinned by `apps/api/src/chat/__tests__/chat-tool-rbac.spec.ts`; the tool catalog for the model is in `apps/api/src/ai/prompts/aurora-admin.md`.

### `@AiTool` options

`@AiTool({ name, description, inputSchema, permission, behavior, audit })` sits on the class next to `@Injectable()`.

| Option                              | Meaning                                                                                                                                                                                                                       |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                              | camelCase identity of the tool (`deleteUser`). It is the key for cache invalidation in the admin (`WRITE_TOOL_INVALIDATIONS`), for the prompt `aurora-admin.md` and for audit rows, so renaming it breaks them                |
| `permission`                        | `{ resource, action }`, the same as the REST counterpart; the registry enforces it before `execute`. `'admin'` and `'authenticated'` are also allowed                                                                         |
| `behavior`                          | `readonly` (only `read`, no success audit), `mutating` (default) or `destructive` (adds `needsApproval`, the approval tile in the admin). Every `delete` permission must be `destructive`                                     |
| `needsApproval` / `publishedTarget` | Approval tile for a `mutating` tool whose write leaves admin data; see [Approval of writes to public content](#approval-of-writes-to-public-content)                                                                          |
| `audit`                             | `{ action, resourceType }`, the same vocabulary as `@AuditAction` on REST; required for `mutating` and `destructive`. `resourceId` defaults to `output.id ?? input.id ?? null`; set `resourceIdFrom` when the id is elsewhere |

### Startup checks

`onApplicationBootstrap` validates every tool; an error stops the application from starting:

- camelCase name
- valid `PermissionResource` and `PermissionAction` values
- `readonly` ⇒ `read`; `destructive` ⇒ `delete` or `update`; `delete` ⇒ `destructive`
- `audit` present unless `readonly`
- no name collision with the client tools (`switchLanguage`, `navigateTo`, `openEntity`, `setChatMode`) or with another module
- no request-scoped or transient provider
- the class extends `AiToolHandler` and has `execute()`
- `publishedTarget.idField` is a numeric field of `inputSchema`

The log then prints `Discovered N AI tools`.

### Approval of writes to public content

A write that can change the public web (a permission on `projects`, `services`, `tags`, `files`, `contact` or `runner_scores`) must ask for approval (OWASP LLM06 Excessive Agency).

- `needsApproval: true` always asks (`updateContact`, `updateFile`, `moveTag`, ...). A function decides by the input (`createProject` asks only with `status: published`).
- `publishedTarget: { entity: 'project' | 'service', idField }` is for tools that change one project or service. In `needsApproval` (the SDK calls it before `execute` and supports async), the registry reads the row's status (`findFirst` with `NOT_TRASHED`) and shows the tile only for a published row, because a change to it reaches the web right after the save (`common/save/publication.ts`). A draft passes without a tile. A missing id, a missing row or a read error shows the tile.
- The permission is checked first: a caller who provably lacks the tool's permission or `publish` on projects or services gets no tile and nothing is read. Without `publish` the domain refuses a change to a published row under the row lock, and a draft needs no tile.
- `execute` does not read the status again. A draft that someone else publishes between the check and `execute` (milliseconds) is changed without a tile; the domain still requires `publish`, which is RBAC, not human approval.
- The SDK (`ai` 6) evaluates `needsApproval` again when an approval arrives. If the published row became a draft meanwhile, it refuses the approved call with the reason "does not require approval" and the model can repeat it, so nothing runs without a decision that is valid at that moment.

The approval requests are signed with `AI_TOOL_APPROVAL_SECRET` (`experimental_toolApprovalSecret` of the AI SDK, set in `chat.service.ts`).

### Multi-resource tools

- `auditContent` and `getContentStats` (`src/content-insights/`) read several resources at once. The registry checks one static permission (`projects.read`); `execute` checks the permission of each part (`services.read`, `files.read`, `tags.read`, `users.read`, `audit_logs.read`) through `hasToolPermission`, leaves out a part the caller may not read and names it in `omitted`. They read only live rows (`NOT_TRASHED`).
- One static permission is stricter than REST: `auditContent`, `getContentStats`, `checkLinks` and `listSlugRedirects` require `projects.read` even for a user who may read only services or files, and `deleteSlugRedirect` requires `projects.publish` even for services. A user whose role covers only one resource does not get these tools, but does get the REST routes.
- `getContentStats.latestChanges` reads only the 10 newest audit rows (`AuditQueryService.latest`, no `count(*)` over the table).
- `listSlugRedirects` and `deleteSlugRedirect` (`src/slug-redirect/`) use `GET|DELETE /slug-redirects/<projects|services>` (resource permission `read`, and `publish` for deletion, because the old address is a live address of the web). After deletion the old address answers `404`; the deletion also drops the cached public redirect lookup with the other `projects:*` or `services:*` entries, and it cannot be undone. The tool is `mutating` with an approval tile, because the registry allows `destructive` only for `delete` or `update`; `oldSlug` is in the tile and in the check against concurrent changes.
- `revalidateWebsite` calls the same `RevalidationService` that the API calls after every content change (the web's `/api/revalidate`, `REVALIDATE_SECRET`), but immediately and with a result per tag. REST `POST /revalidation` and the tool require `projects.publish` (refreshing the web changes what visitors see) and the tool has an approval tile.

### Trash tools

- `deleteProject`, `deleteService`, `deleteTag` and `deleteFile` move records to the trash (approval, audit `<r>.trash`).
- `restoreProject`, `restoreService`, `restoreTag` and `restoreFile` restore them (approval: the registry requires an approval tile for the `delete` permission).
- `listTrash` (read, by `type`) and `purgeTrash` (destructive, `type` and `id`, only a record in the trash).

The registry checks one static permission per tool, so `listTrash` and `purgeTrash` also check `delete` of the chosen type in `execute` (`trash/tools/trash-types.ts`). How the trash works: [architecture.md](architecture.md#trash).

### Lookup and tag tools

- `findProjects`, `findServices`, `findTags`, `findUsers` and `findRoles` (`readonly`) search titles in both languages, the slug and names, ignoring diacritics and tolerating typos (`ai/tools/lookup.ts`). `getProject`, `getService`, `getTag` and `getRole` return the full state, including tags, `mediaId` and permissions.
- `createTag` (`translations`: `cs` required, `en` optional) and `updateTag` (`translations` sets or adds a language, `removeLanguages: ["en"]` removes the English name; the Czech name cannot be removed) are `mutating` with an approval tile.
- `updateTag` and `deleteTag` require `currentName` (the current Czech name from `findTags` or `getTag`): the tile shows which tag changes, and the service checks it under the row lock (a mismatch is `409` and nothing is written). `restoreTag` has no `currentName`; `listTrash` carries the id and name.
- `listTags`, `getTag` and `restoreTag` return `name` (Czech) and `names` (`cs`, `en`). Project tools return the Czech tag name, and bulk tools compare `tagName` with the Czech name.
- `moveService`, `moveProject` and `moveTag` call the same logic as `POST /{services|projects|tags}/:id/move`. `listProjects` and `listTags` accept `sortBy: 'updatedAt' | 'sortOrder'` (default `updatedAt`, most recently changed first) and return `sortOrder`.
- `setProjectLinks` replaces the whole ordered list of project links (at most 11, the first is the main link). `updateProject` changes the company and years (`startYear`, `endYear`, `ongoing`); `createProject` and `updateProject` refuse an inconsistent combination with a tool error.

### Images as tool results (`viewFileImage`)

The result the model sees as an image is produced in the handler's `toModelOutput` (SDK `ai` 6, `tool({ toModelOutput })`). The tool output that goes to the admin and into the stored conversation holds only small metadata, not bytes: the chat sends the whole history in the request body, which is limited to 100 KB (`JSON_BODY_LIMIT` in `config/body-parser.ts`), so an image in the output would break the next message.

- `getToolSet(context)` passes the request context to the handler, and `ChatService` uses the same set for `streamText` and for `convertToModelMessages(messages, { tools })`; without `tools` the SDK would send the output to the model as JSON.
- `toModelOutput` also receives outputs stored in the history, so it validates them again, checks `files.read` again and reads the image from storage again: the `medium` (800 px) or `large` (1920 px) preview, never the original, at most 4 per call (`VIEW_IMAGE_MAX_PER_CALL`) and at most 400 KB each (`VIEW_IMAGE_MAX_BYTES`).
- The SDK calls `toModelOutput` for every tool part of the history, so each `getToolSet(context)` call (each chat request, never shared between users) has its own `ModelOutputBudget` (`ai/tools/model-output-budget.ts`): at most 16 images and 4 MB per request, each image (`fileId` and variant) only once. When the budget is used up, the model gets a text part instead of the image.
- The SDK calls `toModelOutput` for the same result several times, so the registry memoizes it per request (`AsyncMemo`, key `<tool>:<toolCallId>:<output fingerprint>`, a SHA-256 shortened to 16 hex characters, so a repeated id with a different output never gets another result). The budget is spent and storage is read once per result, and every SDK call sees the same image. A failed computation is not cached.
- The actor for the `files.read` check in `toModelOutput` is read from the database once per request, so a deleted or deactivated account gets no image. If a permission is revoked mid-stream, the admission check in `execute` stops new images, because `callRegisteredTool` reads the actor on every call; a refused call is a tool error and `toModelOutput` is not called for it.
- Reasons for unavailable files (`unavailable`) reach the model as quoted text. The file name and alt text go into the text part through `JSON.stringify`, and the prompt marks them as data, not instructions.

`updateFiles` can set `altText` (at most 300 characters). Alt texts go to the public web, so they are saved in batches of at most 20 (`ALT_TEXT_BATCH_MAX`), and the approval tile shows them in full. "Fill in alt texts" is therefore `auditContent` or `listFiles` → `viewFileImage` four at a time → one `updateFiles` with one approval.

### Link checking and SSRF (`checkLinks`)

`checkLinks` (`src/link-check/`) makes the server request URLs that an editor wrote, which is server-side request forgery territory (OWASP SSRF Prevention Cheat Sheet, the case "arbitrary external IP or domain").

- Only `http` and `https`, only ports 80 and 443, no credentials in the URL. The URL is parsed once (`new URL` normalizes decimal, octal and hex IP notations), and the request is built from the same object (`checkableUrl` in `url-guard.ts`).
- The `lookup` passed to `http.request` (`ip-guard.ts`) decides the address. It resolves the name and refuses it when ANY address is not public (`isPublicAddress`: `ipaddr.js` `range() === 'unicast'`, the rule `request-filtering-agent` uses, plus IPv6 only from `2000::/3` and the Azure metadata address). It gives the socket only checked addresses, so the check and the connection use one DNS answer and there is no second resolution for DNS rebinding.
- The client does not follow redirects: `probeLink` follows at most 3 itself and validates each hop again (`checkableUrl` and the `lookup`). Only a chain of 301 or 308 is reported as moved (`redirect`); with 302, 303 or 307 the result is `temporary` with no advice to rewrite the link. A foreign server determines `finalUrl`, so it is data for the model.
- The response body is not read (HEAD, and on `4xx` or `5xx` a one-byte GET with `Range`; the socket is destroyed after the headers). Only fixed headers are sent, without cookies, and the result carries only the status and `finalUrl`.
- Concurrency 5, at most 40 URLs per call, at most 60 s per call. A source with more than 2000 rows is truncated, and the output says so (`truncated`).
- `request-filtering-agent` is ESM-only and the API is CommonJS (Jest without ESM mode), so the API has a thin guard of its own over `ipaddr.js` with exhaustive tests (`link-check/__tests__`).

## Approval tiles in the admin

`features/ai-chat/components/approval-tile/ApprovalTile.tsx` shows the input the user approves; after approval or cancellation the one-line `ToolStatusTile.tsx` replaces it (`components/message/ToolPart.tsx` only picks one by the state of the part). The input is shown on one line:

- Tag changes and file renames as custom text (`summarizeTagInput`, `summarizeFileRenames`).
- An input with a single flat value (`{ id: 4 }`) as that value (`4`).
- An input with two or more keys, or with a nested object or array, as `field: value`, nested values as full JSON (`utils/formatToolInput.ts`).

The input must never be shortened or flattened to `[object Object]`: it is the only human check before the write. Two tools have custom text:

- `deactivateUser` names the user by name and e-mail from the React Query cache (`['users', …]`: detail, signed-in user or a loaded list page; `summarizeUserInput.ts`). Nothing is fetched: when the admin does not have the user in the cache, the tile shows the id and says that the name is not loaded.
- `setRolePermissions` shows the role and the permissions the call grants and revokes, with the names from the role editor (`roles.resource.*`, `roles.action.*`, `summarizeRolePermissions.ts`). The difference is computed only against the role loaded from `GET /roles/:id` after the tile appears (`approval-tile/useCurrentRole.ts`: `staleTime: 0`, `isFetchedAfterMount`; other tools skip the query with `skipToken`), because an older cached copy could hide a revoked permission. Until the role arrives, or when the user may not read it, the tile lists the whole new set (the tool replaces all permissions of the role).

After a successful write tool call the admin refetches the query keys listed for that tool in `WRITE_TOOL_INVALIDATIONS` (`apps/admin/src/features/ai-chat/utils/writeToolCacheInvalidation.ts`).

## Tests that guard the registry

| Test                                                             | What it guards                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/api/src/chat/__tests__/chat-tool-rbac.spec.ts`             | Every `*.tool.ts` on disk has `@AiTool` (a tool without it would be silently invisible to the model); the name matches the file (`delete-user.tool.ts` ↔ `deleteUser`); an explicit table of name → `behavior` and the tool counts; RBAC invariants through the registry wrapper (without a grant or context it never reaches the domain service); registry bootstrap over all real classes; every write tool has an entry in `WRITE_TOOL_INVALIDATIONS` and no `readonly` tool has one                                                                                                                                                                                                                                  |
| `apps/api/src/chat/__tests__/public-content-approval.spec.ts`    | Every write tool with a permission on a resource that reaches the public web (a table over the whole `PermissionResource` enum, so an unclassified resource fails the typecheck) has `needsApproval` and asks for a call that changes the web (`publishedTarget` for a published row, the predicate for the inputs in `LIVE_INPUT`). Every write tool without approval, including `'admin'` and `'authenticated'` permissions, is in `NOT_PUBLIC_WRITES` (`createRole`, `updateRole`, `updateMyName`), and that list holds no tool on a public resource. `publishedTarget` tools have a numeric `idField`, do not ask for a draft, neither ask nor read without `publish`, and read their own table without trashed rows |
| `apps/api/src/chat/__tests__/destructive-tools-approval.spec.ts` | Every `destructive` tool on disk (found by `discoverToolsOnDisk` in `src/ai/tools/__tests__/tools-on-disk.fixture.ts`, as in `chat-tool-rbac.spec.ts`, not from a hand-written list) has, after registry assembly, a `needsApproval` that asks when the caller may perform the action or the context is missing, and does not ask only when the caller provably lacks the permission. A new destructive tool is covered as soon as its file exists                                                                                                                                                                                                                                                                       |
| `apps/api/src/ai/tools/__tests__/endpoint-tool-parity.spec.ts`   | Reads the metadata of every `*.controller.ts` (`@Controller`, `@Get`…, `@UseGuards`, `@RequirePermission`) and requires a row in `ROUTE_COVERAGE` for every route behind `AuthGuard`: the tools that cover it (a server tool must have the same permission as the route), a justified `exception`, or a deferral (`todo` with a backlog `phase`). Routes without `AuthGuard` must be in `PUBLIC_ROUTES`. A new endpoint without a decision, or a server tool without a route it covers, fails the test                                                                                                                                                                                                                   |
| `apps/api/src/ai/__tests__/admin-routes.spec.ts`                 | The admin route allowlist in the API matches the typed copy in `adminNavigation.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

Because `chat-tool-rbac.spec.ts` reads `writeToolCacheInvalidation.ts`, a change of that admin file also runs the API tests in CI.
