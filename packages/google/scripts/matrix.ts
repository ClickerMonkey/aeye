/**
 * Measured support matrix for the Gemini API: which generation parameters,
 * thinking settings, tool modes, caching and schemas each model accepts,
 * rejects, or answers wrongly. Needs GEMINI_API_KEY (or GOOGLE_API_KEY).
 *
 *   npm run matrix -- [--models=a,b] [--phases=params,thinking,schemas] [--budget=5] [--out=docs/measured]
 *
 * Calls are packed: parameters are sent together and a rejected set is
 * bisected to its culprits (a 400 costs nothing); schema cases go together
 * as the properties of one response schema, or as one function declaration
 * each in one call. Schemas are rendered through @aeye/schema's Google
 * profiles: GOOGLE_STRICT for the JSON Schema fields (`responseJsonSchema`,
 * `parametersJsonSchema`) and GOOGLE_OPENAPI for the OpenAPI fields
 * (`responseSchema`, `parameters`), and answers are decoded with the same
 * rendering. Spend is tracked from usage metadata at list prices and the run
 * stops at the budget.
 */

import { a, GOOGLE_OPENAPI, GOOGLE_STRICT, type Profile } from '@aeye/schema';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { bareModelId, googleOptions, isUsableModel } from '../src/models';
import { googleModels } from '../../models/src/models/google';

/** A model's data in @aeye/models (the catalog the probes are chosen and shaped by). */
const infoOf = (id: string) => googleModels.find(m => m.id === bareModelId(id));
/** A model's kind by its data (a model the catalog doesn't have is taken for chat). */
const modelKind = (id: string) => googleOptions(infoOf(id)).kind ?? 'chat';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map(arg => arg.replace(/^--/, '').split('=')) as [string, string][]);
const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
const budget = Number(args.budget ?? 5);
const phases = new Set((args.phases ?? 'params,thinking,tools,caching,schemas,media').split(','));
const outDir = path.resolve(args.out ?? path.join(__dirname, '../docs/measured'));
const today = new Date().toISOString().slice(0, 10);

let spend = 0;
let calls = 0;

// ============================================================================
// Calls
// ============================================================================

interface Result {
  status: number;
  message?: string;
  body?: any;
}

/**
 * The price of a response at list prices: input (text/image/audio), output
 * with thoughts, and search calls.
 */
function cost(model: string, usage: any): number {
  const info = googleModels.find(m => m.id === model);
  const p = info?.pricing ?? {};
  const input = (usage?.promptTokenCount ?? 0) + (usage?.toolUsePromptTokenCount ?? 0);
  const of = (name: string) => (usage?.candidatesTokensDetails ?? []).filter((d: any) => d.modality === name).reduce((s: number, d: any) => s + (d.tokenCount ?? 0), 0);
  const image = of('IMAGE');
  const audio = of('AUDIO');
  const output = (usage?.candidatesTokenCount ?? 0) - image - audio + (usage?.thoughtsTokenCount ?? 0);
  return (input * (p.text?.input ?? p.embeddings?.cost ?? 2) + output * (p.text?.output ?? 15) + image * (p.image?.tokens ?? 120) + audio * (p.audio?.output ?? 20)) / 1e6;
}

/**
 * POST to the API with retries on rate limits and overload, tracking spend.
 */
