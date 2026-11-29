/**
 * Prints the Models API as the account sees it (every lifecycle), one line a model.
 *
 *   npx tsx scripts/list-models.ts [--json]
 */
import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic();
const all: Anthropic.Models.ModelInfo[] = [];
for await (const model of client.models.list({ limit: 1000, lifecycle: ['active', 'deprecated', 'retired'] })) {
  all.push(model);
}
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(all, null, 1));
} else {
  for (const m of all) {
    const c = m.capabilities;
    const t = (c?.thinking?.types ?? {}) as unknown as Record<string, { supported?: boolean }>;
    const e = (c?.effort ?? {}) as unknown as Record<string, { supported?: boolean } | null>;
    console.log([
      m.id.padEnd(30), m.lifecycle.padEnd(10), m.max_input_tokens, m.max_tokens,
      'think:' + ['adaptive', 'enabled', 'disabled', 'between_tools'].filter(k => t[k]?.supported).join('/'),
      'effort:' + ['low', 'medium', 'high', 'xhigh', 'max'].filter(k => e[k]?.supported).join('/'),
      'so:' + c?.structured_outputs?.supported, 'img:' + c?.image_input?.supported, 'pdf:' + c?.pdf_input?.supported,
      'ce:' + c?.code_execution?.supported, 'ws:' + c?.server_tools?.web_search?.supported, m.retires_at ?? '',
    ].join(' '));
  }
}
