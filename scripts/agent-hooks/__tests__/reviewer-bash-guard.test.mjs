import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'reviewer-bash-guard.mjs');

const run = (stdin) => spawnSync(process.execPath, [script], { input: stdin, encoding: 'utf8' });
const bash = (command) => run(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }));

describe('reviewer-bash-guard', () => {
   it.each([
      'git diff main...HEAD',
      'git diff --stat main...HEAD',
      'git diff -U5 --name-only origin/main...HEAD',
      'git diff main...HEAD -- docs/README.md apps/web/src',
      'git diff --cached',
      'git log --oneline main..HEAD',
      'git log -n 5 --format=oneline',
      'git log -p --stat -3 HEAD~2..HEAD',
      'git show HEAD',
      'git show HEAD:docs/README.md',
      'git show --stat abc1234',
      'git diff HEAD~1',
      'git show HEAD:.env.example',
   ])('lets %s through', (command) => {
      expect(bash(command).status).toBe(0);
   });

   it.each([
      'git commit -m x',
      'git push origin HEAD',
      'git checkout main',
      'git -c core.pager=sh diff',
      'git --git-dir=/x diff',
      'rm -rf .',
      'cat .env',
      'FOO=1 git diff',
      "git diff '--output=/tmp/x'",
      'git diff "--output=/tmp/x"',
      "git diff '--ext-diff'",
      "git show '--textconv'",
      "git log -p '--output=file'",
      'git diff \\--output=x',
      'git diff main...HEAD > out.txt',
      'git diff && git push',
      'git diff; id',
      'git diff | sh',
      'git log $(whoami)',
      'git log `id`',
      'git diff *',
      'git diff main\ngit push',
      'git diff --output=patch.txt',
      'git diff --output patch.txt',
      'git show --ext-diff HEAD',
      'git diff --textconv',
      'git diff --no-index /dev/null .env',
      'git diff --no-index a b',
      'git log --exec=sh',
      'git diff --upload-pack=x',
      'git log --format=%H',
      'git log -S secret',
      'git diff -O orderfile',
      'git log -c',
      'git diff -- /etc/passwd',
      'git diff -- ../other',
      'git diff -- apps/../../x',
      'git diff -- .env',
      'git diff -- apps/api/.env.local',
      'git show HEAD:.env',
      'git show HEAD:config/credentials.json',
      'git diff .env',
      'git diff -- ~/.ssh/id_rsa',
      'git diff ../x',
      'git diff /dev/null',
      'git show HEAD:.git/config',
      'git diff HEAD -- .git/config',
      'git diff -- .git',
      'git diff -- .env/.',
      'git diff -- apps/.env/x',
      'git show HEAD:apps/api/.env.local',
      'git show HEAD:.env/.',
      'git show :.git/config',
      'git show HEAD:keys/server.pem',
   ])('refuses %s', (command) => {
      const result = bash(command);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('reviewer:');
   });

   it('refuses when the input is not readable or not a Bash call', () => {
      expect(run('not json').status).toBe(2);
      expect(run(JSON.stringify({ tool_name: 'Read', tool_input: {} })).status).toBe(2);
   });
});
