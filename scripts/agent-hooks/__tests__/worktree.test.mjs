import { spawn, spawnSync } from 'node:child_process';
import {
   chmodSync,
   existsSync,
   mkdirSync,
   mkdtempSync,
   readFileSync,
   realpathSync,
   rmSync,
   writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import {
   branchFor,
   composeBaseName,
   composePortVars,
   parseEnv,
   planComposeDown,
   projectNameFor,
   shiftLocalPorts,
   slugOf,
   withWorktreeBlock,
} from '../worktree.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'worktree.mjs');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ENV = {
   PATH: process.env.PATH ?? '',
   HOME: scratch,
   GIT_AUTHOR_NAME: 'Test',
   GIT_AUTHOR_EMAIL: 'test@example.com',
   GIT_COMMITTER_NAME: 'Test',
   GIT_COMMITTER_EMAIL: 'test@example.com',
   GIT_CONFIG_NOSYSTEM: '1',
   WORKTREE_SKIP_DOCKER: '1',
   WORKTREE_SKIP_INSTALL: '1',
};

const COMPOSE = `name: demo
services:
   db:
      image: postgres:17-alpine
      ports:
         - '127.0.0.1:\${DB_HOST_PORT:-15432}:5432'
   api:
      image: node:22-alpine
      ports:
         - '127.0.0.1:\${API_HOST_PORT:-13247}:3247'
      environment:
         PUBLIC_URL: http://localhost:\${DB_HOST_PORT:-15432}/x
`;
const API_ENV =
   'DATABASE_URL="postgresql://mm:mm@localhost:15432/mm"\n' +
   'DATABASE_URL_UNPOOLED="postgresql://mm:mm@127.0.0.1:15432/mm"\n' +
   'REMOTE_URL="https://db.example.com:15432/x"\n';
const ADMIN_ENV = 'VITE_API_URL=http://localhost:13247\n';

function sh(cwd, command, ...args) {
   const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: ENV });
   expect(result.status, `${command} ${args.join(' ')}: ${result.stderr}`).toBe(0);
   return result.stdout.trim();
}
const git = (cwd, ...args) => sh(cwd, 'git', ...args);

function tool(cwd, args, input, env = {}) {
   const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...ENV, ...env },
      input: input === undefined ? undefined : JSON.stringify(input),
   });
   return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

let caseNo = 0;
let parent = '';
let main = '';
let origin = '';

beforeEach(() => {
   caseNo += 1;
   parent = join(scratch, `case-${caseNo}`);
   main = join(parent, 'myrepo');
   origin = join(parent, 'origin.git');
   mkdirSync(join(main, 'apps', 'api'), { recursive: true });
   mkdirSync(join(main, 'apps', 'admin'), { recursive: true });
   git(parent, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
   git(main, 'init', '--quiet', '--initial-branch=main');
   git(main, 'remote', 'add', 'origin', origin);
   writeFileSync(join(main, 'docker-compose.yml'), COMPOSE);
   writeFileSync(join(main, '.gitignore'), '.env\n.env.*\n!.env.example\n*.key\n');
   writeFileSync(join(main, '.worktreeinclude'), '.env\n.env.*\n');
   writeFileSync(join(main, 'apps', 'api', '.env.example'), 'DATABASE_URL=\n');
   git(main, 'add', '.');
   git(main, 'commit', '--quiet', '-m', 'init');
   git(main, 'push', '--quiet', '-u', 'origin', 'main');
   git(main, 'remote', 'set-head', 'origin', 'main');
   writeFileSync(join(main, 'apps', 'api', '.env'), API_ENV);
   writeFileSync(join(main, 'apps', 'admin', '.env'), ADMIN_ENV);
   writeFileSync(join(main, 'server.key'), 'not copied\n');
});

const worktreesDir = () => join(parent, 'myrepo.worktrees');
const envOf = (path) => parseEnv(readFileSync(join(path, '.env'), 'utf8'));
const lastLine = (text) => text.trim().split('\n').at(-1);
const branchExists = (name) =>
   spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { cwd: main })
      .status === 0;

