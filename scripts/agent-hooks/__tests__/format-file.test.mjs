import { spawnSync } from 'node:child_process';
import {
   mkdirSync,
   mkdtempSync,
   readFileSync,
   realpathSync,
   rmSync,
   symlinkSync,
   writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const formatter = join(here, '..', 'format-file.mjs');
const prettierDir = dirname(createRequire(import.meta.url).resolve('prettier/package.json'));

const scratch = mkdtempSync(join(tmpdir(), 'format-file-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let caseNo = 0;
beforeEach(() => {
   caseNo += 1;
});

function project() {
   const dir = join(scratch, `project-${caseNo}`);
   mkdirSync(join(dir, 'node_modules'), { recursive: true });
   symlinkSync(realpathSync(prettierDir), join(dir, 'node_modules', 'prettier'));
   return dir;
}

function run(input, projectDir) {
   const result = spawnSync(process.execPath, [formatter], {
      input: JSON.stringify(input),
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: scratch, CLAUDE_PROJECT_DIR: projectDir },
   });
   return { status: result.status, stderr: result.stderr };
}
const format = (dir, file_path) =>
   run({ tool_name: 'Write', tool_input: { file_path, content: '' }, cwd: dir }, dir);

describe('format-file (PostToolUse Prettier)', () => {
   it('formats a file Prettier knows', () => {
      const dir = project();
      const file = join(dir, 'a.ts');
      writeFileSync(file, 'const a   =  {b:1}\n');
      expect(format(dir, file).status).toBe(0);
      expect(readFileSync(file, 'utf8')).toBe('const a = { b: 1 };\n');
   });

   it('formats when the project dir is reached through a symlink', () => {
      const dir = project();
      const link = join(scratch, `project-link-${caseNo}`);
      symlinkSync(dir, link);
      const file = join(dir, 'a.ts');
      writeFileSync(file, 'const a   =  1\n');
      expect(
         run({ tool_name: 'Edit', tool_input: { file_path: file }, cwd: link }, link).status,
      ).toBe(0);
      expect(readFileSync(file, 'utf8')).toBe('const a = 1;\n');
   });

   it('skips a type Prettier has no parser for', () => {
      const dir = project();
      const file = join(dir, 'main.swift');
      writeFileSync(file, 'let a   =  1\n');
      expect(format(dir, file)).toMatchObject({ status: 0, stderr: '' });
      expect(readFileSync(file, 'utf8')).toBe('let a   =  1\n');
   });

   it('skips files outside the project and a project without node_modules', () => {
      const dir = project();
      const outside = join(scratch, `outside-${caseNo}.ts`);
      writeFileSync(outside, 'const a   =  1\n');
      expect(format(dir, outside).status).toBe(0);
      expect(readFileSync(outside, 'utf8')).toBe('const a   =  1\n');
      const bare = join(scratch, `bare-${caseNo}`);
      mkdirSync(bare);
      writeFileSync(join(bare, 'a.ts'), 'const a   =  1\n');
      expect(format(bare, join(bare, 'a.ts')).status).toBe(0);
   });

   it('reports a syntax error as a non-blocking failure', () => {
      const dir = project();
      const file = join(dir, 'broken.ts');
      writeFileSync(file, 'const = ;\n');
      const result = format(dir, file);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Prettier could not format');
   });
});
