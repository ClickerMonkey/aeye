import { MODEL_CAPABILITIES, isModelCapability, type ModelCapability } from '../types';

describe('MODEL_CAPABILITIES', () => {
  it('lists every capability once', () => {
    expect(new Set(MODEL_CAPABILITIES).size).toBe(MODEL_CAPABILITIES.length);
    expect(MODEL_CAPABILITIES).toContain<ModelCapability>('chat');
    expect(MODEL_CAPABILITIES).toContain<ModelCapability>('toolsStrict');
    expect(Object.isFrozen(MODEL_CAPABILITIES)).toBe(true);
  });

  it('isModelCapability tells capability names from other strings', () => {
    for (const c of MODEL_CAPABILITIES) {expect(isModelCapability(c)).toBe(true);}
    expect(isModelCapability('teleport')).toBe(false);
    expect(isModelCapability('toString')).toBe(false);
  });
});
