/**
 * The request's schemas as the Google provider plans and sends them
 * (`prepareRequest` with `@aeye/schema`'s Google profiles): strict tools and
 * output in Gemini's JSON Schema dialect, lenient ones for models without
 * strict support, prompt delivery where structured output can't go, the
 * answers decoded through the same plan, and rejected schemas classified.
 */

import { AI, type AIContextAny, type ModelInfo } from '@aeye/ai';
import { SchemaRejectedError, type Request } from '@aeye/core';
import { a } from '@aeye/schema';
import { content, FakeFetch, info, provider } from './fake.js';

/** A tool whose field enum comes from the call's ctx, with a record and a recursive filter. */
interface Catalog { fields: string[]; version: number }
const Filter = a
  .define({ Filter: a.object({ field: a.ref('Field'), equals: a.string(), and: a.array(a.ref('Filter')).optional() }) })
  .dynamic((catalog: Catalog) => ({ Field: a.enum(catalog.fields) }), { key: (catalog) => catalog.version })
  .result(a.object({ where: a.ref('Filter'), labels: a.record(a.string()), limit: a.int().min(1).max(100).optional() }));

const Answer = a.object({ rows: a.int().min(0), summary: a.string().nullable(), kind: a.enum(['table', 'chart']) });

function request(catalog: Catalog): Request {
  return {
    messages: [{ role: 'user', content: 'Find them' }],
    tools: [{ name: 'query', description: 'Query rows', parameters: Filter.bind(catalog), strict: 1 }],
    responseFormat: { type: Answer.bind(), strict: true },
  };
}

/** Every value of a key anywhere in a JSON Schema tree. */
function every(node: unknown, key: string, into: unknown[] = []): unknown[] {
  if (Array.isArray(node)) node.forEach(item => every(item, key, into));
  else if (node && typeof node === 'object') {
    for (const [k, value] of Object.entries(node)) {
      if (k === key) into.push(value);
      every(value, key, into);
    }
  }
  return into;
}

const ctx: AIContextAny = { ai: AI.with().providers({}).create({}), metadata: {} };

describe('Google schema plan', () => {
  it('sends a dynamic tool and a strict output in Gemini\'s JSON Schema dialect', async () => {
    const fake = new FakeFetch().reply(content([{ text: '{"rows":1,"summary":null,"kind":"table"}' }]));
    await provider(fake).createExecutor()(request({ fields: ['name', 'email'], version: 1 }), ctx, { model: info('gemini-3.8-flash') });

    const body = fake.body();
    const parameters = body.tools[0].functionDeclarations[0].parametersJsonSchema;
    // The ctx's fields became the enum
    expect(every(parameters, 'enum')).toContainEqual(['name', 'email']);
    // Gemini JSON Schema: open records, $defs with recursion, type arrays for null
    expect(every(parameters, 'additionalProperties')).toContainEqual({ type: 'string' });
    expect(JSON.stringify(parameters)).toContain('$ref');
    // Strict tools are enforced by the calling mode, not a per-tool flag
    expect(body.toolConfig.functionCallingConfig.mode).toBe('VALIDATED');
    expect(body.tools[0].functionDeclarations[0].strict).toBeUndefined();
    // The output goes as responseJsonSchema with JSON output
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema).toMatchObject({ type: 'object', properties: { summary: { type: ['string', 'null'] } } });
    expect(body.generationConfig.responseSchema).toBeUndefined();
  });

  it('renders lenient schemas for a model without strict support', async () => {
    const fake = new FakeFetch().reply(content([{ text: '{"rows":1}' }]));
    const lenient: ModelInfo = info('gemma-4-31b-it');
    await provider(fake).createExecutor()({ ...request({ fields: ['a'], version: 1 }), responseFormat: { type: Answer.bind(), strict: false } }, ctx, { model: lenient });
    const body = fake.body();
    expect(body.toolConfig?.functionCallingConfig?.mode).not.toBe('VALIDATED');
  });

  it('delivers the output schema in the prompt when Gemini 2.5 also has tools', async () => {
    const fake = new FakeFetch().reply(content([{ text: '{"rows":2,"summary":null,"kind":"chart"}' }]));
    await provider(fake).createExecutor()(request({ fields: ['a'], version: 1 }), ctx, { model: info('gemini-2.5-flash') });
    const body = fake.body();
    expect(body.generationConfig?.responseJsonSchema).toBeUndefined();
    expect(JSON.stringify(body.systemInstruction)).toContain('The response must be JSON of this type');
  });

  it('decodes calls and the answer through the plan it sent', async () => {
    const fake = new FakeFetch().reply(content([{ functionCall: { id: 'c1', name: 'query', args: { where: { field: 'email', equals: 'x' }, labels: { team: 'a' } } } }]));
    const sent = request({ fields: ['name', 'email'], version: 2 });
    const response = await provider(fake).createExecutor()(sent, ctx, { model: info('gemini-3.8-flash') });
    const plan = sent.tools![0].plan!;
    const call = plan.decodeCall('query', response.toolCalls![0].arguments);
    expect(call).toMatchObject({ ok: true, value: { where: { field: 'email', equals: 'x' }, labels: { team: 'a' } } });
    // A field outside the ctx's enum fails validation
    expect(plan.decodeCall('query', JSON.stringify({ where: { field: 'phone', equals: 'x' }, labels: {} }))).toMatchObject({ ok: false });
    const output = plan.output!.parse({ rows: 3, summary: null, kind: 'table' });
    expect(output).toMatchObject({ ok: true, value: { rows: 3, summary: null, kind: 'table' } });
    expect(plan.output!.parse({ rows: -1, summary: null, kind: 'table' }).ok).toBe(false);
  });
});

