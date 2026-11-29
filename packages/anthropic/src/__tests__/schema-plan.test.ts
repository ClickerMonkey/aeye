/**
 * The request's schemas as the Anthropic provider plans and sends them
 * (`prepareRequest` through `@aeye/schema`'s anthropic profiles): a dynamic
 * tool bound with its ctx, a strict output, Anthropic's request totals, and
 * schema rejections and delivery.
 */

import type { ModelInfo, Request } from '@aeye/ai';
import { SchemaRejectedError, type ToolDefinition } from '@aeye/core';
import { a } from '@aeye/schema';
import { anthropicModels as catalog } from '../../../models/src/models/anthropic.js';
import { findModel } from '../models.js';
import { ctx, fakeProvider, message } from './fake.js';

const haiku: ModelInfo = findModel(catalog, 'claude-haiku-5-5')!;

interface Catalog { fields: string[]; version: number }
const Filter = a
  .define({ Filter: a.object({ field: a.ref('Field'), equals: a.string(), note: a.string().optional() }) })
  .dynamic((catalog: Catalog) => ({ Field: a.enum(catalog.fields) }), { key: (catalog) => catalog.version })
  .result(a.object({ where: a.ref('Filter'), labels: a.record(a.string()) }));

const Answer = a.object({ rows: a.int().min(0), summary: a.string().optional() });

function request(catalog: Catalog): Request {
  return {
    messages: [{ role: 'user', content: 'Find them' }],
    tools: [{ name: 'query', description: 'Query rows', parameters: Filter.bind(catalog), strict: 1 }],
    responseFormat: { type: Answer.bind(), strict: true },
  };
}

function enums(node: unknown, into: unknown[][] = []): unknown[][] {
  if (Array.isArray(node)) node.forEach(item => enums(item, into));
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'enum' && Array.isArray(value)) into.push(value);
      else enums(value, into);
    }
  }
  return into;
}

const done = () => ({ json: message([{ type: 'text', text: '{"rows":1}', citations: null }]) });

