#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
   chmodSync,
   cpSync,
   existsSync,
   lstatSync,
   mkdirSync,
   readFileSync,
   realpathSync,
   renameSync,
   rmSync,
   statSync,
   writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BRANCH_NAME_RULES } from './guard-config.mjs';

export const SLOT_STEP = 10;
export const MAX_SLOT = 99;
const BLOCK_BEGIN = '# >>> worktree: written by scripts/agent-hooks/worktree.mjs, do not edit >>>';
const BLOCK_END = '# <<< worktree <<<';
const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
const LOCK_STALE_MS = 120_000;
const LOCK_WAIT_MS = 60_000;

export class WorktreeError extends Error {}

const log = (message) => process.stderr.write(`worktree: ${message}\n`);

function run(command, args, { cwd, capture = false, input } = {}) {
   const result = spawnSync(command, args, {
      cwd,
      input,
      encoding: 'utf8',
      stdio: [input === undefined ? 'ignore' : 'pipe', capture ? 'pipe' : 2, capture ? 'pipe' : 2],
      maxBuffer: 64 * 1024 * 1024,
   });
   if (result.error && result.error.code === 'ENOENT')
      return { status: 127, stdout: '', stderr: '' };
   return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function git(cwd, ...args) {
   const result = run('git', args, { cwd, capture: true });
   if (result.status !== 0) {
      throw new WorktreeError(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
   }
   return result.stdout.trim();
}

function tryGit(cwd, ...args) {
   const result = run('git', args, { cwd, capture: true });
   return result.status === 0 ? result.stdout.trim() : null;
}

const realOrSelf = (path) => {
   try {
      return realpathSync(path);
   } catch {
      return path;
   }
};

export function repoLayout(cwd) {
   const common = realOrSelf(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
   const main =
      basename(common) === '.git' ? dirname(common) : git(cwd, 'rev-parse', '--show-toplevel');
   return { main, common, worktreesDir: join(dirname(main), `${basename(main)}.worktrees`) };
}

export function slugOf(name) {
   const slug = String(name ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
   if (slug === '') throw new WorktreeError(`'${name}' gives an empty worktree name`);
   return slug;
}

export function branchFor(slug) {
   const valid = (branch) => BRANCH_NAME_RULES.some((rule) => rule.test(branch));
   let branch;
   if (slug.startsWith('mm-') && valid(slug)) branch = slug;
   else if (/^(?:fe|be|ci)-/.test(slug)) branch = `mm-${slug}`;
   else branch = `mm-ci-${slug}`;
   if (!valid(branch)) throw new WorktreeError(`branch name '${branch}' breaks the naming rule`);
   return branch;
}

export function listWorktrees(cwd) {
   const worktrees = [];
   let current = null;
   for (const line of git(cwd, 'worktree', 'list', '--porcelain').split('\n')) {
      if (line.startsWith('worktree ')) {
         current = { path: realOrSelf(line.slice(9)), branch: null, head: null, detached: false };
         worktrees.push(current);
      } else if (current && line.startsWith('HEAD ')) current.head = line.slice(5);
      else if (current && line.startsWith('branch ')) {
         current.branch = line.slice(7).replace(/^refs\/heads\//, '');
      } else if (current && line === 'detached') current.detached = true;
   }
   return worktrees;
}

function defaultBranch(cwd) {
   const head = tryGit(cwd, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
   return head ? head.replace(/^origin\//, '') : 'main';
}

function hasOrigin(cwd) {
   return tryGit(cwd, 'remote', 'get-url', 'origin') !== null;
}

function fetchDefault(cwd, branch) {
   if (!hasOrigin(cwd)) return;
   if (run('git', ['fetch', '--quiet', 'origin', branch], { cwd, capture: true }).status !== 0) {
      log(`git fetch origin ${branch} failed (offline?); using the last fetched origin/${branch}`);
   }
}

export function composeFileOf(dir) {
   const name = COMPOSE_FILES.find((file) => existsSync(join(dir, file)));
   return name ? join(dir, name) : null;
}

export function composePortVars(text) {
   const vars = new Map();
   for (const [, name, port] of text.matchAll(/\$\{([A-Z][A-Z0-9_]*_PORT):-(\d+)\}/g)) {
      if (!vars.has(name)) vars.set(name, Number(port));
   }
   return vars;
}

export function composeBaseName(text, mainDir) {
   const named = /^name:\s*['"]?([a-z0-9][a-z0-9_-]*)['"]?\s*$/m.exec(text ?? '');
   return named ? named[1] : slugOf(basename(mainDir));
}

export function parseEnv(text) {
   const values = new Map();
   for (const line of text.split('\n')) {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!match) continue;
      values.set(match[1], match[2].replace(/^(['"])(.*)\1$/, '$2'));
   }
   return values;
}

const readText = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

function takenByOthers(worktrees, self) {
   const slots = new Set();
   const ports = new Set();
   for (const worktree of worktrees) {
      if (worktree.path === self) continue;
      const text = readText(join(worktree.path, '.env'));
      if (text === null) continue;
      for (const [key, value] of parseEnv(text)) {
         if (key === 'WORKTREE_SLOT') slots.add(Number(value));
         else if (/_PORT$/.test(key) && /^\d+$/.test(value)) ports.add(Number(value));
      }
   }
   return { slots, ports };
}

function portFreeOn(port, host) {
   return new Promise((done) => {
      const server = createServer();
      server.once('error', () => done(false));
      server.listen({ port, host, exclusive: true }, () => server.close(() => done(true)));
   });
}

async function portFree(port) {
   if (process.env.WORKTREE_SKIP_PORT_CHECK === '1') return true;
   return (await portFreeOn(port, '127.0.0.1')) && (await portFreeOn(port, '0.0.0.0'));
}

export function projectNameFor(base, slot, dir) {
   return `${base}-wt${slot}-${slugOf(basename(dir)).slice(0, 40)}`.replace(/-+$/, '');
}

export const portsOfSlot = (vars, slot) =>
   new Map([...vars].map(([name, port]) => [name, port + slot * SLOT_STEP]));

async function allocateSlot(vars, taken, keep) {
   const defaults = new Set(vars.values());
   const fits = async (slot, checkHost) => {
      if (slot < 1 || slot > MAX_SLOT || taken.slots.has(slot)) return false;
      for (const port of portsOfSlot(vars, slot).values()) {
         if (port > 65535 || defaults.has(port) || taken.ports.has(port)) return false;
         if (checkHost && !(await portFree(port))) return false;
      }
      return true;
   };
   if (keep !== null && (await fits(keep, false))) return keep;
   for (let slot = 1; slot <= MAX_SLOT; slot += 1) if (await fits(slot, true)) return slot;
   throw new WorktreeError(`no free slot among 1–${MAX_SLOT}; run pnpm worktree:clean`);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const readOwner = (dir) => {
   try {
      return JSON.parse(readFileSync(join(dir, 'owner'), 'utf8'));
   } catch {
      return null;
   }
};

function processAlive(pid) {
   try {
      process.kill(pid, 0);
      return true;
   } catch (error) {
      return error.code === 'EPERM';
   }
}

function isStale(lock, owner) {
   if (owner && owner.host === hostname() && Number.isInteger(owner.pid)) {
      return !processAlive(owner.pid);
   }
   try {
      return Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS;
   } catch {
      return false;
   }
}

function breakStaleLock(lock, token) {
   const owner = readOwner(lock);
   if (!isStale(lock, owner)) return;
   const taken = `${lock}.stale-${token}`;
   try {
      renameSync(lock, taken);
   } catch {
      return;
   }
   if (readOwner(taken)?.token !== owner?.token) {
      try {
         renameSync(taken, lock);
         return;
      } catch {
         // A new lock exists already; the one taken away is dropped below.
      }
   }
   rmSync(taken, { recursive: true, force: true });
   log(`removed the stale lock of ${owner ? `process ${owner.pid}` : 'an unknown process'}`);
}

async function withLock(common, work) {
   const lock = join(common, 'worktree-ports.lock');
   const token = `${process.pid}-${randomBytes(6).toString('hex')}`;
   const start = Date.now();
   for (;;) {
      const staging = `${lock}.new-${token}`;
      mkdirSync(staging, { recursive: true });
      writeFileSync(
         join(staging, 'owner'),
         JSON.stringify({ pid: process.pid, host: hostname(), token }),
      );
      try {
         renameSync(staging, lock);
         break;
      } catch (error) {
         rmSync(staging, { recursive: true, force: true });
         if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
      breakStaleLock(lock, token);
      if (Date.now() - start > LOCK_WAIT_MS) throw new WorktreeError(`lock ${lock} is held`);
      await sleep(100);
   }
   try {
      return await work();
   } finally {
      if (readOwner(lock)?.token === token) rmSync(lock, { recursive: true, force: true });
   }
}

export function withWorktreeBlock(text, values) {
   const keys = new Set(values.keys());
   const kept = [];
   let inBlock = false;
   for (const line of (text ?? '').split('\n')) {
      if (line === BLOCK_BEGIN) inBlock = true;
      else if (line === BLOCK_END) inBlock = false;
      else if (!inBlock) {
         const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
         if (!keys.has(key)) kept.push(line);
      }
   }
   while (kept.length > 0 && kept.at(-1).trim() === '') kept.pop();
   const block = [BLOCK_BEGIN, ...[...values].map(([k, v]) => `${k}=${v}`), BLOCK_END];
   return `${[...kept, ...(kept.length > 0 ? [''] : []), ...block].join('\n')}\n`;
}

export function shiftLocalPorts(text, shifts) {
   let out = text;
   for (const [from, to] of shifts) {
      if (from === to) continue;
      out = out.replace(
         new RegExp(
            `(\\b(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0)|\\[::1\\]):${from}(?!\\d)`,
            'g',
         ),
         `$1:${to}`,
      );
   }
   return out;
}

export function includedFiles(main, includeFile) {
   if (!existsSync(includeFile)) return [];
   const list = (directoryMode, paths = []) =>
      git(
         main,
         'ls-files',
         '--others',
         '--ignored',
         `--exclude-from=${includeFile}`,
         ...(directoryMode ? ['--directory', '--no-empty-directory'] : []),
         '-z',
         '--',
         ...paths,
      )
         .split('\0')
         .filter(Boolean);
   const ignoredByRepo = (paths) => {
      if (paths.length === 0) return new Set();
      const out = run('git', ['check-ignore', '-z', '--stdin'], {
         cwd: main,
         capture: true,
         input: paths.join('\0'),
      }).stdout;
      return new Set(out.split('\0').filter(Boolean));
   };
   const listed = list(true).map((path) => path.replace(/\/$/, ''));
   const ignored = ignoredByRepo(listed);
   const result = listed.filter((path) => ignored.has(path));
   const directories = listed.filter(
      (path) => !ignored.has(path) && statSync(join(main, path)).isDirectory(),
   );
   if (directories.length > 0) {
      const inner = list(
         false,
         directories.map((dir) => `${dir}/`),
      );
      const innerIgnored = ignoredByRepo(inner);
      result.push(...inner.filter((path) => innerIgnored.has(path)));
   }
   return result;
}

function copyIncluded(main, worktree) {
   const includeFile = existsSync(join(worktree, '.worktreeinclude'))
      ? join(worktree, '.worktreeinclude')
      : join(main, '.worktreeinclude');
   const copied = [];
   for (const path of includedFiles(main, includeFile)) {
      const from = join(main, path);
      const to = join(worktree, path);
      if (lstatSync(from).isSymbolicLink()) continue;
      if (existsSync(to)) {
         copied.push(path);
         continue;
      }
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true, preserveTimestamps: true });
      copied.push(path);
      log(`copied ${path}`);
   }
   return copied;
}

function worktreeOf(layout, arg, cwd = process.cwd()) {
   const path = arg.includes('/') ? resolve(cwd, arg) : join(layout.worktreesDir, slugOf(arg));
   const real = realOrSelf(path);
   const worktree = listWorktrees(layout.main).find((w) => w.path === real);
   if (!worktree) throw new WorktreeError(`${path} is not a worktree of ${layout.main}`);
   if (worktree.path === realOrSelf(layout.main)) {
      throw new WorktreeError('this is the main checkout, not a worktree');
   }
   return worktree;
}

export async function setup(target = process.cwd()) {
   const top = realOrSelf(git(target, 'rev-parse', '--show-toplevel'));
   const layout = repoLayout(top);
   if (top === realOrSelf(layout.main)) {
      throw new WorktreeError('setup runs in a worktree, not in the main checkout');
   }
   const copied = copyIncluded(layout.main, top);

   const composeFile = composeFileOf(top);
   const composeText = composeFile ? readFileSync(composeFile, 'utf8') : '';
   const vars = composePortVars(composeText);
   const envFile = join(top, '.env');
   const values = await withLock(layout.common, async () => {
      const own = parseEnv(readText(envFile) ?? '');
      const keep = own.has('WORKTREE_SLOT') ? Number(own.get('WORKTREE_SLOT')) : null;
      const taken = takenByOthers(listWorktrees(top), top);
      const slot = await allocateSlot(vars, taken, keep);
      const block = new Map([
         [
            'COMPOSE_PROJECT_NAME',
            projectNameFor(composeBaseName(composeText, layout.main), slot, top),
         ],
         ['WORKTREE_SLOT', String(slot)],
         ...[...portsOfSlot(vars, slot)].map(([k, v]) => [k, String(v)]),
      ]);
      writeFileSync(envFile, withWorktreeBlock(readText(envFile), block), { mode: 0o600 });
      chmodSync(envFile, 0o600);
      return block;
   });

   const shifts = [...vars].map(([name, port]) => [port, Number(values.get(name))]);
   for (const path of copied) {
      const file = join(top, path);
      if (!statSync(file).isFile() || !/(?:^|\/)\.env(?:\.|$)/.test(path)) continue;
      const text = readFileSync(file, 'utf8');
      const shifted = shiftLocalPorts(text, shifts);
      if (shifted !== text) writeFileSync(file, shifted);
   }
   log(
      `${top}: Compose project ${values.get('COMPOSE_PROJECT_NAME')}, ` +
         [...vars.keys()].map((name) => `${name}=${values.get(name)}`).join(', '),
   );

   if (process.env.WORKTREE_SKIP_INSTALL === '1')
      log('pnpm install skipped (WORKTREE_SKIP_INSTALL)');
   else if (existsSync(join(top, 'pnpm-lock.yaml'))) {
      const install = run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
         cwd: top,
      });
      if (install.status !== 0) log('pnpm install failed; run it in the worktree');
   }
   return { path: top, values };
}

export async function create(name, cwd = process.cwd(), { reuse = true } = {}) {
   const layout = repoLayout(cwd);
   const slug = slugOf(name);
   const branch = branchFor(slug);
   const path = join(layout.worktreesDir, slug);
   const existing = listWorktrees(layout.main).find((w) => w.path === realOrSelf(path));
   if (!reuse && (existing || existsSync(path))) {
      throw new WorktreeError(`${path} exists; another session may use it, choose another name`);
   }
   if (existing) {
      log(`${path} exists; setting it up again`);
      return setup(existing.path);
   }
   if (existsSync(path)) throw new WorktreeError(`${path} exists and is not a worktree`);
   mkdirSync(layout.worktreesDir, { recursive: true });

   if (tryGit(layout.main, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`) !== null) {
      log(`branch ${branch} exists; checking it out`);
      git(layout.main, 'worktree', 'add', path, branch);
   } else {
      const target = defaultBranch(layout.main);
      fetchDefault(layout.main, target);
      let base = `origin/${target}`;
      if (tryGit(layout.main, 'rev-parse', '--verify', '--quiet', base) === null) {
         base = 'HEAD';
         log(`origin/${target} not found; branching from HEAD`);
      }
      git(layout.main, 'worktree', 'add', '--no-track', '-b', branch, path, base);
      log(`created ${path} on ${branch} from ${base}`);
   }
   return setup(path);
}

export function isMerged(cwd, ref, target) {
   const base = `origin/${target}`;
   if (tryGit(cwd, 'rev-parse', '--verify', '--quiet', base) === null) return false;
   if (
      run('git', ['merge-base', '--is-ancestor', ref, base], { cwd, capture: true }).status === 0
   ) {
      return true;
   }
   const merged = tryGit(cwd, 'merge-tree', '--write-tree', base, ref);
   return merged !== null && merged.split('\n')[0] === git(cwd, 'rev-parse', `${base}^{tree}`);
}

const isDirty = (path) => git(path, 'status', '--porcelain', '--untracked-files=normal') !== '';

export function planComposeDown(path, base, { runner = run, cwd } = {}) {
   const env = parseEnv(readText(join(path, '.env')) ?? '');
   const project = env.get('COMPOSE_PROJECT_NAME');
   if (!project) return null;
   const slot = Number(env.get('WORKTREE_SLOT'));
   const expected =
      Number.isInteger(slot) && slot >= 1 && slot <= MAX_SLOT
         ? projectNameFor(base, slot, path)
         : null;
   if (project !== expected) {
      throw new WorktreeError(
         `${path}/.env names the Compose project ${project}, not ${expected ?? `${base}-wt<slot>-…`}; not touching it (nothing removed)`,
      );
   }
   const listed = runner('docker', ['compose', 'ls', '--all', '--quiet'], { capture: true });
   if (listed.status === 127) return null;
   if (listed.status !== 0) {
      throw new WorktreeError(
         `Docker is not reachable, so the stack ${project} cannot be removed; start Docker and run it again (nothing removed)`,
      );
   }
   if (!listed.stdout.split('\n').includes(project)) return null;
   return () => {
      const down = runner('docker', ['compose', '-p', project, 'down', '-v', '--remove-orphans'], {
         cwd,
      });
      if (down.status !== 0) {
         throw new WorktreeError(
            `docker compose -p ${project} down -v failed; the worktree is gone, run it by hand`,
         );
      }
      log(`removed the Compose project ${project} with its volumes`);
   };
}

export function remove(arg, cwd = process.cwd()) {
   const layout = repoLayout(cwd);
   const worktree = worktreeOf(layout, arg, cwd);
   if (relative(realOrSelf(layout.worktreesDir), worktree.path).startsWith('..')) {
      throw new WorktreeError(
         `${worktree.path} is outside ${layout.worktreesDir}; remove it by hand`,
      );
   }
   if (isDirty(worktree.path)) {
      throw new WorktreeError(
         `${worktree.path} has uncommitted changes; commit or discard them first (nothing removed)`,
      );
   }
   const mainCompose = composeFileOf(layout.main);
   const base = composeBaseName(mainCompose ? readFileSync(mainCompose, 'utf8') : '', layout.main);
   const down =
      process.env.WORKTREE_SKIP_DOCKER === '1'
         ? null
         : planComposeDown(worktree.path, base, { cwd: layout.main });
   git(layout.main, 'worktree', 'remove', worktree.path);
   log(`removed ${worktree.path}`);
   down?.();

   if (worktree.branch) {
      const target = defaultBranch(layout.main);
      fetchDefault(layout.main, target);
      if (isMerged(layout.main, worktree.branch, target)) {
         git(layout.main, 'update-ref', '-d', `refs/heads/${worktree.branch}`, worktree.head);
         log(`deleted branch ${worktree.branch} (merged into origin/${target})`);
      } else {
         log(`kept branch ${worktree.branch} (not merged into origin/${target})`);
      }
   }
}

export function clean(cwd = process.cwd()) {
   const layout = repoLayout(cwd);
   git(layout.main, 'worktree', 'prune');
   const here = realOrSelf(tryGit(cwd, 'rev-parse', '--show-toplevel') ?? cwd);
   const target = defaultBranch(layout.main);
   fetchDefault(layout.main, target);
   const removed = [];
   const kept = [];
   for (const worktree of listWorktrees(layout.main)) {
      if (worktree.path === realOrSelf(layout.main)) continue;
      const inside = !relative(realOrSelf(layout.worktreesDir), worktree.path).startsWith('..');
      const what = `${worktree.path} (${worktree.branch ?? `detached at ${worktree.head?.slice(0, 8)}`})`;
      let reason = null;
      if (!inside) reason = 'outside the worktree folder';
      else if (worktree.path === here) reason = 'the current directory';
      else if (!existsSync(worktree.path)) reason = 'missing';
      else if (isDirty(worktree.path)) reason = 'uncommitted changes';
      else if (!isMerged(layout.main, worktree.branch ?? worktree.head, target)) {
         reason = `not merged into origin/${target}`;
      }
      if (reason) {
         kept.push(`${what}: ${reason}`);
         continue;
      }
      try {
         remove(worktree.path, layout.main);
         removed.push(what);
      } catch (error) {
         if (!(error instanceof WorktreeError)) throw error;
         kept.push(`${what}: ${error.message}`);
      }
   }
   log(`removed ${removed.length}, kept ${kept.length}`);
   for (const line of kept) log(`  kept ${line}`);
   reportOrphanedProjects(layout);
   return { removed, kept };
}

function reportOrphanedProjects(layout) {
   if (process.env.WORKTREE_SKIP_DOCKER === '1') return;
   const mainCompose = composeFileOf(layout.main);
   const prefix = `${composeBaseName(mainCompose ? readFileSync(mainCompose, 'utf8') : '', layout.main)}-wt`;
   const listed = run('docker', ['compose', 'ls', '--all', '--quiet'], { capture: true });
   if (listed.status !== 0) return;
   const live = new Set(
      listWorktrees(layout.main).map(
         (w) => parseEnv(readText(join(w.path, '.env')) ?? '').get('COMPOSE_PROJECT_NAME') ?? '',
      ),
   );
   for (const project of listed.stdout.split('\n')) {
      if (/^.+-wt\d+-/.test(project) && project.startsWith(prefix) && !live.has(project)) {
         log(`  orphaned Compose project ${project}: docker compose -p ${project} down -v`);
      }
   }
}

function readStdinJson() {
   return JSON.parse(readFileSync(0, 'utf8'));
}

async function main(argv) {
   const [command, arg] = argv;
   const callerCwd = process.env.INIT_CWD || process.cwd();
   switch (command) {
      case 'new':
         if (!arg) throw new WorktreeError('usage: pnpm worktree:new <name>');
         process.stdout.write(`${(await create(arg, callerCwd)).path}\n`);
         return;
      case 'setup':
         process.stdout.write(`${(await setup(arg ? resolve(callerCwd, arg) : callerCwd)).path}\n`);
         return;
      case 'remove':
         if (!arg) throw new WorktreeError('usage: pnpm worktree:remove <name|path>');
         remove(arg, callerCwd);
         return;
      case 'clean':
         clean(callerCwd);
         return;
      case 'hook-create': {
         const input = readStdinJson();
         const { path } = await create(input.name, input.cwd || process.cwd(), { reuse: false });
         process.stdout.write(`${path}\n`);
         return;
      }
      case 'hook-remove': {
         const input = readStdinJson();
         if (typeof input.worktree_path !== 'string' || !isAbsolute(input.worktree_path)) {
            throw new WorktreeError('hook input without an absolute worktree_path');
         }
         remove(input.worktree_path, input.cwd || dirname(input.worktree_path));
         return;
      }
      default:
         throw new WorktreeError(
            'usage: worktree.mjs new|setup|remove|clean|hook-create|hook-remove',
         );
   }
}

const entry = process.argv[1] ? realOrSelf(resolve(process.argv[1])) : null;
if (entry === realOrSelf(fileURLToPath(import.meta.url))) {
   main(process.argv.slice(2)).catch((error) => {
      log(error instanceof WorktreeError ? error.message : (error.stack ?? String(error)));
      process.exit(1);
   });
}