async function post(model: string, method: string, body: unknown): Promise<Result> {
  if (spend >= budget) throw new Error(`Budget of $${budget} reached`);
  for (let attempt = 0; ; attempt++) {
    calls++;
    const response = await fetch(`${API}/models/${model}:${method}`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key!, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    if ((response.status === 429 || response.status === 503 || response.status === 500) && attempt < 6 && !/limit: 0|PerDay/.test(JSON.stringify(json))) {
      const delay = parseFloat(/"retryDelay":\s*"([\d.]+)s"/.exec(JSON.stringify(json))?.[1] ?? '') || 5 * (attempt + 1);
      await new Promise(resolve => setTimeout(resolve, Math.min(delay, 60) * 1000));
      continue;
    }
    if (response.ok) spend += cost(model, json.usageMetadata);
    if (args.verbose) console.log(`    ${method} ${response.status} $${spend.toFixed(4)}`);
    return { status: response.status, message: json.error?.message, body: json };
  }
}

const say = (text: string) => ({ contents: [{ role: 'user', parts: [{ text }] }] });
const short = (msg?: string) => (msg ?? '').replace(/\s+/g, ' ').slice(0, 140);

// ============================================================================
// Parameters
// ============================================================================

/**
 * One parameter (or a set that only makes sense together) to probe.
 */
interface Unit {
  name: string;
  generationConfig?: Record<string, unknown>;
  request?: Record<string, unknown>;
}

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

const PARAMS: Unit[] = [
  { name: 'temperature', generationConfig: { temperature: 0.4 } },
  { name: 'topP', generationConfig: { topP: 0.9 } },
  { name: 'topK', generationConfig: { topK: 20 } },
  { name: 'seed', generationConfig: { seed: 7 } },
  { name: 'stopSequences', generationConfig: { stopSequences: ['ZZZ'] } },
  { name: 'maxOutputTokens', generationConfig: { maxOutputTokens: 256 } },
  { name: 'responseMimeType(json)', generationConfig: { responseMimeType: 'application/json' } },
  { name: 'presencePenalty', generationConfig: { presencePenalty: 0.2 } },
  { name: 'frequencyPenalty', generationConfig: { frequencyPenalty: 0.2 } },
  { name: 'candidateCount', generationConfig: { candidateCount: 2 } },
  { name: 'logprobs', generationConfig: { responseLogprobs: true, logprobs: 2 } },
  { name: 'mediaResolution', generationConfig: { mediaResolution: 'MEDIA_RESOLUTION_LOW' } },
  { name: 'includeThoughts', generationConfig: { thinkingConfig: { includeThoughts: true } } },
  { name: 'safetySettings', request: { safetySettings: [{ category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' }, { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' }] } },
  { name: 'partMediaResolution', request: { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: TINY_PNG }, mediaResolution: { level: 'MEDIA_RESOLUTION_LOW' } }, { text: 'Say ok.' }] }] } },
  { name: 'serviceTier(flex)', request: { serviceTier: 'flex' } },
];

/**
 * The request a set of units makes.
 */
function combine(units: Unit[], max = 64): Record<string, unknown> {
  const request: Record<string, any> = { ...say('Say ok.'), generationConfig: { maxOutputTokens: max } };
  for (const unit of units) {
    Object.assign(request, unit.request);
    for (const [k, v] of Object.entries(unit.generationConfig ?? {})) {
      request.generationConfig[k] = k === 'thinkingConfig' ? { ...request.generationConfig.thinkingConfig, ...(v as object) } : v;
    }
  }
  return request;
}

/**
 * The units a model refuses, found by bisecting rejected sets.
 */
async function culprits(model: string, units: Unit[], found: Map<string, string>): Promise<void> {
  if (!units.length) return;
  const result = await post(model, 'generateContent', combine(units));
  if (result.status === 200) return;
  // A 503 that outlasts the retries may come from one setting (Flex sheds load first), so it's bisected too
  if (result.status !== 400 && (result.status !== 503 || units.length === 1)) {
    for (const unit of units) found.set(unit.name, `${result.status} ${short(result.message)}`);
    return;
  }
  if (units.length === 1) {
    found.set(units[0].name, short(result.message));
    return;
  }
  const half = Math.ceil(units.length / 2);
  await culprits(model, units.slice(0, half), found);
  await culprits(model, units.slice(half), found);
}

const THINKING: Unit[] = [
  ...['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'].map(level => ({ name: `level ${level}`, generationConfig: { thinkingConfig: { thinkingLevel: level } } })),
  ...[0, 1024, -1].map(budget => ({ name: `budget ${budget}`, generationConfig: { thinkingConfig: { thinkingBudget: budget } } })),
];

const FN = { name: 'ping', description: 'Ping the server', parametersJsonSchema: { type: 'object', properties: { note: { type: 'string' } } } };
const TOOLS: Unit[] = [
  { name: 'mode AUTO', request: { tools: [{ functionDeclarations: [FN] }], toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } },
  { name: 'mode ANY+allowed', request: { tools: [{ functionDeclarations: [FN] }], toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['ping'] } } } },
  { name: 'mode VALIDATED', request: { tools: [{ functionDeclarations: [FN] }], toolConfig: { functionCallingConfig: { mode: 'VALIDATED' } } } },
  { name: 'mode NONE', request: { tools: [{ functionDeclarations: [FN] }], toolConfig: { functionCallingConfig: { mode: 'NONE' } } } },
  { name: 'functions+json schema', request: { tools: [{ functionDeclarations: [FN] }] }, generationConfig: { responseMimeType: 'application/json', responseJsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } } } } },
];