describe('Anthropic schema plan', () => {
  it('sends a dynamic tool and a strict output in the Anthropic strict dialect', async () => {
    const { api, provider } = fakeProvider();
    api.reply(done());
    await provider.createExecutor()(request({ fields: ['name', 'email'], version: 1 }), ctx, { model: haiku });

    const tool = api.last.tools[0];
    expect(tool).toMatchObject({ name: 'query', strict: true });
    expect(enums(tool.input_schema)).toContainEqual(['name', 'email']);
    // Anthropic strict: closed objects, records as key/value pairs, optionals may be left out
    expect(tool.input_schema).toMatchObject({ type: 'object', additionalProperties: false });
    expect(tool.input_schema.properties.labels.type).toBe('array');

    const output = api.last.output_config.format;
    expect(output.type).toBe('json_schema');
    expect(output.schema.additionalProperties).toBe(false);
    // No numeric bounds in Anthropic strict: the minimum is said in words
    expect(output.schema.properties.rows.minimum).toBeUndefined();
    expect(output.schema.required).toEqual(['rows']);
  });

  it('decodes a tool call through the same plan', async () => {
    const { api, provider } = fakeProvider();
    const sent = request({ fields: ['name'], version: 2 });
    api.reply({ json: message([{ type: 'tool_use', id: 'toolu_1', name: 'query', input: { where: { field: 'name', equals: 'Ada' }, labels: [{ key: 'k', value: 'v' }] }, caller: { type: 'direct' } }], { stop_reason: 'tool_use' }) });
    const response = await provider.createExecutor()(sent, ctx, { model: haiku });
    const decoded = sent.tools![0].plan!.decodeCall('query', response.toolCalls![0].arguments);
    expect(decoded).toMatchObject({ ok: true, value: { where: { field: 'name', equals: 'Ada' }, labels: { k: 'v' } } });
  });

  it('binds the dynamic part per call', async () => {
    const { api, provider } = fakeProvider();
    api.reply(done(), done());
    const executor = provider.createExecutor();
    await executor(request({ fields: ['a'], version: 10 }), ctx, { model: haiku });
    await executor(request({ fields: ['b', 'c'], version: 11 }), ctx, { model: haiku });
    expect(enums(api.sent[0].body.tools[0].input_schema)).toContainEqual(['a']);
    expect(enums(api.sent[1].body.tools[0].input_schema)).toContainEqual(['b', 'c']);
  });

  it('keeps to 20 strict tools a request, sending the least wanted non-strict', async () => {
    const { api, provider } = fakeProvider();
    api.reply(done());
    const tools: ToolDefinition[] = Array.from({ length: 22 }, (_, i) => ({
      name: `tool_${i}`, description: `Tool ${i}`, parameters: a.object({ n: a.number() }).bind(), strict: i >= 20 ? 1 : 2,
    }));
    await provider.createExecutor()({ messages: [{ role: 'user', content: 'Go' }], tools }, ctx, { model: haiku });
    const strict = api.last.tools.filter((tool: { strict?: boolean }) => tool.strict).map((tool: { name: string }) => tool.name);
    expect(strict).toHaveLength(20);
    expect(strict).not.toContain('tool_20');
    expect(strict).not.toContain('tool_21');
  });

  it('fits the request to the model\'s own measured grammar limits (its schema data)', async () => {
    // Six strict tools of ten properties: 60 in all. Haiku 5.5 measured 64 across the
    // request, Opus 4.6 54, so on Opus 4.6 the sixth goes non-strict.
    const tools = (): ToolDefinition[] => Array.from({ length: 6 }, (_, i) => ({
      name: `tool_${i}`, description: `Tool ${i}`, strict: 1,
      parameters: a.object(Object.fromEntries(Array.from({ length: 10 }, (_, j) => [`f${j}`, a.string()]))).bind(),
    }));
    const strictCount = async (info: ModelInfo) => {
      const { api, provider } = fakeProvider();
      api.reply(done());
      await provider.createExecutor()({ messages: [{ role: 'user', content: 'Go' }], tools: tools() }, ctx, { model: info });
      return api.last.tools.filter((tool: { strict?: boolean }) => tool.strict).length;
    };
    expect(haiku.schema?.limits?.requestProperties).toBe(64);
    expect(await strictCount(haiku)).toBe(6);
    expect(await strictCount(findModel(catalog, 'claude-opus-4-6')!)).toBe(5);
    // An app's override of the data is what's planned
    expect(await strictCount({ ...haiku, schema: { base: 'anthropic', limits: { requestProperties: 30 } } })).toBe(3);
  });

  it('plans a model it has no data for with the anthropic dialect, nothing strict', async () => {
    const { api, provider } = fakeProvider();
    api.reply(done());
    await provider.createExecutor()(request({ fields: ['a'], version: 20 }), ctx, { model: 'claude-new-9' });
    expect(api.last.tools[0].strict).toBeUndefined();
    expect(api.last.output_config?.format).toBeUndefined();
    expect(JSON.stringify(api.last.system)).toContain('JSON');
  });

  it('sends a json-delivered schema in the prompt, not as structured output', async () => {
    const { api, provider } = fakeProvider();
    api.reply(done());
    await provider.createExecutor()({
      messages: [{ role: 'system', content: 'Answer.' }, { role: 'user', content: 'Count' }],
      responseFormat: { type: Answer.bind(), strict: 1, schemaDelivery: 'json' },
    }, ctx, { model: haiku });
    expect(api.last.output_config).toBeUndefined();
    expect(JSON.stringify(api.last.system)).toContain('The response must be JSON of this type:');
  });
});

describe('Anthropic schema rejections', () => {
  const error = (msg: string) => ({ status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: msg } } });

  it('classifies a rejected tool schema', async () => {
    const { api, provider } = fakeProvider();
    api.reply(error("tools.0.custom.input_schema: JSON schema is invalid for 'lookup'"));
    const e = await provider.createExecutor()({ messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'lookup', parameters: a.object({ q: a.string() }).bind() }] }, ctx, { model: haiku }).catch(err => err);
    expect(e).toBeInstanceOf(SchemaRejectedError);
    expect(e).toMatchObject({ target: { kind: 'tool', name: 'lookup' } });
  });

  it('classifies a rejected output schema', async () => {
    const { api, provider } = fakeProvider();
    api.reply(error('output_config.format.schema: structured output schema is too complex'));
    const e = await provider.createExecutor()({ messages: [{ role: 'user', content: 'x' }], responseFormat: { type: Answer.bind(), strict: 1 } }, ctx, { model: haiku }).catch(err => err);
    expect(e).toMatchObject({ target: { kind: 'output' } });
  });

  it('leaves other bad requests alone', async () => {
    const { api, provider } = fakeProvider();
    api.reply(error('messages: roles must alternate'));
    const e = await provider.createExecutor()({ messages: [{ role: 'user', content: 'x' }] }, ctx, { model: haiku }).catch(err => err);
    expect(e).not.toBeInstanceOf(SchemaRejectedError);
    expect(e.status).toBe(400);
  });
});
