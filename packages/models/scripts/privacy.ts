/**
 * `npm run models:privacy`: refresh each OpenRouter model's `privacy` (and
 * its `zdr` capability) in `scraped/openrouter.json` from OpenRouter's
 * zero-data-retention endpoint list (`/endpoints/zdr`), without rescraping
 * anything else. Then `npm run models:merge` regenerates the catalog. A full
 * `npm run models:refresh` reads the same list.
 *
 * The other providers' privacy is documented, not reported by an API: it is
 * in their overrides (docs/plans/zdr-2026-11-30.md).
 */

import { fetchZDREndpoints, openRouterPrivacy, zdrIndex } from '@aeye/openrouter';
import { readScraped, writeScraped } from './scraped.js';

const endpoints = await fetchZDREndpoints(process.env.OPENROUTER_API_KEY);
if (!endpoints.length) {
  throw new Error('OpenRouter returned no zero-data-retention endpoints; nothing changed');
}
const index = zdrIndex(endpoints);
const models = await readScraped('openrouter');
if (!models) {
  throw new Error('No scraped/openrouter.json: run npm run models:refresh first');
}
let zdr = 0;
for (const model of models) {
  model.privacy = openRouterPrivacy(model.id, index);
  if (model.privacy?.zdr) {
    model.capabilities.add('zdr');
    zdr++;
  } else {
    model.capabilities.delete('zdr');
  }
}
console.log(`✓ ${endpoints.length} ZDR endpoints: ${zdr} of ${models.length} OpenRouter models can be called with zero data retention`);
await writeScraped('openrouter', models, { carry: false });
