# Public snapshot (`MarkDisaster/mmwmp`)

This document explains how a snapshot of `main` is built, checked and published to the public repository [`MarkDisaster/mmwmp`](https://github.com/MarkDisaster/mmwmp) as a showcase of the project, and how to run a dry run, extend the denylist and handle a secret finding; it is for the repository owner and developers who change what gets published.

The export and check tools are in `scripts/public-release/`. The workflow **Public snapshot dry run** (`.github/workflows/publish-public.yml`) only builds and checks the snapshot; it pushes nothing. The script that pushes the snapshot is outside this repository. It uses `export.sh` and `verify.sh` from here and publishes from a clean, up-to-date `main` only after a dry run and the owner's confirmation. The reasons behind these choices are in the architecture decision records (private).

## Run a dry run

1. In GitHub, open **Actions → Public snapshot dry run → Run workflow** and select the branch `main` (the job runs only on `main`). Leave `strip_comments` on unless you want to keep code comments.
2. Review the run summary: source commit, snapshot tree, number of published and left-out files, replacement rules that matched nothing, removed and kept comments, infrastructure mentions in the published documentation (README, agent instructions, `docs/`), and the gitleaks results for the history and the snapshot.
3. Download the artifact `public-snapshot` (kept 7 days) if you need the full snapshot (`snapshot.tar`) or the reports.

### Run it locally

The web builds against the same API as in CI, so set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL`, or set `SKIP_WEB_BUILD=1` to skip the web build. The work directory must not exist yet.

```bash
npm ci --prefix scripts/public-release --ignore-scripts
scripts/public-release/export.sh origin/main /tmp/public-release      # --keep-comments keeps comments
NEXT_PUBLIC_API_URL=https://api.stage.marek.media NEXT_PUBLIC_SITE_URL=https://stage.marek.media \
   scripts/public-release/verify.sh /tmp/public-release                 # SKIP_WEB_BUILD=1 skips the web build
scripts/public-release/summary.sh /tmp/public-release > /tmp/public-release/summary.md
```

`export.sh` takes `.gitattributes` from the exported commit, not from the working copy. A change to the list of excluded paths applies only after you commit it.

## What happens to the snapshot

1. **Archive.** `git archive` of the commit into an empty directory. The working copy is not used, so untracked and ignored files (`.env`, the local agent files `.claude/settings.local.json`, `.claude/*.local.md`, `.claude/worktrees/`, the other files of `.codex/`) never reach the snapshot.
2. **Excluded paths.** Paths with the `export-ignore` attribute in `.gitattributes` (the only list of excluded paths) are left out: the root `llms.txt` (input for AI agents; `apps/web/public/llms.txt` is website content and stays), `.coderabbit.yaml`, `docs/adr/`, `.github/` except `CODEOWNERS`, `PULL_REQUEST_TEMPLATE.md` and `rulesets/` (workflows and their scripts must not run in the public repository; `ci.yml` uses a self-hosted runner), the publication tools in `scripts/public-release/` and `.gitattributes` itself. The `docs/` folder is published at the same paths as in the repository, except the architecture decision records in `docs/adr/` (see ADR 0036 (private)). The script checks that none of these paths is in the snapshot.
3. **Replacements.** Text is replaced according to `replacements.txt`: the address of the private repository, the default sign-in email of the seed, comments that name a private project, and the private reference projects in `AGENTS.md` (project name and local path).
4. **Public files.** `README.md` is replaced by the public version, and `LICENSE` (PolyForm Strict 1.0.0; the script checks the exact text) and `THIRD_PARTY_LICENSES` are added. `THIRD_PARTY_LICENSES` lists the code and assets copied into the repository (shadcn/ui, the Inter and Montserrat fonts, flag-icons and others) and, appended by `verify.sh`, the licenses of the dependencies from `pnpm licenses list`.
5. **Comments.** Code comments are removed (see [Comment removal](#comment-removal)) unless the input `strip_comments` is off.
6. **Checks.** No `.env*` file except `.env.example`, and no match of the patterns in `forbidden.txt` (audit IDs in all their forms, private projects, local paths, the private email, links to Notion, staging names; tested in `forbidden.test.mjs`). A finding stops the export.
7. **Verification.** `verify.sh` runs `pnpm install --frozen-lockfile`, Prettier on the files changed by comment removal, the dependency license list, `turbo typecheck` (when the task exists) and `turbo build lint:ci test:unit` for all apps (the web with the same `NEXT_PUBLIC_*` values as in CI). The build must not change or add a published file.
8. **Secret scan.** gitleaks (version pinned and verified by checksum in the workflow) scans the whole history of the private repository for information only, and the snapshot with a blocking result.
9. **Publication** (outside this repository, after confirmation): a new commit on top of the previous snapshot in `mmwmp` (the first publication is a root commit), authored by `MarkDisaster` with a noreply address, pushed without `--force`.

## Comment removal

`strip-comments.mjs` finds comments with the parser or tokenizer of each language, not with a regular expression over the whole file, so the content of strings, template literals and JSX text stays unchanged:

- TS, TSX, JS, MJS, JSON and JSONC through the TypeScript compiler API,
- CSS through PostCSS,
- YAML through the CST of the `yaml` library,
- SQL (PostgreSQL), Prisma, Dockerfile, shell and HTML comments in Markdown through its own tokenizers.

A line that becomes empty is removed; Prettier tidies the rest.

Comments that change compilation, linting or runtime stay:

- shebang and license headers (`/*!`, `@license`, copyright),
- `@ts-expect-error`, `@ts-ignore`, `@ts-nocheck`, `/// <reference>`,
- `eslint-disable`, `eslint-enable`, `prettier-ignore`, `istanbul`/`c8`/`v8` ignore,
- bundler hints (`webpackChunkName`, `@vite-ignore`, `@__PURE__`), JSX pragmas, `@vitest-environment`,
- type JSDoc in `.js` and `.mjs` files, Dockerfile parser directives (`# syntax=`),
- the marker `// trash-ok:` (read by the trash filter test),
- a comment in an otherwise empty block (ESLint `no-empty` accepts such a block).

A JSX comment `{/* … */}` stays whole when it contains a kept directive or is next to JSX text (removing it would join two lines of text with a space).

These stay unchanged: files the build regenerates with comments (`next-env.d.ts`, `routeTree.gen.ts`), test snapshots, the lockfile, the pull request template (`PULL_REQUEST_TEMPLATE.md`; its HTML comments are hints for the author), `.env.example`, ignore files, `.toml` files and comments inside strings (the body of `DO $$ … $$` in migrations).

Known limits of the line-based handlers: in shell, a line starting with `#` inside a multi-line string is removed too; in Markdown, an HTML comment in an indented code block is removed.

