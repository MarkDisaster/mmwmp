# Configuration

This reference lists the environment variables and runtime settings of the API, the web and the
admin, with their defaults, allowed values and effects. It is for developers and for whoever sets
the variables on Railway, Vercel and GitHub.

The API validates its environment at start in `apps/api/src/config/env/validate.ts`; an invalid or
missing required value stops the start with a list of problems. An empty string counts as unset for
the optional variables. The example files are `apps/api/.env.example`, `apps/web/.env.example` and
`apps/admin/.env.example`. The local Docker stack sets its own values in `docker-compose.yml`
([development.md](development.md#local-backend-in-docker)).

## API variables at a glance

| Variable                                            | Required                               | Default           | Section                                                                  |
| --------------------------------------------------- | -------------------------------------- | ----------------- | ------------------------------------------------------------------------ |
| `NODE_ENV`                                          | No                                     | `development`     | [Environment and runtime mode](#environment-and-runtime-mode)            |
| `APP_ENV`                                           | Yes                                    | None              | [Environment and runtime mode](#environment-and-runtime-mode)            |
| `PORT`                                              | No                                     | `3000`            | [Environment and runtime mode](#environment-and-runtime-mode)            |
| `CORS_ORIGINS`                                      | No                                     | Empty             | [Environment and runtime mode](#environment-and-runtime-mode)            |
| `ADMIN_URL`, `WEB_URL`                              | Yes                                    | None              | [Environment and runtime mode](#environment-and-runtime-mode)            |
| `JWT_SECRET`, `JWT_REFRESH_SECRET`                  | Yes                                    | None              | [Authentication secrets](#authentication-secrets)                        |
| `JWT_EXPIRATION`, `JWT_REFRESH_EXPIRATION`          | No                                     | `3600`, `604800`  | [Authentication secrets](#authentication-secrets)                        |
| `REVALIDATE_SECRET`                                 | Yes                                    | None              | [Authentication secrets](#authentication-secrets)                        |
| `DATABASE_URL`                                      | Yes                                    | None              | [Database connection URLs](#database-connection-urls)                    |
| `DATABASE_URL_UNPOOLED`                             | No                                     | `DATABASE_URL`    | [Database connection URLs](#database-connection-urls)                    |
| `DATABASE_POOL_MAX`                                 | No                                     | `10`              | [Connections, timeouts and shutdown](#connections-timeouts-and-shutdown) |
| `REDIS_URL`                                         | Yes                                    | None              | [Redis](#redis)                                                          |
| `REDIS_KEY_PREFIX`                                  | No                                     | None              | [Redis key prefix](#redis-key-prefix)                                    |
| `REDIS_COMMAND_TIMEOUT_MS`                          | No                                     | `1000`            | [Connections, timeouts and shutdown](#connections-timeouts-and-shutdown) |
| `R2_*`                                              | Yes, except `R2_FORCE_PATH_STYLE`      | None              | [File storage (R2)](#file-storage-r2)                                    |
| `RESEND_API_KEY`, `EMAIL_FROM`                      | Yes                                    | None              | [E-mail](#e-mail)                                                        |
| `PREVIEW_URL_SIGNING_KEY`, `PREVIEW_API_TOKEN`      | Yes, unless `PREVIEW_SECRET` is set    | None              | [Draft preview keys](#draft-preview-keys)                                |
| `PREVIEW_SECRET`                                    | No (deprecated)                        | None              | [Draft preview keys](#draft-preview-keys)                                |
| `SWAGGER_ENABLED`                                   | No                                     | Off in production | [Swagger](#swagger)                                                      |
| `SWAGGER_USERNAME`, `SWAGGER_PASSWORD`              | No (both or neither)                   | None              | [Swagger](#swagger)                                                      |
| `LLM_PROVIDER`                                      | No                                     | `google`          | [AURORA model provider](#aurora-model-provider)                          |
| `GOOGLE_GENERATIVE_AI_API_KEY`, `ANTHROPIC_API_KEY` | In production, for the chosen provider | None              | [AURORA model provider](#aurora-model-provider)                          |
| `OPENAI_API_KEY`                                    | No                                     | None              | [AURORA model provider](#aurora-model-provider)                          |
| `AI_TOOL_APPROVAL_SECRET`                           | In production                          | None              | [AURORA tool approval signing](#aurora-tool-approval-signing)            |
| `AI_CHAT_MAX_OUTPUT_TOKENS`                         | No                                     | `16384`           | [AURORA cost limits](#aurora-cost-limits)                                |
| `AI_CHAT_TURN_TIMEOUT_MS`                           | No                                     | `300000`          | [AURORA cost limits](#aurora-cost-limits)                                |
| `TRASH_PURGE_ENABLED`, `TRASH_RETENTION_DAYS`       | No                                     | On, `30`          | [Trash](#trash)                                                          |
| `RUNNER_SCORE_CLEANUP_ENABLED`                      | No                                     | On                | [Runner score cleanup](#runner-score-cleanup)                            |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT`                  | No                                     | None              | [Error reporting](#error-reporting)                                      |

## Environment and runtime mode

- **`NODE_ENV`** (`development`, `production` or `test`; default `development`) says _how_ the API
  runs: JSON logs, strict CORS, and the production defaults of Swagger and the AI chat. Set
  `production` on every deployed environment, staging included, so that staging checks what goes
  to production ([Twelve-Factor: dev/prod parity](https://12factor.net/dev-prod-parity)). The image
  sets `NODE_ENV=production` when the environment sets nothing.
- **`APP_ENV`** (`development`, `staging`, `production` or `test`; required, no default) says
  _which_ environment it is. It changes no behavior; it is written to every log line (`env`) and
  names the Sentry environment. The API refuses to start without it, and with `APP_ENV=staging` or
  `APP_ENV=production` when `NODE_ENV` is not `production`.
- **`PORT`** (default `3000`): the HTTP port. The local setup uses `3247`.
- **`CORS_ORIGINS`**: comma-separated origins allowed to call the API. Outside production any
  `http://localhost:*` origin is also allowed. In production list every origin of the admin and the
  web.
- **`ADMIN_URL`**: base address of the admin, used in invitation and password reset links.
- **`WEB_URL`**: base address of the web. The API calls `POST /api/revalidate` there after content
  changes and builds the preview links from it.

| Environment       | `NODE_ENV`    | `APP_ENV`     |
| ----------------- | ------------- | ------------- |
| Local Docker      | `development` | `development` |
| Staging (Railway) | `production`  | `staging`     |
| Production        | `production`  | `production`  |

## Authentication secrets

- **`JWT_SECRET`, `JWT_REFRESH_SECRET`:** at least 32 characters each.
- **`JWT_EXPIRATION`, `JWT_REFRESH_EXPIRATION`:** lifetimes in seconds, positive integers (defaults
  3600 and 604800). The access token must be shorter than the refresh token, or the API does not
  start.
- **`REVALIDATE_SECRET`:** at least 32 characters, the same value as `REVALIDATE_SECRET` of the web.

Generate secrets with `openssl rand -base64 48`. How tokens and sessions work:
[auth-architecture.md](auth-architecture.md).

## Database connection URLs

- **`DATABASE_URL`:** the connection of the app. On Neon use the pooled host (`-pooler`).
- **`DATABASE_URL_UNPOOLED`:** the direct connection (the same URL without `-pooler`) for
  `prisma migrate`. Prisma Migrate holds a session-level advisory lock, which the pooler does not
  hold reliably (error `P1002` at start). `apps/api/prisma.config.ts` reads `DATABASE_URL_UNPOOLED`
  and falls back to `DATABASE_URL`. Set both on every deployed environment.

## Connections, timeouts and shutdown

### Database pool

`DATABASE_POOL_MAX` (1 to 45, default 10, the default of `pg`) is the maximum number of database
connections of one API process. The pooled endpoint of Neon (PgBouncer, `pool_mode=transaction`)
keeps at most `0.9 × max_connections` server connections per user and database, about 100 on the
smallest compute of 0.25 CU (112 connections)
([Neon: connection pooling](https://neon.com/docs/connect/connection-pooling)). Two API instances
run during a deploy, hence the limit of 45 per process.

### Statement timeout

The code does not set `statement_timeout`. The pooled Neon host rejects it as a startup parameter
(`unsupported startup parameter`,
[Neon: connection errors](https://neon.com/docs/connect/connection-errors)), and a `SET` does not
survive a transaction in transaction pooling. Set it on the database role of the app instead, on
each deployed database:

```sql
ALTER ROLE <app_role> SET statement_timeout = '15s';
```

- 15 seconds is the longest interactive transaction `timeout` in the code
  (`INTERACTIVE_TRANSACTION_OPTIONS` in `apps/api/src/prisma/transaction.helper.ts`).
- The setting applies to new connections, so restart the API after the change.
- Check it with `SELECT rolname, rolconfig FROM pg_roles WHERE rolname = '<app_role>';`.
- When migrations run under the same role, the limit applies to them too. A long migration turns it
  off at its start with `SET statement_timeout = 0;` (on the direct connection).

### Redis command timeout

`REDIS_COMMAND_TIMEOUT_MS` (100 to 10 000, default 1000) is how long a command of the shared Redis
client (cache, rate limits, runner game, voice cache) waits for a reply. The timeout rejects the
promise; the command can still finish on the server. What each caller does on a timeout:

- **Cache:** reads from the database.
- **Rate limits:** most fail open and do not count while Redis does not answer. Login and password
  reset fail closed and answer `503`, see [auth-architecture.md](auth-architecture.md).
- **Saving a runner score:** answers with an error. The run may already be consumed, so a retry
  gets "Run not found or already saved".

Connection errors are logged as `warn` with the context `Redis`. The BullMQ connections have their
own settings ([BullMQ: going to production](https://docs.bullmq.io/guide/going-to-production)): the
workers wait for jobs with a blocking command and use `maxRetriesPerRequest: null`, so this timeout
does not apply to them.

### Shutdown order

On `SIGTERM` the API closes, in this order:

1. The BullMQ workers (`WorkerShutdownService`, `beforeApplicationShutdown`). A running job
   finishes. `worker.close()` has no time limit of its own.
2. The HTTP server, which finishes the requests in progress. The admin event streams end in
   `onModuleDestroy` ([concurrency.md](concurrency.md)).
3. The database pool and Redis (`onApplicationShutdown`).

By default Railway sends `SIGKILL` right after `SIGTERM`
([Railway: deployments](https://docs.railway.com/reference/deployments)). For the order above to
run, set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` (for example `30`) in the variables of the API
service on each environment. The repository has no Railway configuration file. A job longer than
this window is killed, and BullMQ returns it as stalled after the restart.

## Redis

`REDIS_URL` (required) is the Redis connection: the Service URI of Aiven Valkey
(`rediss://default:<password>@<host>:<port>`) or `redis://redis:6379` in the local stack. BullMQ,
the cache, the rate limits, the runner game, the edit locks and the admin events use it. What
happens when Redis is down: [auth-architecture.md](auth-architecture.md) for login and rate limits,
[concurrency.md](concurrency.md) for edit locks and live refresh.

### Redis key prefix

`REDIS_KEY_PREFIX` (optional; 1 to 32 letters, digits, `_` or `-`) puts a prefix on every key of
one API environment: BullMQ queues become `<prefix>:bull:*` (without it `bull:*`), and the cache,
rate limits, runner game runs and voice cache become `<prefix>:*`. Without it the keys have no
prefix.

- When staging and production share one Valkey instance, give each environment a different prefix
  (for example `staging` and `production`). Otherwise they overwrite each other's queues and job
  schedulers (turning off the score cleanup on staging would remove the production scheduler) and
  delete each other's cache.
- A change of the prefix on a running environment leaves the old keys behind: waiting jobs are not
  processed, and the schedulers are created again under the new prefix at start. Change it when the
  queues are empty, then delete the old `bull:*` keys by hand.

## File storage (R2)

The API stores files in Cloudflare R2 (S3-compatible).

| Variable               | Required | Purpose                                                                                                                                                                                         |
| ---------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `R2_ENDPOINT`          | Yes      | S3 endpoint of the account (`https://<account-id>.r2.cloudflarestorage.com`); locally the S3 mock (`http://s3:9090`).                                                                           |
| `R2_BUCKET`            | Yes      | Bucket name (locally `mm-media`).                                                                                                                                                               |
| `R2_ACCESS_KEY_ID`     | Yes      | Access key of the R2 S3 API token.                                                                                                                                                              |
| `R2_SECRET_ACCESS_KEY` | Yes      | Secret of the same token. Only in the environment of the service, never in the repository.                                                                                                      |
| `R2_PUBLIC_URL`        | Yes      | Base of the public file address. The API returns `<R2_PUBLIC_URL>/<object key>` (`StorageService.getPublicUrl`) in `publicUrl` of files and variants; locally `http://localhost:9090/mm-media`. |
| `R2_FORCE_PATH_STYLE`  | No       | `true` or `false`. Path-style addressing for the S3 mock; leave it unset on R2.                                                                                                                 |

## E-mail

- **`RESEND_API_KEY`:** key of the Resend API that sends invitations and password reset e-mails.
- **`EMAIL_FROM`:** sender address.

## Draft preview keys

Draft preview uses two separate values, as
[Next.js Draft Mode](https://nextjs.org/docs/app/guides/draft-mode) and CMS previews do: a
short-lived signed token in the URL, and a separate server-side read token.

| Variable                  | Where                                          | Purpose                                                                                                                                                                                                       |
| ------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PREVIEW_URL_SIGNING_KEY` | API (Railway) and web (Vercel), the same value | The API signs the token of a preview link (HMAC-SHA256 over `resource`, `id`, `slug`, `locale` and `exp`, 5 minutes ahead); the web verifies it (`crypto.timingSafeEqual`). The key itself is never in a URL. |
| `PREVIEW_API_TOKEN`       | API and web, the same value                    | `Authorization: Bearer` token of the web's requests for drafts (`@PreviewMode()`). Server-side only, never in a URL.                                                                                          |
| `PREVIEW_SECRET`          | Deprecated                                     | Fallback while it is set, see below.                                                                                                                                                                          |

Values:

- Random and at least 32 characters (`openssl rand -base64 48`; an HMAC key at least as long as the
  SHA-256 output, [RFC 2104, section 3](https://www.rfc-editor.org/rfc/rfc2104#section-3)).
- Each variable different, staging different from production, never copied from `PREVIEW_SECRET`.
- The API refuses to start with a shorter value, with the same value in both variables, or with a
  value equal to `PREVIEW_SECRET`. The web checks only the length (`apps/web/src/env.ts`).

A token is valid for 5 minutes and can be opened again within that time, like a presigned URL. It
redirects to one record in one language. Opening it turns on Next.js Draft Mode, though: the cookie
`__prerender_bypass` applies to the whole site until the end of the browser session or
`/api/draft/disable`, and the web then loads the drafts of all records. Treat a preview link as
access to previews, not to one record. The admin asks for a new link on every click.

### Legacy `PREVIEW_SECRET` fallback

While `PREVIEW_SECRET` is set, the API and the web log one warning at start (without the value; the
web in `src/instrumentation.ts`), and:

- the API without `PREVIEW_URL_SIGNING_KEY` creates the old link with `secret`; with the key it
  creates only `?token=` links;
- the API accepts both `PREVIEW_API_TOKEN` and `PREVIEW_SECRET` as the bearer token;
- the web accepts a link with `token` (when it has the key) and the old link with `secret`;
- the web sends `PREVIEW_API_TOKEN`, or `PREVIEW_SECRET` without it.

Without `PREVIEW_SECRET`, the API needs both new values or it does not start, and the web refuses
previews without them (`401`).

To move an environment from `PREVIEW_SECRET` to the two keys without a preview outage (staging
first; after each change wait for a new deploy, because Vercel applies variable changes on the next
deploy):

1. On Railway, add `PREVIEW_API_TOKEN`. The API accepts both bearer tokens.
2. On Vercel, add the same `PREVIEW_API_TOKEN` and `PREVIEW_URL_SIGNING_KEY`, and deploy the web.
   The web sends the new token and accepts both kinds of links.
3. On Railway, add the same `PREVIEW_URL_SIGNING_KEY`. Links carry only `?token=`.
4. Open a project preview and a service preview from the admin. The link contains only `token` and
   the page shows the draft.
5. Remove `PREVIEW_SECRET` from Vercel and Railway and deploy again. The warning disappears, old
   links with `secret` return `401`, and the old value no longer reads drafts.

When every environment runs without `PREVIEW_SECRET`, the fallback code can be removed: from the API
`validate.ts` (and its `superRefine` checks), `auth.config.ts`, `PreviewService` (the `secret`
branch and `onModuleInit`) and `@PreviewMode()`; from the web `src/env.ts`, the `secret` branch of
`app/api/draft/route.ts`, `getLegacyPreviewSecretWarning`, `src/instrumentation.ts` and the fallback
in `getPreviewAuthorization`. `utils/secret.ts` stays (revalidation uses it).

## Swagger

Swagger UI is on `/api/docs` and the OpenAPI JSON on `/api/docs/json`. The YAML (`/api/docs-yaml`)
is not served, because it would be outside the protected prefix.

- **`SWAGGER_ENABLED`** (`true` or `false`): overrides the default, which is on outside production
  and off with `NODE_ENV=production`. To get the documentation on staging (which runs with
  `NODE_ENV=production`), set `SWAGGER_ENABLED=true`.
- **`SWAGGER_USERNAME`, `SWAGGER_PASSWORD`:** turn on HTTP Basic auth on every path under
  `/api/docs` (the page, the Swagger UI assets and the JSON;
  `apps/api/src/common/middleware/swagger-basic-auth.middleware.ts`, constant-time comparison).
   - Set both or neither. With only one, the API does not start, even with Swagger off.
   - The password needs at least 16 characters (`openssl rand -base64 24`). The global throttler
     does not count failed attempts, so make it long and random.
   - A value of only spaces counts as unset. The user name cannot contain a colon
     ([RFC 7617, section 2](https://www.rfc-editor.org/rfc/rfc7617#section-2)).
   - Without them, an enabled documentation is open and the API logs a warning at start.

For production with Swagger on, set `SWAGGER_ENABLED=true`, `SWAGGER_USERNAME` and
`SWAGGER_PASSWORD` ([OWASP API9:2023](https://api-security.owasp.org/editions/2023/en/0xa9-improper-inventory-management)).
The admin and web clients are generated from the committed contract, not from a running API
([tooling.md](tooling.md#api-contract-and-clients)).

## AURORA model provider

`LLM_PROVIDER` selects the model of the AI chat (AURORA): `google` (default, `GOOGLE_MODEL_ID` in
`apps/api/src/ai/models.ts`) or `anthropic` (`ANTHROPIC_MODEL_ID`). Any other value stops the start.
The AI SDK reads the key of the chosen provider itself: `GOOGLE_GENERATIVE_AI_API_KEY` or
`ANTHROPIC_API_KEY`.

| Key of the chosen provider            | Behavior                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------- |
| Set                                   | The chat works.                                                               |
| Unset or empty, `NODE_ENV=production` | The API does not start (staging included).                                    |
| Unset or empty, other `NODE_ENV`      | The API runs; the chat answers with an error (the local stack without a key). |

`OPENAI_API_KEY` (optional) is used by the voice mode (speech to text and text to speech). Without
it the voice endpoints answer `503`.

## AURORA tool approval signing

`AI_TOOL_APPROVAL_SECRET` signs the approval requests of AURORA tools
([`experimental_toolApprovalSecret`](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling) of
the AI SDK). The server signs each approval request with HMAC-SHA256 over the approval id, the call
id, the tool name and the input, and rejects an approval without a valid signature before the tool
runs. The signing key is derived from the value (HKDF-SHA256) per user and conversation, so a
signature is valid only in the conversation and for the user it was issued to.

| State                                 | Behavior                                                                                              |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Set (32 or more characters)           | Approvals are signed and verified. A shorter value stops the start.                                   |
| Unset or empty, `NODE_ENV=production` | The API does not start (staging included).                                                            |
| Unset or empty, other `NODE_ENV`      | No signature. The server-side history, input validation, `needsApproval` and permissions still apply. |

- Use a random value (`openssl rand -base64 48`), different per environment and from the other
  secrets, and the same on all API instances of one environment. The local Docker stack has a fixed
  value that is not a secret.
- Setting or changing the value invalidates approval requests that wait in open conversations: a
  click on Confirm shows an error (`AI_InvalidToolApprovalSignatureError` in the API log) and the
  user asks AURORA again. Change it when nobody is working in the admin.

### How the server checks approvals

The admin (`useChat` with the default transport) sends the whole conversation with every request,
but the server uses only its last message (`resolveChatTurn`, `apps/api/src/chat/chat-turn.ts`) and
reads the rest of the history from the database
([AI SDK: chatbot message persistence](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence)).
A forged system message, assistant turn or tool result never reaches the model or the database.

- **A user message** (text and files only, rebuilt without `providerMetadata`) is appended to the
  stored history and saved before the stream starts. It closes tools left without a result: an
  unanswered approval as denied ("the user wrote a new message"), an approved or started call
  without a stored result as an error ("interrupted, the action may or may not have run").
  A message with `role: 'system'` or another part type gets `400`; an id that is already stored gets
  `409`.
- **An answer to the last assistant message** (an approval, or the output of a client tool such as
  `navigateTo`) is applied only to the stored message with the same id: only `approved` and
  `reason` of an approval, only the output of a client tool. The call, its input and the signed
  request stay as the server stored them. The answer must resolve all open calls of the message, or
  it gets `400`. An answer that resolves nothing (a repeated or stale approval, or one from another
  conversation) gets `409` and the model is not called.
- **One approval runs once:** the answered message is saved before the stream, only over the version
  the server read (`messages.version`). A second concurrent request with the same approval gets
  `409`.
- **Expiry:** an approval that arrives more than 30 minutes after the request
  (`TOOL_APPROVAL_TTL_MS`) reaches the model as denied with the reason "expired".
- **The continuation is saved:** the tool result and the model's answer are written into the same
  message after the stream, so after a reload the tile does not wait for approval again.

The AI SDK also re-parses the input against `inputSchema` and evaluates `needsApproval` again before
it runs an approved call. The tool registry (`AiToolRegistryService`) checks the permission and
parses the input again before every `execute`. More on the registry:
[ai-chat.md](ai-chat.md).

## AURORA cost limits

One chat turn can call the model up to eight times (`stopWhen: stepCountIs(8)` in
`apps/api/src/chat/chat.service.ts`), so each call and the whole turn have a limit:

| Limit                      | Default       | Variable                                      | Notes                                                                                                                                                                                                                             |
| -------------------------- | ------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Output of one model call   | 16 384 tokens | `AI_CHAT_MAX_OUTPUT_TOKENS` (1024 to 65 536)  | Fits a whole project written as a tool input. Gemini counts thinking tokens into the limit ([Gemini: thinking](https://ai.google.dev/gemini-api/docs/thinking)). Without a limit, the Anthropic provider sends the model maximum. |
| Duration of the whole turn | 5 minutes     | `AI_CHAT_TURN_TIMEOUT_MS` (30 000 to 900 000) | `timeout.totalMs` of the AI SDK cancels the model call. A running tool finishes, the AI SDK drops its result, and the next message closes the call as interrupted.                                                                |

Related behavior:

- **Client disconnect:** the controller cancels the turn through `abortSignal` when the response
  closes before it finished (`res` `close`). The partial answer is saved (`onFinish` of the UI
  stream). The controller reads the turn independently of the client (`result.consumeStream()`,
  [AI SDK: handling client disconnects](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence#handling-client-disconnects)),
  so the turn does not stall on backpressure.
- **Usage records:** a cancelled turn is an `ai_interactions` row with `finishReason: 'aborted'` and
  the tokens of the finished steps. `cache_read_tokens` and `cache_write_tokens` are the cached
  part of `input_tokens` (`usage.inputTokenDetails` of the AI SDK; `null` when the provider does not
  return them).
- **Prompt caching, Anthropic:** the persona prompt carries `cacheControl: { type: 'ephemeral' }`
  (5 minutes). Anthropic builds a request as tools, system, messages, so the cache covers the tool
  definitions and the persona. The page open in the admin is a separate system message after the
  breakpoint and does not break the cache
  ([Anthropic: prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)).
- **Prompt caching, Gemini:** implicit caching is automatic
  ([Gemini: caching](https://ai.google.dev/gemini-api/docs/caching)). The persona comes first and the
  page after it, so the start of the request stays stable. No explicit cache (`cachedContents`) is
  used.
- **Voice** (`apps/api/src/ai/voice/voice.service.ts`): speech to text waits for OpenAI at most
  120 seconds (recordings up to 25 MB), text to speech 60 seconds; then the API returns `504`. Only
  the first 300 characters of a provider error body are logged.

## Trash

Projects, services, tags and files go to the trash first; a daily BullMQ job (`trash-purge`,
04:15 UTC) deletes rows older than the retention. How the trash works:
[architecture.md](architecture.md).

- **`TRASH_PURGE_ENABLED`** (`true` or `false`, default on): set `false` and restart the service to
  stop the job. The scheduler is removed at start, and a job already queued does nothing.
- **`TRASH_RETENTION_DAYS`** (1 to 365, default 30): days a row stays in the trash. A shorter value
  applies at the next run, so older rows are deleted then.

What the job deleted is in the audit log (`<type>.purge`, `actorType: system`) and in the API log
(`Trash purge deleted N rows`). A file that a project still uses (thumbnail, media) is not deleted:
it stays in the trash and the log lists it as skipped. To delete a row from the trash earlier, use
`DELETE /<resource>/:id/permanent` (admin: Delete permanently).

## Runner score cleanup

`RUNNER_SCORE_CLEANUP_ENABLED` (`true` or `false`, default on) turns the daily cleanup of runner
game scores off when set to `false`. Changing a variable on Railway restarts the service without a
new deploy; the scheduler is removed at start and a job already queued does nothing. What the job
deletes: [runner-game.md](runner-game.md#score-cleanup).

## Error reporting

`SENTRY_DSN` (optional) turns on error reporting of the API; without it the SDK is off.
`SENTRY_ENVIRONMENT` overrides the environment of the events, which otherwise comes from `APP_ENV`.
The release comes from `RAILWAY_GIT_COMMIT_SHA`. What is reported and which data is not collected:
[sentry.md](sentry.md).

## Web variables

The web validates its variables in `apps/web/src/env.ts`.

| Variable                           | Where          | Purpose                                                                                                                                  |
| ---------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_API_URL`              | Build          | Address of the API. Required.                                                                                                            |
| `NEXT_PUBLIC_SITE_URL`             | Build          | Address of the site: canonical URLs, hreflang, sitemap and `robots.txt`. Required.                                                       |
| `ROBOTS_NOINDEX`                   | Build          | `true` on the staging project only, see [Search indexing of staging](#search-indexing-of-staging).                                       |
| `ENABLE_DOMAIN_REDIRECTS`          | Build          | `true` turns on the redirects to `marek.media`, see [Domain redirects](#domain-redirects).                                               |
| `PREVIEW_URL_SIGNING_KEY`          | Server         | The API's value, see [Draft preview keys](#draft-preview-keys). Without it (and without `PREVIEW_SECRET`) preview refuses every request. |
| `PREVIEW_API_TOKEN`                | Server         | The API's value, see [Draft preview keys](#draft-preview-keys).                                                                          |
| `PREVIEW_SECRET`                   | Server         | Deprecated fallback.                                                                                                                     |
| `REVALIDATE_SECRET`                | Server         | The API's value, at least 32 characters. Without it `POST /api/revalidate` refuses every request.                                        |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT` | Server runtime | Error reporting of the web server ([sentry.md](sentry.md)). Not needed by the build.                                                     |

Turbo runs in strict mode and passes `next build` only the variables listed in `tasks.build.env` of
`turbo.json` (`NEXT_PUBLIC_*`, `VITE_*`, `ROBOTS_NOINDEX`, `ENABLE_DOMAIN_REDIRECTS`). Add a new
build-time variable there.

### Search indexing of staging

Vercel sends `X-Robots-Tag: noindex` only on preview URLs, not on a custom domain. With
`ROBOTS_NOINDEX=true` the web adds `X-Robots-Tag: noindex, nofollow` itself (`next.config.ts`) and a
`<meta name="robots">` tag (`layout.tsx`), and leaves the sitemap out of `robots.txt`. `robots.txt`
stays open so that crawlers can see `noindex`.

- Set `ROBOTS_NOINDEX=true` on the staging Vercel project in the **Production** scope: the staging
  domain serves the production deployment of that project, and CI builds it with
  `vercel pull --environment=production` and `--prod` ([ci.md](ci.md)).
- Leave it unset on the production project.
- Independently, `next.config.ts` sends `X-Robots-Tag: noindex, nofollow` on every host except
  `marek.media` and `www.marek.media`, so only the production domain is indexable.

Check after a deploy: `curl -sI <site>/cs | grep -i robots`. The header must be present on staging
and absent on `https://marek.media`.

### Production build guard

`next.config.ts` calls `assertProductionBuildEnv` (`apps/web/src/utils/buildGuard.ts`). With
`VERCEL_ENV=production` the build fails when:

- the host of `NEXT_PUBLIC_SITE_URL` is neither `marek.media` nor `www.marek.media`, except
  `stage.marek.media` with `ROBOTS_NOINDEX=true` (without it: "Staging build refused");
- `ROBOTS_NOINDEX=true` is set for a production host.

Outside `VERCEL_ENV=production` (CI, local builds) nothing is checked. The guard does not know the
project name, so the production project with staging values would build as a `noindex` site. The
production Vercel project needs `NEXT_PUBLIC_SITE_URL=https://marek.media`.

### Domain redirects

`redirects()` in `next.config.ts` (308, before the middleware) is off unless
`ENABLE_DOMAIN_REDIRECTS=true`. It is read at build time, so deploy again after you change it. When
on, it redirects `mm-web-prod.vercel.app` to `https://marek.media` with the same path and query,
except `/api/*` and `/_next/*`: the API calls `/api/revalidate` and the draft routes on `WEB_URL`, and
a redirect would drop the body of a `POST`. Set `WEB_URL` of the API to `https://marek.media` when the
domain serves the web.

## Admin variables

| Variable                  | Purpose                                                             |
| ------------------------- | ------------------------------------------------------------------- |
| `VITE_API_URL`            | Address of the API (locally `http://localhost:3247`).               |
| `VITE_SENTRY_DSN`         | Error reporting of the admin; unset turns it off.                   |
| `VITE_SENTRY_ENVIRONMENT` | `staging` or `production`.                                          |
| `VITE_SENTRY_RELEASE`     | Release name of the build.                                          |
| `SENTRY_AUTH_TOKEN`       | Build only: uploads source maps to Sentry ([sentry.md](sentry.md)). |

CI sets these values when it builds the admin ([ci.md](ci.md)).
