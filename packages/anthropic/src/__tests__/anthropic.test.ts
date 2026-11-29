/**
 * Anthropic provider unit tests, over a fake HTTP API (no network).
 */

import { AI, type ModelInfo, type Request } from '@aeye/ai';
import { a } from '@aeye/schema';
import { anthropicModels as catalog } from '../../../models/src/models/anthropic.js';
import { ANTHROPIC_MODEL_DEFAULTS, claudeParameters, findModel, traitsOf } from '../models.js';
import { ContextWindowError, ProviderAuthError, ProviderError, ProviderQuotaError, RateLimitError } from '../types.js';
import { ctx, fakeProvider, message, streamEvents } from './fake.js';

const hi: Request = { messages: [{ role: 'user', content: 'Hi' }] };
// Every model comes from @aeye/models (scraped data with the measured overrides)
const model = (id: string): ModelInfo => findModel(catalog, id)!;
const weather = { name: 'get_weather', description: 'Weather for a city', parameters: a.object({ city: a.string() }).bind() };
const time = { name: 'get_time', description: 'Time in a city', parameters: a.object({ city: a.string() }).bind() };

async function drain<T>(stream: AsyncGenerator<T, any>): Promise<{ chunks: T[]; response: any }> {
  const chunks: T[] = [];
  for (;;) {
    const next = await stream.next();
    if (next.done) return { chunks, response: next.value };
    chunks.push(next.value);
  }
}

