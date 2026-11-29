/**
 * What the Anthropic live matrix measured, as per-model patches for
 * `overrides/anthropic.ts` (see scripts/measured.ts).
 *
 * Reads `packages/anthropic/live/params.json` (one probe per parameter and
 * feature, `npm run live:matrix -w @aeye/anthropic -- params`) and
 * `packages/anthropic/live/limits*.json` (the largest strict schema each
 * model accepted, by binary search, `scripts/live-limits.ts`). Only what a
 * probe answered is written; a model or probe that wasn't measured keeps
 * what the scrape and the family defaults say.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ReasoningEffort } from '@aeye/core';
import type { ModelPatch } from '../../overrides/types.js';
import type { Measurement } from '../measured.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LIVE = path.join(__dirname, '../../../anthropic/live');

interface Probe {
  model: string;
  probe: string;
  ok: boolean;
  status?: number;
  thinking?: unknown[];
  speed?: string;
}

interface Limit {
  model: string;
  mode: 'strict tool' | 'output';
  shape: string;
  max: number;
}

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

async function readJSON<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8')) as T;
  } catch {
    return undefined;
  }
}

/** The patch the parameter probes give one model. */
function fromParams(probes: Map<string, Probe>): ModelPatch {
  const ok = (probe: string): boolean | undefined => probes.get(probe)?.ok;
  const anthropic: Record<string, unknown> = {};

  const adaptive = ok('thinking adaptive');
  const disabled = ok('thinking disabled');
  const between = ok('thinking between_tools');
  const unasked = probes.get('no thinking field (does it think?)');
  if (adaptive !== undefined) {
    anthropic.thinking = !adaptive ? 'budget'
      : !disabled && !between ? 'always'
      // On by default: it thought unasked, or it can only be turned off with between_tools
      // (a model that didn't think on an easy prompt may still think by default)
      : (unasked?.ok && (unasked.thinking?.length ?? 0) > 0) || (between && !disabled) ? 'default'
      : 'adaptive';
    if (between) anthropic.thinkingOff = 'between_tools';
    else if (disabled) anthropic.thinkingOff = 'disabled';
  }
  const set = (key: string, probe: string) => {
    const value = ok(probe);
    if (value !== undefined) anthropic[key] = value;
  };
  // Sampling: taken on API version 2023-06-01 (every model refuses it on 2026-10-21)
  set('sampling', 'v2023 temperature=0.5');
  set('forcedToolChoice', 'tool_choice any');
  set('midConversationSystem', 'mid-conversation system message');
  set('prefill', 'assistant prefill');
  set('inferenceGeo', 'inference_geo us');
  // Fast mode: ran fast without a header (ga), or the beta header was accepted (a 429 is fast mode's own rate limit)
  const fast = probes.get('speed fast');
  const fastBeta = probes.get('speed fast (beta header)');
  if (fast?.ok && fast.speed !== 'standard') anthropic.fastMode = 'ga';
  else if ((fastBeta?.ok && fastBeta.speed !== 'standard') || fastBeta?.status === 429) anthropic.fastMode = 'beta';

  const patch: ModelPatch = { providerOptions: { anthropic } };
  const measuredEfforts = EFFORTS.filter(effort => probes.has(`effort=${effort}`));
  if (measuredEfforts.length) {
    const efforts = EFFORTS.filter(effort => ok(`effort=${effort}`));
    // A model that takes no effort at all has none listed (the provider then sends none)
    patch.reasoningEfforts = efforts.length ? efforts : undefined;
  }
  return patch;
}

/** The schema limits one model's measurements give. */
function fromLimits(limits: Limit[]): ModelPatch['schema'] | undefined {
  const max = (mode: Limit['mode'], shape: string) => limits.find(l => l.mode === mode && l.shape === shape)?.max;
  const objectProperties = max('strict tool', 'required strings');
  const twoObjects = max('strict tool', 'two objects of n required strings');
  const optionals = max('strict tool', 'optional strings');
  const unions = max('strict tool', 'union properties');
  const outputOptionals = max('output', 'optional strings');
  const outputProperties = max('output', 'required strings');
  const request = {
    ...(twoObjects !== undefined ? { requestProperties: twoObjects * 2 } : {}),
    ...(optionals !== undefined ? { requestOptionals: optionals } : {}),
    ...(unions !== undefined ? { requestUnions: unions } : {}),
  };
  const schema = {
    ...(Object.keys(request).length ? { limits: request } : {}),
    ...(objectProperties !== undefined ? { tools: { limits: { objectProperties } } } : {}),
    ...(outputOptionals !== undefined || outputProperties !== undefined ? {
      output: { limits: { ...(outputProperties !== undefined ? { objectProperties: outputProperties } : {}), ...(outputOptionals !== undefined ? { objectOptionals: outputOptionals } : {}) } },
    } : {}),
  };
  return Object.keys(schema).length ? schema : undefined;
}

/** Per model id, what packages/anthropic/live measured. */
export async function measure(): Promise<Measurement> {
  const params = await readJSON<{ measured: string; results: Probe[] }>(path.join(LIVE, 'params.json'));
  const files = (await fs.readdir(LIVE)).filter(f => /^limits(-\d+)?\.json$/.test(f)).sort();
  const limits: Limit[] = [];
  const dates = new Set<string>();
  if (params) dates.add(params.measured.slice(0, 10));
  for (const file of files) {
    const data = await readJSON<{ measured: string; results: Limit[] }>(path.join(LIVE, file));
    if (!data) continue;
    dates.add(data.measured.slice(0, 10));
    limits.push(...data.results);
  }

  const patches: Record<string, ModelPatch> = {};
  const byModel = new Map<string, Map<string, Probe>>();
  for (const probe of params?.results ?? []) {
    const probes = byModel.get(probe.model) ?? new Map<string, Probe>();
    probes.set(probe.probe, probe);
    byModel.set(probe.model, probes);
  }
  for (const [id, probes] of byModel) patches[id] = fromParams(probes);
  for (const id of new Set(limits.map(l => l.model))) {
    const schema = fromLimits(limits.filter(l => l.model === id));
    if (schema) patches[id] = { ...patches[id], schema };
  }
  return { source: `packages/anthropic/live (params.json, ${files.join(', ')}; ${[...dates].sort().join(', ')})`, patches };
}
