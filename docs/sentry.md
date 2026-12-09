# Sentry error reporting

This document describes what the API, the web server and the admin report to Sentry, what they deliberately do not collect, how to configure and verify reporting, and how to maintain it; it is for developers and the owner of the Sentry organization.

Sentry (sentry.io) captures unexpected errors in the API, on the web server and in the admin, and shows them with the version of the app. What is _not_ reported matters as much: the apps handle personal data (admin, invitations, the runner game), so data collection is kept to a minimum (see [Privacy](#privacy)).

## Where it is

| Item         | Value                                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Organization | `marekmedia` at `https://marekmedia.sentry.io`                                                                                      |
| Region       | **EU** (`de.sentry.io`, the DSN ends with `.ingest.de.sentry.io`). Call the API and the CLI against `https://de.sentry.io`          |
| Projects     | `mm-api` (Node.js / NestJS), `mm-web` (Next.js), `mm-admin` (React)                                                                 |
| Environments | one project per app for both environments, told apart by `environment`: `staging` and `production` (test events use `verification`) |

## What is reported

| App   | What                                                                                                                                                                                            | Code                                                                                      |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| API   | 5xx responses (`GlobalExceptionFilter`); BullMQ jobs that failed for good (`job.finishedOn`). The `failed` handler is in the base class `ReportingWorkerHost`, which all five processors extend | `apps/api/src/instrument.ts`, `common/filters/http-exception.filter.ts`, `common/sentry/` |
| Web   | server errors in Server Components and route handlers (`onRequestError`). **Server only** (Node.js runtime); Sentry does not run in the visitor's browser                                       | `apps/web/src/instrumentation.ts`, `apps/web/src/sentry.server.config.ts`                 |
| Admin | uncaught errors, React 19 errors (`onUncaughtError`, `onCaughtError`, `onRecoverableError`) and route errors (through `onCaughtError`; `RouteError` reports nothing itself)                     | `apps/admin/src/utils/sentry.ts`, `main.tsx`, `components/common/RouteError.tsx`          |

**What is deliberately not reported:**

- 4xx responses and every `HttpException`: they are client errors, and bots probing for URLs would flood Sentry.
- An admin route error caused by an expected API answer (403 without permission, 404 for a deleted record, 409, 429): the user sees it and it is not a fault. A network error and a 5xx are reported (`utils/isExpectedError.ts`).
   - The filter is in one place, `beforeSend` (`isExpectedError(hint.originalException)`). TanStack Router rethrows a route error into its error boundary, React 19 passes it to `onCaughtError`, and it is reported once.
- A job failure that BullMQ will retry (a job without `finishedOn`). A job ended before its last attempt (`UnrecoverableError`, `job.discard()`) is reported, because BullMQ sets its `finishedOn`.
- Tracing, profiling, session replay: only errors are sent.
- The web's Edge runtime (middleware) and the browser of a public website visitor.

### Why the API does not use `SentryModule`

The [Sentry docs for NestJS](https://docs.sentry.io/platforms/javascript/guides/nestjs/) recommend `SentryModule.forRoot()` and `@SentryExceptionCaptured()`. The API does not use them:

- The decorator decides by the exception type, not by the response status (`@sentry/nestjs` 11.12, `isExpectedError`). It skips every `HttpException`, including a deliberate 5xx (for example `ServiceUnavailableException`), and reports every other error, including a 413 and invalid JSON from body-parser, which the filter answers as 4xx (bot noise).
- `GlobalExceptionFilter` therefore calls `captureException` itself, based on the final status, only for 5xx.
- `SentryModule.forRoot()` only registers an interceptor that names the transaction, and the API does not use tracing.

## Privacy

By default SDK 11 collects the IP address, cookies, headers, request bodies, query strings, stack frame variables, database values, queue arguments and AI prompt content (the `dataCollection` option, [docs](https://docs.sentry.io/platforms/javascript/guides/nestjs/configuration/options/#dataCollection)).

- **The API turns all of these categories off** (`apps/api/src/instrument.ts`).
- The admin and the web turn off the user (IP), cookies, headers, bodies, query strings and stack frame variables. They have no database, queues or AI, so the SDK has nothing of that kind to collect.

An event contains the error message, the stack trace (with a few lines of surrounding source code), the request URL, the time and the release.

Also:

- **Tokens in URLs.** The invitation token is part of the path (`/users/invitations/:token`; in the admin `/invitation/:token` and `/reset-password/:token`). The API, the admin and the web replace it with `[token]` and drop the query and fragment (`redactUrl`):
   - `beforeSend`: the event URL and `transaction`;
   - `beforeBreadcrumb`: `url`, and in the admin also `from` and `to`.
   - The web has no token in its paths; it drops the query and fragment from URLs (for example `/api/draft?secret=`), including server-side API calls in breadcrumbs.
- **Organization settings.** Keep _Prevent Storing of IP Addresses_ (`scrubIPAddresses`), _Data Scrubber_ and _Use Default Scrubbers_ on. They are a safeguard so that Sentry does not store an IP address even if the SDK or ingestion adds one to an event.
- **Coarse location.** Sentry derives the country and city (`user.geo`) from the sender's IP and then does not store the IP. For the API the sender is a Railway server, for the web a Vercel server, for the admin the signed-in user's browser.
- **Error messages** can occasionally contain content data (for example a field value in a Prisma error or an email address in a Resend error). Sentry does not filter messages. The privacy policy mentions this.

The text for visitors is on `/privacy` (the error reports paragraph, `Privacy.monitoringHeading` and `Privacy.monitoringText` in `apps/web/messages/*.json`). **When what is sent changes, update that text in the same PR.**

## Variables and secrets

| Where                                                      | Variable                           | Value                                                                                                                                                                                               |
| ---------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Railway, API services (staging and production)             | `SENTRY_DSN`, `SENTRY_ENVIRONMENT` | DSN of `mm-api`. The environment is `SENTRY_ENVIRONMENT`, otherwise `APP_ENV`, otherwise `NODE_ENV`. The release is `RAILWAY_GIT_COMMIT_SHA` (set by Railway)                                       |
| Vercel `mm-web-prod`, `mm-web-stage` (Production)          | `SENTRY_DSN`, `SENTRY_ENVIRONMENT` | DSN of `mm-web`; `production` or `staging` (without `SENTRY_ENVIRONMENT`, `VERCEL_ENV` is used). The release is `VERCEL_GIT_COMMIT_SHA` (a Vercel system variable; without it the release is empty) |
| GitHub, environment variable of `staging` and `production` | `SENTRY_DSN`                       | DSN of `mm-admin`; the `deploy-admin` job passes it to the admin build as `VITE_SENTRY_DSN`                                                                                                         |
| GitHub, repository secret                                  | `SENTRY_AUTH_TOKEN`                | an organization token with the scope `org:ci`, used only to upload source maps                                                                                                                      |

The DSN is not secret (it would be public in a browser), but it does not belong in the repository, only in the environment. Without `SENTRY_DSN` the SDK is off (`enabled: false`) and `captureException` does nothing, so local development and tests do not need Sentry.

The CI sets the admin's environment as `VITE_SENTRY_ENVIRONMENT` (`production` for `main`, otherwise `staging`) and its release as `VITE_SENTRY_RELEASE` (`github.sha`).

## Source maps

Only the admin uploads source maps. The web and the API do not: their server-side stack traces are less minified, and uploading the web's maps would need `withSentryConfig` in `apps/web/next.config.ts`, which the web does not use.

A build of the admin with `SENTRY_AUTH_TOKEN` uploads source maps through `@sentry/vite-plugin` (`apps/admin/vite.config.ts`, `url: https://de.sentry.io`, because the organization is in the EU region).

- The maps are `hidden` (the bundles do not reference them) and **are deleted from `dist` after the upload**, so they are not public on Cloudflare Pages.
- A build without the token (local, or without the secret) does not contact Sentry and does not create maps.

The `deploy-admin` job builds with `pnpm turbo build --filter=@mm/admin`. In its default strict mode, Turborepo 2 passes a task only the variables listed in `turbo.json` ([docs](https://turborepo.dev/docs/crafting-your-repository/using-environment-variables)). `SENTRY_AUTH_TOKEN` is therefore in `passThroughEnv` of the `build` task; pass-through variables are not hashed, so the secret is not part of the cache key. Without that entry the token would not reach Vite and the plugin would turn itself off silently. The job log shows a successful upload (`Successfully uploaded source maps to Sentry`).

## Verify that reporting works

After a deploy, send a test event and check in Sentry that it contains no token, query string or email address.

To send a test event from the API build:

1. Build the API: `pnpm --filter @mm/api build`.
2. Run the following in `apps/api` (`@sentry/nestjs` is a dependency of the API, so pnpm does not resolve it from the repository root):

   ```bash
   cd apps/api
   SENTRY_DSN=<mm-api DSN> SENTRY_ENVIRONMENT=verification node -e "
   require('./dist/src/instrument');
   const S = require('@sentry/nestjs');
   S.captureEvent({ message: 'Delivery test', level: 'info', request: { url: 'https://api.marek.media/users/invitations/SECRET/accept?email=a@b.cz' } });
   S.flush(8000);"
   ```

3. In Sentry, check that the event appears in `mm-api` with the environment `verification` and the URL `/users/invitations/[token]/accept`.
4. Resolve the event in Sentry.

Verify the web the same way from its build (`apps/web/.next/server/instrumentation.js`, `register()`). Verify the admin in the browser on a deployed environment, including a readable stack trace from the uploaded source maps.

## Maintenance

- **Rotate the source map token:**
   1. Create a new organization token with the scope `org:ci`, for example with `sentry token create`.
   2. Store it with `gh secret set SENTRY_AUTH_TOKEN`.
   3. Delete the old token in Sentry (Settings → Developer Settings → Organization Tokens).

   `sentry` is the official CLI (`npm i sentry`). Sign in with `sentry auth login` (device flow in the browser); to manage tokens and the organization add `--scope org:write --scope org:tokens --scope org:ci --scope org:read`.

- **Turn reporting off:** remove `SENTRY_DSN` (Railway, Vercel, GitHub variable) and deploy again.
- **Add a project or environment:** `sentry project create marekmedia/<name>:<platform>`, then put the DSN into the environment and into the table above.
- **Quota:** Sentry limits the number of events per month. A flood of errors (for example while the API is unreachable) can use it up; watch Settings → Stats.

## Limits

- `pino-http` logs `req.url` of every request to the Railway logs with the invitation token replaced (`config/logger-redact.ts`), but the query string stays. This is unrelated to Sentry, and the Sentry setup does not change it.
