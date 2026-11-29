/**
 * The Gemini live matrix's results as exact-id patches (`npm run
 * models:measured -- google`), from the newest
 * `packages/google/docs/measured/gemini-<date>.json` (`npm run matrix -w
 * @aeye/google`). Only what a probe answered is said: an accepted probe
 * turns a feature on, a 400 turns it off, a 503 or 429 says nothing.
 *
 * - thinking levels accepted → `reasoningEfforts` (and a level model);
 * - presence/frequency penalties, log probabilities, seed, stop sequences
 *   and Flex inference → `supportedParameters` (temperature, topP and topK
 *   are accepted everywhere but documented as ignored from Gemini 3.6
 *   Flash on, so they're left to the overrides);
 * - explicit caching refused as unsupported → `explicitCaching: false`
 *   (refused only as too small: true);
 * - per-part media resolution and functions with a response schema →
 *   `partMediaResolution`, `toolsWithOutput`;
 * - speech models taking `speechMetadata` → `speech.style: 'metadata'`;
 * - embedding models embedding an image → `embedding.multimodal`.
 *
 * Thinking budgets are measured on every model, but only budget models
 * (Gemini 2.5, which answered 404 to this key) are sent budgets, so the
 * budget probes of level models aren't written.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { ModelParameter } from '@aeye/ai';
import type { ReasoningEffort } from '@aeye/core';
import type { GoogleModelOptions } from '@aeye/google';
import type { ModelPatch } from '../../overrides/types.js';
import type { Measurement } from '../measured.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(__dirname, '../../../google/docs/measured');

type Answer = string | true | undefined;

interface Probed {
  available?: string | boolean;
  params?: Record<string, string>;
  thinking?: Record<string, string>;
  tools?: Record<string, string>;
  explicitCaching?: string;
  media?: { accepted?: Answer; speechMetadata?: boolean; image?: boolean };
}

const accepted = (a: Answer) => a === 'accepted' || a === true;
/** Refused by the API (a 400), not overloaded or rate limited. */
const refused = (a: Answer) => typeof a === 'string' && a !== 'accepted' && !/^(503|429)\b/.test(a) && !/high demand|rate limit|quota/i.test(a);

const PARAMETERS: Array<[string, ModelParameter[]]> = [
  ['presencePenalty', ['presencePenalty']],
  ['frequencyPenalty', ['frequencyPenalty']],
  ['logprobs', ['logProbabilities']],
  ['seed', ['seed']],
  ['stopSequences', ['stop']],
  ['serviceTier(flex)', ['serviceTier']],
];

const LEVELS: Array<[string, ReasoningEffort]> = [['MINIMAL', 'minimal'], ['LOW', 'low'], ['MEDIUM', 'medium'], ['HIGH', 'high'], ['XHIGH', 'xhigh']];

/** One model's results as a patch (undefined when nothing was measured). */
function patchOf(probed: Probed): ModelPatch | undefined {
  if (probed.available !== true) return undefined;
  const google: GoogleModelOptions = {};
  const add: ModelParameter[] = [];
  const remove: ModelParameter[] = [];
  const patch: ModelPatch = {};

  for (const [probe, params] of PARAMETERS) {
    const answer = probed.params?.[probe];
    if (accepted(answer)) add.push(...params);
    else if (refused(answer)) remove.push(...params);
  }
  if (probed.params && accepted(probed.params.partMediaResolution)) google.partMediaResolution = true;
  else if (probed.params && refused(probed.params.partMediaResolution)) google.partMediaResolution = false;

  if (probed.thinking) {
    const levels = LEVELS.filter(([level]) => accepted(probed.thinking![`level ${level}`])).map(([, effort]) => effort);
    if (levels.length) {
      patch.reasoningEfforts = levels;
      google.thinking = { style: 'level' };
    }
  }
  const functionsWithSchema = probed.tools?.['functions+json schema'];
  if (accepted(functionsWithSchema)) google.toolsWithOutput = true;
  else if (refused(functionsWithSchema)) google.toolsWithOutput = false;

  if (probed.explicitCaching !== undefined) {
    if (/not supported/i.test(probed.explicitCaching)) google.explicitCaching = false;
    else if (/too small/i.test(probed.explicitCaching) || accepted(probed.explicitCaching)) google.explicitCaching = true;
  }

  const media = probed.media;
  if (media && accepted(media.accepted)) {
    if (media.speechMetadata !== undefined) google.speech = { style: media.speechMetadata ? 'metadata' : 'prompt' } as GoogleModelOptions['speech'];
    if (media.image !== undefined) google.embedding = { multimodal: media.image } as GoogleModelOptions['embedding'];
  }

  if (add.length || remove.length) patch.supportedParameters = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) };
  if (Object.keys(google).length) patch.providerOptions = { google };
  return Object.keys(patch).length ? patch : undefined;
}

/** The newest matrix file's results as patches. */
export async function measure(): Promise<Measurement> {
  const files = (await fs.readdir(DIR)).filter(f => /^gemini-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const file = files[files.length - 1];
  if (!file) throw new Error(`No gemini-<date>.json in ${DIR}; run npm run matrix -w @aeye/google`);
  const data = JSON.parse(await fs.readFile(path.join(DIR, file), 'utf-8')) as { date: string; models: Record<string, Probed> };
  const patches: Record<string, ModelPatch> = {};
  for (const [id, probed] of Object.entries(data.models)) {
    const patch = patchOf(probed);
    if (patch) patches[id] = patch;
  }
  return { source: `packages/google/docs/measured/${file} (${data.date})`, patches };
}
