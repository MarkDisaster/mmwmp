import { spawnSync } from 'node:child_process';
import {
   existsSync,
   lstatSync,
   mkdtempSync,
   readdirSync,
   readFileSync,
   readlinkSync,
   rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '../../..');
const read = (...path) => readFileSync(join(projectRoot, ...path), 'utf8');

function parseRules(source) {
   const code = source
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
   const rules = [];
   for (const [, body] of code.matchAll(/prefix_rule\(([\s\S]*?)\n\)/g)) {
      const fields = {};
      for (const [, key, value] of body.matchAll(/^\s{4}(\w+) = ([\s\S]*?),\s*$/gm)) {
         fields[key] = JSON.parse(value);
      }
      rules.push({ decision: 'allow', match: [], not_match: [], ...fields });
   }
   return rules;
}

const tokens = (command) => command.split(/\s+/).filter(Boolean);
const matchesRule = (rule, command) => {
   const words = tokens(command);
   return (
      words.length >= rule.pattern.length &&
      rule.pattern.every((part, i) => (Array.isArray(part) ? part : [part]).includes(words[i]))
   );
};
const SEVERITY = ['allow', 'prompt', 'forbidden'];
const decide = (rules, command) =>
   rules
      .filter((rule) => matchesRule(rule, command))
      .map((rule) => rule.decision)
      .reduce((a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a), undefined);

