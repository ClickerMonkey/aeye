/**
 * The old curated strict-mode table, now empty.
 *
 * Strict support is data on the models themselves: every model in
 * `@aeye/models` carries its `schema` rules (the dialect, with its own
 * limits) and the `'toolsStrict'` capability where it takes strict tools,
 * merged from `overrides/<provider>.ts` by `npm run models:merge`. Splatting
 * this into `modelOverrides` still works, and does nothing.
 *
 * @deprecated The data is on the models now (`ModelInfo.schema`,
 * `'toolsStrict'`); drop `strictSupport` from `modelOverrides`.
 */

import type { ModelOverride } from '@aeye/ai';

/** @deprecated The data is on the models now (`ModelInfo.schema`, `'toolsStrict'`). */
export const strictSupport: ModelOverride[] = [];