Migrations without comments have a different checksum than in the private repository. The public migrations are for a new database (`pnpm be:up`), not for a database migrated from the private repository.

## Add to the denylist

- **A whole file or directory:** add the line `path export-ignore` (a directory as `directory/**`) to `.gitattributes`.
- **Text in a published file:** add a block to `scripts/public-release/replacements.txt` and a pattern to `forbidden.txt`, so the same text does not appear elsewhere.
- **A pattern that legitimately belongs to part of the product:** give it an exception `<regex> @except <path regex>`. The exception applies only to that pattern and those paths.

Verify the change with a dry run. The summary lists replacement rules that matched nothing; remove or fix them.

## Handle a secret finding

- **In the snapshot:** the publication stops. Remove the value from `main` (it belongs in an environment variable or a secret) and **rotate** it at the provider. Publish again only after that.
- **A false positive** (test data, not a secret): add an allowlist entry to `scripts/public-release/gitleaks.toml` with a comment on why the value is not secret. Always scope it to one file and one value (path AND value regex), never to a whole file, directory or rule, so another token in the same file is still reported. Do not use inline `gitleaks:allow`: it would disappear from the snapshot with the other comments.
- **In the history of the private repository** (informative report, same rules as the snapshot): the history is not published, but treat anything that was ever in git as leaked and rotate it. The history of the private repository is not rewritten.
- **In the public repository:** rotate immediately. Deleting the commit is not enough; the content may already have been cloned or forked ([GitHub: Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)).

The results of each scan are in the run summary of the dry run.

## Access to the public repository

The publication writes to `mmwmp` with a deploy key that has write access to that repository only. The private key is only on the owner's machine; there is no secret for it on GitHub, and the dry run workflow does not connect to `mmwmp`. GitHub's host keys are pinned during publication according to the [documentation](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints). The snapshot contains no workflows; keep Actions, Issues, Wiki and Projects turned off in `mmwmp`.

To rotate the deploy key:

1. Delete the deploy key in `mmwmp`.
2. Create a new key pair on the publishing machine.
3. Add the public key to `mmwmp` as a deploy key with write access.

The deploy key does not expire, so rotate it when the publishing machine changes or a leak is suspected.

## Decisions

The decisions behind the snapshot (no history, the PolyForm Strict license, removed comments, a denylist instead of an allowlist, a deploy key instead of a personal access token, a public agent setup) are recorded in the architecture decision records (private).
