import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as config from '../guard-config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '../../..');

const settings = JSON.parse(readFileSync(join(projectRoot, '.claude', 'settings.json'), 'utf8'));
const scriptOf = (hook) => (hook.args?.[0] ?? '').replace('${CLAUDE_PROJECT_DIR}', projectRoot);

function matches(rule, command) {
   const pattern = /^Bash\((.*)\)$/.exec(rule)?.[1];
   if (pattern === undefined) return false;
   const source = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')
      .replace(/ \.\*$/, '(?: .*)?');
   return new RegExp(`^${source}$`, 's').test(command);
}

function decision(command) {
   for (const kind of ['deny', 'ask', 'allow']) {
      if ((settings.permissions[kind] ?? []).some((rule) => matches(rule, command))) return kind;
   }
   return 'none';
}

describe('.claude/settings.json', () => {
   it('runs the command guard before every tool that reads, writes or runs, and blocks when it fails', () => {
      const guardHooks = (settings.hooks.PreToolUse ?? []).flatMap((group) =>
         group.hooks
            .filter((hook) => scriptOf(hook) === join(here, '..', 'guard-commands.mjs'))
            .map((hook) => ({ matcher: group.matcher, hook })),
      );
      expect(guardHooks).toHaveLength(1);
      const [{ matcher, hook }] = guardHooks;
      expect(matcher.split('|')).toEqual(
         expect.arrayContaining(['Bash', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Grep', 'Glob']),
      );
      expect(hook).toMatchObject({ type: 'command', command: 'node', onFailure: 'block' });
   });

   it('creates and removes worktrees through worktree.mjs (docs/agentic-setup.md § Agents and worktrees)', () => {
      const script = join(here, '..', 'worktree.mjs');
      for (const [event, command] of [
         ['WorktreeCreate', 'hook-create'],
         ['WorktreeRemove', 'hook-remove'],
      ]) {
         const hooks = (settings.hooks[event] ?? []).flatMap((group) => group.hooks);
         expect(hooks).toHaveLength(1);
         expect(scriptOf(hooks[0])).toBe(script);
         expect(hooks[0]).toMatchObject({ type: 'command', command: 'node' });
         expect(hooks[0].args[1]).toBe(command);
      }
      expect(decision('pnpm worktree:new fe-fix-form')).toBe('allow');
      expect(decision('pnpm worktree:setup')).toBe('allow');
      expect(decision('pnpm worktree:remove fe-fix-form')).toBe('ask');
      expect(decision('pnpm worktree:clean')).toBe('ask');
   });

   it('runs Prettier after Edit and Write without blocking', () => {
      const [group] = settings.hooks.PostToolUse ?? [];
      expect(group?.matcher.split('|')).toEqual(expect.arrayContaining(['Edit', 'Write']));
      expect(group?.hooks.map(scriptOf)).toEqual([join(here, '..', 'format-file.mjs')]);
      expect(group?.hooks[0]?.onFailure).toBeUndefined();
   });

   it('denies .env* with the .env.example exception after it, key files and ~/.ssh', () => {
      const deny = settings.permissions.deny;
      expect(deny.indexOf('Read(.env*)')).toBeGreaterThanOrEqual(0);
      expect(deny.indexOf('Read(!.env.example)')).toBeGreaterThan(deny.indexOf('Read(.env*)'));
      expect(deny).toEqual(
         expect.arrayContaining([
            'Read(**/*.pem)',
            'Read(**/*.key)',
            'Read(.dev.vars*)',
            'Read(~/.ssh/**)',
         ]),
      );
   });

   it('asks before every push and denies force pushes and pushes to every protected branch', () => {
      expect(settings.permissions.ask).toContain('Bash(git push *)');
      expect(settings.permissions.deny).toEqual(
         expect.arrayContaining([
            'Bash(git push --force *)',
            'Bash(git push -f *)',
            'Bash(git push * --force*)',
            ...config.PROTECTED_BRANCHES.flatMap((branch) => [
               `Bash(git push * ${branch})`,
               `Bash(git push * ${branch} *)`,
               `Bash(git push *:${branch})`,
               `Bash(git push *refs/heads/${branch}*)`,
            ]),
            'Bash(gh pr merge * --admin*)',
            'Bash(gh pr merge * --auto*)',
         ]),
      );
   });

   it('has no rule ending in `:*` after an argument (it would match every push)', () => {
      const rules = [...settings.permissions.deny, ...settings.permissions.ask];
      expect(rules.filter((rule) => /^Bash\(git push .+ :\*\)$/.test(rule))).toEqual([]);
   });

   it('turns bypassPermissions off', () => {
      expect(settings.permissions.disableBypassPermissionsMode).toBe('disable');
   });

   it('keeps the sandbox off with the strict keys in place', () => {
      expect(settings.sandbox).toMatchObject({
         enabled: false,
         failIfUnavailable: true,
         allowUnsandboxedCommands: false,
      });
      expect(settings.sandbox.credentials?.files).toEqual(
         expect.arrayContaining([{ path: '~/.ssh', mode: 'deny' }]),
      );
   });

   it.each([
      ['docker compose up -d --wait db', 'allow'],
      ['docker compose ps', 'allow'],
      ['docker compose ps -a', 'allow'],
      ['docker compose logs', 'allow'],
      ['docker compose logs -f api', 'allow'],
      ['pnpm be:start', 'allow'],
      ['pnpm be:reset', 'ask'],
      ['docker compose down', 'ask'],
      ['docker compose down -v', 'ask'],
      ['docker compose run --rm --build seed', 'ask'],
      ['docker compose exec db psql -U mm', 'ask'],
      ['docker compose build api', 'ask'],
      ['docker compose restart api', 'ask'],
      ['docker compose stop', 'ask'],
      ['docker compose rm -f', 'ask'],
      ['docker compose pull', 'ask'],
      ['docker compose cp api:/tmp/x .', 'ask'],
      ['docker compose kill', 'ask'],
      ['docker compose pause', 'ask'],
      ['docker compose create', 'ask'],
      ['docker compose start', 'ask'],
      ['docker compose -p other up -d --wait db', 'ask'],
      ['docker compose --profile tools run seed', 'ask'],
      ['docker compose up -d --build --wait', 'none'],
      ['docker compose up -d --wait api', 'none'],
   ])('%s: %s', (command, expected) => {
      expect(decision(command)).toBe(expected);
   });

   it('denies edits of every compose file that `docker compose` could read', () => {
      expect(settings.permissions.deny).toEqual(
         expect.arrayContaining(
            [
               'docker-compose.yml',
               'docker-compose.yaml',
               'docker-compose.override.yml',
               'docker-compose.override.yaml',
               'compose.yml',
               'compose.yaml',
               'compose.override.yml',
               'compose.override.yaml',
               '.github/compose.ci.yml',
               '.env',
            ].map((file) => `Edit(/${file})`),
         ),
      );
   });

   it('does not open the Docker socket or every Unix socket if the sandbox is turned back on', () => {
      const sockets = settings.sandbox.network?.allowUnixSockets ?? [];
      expect(sockets.filter((path) => path.includes('docker.sock'))).toEqual([]);
      expect(settings.sandbox.network?.allowAllUnixSockets).not.toBe(true);
   });

   it('strips credentials from the environment of subprocesses', () => {
      expect(settings.env).toMatchObject({ CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' });
   });
});

describe('.claude/agents/reviewer.md', () => {
   const agent = readFileSync(join(projectRoot, '.claude', 'agents', 'reviewer.md'), 'utf8');
   const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(agent)?.[1] ?? '';

   it('has only read tools and Bash', () => {
      expect(/^tools: (.+)$/m.exec(frontmatter)?.[1]).toBe('Read, Grep, Glob, Bash');
   });

   it('guards Bash with the allowlist hook and blocks when the hook fails', () => {
      expect(frontmatter).toContain("matcher: 'Bash'");
      expect(frontmatter).toContain('scripts/agent-hooks/reviewer-bash-guard.mjs');
      expect(frontmatter).toContain('onFailure: block');
   });
});
