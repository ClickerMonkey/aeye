/**
 * `npm run models:feed`: write the daily feed (see feed.ts) for the catalog in
 * `src/models` to `feed-out/` (or `--out=<dir>`): the data file and its signed
 * manifest. The private key comes from `MODELS_SIGNING_KEY` (PEM, PKCS#8
 * Ed25519), or `--key=<file>`. With neither, it refuses.
 */

import { execSync } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { models } from '../../src/models/index.js';
import { FEED_FILE, feedBytes, feedProblem, MANIFEST_FILE, signFeed } from './feed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const arg = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = path.resolve(arg('out') ?? path.join(__dirname, '../../feed-out'));
const keyFile = arg('key');
const key = keyFile ? await fs.readFile(keyFile, 'utf-8') : process.env.MODELS_SIGNING_KEY;
if (!key) {
  console.error('✗ No signing key: set MODELS_SIGNING_KEY or pass --key=<file>');
  process.exit(1);
}

const pkg = JSON.parse(await fs.readFile(path.join(__dirname, '../../package.json'), 'utf-8')) as { version: string };
const commit = process.env.GITHUB_SHA ?? execSync('git rev-parse HEAD', { encoding: 'utf-8' }).trim();
const bytes = feedBytes(models, { generatedAt: new Date().toISOString(), aeyeVersion: pkg.version, commit });
const manifest = signFeed(bytes, key);
// What a reader will check, checked before anything is written
const problem = feedProblem(bytes, manifest);
if (problem) {
  console.error(`✗ The feed doesn't verify against the public key in feed.ts: ${problem}`);
  process.exit(1);
}
await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, FEED_FILE), bytes);
await fs.writeFile(path.join(out, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n');
console.log(`✓ ${FEED_FILE}: ${models.length} models, ${(bytes.length / 1024).toFixed(0)} KB, sha256 ${manifest.sha256.slice(0, 12)}…, signed (${manifest.keyId})`);
