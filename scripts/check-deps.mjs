#!/usr/bin/env node
/**
 * Proves every workspace package declares the @aeye packages its sources import.
 *
 * Inside the monorepo an undeclared @aeye import still resolves (the workspace links every package into the root
 * node_modules, and tsconfig paths map them to source), so nothing else notices until the package is installed on its
 * own. This scans each package's src/ (.ts, .tsx, .mts, tests included) with TypeScript's pre-processor, which lists
 * real imports (static, re-exports, dynamic with a literal, `import type`) and skips comments and strings, and fails
 * for any `@aeye/<name>` (or `@aeye/<name>/<subpath>`) not in its dependencies, devDependencies or peerDependencies.
 *
 * Usage: node scripts/check-deps.mjs   (npm run check:deps)
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)('typescript');
const { workspaces } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

function* sources(dir) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) yield* sources(full);
    else if (/\.(ts|tsx|mts|cts)$/.test(entry)) yield full;
  }
}

const problems = [];
for (const dir of workspaces) {
  const pkgDir = path.join(root, dir);
  const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const declared = new Set([pkg.name, ...Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })]);
  const missing = new Map();
  const src = path.join(pkgDir, 'src');
  if (!existsSync(src)) continue;
  for (const file of sources(src)) {
    const specs = ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles.map(({ fileName }) => fileName);
    for (const spec of specs) {
      const match = /^(@aeye\/[^/]+)/.exec(spec);
      if (!match || declared.has(match[1])) continue;
      if (!missing.has(match[1])) missing.set(match[1], path.relative(root, file));
    }
  }
  for (const [dep, file] of missing) problems.push(`${pkg.name}: imports ${dep} (e.g. ${file.split(path.sep).join('/')}) but doesn't declare it`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Every workspace package declares the @aeye packages it imports (${workspaces.length} checked).`);
