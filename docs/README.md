# Documentation

This index lists the developer documentation of the monorepo and the kind of question each document
answers. The documents follow the [Diátaxis](https://diataxis.fr/) types: how-to guides for tasks,
reference for facts you look up, and explanation for how and why the system works as it does. When
a document and the code disagree, the code is right: fix the document in the same pull request.

## How-to guides

- [Development](development.md): set up the repository, run the apps and tests, run the local
  backend in Docker, write database migrations, add an AI chat tool or a queue, Git hooks.
- [Admin deploy to Cloudflare Pages](cloudflare-pages-deploy.md): the Pages project and a manual
  deploy of the admin.
- [Public snapshot](public-release.md): build, check and publish the public snapshot of `main`.

## Reference

- [Configuration](configuration.md): environment variables and runtime settings of the API, the web
  and the admin.
- [CI and deployment](ci.md): GitHub Actions workflows and jobs, the API image, and how each app
  deploys.
- [Tooling](tooling.md): Prettier, ESLint, Turbo, the API contract and generated clients, Knip.
- [Secret scanning](secret-scanning.md): gitleaks in CI, fake values in tests, exceptions, findings.
- [Apps](apps.md): stack, folder structure, code conventions (function style, file placement) and
  code patterns of the API, the admin and the web.
- [Authentication and sessions](auth-architecture.md): tokens, endpoints, limits and the session
  handling of the admin.
- [Sentry error reporting](sentry.md): what is reported, privacy, variables, verification.
- [Runner game scores](runner-game.md): score rules, leaderboard and the cleanup job.
- [ERD](erd.dbml): the database schema in DBML for [dbdiagram.io](https://dbdiagram.io).

## Explanation

- [Architecture](architecture.md): hosting, data model, API modules and the cross-cutting rules
  (ordering, trash, preview, permissions, limits, errors, background jobs).
- [AI chat (AURORA)](ai-chat.md): how a chat turn runs and how the tool registry enforces
  permissions and approvals.
- [Concurrent editing](concurrency.md): row locks, record versions, the edit lock and the live
  refresh of the admin.
- [Design system](design-system.md): tokens, shared packages, Storybook on Chromatic and the
  component metadata for agents.
- [Agentic setup](agentic-setup.md): how the repository is protected from the mistakes of AI coding
  agents (security boundary, guardrails, agent instructions) for Claude Code and Codex.
- Architecture decision records (private): one record per architectural decision, with its
  context and consequences.
