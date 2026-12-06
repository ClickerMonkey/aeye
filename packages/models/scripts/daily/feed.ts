/**
 * The daily models feed: the whole catalog (`src/models`) as one JSON file,
 * with a manifest that carries its SHA-256 and an Ed25519 signature.
 *
 * The daily workflow (`.github/workflows/daily-scrape-models.yml`) writes both
 * to the `models-data` branch after it pushes a refresh to main:
 *
 *   models-v1.json            { format: 1, generatedAt, aeyeVersion, commit, counts, models }
 *   models-v1.manifest.json   { format: 1, file, bytes, sha256, generatedAt, aeyeVersion, commit, keyId, signature }
 *
 * The signature is over the UTF-8 text `aeye-models-v1:<sha256 hex>`, so it
 * covers every byte of the data file (its date and version included). Readers
 * check the size, the hash and the signature against the public key below
 * before they use a byte of it.
 */

import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'crypto';
import type { ModelInfo } from '@aeye/ai';

/** The feed's format version; a reader refuses any other. */
export const FEED_FORMAT = 1;

/** The data file's name on the data branch. */
export const FEED_FILE = 'models-v1.json';

/** The manifest's name on the data branch. */
export const MANIFEST_FILE = 'models-v1.manifest.json';

/** Which key signs the feed (a reader picks the public key by it). */
export const FEED_KEY_ID = 'aeye-models-2026-12';

/** The Ed25519 public key the feed is signed with (`MODELS_SIGNING_KEY` holds the private half). */
export const FEED_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA2y10qPjHbOIZ5vd3n+UeRc5UKkll49wnXpIootUH/RE=
-----END PUBLIC KEY-----
`;

/** The data file's content. */
export interface Feed {
  readonly format: number;
  /** When the feed was made (ISO 8601). */
  readonly generatedAt: string;
  /** The @aeye/models version the catalog was generated in (the package version on main). */
  readonly aeyeVersion: string;
  /** The aeye commit the catalog was generated from. */
  readonly commit: string;
  /** Models per provider, and how many of them are deprecated. */
  readonly counts: Record<string, { models: number; deprecated: number }>;
  /** Every model, as `ModelInfo` JSON (sets as sorted arrays). */
  readonly models: unknown[];
}

/** The manifest's content. */
export interface FeedManifest {
  readonly format: number;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly generatedAt: string;
  readonly aeyeVersion: string;
  readonly commit: string;
  readonly keyId: string;
  /** Base64 Ed25519 signature of `aeye-models-v1:<sha256>`. */
  readonly signature: string;
}

/** Whether a model is deprecated: its provider no longer lists it, or says so itself. */
export function isDeprecated(model: Pick<ModelInfo, 'metadata'>): boolean {
  return model.metadata?.lifecycle === 'deprecated';
}

/** The text a feed's signature is over. */
export function signedText(sha256: string): string {
  return `aeye-models-v1:${sha256}`;
}

/** SHA-256 hex of some bytes. */
export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The feed's bytes for a catalog: compact JSON, models by provider then id, sets as sorted arrays. */
export function feedBytes(models: readonly ModelInfo[], info: Pick<Feed, 'generatedAt' | 'aeyeVersion' | 'commit'>): Buffer {
  const sorted = [...models].sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
  const counts: Feed['counts'] = {};
  for (const model of sorted) {
    const count = counts[model.provider] ??= { models: 0, deprecated: 0 };
    count.models++;
    if (isDeprecated(model)) count.deprecated++;
  }
  const feed: Feed = { format: FEED_FORMAT, generatedAt: info.generatedAt, aeyeVersion: info.aeyeVersion, commit: info.commit, counts, models: sorted as unknown[] };
  return Buffer.from(JSON.stringify(feed, (_key, value) => {
    if (value instanceof Set) return [...value].sort();
    if (value === null || (typeof value === 'number' && !Number.isFinite(value))) return undefined;
    return value;
  }), 'utf-8');
}

/** The manifest of a feed's bytes, signed with a PEM (PKCS#8) Ed25519 private key. */
export function signFeed(bytes: Buffer, privateKeyPem: string, keyId = FEED_KEY_ID): FeedManifest {
  const feed = JSON.parse(bytes.toString('utf-8')) as Feed;
  const hash = sha256(bytes);
  const signature = sign(null, Buffer.from(signedText(hash), 'utf-8'), createPrivateKey(privateKeyPem)).toString('base64');
  return {
    format: FEED_FORMAT, file: FEED_FILE, bytes: bytes.length, sha256: hash,
    generatedAt: feed.generatedAt, aeyeVersion: feed.aeyeVersion, commit: feed.commit, keyId, signature,
  };
}

/**
 * Why a feed's bytes don't match its manifest (size, hash, signature, format,
 * a manifest that disagrees with the file), or undefined when they do.
 */
export function feedProblem(bytes: Buffer, manifest: FeedManifest, publicKeyPem = FEED_PUBLIC_KEY): string | undefined {
  if (manifest.format !== FEED_FORMAT) return `format ${manifest.format} is not ${FEED_FORMAT}`;
  if (bytes.length !== manifest.bytes) return `${bytes.length} bytes, the manifest says ${manifest.bytes}`;
  const hash = sha256(bytes);
  if (hash !== manifest.sha256) return 'the SHA-256 does not match the manifest';
  let good = false;
  try {
    good = verify(null, Buffer.from(signedText(hash), 'utf-8'), createPublicKey(publicKeyPem), Buffer.from(manifest.signature, 'base64'));
  } catch {
    good = false;
  }
  if (!good) return 'the signature does not verify';
  let feed: Feed;
  try {
    feed = JSON.parse(bytes.toString('utf-8')) as Feed;
  } catch {
    return 'the file is not JSON';
  }
  if (feed.format !== FEED_FORMAT) return `the file's format ${feed.format} is not ${FEED_FORMAT}`;
  if (feed.generatedAt !== manifest.generatedAt) return 'the file and the manifest disagree on when it was made';
  if (!Array.isArray(feed.models) || feed.models.length === 0) return 'the file lists no models';
  return undefined;
}
