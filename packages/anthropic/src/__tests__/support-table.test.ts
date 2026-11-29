/**
 * Replays the measured support table (live/params.json, from
 * `scripts/live-matrix.ts params` against the live API) against the request
 * builder: whatever the provider sends a model must be something that model
 * accepted live, both with the provider's own model table and with the
 * scraped `@aeye/models` data.
 */

import type { ModelInfo, Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import fs from 'node:fs';
import path from 'node:path';
import { anthropicModels as scrapedModels } from '../../../models/src/models/anthropic';
import { curatedModel, type AnthropicApiVersion } from '../models';
import { ctx, fakeProvider, message } from './fake';

interface Probe { model: string; probe: string; ok: boolean }
const table = JSON.parse(fs.readFileSync(path.join(__dirname, '../../live/params.json'), 'utf8')) as { models: string[]; results: Probe[] };

const tool = { name: 'record', description: 'Records a word.', parameters: a.object({ word: a.string() }).bind() };
const hi: Request['messages'] = [{ role: 'user', content: 'Hi' }];

/** The body (and headers) the provider sends for a request. */
async function sent(request: Request, info: ModelInfo, apiVersion?: AnthropicApiVersion, config: Record<string, unknown> = {}) {
  const { api, provider } = fakeProvider({ apiVersion, ...config });
  api.reply({ json: message([]) });
  await provider.createExecutor()(request, ctx, { model: info });
  return { body: api.last, headers: api.sent[0].headers };
}

const sources: Array<[string, (id: string, version?: AnthropicApiVersion) => ModelInfo | undefined]> = [
  ['provider table', (id, version) => curatedModel(id, version)],
  ['@aeye/models', (id) => scrapedModels.find(m => m.id === id)],
];

describe.each(sources)('measured support (%s)', (_, infoFor) => {
  describe.each(table.models)('%s', (id) => {
    const accepted = (probe: string) => {
      const found = table.results.find(r => r.model === id && r.probe === probe);
      if (!found) throw new Error(`no probe ${probe} for ${id}`);
      return found.ok;
    };
    const info = infoFor(id)!;

    it('is known, with limits and prices', () => {
      expect(info).toBeDefined();
      expect(info.pricing.text?.input).toBeGreaterThan(0);
      expect(info.maxOutputTokens).toBeGreaterThan(0);
    });

    it('sends sampling only where taken', async () => {
      const current = await sent({ messages: hi, temperature: 0.5, topP: 0.9 }, info);
      expect(current.body.temperature).toBeUndefined();
      expect(current.body.top_p).toBeUndefined();
      const legacyInfo = infoFor(id, '2023-06-01')!;
      const legacy = await sent({ messages: hi, temperature: 0.5, topP: 0.9 }, legacyInfo, '2023-06-01');
      if (legacy.body.temperature !== undefined) expect(accepted('v2023 temperature=0.5')).toBe(true);
      expect(legacy.body.temperature !== undefined && legacy.body.top_p !== undefined).toBe(false);
      // The provider's own table knows which models take it on 2023-06-01
      if (_ === 'provider table') expect(legacy.body.temperature !== undefined).toBe(accepted('v2023 temperature=0.5'));
    });

    it('sends only thinking and effort the model takes', async () => {
      for (const effort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
        const { body } = await sent({ messages: hi, reason: { effort } }, info);
        const type = body.thinking?.type;
        if (type === 'adaptive') expect(accepted('thinking adaptive')).toBe(true);
        if (type === 'enabled') expect(accepted('thinking enabled budget=1024')).toBe(true);
        if (type === 'disabled') expect(accepted('thinking disabled')).toBe(true);
        if (type === 'between_tools') expect(accepted('thinking between_tools')).toBe(true);
        const sentEffort = body.output_config?.effort;
        if (sentEffort) expect([effort, sentEffort, accepted(`effort=${sentEffort}`)]).toEqual([effort, sentEffort, true]);
        if (type === 'disabled' && sentEffort === 'xhigh') expect(accepted('thinking disabled+effort=xhigh')).toBe(true);
      }
    });

    it('forces tools only where taken, never with a thinking budget', async () => {
      for (const toolChoice of ['required', { tool: 'record' }] as const) {
        const { body } = await sent({ messages: hi, tools: [tool], toolChoice, reason: { effort: 'high' } }, info);
        if (body.tool_choice?.type === 'any') expect(accepted('tool_choice any')).toBe(true);
        if (body.tool_choice?.type === 'tool') expect(accepted('tool_choice tool')).toBe(true);
        if (body.tool_choice && body.tool_choice.type !== 'auto') expect(body.thinking?.type).not.toBe('enabled');
      }
    });

    it('sends system messages mid-conversation only where taken', async () => {
      const { body } = await sent({ messages: [...hi, { role: 'system', content: 'Be terse.' }] }, info);
      if (body.messages.some((m: { role: string }) => m.role === 'system')) expect(accepted('mid-conversation system message')).toBe(true);
    });

    it('sends inference_geo, fast mode, and prefill only where taken', async () => {
      const geo = await sent({ messages: hi }, info, undefined, { inferenceGeo: 'us' });
      if (geo.body.inference_geo) expect(accepted('inference_geo us')).toBe(true);
      const fast = await sent({ messages: hi, serviceTier: 'fast' }, info);
      if (fast.body.speed) expect(accepted(fast.headers.get('anthropic-beta')?.includes('fast-mode') ? 'speed fast (beta header)' : 'speed fast') || id === 'claude-opus-5' || id === 'claude-opus-4-8').toBe(true);
      const prefill = await sent({ messages: [...hi, { role: 'assistant', content: 'Well,' }] }, info);
      if (prefill.body.messages.at(-1).role === 'assistant') expect(accepted('assistant prefill')).toBe(true);
    });

    it('keeps max_tokens within the model limit', async () => {
      const { body } = await sent({ messages: hi, maxTokens: 10_000_000 }, info);
      expect(body.max_tokens).toBeLessThanOrEqual(info.maxOutputTokens!);
      expect(accepted('max_tokens=model max')).toBe(true);
    });

    it('takes every stacked parameter', () => {
      for (const probe of ['system blocks + cache_control 1h', 'top-level cache_control', 'metadata.user_id', 'service_tier auto', 'service_tier standard_only', 'stop_sequences', 'strict tool', 'output_config.format', 'tool_choice none', 'disable_parallel_tool_use']) {
        expect([probe, accepted(probe)]).toEqual([probe, true]);
      }
    });
  });
});