function createWorktree(name) {
   const result = tool(main, ['new', name]);
   expect(result.status, result.stderr).toBe(0);
   return lastLine(result.stdout);
}

function commitIn(path, file) {
   writeFileSync(join(path, file), `${file}\n`);
   git(path, 'add', file);
   git(path, 'commit', '--quiet', '-m', file);
}

describe('worktree.mjs: names', () => {
   it('maps a worktree name to a branch of the naming rule', () => {
      expect(branchFor('fe-fix-form')).toBe('mm-fe-fix-form');
      expect(branchFor('be-tags')).toBe('mm-be-tags');
      expect(branchFor('ci-smoke-test')).toBe('mm-ci-smoke-test');
      expect(branchFor('mm-be-auth')).toBe('mm-be-auth');
      expect(branchFor('mm-srv-756')).toBe('mm-srv-756');
      expect(branchFor('fix-form')).toBe('mm-ci-fix-form');
      expect(branchFor(slugOf('bold-oak-a3f2'))).toBe('mm-ci-bold-oak-a3f2');
      expect(branchFor(slugOf('Fix Form_2'))).toBe('mm-ci-fix-form-2');
      expect(() => slugOf('---')).toThrow();
   });

   it('reads the port variables and the project name of a compose file', () => {
      expect([...composePortVars(COMPOSE)]).toEqual([
         ['DB_HOST_PORT', 15432],
         ['API_HOST_PORT', 13247],
      ]);
      expect(composeBaseName(COMPOSE, '/x/myrepo')).toBe('demo');
      expect(composeBaseName('services: {}\n', '/x/My_Repo')).toBe('my-repo');
   });

   it('shifts only local URLs and replaces its own block in .env', () => {
      expect(shiftLocalPorts(API_ENV, [[15432, 15442]])).toBe(
         API_ENV.replaceAll('localhost:15432', 'localhost:15442').replace(
            '127.0.0.1:15432',
            '127.0.0.1:15442',
         ),
      );
      expect(shiftLocalPorts('http://localhost:154321', [[15432, 1]])).toBe(
         'http://localhost:154321',
      );
      const once = withWorktreeBlock('A=1\nDB_HOST_PORT=1\n', new Map([['DB_HOST_PORT', '2']]));
      expect(withWorktreeBlock(once, new Map([['DB_HOST_PORT', '2']]))).toBe(once);
      expect([...parseEnv(once)]).toEqual([
         ['A', '1'],
         ['DB_HOST_PORT', '2'],
      ]);
   });
});