describe('Google schema rejections', () => {
  const lookup = { name: 'lookup', parameters: a.object({ q: a.string() }).bind() };
  const other = { name: 'other', parameters: a.object({ n: a.number() }).bind() };
  const reject = (message: string) => ({ status: 400, error: { code: 400, status: 'INVALID_ARGUMENT', message } });

  async function rejection(sent: Request, message: string) {
    const fake = new FakeFetch().reply(reject(message));
    return provider(fake).createExecutor()(sent, ctx, { model: info('gemini-3.8-flash') }).then(() => undefined, (e: unknown) => e);
  }

  it('names the function declaration Gemini points at', async () => {
    const error = await rejection(
      { messages: [{ role: 'user', content: 'x' }], tools: [lookup, other] },
      'Invalid JSON payload received. Unknown name "foo" at \'tools[0].function_declarations[1].parameters\': Cannot find field.',
    );
    expect(error).toBeInstanceOf(SchemaRejectedError);
    expect(error).toMatchObject({ target: { kind: 'tool', name: 'other' } });
  });

  it('names the output when the response schema is rejected', async () => {
    const error = await rejection(
      { messages: [{ role: 'user', content: 'x' }], responseFormat: { type: a.object({ v: a.number() }).bind(), strict: true } },
      'Invalid JSON payload received. Unknown name "additionalProperties" at \'generation_config.response_schema.properties[0].value\': Cannot find field.',
    );
    expect(error).toMatchObject({ target: { kind: 'output' } });
  });

  it('names the output when the schema is too complex to compile', async () => {
    const error = await rejection(
      { messages: [{ role: 'user', content: 'x' }], responseFormat: { type: a.object({ v: a.number() }).bind(), strict: true } },
      'The specified schema produces a constraint that has too many states for serving. Typical causes of this error are schemas with lots of text (for example, very long property or enum names), schemas with long array length limits (especially when nested), or schemas using complex value matchers.',
    );
    expect(error).toMatchObject({ target: { kind: 'output' } });
  });

  it('leaves other bad requests alone', async () => {
    const error = await rejection({ messages: [{ role: 'user', content: 'x' }] }, 'Thinking level XHIGH is not supported for this model.');
    expect(error).not.toBeInstanceOf(SchemaRejectedError);
    expect(error).toMatchObject({ name: 'GoogleError', status: 400 });
  });

  it('sends a prompt-delivered schema as JSON mode with the schema in the system instruction', async () => {
    const fake = new FakeFetch().reply(content([{ text: '{"v":1}' }]));
    await provider(fake).createExecutor()({
      messages: [{ role: 'user', content: 'x' }],
      responseFormat: { type: a.object({ v: a.number() }).bind(), strict: true, schemaDelivery: 'json' },
    }, ctx, { model: info('gemini-3.8-flash') });
    const body = fake.body();
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema).toBeUndefined();
    expect(JSON.stringify(body.systemInstruction)).toContain('The response must be JSON');
  });
});