describe('AnthropicProvider', () => {
  it('offers chat, streaming, batches and image analysis, and nothing Claude lacks', () => {
    const { provider } = fakeProvider();
    expect(provider.name).toBe('anthropic');
    expect(provider.createExecutor).toBeDefined();
    expect(provider.createStreamer).toBeDefined();
    expect(provider.submitBatch).toBeDefined();
    expect(provider.analyzeImage).toBeDefined();
    for (const missing of ['embed', 'generateImage', 'editImage', 'speech', 'transcribe', 'rerank', 'decide'] as const) {
      expect((provider as any)[missing]).toBeUndefined();
    }
  });

  describe('chat', () => {
    it('sends a basic request and maps the response, usage and cost', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([{ type: 'text', text: 'Hello!', citations: null }], {
        usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 0 }, output_tokens_details: { thinking_tokens: 20 }, server_tool_use: null, service_tier: 'standard', speed: 'standard', inference_geo: 'global' },
      }) });

      const response = await provider.createExecutor()({ messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }] }, ctx, { model: model('claude-opus-5-5') });

      const sent = api.sent[0];
      expect(sent.url).toBe('https://api.anthropic.com/v1/messages');
      expect(sent.body).toEqual({
        model: 'claude-opus-5-5',
        max_tokens: 16000,
        stream: false,
        system: [{ type: 'text', text: 'Be brief.' }],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      });
      expect(response.content).toBe('Hello!');
      expect(response.finishReason).toBe('stop');
      expect(response.serviceTier).toBe('default');
      expect(response.usage).toMatchObject({ text: { input: 100, output: 30, cached: 1000, cacheWrite: 200 }, reasoning: { output: 20 } });
      // $4 in, $20 out, $0.20 cache reads, $5 5-minute writes per 1M
      expect(response.usage!.cost).toBeCloseTo((100 * 4 + 1000 * 0.2 + 200 * 5 + 50 * 20) / 1e6, 10);
    });

    it('prices 1-hour cache writes and Haiku 5.5 long prompts', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([{ type: 'text', text: 'ok', citations: null }], {
        usage: { input_tokens: 150_000, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 }, output_tokens_details: null, server_tool_use: null, service_tier: 'standard', speed: 'standard', inference_geo: null },
      }) });
      const response = await provider.createExecutor()(hi, ctx, { model: model('claude-haiku-5-5') });
      expect(response.usage!.cost).toBeCloseTo((150_000 * 0.5 + 1000 * 1 + 10 * 2.5) / 1e6, 10);
    });

    it('needs a model', async () => {
      const { provider } = fakeProvider();
      await expect(provider.createExecutor()(hi, ctx)).rejects.toThrow(ProviderError);
    });

    it('sends stop sequences, the user key, the service tier and extra fields', async () => {
      const { api, provider } = fakeProvider({ inferenceGeo: 'us' });
      api.reply({ json: message([{ type: 'text', text: 'ok', citations: null }], { stop_reason: 'stop_sequence', stop_sequence: 'END' }) });
      await provider.createExecutor()({ ...hi, stop: 'END', userKey: 'u-1', serviceTier: 'default', maxTokens: 300, extra: { top_k: 5, betas: ['some-beta-2026-01-01'] } }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last).toMatchObject({ stop_sequences: ['END'], metadata: { user_id: 'u-1' }, service_tier: 'standard_only', max_tokens: 300, inference_geo: 'us', top_k: 5 });
      expect(api.last.betas).toBeUndefined();
      expect(api.sent[0].headers.get('anthropic-beta')).toBe('some-beta-2026-01-01');
    });

    it('sends fast mode as a speed, with the beta on its research-preview models', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([], { usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null, output_tokens_details: null, server_tool_use: null, service_tier: 'standard', speed: 'fast', inference_geo: null } }) },
        { json: message([]) });
      const response = await provider.createExecutor()({ ...hi, serviceTier: 'fast' }, ctx, { model: model('claude-opus-5-5') });
      expect(api.last.speed).toBe('fast');
      expect(api.sent[0].headers.get('anthropic-beta')).toBeNull();
      expect(response.serviceTier).toBe('fast');
      expect(response.usage!.cost).toBeCloseTo((1000 * 8 + 1000 * 40) / 1e6, 10);

      await provider.createExecutor()({ ...hi, serviceTier: 'fast' }, ctx, { model: model('claude-opus-5') });
      expect(api.sent[1].headers.get('anthropic-beta')).toBe('fast-mode-2026-02-01');
    });
  });

  describe('sampling', () => {
    it('never sends sampling on API version 2026-10-21', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) });
      await provider.createExecutor()({ ...hi, temperature: 0.2, topP: 0.9 }, ctx, { model: model('claude-haiku-4-5') });
      expect(api.last.temperature).toBeUndefined();
      expect(api.last.top_p).toBeUndefined();
      expect(api.sent[0].headers.get('anthropic-version')).toBe('2026-10-21');
    });

    it('sends temperature on 2023-06-01 to models that take it, not to newer ones', async () => {
      const { api, provider } = fakeProvider({ apiVersion: '2023-06-01' });
      api.reply({ json: message([]) }, { json: message([]) });
      await provider.createExecutor()({ ...hi, temperature: 0.2, topP: 0.9 }, ctx, { model: model('claude-haiku-4-5') });
      expect(api.last.temperature).toBe(0.2);
      // Claude 4.5 takes one of temperature and top_p
      expect(api.last.top_p).toBeUndefined();
      expect(api.sent[0].headers.get('anthropic-version')).toBe('2023-06-01');

      await provider.createExecutor()({ ...hi, temperature: 0.2 }, ctx, { model: model('claude-sonnet-5-5') });
      expect(api.last.temperature).toBeUndefined();
    });

    it('lists sampling parameters only where they are taken, so the AI drops them', async () => {
      expect(model('claude-opus-5-5').supportedParameters!.has('temperature')).toBe(false);
      expect(claudeParameters(traitsOf(model('claude-sonnet-4-6')), '2023-06-01').has('temperature')).toBe(true);
      expect(claudeParameters(traitsOf(model('claude-sonnet-5')), '2023-06-01').has('temperature')).toBe(false);

      const { api, provider } = fakeProvider();
      api.reply({ json: message([{ type: 'text', text: 'ok', citations: null }]) });
      const ai = AI.with().providers({ anthropic: provider }).create({ models: catalog });
      const response = await ai.chat.get({ ...hi, temperature: 0.5, model: 'claude-opus-5-5' });
      expect(response.content).toBe('ok');
      expect(api.last.temperature).toBeUndefined();
    });
  });

  describe('content', () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const pdf = Buffer.from('%PDF-1.4 test');

    it('sends images and documents by URL, bytes, text and file id', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) });
      await provider.createExecutor()({
        messages: [{
          role: 'user', content: [
            { type: 'image', content: 'https://example.com/cat.png' },
            { type: 'image', content: png },
            { type: 'file', content: pdf, name: 'report.pdf' },
            { type: 'file', content: 'https://example.com/paper.pdf' },
            { type: 'file', content: Buffer.from('plain notes'), format: 'txt', name: 'notes.txt' },
            { type: 'file', content: 'file_011CNha8iCJcU1wXNR6q4V8w' },
            { type: 'image', content: Buffer.from('not an image'), format: 'bmp' },
            { type: 'audio', content: Buffer.from('x') },
            { type: 'text', content: 'What are these?' },
          ],
        }],
      }, ctx, { model: model('claude-sonnet-5-5') });

      const content = api.last.messages[0].content;
      expect(content[0]).toEqual({ type: 'image', source: { type: 'url', url: 'https://example.com/cat.png' } });
      expect(content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } });
      expect(content[2]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') }, title: 'report.pdf' });
      expect(content[3]).toEqual({ type: 'document', source: { type: 'url', url: 'https://example.com/paper.pdf' } });
      expect(content[4]).toEqual({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'plain notes' }, title: 'notes.txt' });
      expect(content[5]).toEqual({ type: 'document', source: { type: 'file', file_id: 'file_011CNha8iCJcU1wXNR6q4V8w' } });
      expect(content[6].type).toBe('text');
      expect(content[6].text).toMatch(/not an image type/);
      expect(content[7].text).toMatch(/does not take audio/);
      expect(content[8]).toEqual({ type: 'text', text: 'What are these?' });
    });

    it('marks cache breakpoints, keeping the last four, and caches automatically when asked', async () => {
      const { api, provider } = fakeProvider({ cache: { automatic: true, ttl: '1h' } });
      api.reply({ json: message([]) });
      const part = (text: string) => ({ type: 'text' as const, content: text, cacheBreakpoint: true });
      await provider.createExecutor()({
        messages: [{ role: 'system', content: [part('sys')] }, { role: 'user', content: [part('a'), part('b'), part('c'), part('d')] }],
      }, ctx, { model: model('claude-haiku-5-5') });
      const ttl = { type: 'ephemeral', ttl: '1h' };
      expect(api.last.cache_control).toEqual(ttl);
      expect(api.last.system[0].cache_control).toBeUndefined();
      expect(api.last.messages[0].content.map((b: any) => b.cache_control)).toEqual([undefined, ttl, ttl, ttl]);
    });

    it('puts later system messages in the conversation where the model takes them', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) }, { json: message([]) });
      const messages: Request['messages'] = [
        { role: 'system', content: 'First.' },
        { role: 'user', content: 'Hi' },
        { role: 'system', content: 'Be terse now.' },
      ];
      await provider.createExecutor()({ messages }, ctx, { model: model('claude-opus-5-5') });
      expect(api.last.system).toEqual([{ type: 'text', text: 'First.' }]);
      expect(api.last.messages[1]).toEqual({ role: 'system', content: [{ type: 'text', text: 'Be terse now.' }] });

      await provider.createExecutor()({ messages }, ctx, { model: model('claude-opus-4-7') });
      expect(api.last.system).toEqual([{ type: 'text', text: 'First.' }, { type: 'text', text: 'Be terse now.' }]);
      expect(api.last.messages).toHaveLength(1);
    });
  });

  describe('tools', () => {
    it('sends tools, maps parallel calls, and sends tool results back in one turn', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([
        { type: 'text', text: 'Checking.', citations: null },
        { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Paris' }, caller: { type: 'direct' } },
        { type: 'tool_use', id: 'toolu_2', name: 'get_time', input: { city: 'Paris' }, caller: { type: 'direct' } },
      ], { stop_reason: 'tool_use' }) });

      const response = await provider.createExecutor()({ ...hi, tools: [weather, time] }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.tools).toHaveLength(2);
      expect(api.last.tools[0]).toMatchObject({ name: 'get_weather', description: 'Weather for a city', input_schema: { type: 'object', properties: { city: { type: 'string' } } } });
      expect(api.last.tool_choice).toBeUndefined();
      expect(response.finishReason).toBe('tool_calls');
      expect(response.toolCalls).toEqual([
        { id: 'toolu_1', name: 'get_weather', arguments: '{"city":"Paris"}' },
        { id: 'toolu_2', name: 'get_time', arguments: '{"city":"Paris"}' },
      ]);

      api.reply({ json: message([{ type: 'text', text: 'Sunny, noon.', citations: null }]) });
      await provider.createExecutor()({
        tools: [weather, time],
        messages: [
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Checking.', toolCalls: response.toolCalls },
          { role: 'tool', toolCallId: 'toolu_1', content: 'Sunny' },
          { role: 'tool', toolCallId: 'toolu_2', content: 'boom', failure: 'tool' },
        ],
      }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.messages).toEqual([
        { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        { role: 'assistant', content: [
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Paris' } },
          { type: 'tool_use', id: 'toolu_2', name: 'get_time', input: { city: 'Paris' } },
        ] },
        { role: 'user', content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Sunny' }] },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'boom' }], is_error: true },
        ] },
      ]);
    });

    it('maps tool choice, and one call at a time', async () => {
      const { api, provider } = fakeProvider();
      const run = async (toolChoice: Request['toolChoice'], id = 'claude-haiku-5-5', toolsOneAtATime?: boolean) => {
        api.reply({ json: message([]) });
        await provider.createExecutor()({ ...hi, tools: [weather, time], toolChoice, toolsOneAtATime }, ctx, { model: model(id) });
        return api.last;
      };
      expect((await run('required')).tool_choice).toEqual({ type: 'any' });
      expect((await run({ tool: 'get_time' })).tool_choice).toEqual({ type: 'tool', name: 'get_time' });
      expect((await run('none')).tool_choice).toEqual({ type: 'none' });
      expect((await run('auto', 'claude-haiku-5-5', true)).tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
      const allowed = await run({ allowed: ['get_time'] });
      expect(allowed.tools.map((t: any) => t.name)).toEqual(['get_time']);

      // Models that reject forced tool use get only the tool to call
      const forced = await run({ tool: 'get_time' }, 'claude-opus-5-5');
      expect(forced.tool_choice).toBeUndefined();
      expect(forced.tools.map((t: any) => t.name)).toEqual(['get_time']);
      expect((await run('required', 'claude-sonnet-5-5')).tool_choice).toBeUndefined();
    });

    it('sends strict tools and defers tools behind tool search', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) });
      await provider.createExecutor()({ ...hi, tools: [{ ...weather, strict: true }, { ...time, defer: true }] }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.tools[0]).toMatchObject({ name: 'get_weather', strict: true, input_schema: { additionalProperties: false } });
      expect(api.last.tools[1]).toMatchObject({ name: 'get_time', defer_loading: true });
      expect(api.last.tools[2]).toEqual({ type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25' });
    });

    it('sends server tools for the model, with web citations and search counts', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([
        { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'x' }, caller: { type: 'direct' } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [], caller: { type: 'direct' } },
        { type: 'text', text: 'Intro. ', citations: null },
        { type: 'text', text: 'A fact.', citations: [{ type: 'web_search_result_location', url: 'https://ex.com/a', title: 'A', cited_text: 'fact', encrypted_index: 'e' }] },
      ], { usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null, output_tokens_details: null, server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 }, service_tier: 'standard', speed: 'standard', inference_geo: null } }) });

      const response = await provider.createExecutor()({ ...hi, hostedTools: [{ type: 'web_search', allowedDomains: ['ex.com'] }, { type: 'web_fetch' }, { type: 'code_interpreter' }] }, ctx, { model: model('claude-sonnet-5-5') });
      expect(api.last.tools).toEqual([
        { type: 'web_search_20260318', name: 'web_search', allowed_domains: ['ex.com'] },
        { type: 'web_fetch_20260318', name: 'web_fetch' },
        { type: 'code_execution_20260521', name: 'code_execution' },
      ]);
      expect(response.content).toBe('Intro. A fact.');
      expect(response.citations).toEqual([{ url: 'https://ex.com/a', title: 'A', start: 7, end: 14 }]);
      expect(response.usage!.tools).toEqual({ web_search: 2, web_fetch: 1 });
      expect(response.usage!.cost).toBeCloseTo((10 * 2 + 5 * 10) / 1e6 + 0.02, 10);

      api.reply({ json: message([]) });
      await provider.createExecutor()({ ...hi, hostedTools: [{ type: 'web_search' }] }, ctx, { model: model('claude-haiku-4-5') });
      expect(api.last.tools[0].type).toBe('web_search_20250305');
    });

    it('connects MCP servers with the beta, and refuses hosted tools Claude lacks', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) });
      await provider.createExecutor()({ ...hi, hostedTools: [{ type: 'mcp', label: 'docs', url: 'https://mcp.example.com', headers: { Authorization: 'Bearer tok' }, allowedTools: ['search'] }] }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.mcp_servers).toEqual([{ type: 'url', url: 'https://mcp.example.com', name: 'docs', authorization_token: 'tok' }]);
      expect(api.last.tools).toEqual([{ type: 'mcp_toolset', mcp_server_name: 'docs', default_config: { enabled: false }, configs: { search: { enabled: true } } }]);
      expect(api.sent[0].headers.get('anthropic-beta')).toBe('mcp-client-2025-11-20');

      await expect(provider.createExecutor()({ ...hi, hostedTools: [{ type: 'file_search', vectorStoreIds: ['v'] }] }, ctx, { model: model('claude-haiku-5-5') })).rejects.toThrow(/no hosted file_search/);
    });
  });

  describe('thinking', () => {
    const run = async (id: string, reason: Request['reason'], extra: Partial<Request> = {}) => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) });
      await provider.createExecutor()({ ...hi, reason, ...extra }, ctx, { model: model(id) });
      return api.last;
    };

    it('sends adaptive thinking with effort, clamped to what the model takes', async () => {
      expect(await run('claude-opus-5-5', { effort: 'high' })).toMatchObject({ thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' } });
      expect(await run('claude-opus-5-5', { effort: 'high', exclude: true })).toMatchObject({ thinking: { type: 'adaptive', display: 'omitted' } });
      expect((await run('claude-sonnet-4-6', { effort: 'xhigh' })).output_config).toEqual({ effort: 'high' });
      expect((await run('claude-opus-4-8', { effort: 'minimal' })).output_config).toEqual({ effort: 'low' });
      // No reason, no thinking settings: the model's defaults apply
      const plain = await run('claude-opus-5-5', undefined);
      expect(plain.thinking).toBeUndefined();
      expect(plain.output_config).toBeUndefined();
    });

    it('turns thinking off as each model allows', async () => {
      expect((await run('claude-sonnet-5-5', { effort: 'none' })).thinking).toEqual({ type: 'between_tools' });
      expect((await run('claude-haiku-5-5', { effort: 'none' })).thinking).toEqual({ type: 'disabled' });
      expect((await run('claude-opus-4-8', { effort: 'none' })).thinking).toEqual({ type: 'disabled' });
      // Opus 5.5 can't stop thinking: the lowest effort instead
      expect(await run('claude-opus-5-5', { effort: 'none' })).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'low' } });
    });

    it('sends a budget to older models, with room in max_tokens, and none on a forced tool', async () => {
      expect(await run('claude-haiku-4-5', { maxTokens: 4000 })).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 4000 }, max_tokens: 16000 });
      expect(await run('claude-sonnet-4-5', { effort: 'high' }, { maxTokens: 2000 })).toMatchObject({ thinking: { type: 'enabled', budget_tokens: 16384 }, max_tokens: 18384 });
      const forced = await run('claude-haiku-4-5', { effort: 'high' }, { tools: [weather], toolChoice: 'required' });
      expect(forced.thinking).toBeUndefined();
      expect(forced.tool_choice).toEqual({ type: 'any' });
    });

    it('returns signed thinking and replays it on the next turn', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([
        { type: 'thinking', thinking: 'Let me think.', signature: 'sig-1' },
        { type: 'redacted_thinking', data: 'enc-1' },
        { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Rome' }, caller: { type: 'direct' } },
      ], { stop_reason: 'tool_use' }) });
      const response = await provider.createExecutor()({ ...hi, tools: [weather], reason: { effort: 'low' } }, ctx, { model: model('claude-haiku-5-5') });
      expect(response.reasoning?.content).toBe('Let me think.');
      expect(response.reasoning?.provider).toBe('anthropic');

      api.reply({ json: message([]) });
      await provider.createExecutor()({
        tools: [weather],
        messages: [
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: '', toolCalls: response.toolCalls, reasoning: response.reasoning },
          { role: 'tool', toolCallId: 'toolu_1', content: 'Warm' },
        ],
      }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.messages[1].content).toEqual([
        { type: 'thinking', thinking: 'Let me think.', signature: 'sig-1' },
        { type: 'redacted_thinking', data: 'enc-1' },
        { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Rome' } },
      ]);
    });

    it('does not replay reasoning from another provider', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) });
      await provider.createExecutor()({
        messages: [
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello', reasoning: { provider: 'aws-bedrock', details: [{ type: 'reasoning.text', format: 'bedrock-converse-v1', text: 'x', signature: 's' }] } },
          { role: 'user', content: 'Again' },
        ],
      }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.messages[1].content).toEqual([{ type: 'text', text: 'Hello' }]);
    });
  });

  describe('structured output', () => {
    it('sends the schema as output_config.format and returns its JSON', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([{ type: 'text', text: '{"name":"Ada","age":36}', citations: null }]) });
      const response = await provider.createExecutor()({ ...hi, responseFormat: { type: a.object({ name: a.string(), age: a.number() }).bind(), strict: true } }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.output_config.format).toMatchObject({ type: 'json_schema', schema: { type: 'object', properties: { name: { type: 'string' }, age: { type: 'number' } }, additionalProperties: false } });
      expect(JSON.parse(response.content)).toEqual({ name: 'Ada', age: 36 });
    });

    it('asks for JSON in the system prompt when there is no schema', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: message([]) });
      await provider.createExecutor()({ ...hi, responseFormat: 'json' }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.output_config).toBeUndefined();
      expect(api.last.system[0].text).toMatch(/only a single valid JSON value/);
    });
  });

  describe('streaming', () => {
    it('streams text, thinking and tool calls, and assembles the response', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ sse: streamEvents([
        { start: { type: 'thinking', thinking: '', signature: '' }, deltas: [{ type: 'thinking_delta', thinking: 'Hmm, ' }, { type: 'thinking_delta', thinking: 'weather.' }, { type: 'signature_delta', signature: 'sig-9' }] },
        { start: { type: 'text', text: '', citations: null }, deltas: [{ type: 'text_delta', text: 'Let me ' }, { type: 'text_delta', text: 'check.' }] },
        { start: { type: 'tool_use', id: 'toolu_9', name: 'get_weather', input: {}, caller: { type: 'direct' } }, deltas: [{ type: 'input_json_delta', partial_json: '{"city":' }, { type: 'input_json_delta', partial_json: '"Oslo"}' }] },
      ], { stop_reason: 'tool_use', usage: { output_tokens: 42, output_tokens_details: { thinking_tokens: 12 } } }) });

      const { chunks, response } = await drain(provider.createStreamer()({ ...hi, tools: [weather] }, ctx, { model: model('claude-haiku-5-5') }));
      expect(api.last.stream).toBe(true);
      expect(api.last.max_tokens).toBe(64000);
      expect(chunks.filter(c => c.content).map(c => c.content)).toEqual(['Let me ', 'check.']);
      expect(chunks.some(c => c.toolCallNamed?.name === 'get_weather')).toBe(true);
      expect(chunks.filter(c => c.toolCallArguments).map(c => c.toolCallArguments!.arguments)).toEqual(['{"city":', '{"city":"Oslo"}']);
      expect(response.content).toBe('Let me check.');
      expect(response.toolCalls).toEqual([{ id: 'toolu_9', name: 'get_weather', arguments: '{"city":"Oslo"}' }]);
      expect(response.finishReason).toBe('tool_calls');
      expect(response.reasoning.content).toBe('Hmm, weather.');
      expect(response.reasoning.details).toEqual([expect.objectContaining({ text: 'Hmm, weather.', signature: 'sig-9', format: 'anthropic-messages-v1' })]);
      expect(response.usage).toMatchObject({ text: { input: 10, output: 30, cached: 4 }, reasoning: { output: 12 } });
      expect(response.usage.cost).toBeGreaterThan(0);
    });

    it('streams a long non-streaming request underneath', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ sse: streamEvents([{ start: { type: 'text', text: 'Long', citations: null } }]) });
      const response = await provider.createExecutor()({ ...hi, maxTokens: 100_000 }, ctx, { model: model('claude-haiku-5-5') });
      expect(api.last.stream).toBe(true);
      expect(response.content).toBe('Long');
    });

    it('reports an error event in the stream', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ sse: [streamEvents([])[0], { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }] });
      await expect(drain(provider.createStreamer()(hi, ctx, { model: model('claude-haiku-5-5') }))).rejects.toThrow(/Overloaded/);
    });

    it('continues a paused turn', async () => {
      const { api, provider } = fakeProvider();
      api.reply(
        { sse: streamEvents([{ start: { type: 'text', text: 'Part one. ', citations: null } }], { stop_reason: 'pause_turn' }) },
        { sse: streamEvents([{ start: { type: 'text', text: 'Part two.', citations: null } }]) },
      );
      const { response } = await drain(provider.createStreamer()(hi, ctx, { model: model('claude-haiku-5-5') }));
      expect(response.content).toBe('Part one. Part two.');
      expect(api.sent[1].body.messages[1]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'Part one. ', citations: null }] });
      expect(response.usage.text.output).toBe(40);
    });
  });

  it('continues a paused turn without streaming', async () => {
    const { api, provider } = fakeProvider();
    api.reply(
      { json: message([{ type: 'text', text: 'A', citations: null }], { stop_reason: 'pause_turn' }) },
      { json: message([{ type: 'text', text: 'B', citations: null }]) },
    );
    const response = await provider.createExecutor()(hi, ctx, { model: model('claude-haiku-5-5') });
    expect(response.content).toBe('AB');
    expect(api.sent).toHaveLength(2);
  });

  describe('errors and retries', () => {
    const error = (status: number, type: string, msg: string, headers: Record<string, string> = {}, code?: string) =>
      ({ status, headers, json: { type: 'error', error: { type, message: msg, ...(code ? { details: { error_code: code } } : {}) } } });

    it('retries 529 and 429, waiting what retry-after asks', async () => {
      const { api, provider } = fakeProvider();
      const retries: number[] = [];
      api.reply(error(529, 'overloaded_error', 'Overloaded'), error(429, 'rate_limit_error', 'Slow down', { 'retry-after': '0' }), { json: message([{ type: 'text', text: 'ok', citations: null }]) });
      const response = await provider.createExecutor({ retryEvents: { onRetry: (_, __, delay) => retries.push(delay) } } as any)(hi, ctx, { model: model('claude-haiku-5-5') });
      expect(response.content).toBe('ok');
      expect(api.sent).toHaveLength(3);
      expect(retries[1]).toBe(0);
    });

    it('gives up as a RateLimitError after the retries', async () => {
      const { api, provider } = fakeProvider({ retry: { maxRetries: 1, initialDelay: 1 } });
      api.reply(error(429, 'rate_limit_error', 'Slow down', { 'retry-after': '0' }), error(429, 'rate_limit_error', 'Slow down', { 'retry-after': '0' }));
      await expect(provider.createExecutor()(hi, ctx, { model: model('claude-haiku-5-5') })).rejects.toBeInstanceOf(RateLimitError);
      expect(api.sent).toHaveLength(2);
    });

    it('does not retry a spend limit, a bad request, or x-should-retry: false', async () => {
      const { api, provider } = fakeProvider();
      api.reply(error(429, 'rate_limit_error', 'Spend limit', {}, 'enforced_spend_limit_reached'));
      await expect(provider.createExecutor()(hi, ctx, { model: model('claude-haiku-5-5') })).rejects.toBeInstanceOf(ProviderQuotaError);
      api.reply(error(500, 'api_error', 'No', { 'x-should-retry': 'false' }));
      await expect(provider.createExecutor()(hi, ctx, { model: model('claude-haiku-5-5') })).rejects.toThrow(/No/);
      api.reply(error(401, 'authentication_error', 'invalid x-api-key'));
      await expect(provider.createExecutor()(hi, ctx, { model: model('claude-haiku-5-5') })).rejects.toBeInstanceOf(ProviderAuthError);
      expect(api.sent).toHaveLength(3);
    });

    it('ends an overflowing prompt as length, so the prompt can trim it', async () => {
      const { api, provider } = fakeProvider();
      api.reply(error(400, 'invalid_request_error', 'prompt is too long: 1200000 tokens > 1000000 maximum'));
      const response = await provider.createExecutor()(hi, ctx, { model: model('claude-haiku-5-5') });
      expect(response.finishReason).toBe('length');
      expect(response.usage!.text!.input).toBe(1000000);
      expect(new ContextWindowError('anthropic', 'x', 5).contextWindow).toBe(5);
    });

    it('reports a rejected schema as a schema rejection', async () => {
      const { api, provider } = fakeProvider();
      api.reply(error(400, 'invalid_request_error', "tools.0.custom.input_schema: JSON schema is invalid for 'get_weather'"));
      await expect(provider.createExecutor()({ ...hi, tools: [weather] }, ctx, { model: model('claude-haiku-5-5') })).rejects.toMatchObject({ name: 'SchemaRejectedError' });
    });

    it('stops when the signal aborts', async () => {
      const { api, provider } = fakeProvider();
      const controller = new AbortController();
      controller.abort();
      api.reply({ json: message([]) });
      await expect(provider.createExecutor()(hi, { ...ctx, signal: controller.signal }, { model: model('claude-haiku-5-5') })).rejects.toThrow();
      expect(api.sent).toHaveLength(0);
    });

    it('fails a stream the SDK ends quietly after an abort', async () => {
      const { api, provider } = fakeProvider();
      const controller = new AbortController();
      api.reply({ sse: streamEvents([{ start: { type: 'text', text: 'a', citations: null } }]) });
      const stream = provider.createStreamer()(hi, { ...ctx, signal: controller.signal }, { model: model('claude-haiku-5-5') });
      for (;;) {
        const next = await stream.next();
        if (next.done) throw new Error('finished');
        if (next.value.finishReason) break;
      }
      controller.abort();
      await expect(stream.next()).rejects.toThrow();
    });

    it('stops a stream when the signal aborts mid-way', async () => {
      const { api, provider } = fakeProvider();
      const controller = new AbortController();
      api.reply({ sse: streamEvents([{ start: { type: 'text', text: '', citations: null }, deltas: [{ type: 'text_delta', text: 'a' }, { type: 'text_delta', text: 'b' }] }]) });
      const stream = provider.createStreamer()(hi, { ...ctx, signal: controller.signal }, { model: model('claude-haiku-5-5') });
      await stream.next();
      controller.abort();
      await expect(drain(stream)).rejects.toThrow();
    });
  });

  describe('models', () => {
    it('lists the Models API from what it reports, with config.models data over it', async () => {
      const { api, provider } = fakeProvider({ models: catalog });
      const supported = (s: boolean) => ({ supported: s });
      const caps = (adaptive: boolean, disabled: boolean, between: boolean, enabled: boolean, efforts: boolean) => ({
        batch: supported(true), citations: supported(true), code_execution: supported(true), context_management: { supported: true },
        effort: { supported: efforts, low: supported(efforts), medium: supported(efforts), high: supported(efforts), xhigh: supported(efforts), max: supported(efforts) },
        image_input: supported(true), pdf_input: supported(true), server_tools: { supported: true, web_search: supported(true), code_execution: supported(true) },
        structured_outputs: supported(true), thinking: { supported: true, types: { adaptive: supported(adaptive), disabled: supported(disabled), between_tools: supported(between), enabled: supported(enabled) } },
      });
      api.reply({ json: { data: [
        { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-09-21T00:00:00Z', deprecated_at: null, lifecycle: 'active', line: 'opus', max_input_tokens: 1000000, max_tokens: 128000, retires_at: null, capabilities: caps(true, false, false, false, true) },
        { type: 'model', id: 'claude-sonnet-9', display_name: 'Claude Sonnet 9', created_at: '2027-01-01T00:00:00Z', deprecated_at: null, lifecycle: 'active', line: 'sonnet', max_input_tokens: 2000000, max_tokens: 256000, retires_at: null, capabilities: caps(true, false, true, false, true) },
      ], has_more: false, first_id: 'a', last_id: 'b' } });

      const models = await provider.listModels();
      expect(api.sent[0].url).toContain('/v1/models');
      const opus = models.find(m => m.id === 'claude-opus-5-5')!;
      expect(opus).toMatchObject({ provider: 'anthropic', name: 'Claude Opus 5.5', contextWindow: 1000000, maxOutputTokens: 128000, schema: { base: 'anthropic' }, pricing: { text: { input: 4, output: 20, cached: 0.2, cacheWrite: 5 } } });
      expect(opus.reasoningEfforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
      expect(opus.supportedParameters!.has('temperature')).toBe(false);
      expect([...opus.capabilities]).toEqual(expect.arrayContaining(['chat', 'tools', 'vision', 'files', 'structured', 'reasoning']));
      const unknown = models.find(m => m.id === 'claude-sonnet-9')!;
      // A model no data knows: what the API reports, the conservative defaults for the rest
      expect(unknown).toMatchObject({ contextWindow: 2000000, maxOutputTokens: 256000, schema: { base: 'anthropic' }, providerOptions: { anthropic: { thinking: 'adaptive', thinkingOff: 'between_tools' } } });
      expect(traitsOf(unknown)).toMatchObject({ ...ANTHROPIC_MODEL_DEFAULTS, thinkingOff: 'between_tools' });
      expect(unknown.pricing).toEqual({});
    });

    it('checks health with one model listing', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: { data: [], has_more: false } }, { status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'bad' } } });
      expect(await provider.checkHealth()).toBe(true);
      expect(await provider.checkHealth()).toBe(false);
    });

    it('has every current model in @aeye/models with prices and limits', () => {
      for (const info of catalog) {
        expect(info.pricing.text!.input).toBeGreaterThan(0);
        expect(info.pricing.text!.cached).toBeLessThan(info.pricing.text!.input!);
        expect(info.contextWindow).toBeGreaterThan(0);
      }
      expect(model('claude-haiku-4-5').name).toBe('Claude Haiku 4.5');
    });
  });

  describe('token counting', () => {
    it('counts with the same messages, system and tools as a request', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: { input_tokens: 123 } });
      const tokens = await provider.countTokens({ messages: [{ role: 'system', content: 'Sys' }, { role: 'user', content: 'Hi' }], tools: [weather] }, { metadata: { model: 'claude-haiku-5-5' } });
      expect(tokens).toBe(123);
      expect(api.sent[0].url).toContain('/v1/messages/count_tokens');
      expect(api.last).toMatchObject({ model: 'claude-haiku-5-5', system: [{ type: 'text', text: 'Sys' }], tools: [{ name: 'get_weather' }] });
      expect(api.last.max_tokens).toBeUndefined();
    });
  });

  describe('batches', () => {
    const batch = (status: string, counts: Record<string, number>) => ({ id: 'msgbatch_1', type: 'message_batch', processing_status: status, request_counts: { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0, ...counts }, archived_at: null, cancel_initiated_at: null, created_at: 'x', ended_at: null, expires_at: 'y', results_url: status === 'ended' ? 'https://api.anthropic.com/v1/messages/batches/msgbatch_1/results' : null });

    it('submits requests and reads results back in order, at batch prices', async () => {
      const { api, provider } = fakeProvider();
      api.reply({ json: batch('in_progress', { processing: 2 }) });
      const job = await provider.submitBatch!([{ ...hi, model: model('claude-haiku-5-5') }, { messages: [{ role: 'user', content: 'Bye' }] }], ctx);
      expect(api.sent[0].url).toContain('/v1/messages/batches');
      expect(api.last.requests.map((r: any) => [r.custom_id, r.params.messages[0].content[0].text])).toEqual([['0', 'Hi'], ['1', 'Bye']]);
      expect(job).toMatchObject({ id: 'msgbatch_1', provider: 'anthropic', model: 'claude-haiku-5-5', status: 'in_progress', counts: { total: 2, completed: 0, failed: 0 } });

      api.reply(
        { json: batch('ended', { succeeded: 1, errored: 1 }) },
        // The SDK reads the batch again for its results URL
        { json: batch('ended', { succeeded: 1, errored: 1 }) },
        { jsonl: [
          { custom_id: '1', result: { type: 'errored', error: { type: 'error', error: { type: 'invalid_request_error', message: 'bad' } } } },
          { custom_id: '0', result: { type: 'succeeded', message: message([{ type: 'text', text: 'Hello', citations: null }], { usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null, output_tokens_details: null, server_tool_use: null, service_tier: 'batch', speed: null, inference_geo: null } }) } },
        ] },
      );
      const done = await provider.getBatch!({ ...job, model: 'claude-haiku-5-5' }, { ...ctx, metadata: { model: model('claude-haiku-5-5') } });
      expect(done.status).toBe('completed');
      expect(done.results![0].response!.content).toBe('Hello');
      expect(done.results![0].response!.usage!.cost).toBeCloseTo((1000 * 0.1 + 1000 * 0.5) / 1e6 / 2, 12);
      expect(done.results![1].error).toBe('bad');
    });
  });

  describe('files', () => {
    it('uploads, lists and deletes files', async () => {
      const { api, provider } = fakeProvider();
      const meta = { id: 'file_abc12345678', type: 'file', filename: 'a.pdf', mime_type: 'application/pdf', size_bytes: 3, created_at: 'x' };
      api.reply({ json: meta }, { json: { data: [meta], has_more: false } }, { json: { id: meta.id, type: 'file_deleted' } });
      const uploaded = await provider.uploadFile(Buffer.from('%PDF'), { name: 'a.pdf', mimeType: 'application/pdf' });
      expect(uploaded.id).toBe(meta.id);
      expect(api.sent[0].url).toContain('/v1/files');
      expect((await provider.listFiles()).map(f => f.id)).toEqual([meta.id]);
      await provider.deleteFile(meta.id);
      expect(api.sent[2].method).toBe('DELETE');
    });
  });

  it('analyzes images as a chat request on the analysis model', async () => {
    const { api, provider } = fakeProvider();
    api.reply({ json: message([{ type: 'text', text: 'A cat', citations: null }]) });
    const response = await provider.analyzeImage!({ prompt: 'What is it?', images: ['https://example.com/cat.png'] }, ctx);
    expect(response.content).toBe('A cat');
    expect(api.last.model).toBe('claude-sonnet-5-5');
    expect(api.last.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'url', url: 'https://example.com/cat.png' } });
  });
});
