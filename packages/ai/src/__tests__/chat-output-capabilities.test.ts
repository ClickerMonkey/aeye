/**
 * Model selection follows the output's schema delivery: structured output
 * needs `structured`, JSON mode needs `json`, and a schema in the prompt
 * needs neither.
 */

import { a } from '@aeye/schema';
import type { Request, SchemaDelivery } from '@aeye/core';
import { AI } from '../ai.js';
import { ChatAPI } from '../apis/chat.js';
import type { AIBaseTypes, ModelCapability } from '../types.js';

class Capabilities<T extends AIBaseTypes> extends ChatAPI<T> {
  of(request: Request) {
    return this.getRequiredCapabilities([], request, false);
  }
}

const capabilities = new Capabilities(AI.with().providers({}).create({}));

function request(schemaDelivery: SchemaDelivery): Request {
  return { messages: [], responseFormat: { type: a.object({ value: a.number() }).bind(), strict: 1, schemaDelivery } };
}

describe('chat output capabilities', () => {
  it.each<[SchemaDelivery, ModelCapability]>([
    ['structured', 'structured'],
    ['auto', 'structured'],
    ['json', 'json'],
  ])("a '%s' schema needs %s", (delivery, capability) => {
    expect(capabilities.of(request(delivery))).toContain(capability);
  });

  it('a schema in the prompt needs neither', () => {
    const needed = capabilities.of(request('prompt'));
    expect(needed).not.toContain('structured');
    expect(needed).not.toContain('json');
  });
});
