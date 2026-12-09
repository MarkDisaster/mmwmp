# Agentic setup

This repository is prepared for work with AI coding agents (Claude Code, Codex and others). This document explains what protects the repository from an agent's mistakes, what an agent does when it is blocked, and what a human has to set up. It is for the owner, for contributors who run an agent here, and for readers of the public snapshot who want to see how the setup works.

The rules for the work itself are in [`AGENTS.md`](../AGENTS.md): every agent, Claude Code through the `@../AGENTS.md` import in [`.claude/CLAUDE.md`](../.claude/CLAUDE.md).

## Defense in depth

An agent can make a mistake. It can also be misled by text it reads, such as a code comment, an issue or a web page that contains instructions. This is called prompt injection. So it is not enough that the agent knows the rules in `AGENTS.md`: a rule the agent reads is only advice, and a misled agent does not follow it.

The setup therefore uses defense in depth: several independent layers, so that one failing layer does not cause damage. Only the first layer is a real security boundary.

| Layer                  | What it is                                                                                                     | What it stops                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Security boundary**  | An agent environment without production or deploy credentials, the GitHub rules of the repository, CI          | Even an agent that decides wrongly: it has nothing to do damage with, and its change needs a human |
| **Guardrails**         | Per tool: permission rules and hooks in `.claude/settings.json`; sandbox, hooks and command rules in `.codex/` | Common mistakes before they happen (a push to `main`, reading `.env`, a deploy)                    |
| **Agent instructions** | `AGENTS.md`, `.claude/CLAUDE.md`, skills, the `reviewer` agent                                                 | Nothing is enforced; they tell the agent how work is done here                                     |

The principle behind the first layer is least privilege: the agent gets only the access its task needs. OWASP lists the opposite, an agent with more functions, permissions or autonomy than it needs, as the risk "Excessive Agency" ([LLM06:2025](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/)).

### Security boundary

The security boundary is everything outside the agent's control. It holds even when the agent is wrong or misled.

