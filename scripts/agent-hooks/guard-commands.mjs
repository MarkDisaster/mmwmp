#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as config from './guard-config.mjs';

const PROTECTED_BRANCHES = config.PROTECTED_BRANCHES;
const isProtected = (branch) => PROTECTED_BRANCHES.includes(branch);
const MAX_DEPTH = 8;
const SUBSTITUTION = '\u0000';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const EXECUTORS = new Set([
   ...SHELLS,
   'python',
   'python3',
   'node',
   'perl',
   'ruby',
   'php',
   'deno',
   'bun',
   'eval',
   'source',
   '.',
]);
const DOWNLOADERS = new Set(['curl', 'wget', 'fetch', 'aria2c', 'http', 'https', 'xh']);
const TEXT_PROGRAMS = new Set(['echo', 'printf', 'true', 'false', ':']);
const WRAPPERS = new Set([
   'sudo',
   'env',
   'command',
   'builtin',
   'exec',
   'nohup',
   'time',
   'nice',
   'timeout',
   'stdbuf',
   'noglob',
   'xargs',
]);
const SHELL_KEYWORDS = new Set([
   '{',
   '}',
   '!',
   'if',
   'then',
   'elif',
   'else',
   'while',
   'until',
   'do',
]);
const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s;
const GITHUB_MERGE_API = /(?:^|\/)pulls\/\d+\/merge(?:$|[?/])/;
const GITHUB_REFS_API = /(?:^|\/)git\/refs(?:$|[?/])/;
const GITHUB_REVIEWS_API = /(?:^|\/)pulls\/\d+\/reviews(?:$|[?/])/;
const GITHUB_SETTINGS_API =
   /(?:^|\/)(?:rulesets|branches\/[^/]+\/protection|environments|actions\/(?:secrets|variables|permissions)|dependabot\/secrets|hooks|keys|collaborators|secret-scanning|code-security|vulnerability-alerts|automated-security-fixes)(?:$|[?/])/;
const GRAPHQL_FORBIDDEN =
   /mergePullRequest|enablePullRequestAutoMerge|event:\s*APPROVE|(?:create|update|delete)(?:BranchProtectionRule|RepositoryRuleset)/;