// ============================================================================
// Schemas
// ============================================================================

const Recursive = a.define({ Tree: a.object({ value: a.string(), children: a.array(a.ref('Tree')).optional() }), Root: a.object({ tree: a.ref('Tree') }) }).result('Root');
const Point = a.object({ x: a.number(), y: a.number() });

function deep(levels: number): any {
  return levels === 0 ? a.object({ leaf: a.string() }) : a.object({ level: a.int(), next: deep(levels - 1) });
}

const many = a.object(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`field_${i}`, i % 3 === 0 ? a.int() : i % 3 === 1 ? a.string() : a.boolean()])));

/**
 * Schema cases, simple to wild. `prompt` tells the model what to fill in.
 */
const CASES: Record<string, any> = {
  primitives: a.object({ s: a.string(), n: a.number(), i: a.int(), b: a.boolean() }),
  enum: a.object({ color: a.enum(['red', 'green', 'blue']) }),
  bigEnum: a.object({ pick: a.enum(Array.from({ length: 45 }, (_, i) => `option_${i}`) as [string, ...string[]]) }),
  nullableOptional: a.object({ maybe: a.string().nullable(), later: a.int().optional(), both: a.string().nullable().optional() }),
  union: a.object({ either: a.union([a.string(), a.number()]) }),
  discriminated: a.object({ shape: a.discriminatedUnion('kind', [a.object({ kind: a.literal('circle'), r: a.number() }), a.object({ kind: a.literal('square'), side: a.number() })]) }),
  nested: a.object({ user: a.object({ name: a.string(), address: a.object({ city: a.string(), zip: a.string() }) }), items: a.array(a.object({ sku: a.string(), qty: a.int() })) }),
  tuple: a.object({ triple: a.tuple([a.string(), a.number(), a.boolean()]) }),
  record: a.object({ scores: a.record(a.number()) }),
  recursion: Recursive,
  reuse: a.object({ from: Point, to: Point }),
  deepNesting: a.object({ root: deep(9) }),
  manyProperties: a.object({ wide: many }),
  constraints: a.object({
    code: a.string().pattern(/^[A-Z]{3}-\d{3}$/),
    email: a.string().format('email'),
    when: a.string().format('date-time'),
    pct: a.number().min(0).max(100),
    tags: a.array(a.string()).min(1).max(3),
    name: a.string().min(2).max(10),
  }),
  const: a.object({ version: a.literal('v1') }),
  defaults: a.object({ size: a.int().default(5), label: a.string().default('none') }),
  emptyObject: a.object({ nothing: a.object({}) }),
  anyJson: a.object({ payload: a.json() }),
};

const MODES: Array<{ mode: 'json' | 'openapi'; profile: Profile }> = [
  { mode: 'json', profile: GOOGLE_STRICT },
  { mode: 'openapi', profile: GOOGLE_OPENAPI },
];

/**
 * The rendering of a case for a profile, or why it can't be rendered.
 */
function render(schema: any, profile: Profile): { jsonSchema?: any; parse?: (v: unknown) => any; error?: string } {
  try {
    const rendered = schema.bind ? schema.bind().render(profile) : schema.render(profile);
    return { jsonSchema: rendered.jsonSchema, parse: (v: unknown) => rendered.parse(v) };
  } catch (e) {
    return { error: (e as Error).message.slice(0, 120) };
  }
}

interface SchemaOutcome {
  accepted: boolean | 'not run';
  reason?: string;
  decoded?: boolean;
  issue?: string;
}

/**
 * Cases as the properties of one response schema; rejected sets bisected.
 */