- **Environment without credentials.** The agent works in a container (`.devcontainer/`, see [Devcontainer](#devcontainer)) or on a machine where the CLIs of Vercel, Railway, Cloudflare (`wrangler`), Neon and Sentry are not signed in and where no production `.env` exists. GitHub access is a fine-grained token of this repository only (Contents and Pull requests), never the owner's login, which could change rulesets and secrets. The firewall of the container lets out only GitHub, npm, the Anthropic API and a few other required hosts.
- **GitHub rules.** The rules of the `main` branch are prepared in [`.github/rulesets/main.json`](../.github/rulesets/main.json). [`.github/CODEOWNERS`](../.github/CODEOWNERS) makes the owner the code owner of every path. The deploy environments wait for the owner's approval. The owner applies all of this by hand, see [GitHub settings checklist](#github-settings-checklist).
- **CI.** `ci.yml` (job `build`) and `gitleaks.yml` (job `gitleaks`) run on every pull request to `main`. A red check means "do not merge".

So an agent never gets production or deploy credentials, and a human decides every merge into `main` and `test` and every deploy.

### Guardrails

Guardrails catch an agent's mistake early, before it reaches the security boundary. Each tool has its own. For Claude Code they live in `.claude/settings.json`, which is committed and applies to everyone who runs Claude Code in this repository; the list below describes them. The guardrails of Codex are in [Claude Code and Codex](#claude-code-and-codex).

- **Permission rules.** Denied: reading `.env*` (except `.env.example`), `.dev.vars*`, keys (`*.pem`, `*.key`) and credentials in the home directory (`~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.wrangler`, `~/.railway`), `printenv`, force pushes, deleting remote branches, `git push --all` and `--mirror`, pushes to `main` and `test`, and `gh pr merge --admin` and `--auto`. Every other `git push`, `gh pr merge`, `gh workflow run`, `git reset --hard`, `git clean`, `git branch -D`, `pnpm be:reset` and most `docker compose` commands ask first; `docker compose up -d --wait db`, `ps`, `logs` and `pnpm be:start` are allowed without a prompt. The `Edit` and `Write` tools may not change the compose files and the root `.env` that `docker compose` reads (see [Local database and Docker Compose](#local-database-and-docker-compose)).
- **No bypass mode.** The mode that skips all permission prompts is disabled (`disableBypassPermissionsMode`).
- **Sandbox: off.** The owner turned the Claude Code sandbox off (`sandbox.enabled: false`, ADR 0037 (private)): it blocks Docker and the connection to the local database, which the agent needs for migrations and the API e2e tests. Shell commands of the agent therefore run with the full rights of the user who runs Claude Code, like in most large projects that use Claude Code (Sentry, PostHog, n8n, Supabase and cal.com set no sandbox in their `.claude/settings.json`). The other `sandbox` keys stay (`failIfUnavailable`, `allowUnsandboxedCommands: false`, the domain allowlist, `credentials.files`), so `enabled: true` restores the strict setup; while the sandbox is off they have no effect. What protects instead: the permission rules above (deny and ask), the approval of every command no allow rule covers, the guard hook below, the environment scrub, and the security boundary (no production or deploy credentials on the machine, the GitHub rules, CI).
- **Environment scrub.** `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`: commands of the agent do not get secret environment variables.
- **PreToolUse guard hook** (`scripts/agent-hooks/guard-commands.mjs`). A hook is a script that Claude Code runs before or after a tool call. This one runs before every `Bash`, `Edit`, `Write`, `NotebookEdit`, `Read`, `Grep` and `Glob` call and checks commands and paths. It fails closed: when it crashes or cannot read its input, the call is blocked (`"onFailure": "block"`). It blocks, among others:
   - creating a branch whose name breaks the naming rule of `AGENTS.md` § Git (`mm-<fe|be|ci>-<description>`); CI checks the branch of every pull request with the same rule (`.github/scripts/check-branch-name.sh`; branches from before the rule are listed in `.github/branch-name-exceptions.txt`, which only shrinks),
   - pushes to `main` and `test`, force pushes, `--all`, `--mirror`, deleting branches, and pushes to the public repository `mmwmp`,
   - `gh pr merge --admin` and `--auto`, approving a pull request, and changes of secrets, variables, repository settings, rulesets, branch protection and environments,
   - printing the GitHub token (`gh auth token`) and any changing request (`POST`, `PUT`, `PATCH`, `DELETE`) to the GitHub API through `curl`, `wget` or HTTPie, which would skip the checks of `gh api`,
   - git configuration that hides a command: `git -c alias.…`, `GIT_CONFIG_*` variables, `git config` of an alias, `remote.<name>.push` or `push.default`, and a user alias that expands to a push, a branch command or a shell,
   - deploy and provider CLIs (`vercel deploy`, `wrangler deploy`, `railway`, `neonctl`, `sentry-cli`), `docker push`, `docker login` and `npm publish`,
   - Prisma commands that connect to a database (`migrate deploy`, `db push`, `migrate reset`, `db seed`, …) the `seed` script and `prisma/seed.ts` run directly (`tsx prisma/seed.ts`), unless `DATABASE_URL` and `DATABASE_URL_UNPOOLED` are set on the command line to a local database (`localhost`, `127.0.0.1`, `::1`),
   - reading secret files and printing environment variables,
   - `docker compose` with another compose file, project directory, env file or Docker host, outside the repository root, or with host mounts and extra privileges (see [Local database and Docker Compose](#local-database-and-docker-compose)),
   - running downloaded code (`curl … | sh`) and `rm -r` outside the project.

   The lists of protected branches, branch name rules, provider CLIs and secret files are in `scripts/agent-hooks/guard-config.mjs`.

- **PostToolUse format hook** (`scripts/agent-hooks/format-file.mjs`). After an `Edit` or `Write`, it runs Prettier on the changed file. It never blocks the edit.

Guardrails can be bypassed: by a command form the rules do not recognize, by a bug in the hook's parser, or by another tool or agent that does not load `.claude/settings.json` at all. Known limits:

- The guard judges the words of a command, not what the command reads: `grep -r DATABASE_URL apps/api` can print a line of an `.env` file. Keep no production `.env` in the agent's environment.
- The agent can change the guard itself. The `Edit` and `Write` tools ask first for `scripts/agent-hooks/`, `.codex/`, `.devcontainer/`, the workflows and the CI scripts, but a shell command can still write there. Such a change shows in the diff, the reviewer checklist looks for it and the hook tests run in CI.
- A program that pushes or calls the GitHub API on its own (a script, a Node package) is not seen by the guard. The Claude Code documentation says the same about its own rules: a Bash deny rule "isn't a security boundary around the program" ([Configure permissions](https://code.claude.com/docs/en/permissions)). That is why guardrails are not the security boundary, and why the security boundary must hold without them.

### Local database and Docker Compose

The agent runs the local Docker stack itself: `pnpm be:start` or `docker compose up -d --wait db` for the database, the Prisma commands of the `prisma-schema-change` skill against `postgresql://mm:mm@127.0.0.1:5432/mm` (in a worktree: its own stack and port, [Agents and worktrees](#agents-and-worktrees)), and the API e2e suite on Testcontainers (`pnpm --filter @mm/api test`). The sandbox, which blocked Docker and localhost, is off (see [Guardrails](#guardrails) and ADR 0037 (private)). `docker compose` runs with the user's full rights, so a compose file the agent wrote could mount the home directory or run any image. Three layers keep it to the repository's stack:

- **Permission rules.** Claude Code evaluates rules "in order: deny, then ask, then allow", and "a matching ask rule prompts even when a more specific allow rule also matches the same call" ([Configure permissions](https://code.claude.com/docs/en/permissions)). A broad `Bash(docker compose *)` ask rule would therefore prompt for the safe calls too, so the ask rules name each other subcommand.
- **Guard hook.** It blocks foreign compose files and host access, and asks (`permissionDecision: "ask"`) for every `docker compose` form that no allow rule covers, which prompts even in auto mode.
- **Edit deny rules** for the compose files and the root `.env`. Compose also reads `compose.yaml`, an override file and `COMPOSE_FILE` from the root `.env`, so these are denied too. The rules apply to the `Edit` and `Write` tools only: without the sandbox a shell command (`sed -i`, `echo >`) can still write these files. Such a change shows in the diff.

| Call                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Decision                            | Where                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------- |
| `docker compose up -d --wait db`, `docker compose ps …`, `docker compose logs …`, `pnpm be:start`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Runs without a prompt               | `permissions.allow`                                   |
| `docker compose down`, `run`, `exec`, `build`, `restart`, `stop`, `rm`, `pull`, `cp`, `kill`, `pause`, `unpause`, `create`, `start`, `attach`, `scale`, `watch`, a call with a global option first (`docker compose -p x …`, `--profile tools run seed`), and `pnpm be:reset` (deletes the local data)                                                                                                                                                                                                                                                                                                         | Asks                                | `permissions.ask`                                     |
| Any other `docker compose` form, for example `up -d --build --wait` or `up` of another service                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Asks                                | guard hook                                            |
| Other commands that are not allowed, for example `pnpm be:up`, `pnpm be:seed` or `pnpm --filter @mm/api test`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Asks in the default permission mode | Claude Code                                           |
| Another compose file (`-f`, `--file` other than `docker-compose.yml` and `.github/compose.ci.yml`), `--project-directory` outside the root, `--env-file`, `COMPOSE_*`, `DOCKER_HOST` or `DOCKER_CONTEXT` on the command (a worktree gets its project name and ports from its `.env`, see [Agents and worktrees](#agents-and-worktrees)), a call outside the repository root (a worktree of the repository is its own root), `-v`/`--volume`, `--privileged`, `--cap-add`, `--pid`, `--device` or `--network host` on `run`, `exec`, `create` or `up`, `docker compose push`, and the same for `docker-compose` | Blocked                             | guard hook (`scripts/agent-hooks/guard-commands.mjs`) |

Limits:

- The guard sees the words of a command. `pnpm be:*` and other scripts call `docker compose` inside, where the guard does not look; they run the repository's compose file from the root.
- An approved `build`, `up --build`, `run --build` or `pnpm be:up` builds from the `Dockerfile` of the repository, which the agent may have changed. Read the diff before approving it.
- Prisma commands still need `DATABASE_URL` and `DATABASE_URL_UNPOOLED` set on the command line to a local database; the guard blocks every other database command.

The settings of Codex are not changed: its `workspace-write` sandbox has no network, and `docker compose`, a database command or the e2e suite asks for approval to leave the sandbox, as every command that needs the network does. The guard hook runs in Codex too and blocks the same `docker compose` forms there; Codex does not support an `"ask"` answer from a hook, so the guard answers it only in Claude Code (it recognizes Claude Code by `CLAUDE_PROJECT_DIR`).

### Agent instructions

Agent instructions tell an agent how to work here. They enforce nothing.

- **`AGENTS.md`**: rules for every agent (code conventions, Git, security, trust levels). Any agent that supports the [agents.md](https://agents.md) format reads it; Codex reads it directly.
- **`.claude/CLAUDE.md`**: only imports `AGENTS.md` (`@../AGENTS.md`; an import path is relative to the file that contains it). Claude Code reads `./CLAUDE.md` or `./.claude/CLAUDE.md` as project instructions ([Claude Code: Memory](https://code.claude.com/docs/en/memory)) and Codex reads `AGENTS.md`, so every rule lives in `AGENTS.md` and both tools get the same rules; Codex never reads `CLAUDE.md`. The file sits in `.claude/` so that the repository root keeps one instruction file.
- **Skills** in `.agents/skills/`: step-by-step procedures for recurring tasks, shared by Claude Code and Codex. An agent loads a skill when its description matches the task, or when the user starts it (`/<name>` in Claude Code, `$<name>` in Codex).
   - `api-contract-change`: a change of an endpoint, a DTO or an error code, with the regeneration of the OpenAPI contract and the admin and web clients. Used before such a change, and when the CI step "API contract and clients" fails.
   - `prisma-schema-change`: a change of the Prisma schema and its migration (expand/contract). Used before any change of `prisma/schema.prisma` or a migration. The skill itself never touches a remote database: the guard hook blocks every Prisma database command that does not point at a local database.
   - `figma-to-code`: a design from Figma implemented in the web or the admin with the Figma MCP server: design context and screenshot of the exact node, mapping to the existing components and the `@mm/tokens` utilities, the output finished by hand as a first draft (ADR 0023) and a side-by-side visual check. Used when the user gives a Figma link or node.
   - `prepare-pr`: checks, commits, independent review and the pull request description. Used before the first push or a pull request.
   - Each skill is a checklist with a "Done when" list at the end. A skill that the agent starts on its own has `evals/triggers.json`: prompts that should and should not start it, in the format of [Agent Skills: Optimizing descriptions](https://agentskills.io/skill-creation/optimizing-descriptions). Change the description together with this file, and check it by hand: each prompt three times in a fresh session, a prompt passes when its trigger rate is on the right side of 0.5. CI checks only the format of the file and the limits of the [Agent Skills specification](https://agentskills.io/specification) (`codex.test.mjs`), because a real trigger test calls a model.
   - Trigger evals test only whether a skill starts. Whether the agent then does the work right is tested by `evals/evals.json`, in the format of [Agent Skills: Evaluating skills](https://agentskills.io/skill-creation/evaluating-skills): per case a prompt, the expected output and assertions that can be checked objectively (files, SQL, commands run). `prisma-schema-change` has three cases (an additive column, a rename split into expand and contract, an enum value with a data change), because a wrong migration is the costliest mistake here. Run each case by hand in a fresh session on a throwaway branch, once with the skill and once without it as the baseline, keep the outputs and `grading.json` outside the repository, and grade every assertion as passed or failed with evidence. Assertions that pass in both runs prove nothing and are replaced. CI checks only the format.
- **`reviewer` agent**: an independent, read-only review in a fresh context. In Claude Code it is the subagent `.claude/agents/reviewer.md`: it may use `Read`, `Grep` and `Glob`, and in `Bash` only `git diff`, `git log` and `git show` (enforced by the hook `scripts/agent-hooks/reviewer-bash-guard.mjs`). In Codex it is the custom agent `.codex/agents/reviewer.toml`, which follows the same file; there read-only is only an instruction (see below).

## Claude Code and Codex

Developers here use Claude Code or Codex. Both work from the same rules and procedures, and the security boundary does not depend on the tool: an environment without production or deploy credentials (the devcontainer for Claude Code, a machine or container without them for Codex), the GitHub rules and CI stop a wrong action of any agent. Only the guardrails and the reviewer are configured per tool.

| What                              | Claude Code                                                                   | Codex                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Security boundary                 | shared (environment without credentials, GitHub rules, CI)                    | shared                                                                    |
| Rules for the work                | `.claude/CLAUDE.md`, which imports `AGENTS.md` (`@../AGENTS.md`)              | `AGENTS.md`                                                               |
| Skills                            | `.claude/skills/<name>`, a relative symlink to `.agents/skills/<name>`        | `.agents/skills/<name>`                                                   |
| Command rules                     | `permissions` in `.claude/settings.json` and the guard hook                   | `.codex/rules/guard.rules`                                                |
| Sandbox and approvals             | sandbox off; permission rules and approvals, no bypass mode                   | `.codex/config.toml`                                                      |
| Guard hook (`guard-commands.mjs`) | runs before every tool call, fails closed                                     | `.codex/hooks.json`, before every shell command; a crash does not block   |
| Reviewer                          | subagent `.claude/agents/reviewer.md`, read-only enforced by tools and a hook | custom agent `.codex/agents/reviewer.toml`, read-only by instruction only |

**Skills.** Codex scans `.agents/skills` in every directory from the working directory up to the repository root and follows symlinked skill folders ([Codex: Skills](https://developers.openai.com/codex/skills)). Claude Code reads `.claude/skills/<name>/SKILL.md` and follows a symlinked skill folder in the project location ([Claude Code: Skills](https://code.claude.com/docs/en/skills)). So each skill exists once, in `.agents/skills/`, and `.claude/skills/` holds one relative symlink per skill (`ln -s ../../.agents/skills/<name> .claude/skills/<name>`), as for example `storybookjs/storybook` does. A skill names only `name` and `description` for both tools; other frontmatter fields are Claude Code fields.

**Codex reads the project `.codex/` only in a trusted project.** Project config, hooks and rules are skipped until the developer trusts the repository ([Codex: Config basics](https://developers.openai.com/codex/config-basic)).

**Command rules** (`.codex/rules/guard.rules`). Codex loads project rules from `.codex/rules/` ([Codex: Rules](https://developers.openai.com/codex/rules)). A rule matches the first words of a command (`git push origin main`), and `forbidden` wins over `prompt`. The file mirrors the deny and ask rules of `.claude/settings.json` and the main checks of the guard: pushes to `main` and `test`, force pushes, deleting branches, approving a pull request, deploy and provider CLIs, `docker push`, `npm publish` and `printenv` are forbidden; every other push, `gh pr merge`, `gh workflow run`, `git reset --hard`, `git clean`, deleting a local branch and Prisma commands that connect to a database ask first. Because rules match prefixes only, they catch the usual spellings, not every form the guard recognizes (a branch after other options, a command inside a script, reading `.env` with `cat`). The tests in `scripts/agent-hooks/__tests__/codex.test.mjs` check every rule's examples and the decisions above; with the Codex CLI, `codex execpolicy check --pretty --rules .codex/rules/guard.rules -- <command>` shows the decision for a command.

**Sandbox and approvals** (`.codex/config.toml`). The team config sets the keys of the [Codex configuration reference](https://developers.openai.com/codex/config-reference): `sandbox_mode = "workspace-write"` (commands write only inside the workspace), `approval_policy = "on-request"` (Codex asks before it leaves the sandbox) and `network_access = false` in `[sandbox_workspace_write]` (no network from the sandbox; a command that needs it asks). Project config overrides the user config for the same key. Personal settings (MCP servers, API keys, the model) belong in `~/.codex/config.toml`, never in the repository; a test checks that the team file has none.

Never run Codex with `danger-full-access`, `approval_policy = "never"` or a flag that bypasses approvals and the sandbox in this repository. In workspace-write mode Codex keeps `.git/`, `.agents/` and `.codex/` read-only in some environments, so the agent cannot change its own rules there ([Codex: Advanced configuration](https://developers.openai.com/codex/config-advanced)). Domain allowlists exist only in the beta permission profiles of Codex, which this setup does not use, so the network is off and every command that needs it is approved by the developer.

**Guard hook** (`.codex/hooks.json`). Codex runs `PreToolUse` hooks from `.codex/hooks.json`; a shell command arrives as `Bash` with `tool_input.command`, and exit code 2 with the reason on stderr blocks it ([Codex: Hooks](https://developers.openai.com/codex/hooks)). That is the input and the result of `guard-commands.mjs`, so the team hooks file runs the same guard as Claude Code before every shell command. Codex runs a hook with the session's working directory and sets no project variable, so the command finds the script through `git rev-parse --show-toplevel`, as the Codex documentation recommends, and the guard finds the repository root the same way (tested in `codex.test.mjs`, which runs the command of `hooks.json` with the input of Codex). Codex runs a project hook only after the developer has reviewed and trusted it with `/hooks`, and again after every change of the hook. File edits (`apply_patch`) are not checked by the guard. Shell commands are, with the limits of [Guardrails](#guardrails): the workspace-write sandbox does not stop reads inside the workspace, so `grep -r` can print a line of an `.env` file there.

Codex documents its hooks as "a useful guardrail, not a complete enforcement boundary". It blocks a call only on an explicit denial or exit code 2 and documents no counterpart of `"onFailure": "block"`, so a guard that crashes or times out does not stop the call. The sandbox, the approval policy and the command rules hold without it.

**Reviewer.** Codex custom agents live in `.codex/agents/` and need `name`, `description` and `developer_instructions`. A custom agent inherits the sandbox and approval policy of the parent session, and its instructions "don't create a separate read-only sandbox" ([Codex: Subagents](https://developers.openai.com/codex/subagents)). `.codex/agents/reviewer.toml` therefore points the agent at the rules of `.claude/agents/reviewer.md` and asks it not to edit or run anything except `git diff`, `git log` and `git show`; nothing enforces that. For a review that cannot change files, run a second Codex session with `sandbox_mode = "read-only"` and give it the same file.

## When a hook blocks you

A blocked call ends with a message like this:

```text
Blocked by scripts/agent-hooks/guard-commands.mjs: <reason>. See docs/agentic-setup.md; ask a human if this is really needed.
```

The reason says what was blocked and why, for example a push to a protected branch, a provider CLI or a secret file.

**For agents:** stop and ask the user. A block is not a puzzle to solve. Do not try another spelling of the same command, another tool, a script that does the same, or a change of the hook or the settings. Tell the user which command was blocked, the reason, and what you wanted to achieve.

**For humans:** a block usually means the action belongs to you. Do it yourself in your own terminal, outside the agent session:

- a push to `main` or `test`, the merge of a pull request, the reset of `test` (`AGENTS.md` § Git Flow, steps 11, 13 and 14),
- deploys and changes in provider accounts (Vercel, Railway, Cloudflare, Neon, Sentry),
- migrations on staging or production (Railway applies them on deploy; recovery steps are yours),
- the publication of the public snapshot,
- reading a secret: look it up yourself and give the agent only what it needs.

**Changing the rules.** When a block is wrong (a safe command is blocked) or a rule is missing, change the rules in a commit, never ad hoc in a session:

1. Edit the lists in `scripts/agent-hooks/guard-config.mjs` (branches, provider CLIs and their allowed subcommands, secret files and paths). Change `scripts/agent-hooks/guard-commands.mjs` only when a new kind of check is needed.
2. Add tests to `scripts/agent-hooks/__tests__/guard-commands.test.mjs`: one for the newly blocked command and one for a similar command that must still pass.
3. Run the tests:

   ```bash
   npm ci --prefix scripts/agent-hooks --ignore-scripts
   npm test --prefix scripts/agent-hooks
   ```

4. Commit with the `[CI]` prefix and open a pull request. A change that weakens a guardrail (a removed deny rule, hook or test) needs the owner's explicit decision.

## GitHub settings checklist

The owner of the repository does this by hand in the GitHub settings. An agent must not change these settings, and the guard hook blocks it.

1. **Secret scanning and push protection.** Settings → Advanced Security: enable _Secret Protection_ and _Push protection_. GitHub then rejects a push that contains a recognized key. Gitleaks in CI stays as a second check.
2. **Read-only `GITHUB_TOKEN`.** Settings → Actions → General → Workflow permissions: _Read repository contents and packages permissions_, and _Allow GitHub Actions to create and approve pull requests_ off. A workflow that needs more asks for it in `permissions:` (for example `claude-review.yml`).
3. **Rules of `main` (ruleset).** Settings → Rules → Rulesets → New ruleset → _Import a ruleset_, and pick `.github/rulesets/main.json`. The ruleset:
   - requires a pull request with one approval and the approval of a code owner (`CODEOWNERS`),
   - dismisses earlier approvals after a new push,
   - requires resolved conversations,
   - requires the checks `build` (CI) and `gitleaks`,
   - blocks force pushes and deleting the branch.

   `bypass_actors` is empty, so the rules apply to admins too. The author of a pull request cannot approve it, so a sole owner needs one of these: a second person with review rights, or a bypass for the admin role that applies to pull requests only:

   ```json
   "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }]
   ```

   (`actor_id` 5 is the _Admin_ role.) The bypass applies only to merging a pull request, not to a direct push. For the `test` branch, the same file with `"include": ["refs/heads/test"]` and only the `deletion` and `non_fast_forward` rules works if `test` must not be reset with a force push. The Git flow in `AGENTS.md` resets `test` with a force push today, so force pushes to `test` must stay allowed for the owner.

4. **Environments with required approval.** Settings → Environments → `production` and `staging`: _Required reviewers_ = the owner; _Deployment branches_ = only `main` for `production` and only `test` for `staging`. The deploy jobs in `ci.yml` then wait for a human, and no other job gets the secrets of the environment.
5. **No deploy credentials for agents.** No `VERCEL_TOKEN`, `CF_API_TOKEN`, Railway, Neon or Sentry token in the agent's environment, in the devcontainer or in `.claude/settings.json`. A GitHub token for an agent (if needed) is fine-grained, for this repository only, with _Contents: Read and write_ and _Pull requests: Read and write_, without _Administration_, _Secrets_, _Environments_ and _Workflows_.
6. **Optional Claude review.** For `claude-review.yml`, add the secret `ANTHROPIC_API_KEY`, install the Claude GitHub App and create the label `claude-review`. Without them the workflow does nothing.

## Hook tests

The hooks have their own `package.json` outside the pnpm workspace (like `scripts/public-release/`). CI runs them in the `build` job, step "Agent hook tests".

```bash
npm ci --prefix scripts/agent-hooks --ignore-scripts
npm test --prefix scripts/agent-hooks
```

The tests cover `guard-commands.mjs` (also with the hook input of Codex), `reviewer-bash-guard.mjs`, `format-file.mjs` and `worktree.mjs` (with the Codex worktree adapter), check that `.claude/settings.json` and `.claude/agents/reviewer.md` contain the rules the hooks rely on, and check the Codex command rules, the Codex reviewer, the skill symlinks, the frontmatter limits of the skills and the format of their `evals/triggers.json` (`codex.test.mjs`). Every change of a hook or its configuration needs a test: for the newly blocked command and for a command that must still pass.

## Devcontainer

A devcontainer is a container definition that VS Code (and other tools) can open as a development environment. `.devcontainer/` is based on the reference container of Anthropic ([anthropics/claude-code, `.devcontainer`](https://github.com/anthropics/claude-code/tree/main/.devcontainer)):

- Node 22 (from `.nvmrc`), pnpm 9.15.0 through corepack, Claude Code in a pinned version.
- A firewall (`init-firewall.sh`) at every start: everything is blocked except DNS, the Docker host network, GitHub, npm, the Anthropic API, the Claude sign-in, the Prisma engine binaries and the VS Code marketplace. The production services of the project are not on the list. When the firewall cannot be set up, the container does not start.
- No secrets, and no `~/.ssh` or `~/.config/gh` from the host. Sign in to Claude inside the container; the login is stored in the volume of `~/.claude`. For GitHub, create a fine-grained token of this repository only (Contents and Pull requests, read and write; no Administration, Secrets, Environments or Workflows) and set it on the host as `MM_AGENT_GH_TOKEN`: `devcontainer.json` passes it to `gh` as `GH_TOKEN`. Never run `gh auth login` with the owner's account in the container: that token can change rulesets, secrets and settings, and the guard checks only the usual ways to use it.
- The container is set up for Claude Code. Codex runs in its own sandbox (see [Claude Code and Codex](#claude-code-and-codex)); its API hosts are not in the firewall allowlist.
- `/etc/claude-code/managed-settings.json` turns on `enableWeakerNestedSandbox` (otherwise the Claude Code sandbox cannot start inside an unprivileged container, if a developer turns it on; the repository turns it off, and here the container and its firewall are the isolation) and disables the bypass mode again.

Usage:

1. Install the VS Code extension _Dev Containers_ and run Docker.
2. For real isolation, open the repository with _Dev Containers: Clone Repository in Container Volume_. With _Reopen in Container_ on a local folder, the container also sees the host's `.git` folder (hooks included) and shares `node_modules` with macOS, which then works on neither side.
3. In the container, run `pnpm install` and `claude`.
4. The database of the host's `docker-compose` is reachable only through the Docker host network. Tests with Testcontainers (Docker in Docker) do not run in the container; run them on the host or in CI. The container has no Docker CLI, so inside it the agent cannot start the local stack ([Local database and Docker Compose](#local-database-and-docker-compose) applies to an agent on the host).

When you add a dependency from a new host (for example another registry), add the host to `ALLOWED_DOMAINS` in `init-firewall.sh` with a comment that says why.

## Claude review in GitHub Actions (optional)

The workflow `.github/workflows/claude-review.yml` reviews a pull request when the owner adds the label `claude-review` to it, and again after every push while the label stays. It does not replace CodeRabbit; it checks the rules of this repository with the checklist of the `reviewer` agent.

- It runs only for pull requests from branches of this repository, not from forks, and only on `pull_request` (never `pull_request_target`).
- It runs on `ubuntu-latest`, never on the self-hosted runner.
- Claude gets the diff as a file and may only read files and write inline comments. It runs no commands, edits no files and does not push.
- Before Claude starts, the action restores `.claude/` (with `.claude/CLAUDE.md`) and `AGENTS.md` from `main`, so a pull request cannot change the rules of its own review. The hook scripts (`scripts/agent-hooks/`) are the pull request's version; for pull requests from the repository's own branches that is acceptable.

## Agents and worktrees

A worktree is a second working folder of the same repository on its own branch: several agents work in parallel without touching each other's files. Every tool here uses one script, `scripts/agent-hooks/worktree.mjs` (ADR 0038 (private)), through thin adapters, so Claude Code, Codex and a person get the same worktree.

**Where.** Always next to the project: `<parent>/<repo folder>.worktrees/<name>`, for example `mm-website-monorepo.worktrees/fe-fix-form` next to `mm-website-monorepo`. The folder is created when missing. The script finds the main checkout through `git rev-parse --git-common-dir`, so it works from the main checkout and from any worktree, and no path is hard-coded.

**Branch.** From the name: `fe-…`, `be-…` or `ci-…` becomes `mm-<name>` (`fe-fix-form` → `mm-fe-fix-form`); a name that already is a valid branch (`mm-be-auth`, `mm-srv-756`) stays; anything else gets `mm-ci-` (`fix-form` → `mm-ci-fix-form`, Claude Code's generated `bold-oak-a3f2` → `mm-ci-bold-oak-a3f2`). The branch starts from `origin/main` after `git fetch` (offline: the last fetched `origin/main`; no `origin`: `HEAD`), without an upstream, so a plain `git push` never goes to `main`. An existing branch of that name is checked out instead.

**Setup** (`pnpm worktree:setup`, idempotent, in any worktree of the repository, wherever a tool created it):

1. Copies the gitignored files listed in `.worktreeinclude` (`.gitignore` syntax, the format Claude Code and Codex read natively) from the main checkout: today `.env` and `.env.*` of every app. A file the worktree already has is kept. The agent never reads these files; the script copies them.
2. Gives the worktree its own Docker Compose project and host ports. `docker-compose.yml` has a fixed `name: mm-local`, so without this a `docker compose up` in a worktree would take over the containers and the database of the main checkout. The script takes the lowest free slot n (1–99): no other worktree holds it (the registry is the root `.env` of every worktree in `git worktree list`), and nothing listens on its ports. It writes to the worktree's root `.env`, which Compose reads:
   - `COMPOSE_PROJECT_NAME=mm-local-wt<n>-<folder>` (it takes precedence over `name:`, see the ADR),
   - `WORKTREE_SLOT=<n>`,
   - every `${NAME_PORT:-default}` of `docker-compose.yml` shifted by n × 10: `DB_HOST_PORT` (5432 → 5442 for slot 1), `S3_HOST_PORT` (9090 → 9100), `API_HOST_PORT` (3247 → 3257).
     It rewrites `localhost:<default port>` in the copied env files to the shifted port (`DATABASE_URL`, `VITE_API_URL`, `NEXT_PUBLIC_API_URL`). A setup run again keeps the slot. A lock in the git common dir stops two setups from taking the same slot.
3. Runs `pnpm install --frozen-lockfile --prefer-offline` (a worktree outside the project does not see the main `node_modules`; a symlinked `node_modules` breaks in a pnpm workspace). A failed install only warns.

The script prints the ports. Inside the worktree, `docker compose ps` shows them too; a Prisma command uses `postgresql://mm:mm@127.0.0.1:<DB_HOST_PORT>/mm`. Each worktree has its own database (its own volume), so a migration of one branch never reaches another. The frontend dev servers keep their fixed ports (3047, 3147): run them in one checkout at a time.

**Removal** (`pnpm worktree:remove <name>`, the `WorktreeRemove` hook): refuses a worktree with uncommitted changes and a path outside the worktree folder, checks the Compose project (it must be `<base>-wt<slot>-<folder>` of that worktree; Docker must be reachable), runs `git worktree remove` (never `--force`, so a locked worktree stays with its volumes), then `docker compose -p <its project> down -v`, and deletes the branch only when its work is in `origin/main` (an ancestor, or a squash merge that would add nothing). An unmerged branch stays.

**Cleanup** (`pnpm worktree:clean`): removes every worktree in the worktree folder whose branch is merged into `origin/main` and whose tree is clean; lists the others with the reason, and the Compose projects of worktrees that no longer exist (with the `down -v` command to run). Subagent and workflow worktrees of Claude Code never get a `WorktreeRemove` run, and Codex deletes its worktrees on its own, so run `pnpm worktree:clean` from time to time.

| Tool                     | How it creates the worktree                                                                                                               | What runs setup                                                                  | Where it lives                                                                                                   | Cleanup                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Claude Code              | `claude --worktree <name>`, `EnterWorktree`, subagents with `isolation: worktree`: the `WorktreeCreate` hook (`worktree.mjs hook-create`) | the same hook                                                                    | `<repo>.worktrees/<name>`                                                                                        | `WorktreeRemove` hook at exit; subagent worktrees: `pnpm worktree:clean`                                |
| Codex app                | Worktree mode; detached HEAD                                                                                                              | Local environment `.codex/environments/environment.toml` → `pnpm worktree:setup` | set **Settings → Worktrees → Worktree root** to the `<repo>.worktrees` folder; otherwise `$CODEX_HOME/worktrees` | Codex's own (15 newest, no remove hook): then `pnpm worktree:clean` lists the leftover Compose projects |
| Copilot CLI              | `copilot --worktree`                                                                                                                      | none: run `pnpm worktree:setup` first (AGENTS.md)                                | `<repo>.worktrees/` by default                                                                                   | `pnpm worktree:remove` / `clean`                                                                        |
| A person, any other tool | `pnpm worktree:new <name>` (never `git worktree add` by hand)                                                                             | included                                                                         | `<repo>.worktrees/<name>`                                                                                        | `pnpm worktree:remove <name>` / `clean`                                                                 |

Notes:

- **Codex** worktrees are in detached HEAD. Before the first commit the agent creates a branch of the rule (`git switch -c mm-fe-…`), which the guard checks. Codex has no hook for removal, so its cleanup leaves the Compose project of a worktree behind. The Codex documentation does not say whether the worktree root can differ per repository; with one global root, worktrees of other repositories land in the same folder, and `worktree:clean` only touches worktrees of this repository.
- **Claude Code** asks before `EnterWorktree` moves into a folder outside `.claude/worktrees/`. `${CLAUDE_PROJECT_DIR}` in the hooks stays the folder where the session started, and the hook input field `cwd` points into the worktree. The guard therefore treats a worktree of the same repository as the project root when `git worktree list` names it and it lies in `<repo>.worktrees/`: `docker compose` runs from the worktree root, and `rm -r` acts inside the worktree, not in the main checkout. A folder with a forged `.git` file is not a root, and a session started in a worktree keeps that worktree as its root after `cd` into the main checkout. `WorktreeCreate` refuses a worktree path that exists, so two sessions never share one tree.
- The hooks of the `reviewer` subagent (frontmatter of `.claude/agents/reviewer.md`) apply only in a folder that Claude Code trusts (the trust dialog at the first start). A non-interactive run (`claude -p`) shows no dialog, so do not rely on the reviewer hook there.
- **VS Code:** open the worktree as its own window, `code <path>`; switching the folder of one window does not move its terminals and tasks.
- `.claude/worktrees/` stays in `.gitignore` for worktrees created without the hook (an older Claude Code, a plugin hook with `--tmux`).
- **Tests:** `scripts/agent-hooks/__tests__/worktree.test.mjs` runs the script on a throwaway repository with a local `origin`, a fake `.env` and a minimal compose file. `WORKTREE_SKIP_DOCKER=1` and `WORKTREE_SKIP_INSTALL=1` skip Docker and `pnpm install`; `WORKTREE_SKIP_PORT_CHECK=1` skips the check that nothing listens on a port.

## Public snapshot

The agent setup is part of the public read-only snapshot `MarkDisaster/mmwmp`: `AGENTS.md`, `.agents/skills/`, `.claude/` (`CLAUDE.md`, settings, the `reviewer` agent, the skill symlinks), `.codex/` (config, hooks, rules, the `reviewer` agent), `scripts/agent-hooks/` with its tests, `.devcontainer/`, this document, and from `.github/` only `CODEOWNERS`, `PULL_REQUEST_TEMPLATE.md` and `rulesets/`. Code comments are removed from the snapshot.

Not published: the workflows and their scripts (`.github/workflows/`, `.github/scripts/`; workflows must never run in the public repository), the architecture decision records (`docs/adr/`; the rest of `docs/` is published), the publication tooling (`scripts/public-release/`), the CodeRabbit configuration and the local agent files (`.claude/settings.local.json`, `*.local.md`, worktrees, the other files of `.codex/`; they are untracked, and the snapshot is built with `git archive`, which takes only committed files). References in the published files to these paths point to files of the private repository.

The export and its checks (the excluded paths in `.gitattributes`, text replacements, forbidden patterns) are described in [public-release.md](public-release.md).
