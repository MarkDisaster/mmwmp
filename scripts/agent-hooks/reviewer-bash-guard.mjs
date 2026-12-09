#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const SUBCOMMANDS = new Set(['diff', 'log', 'show']);
const PLAIN = /^[A-Za-z0-9 _./:=@^~,+-]+$/u;
const FLAGS = new Set([
   '--stat',
   '--shortstat',
   '--numstat',
   '--name-only',
   '--name-status',
   '--summary',
   '--oneline',
   '--no-color',
   '--no-patch',
   '--no-ext-diff',
   '--no-textconv',
   '--patch',
   '-p',
   '--cached',
   '--staged',
   '--first-parent',
   '--no-merges',
   '--merges',
   '--follow',
   '--graph',
   '--decorate',
   '--abbrev-commit',
   '--ignore-all-space',
   '-w',
]);
const OPTION_PATTERNS = [
   /^-U\d{1,4}$/u,
   /^--unified=\d{1,4}$/u,
   /^-n\d{1,4}$/u,
   /^-\d{1,4}$/u,
   /^--max-count=\d{1,4}$/u,
   /^--(?:pretty|format)=(?:oneline|short|medium|full|fuller|reference)$/u,
   /^--diff-filter=[ACDMRTUXB]{1,9}$/u,
];
const REVISION_PART = /^[A-Za-z0-9_][A-Za-z0-9_./@^~+-]*$/u;
const PATH_PART = /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/u;
const SECRET_SEGMENT =
   /^(\.git|\.env(?!\.example$).*|\.dev\.vars.*|id_rsa.*|.*\.(pem|key|p12|pfx)|\.npmrc|credentials.*)$/u;
const isSecret = (path) => path.split('/').some((segment) => SECRET_SEGMENT.test(segment));

const refuse = (reason) => {
   process.stderr.write(
      `reviewer: ${reason}. Povoleno je jen \`git diff\`, \`git log\` a \`git show\` se základními volbami.\n`,
   );
   process.exit(2);
};

const checkPath = (path) => {
   if (!PATH_PART.test(path) || path.split('/').includes('..'))
      refuse(`cesta „${path}“ není povolená`);
   if (isSecret(path)) refuse(`cesta „${path}“ vypadá jako tajemství`);
};

const checkRevision = (word) => {
   const [rev, path] = word.split(':', 2);
   if (word.split(':').length > 2) refuse(`„${word}“ není povolená revize`);
   for (const part of (rev ?? '').split(/\.{2,3}/u))
      if (part !== '' && (!REVISION_PART.test(part) || part.includes('..')))
         refuse(`„${word}“ není povolená revize`);
   if (path !== undefined) checkPath(path);
   else if (isSecret(word)) refuse(`„${word}“ vypadá jako tajemství`);
};

try {
   const input = JSON.parse(readFileSync(0, 'utf8'));
   const command = input?.tool_input?.command;
   if (input?.tool_name !== 'Bash' || typeof command !== 'string') refuse('očekávám volání Bash');
   if (!PLAIN.test(command))
      refuse(
         'příkaz obsahuje znak mimo povolenou množinu (uvozovky, řetězení, přesměrování, substituce)',
      );
   const words = command.trim().split(/ +/u);
   if (words[0] !== 'git' || !SUBCOMMANDS.has(words[1] ?? ''))
      refuse(`příkaz „${command}“ není povolený`);
   let paths = false;
   for (let i = 2; i < words.length; i += 1) {
      const word = words[i] ?? '';
      if (paths) checkPath(word);
      else if (word === '--') paths = true;
      else if (word === '-n') {
         if (!/^\d{1,4}$/u.test(words[i + 1] ?? '')) refuse('volba -n chce číslo');
         i += 1;
      } else if (word.startsWith('-')) {
         if (!FLAGS.has(word) && !OPTION_PATTERNS.some((p) => p.test(word)))
            refuse(`volba ${word} není povolená`);
      } else checkRevision(word);
   }
} catch {
   refuse('vstup hooku nejde přečíst');
}
