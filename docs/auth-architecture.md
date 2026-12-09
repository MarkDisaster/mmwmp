# Authentication and sessions

This document describes how the API authenticates admin users and manages their sessions, and how the admin app stores, refreshes and ends a session; it is for developers who change the auth code in `apps/api/src/auth/` or `apps/admin/src/features/auth/`.

## Backend (NestJS)

### Tokens

The API issues two tokens:

- **Access token:** a short-lived JWT signed with `JWT_SECRET`. Its lifetime is `JWT_EXPIRATION` (default 3600 s, `apps/api/.env.example` sets 900 s). The client sends it in the `Authorization: Bearer` header; the scheme is case-insensitive (RFC 9110 §11.1). One function, `verifyAccessToken` (`auth/access-token.ts`), verifies it for `AuthGuard` and for the Bull Board middleware.
- **Refresh token:** a JWT signed with `JWT_REFRESH_SECRET` that obtains a new access token. Its lifetime is `JWT_REFRESH_EXPIRATION` (default 604800 s, 7 days). The database stores only its SHA-256 hash.

A session (all refresh tokens of one login) has an absolute lifetime of 30 days (`SESSION_MAX_AGE_SECONDS` in `auth.service.ts`, ASVS 5.0 V7.3.2). After that the user signs in again.

Passwords are hashed and verified by `hashPassword` and `verifyPassword` (`auth/password.ts`, `bcryptjs` with cost `BCRYPT_COST` = 10).

### Endpoints

| Endpoint                | Method | Description                                                                  |
| ----------------------- | ------ | ---------------------------------------------------------------------------- |
| `/auth/login`           | POST   | Email and password; returns `{ accessToken, refreshToken, expiresAt }`       |
| `/auth/refresh`         | POST   | `{ refreshToken }`; returns a new `{ accessToken, refreshToken, expiresAt }` |
| `/auth/logout`          | POST   | `{ refreshToken }`; ends the session of the token, no access token required  |
| `/auth/forgot-password` | POST   | Sends a reset email (only to an account with a password); always returns 200 |
| `/auth/reset-password`  | POST   | Token and new password; the link works once and ends all sessions            |

`expiresAt` is the expiry of the access token as an ISO 8601 string (`auth/entity/auth-response.entity.ts`). Login, refresh and logout answer `201`, forgot and reset password `200`.

### Email as identity

An account email is one identity regardless of letter case: `Jan@Firma.cz` and `jan@firma.cz` are the same account.

- The API trims the email and converts it to lower case (`normalizeEmail`, `apps/api/src/common/decorators/normalize-email.decorator.ts`). It does this on input (DTOs with `@NormalizeEmail()`) and in every service that writes an email or looks one up: login (including the rate-limit key), forgot password, user creation, invitation, an admin changing a user's email, and the AI tools `inviteUser` and `updateUser`.
- The local part (before `@`) is lower-cased too. RFC 5321 lets a server treat it as case-sensitive, but mail providers do not.
- The database stores only this form (CHECK `users_email_normalized_check`, not modelled by Prisma), so the unique index `users_email_key` is effectively case-insensitive.
- A password reset is sent to the stored email of the account, not to the form the user typed.

### Login

