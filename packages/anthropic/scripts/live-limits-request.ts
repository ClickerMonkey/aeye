/**
 * Whether Anthropic's grammar size limit is per schema or per request: n
 * strict tools of 10 required strings each (and with a strict output beside
 * them), found by binary search. Requests generate one token.
 *
 *   npx tsx scripts/live-limits-request.ts [model]
 */

import Anthropic from '@anthropic-ai/sdk';
import { charge, client, describeError, spend } from './live-matrix';

const model = process.argv[2] ?? 'claude-haiku-5-5';
const str = { type: 'string' };
const tenStrings = () => ({ type: 'object', properties: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, str])), required: Array.from({ length: 10 }, (_, i) => `p${i}`), additionalProperties: false });

async function ok(tools: number, output: boolean): Promise<true | string> {
  const body = {
    model, max_tokens: 1, messages: [{ role: 'user', content: 'Reply with OK.' }],
    tools: Array.from({ length: tools }, (_, i) => ({ name: `t${i}`, description: 'A tool.', input_schema: tenStrings(), strict: true })),
    ...(output ? { output_config: { format: { type: 'json_schema', schema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`o${i}`, str])), required: Array.from({ length: 60 }, (_, i) => `o${i}`), additionalProperties: false } } } } : {}),
  };
  try {
    const message = await client.messages.create(body as unknown as Anthropic.Messages.MessageCreateParamsNonStreaming);
    charge(model, message.usage);
    return true;
  } catch (e) {
    return describeError(e).error;
  }
}

for (const output of [false, true]) {
  let lo = 1, hi = 20, best = 0, error: string | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = await ok(mid, output);
    if (r === true) { best = mid; lo = mid + 1; } else { error = r; hi = mid - 1; }
  }
  console.log(model, output ? 'tools + a 60-property output' : 'tools alone', `most strict tools of 10 properties: ${best}`, error ?? '');
}
console.log(`spent $${spend.total.toFixed(4)}`);
