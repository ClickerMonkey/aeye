# Cost Tracking

@aeye provides built-in cost estimation, tracking, and budget enforcement across all AI operations.

## Usage in Responses

Every response includes token usage and cost:

```typescript
const response = await ai.chat.get({
  messages: [{ role: 'user', content: 'Hello' }],
});

console.log(response.usage?.text?.input);   // input tokens (not read from or written to the cache)
console.log(response.usage?.text?.output);  // output tokens
console.log(response.usage?.text?.cached);  // input tokens read from the prompt cache
console.log(response.usage?.cost);          // total cost in dollars
```

Each token is counted once, in the category it is billed at: a prompt's tokens are `input + cached + cacheWrite` (+ `cacheWriteLong`), so `input` alone is only the part that neither read from nor wrote to the prompt cache. `getInputTokens(usage)` adds them back up.

## Usage Structure

The `Usage` type covers all modalities:

```typescript
interface Usage {
  text?: {
    input?: number;          // prompt tokens neither read from nor written to the cache
    output?: number;         // output tokens (without reasoning)
    cached?: number;         // prompt tokens read from the cache
    cacheWrite?: number;     // prompt tokens written to the cache, where billed
    cacheWriteLong?: number; // written to a longer-lived cache tier (OpenAI's 12-hour)
  };
  audio?: {
    input?: number;    // audio input tokens
    output?: number;   // audio output tokens
    seconds?: number;  // audio duration
  };
  image?: {
    input?: number;
    tokens?: number;   // output image tokens, where billed per token
    output?: { quality: string; size: { width: number; height: number }; count: number }[];
  };
  reasoning?: {
    input?: number;    // reasoning input tokens
    output?: number;   // reasoning output tokens
    cached?: number;
  };
  embeddings?: {
    count?: number;    // number of embeddings
    tokens?: number;   // total tokens
    images?: number;   // images embedded
  };
  tools?: Partial<Record<HostedToolType, number>>; // hosted tool calls, by type
  cost?: number;       // total cost in dollars
}
```

## Model Pricing

Models declare their pricing per million tokens:

```typescript
interface ModelPricing {
  text?: {
    input?: number;          // $/M input tokens
    output?: number;         // $/M output tokens
    cached?: number;         // $/M cache reads (usually cheaper)
    cacheWrite?: number;     // $/M cache writes, where billed separately
    cacheWriteLong?: number; // $/M writes to a longer-lived cache tier
  };
  audio?: {
    input?: number;
    output?: number;
    perSecond?: number;
  };
  image?: {
    input?: number;
    tokens?: number;   // $/M output image tokens
    output?: Array<{ quality: string; sizes: Array<{ width: number; height: number; cost: number }> }>;
  };
  reasoning?: {
    input?: number;
    output?: number;
    cached?: number;
  };
  embeddings?: { cost?: number; perImage?: number };
  tools?: Partial<Record<HostedToolType, number>>; // $ per hosted tool call
  perRequest?: number; // fixed cost per request
}
```

Unpriced cache reads and writes cost what input does, and unpriced reasoning bills as output.

## Cost Estimation

Before each request, @aeye estimates cost using token counts and model pricing:

```typescript
// Estimate tokens for a message
const usage = ai.estimateMessageUsage(message);

// Estimate tokens for a full request
const usage = ai.estimateRequestUsage(request);

// Calculate cost for usage
const cost = ai.calculateCost(model, usage);
```

An estimate is never $0 on a model that isn't free: when a paid model's estimate comes to $0 (its prices miss what the call bills), or the model lists no prices at all, the call is estimated at `fallbackEstimate` (default $0.01, `DEFAULT_FALLBACK_ESTIMATE`) so a budget in `beforeRequest` can still hold and refuse it. A warning is logged once per model and request kind. What the estimates count:

- **Chat**: the messages plus the tool definitions and the response schema; with a `cacheKey`, the part the last request with that key sent is priced as a cache read and the rest as a cache write (without a key the whole prompt is priced at the higher rate); the answer at 1,024 tokens (`CHAT_OUTPUT_ESTIMATE`) or `maxTokens`.
- **Rerank**: the query read with every document, plus the per-request price once per 100 documents (Cohere's search unit).
- **Decisions**: the input plus `DECISION_PROMPT_OVERHEAD` (300 tokens) for the template a decision model wraps it in.
- **Embeddings**: a response that reports neither tokens nor cost (Gemini, some Bedrock models) is priced from the estimated tokens.

## Budget Enforcement with Hooks

Use the `beforeRequest` hook to enforce budgets:

```typescript
interface AppContext {
  user: { budgetRemaining: number; totalSpent: number };
}

const ai = AI.with<AppContext>()
  .providers({ openai })
  .create()
  .withHooks({
    beforeRequest: async (ctx, request, selected, estimatedUsage, estimatedCost) => {
      if (estimatedCost > ctx.user.budgetRemaining) {
        throw new Error(
          `Request cancelled: $${estimatedCost.toFixed(4)} exceeds ` +
          `budget $${ctx.user.budgetRemaining.toFixed(4)}`
        );
      }
    },
    afterRequest: async (ctx, request, response, complete, selected, usage, cost) => {
      ctx.user.budgetRemaining -= cost;
      ctx.user.totalSpent += cost;
    },
  });
```

## Accumulated Usage

For streaming responses, usage accumulates across chunks:

```typescript
import { accumulateUsage, getInputTokens, getOutputTokens } from '@aeye/core';

const totalUsage: Usage = {};

for await (const chunk of ai.chat.stream({ messages })) {
  if (chunk.usage) {
    accumulateUsage(totalUsage, chunk.usage);
  }
}

console.log('Total input:', getInputTokens(totalUsage));
console.log('Total output:', getOutputTokens(totalUsage));
```

## Library Statistics

Track aggregate cost across all requests:

```typescript
const stats = ai.stats();

console.log(stats.totalRequests);
console.log(stats.successfulRequests);
console.log(stats.averageCost);
console.log(stats.averageLatency);
```

## Token Estimation Configuration

Customize how tokens are estimated from content:

```typescript
const ai = AI.with()
  .providers({ openai })
  .create({
    tokens: {
      textDivisor: 4,          // chars per token for text
      textBase64Divisor: 3,    // chars per token for base64 text
      textFallback: 1000,      // fallback token count
      imageDivisor: 1125,      // bytes per token for images
      imageBase64Divisor: 1500,
      imageFallback: 1360,
      audioDivisor: 3,
      audioBase64Divisor: 4,
      audioFallback: 200,      // per minute
      // also file*, video* and *Max (a cap per part)
    },
    defaultCostPerMillionTokens: 5.0, // fallback pricing
    fallbackEstimate: 0.01,           // estimate for a paid model whose estimate came to $0
  });
```
