/**
 * The daily refresh: deprecating models a source stops listing, the push
 * guard, and the signed feed.
 */

import { generateKeyPairSync } from 'crypto';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModelInfo } from '@aeye/ai';
import { carryMissing, isMissing } from '../scraped.js';
import { acceptedSources, dropProblem, planSources, sourceChange, strayPaths, summary } from './guard.js';
import { fetchMarkdown, requireMarkdown } from '../scrapers/docs.js';
import { decide, newYorkDate } from './gate.js';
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

  it('refuses a source whose models suddenly lose capabilities or prices (its docs were unreadable, 2026-12-14)', () => {
    const full = before.map(m => model(m.id, { capabilities: new Set(['image']), pricing: { text: { input: 1 } } }));
    const unpriced = sourceChange('google', full, full.map((m, i) => i < 10 ? model(m.id, { capabilities: new Set(['image']) }) : m));
    assert.match(dropProblem(unpriced) ?? '', /lost capabilities, prices or other data on 10 of its 20/);
    const recast = sourceChange('google', full, full.map(m => model(m.id, { capabilities: new Set(['chat']), pricing: m.pricing })));
    assert.match(dropProblem(recast) ?? '', /lost capabilities, prices or other data on 20 of its 20/);
    // A few real changes, a new capability or a new price pass
    const few = sourceChange('google', full, full.map((m, i) => i < 3 ? model(m.id) : model(m.id, { capabilities: new Set(['image', 'chat']), pricing: { text: { input: 2 } } })));
    assert.equal(dropProblem(few), undefined);
  });

  it('refuses a source whose models suddenly no longer say what they take (#201)', () => {
    const said = before.map(m => ({ ...m, supportedParameters: new Set(['maxTokens' as const]) }));
    assert.match(dropProblem(sourceChange('aws', said, before)) ?? '', /on 20 of its 20/);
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
    // the Ollama catalog's snapshot and generated data are data too; its list and code are not
    assert.deepEqual(strayPaths(['packages/ollama/catalog/scraped.json', 'packages/ollama/src/catalog-data.ts', 'packages/ollama/catalog/models.ts', 'packages/ollama/src/catalog.ts']), ['packages/ollama/catalog/models.ts', 'packages/ollama/src/catalog.ts']);
  });

  it('summarizes the changes', () => {
    const text = summary([sourceChange('openai', before, carryMissing(before, [...before.slice(1), model('new')], '2026-12-06'))], []);
    assert.match(text, /\+1 new, 1 no longer listed/);
    assert.match(text, /`new`/);
  });
});

describe('docs pages', () => {
  const answering = async (replies: (Response | Error)[], run: () => Promise<void>) => {
    const real = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      const reply = replies[Math.min(calls++, replies.length - 1)];
      if (reply instanceof Error) throw reply;
      return reply.clone();
    }) as typeof fetch;
    try { await run(); } finally { globalThis.fetch = real; }
    return calls;
  };
  const quick = { tries: 3, delay: 1 };

  it('says a missing page is missing, at once', async () => {
    assert.equal(await answering([new Response('', { status: 404 })], async () => {
      assert.equal(await fetchMarkdown('https://docs/x.md', quick), undefined);
    }), 1);
    await answering([new Response('', { status: 404 })], () => assert.rejects(requireMarkdown('https://docs/x.md'), /is gone/));
  });

  it('tries a failure again', async () => {
    assert.equal(await answering([new Response('', { status: 503 }), new Error('reset'), new Response('# Page')], async () => {
      assert.equal(await fetchMarkdown('https://docs/x.md', quick), '# Page');
    }), 3);
  });

  it('fails rather than read a broken site as missing pages', async () => {
    for (const reply of [new Response('', { status: 429 }), new Response('<!doctype html><title>Sign in</title>')]) {
      await answering([reply], () => assert.rejects(fetchMarkdown('https://docs/x.md', quick), /Could not read https:\/\/docs\/x\.md/));
    }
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

describe('holding back one source', () => {
  const before = Array.from({ length: 20 }, (_, i) => model(`m${i}`));
  const broken = sourceChange('openai', before, carryMissing(before, before.slice(10), '2026-12-06'));
  const fine = sourceChange('google', before, carryMissing(before, [...before, model('new')], '2026-12-06'));

  it('holds back only the source with a suspicious drop', () => {
    const plan = planSources([broken, fine]);
    assert.deepEqual(plan.held.map(h => h.provider), ['openai']);
    assert.deepEqual(plan.accepted, []);
    const text = summary([broken, fine], [], plan);
    assert.match(text, /Held back/);
    assert.match(text, /\*\*google\*\*/);
    assert.doesNotMatch(text, /\*\*openai\*\*/);
    assert.match(text, /accept_drop/);
  });

  it('takes a drop someone reviewed', () => {
    const plan = planSources([broken, fine], acceptedSources('openai', ['openai', 'google']));
    assert.deepEqual(plan.held, []);
    assert.deepEqual(plan.accepted.map(a => a.provider), ['openai']);
    assert.match(summary([broken, fine], [], plan), /Accepted after review/);
  });

  it('refuses an accept_drop that names no source', () => {
    assert.deepEqual(acceptedSources(undefined, ['openai']), []);
    assert.deepEqual(acceptedSources(' openai , ', ['openai']), ['openai']);
    assert.throws(() => acceptedSources('opneai', ['openai']), /names no source: opneai/);
  });
});

describe('the daily gate', () => {
  it('reads the New York date across daylight saving', () => {
    assert.equal(newYorkDate(Date.parse('2026-12-07T04:00:00Z')), '2026-12-06'); // 11pm EST
    assert.equal(newYorkDate(Date.parse('2026-07-02T04:00:00Z')), '2026-07-02'); // midnight EDT
  });

  it('runs the first slot of a New York day and stops the other', () => {
    // EST: 04:00 UTC is 11pm the day before, already published at its midnight
    assert.equal(decide(Date.parse('2026-12-07T04:00:00Z'), '2026-12-06T05:03:00.000Z').run, false);
    assert.equal(decide(Date.parse('2026-12-07T05:00:00Z'), '2026-12-06T05:03:00.000Z').run, true);
    // EDT: 04:00 UTC is midnight
    assert.equal(decide(Date.parse('2026-07-02T04:00:00Z'), '2026-07-01T04:05:00.000Z').run, true);
    assert.equal(decide(Date.parse('2026-07-02T05:00:00Z'), '2026-07-02T04:20:00.000Z').run, false);
  });

  it('makes up a late or failed first slot with the second', () => {
    // the 05:00 UTC run was delayed to 1:10am New York: it still runs (the old hour gate stopped it)
    assert.equal(decide(Date.parse('2026-12-07T06:10:00Z'), '2026-12-06T05:03:00.000Z').run, true);
    // EDT: midnight's run failed, so nothing was published today: 1am's run refreshes
    assert.equal(decide(Date.parse('2026-07-02T05:00:00Z'), '2026-07-01T04:05:00.000Z').run, true);
  });

  it('counts the days that had no feed, and always runs by hand or with no feed', () => {
    assert.equal(decide(Date.parse('2026-12-09T05:00:00Z'), '2026-12-06T05:03:00.000Z').missed, 2);
    assert.equal(decide(Date.parse('2026-12-07T05:00:00Z'), '2026-12-06T05:03:00.000Z').missed, 0);
    assert.equal(decide(Date.parse('2026-12-07T04:00:00Z'), undefined).run, true);
    assert.equal(decide(Date.parse('2026-12-07T04:00:00Z'), '2026-12-06T05:03:00.000Z', 'workflow_dispatch').run, true);
  });
});
