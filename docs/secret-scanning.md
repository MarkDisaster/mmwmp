# Secret scanning

This page describes how CI scans commits for secrets with gitleaks, how to write fake values in
tests, when an exception in `.gitleaks.toml` is allowed, and what to do when the scan finds a
secret. It is for every developer who commits to the repository.

## Gitleaks check in CI

The workflow `.github/workflows/gitleaks.yml` scans the **new commits** for secrets (keys, tokens,
passwords) and fails on a finding.

- **On a pull request to `main`** it scans the commits of the pull request (`base..head`).
- **On a manual run** (`workflow_dispatch`) it scans `origin/main..HEAD`.
- It does not scan the whole history.
- A red check on a pull request means: do not merge.
- It has no `push` trigger on purpose. Railway's "Wait for CI" waits for every workflow that runs on
  `push`, so a failing or slow scan would skip the API deploy ([ci.md](ci.md)). The check blocks the
  merge, not the deploy.
- It is a separate workflow, so the scan stays out of `ci.yml` and its deploy jobs.

**The configuration comes from the base commit of the pull request** (`git show <base>:.gitleaks.toml`),
not from the pull request branch. A pull request therefore cannot add an exception for its own
finding in the same commit. A change of `.gitleaks.toml` is judged in the review and applies from
the next pull request. When the base commit has no `.gitleaks.toml`, the workflow uses the file of
the pull request and prints a warning.

- **Tool:** the [gitleaks](https://github.com/gitleaks/gitleaks) binary, pinned to a version and a
  SHA-256 checksum per platform (from `gitleaks_<version>_checksums.txt` of the release).
  `gitleaks-action` is not used; it needs a paid licence for organizations. To update, change
  `VERSION` and the four checksums in the step "Install gitleaks".
- **Rules:** the default gitleaks rules plus the exceptions in `.gitleaks.toml`.
- **Redaction:** the log is public, so the scan runs with `--redact=100` and never prints a found
  value.

Run the same scan locally:

```bash
gitleaks git . --config .gitleaks.toml --log-opts="origin/main..HEAD" --redact=100
```

## Fake values in tests

Make a fake value obviously fake, so that nobody takes it for a leaked key and gitleaks does not
flag it:

- Name it `test-...`, `fake-...`, `dummy-...` or `...-example`, and do not use real prefixes
  (`ghp_`, `sk-`, `AKIA`, `xoxb-`).
- Never use a value that was ever valid on staging or production, or a variant of it.
- Prefer a value the test builds at runtime (`'x'.repeat(32)`) over a long literal string.

## Exceptions in `.gitleaks.toml`

An exception is allowed only for a **fake value in a test**, and it must be narrow:

1. One `[[allowlists]]` block per file: `paths` is the exact path anchored with `^...$`, not a
   directory or a glob.
2. `regexes` matches **one concrete** value, `condition = "AND"` (both the path and the value must
   match), and `targetRules` names the rule that reported the value.
3. Never add an exception for a whole path such as `**/.next/**` or `**/__tests__/**`: a real
   secret in that path would pass.
4. Write in `description` why the value is fake.

The exceptions cover the fake JWT secrets of the API unit tests
(`apps/api/src/config/env/__tests__/`) and of the e2e setup (`apps/api/test/setup/global-setup.ts`),
and the preview token test vector of the API (`apps/api/src/preview/__tests__/preview-token.spec.ts`)
and of the web (`apps/web/src/features/draft-preview/utils/__tests__/previewToken.test.ts`).

## What to do on a finding

A finding in a real file is a leaked secret, **not** a reason for an exception:

1. **Rotate the secret:** create a new one in the service, deploy it, and revoke the old one.
   Removing it in the next commit is not enough; the value stays in the Git history.
2. Then fix the commit: rewrite it on a branch that is not pushed, or add a new commit on a pushed
   branch.
3. Check in the logs of the service whether the old value was used.
4. If the value is really fake (a test vector), change it as [Fake values in tests](#fake-values-in-tests)
   describes, or add a narrow exception.

## Findings in the Git history

The scan checks new commits only. How findings in the existing history are handled (they are not
rotated and the history is not rewritten) is recorded in the
architecture decision records (private).
