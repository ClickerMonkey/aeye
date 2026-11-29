#!/usr/bin/env node
/**
 * Proves every public package's BUILT output loads under plain Node ESM: no tsx, no bundler, no loaders.
 *
 * Every @aeye package is `"type": "module"`, so Node's resolver is strict: a relative import needs its
 * extension (`./types.js`, `./models/index.js`) and a directory import is an error. The sources and tests
 * run through tsx/ts-jest/vitest, which forgive both, so only the dist can show the mistake. This:
 *
 *   1. scans every .js/.mjs file a package publishes (dist/, bin/) for a relative import or re-export, static
 *      or dynamic, that names a file which isn't there, so a lazily imported module can't hide one;
 *   2. checks every file its `exports` map, `main` and `bin` name exists;
 *   3. imports every `exports` specifier BY NAME (`@aeye/core`, `@aeye/resources/versions`, ...) in a fresh
 *      plain `node` process, which resolves the published `exports` map through node_modules;
 *   4. require()s every specifier too (Node 22 loads ESM through require), since a CommonJS consumer
 *      resolves through the `default` condition and that must load as well;
 *   5. imports every non-types condition target file directly (browser builds included).
 *
 * A package with no `exports` that is only a CLI (no `main`, or `main` is its bin) is scanned but not
 * imported: loading it would start the CLI. A `source` condition (the dev-only .ts entry) is not loaded.
 *
 * Usage: node scripts/check-esm.mjs [@aeye/name ...]   (default: every public package; build first)
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TypeScript's pre-processor lists a file's real imports (static, re-exports, dynamic with a literal) and skips
// comments and strings, which a regex can't: bundles and codegen carry `import('./x')` in JSDoc and templates.
const ts = createRequire(import.meta.url)('typescript');
const only = process.argv.slice(2);

const packages = [];
for (const dir of readdirSync(path.join(root, 'packages'))) {
  const file = path.join(root, 'packages', dir, 'package.json');
  if (!existsSync(file)) continue;
  const json = JSON.parse(readFileSync(file, 'utf8'));
  if (json.private || (only.length && !only.includes(json.name))) continue;
  packages.push({ dir: path.dirname(file), json });
}

const failures = [];
const fail = (name, message) => failures.push(`${name}: ${message}`);

/** Every string leaf of an exports entry, with the condition path that reaches it. */
const leaves = (node, trail = []) => {
  if (typeof node === 'string') return [{ condition: trail.join('.') || '<root>', file: node }];
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, child]) => leaves(child, [...trail, key]));
};

/** The files a package publishes that Node may load. */
const loadable = (dir, json) => {
  const out = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(p); }
      else if (/\.(m?js)$/.test(entry.name)) out.push(p);
    }
  };
  for (const top of json.files ?? ['dist']) {
    const p = path.join(dir, top);
    if (existsSync(p) && statSync(p).isDirectory()) walk(p);
  }
  return out;
};


const runNode = (code) => spawnSync(process.execPath, ['--input-type=module', '-e', code], {
  cwd: root, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' },
});
const firstLine = (result) => (result.stderr || result.stdout || '').split('\n').find(line => /Error|error/.test(line))
  ?? (result.stderr || '').trim().split('\n')[0];

let checked = 0;
for (const { dir, json } of packages) {
  const name = json.name;
  const bins = typeof json.bin === 'string' ? [json.bin] : Object.values(json.bin ?? {});
  const before = failures.length;

  // 1. relative specifiers in every published file
  for (const file of loadable(dir, json)) {
    const text = readFileSync(file, 'utf8');
    const specs = ts.preProcessFile(text, true, true).importedFiles.map(({ fileName }) => fileName);
    for (const spec of specs.filter(spec => /^\.{1,2}(\/|$)/.test(spec))) {
      const target = path.resolve(path.dirname(file), spec.split('?')[0]);
      if (!existsSync(target) || statSync(target).isDirectory()) {
        fail(name, `${path.relative(root, file)} imports '${spec}', which is not a file (Node ESM needs the full path, e.g. './x.js' or './x/index.js')`);
      }
    }
  }

  // 2. every named file exists
  const named = [
    ...(json.main ? [{ condition: 'main', file: json.main }] : []),
    ...bins.map(file => ({ condition: 'bin', file })),
    ...Object.entries(json.exports ?? {}).flatMap(([spec, entry]) => leaves(entry).map(leaf => ({ ...leaf, condition: `exports["${spec}"].${leaf.condition}` }))),
  ];
  for (const { condition, file } of named) {
    if (!existsSync(path.join(dir, file))) fail(name, `${condition} names ${file}, which does not exist`);
  }

  // 3-5. load it
  const cliOnly = !json.exports && (!json.main || bins.some(bin => path.normalize(bin) === path.normalize(json.main)));
  if (!cliOnly) {
    const specifiers = json.exports
      ? Object.keys(json.exports).map(key => key === '.' ? name : `${name}/${key.slice(2)}`)
      : [name];
    for (const specifier of specifiers) {
      const imported = runNode(`await import(${JSON.stringify(specifier)});`);
      if (imported.status !== 0) fail(name, `import('${specifier}') fails under plain node: ${firstLine(imported)}`);
      const required = runNode(`import { createRequire } from 'node:module'; createRequire(${JSON.stringify(pathToFileURL(path.join(root, 'package.json')).href)})(${JSON.stringify(specifier)});`);
      if (required.status !== 0) fail(name, `require('${specifier}') fails under plain node: ${firstLine(required)}`);
    }
    const targets = new Set(Object.values(json.exports ?? {}).flatMap(entry => leaves(entry))
      // `types` are declarations; `source` is the dev-only TypeScript entry (node --conditions=source)
      .filter(({ condition }) => !condition.split('.').some(key => key === 'types' || key === 'source'))
      .map(({ file }) => path.join(dir, file)));
    for (const target of targets) {
      const loaded = runNode(`await import(${JSON.stringify(pathToFileURL(target).href)});`);
      if (loaded.status !== 0) fail(name, `${path.relative(root, target)} does not import under plain node: ${firstLine(loaded)}`);
    }
  }

  checked++;
  console.log(`${failures.length === before ? 'ok  ' : 'FAIL'} ${name}${cliOnly ? ' (CLI: scanned, not run)' : ''}`);
}

if (failures.length) {
  console.error(`\ncheck-esm: ${failures.length} problem(s):\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(`\ncheck-esm: ok, ${checked} package(s) load under plain Node ${process.version} ESM`);
