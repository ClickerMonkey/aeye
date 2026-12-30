/**
 * Each image model says how an edit's mask reaches it: by provider, and for Replicate by whether the model's
 * transformer passes the mask on.
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import type { ModelInfo } from '@aeye/ai';
import { fillImageMasks, maskedTransformers } from './masks.js';

const model = (id: string, capabilities: string[] = ['image'], extra: Partial<ModelInfo> = {}): ModelInfo => ({
  id, provider: 'x', name: id, capabilities: new Set(capabilities), tier: 'efficient', pricing: {}, contextWindow: 0, ...extra,
}) as ModelInfo;

describe('image masks', () => {
  it('says what each provider does with a mask, on image models only', () => {
    assert.equal(fillImageMasks('openai', [model('gpt-image-2')])[0].imageMask, 'real');
    assert.equal(fillImageMasks('google', [model('gemini-9-image')])[0].imageMask, 'described');
    assert.equal(fillImageMasks('openrouter', [model('google/gemini-9-image')])[0].imageMask, 'dropped');
    assert.equal(fillImageMasks('aws', [model('stability.sd3')])[0].imageMask, 'dropped');
    assert.equal(fillImageMasks('openai', [model('gpt-9', ['chat'])])[0].imageMask, undefined);
    assert.equal(fillImageMasks('anthropic', [model('claude')])[0].imageMask, undefined);
  });

  it('keeps what an override says', () => {
    assert.equal(fillImageMasks('openrouter', [model('a/b', ['image'], { imageMask: 'real' })])[0].imageMask, 'real');
  });

  it('gives Replicate models a real mask only when their transformer passes it on', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'masks-'));
    try {
      await fs.writeFile(path.join(dir, 'acme-fill.ts'), 'export default {\n  "acme/fill": (() => {\n    return { imageEdit: { convertRequest: async (request) => ({ mask: request.mask }) } };\n  })(),\n}\n');
      await fs.writeFile(path.join(dir, 'acme-paint.ts'), 'export default {\n  "acme/paint": (() => {\n    return { imageEdit: { convertRequest: async (request) => ({ image: request.image }) } };\n  })(),\n}\n');
      const masked = await maskedTransformers(dir);
      assert.deepEqual([...masked], ['acme/fill']);
      const [fill, paint] = fillImageMasks('replicate', [model('acme/fill'), model('acme/paint')], masked);
      assert.deepEqual([fill.imageMask, paint.imageMask], ['real', 'dropped']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('reads no transformers from a folder that is not there', async () => {
    assert.equal((await maskedTransformers(path.join(os.tmpdir(), 'no-such-masks-folder'))).size, 0);
  });
});