const VARIABLE = /\$\{?([A-Za-z_]\w*)/g;
const GH_VALUE_FLAGS = new Set([
   '-R',
   '--repo',
   '-H',
   '--header',
   '-q',
   '--jq',
   '-t',
   '--template',
   '--hostname',
   '--cache',
   '-p',
   '--preview',
]);

class Blocked extends Error {}

function block(reason) {
   throw new Blocked(reason);
}

function ask(state, reason) {
   state.ask ??= reason;
}

function userHome() {
   return process.env.HOME || homedir();
}

function realPath(path) {
   try {
      return realpathSync(path);
   } catch {
      return null;
   }
}

function resolveExisting(path) {
   let current = path;
   const rest = [];
   while (!existsSync(current)) {
      const parent = dirname(current);
      if (parent === current) return path;
      rest.unshift(basename(current));
      current = parent;
   }
   const real = realPath(current);
   return real === null ? path : join(real, ...rest);
}

function isInside(path, root) {
   const rel = relative(root, path);
   return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function spellings(path) {
   return [...new Set([path, resolveExisting(path)])];
}

function isSecretName(name) {
   return (
      config.SECRET_FILE_NAMES.some((pattern) => pattern.test(name)) &&
      !config.SECRET_FILE_EXCEPTIONS.some((pattern) => pattern.test(name))
   );
}

export function secretReason(path, home = userHome()) {
   const homes = [...new Set([home, realPath(home)].filter(Boolean))];
   for (const spelling of spellings(path)) {
      const segments = spelling.split('/').filter(Boolean);
      const secretSegment = segments.find(isSecretName);
      if (secretSegment) return `${spelling} is a secret file (${secretSegment})`;
      if (/^\/proc\/[^/]+\/environ$/.test(spelling))
         return `${spelling} holds a process environment`;
      for (const root of homes) {
         const hit = config.SECRET_HOME_PATHS.find((entry) =>
            isInside(spelling, join(root, entry)),
         );
         if (hit) return `${spelling} is inside ~/${hit}, which holds credentials`;
      }
   }
   return null;
}

function wordToPath(word, cwd, home) {
   const value = /^--?[\w-]+=(.*)$/s.exec(word)?.[1] ?? ASSIGNMENT.exec(word)?.[2] ?? word;
   let path = value;
   if (path === '~' || path.startsWith('~/')) path = home + path.slice(1);
   else if (/^\$\{?HOME\}?(?:\/|$)/.test(path)) path = home + path.replace(/^\$\{?HOME\}?/, '');
   if (path === '' || (path === word && word.startsWith('-'))) return null;
   return resolve(cwd, path);
}

function closingParen(src, start) {
   let depth = 1;
   let i = start;
   const heredocs = [];
   while (i < src.length) {
      const c = src[i];
      if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
         const heredoc = readHeredocDelimiter(src, i + 2);
         heredocs.push(heredoc);
         i = heredoc.end;
         continue;
      }
      if (c === '\n' && heredocs.length > 0) {
         i = readHeredocBodies(src, i + 1, heredocs.splice(0)).end;
         continue;
      }
      if (c === '\\') {
         i += 2;
         continue;
      }
      if (c === "'") {
         const end = src.indexOf("'", i + 1);
         i = end === -1 ? src.length : end + 1;
         continue;
      }
      if (c === '"') {
         i += 1;
         while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
         i += 1;
         continue;
      }
      if (c === '(') depth += 1;
      if (c === ')') {
         depth -= 1;
         if (depth === 0) return i + 1;
      }
      i += 1;
   }
   return src.length;
}

function readHeredocDelimiter(src, start) {
   let i = start;
   const stripTabs = src[i] === '-';
   if (stripTabs) i += 1;
   while (src[i] === ' ' || src[i] === '\t') i += 1;
   let delimiter = '';
   while (i < src.length && !' \t\n;&|<>()'.includes(src[i])) {
      const c = src[i];
      if (c === "'" || c === '"') {
         const end = src.indexOf(c, i + 1);
         delimiter += src.slice(i + 1, end === -1 ? src.length : end);
         i = end === -1 ? src.length : end + 1;
      } else if (c === '\\') {
         delimiter += src[i + 1] ?? '';
         i += 2;
      } else {
         delimiter += c;
         i += 1;
      }
   }
   return { delimiter, stripTabs, end: i };
}

function readHeredocBodies(src, start, heredocs) {
   let i = start;
   const bodies = [];
   for (const { delimiter, stripTabs } of heredocs) {
      const lines = [];
      while (i < src.length) {
         const end = src.indexOf('\n', i);
         const lineEnd = end === -1 ? src.length : end;
         let line = src.slice(i, lineEnd);
         if (stripTabs) line = line.replace(/^\t+/, '');
         i = lineEnd + 1;
         if (line === delimiter) break;
         lines.push(line);
      }
      bodies.push(lines.join('\n'));
   }
   return { bodies, end: Math.min(i, src.length) };
}

function closingBacktick(src, start) {
   let i = start;
   while (i < src.length && src[i] !== '`') i += src[i] === '\\' ? 2 : 1;
   return Math.min(i + 1, src.length);
}

/**
 * Splits a command line into simple commands and nested command texts. Each command carries its
 * words, the number of its pipeline (commands joined by `|` share it), the texts of the command
 * substitutions in its words and the bodies of its here-documents.
 * @param {string} src
 * @returns {{ commands: { words: string[], pipeline: number, substitutions: string[], heredocs: string[] }[], nested: string[] }}
 */
export function lex(src) {
   const commands = [];
   const nested = [];
   const pendingHeredocs = [];
   let pipeline = 0;
   let current = { words: [], pipeline, substitutions: [], heredocs: [] };
   let word = null;
   const endWord = () => {
      if (word !== null) current.words.push(word);
      word = null;
   };
   const endCommand = (nextPipeline) => {
      endWord();
      if (current.words.length > 0) commands.push(current);
      if (nextPipeline) pipeline += 1;
      current = { words: [], pipeline, substitutions: [], heredocs: [] };
   };
   const append = (text) => {
      word = (word ?? '') + text;
   };
   const substitution = (text) => {
      nested.push(text);
      current.substitutions.push(text);
      append(SUBSTITUTION);
   };

   let i = 0;
   while (i < src.length) {
      const c = src[i];
      const next = src[i + 1];
      if (c === '\\') {
         if (next === '\n') i += 2;
         else {
            append(next ?? '');
            i += 2;
         }
         continue;
      }
      if (c === "'") {
         const end = src.indexOf("'", i + 1);
         append(src.slice(i + 1, end === -1 ? src.length : end));
         i = end === -1 ? src.length : end + 1;
         continue;
      }
      if (c === '"') {
         append('');
         i += 1;
         while (i < src.length && src[i] !== '"') {
            if (src[i] === '\\' && '"\\$`\n'.includes(src[i + 1] ?? '')) {
               if (src[i + 1] !== '\n') append(src[i + 1]);
               i += 2;
            } else if (src[i] === '$' && src[i + 1] === '(') {
               const end = closingParen(src, i + 2);
               substitution(src.slice(i + 2, end - 1));
               i = end;
            } else if (src[i] === '`') {
               const end = closingBacktick(src, i + 1);
               substitution(src.slice(i + 1, end - 1));
               i = end;
            } else {
               append(src[i]);
               i += 1;
            }
         }
         i += 1;
         continue;
      }
      if ((c === '$' || c === '<' || c === '>') && next === '(') {
         const end = closingParen(src, i + 2);
         substitution(src.slice(i + 2, end - 1));
         i = end;
         continue;
      }
      if (c === '`') {
         const end = closingBacktick(src, i + 1);
         substitution(src.slice(i + 1, end - 1));
         i = end;
         continue;
      }
      if (c === '(' && word === null) {
         const end = closingParen(src, i + 1);
         nested.push(src.slice(i + 1, end - 1));
         endCommand(true);
         i = end;
         continue;
      }
      if (c === '#' && word === null) {
         const end = src.indexOf('\n', i);
         i = end === -1 ? src.length : end;
         continue;
      }
      if (c === ' ' || c === '\t') {
         endWord();
         i += 1;
         continue;
      }
      if (c === '\n' && pendingHeredocs.length > 0) {
         const owners = pendingHeredocs.splice(0);
         endCommand(true);
         const { bodies, end } = readHeredocBodies(
            src,
            i + 1,
            owners.map((owner) => owner.heredoc),
         );
         owners.forEach((owner, index) => owner.command.heredocs.push(bodies[index] ?? ''));
         i = end;
         continue;
      }
      if (c === '|') {
         const isPipe = next !== '|';
         endCommand(!isPipe);
         i += isPipe && next === '&' ? 2 : isPipe ? 1 : 2;
         continue;
      }
      if (c === '\n' || c === ';' || c === '&' || c === ')') {
         if (c === '&' && next === '>') {
            append(c);
            i += 1;
            continue;
         }
         endCommand(true);
         i += 1;
         continue;
      }
      if (c === '<' && next === '<' && src[i + 2] !== '<') {
         const heredoc = readHeredocDelimiter(src, i + 2);
         pendingHeredocs.push({ heredoc, command: current });
         endWord();
         i = heredoc.end;
         continue;
      }
      if (c === '>' || c === '<') {
         if (word !== null && !/^\d+$/.test(word) && word !== '&') endWord();
         append(c);
         while (src[i + 1] === '>' || src[i + 1] === '&' || src[i + 1] === '<') {
            i += 1;
            append(src[i]);
         }
         endWord();
         i += 1;
         continue;
      }
      append(c);
      i += 1;
   }
   endCommand(true);
   return { commands, nested };
}

const isRedirection = (word) => /^\d*[<>]/.test(word) || word.startsWith('&>');
const isDynamic = (word) => word.includes(SUBSTITUTION) || word.includes('$');

export function unwrap(words) {
   const assignments = [];
   const wrappers = [];
   let i = 0;
   while (i < words.length) {
      const w = words[i];
      const assignment = ASSIGNMENT.exec(w);
      if (assignment) {
         assignments.push({ name: assignment[1], value: assignment[2] });
         i += 1;
         continue;
      }
      if (SHELL_KEYWORDS.has(w)) {
         i += 1;
         continue;
      }
      const program = basename(w);
      if (!WRAPPERS.has(program)) break;
      if (program === 'command' && /^-[vV]$/.test(words[i + 1] ?? '')) break;
      wrappers.push(program);
      i += 1;
      while (i < words.length && words[i].startsWith('-')) {
         const option = words[i];
         i += 1;
         const takesValue =
            (program === 'sudo' && ['-u', '-g', '-C', '-D', '-h', '-p', '-U'].includes(option)) ||
            (program === 'env' && ['-u', '-C', '-S'].includes(option)) ||
            (program === 'nice' && option === '-n') ||
            (program === 'timeout' && ['-s', '-k', '--signal', '--kill-after'].includes(option)) ||
            (program === 'xargs' && ['-I', '-n', '-P', '-L', '-d', '-E', '-s'].includes(option));
         if (takesValue) i += 1;
      }
      if (program === 'timeout' && i < words.length) i += 1;
   }
   return { assignments, wrappers, args: words.slice(i) };
}

function checkSecretWord(word, state) {
   for (const [, name] of word.matchAll(VARIABLE)) {
      if (config.SECRET_ENV_NAME.test(name)) block(`$${name} holds a secret`);
   }
   if (isRedirection(word)) return;
   const candidates = [word];
   const colon = word.lastIndexOf(':');
   if (colon !== -1 && !word.includes('://')) candidates.push(word.slice(colon + 1));
   for (const candidate of candidates) {
      if (/[*?[{]/.test(candidate) && secretGlob(candidate)) {
         block(`${candidate} selects secret files; ask a human to look it up`);
      }
      const path = wordToPath(candidate, state.cwd, state.home);
      if (path === null) continue;
      const reason = secretReason(path, state.home);
      if (reason) block(`${reason}; ask a human to look it up`);
   }
}

function checkEnvironmentDump(program, args, wrappers) {
   const rest = args.slice(1);
   if (program === 'printenv') block('printenv prints the environment, which may hold secrets');
   if (args.length === 0 && wrappers.includes('env')) {
      block('env without a command prints the environment, which may hold secrets');
   }
   if (program === 'export' && (rest.length === 0 || rest.every((arg) => arg === '-p'))) {
      block('export without arguments prints the environment');
   }
   if (
      (program === 'declare' || program === 'typeset') &&
      (rest.length === 0 || rest.every((arg) => /^-[a-zA-Z]*[px][a-zA-Z]*$/.test(arg)))
   ) {
      block(`${program} without names prints the variables`);
   }
   if (program === 'set' && rest.length === 0) block('set without arguments prints the variables');
   if (program === 'compgen' && rest.some((arg) => /^-[a-zA-Z]*[ev][a-zA-Z]*$/.test(arg))) {
      block('compgen -e/-v lists the variables');
   }
   if (program === 'ps' && rest.some((arg) => /^[a-zA-Z]*e[a-zA-Z]*$/.test(arg))) {
      block('ps e prints the environment of processes');
   }
}

function git(cwd, args) {
   try {
      return execFileSync('git', args, {
         cwd,
         encoding: 'utf8',
         stdio: ['ignore', 'pipe', 'ignore'],
         timeout: 5000,
      }).trim();
   } catch {
      return null;
   }
}

const currentBranch = (cwd) => git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || null;
const upstreamBranch = (cwd) =>
   git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']) || null;

export function newBranchNames(subcommand, rest) {
   const names = [];
   const positionals = rest.filter((arg) => !arg.startsWith('-') && !isRedirection(arg));
   const valueAfter = (flags) => {
      rest.forEach((arg, j) => {
         if (flags.includes(arg)) names.push(rest[j + 1] ?? '');
         const long = flags.find((flag) => flag.startsWith('--') && arg.startsWith(`${flag}=`));
         if (long) names.push(arg.slice(long.length + 1));
      });
   };
   if (subcommand === 'checkout') valueAfter(['-b', '-B', '--orphan']);
   if (subcommand === 'switch') valueAfter(['-c', '-C', '--create', '--force-create', '--orphan']);
   if (subcommand === 'worktree' && rest[0] === 'add') valueAfter(['-b', '-B']);
   if (subcommand === 'branch') {
      const flags = rest.filter((arg) => arg.startsWith('-'));
      const renames = ['-m', '-M', '-c', '-C', '--move', '--copy'];
      const creates = ['-f', '--force', '-t', '--track', '--no-track'];
      if (flags.some((flag) => renames.includes(flag))) {
         if (positionals.length > 0) names.push(positionals.at(-1));
      } else if (
         positionals.length > 0 &&
         flags.every((flag) => creates.includes(flag) || flag.startsWith('--track='))
      ) {
         names.push(positionals[0]);
      }
   }
   return names;
}

function checkBranchName(name) {
   if (isDynamic(name))
      block(`a branch name the shell computes (${name}); name the branch explicitly`);
   if (!config.BRANCH_NAME_RULES.some((rule) => rule.test(name))) {
      block(
         `branch name '${name}' breaks the naming rule: mm-<fe|be|ci>-<description> or mm-<key>-<number>, lowercase letters, digits and '-' (AGENTS.md § Git)`,
      );
   }
}

const GIT_HIDING_CONFIG = /^(?:alias\..+|remote\..+\.(?:push|pushurl|mirror)|push\.default)$/i;

function checkGitConfig(args, i, env) {
   for (let k = 1; k < i; k += 1) {
      if (args[k] === '-c' && GIT_HIDING_CONFIG.test((args[k + 1] ?? '').split('=')[0])) {
         block(`git -c ${args[k + 1]} hides what the command does; run the full git command`);
      }
      if (args[k] === '--config-env' || args[k].startsWith('--config-env=')) {
         block(
            'git --config-env sets configuration the guard cannot see; run the full git command',
         );
      }
   }
   if (Object.keys(env).some((name) => /^GIT_CONFIG_(?:COUNT|KEY_\d+|PARAMETERS)$/.test(name))) {
      block(
         'GIT_CONFIG_* variables set configuration the guard cannot see; run the full git command',
      );
   }
   if (args[i] !== 'config') return;
   const words = args.slice(i + 1).filter((arg) => !arg.startsWith('-'));
   const key = words[0] === 'set' ? words[1] : words[0];
   const value = words[0] === 'set' ? words[2] : words[1];
   if (key !== undefined && value !== undefined && GIT_HIDING_CONFIG.test(key)) {
      block(`git config ${key} hides what a later git command does; run the full git command`);
   }
}

const GIT_BUILTINS = new Set(
   (
      'add am apply bisect blame branch checkout cherry-pick clean clone commit config describe diff ' +
      'fetch for-each-ref format-patch gc grep init log ls-files ls-remote merge merge-base mv notes ' +
      'pull push range-diff rebase reflog remote reset restore rev-list rev-parse revert rm shortlog ' +
      'show sparse-checkout stash status submodule switch symbolic-ref tag update-ref worktree'
   ).split(' '),
);

function checkGitAlias(subcommand, gitCwd) {
   if (subcommand === undefined || GIT_BUILTINS.has(subcommand) || !/^[\w-]+$/.test(subcommand))
      return;
   let expansion;
   try {
      expansion = execFileSync('git', ['-C', gitCwd, 'config', '--get', `alias.${subcommand}`], {
         encoding: 'utf8',
         stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
   } catch {
      return;
   }
   const first = expansion.split(/\s+/)[0];
   if (
      expansion.startsWith('!') ||
      ['push', 'checkout', 'switch', 'branch', 'worktree'].includes(first)
   ) {
      block(`git ${subcommand} is an alias for "${expansion}"; run the full git command`);
   }
}

function checkGit(args, cwd, env = {}) {
   let i = 1;
   let gitCwd = cwd;
   while (i < args.length && args[i].startsWith('-')) {
      const option = args[i];
      if (option === '-C') gitCwd = resolve(gitCwd, args[i + 1] ?? '.');
      i += ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(option)
         ? 2
         : 1;
   }
   checkGitConfig(args, i, env);
   checkGitAlias(args[i], gitCwd);
   for (const name of newBranchNames(args[i], args.slice(i + 1))) checkBranchName(name);
   if (args[i] !== 'push') return;
   const refspecs = [];
   let remote = null;
   for (let j = i + 1; j < args.length; j += 1) {
      const arg = args[j];
      if (arg === '--all' || arg === '--mirror' || arg === '--branches') {
         block(`git push ${arg} includes ${PROTECTED_BRANCHES.join(' and ')}`);
      }
      if (
         /^--force(?:-with-lease|-if-includes)?(?:=|$)/.test(arg) ||
         /^-[A-Za-z]*f[A-Za-z]*$/.test(arg)
      ) {
         block(`git push ${arg} rewrites remote history; never force push`);
      }
      if (arg === '--delete' || /^-[A-Za-z]*d[A-Za-z]*$/.test(arg) || arg === '--prune') {
         block(`git push ${arg} deletes remote branches; ask a human`);
      }
      if (arg === '--repo') {
         remote = args[j + 1] ?? '';
         j += 1;
         continue;
      }
      if (arg.startsWith('--repo=')) {
         remote = arg.slice('--repo='.length);
         continue;
      }
      if (['-o', '--push-option', '--receive-pack', '--exec'].includes(arg)) {
         j += 1;
         continue;
      }
      if (arg.startsWith('-') || isRedirection(arg)) continue;
      if (remote === null) remote = arg;
      else refspecs.push(arg);
   }
   if (remote !== null && config.PUBLISH_ONLY_REPOSITORIES.some((repo) => repo.test(remote))) {
      block(`git push to ${remote}: the public snapshot is published by the owner only`);
   }
   if (refspecs.length === 0 || refspecs.some(isDynamic)) {
      const what = refspecs.length === 0 ? 'without a refspec' : 'with a computed refspec';
      const branch = currentBranch(gitCwd);
      if (branch === null || isProtected(branch)) {
         block(`git push ${what} on ${branch ?? 'an unknown branch'}; name the branch explicitly`);
      }
      const upstream = upstreamBranch(gitCwd);
      if (upstream !== null && isProtected(upstream.split('/').slice(1).join('/'))) {
         block(`git push ${what}: ${branch} tracks ${upstream}; use git push -u origin <branch>`);
      }
   }
   for (const refspec of refspecs.filter((spec) => !isDynamic(spec))) {
      if (refspec.startsWith('+')) block(`git push ${refspec} is a force push`);
      if (refspec.startsWith(':')) block(`git push ${refspec} deletes a remote branch`);
      let target = refspec.includes(':') ? refspec.slice(refspec.lastIndexOf(':') + 1) : refspec;
      if (target === 'HEAD' || target === '@')
         target = currentBranch(gitCwd) ?? PROTECTED_BRANCHES[0];
      const branch = target.replace(/^refs\/heads\//, '');
      if (isProtected(branch)) {
         block(
            `git push to ${branch} (${refspec}): ${PROTECTED_BRANCHES.join(' and ')} change only through a reviewed pull request or by the owner`,
         );
      }
   }
}

function checkGh(args) {
   const positional = [];
   const fields = [];
   let method = null;
   let hasFields = false;
   for (let i = 1; i < args.length; i += 1) {
      const arg = args[i];
      if (['-f', '-F', '--field', '--raw-field', '--input'].includes(arg)) {
         hasFields = true;
         fields.push(args[i + 1] ?? '');
         i += 1;
      } else if (GH_VALUE_FLAGS.has(arg)) i += 1;
      else if (arg === '-X' || arg === '--method') {
         method = (args[i + 1] ?? '').toUpperCase();
         i += 1;
      } else if (/^(?:-X|--method=)(.+)$/.test(arg)) {
         method = /^(?:-X|--method=)(.+)$/.exec(arg)[1].toUpperCase();
      } else if (!arg.startsWith('-')) positional.push(arg);
   }
   const [group, sub] = positional;
   if (group === 'pr' && sub === 'merge') {
      if (args.includes('--admin')) {
         block('gh pr merge --admin bypasses the branch rules; a human merges after review');
      }
      if (args.includes('--auto')) {
         block('gh pr merge --auto merges without a human at the moment of merge; a human merges');
      }
   }
   if (group === 'pr' && sub === 'review' && args.some((a) => a === '--approve' || a === '-a')) {
      block('an agent never approves a pull request; the review is a human decision');
   }
   if (['secret', 'variable'].includes(group) && ['set', 'delete', 'remove'].includes(sub)) {
      block(`gh ${group} ${sub} changes the CI and deploy configuration; ask the owner`);
   }
   if (group === 'repo' && ['delete', 'archive', 'unarchive', 'rename', 'edit'].includes(sub)) {
      block(`gh repo ${sub} changes the repository settings; ask the owner`);
   }
   if (group === 'auth' && (sub === 'token' || args.some((a) => /^(?:-t|--show-token)$/.test(a)))) {
      block('gh auth token prints the GitHub token; use gh commands, which the guard checks');
   }
   if (group === 'workflow' && sub === 'disable') {
      block('gh workflow disable switches off a CI check; ask the owner');
   }
   if (group !== 'api') return;
   method ??= hasFields ? 'POST' : 'GET';
   if (positional.some((arg) => GITHUB_MERGE_API.test(arg))) {
      block('merging a pull request through the API bypasses review; a human merges');
   }
   if ([...args, ...fields].some((arg) => GRAPHQL_FORBIDDEN.test(arg))) {
      block('merging, approving or changing branch rules through the GraphQL API; a human does it');
   }
   if (method !== 'GET' && positional.some((arg) => GITHUB_REFS_API.test(arg))) {
      block(`gh api ${method} on git/refs changes or deletes branches outside a pull request`);
   }
   if (
      positional.some((arg) => GITHUB_REVIEWS_API.test(arg)) &&
      fields.some((field) => /^event=APPROVE$/i.test(field))
   ) {
      block('an agent never approves a pull request; the review is a human decision');
   }
   if (method !== 'GET' && positional.some((arg) => GITHUB_SETTINGS_API.test(arg))) {
      block(
         `gh api ${method} changes repository settings (rules, secrets, environments); ask the owner`,
      );
   }
}

const RUNNERS = new Set(['pnpm', 'npm', 'npx', 'pnpx', 'yarn', 'bun', 'bunx']);
const SCRIPT_RUNNERS = new Set([
   'node',
   'tsx',
   'ts-node',
   'bun',
   'deno',
   'esno',
   'vite-node',
   'jiti',
]);
const RUNNER_VALUE_OPTIONS = {
   pnpm: ['--filter', '-F', '--dir', '-C', '--loglevel', '--reporter', '--workspace-concurrency'],
   npm: ['--prefix', '-w', '--workspace', '--loglevel', '-p', '--package'],
   npx: ['-p', '--package'],
   pnpx: ['-p', '--package'],
   yarn: ['--cwd'],
   bun: ['--cwd', '--filter', '-F'],
   bunx: ['-p', '--package'],
};
const RUNNER_BUILTINS = {
   pnpm: new Set([
      'install',
      'i',
      'add',
      'remove',
      'rm',
      'uninstall',
      'un',
      'update',
      'up',
      'upgrade',
      'link',
      'ln',
      'unlink',
      'import',
      'rebuild',
      'rb',
      'prune',
      'fetch',
      'patch',
      'patch-commit',
      'patch-remove',
      'store',
      'list',
      'ls',
      'll',
      'outdated',
      'why',
      'audit',
      'licenses',
      'root',
      'bin',
      'setup',
      'init',
      'env',
      'config',
      'deploy',
      'pack',
      'dedupe',
      'doctor',
      'cache',
      'approve-builds',
      'install-test',
      'it',
   ]),
   yarn: new Set([
      'add',
      'install',
      'remove',
      'up',
      'upgrade',
      'info',
      'init',
      'link',
      'unlink',
      'pack',
      'why',
      'config',
      'cache',
      'set',
      'plugin',
      'dedupe',
      'constraints',
   ]),
   bun: new Set([
      'install',
      'i',
      'add',
      'a',
      'remove',
      'rm',
      'update',
      'link',
      'unlink',
      'pm',
      'init',
      'create',
      'build',
      'test',
      'upgrade',
      'outdated',
   ]),
};
const NPM_SCRIPT_COMMANDS = new Set(['test', 't', 'start', 'stop', 'restart']);

export function programName(word) {
   const scoped = /^(@[^/@]+\/[^@]+)(?:@.*)?$/.exec(word);
   const name = scoped ? scoped[1] : basename(word).replace(/@.*$/, '');
   return config.PACKAGE_BINARIES[name] ?? name;
}

export function runnerTarget(args) {
   const runner = programName(args[0]);
   const valueOptions = new Set(RUNNER_VALUE_OPTIONS[runner] ?? []);
   let mode = ['npx', 'pnpx', 'bunx'].includes(runner) ? 'exec' : 'top';
   const target = { args: [], script: null, shell: null, publish: false };
   for (let i = 1; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--') continue;
      if (arg.startsWith('-')) {
         if (mode === 'exec' && (arg === '-c' || arg === '--call')) {
            target.shell = args[i + 1] ?? '';
            i += 1;
         } else if (valueOptions.has(arg)) i += 1;
         continue;
      }
      if (mode === 'script') {
         target.script = arg;
         return target;
      }
      if (mode === 'exec') {
         target.args = args.slice(i);
         return target;
      }
      if (runner === 'yarn' && arg === 'workspace') {
         i += 1;
         continue;
      }
      if (['exec', 'dlx', 'x'].includes(arg)) {
         mode = 'exec';
         continue;
      }
      if (arg === 'run' || arg === 'run-script') {
         mode = 'script';
         continue;
      }
      if (arg === 'publish' || (arg === 'npm' && args[i + 1] === 'publish')) {
         target.publish = true;
         return target;
      }
      if (runner === 'npm') {
         if (NPM_SCRIPT_COMMANDS.has(arg)) target.script = arg;
         return target;
      }
      if (RUNNER_BUILTINS[runner]?.has(arg)) return target;
      target.script = arg;
      target.args = args.slice(i);
      return target;
   }
   return target;
}

function checkProviderCli(program, args) {
   const cli = config.PROVIDER_CLIS[program];
   if (!cli) return;
   const rest = args.slice(1);
   if (rest.length > 0 && rest.every((arg) => config.HARMLESS_CLI_OPTIONS.includes(arg))) return;
   const words = rest.filter((arg) => !arg.startsWith('-') && !isRedirection(arg));
   if (words[0] === 'help' || words[0] === 'version') return;
   if (cli.allowed.some((sequence) => sequence.every((word, k) => words[k] === word))) return;
   const shown = [program, ...words.slice(0, 2)].join(' ');
   block(
      `${shown} talks to ${cli.reason}; deploys and provider changes run in CI or by the owner, and agents have no provider credentials`,
   );
}

function checkDocker(program, args) {
   const words = args.slice(1).filter((arg) => !arg.startsWith('-'));
   const first = program === 'docker-compose' ? 'compose' : words[0];
   if (first === 'push' || first === 'login') {
      block(`docker ${first} talks to a registry; images are built by Railway and CI`);
   }
   if (
      ['image', 'manifest', 'compose', 'buildx', 'trust'].includes(first) &&
      words.includes('push')
   ) {
      block('docker … push uploads an image to a registry; images are built by Railway and CI');
   }
   if (
      args.includes('--push') ||
      args.some(
         (arg) => /^(?:--output=|-o)?type=registry\b/.test(arg) && arg.includes('type=registry'),
      )
   ) {
      block(
         'docker build --push uploads an image to a registry; images are built by Railway and CI',
      );
   }
}

const COMPOSE_VALUE_OPTIONS = new Set([
   '-f',
   '--file',
   '-p',
   '--project-name',
   '--project-directory',
   '--env-file',
   '--profile',
   '--ansi',
   '--progress',
   '--parallel',
]);
const COMPOSE_ENV = /^(?:COMPOSE_[A-Z_]+|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG)$/;
const COMPOSE_SUBCOMMAND_VALUE_OPTIONS = new Set([
   '-e',
   '--env',
   '--env-from-file',
   '-l',
   '--label',
   '-u',
   '--user',
   '-w',
   '--workdir',
   '--name',
   '--entrypoint',
   '-p',
   '--publish',
   '--pull',
   '--cap-drop',
   '--index',
   '--scale',
   '-t',
   '--timeout',
   '--wait-timeout',
   '--exit-code-from',
   '--attach',
   '--no-attach',
]);
const COMPOSE_CONTAINER_COMMANDS = new Set(['run', 'exec', 'create', 'up']);
const COMPOSE_FILES = ['docker-compose.yml', '.github/compose.ci.yml'];
const COMPOSE_INSTEAD =
   'use the compose files of the repository from its root (`docker compose up -d --wait db`)';

function checkDockerCompose(words, state, env) {
   const shown = (word) => `docker compose ${word}`;
   for (const name of Object.keys(env)) {
      if (COMPOSE_ENV.test(name)) {
         block(`${name} changes what docker compose runs; ${COMPOSE_INSTEAD}`);
      }
   }
   const root = realPath(state.root) ?? state.root;
   const cwd = realPath(state.cwd) ?? state.cwd;
   if (cwd !== root) {
      block(`docker compose reads the compose files of its directory; ${COMPOSE_INSTEAD}`);
   }
   let i = 0;
   for (; i < words.length && words[i].startsWith('-'); i += 1) {
      const [option, inline] = words[i].split(/=(.*)/s);
      const value = inline ?? (COMPOSE_VALUE_OPTIONS.has(option) ? words[++i] : undefined);
      if (option === '-f' || option === '--file') {
         const path = value === undefined ? null : wordToPath(value, state.cwd, state.home);
         if (path === null || !COMPOSE_FILES.some((file) => path === join(state.cwd, file))) {
            block(`${shown(option)} ${value ?? ''} runs another compose file; ${COMPOSE_INSTEAD}`);
         }
      } else if (option === '--project-directory') {
         const path = value === undefined ? null : wordToPath(value, state.cwd, state.home);
         if (path === null || (realPath(path) ?? path) !== root) {
            block(`${shown(option)} points at another project; ${COMPOSE_INSTEAD}`);
         }
      } else if (option === '--env-file') {
         block(`${shown(option)} changes the values of the compose file; ${COMPOSE_INSTEAD}`);
      } else if (
         option === '-H' ||
         option === '--host' ||
         option === '--context' ||
         option === '-c'
      ) {
         block(`${shown(option)} talks to another Docker daemon; ${COMPOSE_INSTEAD}`);
      }
   }
   const subcommand = words[i];
   const rest = words.slice(i + 1);
   if (COMPOSE_CONTAINER_COMMANDS.has(subcommand)) {
      for (let k = 0; k < rest.length && rest[k].startsWith('-'); k += 1) {
         const [option, inline] = rest[k].split(/=(.*)/s);
         if (inline === undefined && COMPOSE_SUBCOMMAND_VALUE_OPTIONS.has(option)) {
            k += 1;
            continue;
         }
         if (
            ['-v', '--volume', '--privileged', '--cap-add', '--pid', '--device'].includes(option)
         ) {
            block(
               `${shown(subcommand)} ${option} gives the container access to the host; the services of docker-compose.yml need no extra mounts or privileges`,
            );
         }
         if (option === '--network' || option === '--net') {
            const value = inline ?? rest[(k += 1)];
            if (value === 'host') {
               block(
                  `${shown(subcommand)} ${option} host puts the container on the host network; the stack has its own network`,
               );
            }
         }
      }
   }
   const safe =
      i === 0 &&
      ((subcommand === 'up' && rest.join(' ') === '-d --wait db') ||
         subcommand === 'ps' ||
         subcommand === 'logs');
   if (!safe) {
      ask(state, `${['docker compose', ...words].join(' ')} runs Docker with your full rights`);
   }
}

export function isLocalDatabaseUrl(value) {
   if (typeof value !== 'string' || isDynamic(value)) return false;
   try {
      const url = new URL(value);
      if (!/^postgres(?:ql)?:$/.test(url.protocol)) return false;
      if (url.searchParams.has('host')) return false;
      return config.LOCAL_DATABASE_HOSTS.includes(url.hostname);
   } catch {
      return false;
   }
}

function requireLocalDatabase(what, env) {
   for (const name of config.DATABASE_URL_VARIABLES) {
      if (env[name] === undefined) {
         block(
            `${what} connects to the database of apps/api/.env, which may be staging or production; set ${config.DATABASE_URL_VARIABLES.join(' and ')} on the command line to a local database`,
         );
      }
      if (!isLocalDatabaseUrl(env[name])) {
         block(
            `${what}: ${name} is not a local database (${config.LOCAL_DATABASE_HOSTS.join(', ')})`,
         );
      }
   }
}

const PRISMA_DATABASE_COMMANDS = {
   migrate: new Set(['deploy', 'dev', 'reset', 'resolve', 'status']),
   db: new Set(['push', 'pull', 'execute', 'seed']),
};
const PRISMA_URL_OPTIONS = ['--url', '--from-url', '--to-url', '--shadow-database-url'];

function checkPrisma(args, env) {
   const positional = [];
   const urls = [];
   let configDatasource = false;
   for (let i = 1; i < args.length; i += 1) {
      const arg = args[i];
      const [option, inline] = arg.split(/=(.*)/s, 2);
      if (PRISMA_URL_OPTIONS.includes(option)) {
         urls.push(inline ?? args[i + 1]);
         if (inline === undefined) i += 1;
      } else if (/^--(?:from|to)-config-datasource$/.test(option)) configDatasource = true;
      else if (
         [
            '--schema',
            '--config',
            '--name',
            '-n',
            '--file',
            '--from-schema',
            '--to-schema',
            '--from-migrations',
            '--to-migrations',
            '--applied',
            '--rolled-back',
            '--output',
            '--script',
         ].includes(arg)
      )
         i += 1;
      else if (!arg.startsWith('-')) positional.push(arg);
   }
   const [group, sub] = positional;
   const what = `prisma ${[group, sub].filter(Boolean).join(' ')}`;
   for (const url of urls) {
      if (!isLocalDatabaseUrl(url)) block(`${what}: a database URL option is not a local database`);
   }
   const connects =
      group === 'studio' ||
      PRISMA_DATABASE_COMMANDS[group]?.has(sub) ||
      (group === 'migrate' && sub === 'diff' && configDatasource);
   if (connects) requireLocalDatabase(what, env);
}

const HTTP_METHOD_OPTION = /^(?:-X|--request|--method)(?:=?(.+))?$/;
const HTTP_DATA_OPTION =
   /^(?:-d|--data(?:-[a-z]+)?|-F|--form(?:-string)?|-T|--upload-file|--json|--post-data|--post-file|--body-data|--body-file)(?:=|$)/;
const GITHUB_API_HOST =
   /(?:^|\/\/|@)(?:api\.github\.com|uploads\.github\.com)(?:[/:?]|$)|github\.com\/api\//;

function checkHttpClient(args) {
   for (const arg of args.slice(1)) {
      if (GITHUB_MERGE_API.test(arg.replace(/^https?:\/\/[^/]+/, ''))) {
         block('merging a pull request through the API bypasses review; a human merges');
      }
   }
   if (!args.slice(1).some((arg) => GITHUB_API_HOST.test(arg))) return;
   let method = 'GET';
   for (let i = 1; i < args.length; i += 1) {
      const arg = args[i];
      const option = HTTP_METHOD_OPTION.exec(arg);
      if (option) {
         method = (option[1] ?? args[i + 1] ?? '').toUpperCase();
         if (option[1] === undefined) i += 1;
      } else if (/^-X[A-Za-z]+$/.test(arg)) method = arg.slice(2).toUpperCase();
      else if (HTTP_DATA_OPTION.test(arg)) method = method === 'GET' ? 'POST' : method;
      else if (/^(?:POST|PUT|PATCH|DELETE)$/.test(arg)) method = arg;
      else if (/^[\w.-]+:?=/.test(arg) && !arg.startsWith('-'))
         method = method === 'GET' ? 'POST' : method;
   }
   if (method !== 'GET' && method !== 'HEAD') {
      block(
         `${basename(args[0])} ${method} to the GitHub API skips the checks of gh api; use gh, or ask the owner`,
      );
   }
}

function downloads(src, depth) {
   if (depth > MAX_DEPTH) return true;
   const { commands, nested } = lex(src);
   return (
      commands.some(({ words }) => DOWNLOADERS.has(basename(unwrap(words).args[0] ?? ''))) ||
      nested.some((inner) => downloads(inner, depth + 1))
   );
}

function checkPipelines(commands) {
   const seen = new Map();
   for (const { words, pipeline } of commands) {
      const program = basename(unwrap(words).args[0] ?? '');
      if (EXECUTORS.has(program) && seen.get(pipeline)) {
         block(`${seen.get(pipeline)} | ${program} runs downloaded code; download, read, then run`);
      }
      if (DOWNLOADERS.has(program)) seen.set(pipeline, program);
   }
}

function checkRm(args, wrappers, state) {
   let recursive = false;
   const targets = [];
   let options = true;
   for (const arg of args.slice(1)) {
      if (options && arg === '--') {
         options = false;
         continue;
      }
      if (options && arg.startsWith('-') && arg !== '-') {
         if (arg === '--recursive' || /^-[A-Za-z]*[rR][A-Za-z]*$/.test(arg)) recursive = true;
         continue;
      }
      if (isRedirection(arg)) continue;
      targets.push(arg);
   }
   if (!recursive) return;
   if (wrappers.includes('xargs'))
      block('rm -r through xargs: the targets are unknown until it runs');
   const root = state.root;
   for (const target of targets) {
      if (isDynamic(target.replace(/^\$\{?HOME\}?/, ''))) {
         block(`rm -r ${target}: the path is computed by the shell; name it literally`);
      }
      const path = wordToPath(target, state.cwd, state.home);
      if (path === null) continue;
      const real = resolveExisting(path);
      const rel = relative(root, real);
      if (!isInside(real, root)) block(`rm -r ${target} is outside the project (${root})`);
      if (rel === '') block(`rm -r ${target} deletes the whole project`);
      if (rel === '.git' || rel.startsWith('.git/')) block(`rm -r ${target} deletes git data`);
   }
}

function checkCommand(command, state, depth, inherited = {}) {
   if (depth > MAX_DEPTH) block('the command nests too deep to check');
   const { assignments, wrappers, args } = unwrap(command.words);
   for (const { name, value } of assignments) checkSecretWord(`${name}=${value}`, state);
   const env = { ...state.env, ...inherited };
   for (const { name, value } of assignments) env[name] = value;
   checkEnvironmentDump(basename(args[0] ?? ''), args, wrappers);
   if (args.length === 0) {
      return;
   }
   const program = programName(args[0]);

   if (!TEXT_PROGRAMS.has(program)) {
      for (const word of args.slice(1)) checkSecretWord(word, state);
   } else {
      for (const word of args.slice(1)) {
         for (const [, name] of word.matchAll(VARIABLE)) {
            if (config.SECRET_ENV_NAME.test(name)) block(`$${name} holds a secret`);
         }
      }
   }

   if (program === 'cd') {
      const target =
         args[1] === undefined ? state.home : wordToPath(args[1], state.cwd, state.home);
      state.cwd = target ?? resolve(state.cwd, args[1] ?? '.');
      return;
   }
   if (EXECUTORS.has(program) && command.substitutions.some((src) => downloads(src, depth + 1))) {
      block(`${program} runs the output of a download; download, read, then run`);
   }
   if (SHELLS.has(program)) {
      const flag = args.findIndex((arg, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(arg));
      if (flag !== -1 && args[flag + 1] !== undefined) checkShell(args[flag + 1], state, depth + 1);
      for (const body of command.heredocs) checkShell(body, state, depth + 1);
   }
   if (program === 'eval') checkShell(args.slice(1).join(' '), state, depth + 1);
   if (program === 'export') {
      for (const arg of args.slice(1)) {
         const assignment = ASSIGNMENT.exec(arg);
         if (assignment) state.env[assignment[1]] = assignment[2];
      }
   }
   if (program === 'git') checkGit(args, state.cwd, env);
   if (program === 'gh') checkGh(args);
   if (DOWNLOADERS.has(program)) checkHttpClient(args);
   if (program === 'rm') checkRm(args, wrappers, state);
   if (program === 'docker' || program === 'docker-compose') checkDocker(program, args);
   if (program === 'docker-compose' || (program === 'docker' && args[1] === 'compose')) {
      checkDockerCompose(program === 'docker' ? args.slice(2) : args.slice(1), state, env);
   }
   if (program === 'prisma') checkPrisma(args, env);
   if (
      SCRIPT_RUNNERS.has(program) &&
      args.slice(1).some((arg) => config.DATABASE_SCRIPT_FILES.some((file) => file.test(arg)))
   ) {
      requireLocalDatabase(`${program} ${args.slice(1).join(' ')}`, env);
   }
   checkProviderCli(program, args);

   if (RUNNERS.has(program)) {
      const target = runnerTarget(args);
      if (target.publish) {
         block(
            `${program} publish publishes a package; the packages of this repository are private`,
         );
      }
      if (target.shell !== null) checkShell(target.shell, { ...state, env }, depth + 1);
      if (target.script !== null && config.DATABASE_SCRIPTS.includes(target.script)) {
         requireLocalDatabase(`${program} ${target.script}`, env);
      }
      if (target.args.length > 0) {
         const inner = {
            words: target.args,
            pipeline: command.pipeline,
            substitutions: [],
            heredocs: [],
         };
         checkCommand(inner, state, depth + 1, env);
      }
   }
}

function checkShell(src, state, depth = 0) {
   if (depth > MAX_DEPTH) block('the command nests too deep to check');
   const { commands, nested } = lex(src);
   checkPipelines(commands);
   for (const command of commands) checkCommand(command, state, depth);
   for (const inner of nested) checkShell(inner, { ...state, env: { ...state.env } }, depth + 1);
}

function projectRoot(cwd) {
   const top = git(cwd, ['rev-parse', '--show-toplevel']);
   const started = process.env.CLAUDE_PROJECT_DIR;
   if (started && top && isAgentWorktree(top, started)) return resolveExisting(resolve(top));
   return resolveExisting(resolve(started || top || cwd));
}

function isAgentWorktree(dir, started) {
   const common = git(started, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
   if (!common) return false;
   const commonReal = realPath(common);
   if (commonReal === null || basename(commonReal) !== '.git') return false;
   const main = dirname(commonReal);
   const worktreesDir = join(dirname(main), `${basename(main)}.worktrees`);
   const real = realPath(dir);
   if (real === null || !isInside(real, worktreesDir) || real === worktreesDir) return false;
   const listed = (git(started, ['worktree', 'list', '--porcelain']) ?? '')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => realPath(line.slice('worktree '.length)));
   return listed.includes(real);
}

function secretGlob(glob) {
   const name = glob.split('/').pop() ?? '';
   if (!/[*?[{]/.test(name)) return isSecretName(name);
   const pattern = new RegExp(
      `^${name
         .replace(/[.+^$()|\\]/g, '\\$&')
         .replace(/\*/g, '.*')
         .replace(/\?/g, '.')
         .replace(
            /\{([^}]*)\}/g,
            (_, alternatives) => `(?:${alternatives.split(',').join('|')})`,
         )}$`,
   );
   const literal = name.replace(/[*?[\]{}]/g, '');
   const samples = ['.env', '.env.local', '.env.production', 'id_rsa', 'server.pem', 'server.key'];
   return samples.some(
      (sample) =>
         pattern.test(sample) && literal.length > 0 && sample.includes(literal.replace(/^\./, '')),
   );
}

/**
 * Checks one hook input. Throws `Blocked` with the reason when the call must not run.
 * @param {{ tool_name: string, tool_input?: Record<string, unknown>, cwd?: string }} input
 */
export function checkToolCall(input, home = userHome()) {
   if (typeof input?.tool_name !== 'string') throw new TypeError('hook input without tool_name');
   const toolInput = input.tool_input ?? {};
   const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();

   if (input.tool_name === 'Bash') {
      if (typeof toolInput.command !== 'string') throw new TypeError('Bash input without command');
      const state = { cwd, home, root: projectRoot(cwd), env: {} };
      checkShell(toolInput.command, state);
      return state.ask ? { ask: state.ask } : {};
   }
   const globRoot =
      typeof toolInput.pattern === 'string' && input.tool_name === 'Glob'
         ? toolInput.pattern.split(/[*?[{]/, 1)[0]
         : undefined;
   for (const value of [toolInput.file_path, toolInput.path, toolInput.notebook_path, globRoot]) {
      if (typeof value !== 'string' || value === '') continue;
      const expanded = value === '~' || value.startsWith('~/') ? home + value.slice(1) : value;
      const reason = secretReason(resolve(cwd, expanded), home);
      if (reason) block(`${reason}; ask a human to look it up`);
   }
   if (input.tool_name === 'Glob' && typeof toolInput.pattern === 'string') {
      if (secretGlob(toolInput.pattern))
         block(`the pattern ${toolInput.pattern} selects secret files`);
   }
   if (input.tool_name === 'Grep' && typeof toolInput.glob === 'string') {
      if (secretGlob(toolInput.glob)) block(`the glob ${toolInput.glob} selects secret files`);
   }
   return {};
}

function main() {
   const input = JSON.parse(readFileSync(0, 'utf8'));
   try {
      const { ask: reason } = checkToolCall(input);
      if (reason && process.env.CLAUDE_PROJECT_DIR) {
         process.stdout.write(
            `${JSON.stringify({
               hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'ask',
                  permissionDecisionReason: `scripts/agent-hooks/guard-commands.mjs: ${reason}`,
               },
            })}
`,
         );
      }
   } catch (error) {
      if (!(error instanceof Blocked)) throw error;
      process.stderr.write(
         `Blocked by scripts/agent-hooks/guard-commands.mjs: ${error.message}. ` +
            'See docs/agentic-setup.md; ask a human if this is really needed.\n',
      );
      process.exit(2);
   }
}

const entry = process.argv[1] ? realPath(resolve(process.argv[1])) : null;
if (entry === null || entry === realPath(fileURLToPath(import.meta.url))) main();
