/**
 * The daily refresh: deprecating models a source stops listing, the push
 * guard, and the signed feed.
 */

import { generateKeyPairSync } from 'crypto';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModelInfo } from '@aeye/ai';
import { carryMissing, isMissing } from '../scraped.js';
import { dropProblem, sourceChange, strayPaths, summary } from './guard.js';
import { feedBytes, feedProblem, isDeprecated, signFeed, type FeedManifest } from './feed.js';

const model = (id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  id, provider: 'openai', name: id, capabilities: new Set(['chat']), tier: 'efficient', pricing: {}, contextWindow: 1000, ...extra,
}) as ModelInfo;

describe('carryMissing', () => {
  it('keeps a model the source no longer lists, deprecated since today', () => {
    const out = carryMissing([model('a'), model('b')], [model('a')], '2026-12-06');
    const b = out.find(m => m.id === 'b')!;
    assert.equal(b.metadata?.lifecycle, 'deprecated');
    assert.equal(b.metadata?.missingSince, '2026-12-06');
    assert.ok(isDeprecated(b));
    assert.ok(!isMissing(out.find(m => m.id === 'a')!));
  });

  it('keeps the day it first went missing', () => {
    const first = carryMissing([model('a'), model('b')], [model('a')], '2026-12-06');
    const second = carryMissing(first, [model('a')], '2026-12-09');
    assert.equal(second.find(m => m.id === 'b')!.metadata?.missingSince, '2026-12-06');
    assert.equal(second.length, 2);
  });

  it('lifts the mark when the source lists it again', () => {
    const gone = carryMissing([model('a'), model('b', { metadata: { line: 'x' } })], [model('a')], '2026-12-06');
    const back = carryMissing(gone, [model('a'), model('b', { metadata: { line: 'x' } })], '2026-12-07');
    const b = back.find(m => m.id === 'b')!;
    assert.equal(b.metadata?.lifecycle, undefined);
    assert.equal(b.metadata?.missingSince, undefined);
    assert.equal(back.length, 2);
  });
});

describe('the push guard', () => {
  const before = Array.from({ length: 20 }, (_, i) => model(`m${i}`));

  it('lets a few real removals through', () => {
    const after = carryMissing(before, before.slice(2), '2026-12-06');
    const change = sourceChange('openai', before, after);
    assert.deepEqual(change.dropped, ['m0', 'm1']);
    assert.equal(dropProblem(change), undefined);
  });

  it('refuses a source that suddenly drops many of its models', () => {
    const after = carryMissing(before, before.slice(10), '2026-12-06');
    assert.match(dropProblem(sourceChange('openai', before, after)) ?? '', /stopped listing 10 of its 20/);
  });

  it('refuses a source that lists nothing', () => {
    assert.match(dropProblem(sourceChange('openai', before, carryMissing(before, [], '2026-12-06'))) ?? '', /no models at all/);
  });

  it('counts models that were already missing once', () => {
    const gone = carryMissing(before, before.slice(1), '2026-12-05');
    const change = sourceChange('openai', gone, carryMissing(gone, before.slice(1), '2026-12-06'));
    assert.deepEqual(change.dropped, []);
    const back = sourceChange('openai', gone, before);
    assert.deepEqual(back.back, ['m0']);
    assert.deepEqual(back.added, []);
  });

  it('allows only the data files to change', () => {
    assert.deepEqual(strayPaths(['packages/models/scraped/openai.json', 'packages/models/src/models/openai.ts', 'package.json']), ['package.json']);
  });

  it('summarizes the changes', () => {
    const text = summary([sourceChange('openai', before, carryMissing(before, [...before.slice(1), model('new')], '2026-12-06'))], []);
    assert.match(text, /\+1 new, 1 no longer listed/);
    assert.match(text, /`new`/);
  });
});

describe('the signed feed', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const info = { generatedAt: '2026-12-06T05:00:00.000Z', aeyeVersion: '0.14.0', commit: 'abc' };
  const bytes = feedBytes([model('b'), model('a', { metadata: { lifecycle: 'deprecated', missingSince: '2026-12-01' } })], info);

  it('verifies with the matching key', () => {
    const manifest = signFeed(bytes, priv);
    assert.equal(feedProblem(bytes, manifest, pub), undefined);
    const feed = JSON.parse(bytes.toString());
    assert.deepEqual(feed.models.map((m: { id: string }) => m.id), ['a', 'b']);
    assert.deepEqual(feed.counts, { openai: { models: 2, deprecated: 1 } });
    assert.deepEqual(feed.models[0].capabilities, ['chat']);
  });

  it('refuses changed bytes, a wrong key, or a forged manifest', () => {
    const manifest = signFeed(bytes, priv);
    const changed = Buffer.from(bytes.toString().replace('"b"', '"c"'));
    assert.match(feedProblem(changed, manifest, pub) ?? '', /SHA-256/);
    const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();
    assert.match(feedProblem(bytes, manifest, other) ?? '', /signature/);
    const forged: FeedManifest = { ...manifest, sha256: manifest.sha256.replace(/^./, c => c === '0' ? '1' : '0') };
    assert.ok(feedProblem(bytes, forged, pub));
    assert.match(feedProblem(bytes, { ...manifest, bytes: 1 }, pub) ?? '', /bytes/);
  });
});