async function schemaOutput(model: string, mode: 'json' | 'openapi', profile: Profile, names: string[], outcomes: Record<string, SchemaOutcome>): Promise<void> {
  const rendered = Object.fromEntries(names.map(name => [name, render(CASES[name], profile)]));
  const usable = names.filter(name => !rendered[name].error);
  for (const name of names.filter(n => rendered[n].error)) outcomes[name] = { accepted: 'not run', reason: `render: ${rendered[name].error}` };
  const attempt = async (group: string[]): Promise<void> => {
    if (!group.length) return;
    // Each case's $defs move to the root, where its `#/$defs/...` refs point
    const defs: Record<string, unknown> = {};
    const properties = Object.fromEntries(group.map(n => {
      const { $defs, ...rest } = rendered[n].jsonSchema;
      Object.assign(defs, $defs);
      return [n, rest];
    }));
    const schema = { type: 'object', properties, required: group, ...(Object.keys(defs).length ? { $defs: defs } : {}) };
    const field = mode === 'json' ? 'responseJsonSchema' : 'responseSchema';
    const result = await post(model, 'generateContent', {
      ...say(`Fill every field of the JSON with plausible example values. Properties: ${group.join(', ')}.`),
      generationConfig: { responseMimeType: 'application/json', [field]: mode === 'openapi' ? { ...schema, type: 'OBJECT' } : schema, maxOutputTokens: 4096, ...thinkingLow(model) },
    });
    if (result.status === 200) {
      const text = (result.body.candidates?.[0]?.content?.parts ?? []).filter((p: any) => !p.thought).map((p: any) => p.text ?? '').join('');
      let value: any;
      try {
        value = JSON.parse(text);
      } catch {
        value = undefined;
      }
      for (const name of group) {
        const parsed = value === undefined ? { ok: false, message: `not JSON (${result.body.candidates?.[0]?.finishReason})` } : rendered[name].parse!(value[name]);
        outcomes[name] = { accepted: true, decoded: parsed.ok, issue: parsed.ok ? undefined : short(parsed.message) };
      }
      return;
    }
    if (result.status !== 400 || group.length === 1) {
      for (const name of group) outcomes[name] = { accepted: false, reason: `${result.status} ${short(result.message)}` };
      return;
    }
    const half = Math.ceil(group.length / 2);
    await attempt(group.slice(0, half));
    await attempt(group.slice(half));
  };
  await attempt(usable);
}

/**
 * Cases as one function declaration each, all in one call (mode ANY), the
 * model asked to call every one; rejected sets bisected.
 */
async function schemaFunctions(model: string, mode: 'json' | 'openapi', profile: Profile, names: string[], outcomes: Record<string, SchemaOutcome>): Promise<void> {
  const rendered = Object.fromEntries(names.map(name => [name, render(CASES[name], profile)]));
  const usable = names.filter(name => !rendered[name].error);
  for (const name of names.filter(n => rendered[n].error)) outcomes[name] = { accepted: 'not run', reason: `render: ${rendered[name].error}` };
  const attempt = async (group: string[]): Promise<void> => {
    if (!group.length) return;
    const declarations = group.map(name => ({
      name: `case_${name}`,
      description: `Records an example ${name} value`,
      ...(mode === 'json' ? { parametersJsonSchema: rendered[name].jsonSchema } : { parameters: rendered[name].jsonSchema }),
    }));
    const result = await post(model, 'generateContent', {
      ...say(`Call every one of these functions exactly once, all in parallel, with plausible example arguments: ${declarations.map(d => d.name).join(', ')}.`),
      tools: [{ functionDeclarations: declarations }],
      toolConfig: { functionCallingConfig: { mode: 'ANY' } },
      generationConfig: { maxOutputTokens: 4096, ...thinkingLow(model) },
    });
    if (result.status === 200) {
      const callsMade = (result.body.candidates?.[0]?.content?.parts ?? []).filter((p: any) => p.functionCall).map((p: any) => p.functionCall);
      for (const name of group) {
        const call = callsMade.find((c: any) => c.name === `case_${name}`);
        const parsed = call ? rendered[name].parse!(call.args ?? {}) : { ok: false, message: 'not called' };
        outcomes[name] = { accepted: true, decoded: parsed.ok, issue: parsed.ok ? undefined : short(parsed.message) };
      }
      return;
    }
    if (result.status !== 400 || group.length === 1) {
      for (const name of group) outcomes[name] = { accepted: false, reason: `${result.status} ${short(result.message)}` };
      return;
    }
    const half = Math.ceil(group.length / 2);
    await attempt(group.slice(0, half));
    await attempt(group.slice(half));
  };
  await attempt(usable);
}

/**
 * The cheapest thinking setting a model accepts, to keep schema calls short.
 */
function thinkingLow(model: string): Record<string, unknown> {
  const info = googleModels.find(m => m.id === model);
  const level = info?.reasoningEfforts?.find(e => e !== 'none');
  if (!info?.capabilities.has('reasoning') || !level) return {};
  return googleOptions(info).thinking?.style === 'budget' ? { thinkingConfig: { thinkingBudget: 512 } } : { thinkingConfig: { thinkingLevel: level.toUpperCase() } };
}

// ============================================================================
// Run
// ============================================================================

