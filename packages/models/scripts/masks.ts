/**
 * How an image edit's mask reaches each image model (`ModelInfo.imageMask`),
 * from what each provider package does with `ImageEditRequest.mask`:
 *
 * - `@aeye/openai` sends it as the edit's mask: `real`;
 * - `@aeye/google` describes it in words and sends it as a picture after the
 *   one to edit: `described`;
 * - `@aeye/openrouter` sends only the picture and its references: `dropped`;
 * - `@aeye/aws` has no image edits: `dropped`;
 * - `@aeye/replicate` sends whatever the model's transformer puts in the
 *   prediction's input: `real` for a transformer whose edit passes
 *   `request.mask` (the fill and inpainting models), `dropped` for the rest.
 *
 * Only blanks are filled (an override that says otherwise stays), and only on
 * image models.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import type { ModelImageMask, ModelInfo } from '@aeye/ai';

/** What each provider does with a mask, for every image model it serves (Replicate's go by transformer). */
export const PROVIDER_MASKS: Readonly<Record<string, ModelImageMask>> = {
  openai: 'real',
  google: 'described',
  openrouter: 'dropped',
  aws: 'dropped',
  replicate: 'dropped',
};

/**
 * The Replicate models whose transformer passes the edit's mask to the model:
 * every transformer file under `dir` whose source reads `request.mask`, by
 * the model ids it is keyed by. A folder that can't be read gives none.
 */
export async function maskedTransformers(dir: string): Promise<Set<string>> {
  const masked = new Set<string>();
  let files: string[];
  try {
    files = (await fs.readdir(dir)).filter(file => file.endsWith('.ts') && file !== 'index.ts');
  } catch {
    return masked;
  }
  for (const file of files) {
    const source = await fs.readFile(path.join(dir, file), 'utf-8');
    if (!/\brequest\.mask\b/.test(source)) continue;
    for (const [, id] of source.matchAll(/^\s*"([^"\s]+\/[^"\s]+)":\s*\(\(\)\s*=>/gm)) masked.add(id!);
  }
  return masked;
}

/** The models with `imageMask` filled on image models where it's blank. */
export function fillImageMasks(provider: string, models: readonly ModelInfo[], masked: ReadonlySet<string> = new Set()): ModelInfo[] {
  const use = PROVIDER_MASKS[provider];
  if (!use) return [...models];
  return models.map(model => {
    if (model.imageMask || !model.capabilities.has('image')) return model;
    return { ...model, imageMask: provider === 'replicate' && masked.has(model.id) ? 'real' : use };
  });
}
