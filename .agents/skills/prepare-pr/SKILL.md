---
name: prepare-pr
description: Verifies a finished branch and prepares its pull request to main. Runs the checks of the touched apps, checks the commits against the repository rules, runs the independent reviewer and fills the PR template with the title and description. Use before the first push of a branch, or when the user asks to finish the task, make it ready for review, open a PR or write its description. Never pushes, opens or merges anything without the user. Not for answering review comments on an open PR, rebasing an already pushed branch or merging into test.
---

# Prepare a pull request

Rules: `AGENTS.md` § Git, § After edits, § Git Flow and § Commit messages, `.github/PULL_REQUEST_TEMPLATE.md`. This skill is the order of work and what past reviews caught; it does not repeat the rules.

Copy this checklist into your answer and tick it off as you go:

```text
- [ ] 1. Branch: on top of origin/main, one task
- [ ] 2. Checks of the touched apps, each with its result
- [ ] 3. Commits: format, order, trailer, no generated or secret files
- [ ] 4. Independent review, findings verified
- [ ] 5. PR title and description from the template
- [ ] 6. Handed over to the user (no push, no PR without them)
```

## 1. Branch

- Not `main` or `test` (the guard blocks pushes to both). `git fetch origin`, then `git log --oneline origin/main..HEAD` lists only this task's commits.
- Rebase on `origin/main` (`git rebase origin/main`) now, before the first push, instead of merging `main` into the branch. After a push the same rebase needs a force push, which the guard blocks; then it is the owner's step (`AGENTS.md` § Git Flow, step 10).
- One task per PR. A second, unrelated fix goes to its own branch.

## 2. Verify what the change touches

List the touched paths with `git diff --name-only origin/main...HEAD`. Run only what applies and report each command with its result (counts of tests, errors, warnings). Never claim a check that did not run; if one cannot run here (Docker, network), say so.

| Touched                                                                                                                                                                                    | Commands (zero errors and zero warnings)                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/api`, `packages/api-contract`, or the admin copies the API tests compare (`apps/admin/src/utils/url.ts`, `…/services/constants.ts`, `…/ai-chat/utils/writeToolCacheInvalidation.ts`) | `pnpm turbo build lint --filter=@mm/api --force`, `pnpm turbo typecheck --filter=@mm/api`, `pnpm turbo test:unit --filter=@mm/api`; e2e `pnpm --filter @mm/api test` needs Docker    |
| `apps/admin`, `packages/api-contract`                                                                                                                                                      | `pnpm turbo typecheck lint:ci test:unit --filter=@mm/admin`                                                                                                                          |
| `apps/web`, `packages/api-contract`                                                                                                                                                        | `pnpm turbo typecheck lint:ci --filter=@mm/web`, `pnpm --filter @mm/web run test:unit:fast` (the full `test:unit` when `features/runner-game` changed)                               |
| API shape                                                                                                                                                                                  | `.github/scripts/check-api-contract.sh` exits with 0 (see the `api-contract-change` skill)                                                                                           |
| `apps/api/prisma/`                                                                                                                                                                         | `.github/scripts/check-erd-sync.sh origin/main`, and the replay of the migrations on an empty database from step 6 of `.agents/skills/prisma-schema-change/SKILL.md` (read the file) |
| `.agents/`, `.claude/`, `.codex/`, `scripts/agent-hooks/`                                                                                                                                  | `npm ci --prefix scripts/agent-hooks --ignore-scripts && npm test --prefix scripts/agent-hooks`                                                                                      |
| `.github/`                                                                                                                                                                                 | `.github/scripts/check-action-pins.sh`, `.github/scripts/check-secrets-in-run.sh`                                                                                                    |
| anything                                                                                                                                                                                   | `pnpm exec prettier --check <changed files>`; `pnpm knip` is informative only                                                                                                        |

The web typecheck and build validate `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL`; prefix the commands with local values (`NEXT_PUBLIC_API_URL=http://localhost:3247 NEXT_PUBLIC_SITE_URL=http://localhost:3047`), never production ones.

## 3. Commits

- Format `[BE|FE|CI] fix|feature|test|chore|docs: <english description>`; `[CI]` for CI, tooling and review configuration; the ticket prefix only on the first commit and only when the branch name has a ticket (`mm-srv-756` gives `[SRV-756]`).
- Tests in their own commit after the fix; a test the fix forces to change stays in the fix commit (typecheck covers the specs).
- Generated contract and clients in their own `chore: regenerate …` commits; then the PR is merged with a merge commit, never squashed. Say so in the PR.
- Every agent-assisted commit ends with `Assisted-by: <tool> (<model>)`; no AI `Co-Authored-By` and no other attribution line. Fix a wrong message with a new commit or, before the first push only, `git commit --amend`.
- Nothing generated by hand (`openapi.json`, `src/api/generated/**`, `routeTree.gen.ts`, `react-docgen.json`), no `.env*`, no secrets. Quick check of the added lines, which must print nothing: `git diff origin/main...HEAD | grep -E '^\+' | grep -nE 'AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{36}|xox[abp]-[0-9A-Za-z-]{10,}|PRIVATE KEY-{5}'` (gitleaks in CI is the real check).
- Docs: the document of the touched area (`docs/README.md` lists them) and `docs/erd.dbml` after a schema change match the behaviour; a new decision gets a record in `docs/adr/`. A documented decision that changes is rewritten, not silently overridden (`AGENTS.md` § When in doubt).
- Nothing private in published files: no local paths, private project names, private links or audit IDs (`scripts/public-release/forbidden.txt`); a new internal document or workflow file is `export-ignore` in `.gitattributes` (`docs/public-release.md`). The agent setup (`AGENTS.md`, `.agents/`, `.claude/` with `.claude/CLAUDE.md`, the tracked files of `.codex/`, `scripts/agent-hooks/`, `.devcontainer/`, `docs/agentic-setup.md`) is published.

## 4. Independent review

Run the `reviewer` agent in a fresh context (Claude Code: the `reviewer` subagent; Codex: the `reviewer` custom agent, or a second session that reads `.claude/agents/reviewer.md` when custom agents are not available): give it the base (`origin/main`), the PR number or plan and what the change claims, not your conclusions. Verify each finding against the code and the official docs of the installed version before you fix it; list what it could not verify. Fixes go into new commits, and the checks of step 2 run again for what they touched.

## 5. PR description

Fill `.github/PULL_REQUEST_TEMPLATE.md`: what changed and why, how it was verified (the commands of step 2 and their results, what was not run and why), how AI was used (tool, model, which parts). Leave the box "I reviewed and understand every line of this change" unticked: only the human author ticks it. Title in the commit format, for example `[BE] fix: log the real cause when the chat stream fails`.

## 6. Hand over

Stop and ask the user before `git push` and before `gh pr create`. After the push the user requests CodeRabbit (`gh pr comment <n> --body "@coderabbitai review"`, at most 10 reviews an hour) and decides on its findings. Merging, the merge into `test` (staging deploy) and the reset of `test` are done by the owner: agents never push to `main` or `test`, never use `gh pr merge --admin` or `--auto`, and never approve a PR.

## Done when

- [ ] Every row of step 2 that applies ran, and the description reports each result or why it did not run.
- [ ] `git log --oneline origin/main..HEAD` shows only this task's commits, in the format and order of step 3, each with the `Assisted-by` trailer.
- [ ] Every reviewer finding is fixed in a new commit or reported to the user as not verified or not applicable.
- [ ] The title and the filled template are ready for the user, and nothing has been pushed.