async function listChatModels(): Promise<string[]> {
  const response = await fetch(`${API}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key! } });
  const json = await response.json() as { models: any[] };
  return json.models
    .filter(m => isUsableModel(m) && !!infoOf(m.name) && ['chat', 'image'].includes(modelKind(m.name)) && (m.supportedGenerationMethods ?? []).includes('generateContent'))
    .map(m => bareModelId(m.name));
}

/**
 * The image, speech and embedding models the API lists.
 */
async function listMediaModels(): Promise<string[]> {
  const response = await fetch(`${API}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key! } });
  const json = await response.json() as { models: any[] };
  return json.models.filter(m => isUsableModel(m) && !!infoOf(m.name) && ['image', 'tts', 'embedding'].includes(modelKind(m.name))).map(m => bareModelId(m.name));
}

/**
 * One small call per media model: a 1K image, a two-word utterance, or a
 * short embedding at a reduced size, recording what came back.
 */
async function mediaProbe(model: string): Promise<Record<string, unknown>> {
  const kind = modelKind(model);
  if (kind === 'image') {
    const imageConfig = googleOptions(infoOf(model)).image?.sizes.includes('1K') ? { aspectRatio: '1:1', imageSize: '1K' } : { aspectRatio: '1:1' };
    const result = await post(model, 'generateContent', { ...say('A flat blue circle icon on white.'), generationConfig: { responseModalities: ['IMAGE'], imageConfig } });
    if (result.status !== 200) return { accepted: `${result.status} ${short(result.message)}` };
    const parts = result.body.candidates?.[0]?.content?.parts ?? [];
    const image = parts.find((p: any) => p.inlineData && !p.thought)?.inlineData;
    return { accepted: true, imageConfig, mimeType: image?.mimeType, imageTokens: result.body.usageMetadata?.candidatesTokensDetails?.find((d: any) => d.modality === 'IMAGE')?.tokenCount, thoughtImages: parts.filter((p: any) => p.inlineData && p.thought).length };
  }
  if (kind === 'tts') {
    const modern = googleOptions(infoOf(model)).speech?.style === 'metadata';
    const result = await post(model, 'generateContent', {
      contents: [{ role: 'user', parts: [{ text: 'Hello there.', ...(modern ? { speechMetadata: { style: 'cheerful' } } : {}) }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: modern ? { voice: 'Kore' } : { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
    });
    if (result.status !== 200) return { accepted: `${result.status} ${short(result.message)}` };
    const audio = result.body.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
    return { accepted: true, speechMetadata: modern, mimeType: audio?.mimeType, bytes: audio?.data ? Math.floor(audio.data.length * 3 / 4) : 0 };
  }
  const multimodal = !!googleOptions(infoOf(model)).embedding?.multimodal;
  const result = await post(model, 'batchEmbedContents', {
    requests: [
      { model: `models/${model}`, content: { parts: [{ text: 'hello world' }] }, outputDimensionality: 256, ...(multimodal ? {} : { taskType: 'SEMANTIC_SIMILARITY' }) },
      ...(multimodal ? [{ model: `models/${model}`, content: { parts: [{ inlineData: { mimeType: 'image/png', data: TINY_PNG } }] }, outputDimensionality: 256 }] : []),
    ],
  });
  if (result.status !== 200) return { accepted: `${result.status} ${short(result.message)}` };
  return { accepted: true, vectors: result.body.embeddings?.length, dimensions: result.body.embeddings?.[0]?.values?.length, image: multimodal };
}

async function main() {
  if (!key) throw new Error('GEMINI_API_KEY (or GOOGLE_API_KEY) is required');
  const listed = await listChatModels();
  const chosen = args.models?.split(',');
  const chatPhases = ['params', 'thinking', 'tools', 'caching', 'schemas'].some(p => phases.has(p));
  const models = chatPhases ? (chosen ?? listed).filter(m => modelKind(m) === 'chat') : [];
  const media = phases.has('media') ? chosen?.filter(m => ['image', 'tts', 'embedding'].includes(modelKind(m))) ?? await listMediaModels() : [];
  const file = path.join(outDir, `gemini-${today}.json`);
  // A run over some models adds to the day's report, and its spend counts toward the budget
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
  const report: Record<string, any> = { date: today, models: { ...previous?.models } };
  spend += previous?.spend ?? 0;
  calls += previous?.calls ?? 0;
  const save = () => {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...report, spend, calls }, null, 2));
  };

  for (const model of models) {
    const entry: Record<string, any> = (report.models[model] = { ...report.models[model] });
    delete entry.error;
    console.log(`\n== ${model}`);
    try {
      const base = await post(model, 'generateContent', combine([]));
      entry.available = base.status === 200 ? true : `${base.status} ${short(base.message)}`;
      if (base.status !== 200) {
        console.log(`  unavailable: ${entry.available}`);
        continue;
      }
      if (phases.has('params')) {
        const rejected = new Map<string, string>();
        await culprits(model, PARAMS, rejected);
        entry.params = Object.fromEntries(PARAMS.map(u => [u.name, rejected.get(u.name) ?? 'accepted']));
        console.log('  params rejected:', [...rejected.keys()].join(', ') || 'none');
      }
      if (phases.has('thinking')) {
        entry.thinking = {};
        for (const unit of THINKING) {
          const result = await post(model, 'generateContent', combine([unit], 32));
          entry.thinking[unit.name] = result.status === 200 ? 'accepted' : `${result.status} ${short(result.message)}`;
        }
        console.log('  thinking:', Object.entries(entry.thinking).map(([k, v]) => `${k}=${v === 'accepted' ? 'ok' : 'no'}`).join(' '));
      }
      if (phases.has('tools')) {
        entry.tools = {};
        for (const unit of TOOLS) {
          const result = await post(model, 'generateContent', combine([unit], 64));
          entry.tools[unit.name] = result.status === 200 ? 'accepted' : `${result.status} ${short(result.message)}`;
        }
        console.log('  tools:', Object.entries(entry.tools).map(([k, v]) => `${k}=${v === 'accepted' ? 'ok' : 'no'}`).join(' '));
      }
      if (phases.has('caching')) {
        // Too small to cache: the error says whether caching exists at all
        const response = await fetch(`${API}/cachedContents`, {
          method: 'POST',
          headers: { 'x-goog-api-key': key!, 'content-type': 'application/json' },
          body: JSON.stringify({ model: `models/${model}`, contents: [{ role: 'user', parts: [{ text: 'tiny' }] }], ttl: '60s' }),
        });
        const json = await response.json().catch(() => ({}));
        entry.explicitCaching = response.ok ? 'created' : `${response.status} ${short(json.error?.message)}`;
        if (response.ok && json.name) {
          await fetch(`${API}/${json.name}`, { method: 'DELETE', headers: { 'x-goog-api-key': key! } });
        }
        const counted = await post(model, 'countTokens', say('How many tokens is this?'));
        entry.countTokens = counted.status === 200 ? counted.body.totalTokens : `${counted.status} ${short(counted.message)}`;
        console.log('  caching:', entry.explicitCaching, '| countTokens:', entry.countTokens);
      }
      if (phases.has('schemas')) {
        entry.schemas = {};
        for (const { mode, profile } of MODES) {
          const output: Record<string, SchemaOutcome> = {};
          const functions: Record<string, SchemaOutcome> = {};
          await schemaOutput(model, mode, profile, Object.keys(CASES), output);
          await schemaFunctions(model, mode, profile, Object.keys(CASES), functions);
          entry.schemas[mode] = { output, functions };
          const summary = (o: Record<string, SchemaOutcome>) => Object.entries(o).map(([k, v]) => `${k}:${v.accepted === true ? (v.decoded ? 'ok' : 'bad') : v.accepted === false ? 'REJ' : 'n/a'}`).join(' ');
          console.log(`  ${mode} output:`, summary(output));
          console.log(`  ${mode} functions:`, summary(functions));
        }
      }
    } catch (e) {
      entry.error = (e as Error).message;
      console.log('  error:', entry.error);
      if (/Budget/.test(entry.error)) break;
    } finally {
      console.log(`  spend so far $${spend.toFixed(4)} in ${calls} calls`);
      save();
    }
  }
  for (const model of media) {
    console.log(`\n== ${model}`);
    try {
      report.models[model] = { ...report.models[model], available: true, media: await mediaProbe(model) };
      console.log('  media:', JSON.stringify(report.models[model].media));
    } catch (e) {
      report.models[model] = { ...report.models[model], error: (e as Error).message };
      console.log('  error:', (e as Error).message);
      if (/Budget/.test((e as Error).message)) break;
    } finally {
      save();
    }
  }
  save();
  console.log(`\nTotal spend $${spend.toFixed(4)} in ${calls} calls. Results: ${path.join(outDir, `gemini-${today}.json`)}`);
}

main().catch(e => {
  console.error('Matrix failed:', e.message);
  process.exit(1);
});