describe('worktree.mjs new', () => {
   it('creates the worktree next to the project on a rule branch from origin/main', () => {
      const path = createWorktree('fe-fix-form');
      expect(path).toBe(join(worktreesDir(), 'fe-fix-form'));
      expect(git(path, 'branch', '--show-current')).toBe('mm-fe-fix-form');
      expect(git(path, 'rev-parse', 'HEAD')).toBe(git(main, 'rev-parse', 'origin/main'));
      expect(
         spawnSync('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], { cwd: path }).status,
      ).not.toBe(0);
   });

   it('copies the .worktreeinclude files and gives the worktree its own project and ports', () => {
      const path = createWorktree('fe-fix-form');
      const env = envOf(path);
      expect(env.get('COMPOSE_PROJECT_NAME')).toBe('demo-wt1-fe-fix-form');
      expect(env.get('WORKTREE_SLOT')).toBe('1');
      expect(env.get('DB_HOST_PORT')).toBe('15442');
      expect(env.get('API_HOST_PORT')).toBe('13257');
      const api = readFileSync(join(path, 'apps', 'api', '.env'), 'utf8');
      expect(api).toContain('postgresql://mm:mm@localhost:15442/mm');
      expect(api).toContain('postgresql://mm:mm@127.0.0.1:15442/mm');
      expect(api).toContain('https://db.example.com:15432/x');
      expect(readFileSync(join(path, 'apps', 'admin', '.env'), 'utf8')).toBe(
         'VITE_API_URL=http://localhost:13257\n',
      );
      expect(existsSync(join(path, 'server.key'))).toBe(false);
   });

   it('leaves the main checkout untouched', () => {
      createWorktree('fe-fix-form');
      expect(git(main, 'status', '--porcelain')).toBe('');
      expect(git(main, 'branch', '--show-current')).toBe('main');
      expect(existsSync(join(main, '.env'))).toBe(false);
      expect(readFileSync(join(main, 'apps', 'api', '.env'), 'utf8')).toBe(API_ENV);
      expect(readFileSync(join(main, 'apps', 'admin', '.env'), 'utf8')).toBe(ADMIN_ENV);
   });

   it('gives two worktrees different projects and ports', () => {
      const a = envOf(createWorktree('fe-a'));
      const b = envOf(createWorktree('other'));
      expect(b.get('COMPOSE_PROJECT_NAME')).toBe('demo-wt2-other');
      expect(a.get('COMPOSE_PROJECT_NAME')).not.toBe(b.get('COMPOSE_PROJECT_NAME'));
      expect(a.get('DB_HOST_PORT')).not.toBe(b.get('DB_HOST_PORT'));
      expect(a.get('API_HOST_PORT')).not.toBe(b.get('API_HOST_PORT'));
      expect(git(main, 'rev-parse', '--verify', 'refs/heads/mm-ci-other')).not.toBe('');
   });

   it('refuses to run setup in the main checkout', () => {
      const result = tool(main, ['setup']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('not in the main checkout');
      expect(existsSync(join(main, '.env'))).toBe(false);
   });
});

describe('worktree.mjs setup', () => {
   it('is idempotent: a second run keeps the slot, the ports and the copied files', () => {
      const path = createWorktree('fe-fix-form');
      const before = readFileSync(join(path, '.env'), 'utf8');
      const api = readFileSync(join(path, 'apps', 'api', '.env'), 'utf8');
      const again = tool(path, ['setup']);
      expect(again.status, again.stderr).toBe(0);
      expect(lastLine(again.stdout)).toBe(path);
      expect(readFileSync(join(path, '.env'), 'utf8')).toBe(before);
      expect(readFileSync(join(path, 'apps', 'api', '.env'), 'utf8')).toBe(api);
   });

   it('sets up a detached worktree that another tool made at another path', () => {
      createWorktree('fe-fix-form');
      const elsewhere = join(parent, 'codex-home', 'worktrees', 'abcd', 'myrepo');
      mkdirSync(dirname(elsewhere), { recursive: true });
      git(main, 'worktree', 'add', '--quiet', '--detach', elsewhere, 'origin/main');
      const result = tool(elsewhere, ['setup']);
      expect(result.status, result.stderr).toBe(0);
      const env = envOf(elsewhere);
      expect(env.get('WORKTREE_SLOT')).toBe('2');
      expect(env.get('COMPOSE_PROJECT_NAME')).toBe('demo-wt2-myrepo');
      expect(env.get('DB_HOST_PORT')).toBe('15452');
      expect(readFileSync(join(elsewhere, 'apps', 'api', '.env'), 'utf8')).toContain(
         'localhost:15452',
      );
   });
});

describe('worktree.mjs hooks of Claude Code', () => {
   it('hook-create prints the path as the last line of stdout and nothing else', () => {
      const result = tool(main, ['hook-create'], { cwd: main, name: 'bold-oak-a3f2' });
      expect(result.status, result.stderr).toBe(0);
      const path = join(worktreesDir(), 'bold-oak-a3f2');
      expect(result.stdout).toBe(`${path}\n`);
      expect(git(path, 'branch', '--show-current')).toBe('mm-ci-bold-oak-a3f2');
   });

   it('hook-create refuses a worktree path that exists, so two sessions never share a tree', () => {
      const first = tool(main, ['hook-create'], { cwd: main, name: 'fe-shared' });
      expect(first.status, first.stderr).toBe(0);
      const second = tool(main, ['hook-create'], { cwd: main, name: 'fe-shared' });
      expect(second.status).toBe(1);
      expect(second.stdout).toBe('');
      expect(second.stderr).toContain('exists');
      mkdirSync(join(worktreesDir(), 'fe-folder'), { recursive: true });
      expect(tool(main, ['hook-create'], { cwd: main, name: 'fe-folder' }).status).toBe(1);
   });

   it('hook-remove removes the worktree and keeps its unmerged branch', () => {
      const path = createWorktree('be-tags');
      commitIn(path, 'work.txt');
      const result = tool(main, ['hook-remove'], { cwd: main, worktree_path: path });
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(path)).toBe(false);
      expect(branchExists('mm-be-tags')).toBe(true);
   });
});

describe('worktree.mjs remove and clean', () => {
   it('keeps an unmerged branch and deletes a merged one', () => {
      const unmerged = createWorktree('fe-unmerged');
      commitIn(unmerged, 'a.txt');
      const merged = createWorktree('fe-merged');
      commitIn(merged, 'b.txt');
      git(main, 'push', '--quiet', 'origin', 'mm-fe-merged:main');

      expect(tool(main, ['remove', 'fe-unmerged']).status).toBe(0);
      expect(existsSync(unmerged)).toBe(false);
      expect(branchExists('mm-fe-unmerged')).toBe(true);

      expect(tool(main, ['remove', 'fe-merged']).status).toBe(0);
      expect(existsSync(merged)).toBe(false);
      expect(branchExists('mm-fe-merged')).toBe(false);
      expect(git(main, 'status', '--porcelain')).toBe('');
   });

   it('treats a squash-merged branch as merged', () => {
      const path = createWorktree('fe-squash');
      commitIn(path, 'c.txt');
      commitIn(path, 'd.txt');
      git(main, 'merge', '--quiet', '--squash', 'mm-fe-squash');
      git(main, 'commit', '--quiet', '-m', 'squash');
      git(main, 'push', '--quiet', 'origin', 'main');
      expect(tool(main, ['remove', 'fe-squash']).status).toBe(0);
      expect(branchExists('mm-fe-squash')).toBe(false);
   });

   it('refuses a worktree with uncommitted changes and leaves everything in place', () => {
      const path = createWorktree('fe-dirty');
      writeFileSync(join(path, 'draft.txt'), 'draft\n');
      const result = tool(main, ['remove', 'fe-dirty']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('uncommitted changes');
      expect(existsSync(join(path, 'draft.txt'))).toBe(true);
      expect(branchExists('mm-fe-dirty')).toBe(true);
   });

   it('refuses the main checkout and a path outside the worktree folder', () => {
      expect(tool(main, ['remove', main]).stderr).toContain('main checkout');
      const elsewhere = join(parent, 'elsewhere');
      git(main, 'worktree', 'add', '--quiet', '--detach', elsewhere, 'origin/main');
      expect(tool(main, ['remove', elsewhere]).stderr).toContain('outside');
      expect(existsSync(elsewhere)).toBe(true);
   });

   it('clean removes merged clean worktrees and lists the rest', () => {
      const merged = createWorktree('fe-done');
      commitIn(merged, 'e.txt');
      git(main, 'push', '--quiet', 'origin', 'mm-fe-done:main');
      const open = createWorktree('fe-open');
      commitIn(open, 'f.txt');
      const fresh = createWorktree('fe-dirty');
      writeFileSync(join(fresh, 'draft.txt'), 'draft\n');

      const result = tool(main, ['clean']);
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(merged)).toBe(false);
      expect(branchExists('mm-fe-done')).toBe(false);
      expect(existsSync(open)).toBe(true);
      expect(result.stderr).toContain('not merged into origin/main');
      expect(existsSync(fresh)).toBe(true);
      expect(result.stderr).toContain('uncommitted changes');
   });
});

describe('worktree.mjs Docker Compose stack of a worktree', () => {
   const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
   function fakeRunner(listed) {
      const calls = [];
      const runner = (command, args, options) => {
         calls.push({ command, args, cwd: options?.cwd });
         return args[1] === 'ls' ? listed : ok();
      };
      return { calls, runner };
   }
   const worktreeEnv = (path, project, slot) =>
      writeFileSync(join(path, '.env'), `COMPOSE_PROJECT_NAME=${project}\nWORKTREE_SLOT=${slot}\n`);

   it('stops exactly the project of the worktree, with its volumes', () => {
      const path = join(parent, 'myrepo.worktrees', 'fe-x');
      mkdirSync(path, { recursive: true });
      const project = projectNameFor('demo', 3, path);
      expect(project).toBe('demo-wt3-fe-x');
      worktreeEnv(path, project, 3);
      const { calls, runner } = fakeRunner(ok(`demo\n${project}\n`));
      const down = planComposeDown(path, 'demo', { runner, cwd: main });
      expect(calls).toEqual([
         { command: 'docker', args: ['compose', 'ls', '--all', '--quiet'], cwd: undefined },
      ]);
      down();
      expect(calls[1]).toEqual({
         command: 'docker',
         args: ['compose', '-p', project, 'down', '-v', '--remove-orphans'],
         cwd: main,
      });
   });

   it.each([
      ['the main project', 'demo', '3'],
      ['another worktree', 'demo-wt4-fe-other', '4'],
      ['another slot', 'demo-wt4-fe-x', '3'],
      ['no slot', 'demo-wt3-fe-x', ''],
      ['another base', 'other-wt3-fe-x', '3'],
   ])('refuses a .env that names %s and runs nothing', (_, project, slot) => {
      const path = join(parent, 'myrepo.worktrees', 'fe-x');
      mkdirSync(path, { recursive: true });
      worktreeEnv(path, project, slot);
      const { calls, runner } = fakeRunner(ok(project));
      expect(() => planComposeDown(path, 'demo', { runner })).toThrow(/not touching it/);
      expect(calls).toEqual([]);
   });

   it('does nothing without a stack or without Docker, and refuses when Docker is down', () => {
      const path = join(parent, 'myrepo.worktrees', 'fe-x');
      mkdirSync(path, { recursive: true });
      worktreeEnv(path, 'demo-wt3-fe-x', 3);
      expect(planComposeDown(path, 'demo', { runner: fakeRunner(ok('demo\n')).runner })).toBe(null);
      const missing = { status: 127, stdout: '', stderr: '' };
      expect(planComposeDown(path, 'demo', { runner: fakeRunner(missing).runner })).toBe(null);
      const down = { status: 1, stdout: '', stderr: 'no daemon' };
      expect(() => planComposeDown(path, 'demo', { runner: fakeRunner(down).runner })).toThrow(
         /not reachable/,
      );
   });

   function fakeDocker(projects) {
      const bin = join(parent, 'bin');
      const logFile = join(parent, 'docker.log');
      mkdirSync(bin, { recursive: true });
      writeFileSync(
         join(bin, 'docker'),
         `#!/bin/sh\necho "$*" >> '${logFile}'\n[ "$2" = ls ] && printf '%s\\n' ${projects.join(' ')}\nexit 0\n`,
      );
      chmodSync(join(bin, 'docker'), 0o755);
      return {
         env: { PATH: `${bin}:${process.env.PATH ?? ''}`, WORKTREE_SKIP_DOCKER: '' },
         calls: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n') : []),
      };
   }

   it('removes the worktree first and its volumes after, and keeps the volumes of a locked one', () => {
      const path = createWorktree('fe-stack');
      const project = envOf(path).get('COMPOSE_PROJECT_NAME');
      const docker = fakeDocker([project]);

      git(main, 'worktree', 'lock', path);
      const locked = tool(main, ['remove', 'fe-stack'], undefined, docker.env);
      expect(locked.status).toBe(1);
      expect(existsSync(path)).toBe(true);
      expect(docker.calls().some((call) => call.includes('down'))).toBe(false);

      git(main, 'worktree', 'unlock', path);
      const result = tool(main, ['remove', 'fe-stack'], undefined, docker.env);
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(path)).toBe(false);
      expect(docker.calls().at(-1)).toBe(`compose -p ${project} down -v --remove-orphans`);
   });

   it('resolves a relative path against INIT_CWD when pnpm runs the script', () => {
      const path = createWorktree('fe-rel');
      const result = tool(parent, ['remove', '../../myrepo.worktrees/fe-rel'], undefined, {
         INIT_CWD: join(main, 'apps'),
      });
      expect(result.status, result.stderr).toBe(0);
      expect(existsSync(path)).toBe(false);
   });

   it('gives two setups that run at the same time different slots', async () => {
      const paths = ['fe-one', 'fe-two'].map((name) => {
         const path = join(worktreesDir(), name);
         git(main, 'worktree', 'add', '--quiet', '-b', `mm-${name}`, path, 'origin/main');
         return path;
      });
      const runSetup = (path) =>
         new Promise((done) => {
            const child = spawn(process.execPath, [script, 'setup', path], { cwd: main, env: ENV });
            let stderr = '';
            child.stderr.on('data', (chunk) => (stderr += chunk));
            child.on('close', (status) => done({ status, stderr }));
         });
      const results = await Promise.all(paths.map(runSetup));
      for (const result of results) expect(result.status, result.stderr).toBe(0);
      const [a, b] = paths.map((path) => envOf(path).get('WORKTREE_SLOT'));
      expect(a).not.toBe(b);
   });

   it('takes over the lock of a process that is gone', () => {
      const path = createWorktree('fe-lock');
      const dead = spawnSync(
         process.execPath,
         ['-e', 'process.stdout.write(String(process.pid))'],
         {
            encoding: 'utf8',
         },
      ).stdout;
      const lock = join(main, '.git', 'worktree-ports.lock');
      mkdirSync(lock);
      writeFileSync(
         join(lock, 'owner'),
         JSON.stringify({ pid: Number(dead), host: hostname(), token: 'old' }),
      );
      const result = tool(main, ['setup', path]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain('stale lock');
      expect(existsSync(lock)).toBe(false);
   });
});

describe('worktree.mjs adapters', () => {
   const projectRoot = join(here, '..', '..', '..');
   const read = (...path) => readFileSync(join(projectRoot, ...path), 'utf8');

   it('the root scripts call worktree.mjs', () => {
      const { scripts } = JSON.parse(read('package.json'));
      for (const command of ['new', 'setup', 'remove', 'clean']) {
         expect(scripts[`worktree:${command}`]).toBe(
            `node scripts/agent-hooks/worktree.mjs ${command}`,
         );
      }
   });

   it('the Codex local environment runs pnpm worktree:setup', () => {
      const toml = read('.codex', 'environments', 'environment.toml');
      expect(toml).toMatch(/^version = 1$/m);
      expect(toml).toMatch(/^\[setup\]\nscript = '''\n[^]*^pnpm worktree:setup$/m);
   });

   it('.worktreeinclude lists the env files and the compose file reads ports from env', () => {
      const include = read('.worktreeinclude')
         .split('\n')
         .filter((line) => line && !line.startsWith('#'));
      expect(include).toEqual(['.env', '.env.*']);
      const compose = read('docker-compose.yml');
      expect([...composePortVars(compose).keys()]).toEqual([
         'DB_HOST_PORT',
         'S3_HOST_PORT',
         'API_HOST_PORT',
      ]);
      const published = [...compose.matchAll(/^\s+- '127\.0\.0\.1:([^']+)'$/gm)].map((m) => m[1]);
      expect(
         published.filter((port) => !/^\$\{[A-Z][A-Z0-9_]*_PORT:-\d+\}:\d+$/.test(port)),
      ).toEqual([]);
      expect(published).toHaveLength(3);
   });
});
