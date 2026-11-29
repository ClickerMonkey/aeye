/**
 * Prints the Models API as the account sees it, one line a model, beside
 * what @aeye/models knows about it. Needs OPENAI_API_KEY.
 *
 *   npx tsx scripts/list-models.ts [--json]
 */
import OpenAI from 'openai';
import { openaiModels } from '../../models/src/models/openai';

const client = new OpenAI();
const all: OpenAI.Model[] = [];
for await (const model of client.models.list()) all.push(model);
all.sort((a, b) => a.id.localeCompare(b.id));
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(all, null, 1));
} else {
  for (const m of all) {
    const info = openaiModels.find(x => x.id === m.id);
    console.log([m.id.padEnd(40), m.owned_by.padEnd(16), new Date(m.created * 1000).toISOString().slice(0, 10), info ? [...info.capabilities].join(',') : '(not in @aeye/models)'].join(' '));
  }
  console.log(`${all.length} models; in @aeye/models but not listed: ${openaiModels.filter(x => !all.some(m => m.id === x.id)).map(x => x.id).join(', ') || 'none'}`);
}