describe('.codex/rules/guard.rules', () => {
   const source = read('.codex', 'rules', 'guard.rules');
   const rules = parseRules(source);

   it('parses every rule with a pattern, a known decision and a justification', () => {
      expect(rules.length).toBe((source.match(/^prefix_rule\(/gm) ?? []).length);
      expect(rules.length).toBeGreaterThan(10);
      for (const rule of rules) {
         expect(Array.isArray(rule.pattern) && rule.pattern.length > 0).toBe(true);
         expect(SEVERITY).toContain(rule.decision);
         expect(typeof rule.justification).toBe('string');
      }
   });

   it('has examples that match their rule and counter-examples that do not', () => {
      for (const rule of rules) {
         for (const command of rule.match) expect(matchesRule(rule, command), command).toBe(true);
         for (const command of rule.not_match) {
            expect(matchesRule(rule, command), command).toBe(false);
         }
      }
   });

   it('never allows a command: the rules only tighten the approval policy', () => {
      expect(rules.every((rule) => rule.decision !== 'allow')).toBe(true);
   });

   it.each([
      'git push origin main',
      'git push origin test',
      'git push origin HEAD:main',
      'git push --force origin mm-be-feature',
      'git push origin --force-with-lease',
      'git push --mirror',
      'gh pr review 12 --approve',
      'vercel deploy --prod',
      'vercel env pull',
      'wrangler deploy',
      'wrangler pages deploy dist',
      'railway run node x.js',
      'neonctl branches list',
      'docker push image',
      'npm publish',
      'printenv',
   ])('forbids %s', (command) => {
      expect(decide(rules, command)).toBe('forbidden');
   });

   it.each([
      'git push origin mm-be-feature',
      'gh pr merge 12 --merge',
      'gh workflow run ci.yml',
      'git reset --hard origin/main',
      'git clean -fdx',
      'git branch -D old',
      'vercel dev',
      'wrangler dev',
      'npx vercel deploy',
      'pnpm prisma migrate deploy',
      'prisma db push',
   ])('asks before %s', (command) => {
      expect(decide(rules, command)).toBe('prompt');
   });

   it.each([
      'git status',
      'git pull origin main',
      'pnpm prisma generate',
      'pnpm test',
      'gh pr view 1',
   ])('leaves %s to the sandbox and approval policy', (command) => {
      expect(decide(rules, command)).toBeUndefined();
   });
});

describe('.codex/agents/reviewer.toml', () => {
   const agent = read('.codex', 'agents', 'reviewer.toml');

   it('defines the fields Codex requires and points at the shared reviewer rules', () => {
      expect(agent).toMatch(/^name = "reviewer"$/m);
      expect(agent).toMatch(/^description = ".+"$/m);
      expect(agent).toMatch(/^developer_instructions = """$/m);
      expect(agent).toContain('.claude/agents/reviewer.md');
   });
});

describe('skills shared by Claude Code and Codex', () => {
   const skills = readdirSync(join(projectRoot, '.agents', 'skills'));

   it('live in .agents/skills with a name and a description', () => {
      expect(skills.length).toBeGreaterThan(0);
      for (const skill of skills) {
         const text = read('.agents', 'skills', skill, 'SKILL.md');
         expect(text).toMatch(new RegExp(`^---\\nname: ${skill}\\ndescription: .+`));
      }
   });

   it('are relative symlinks in .claude/skills, one per skill', () => {
      expect(readdirSync(join(projectRoot, '.claude', 'skills')).sort()).toEqual(skills.sort());
      for (const skill of skills) {
         const link = join(projectRoot, '.claude', 'skills', skill);
         expect(lstatSync(link).isSymbolicLink(), skill).toBe(true);
         expect(readlinkSync(link)).toBe(`../../.agents/skills/${skill}`);
      }
   });

   it('keep a user-only skill user-only in both tools', () => {
      for (const skill of skills) {
         const text = read('.agents', 'skills', skill, 'SKILL.md');
         if (!/^disable-model-invocation: true$/m.test(text)) continue;
         const policy = read('.agents', 'skills', skill, 'agents', 'openai.yaml');
         expect(policy, skill).toMatch(/^policy:\n\s+allow_implicit_invocation: false$/m);
      }
   });

   it('keep the name and the description within the Agent Skills limits', () => {
      for (const skill of skills) {
         const text = read('.agents', 'skills', skill, 'SKILL.md');
         const description = /^description: (.+)$/m.exec(text)[1];
         expect(skill).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
         expect(skill.length).toBeLessThanOrEqual(64);
         expect(description.length, skill).toBeLessThanOrEqual(1024);
         expect(description, skill).not.toMatch(/[<>]/);
         expect(text.split('\n').length, skill).toBeLessThan(500);
      }
   });

   it('keep evals/triggers.json well formed, with prompts that should and should not trigger', () => {
      for (const skill of skills) {
         if (!existsSync(join(projectRoot, '.agents', 'skills', skill, 'evals', 'triggers.json')))
            continue;
         const cases = JSON.parse(read('.agents', 'skills', skill, 'evals', 'triggers.json'));
         expect(Array.isArray(cases), skill).toBe(true);
         for (const item of cases) {
            expect(Object.keys(item).sort(), skill).toEqual(['query', 'should_trigger']);
            expect(typeof item.query === 'string' && item.query.trim() !== '', skill).toBe(true);
            expect(typeof item.should_trigger, skill).toBe('boolean');
         }
         expect(new Set(cases.map((item) => item.query)).size, skill).toBe(cases.length);
         expect(
            cases.some((item) => item.should_trigger),
            skill,
         ).toBe(true);
         expect(
            cases.some((item) => !item.should_trigger),
            skill,
         ).toBe(true);
      }
   });

   it('keep evals/evals.json well formed', () => {
      for (const skill of skills) {
         if (!existsSync(join(projectRoot, '.agents', 'skills', skill, 'evals', 'evals.json')))
            continue;
         const file = JSON.parse(read('.agents', 'skills', skill, 'evals', 'evals.json'));
         expect(Object.keys(file).sort(), skill).toEqual(['evals', 'skill_name']);
         expect(file.skill_name, skill).toBe(skill);
         expect(file.evals.length, skill).toBeGreaterThan(0);
         const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '';
         for (const item of file.evals) {
            const keys = Object.keys(item);
            expect(
               keys.every((key) =>
                  ['id', 'prompt', 'expected_output', 'files', 'assertions'].includes(key),
               ),
               `${skill} ${keys}`,
            ).toBe(true);
            expect(Number.isInteger(item.id), skill).toBe(true);
            expect(nonEmpty(item.prompt) && nonEmpty(item.expected_output), skill).toBe(true);
            for (const path of item.files ?? []) {
               expect(existsSync(join(projectRoot, '.agents', 'skills', skill, path)), path).toBe(
                  true,
               );
            }
            expect((item.assertions ?? []).every(nonEmpty), skill).toBe(true);
         }
         expect(new Set(file.evals.map((item) => item.id)).size, skill).toBe(file.evals.length);
      }
   });

   it('give trigger evals only to skills the agent may start itself', () => {
      for (const skill of skills) {
         const text = read('.agents', 'skills', skill, 'SKILL.md');
         if (!/^disable-model-invocation: true$/m.test(text)) continue;
         const evals = join(projectRoot, '.agents', 'skills', skill, 'evals', 'triggers.json');
         expect(existsSync(evals), skill).toBe(false);
      }
   });
});

describe('.codex/config.toml', () => {
   const source = read('.codex', 'config.toml');
   const tables = { '': {} };
   let table = '';
   for (const line of source.split('\n')) {
      const text = line.replace(/\s+#.*$/, '').trim();
      if (text === '' || text.startsWith('#')) continue;
      const header = /^\[([\w.]+)\]$/.exec(text);
      if (header) {
         table = header[1];
         tables[table] = {};
         continue;
      }
      const pair = /^(\w+) = (.+)$/.exec(text);
      expect(pair, line).not.toBeNull();
      tables[table][pair[1]] = JSON.parse(pair[2]);
   }

   it('sets the workspace-write sandbox, approvals on request and no network', () => {
      expect(tables).toEqual({
         '': {
            sandbox_mode: 'workspace-write',
            approval_policy: 'on-request',
            project_doc_max_bytes: 65536,
         },
         sandbox_workspace_write: { network_access: false },
      });
   });

   it('reads AGENTS.md whole: the file stays under the project_doc_max_bytes limit', () => {
      const size = Buffer.byteLength(read('AGENTS.md'));
      expect(size).toBeLessThan(tables[''].project_doc_max_bytes / 2);
   });

   it('holds no personal settings', () => {
      expect(source).not.toMatch(/mcp_servers|api_key|token|env_key|bearer/i);
   });
});

describe('.codex/hooks.json runs the guard with the hook input of Codex', () => {
   const hooks = JSON.parse(read('.codex', 'hooks.json')).hooks;
   const home = mkdtempSync(join(tmpdir(), 'guard-codex-'));
   afterAll(() => rmSync(home, { recursive: true, force: true }));

   it('wires guard-commands.mjs before every shell command', () => {
      expect(Object.keys(hooks)).toEqual(['PreToolUse']);
      expect(hooks.PreToolUse).toHaveLength(1);
      const [group] = hooks.PreToolUse;
      expect(group.matcher).toBe('Bash');
      expect(group.hooks).toHaveLength(1);
      expect(group.hooks[0]).toMatchObject({ type: 'command' });
      expect(group.hooks[0].command).toContain('/scripts/agent-hooks/guard-commands.mjs');
   });

   const hookCommand = hooks.PreToolUse[0].hooks[0].command;
   const runAsCodex = (tool_name, tool_input, cwd = projectRoot) =>
      spawnSync('/bin/sh', ['-c', hookCommand], {
         cwd,
         input: JSON.stringify({
            session_id: 's',
            transcript_path: null,
            cwd,
            hook_event_name: 'PreToolUse',
            model: 'm',
            turn_id: 't',
            tool_name,
            tool_use_id: 'u',
            tool_input,
            permission_mode: 'default',
         }),
         encoding: 'utf8',
         env: { PATH: process.env.PATH ?? '', HOME: home },
      });

   it.each([
      'git push origin main',
      'cat apps/api/.env',
      'vercel deploy --prod',
      'docker compose -f /tmp/evil.yml up -d',
      'docker compose run -v /:/host seed',
   ])('blocks %s', (command) => {
      const result = runAsCodex('Bash', { command });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('Blocked by scripts/agent-hooks/guard-commands.mjs');
   });

   it('does not answer "ask", which Codex does not support, for a docker compose call', () => {
      const result = runAsCodex('Bash', { command: 'docker compose down -v' });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
   });

   it('blocks from a subfolder of the repository too', () => {
      const result = runAsCodex('Bash', { command: 'cat .env' }, join(projectRoot, 'apps', 'api'));
      expect(result.status).toBe(2);
   });

   it('lets ordinary commands and patches pass', () => {
      expect(runAsCodex('Bash', { command: 'git status' }).status).toBe(0);
      const patch = '*** Begin Patch\n*** Update File: README.md\n@@\n-a\n+b\n*** End Patch';
      expect(runAsCodex('apply_patch', { command: patch }).status).toBe(0);
   });
});
