#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8'));
const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const filePath = input.tool_input?.file_path;

const realPath = (path) => {
   try {
      return realpathSync(path);
   } catch {
      return path;
   }
};
const isInside = (path, root) => {
   const rel = relative(realPath(root), realPath(path));
   return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

const prettier = join(projectDir, 'node_modules', 'prettier', 'bin', 'prettier.cjs');
if (
   typeof filePath === 'string' &&
   isInside(resolve(projectDir, filePath), projectDir) &&
   existsSync(filePath) &&
   existsSync(prettier)
) {
   try {
      execFileSync(
         process.execPath,
         [
            prettier,
            '--write',
            '--ignore-unknown',
            '--no-error-on-unmatched-pattern',
            '--log-level',
            'warn',
            filePath,
         ],
         { cwd: projectDir, stdio: ['ignore', 'ignore', 'pipe'], timeout: 50_000 },
      );
   } catch (error) {
      process.stderr.write(
         `Prettier could not format ${filePath}: ${String(error.stderr ?? error)}`,
      );
      process.exit(1);
   }
}