1. The client sends the email and password.
2. The API verifies the password with bcrypt. For an unknown email it compares the password with a random hash, so it answers as fast as for a wrong password (OWASP Authentication Cheat Sheet, ASVS 5.0 V6.3.8).
3. The API creates the access token (with the password fingerprint claim `sh`, see [Session termination](#session-termination)) and the refresh token.
4. The API stores in `refresh_tokens` the SHA-256 hash of the refresh token, its expiry, a new family (`family_id`) and the session start (`session_started_at`). The token carries a random UUID (122 bits) and a signature, so it cannot be guessed; a fast unsalted hash is enough (RFC 6819 §5.1.4.1.3: no credentials stored in clear text).
5. The API returns `{ accessToken, refreshToken, expiresAt }`.

### Login and password reset limits

The counters are in Redis (`rate-limit/rate-limit.service.ts`, fixed window, `INCR` and `EXPIRE NX` in one `MULTI` transaction).

| Endpoint                | Key                      | Limit                     | Over the limit                   |
| ----------------------- | ------------------------ | ------------------------- | -------------------------------- |
| `/auth/login`           | client address and email | 5 per 15 min              | `429` with `retryAfterSeconds`   |
| `/auth/login`           | email (all addresses)    | 30 wrong passwords per hr | `429` with `retryAfterSeconds`   |
| `/auth/forgot-password` | client address           | 10 per 15 min             | `429`                            |
| `/auth/forgot-password` | email                    | 3 per 15 min              | the same `200`, no email is sent |

- The per-account limit stops password guessing from many addresses (OWASP Authentication Cheat Sheet, "Account Lockout": count failed logins per account). It counts only wrong passwords (also for an unknown email, so the answer is the same) and only requests that passed the address limit.
- One address reaches at most 25 wrong passwords per hour (5 windows of 5), less than 30, so a single address cannot lock an account. Two or more addresses can block logins to an account for an hour; there is no permanent account lock.
- A successful login resets both login counters.
- **Redis outage:** login and password reset answer `503` (fail closed) and do not verify the password. The other limits (AI, runner, translations) let the request through (fail open). The log records the error with the kind of limit (`auth:login`), not the address or email.
- Over the email limit, forgot password returns the same answer as below it, so it does not reveal whether the account exists (OWASP Forgot Password Cheat Sheet). Requests refused by the address limit do not count toward the email limit, so another address cannot use up the victim's links.
- The [global throttler](#global-throttler) also stores its counters in Redis (`rate-limit/redis-throttler.storage.ts`, one Lua script run with `EVALSHA`), so it applies across all instances and survives a deploy. When Redis fails or does not answer within 500 ms, it counts in the memory of the instance. After a block ends, counting starts from zero.

### Global throttler

`@nestjs/throttler` with the guard `ClientIpThrottlerGuard` counts requests per **handler and client address** (`clientIp`). The key is the controller class, the method and the address, so every route has its own counter. The limits are in `rate-limit/throttle-limits.ts`.

| Routes                                                                                      | Limit                                                               | Reason                                                                                                        |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| all other routes                                                                            | 60 per min (`GLOBAL_THROTTLE`)                                      | protection against flooding; login, password reset, runner and AI chat also have stricter limits of their own |
| `GET /public/projects*`, `GET /public/services*`, `GET /public/contact`, `GET /public/tags` | 300 per min (`PUBLIC_READ_THROTTLE`, `@Throttle` on the controller) | the web renders its pages from these routes (build, ISR, revalidation)                                        |

How the limit of 300 was chosen:

- One `next build` of the web against a local API with 10 projects in 2 languages (42 pages) sent 69 requests, at most 20 to one handler: `GET /public/projects/:slug` 20 (one per project page), `GET /public/services` 19, `GET /public/projects` 16, `GET /public/contact` 15, `GET /public/tags` 2. The count per handler grows with the number of pages (projects × languages).
- The CI build runs on a self-hosted runner and builds against the staging API. Builds of several branches and local builds from the same machine share one address. With a limit of 60, replaying the requests of one build four times in parallel returned 32 `429` answers out of 276.
- 300 is 15 times the highest per-handler count of the measured build. It covers parallel builds and content growth, and one address still cannot fetch more than 5 responses per second from one route. Responses of these routes are cached in Redis; only a cache miss (for example an unknown slug) reaches the database, as one query on the unique slug index.
- The runner game (`/public/runner-scores`) stays at 60: the player's browser calls it, not the web, and `GET /public/runner-scores/rank` is computed in the database without a cache.
- There is no exemption for server calls of the web (a shared token in a header). The web sends a token only for draft previews (`PREVIEW_API_TOKEN` in `Authorization`), and the CI build has none. An exemption would need a new secret in GitHub, Vercel and Railway, and its leak would disable the limit.

`@SkipThrottle` is not used. The e2e test `test/src/rate-limit/public-read-throttle.test.ts` checks across all controllers of the running app which routes have the higher limit (and that only `GET` routes do). `src/rate-limit/__tests__/throttle-limits.spec.ts` checks the login limit with production values.

### Client address

All address-based limits and the address in the audit log use `clientIp` (`common/request/client-ip.ts`; in controllers the decorator `@ClientIp()`, not `@Ip()`): the `X-Real-IP` header, otherwise `req.ip`.

- Railway documents only `X-Real-IP` as the client address ([Specs & Limits](https://docs.railway.com/networking/public-networking/specs-and-limits), "Request Headers"), and its edge overwrites the header, so a client cannot spoof it ([Railway moderator](https://station.railway.com/questions/which-client-address-headers-does-the-ra-fb9e36d7)).
- `X-Forwarded-For` is not used. According to [another customer's measurement](https://station.railway.com/questions/does-the-edge-strip-client-x-forwarded-f-613e5cb6) it has two entries (client on the left, infrastructure address on the right), and Express with `trust proxy 1` returns the right one as `req.ip`, which is one address for all clients. Railway staff answers about `X-Forwarded-For` contradict each other (appends or overwrites).
- `trust proxy 1` in `main.ts` stays because of `req.protocol`.
- A request that does not pass the edge (private network `*.railway.internal`, local Docker) sets `X-Real-IP` itself. Nothing calls the API over the private network (the web runs on Vercel, the admin in the browser). If another proxy (for example Cloudflare) is put in front of Railway, `X-Real-IP` becomes the proxy's address and `clientIp` has to change.

### Refresh

1. The client sends the refresh token.
2. The API finds it by its SHA-256 hash and checks that it is not revoked or expired, and that the user is not deleted (`deletedAt`) or deactivated (`deactivatedAt`) and has a password.
3. The API revokes the old refresh token (single use).
4. The API creates a new token pair in the same family with the same session start. Neither token outlives the absolute session lifetime: the expiry is the minimum of the TTL and the rest of the session.
5. The API returns the new `{ accessToken, refreshToken, expiresAt }`.

The schema still has the legacy `token` column, and `family_id` and `session_started_at` are nullable (a `TODO` in `schema.prisma` for the contract step, see [development.md](development.md)). A stored token without a family or session start is rejected.

**Reuse detection.** A rotation sets `rotated_at` on the old token. A rotated token presented again means that the client and someone else hold a copy, and the server cannot tell them apart. The API therefore revokes the whole family (including the newest token) and answers `401`; the user's other sessions stay. This follows RFC 9700 §4.14.2 ("the authorization server … will revoke the active refresh token") and Auth0 Refresh Token Rotation.

- Revoking the family first locks the `auth` row (`FOR NO KEY UPDATE`, like a password change), so a rotation of the same family that is already running finishes first and its new token is revoked as well.
- A token revoked another way (logout, password change, deactivation) gets only `401` and is not reported as reuse.
- Two concurrent requests with the same token: one gets a new pair, the other finds the token rotated and revokes the family, including that pair.
- There is no grace period for concurrent use (Auth0 "reuse interval", Okta "grace period"): the admin sends a refresh from one tab at a time (Web Lock `auth-refresh`, see [Refresh in the admin](#refresh-in-the-admin)).

**Cleanup.** The daily BullMQ job `refresh-token-cleanup` (04:45 UTC, `auth/refresh-token-cleanup.constants.ts`) deletes tokens after their expiry. Tokens revoked before their expiry stay; otherwise their reuse could not be detected.

### Logout

1. The client sends the refresh token. The API does not need the access token: the refresh token proves the session by itself, as in OAuth token revocation (RFC 7009 §2), so logout works even after the access token expired.
2. The API revokes the whole family of the token. An unknown or already revoked token gets the same answer (`201`).
3. The client clears its session state.

An access token issued before a logout or before reuse detection stays valid until it expires (`JWT_EXPIRATION`); the API does not check it against the family.

### Session termination

Sessions (refresh tokens in the database and access tokens) end with every change that requires it (OWASP Forgot Password and Session Management Cheat Sheets, ASVS 5.0 V7.4.2, V7.4.3 and V8.3.2). `revokeAllSessions` (`auth/session-revocation.ts`) revokes them in the same transaction as the change.

| Change                                              | What ends                                                                                                                                                                           |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password reset (`/auth/reset-password`)             | all sessions of the user                                                                                                                                                            |
| Own password change (`PATCH /users/me/password`)    | all sessions of the user, **including the current one**; the admin signs in again                                                                                                   |
| Soft delete of a user                               | all sessions (`AuthGuard` and refresh also reject a deleted user)                                                                                                                   |
| Deactivation (`PATCH /users/:id/deactivate`)        | all sessions; refresh tokens are revoked in the same transaction and `AuthGuard` rejects the access token from the next request (see [Account deactivation](#account-deactivation)) |
| Reactivation (`PATCH /users/:id/reactivate`)        | refresh tokens stay revoked, access tokens issued before the reactivation are invalid (`users.sessions_valid_after`); the user signs in again with their existing password          |
| Restoring a deleted account (`POST /users`, invite) | sessions from before the deletion; an invitation also removes the old password                                                                                                      |
| An admin changing another user's email              | that user's sessions (the sign-in identity changed)                                                                                                                                 |
| Role change                                         | nothing: permissions are read from the database on every request, so the new role applies at once                                                                                   |

**The access token is bound to the password.** It carries the claim `sh`, an HMAC (`JWT_SECRET`) of the current password hash (`auth/password-fingerprint.ts`, purpose `session`). `AuthGuard` and the Bull Board middleware compare it with the hash in the database on every request, so a new password ends earlier access tokens immediately, not when they expire. Django uses the same principle (`get_session_auth_hash`). A token without `sh` gets `401`, and the admin replaces it with one refresh.

**A password reset works once.** The token from the email (15 minutes, `PASSWORD_RESET_EXPIRATION`) carries the claim `pwd`, a fingerprint of the password hash with the purpose `password-reset`. It is valid only while the password it was issued for is set.

- The new password is written conditionally (`updateMany` with the original hash), so of two concurrent requests with the same link only one succeeds. Django (`PasswordResetTokenGenerator`) and Directus work the same way.
- The link is sent through the email queue without waiting, so not even the response time reveals whether the account exists.
- A pending invitation (no password) does not get a link; the user completes it by accepting the invitation.

**An invitation works once and only the latest one is valid.** Accepting marks the user with a conditional write (`acceptedInvitationAt: null`); a second attempt gets `400`. Resending sets `invitedAt`, and older links (JWT `iat` < `invitedAt`) stop working. The invitation token is in the URL path; the log masks it (`config/logger-redact.ts`, `LOG_SERIALIZERS`).

### Account deactivation

Users are not deleted in normal operation; an account is **deactivated**. The row stays, so the audit log (`audit_logs.user_id`), the authorship of projects, services, tags, files and roles (`createdById`) and invitations stay intact.

- Columns: `users.deactivated_at` (NULL means active) and `users.deactivated_by_id` (who did it; FK `ON DELETE SET NULL`), added by the migration `20261109130000_user_deactivation`.
- `DELETE /users/:id` remains for an account without history. An account with authored content or audit entries is refused with `409` and a pointer to deactivation.

| Situation                        | Behavior                                                                                                                                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Login of a deactivated account   | `401 Invalid credentials`, the same answer and timing (dummy bcrypt compare) as an unknown email or wrong password. It does not reveal that the account exists or is deactivated (OWASP Authentication Cheat Sheet, "Authentication Responses"). Directus does the same. |
| Refresh token                    | `401 Invalid refresh token`. Deactivation revokes the tokens, and refresh also reads the user row `FOR SHARE` with `deactivated_at IS NULL`, so a refresh racing a deactivation does not issue a new token.                                                              |
| Access token already issued      | `401` from the next request. `AuthGuard` reads the user from the database on every request (for permissions) with `deactivatedAt: null` in the same query, so no denylist in Valkey and no wait for the token to expire is needed.                                       |
| Invitation of a deactivated user | `verify` and `accept` return `400` (like an expired link), `resend` returns `404`. After reactivation the link works again while it is valid.                                                                                                                            |
| Forgot password and reset        | no email is sent (the same silent answer), a reset link returns `400`. A reset never reactivates an account.                                                                                                                                                             |
| Reactivation                     | clears `deactivatedAt`; the user signs in **with their existing password**. See below.                                                                                                                                                                                   |

How reactivation invalidates old tokens:

- Refresh tokens revoked by the deactivation stay revoked, and reactivation sets `users.sessions_valid_after` (migration `20261109135000_user_sessions_valid_after`).
- `AuthGuard` and the Bull Board middleware reject an access token whose `iat` is older than that time or in the same second (`iat` has whole seconds, so the boundary rejects). A token from before the deactivation therefore does not pass after reactivation. The pattern is `notBefore` from Keycloak (sessions and tokens issued before the given time are invalid).
- A separate column is needed because reactivation clears `deactivatedAt`, so `iat` cannot be compared with it, and a stateless access token can be invalidated only by time or by state in the database.
- A user who signs in in the same second as the reactivation has to sign in again.
- A re-invite or `POST /users` over a deleted account clears the column (the account starts over).

Permissions and rules:

- Deactivation and reactivation require `users.update`, as in Directus, where the status is an ordinary user field. The escalation rules of `users.update` already apply.
- The rules are the same as for any user change (`findManageableUser`): not yourself (`403`), not the admin user (`400`), not a user whose role has permissions the caller lacks (`403`). The last active admin therefore cannot be deactivated: the admin user is untouchable for everyone.
- There is no system "AI user": AURORA acts as the caller, with the caller's permissions.
- Deactivating twice or reactivating an active account returns `409` (conditional `updateMany`; of two concurrent requests only one succeeds).
- Audit actions: `user.deactivate`, `user.reactivate`; the AURORA tools `deactivateUser` and `reactivateUser` are audited through `ToolAuditService`.
- A running chat stream (`ctx.user` is a snapshot taken by `AuthGuard` when the request started) cannot run another tool after the account is deactivated or deleted. Before every tool call, `AiToolRegistryService` reads the user (`deletedAt: null`, `deactivatedAt: null`, one primary-key query per call, no cache) with the current role and permissions, and checks and runs the tool against them. A role change mid-stream therefore applies at once. On failure it returns the error "Your account is no longer active" and audits it as a failed tool call.

`GET /users` returns `deactivatedAt` and `deactivatedById` and accepts `status=all|active|deactivated` (default `all`: the admin shows deactivated users with a label and can reactivate them).

References: Directus (`UsersService.updateMany` deletes sessions for any status other than `active`; `RemainingAdmins` check), OWASP Session Management Cheat Sheet (server-side termination of all sessions), ASVS 5.0 V7.4.2 (end sessions when an account is deactivated).

**A database outage does not sign users out.** `AuthGuard` returns `401` only for an invalid, expired or wrong token and for a user that does not exist. A database error stays `500`, and the admin does not sign the user out.

### Guards and decorators

- `@UseGuards(AuthGuard)`: verifies the JWT access token from the `Authorization` header and the password fingerprint (`sh`), and loads the user with role and permissions from the database.
- `@RequirePermission(resource, action)`: requires the permission on the role (the admin role always passes), otherwise `403`.
- `@CurrentUser('id')`: extracts the user ID from `request.user`.
- The rules of who may grant which roles and permissions are in [architecture.md](architecture.md).

### JWT payload

```json
{
   "sub": 1,
   "email": "admin@example.com",
   "type": "access",
   "jti": "uuid",
   "sh": "HMAC fingerprint of the password hash",
   "iat": 1774626593,
   "exp": 1774627493
}
```

### Environment variables

| Variable                 | Description                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`             | Signs access tokens and the password fingerprints; at least 32 characters                                                                                  |
| `JWT_REFRESH_SECRET`     | Signs refresh tokens; at least 32 characters                                                                                                               |
| `JWT_EXPIRATION`         | Access token TTL in seconds (default 3600, `.env.example` 900); a positive integer shorter than `JWT_REFRESH_EXPIRATION`, otherwise the API does not start |
| `JWT_REFRESH_EXPIRATION` | Refresh token TTL in seconds (default 604800, 7 days)                                                                                                      |

The rules are in `apps/api/src/config/env/validate.ts`, the defaults in `apps/api/src/config/env/auth.config.ts`.

`JWT_SECRET`, `JWT_REFRESH_SECRET` and `REVALIDATE_SECRET` need at least 32 characters (generate one with `openssl rand -base64 48`). The API refuses a shorter value at startup, so check the length in the Railway environments (staging and production) before you deploy.

The web's `REVALIDATE_SECRET` (Vercel, `apps/web/src/env.ts`) is the same secret with the same rule: a shorter value stops the web build and startup (`next.config.ts` imports `env`). The local `apps/web/.env` needs the value from `docker-compose.yml` (`local-dev-revalidate-secret-not-for-production`, also in `apps/web/.env.example`). A different value makes `POST /api/revalidate` answer `401`; a missing one makes it answer `500`.

---

## Frontend (admin app)

### Session state

- The session is the `AuthResponseEntity` from the API (`accessToken`, `refreshToken`, `expiresAt` as an ISO 8601 string), stored in the React Query cache under `AUTH_QUERY_KEY` (`['AUTH']`). No user data is stored with it.
- `persistQueryClient` (`@tanstack/react-query-persist-client` with a `localStorage` persister, `main.tsx`) persists only the auth query, for up to `REFRESH_TOKEN_TTL_MS` (7 days, the refresh token lifetime).
- The localStorage key `auth-latest-session` (`LATEST_SESSION_STORAGE_KEY`) holds the newest session any tab of the origin received. It is written synchronously on every change, unlike the persisted query cache, which is written with a delay. It tells a tab which refresh token is still valid after another tab rotated it.
- The signed-in user's profile comes from `GET /users/me` (`api.users.queries.me`), which `useAuth` (`hooks/useAuth.ts`) loads while a session exists.

Helpers in `features/auth/auth-query.ts`:

| Helper                        | Purpose                                                                                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getAuthSession`              | Reads the session from the query cache                                                                                                                                                             |
| `saveAuthSession`             | Writes the session to the query cache and to `auth-latest-session`                                                                                                                                 |
| `readLatestStoredSession`     | Reads and validates `auth-latest-session`                                                                                                                                                          |
| `endAuthSession`              | Signs the tab out: sets the session to `null`, removes every other query and all mutations, notifies `onAuthSessionEnd` listeners, removes `auth-latest-session` unless it belongs to another user |
| `restoreLatestStoredSession`  | On page load, replaces the restored session with `auth-latest-session` when nothing was restored, the stored one is newer, or it belongs to another user                                           |
| `syncWithLatestStoredSession` | Signs the tab out when another tab signed out or signed in another user                                                                                                                            |
| `onAuthSessionEnd`            | Registers a listener for state outside the query cache (for example the AURORA chats)                                                                                                              |

`endAuthSession` takes a reason: `logout` (the user signed out) or `ended` (expired, revoked, ended in another tab). After a `logout` the login page has no `redirect`, so the next person signing in on the device starts at the dashboard.

### Login flow

1. The user fills in the email and password in `LoginForm`.
2. `useAuthLogin` (`features/auth/hooks/useAuthLogin.ts`) sends `POST /auth/login`.
3. On success it calls `saveAuthSession(data)` with the response and shows a toast.
4. `protectRoutes` sees the session and navigates from the login page to its `redirect` search parameter (checked by `getSafeRedirect`) or to `/`.
5. `refreshAccessToken` sees the new `expiresAt` and schedules a refresh.

On `429` the hook exposes `rateLimitError` with `retryAfterSeconds` from the API (900 if the API sends none).

### Side effects

`main.tsx` starts these after the persisted cache has been restored (see [Page load](#page-load)).

#### `protectRoutes`

- A `QueryObserver` on the auth query and a router `onBeforeLoad` subscription call the same check.
- No session and a non-public path: navigate to `/login` with `redirect` set to the current page (unless the reason was `logout`).
- A session and a public path (`/login`, `/forgot-password`, `/reset-password…`, `/invitation/…`): navigate to the safe `redirect` or `/`.

#### `refreshAccessToken`

- A `QueryObserver` on the auth query. When `expiresAt` changes, it sets a timer for **5 minutes before expiry** (`REFRESH_BEFORE_MS`); if that time has passed, it refreshes at once.
- It also reads the current session once at start, because the observer reports only changes.
- The timer calls `refreshSession` (see [Refresh in the admin](#refresh-in-the-admin)). A failed attempt keeps the session; the next request answered `401` tries again.
- When the session becomes `null`, it clears the timer.

#### `syncSessionAcrossTabs`

- Listens to the `storage` event, which fires only in the other tabs of the origin.
- On a change of `auth-latest-session` it calls `syncWithLatestStoredSession`: the tab signs out when the other tab signed out or signed in a different user (its cached data belong to the previous user). A newer session of the same user is taken over on the next refresh.

### Refresh in the admin

`refreshSession` (`utils/axios.ts`) is shared by the refresh timer, the `401` interceptor and `apiFetch`:

- **Single flight across tabs.** Concurrent calls share one request (`createSingleFlight`, `utils/singleFlight.ts`), and the run holds the Web Lock `auth-refresh`, so the tabs refresh one after another. Without `navigator.locks` it is single-flight within the tab only.
- **Takes over another tab's session.** Before sending, it reads `auth-latest-session`. If another user signed in elsewhere, the tab signs out. If the stored session of the same user is newer and its access token is still valid, the tab saves and uses it instead of sending a refresh token that is already revoked.
- **Request.** `POST /auth/refresh` through the plain `axios` instance (not `api`, to avoid the interceptor), with a 10 s timeout. The lock wait times out after 20 s.
- **Result.** Success: `saveAuthSession`. `401`: `endAuthSession` and the result is `null`. Any other failure (network, timeout) rejects and keeps the session.

### API client interceptors

The `api` axios instance (`utils/axios.ts`) is the client of all generated endpoints (`api/kubbClient.ts`).

#### Request interceptor

Adds `Authorization: Bearer <accessToken>` from the auth cache and `Accept-Language` from the UI language.

#### Response interceptor (401)

- `/auth/*` requests are passed through: they answer `401` for wrong credentials or tokens, never for an expired access token.
- If the failed request used an older token than the one in the cache (a refresh finished meanwhile), it is retried once with the current token. Otherwise `refreshSession` runs and the request is retried once with the new token.
- If no token can be obtained, the error is thrown (the session has already ended if the API rejected the refresh token).
- A retried request answered `401` again ends the session (`_retried` flag).

`apiFetch` applies the same headers and the same refresh-and-retry to `fetch`, which the AURORA chat transport needs for streaming responses.

### Logout flow

1. `useAuth().logout()` calls `revokeSession`, which sends `POST /auth/logout` with the newest refresh token of the user (its own or a newer one from `auth-latest-session`). It holds the `auth-refresh` lock, so no refresh rotates the token meanwhile.
2. Whether the revoke succeeds or fails, the tab calls `endAuthSession({ reason: 'logout' })`; a token that could not be revoked expires on its own.
3. `endAuthSession` removes `auth-latest-session`, so the other tabs of the same user sign out too.
4. `protectRoutes` sees the `null` session and navigates to `/login`.

**Changing your own password** also ends the current session (the API revokes all sessions). The profile page calls `endAuthSession({ reason: 'logout' })` without a logout request and shows a toast; the login page opens.

### Route protection

There are two mechanisms (defense in depth):

1. **Synchronous guard:** `beforeLoad` of the `_authenticated` route (`routes/_authenticated.tsx`) redirects to `/login` when there is no session.
2. **Reactive guard:** the `protectRoutes` side effect handles changes of the session at runtime.

**Route permissions.** The single source is `ROUTE_PERMISSIONS` in `apps/admin/src/utils/routePermissions.ts` (route → `{ resource, action }`: list and detail `read`, the create page `create`). It is used by:

- `beforeLoad` of each route (`requireRoutePermission`; a role without the permission is redirected to the dashboard),
- the navigation (`useNavItems` hides what the role cannot open),
- the AURORA client tools `navigateTo` and `openEntity`.

Create, edit, delete, publish and move buttons are shown according to `usePermission`. Without `publish`, the editor of a published record is read-only (`useEditLock`). A route guard does not authorize data (TanStack Router docs): the API checks every request itself; the admin only hides what would end with `403`.

### Page load

1. `persistQueryClient` restores the auth query from localStorage.
2. When the restore promise resolves, `main.tsx` calls `restoreLatestStoredSession`, which corrects the restored session with `auth-latest-session` (see the helper table).
3. It then starts `protectRoutes`, `refreshAccessToken`, `syncSessionAcrossTabs` and `startAdminEvents`.
4. `refreshAccessToken` schedules or runs a refresh based on `expiresAt`; `protectRoutes` redirects if needed.

### Diagram

```
[Login]
  LoginForm → useAuthLogin → POST /auth/login → { accessToken, refreshToken, expiresAt }
  → saveAuthSession: query cache ['AUTH'] + localStorage 'auth-latest-session'
  → persister writes ['AUTH'] to localStorage
  → protectRoutes: navigate to redirect or /
  → refreshAccessToken: timer at expiresAt − 5 min
  → useAuth: GET /users/me (separate query)

[Refresh: timer or 401]
  refreshSession (single flight, Web Lock 'auth-refresh')
  → newer session of the same user in 'auth-latest-session'? → use it
  → otherwise POST /auth/refresh → saveAuthSession → timer rescheduled
  → 401 → endAuthSession → protectRoutes → /login?redirect=…

[401 on an API call]
  → request used an older token? → retry once with the current token
  → otherwise refreshSession → retry once with the new token
  → 401 again → endAuthSession

[Logout]
  → revokeSession: POST /auth/logout (newest refresh token)
  → endAuthSession({ reason: 'logout' }): session null, queries removed, 'auth-latest-session' removed
  → other tabs: storage event → syncWithLatestStoredSession → endAuthSession
  → protectRoutes → /login

[Page load]
  → persister restores ['AUTH']
  → restoreLatestStoredSession
  → protectRoutes, refreshAccessToken, syncSessionAcrossTabs, startAdminEvents
```
