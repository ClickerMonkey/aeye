/**
 * OpenAI overrides, merged over `scraped/openai.json` by
 * `npm run models:merge` (see overrides/types.ts for the layers).
 *
 * - `defaults`: every OpenAI model writes its schemas in OpenAI's dialect.
 *   Whether they go strict follows the `toolsStrict` / `structured`
 *   capabilities, so legacy models stay non-strict.
 * - `rules`: strict tools ('toolsStrict'), which OpenAI's model pages don't
 *   list per model, by model line as the Structured Outputs guide states it
 *   (gpt-4o, gpt-4.1, gpt-5 and later, the o-series, gpt-realtime):
 *   https://developers.openai.com/api/docs/guides/structured-outputs. Each
 *   new snapshot of a line (gpt-6.2, o5-mini, …) gets it without an edit
 *   (docs/plans/model-driven-2026-11-29.md § Pattern rules).
 * - `measured`: written by `npm run models:measured -- openai` from the live
 *   matrix's results (`packages/openai/live/*.json`, `npm run live:matrix -w
 *   @aeye/openai`): per model, the parameters, efforts, tiers, API routing,
 *   capabilities and media options it was seen to take or refuse, and its
 *   strict schema limits (docs/plans/openai-measured-2026-11.md).
 */

import type { ProviderOverrides } from './types.js';

const strictTools = { capabilities: { add: ['toolsStrict' as const] } };

/** A token-billed transcription model's prices per 1M tokens: text prompt, transcript (text output) and audio input. */
const transcribePricing = (input: number, output: number, audio: number) => ({ text: { input, output }, audio: { input: audio, output: 0 } });

export const overrides: ProviderOverrides = {
  provider: 'openai',
  defaults: {
    schema: { base: 'openai' },
    // Zero data retention is OpenAI's per-organization (or project) arrangement, granted on approval; the API's
    // endpoints are ZDR-eligible but stored and stateful features (developers.openai.com/api/docs/guides/your-data,
    // read 2026-11-30). @aeye/openai refuses a ZDR call without `privacy.zdrAccount` and sends `store: false`.
    privacy: { zdr: true, zdrBy: 'account' },
    capabilities: { add: ['zdr' as const] },
    // Every OpenAI model reads text with OpenAI's tokenizers (o200k, cl100k); the scrape doesn't say
    tokenizer: 'GPT',
  },
  rules: [
    {
      match: '^(chatgpt-image|dall-e|gpt-image-(?!(2|1\\.5|1-mini)(-\\d{4}-\\d{2}-\\d{2})?$))',
      why: 'Image models: only gpt-image-2, gpt-image-1.5 and gpt-image-1-mini (and their snapshots) are ZDR-eligible (your-data guide, 2026-11-30)',
      over: true,
      set: { privacy: { zdr: false, reason: 'OpenAI lists only gpt-image-2, gpt-image-1.5 and gpt-image-1-mini as image models eligible for zero data retention' }, capabilities: { remove: ['zdr' as const] } },
    },
    // Not gpt-4o-transcribe / gpt-4o-mini-tts: speech models take no tools
    { match: '^gpt-4o(?!.*(transcribe|tts))(\\b|[-_])', why: 'gpt-4o and its snapshots take strict tools', set: strictTools },
    { match: '^gpt-4\\.1(\\b|[-_])', why: 'gpt-4.1 and its snapshots take strict tools', set: strictTools },
    { match: '^(gpt-([5-9]|\\d{2,})(\\b|[-_.])|chat-latest$)', why: 'gpt-5 and later (and chat-latest) take strict tools', set: strictTools },
    { match: '^o[1-9](-mini|-preview|-pro)?(\\b|[-_])', why: 'the o-series takes strict tools', set: strictTools },
    { match: '^gpt-realtime', why: 'gpt-realtime takes strict function calling', set: strictTools },
  ],

  // Embedding sizes (https://developers.openai.com/api/docs/guides/embeddings "Embedding models"; the v3 models
  // take `dimensions` up to their native size). They are trained without task prefixes.
  models: {
    'text-embedding-3-small': { embedding: { dimensions: 1536, dimensionRange: { min: 1, max: 1536 } } },
    'text-embedding-3-large': { embedding: { dimensions: 3072, dimensionRange: { min: 1, max: 3072 } } },
    'text-embedding-ada-002': { embedding: { dimensions: 1536 } },

    // Live transcription (`transcribeLive`): the models a Realtime transcription session takes
    // (`audio.input.transcription.model`), https://developers.openai.com/api/reference/resources/realtime/client-events
    // and https://developers.openai.com/api/docs/guides/realtime-transcription (read 2026-11-30). gpt-live-transcribe
    // and gpt-realtime-whisper transcribe as the audio arrives and refuse server VAD (the client commits); the others
    // send each stretch of speech's text after its pause. gpt-transcribe is for committed turns only, so it stays a
    // file model (its text streams, `transcribeStream`). Prices per minute from developers.openai.com/api/docs/pricing.
    'gpt-live-transcribe': {
      name: 'GPT Live Transcribe',
      capabilities: { add: ['hearing'] },
      supportedParameters: { add: ['transcribeLive', 'transcribePrompt'] },
      pricing: { audio: { perSecond: 0.017 / 60 } },
      providerOptions: { openai: { liveTurns: 'client' } },
    },
    'gpt-realtime-whisper': {
      capabilities: { add: ['hearing'], remove: ['toolsStrict'] },
      supportedParameters: { add: ['transcribeLive', 'transcribePrompt'] },
      pricing: { audio: { perSecond: 0.017 / 60 } },
      providerOptions: { openai: { liveTurns: 'client' } },
    },
    // Token-billed transcription: the model pages price the prompt and the transcript as TEXT tokens and the audio as
    // AUDIO input (gpt-4o-transcribe: text $2.50 in / $10.00 out, audio $6.00 in; mini: $1.25 / $5.00, audio $3.00;
    // developers.openai.com/api/docs/models, read 2026-12-01). The scrape put the text prices under audio, so the
    // transcript (reported as text output) priced at $0; `audio.output` is 0 since none of them makes audio.
    'gpt-4o-transcribe': { supportedParameters: { add: ['transcribeLive'] }, providerOptions: { openai: { liveTurns: 'vad' } }, pricing: transcribePricing(2.5, 10, 6) },
    'gpt-4o-transcribe-diarize': { pricing: transcribePricing(2.5, 10, 6) },
    'gpt-4o-mini-transcribe': { supportedParameters: { add: ['transcribeLive'] }, providerOptions: { openai: { liveTurns: 'vad' } }, pricing: transcribePricing(1.25, 5, 3) },
    'gpt-4o-mini-transcribe-2025-03-20': { pricing: transcribePricing(1.25, 5, 3) },
    'gpt-4o-mini-transcribe-2025-12-15': { supportedParameters: { add: ['transcribeLive'] }, providerOptions: { openai: { liveTurns: 'vad' } }, pricing: transcribePricing(1.25, 5, 3) },

    // 12-hour cache writes (Responses `prompt_cache_ttl: '12h'`): 2.5x input, against 1.25x for the 30-minute default
    // (`cacheWrite`). The pricing page's "12h write" column, developers.openai.com/api/docs/pricing (read 2026-12-01).
    'gpt-6-astra': { pricing: { text: { cacheWriteLong: 25 } } },
    'gpt-6-luna': { pricing: { text: { cacheWriteLong: 0.25 } } },
    'gpt-6-sol': { pricing: { text: { cacheWriteLong: 5 } } },
    'gpt-6.1-sol': { pricing: { text: { cacheWriteLong: 5 } } },
    'gpt-6.1-terra': { pricing: { text: { cacheWriteLong: 2.5 } } },
    'gpt-6.2-astra': { pricing: { text: { cacheWriteLong: 20 } } },
    'gpt-6.2-sol': { pricing: { text: { cacheWriteLong: 5 } } },
    'whisper-1': { supportedParameters: { add: ['transcribeLive'] }, providerOptions: { openai: { liveTurns: 'vad' } } },
  },

  // <measured> written by `npm run models:measured -- openai` from packages/openai/live (params.json, media.json, limits.json; 2026-11-29); don't edit by hand
  measured: {
    "chat-latest": {
      reasoningEfforts: [
        "medium"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          responsesRefuses: [
            "verbosity"
          ],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "chatgpt-image-latest": {
      providerOptions: {
        openai: {
          transparentBackground: true,
          inputFidelity: true,
          partialImages: true
        }
      }
    },
    "gpt-4.1": {
      maxOutputTokens: 32768,
      supportedParameters: {
        add: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "reason",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "reasoning",
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: false,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [],
          reasoningSummaries: []
        }
      }
    },
    "gpt-4.1-mini": {
      maxOutputTokens: 32768,
      supportedParameters: {
        add: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "reason",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "reasoning",
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: false,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [],
          reasoningSummaries: []
        }
      }
    },
    "gpt-4o": {
      maxOutputTokens: 16384,
      supportedParameters: {
        add: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "reason",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "reasoning",
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: false,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [],
          reasoningSummaries: []
        }
      }
    },
    "gpt-4o-mini": {
      maxOutputTokens: 16384,
      supportedParameters: {
        add: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "reason",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "reasoning",
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: false,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [],
          reasoningSummaries: []
        }
      },
      schema: {
        tools: {
          limits: {
            properties: 5000,
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        output: {
          limits: {
            properties: 5000,
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        limits: {
          tools: 128
        }
      }
    },
    "gpt-4o-mini-transcribe": {
      supportedParameters: {
        add: [
          "transcribePrompt",
          "transcribeStream"
        ]
      },
      providerOptions: {
        openai: {
          transcriptionFormats: [
            "json",
            "text"
          ],
          transcriptionChunking: true
        }
      }
    },
    "gpt-4o-mini-tts": {
      supportedParameters: {
        add: [
          "speechInstructions"
        ]
      }
    },
    "gpt-4o-transcribe": {
      supportedParameters: {
        add: [
          "transcribePrompt",
          "transcribeStream"
        ]
      },
      providerOptions: {
        openai: {
          transcriptionFormats: [
            "json",
            "text"
          ],
          transcriptionChunking: true
        }
      }
    },
    "gpt-4o-transcribe-diarize": {
      supportedParameters: {
        add: [
          "transcribeStream"
        ],
        remove: [
          "transcribePrompt"
        ]
      },
      providerOptions: {
        openai: {
          transcriptionFormats: [
            "json",
            "text",
            "diarized_json"
          ],
          transcriptionChunking: true
        }
      }
    },
    "gpt-5": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: true,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5-mini": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: true,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5-nano": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: true,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5-pro": {
      reasoningEfforts: [
        "high"
      ],
      supportedParameters: {
        add: [
          "reason",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "tools",
          "toolsStrict",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: true,
          defaultEffort: "high",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.1": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "none",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: true,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.2": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "none",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: true,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.2-pro": {
      reasoningEfforts: [
        "medium",
        "high",
        "xhigh"
      ],
      supportedParameters: {
        add: [
          "reason",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "tools",
          "toolsStrict",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: true,
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.3-codex": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "logProbabilities",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "frequencyPenalty",
          "presencePenalty",
          "logitBias",
          "seed",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "tools",
          "toolsStrict",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: true,
          defaultEffort: "none",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          cacheBreakpoints: false,
          toolSearch: true,
          customTools: true,
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.4": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "none",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.4-mini": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "none",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.4-nano": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "none",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      },
      schema: {
        tools: {
          limits: {
            properties: 5000,
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        output: {
          limits: {
            properties: 5000,
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        limits: {
          tools: 128
        }
      }
    },
    "gpt-5.4-pro": {
      reasoningEfforts: [
        "medium",
        "high",
        "xhigh"
      ],
      supportedParameters: {
        add: [
          "reason",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "tools",
          "toolsStrict",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: true,
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          cacheBreakpoints: false,
          toolSearch: true,
          customTools: true,
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.5": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          defaultEffort: "medium",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          parallelToolCalls: true,
          cacheBreakpoints: false,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.5-pro": {
      reasoningEfforts: [
        "medium",
        "high",
        "xhigh"
      ],
      supportedParameters: {
        add: [
          "reason",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "tools",
          "toolsStrict",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: true,
          defaultEffort: "high",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          cacheBreakpoints: false,
          toolSearch: true,
          customTools: true,
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.6-luna": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "none",
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      },
      schema: {
        tools: {
          limits: {
            properties: 5000,
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        output: {
          limits: {
            properties: 5000,
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        limits: {
          tools: 128
        }
      }
    },
    "gpt-5.6-sol": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "none",
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-5.6-terra": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "none",
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-6-astra": {
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-6-luna": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "frequencyPenalty",
          "presencePenalty",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "none",
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      },
      schema: {
        tools: {
          limits: {
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        output: {
          limits: {
            properties: 5000,
            depth: 10,
            enumValues: 1000,
            largeEnumChars: 50200,
            stringChars: 120000
          }
        },
        limits: {
          tools: 128
        }
      }
    },
    "gpt-6-sol": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "none",
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-6.1-sol": {
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-6.1-terra": {
      reasoningEfforts: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "none",
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [
            "temperature",
            "topP",
            "frequencyPenalty",
            "presencePenalty",
            "logProbabilities"
          ],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-6.2-astra": {
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-6.2-sol": {
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      maxOutputTokens: 128000,
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "verbosity",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatEfforts: [
            "low",
            "medium",
            "high",
            "xhigh"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          chatToolsWhileReasoning: false,
          cacheBreakpoints: true,
          toolSearch: true,
          customTools: true,
          responsesRefuses: [],
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn",
            "all_turns"
          ],
          reasoningSummaries: [
            "auto",
            "concise",
            "detailed"
          ]
        }
      }
    },
    "gpt-audio": {
      maxOutputTokens: 16384,
      supportedParameters: {
        add: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logitBias",
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "reason",
          "logProbabilities",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "files",
          "hearing",
          "audio",
          "tools",
          "toolsStrict"
        ],
        remove: [
          "reasoning",
          "vision",
          "json",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatOnly: true,
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false
        }
      }
    },
    "gpt-audio-1.5": {
      maxOutputTokens: 16384,
      supportedParameters: {
        add: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logitBias",
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "reason",
          "logProbabilities",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "files",
          "hearing",
          "audio",
          "tools",
          "toolsStrict"
        ],
        remove: [
          "reasoning",
          "vision",
          "json",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatOnly: true,
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false
        }
      }
    },
    "gpt-audio-mini": {
      maxOutputTokens: 16384,
      supportedParameters: {
        add: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logitBias",
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "reason",
          "logProbabilities",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "files",
          "hearing",
          "audio",
          "tools",
          "toolsStrict"
        ],
        remove: [
          "reasoning",
          "vision",
          "json",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          chatOnly: true,
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          parallelToolCalls: true,
          cacheBreakpoints: false
        }
      }
    },
    "gpt-image-1-mini": {
      providerOptions: {
        openai: {
          transparentBackground: true,
          inputFidelity: false,
          partialImages: true
        }
      }
    },
    "gpt-image-1.5": {
      providerOptions: {
        openai: {
          transparentBackground: true,
          inputFidelity: true,
          partialImages: true
        }
      }
    },
    "gpt-image-2": {
      providerOptions: {
        openai: {
          transparentBackground: false,
          inputFidelity: false,
          partialImages: false
        }
      }
    },
    "gpt-image-2.5-flare": {
      providerOptions: {
        openai: {
          transparentBackground: true,
          inputFidelity: false,
          partialImages: false
        }
      }
    },
    "gpt-image-2.5-sunburst": {
      providerOptions: {
        openai: {
          transparentBackground: true,
          inputFidelity: false,
          partialImages: false
        }
      }
    },
    "gpt-image-2.6-flare": {
      providerOptions: {
        openai: {
          transparentBackground: true,
          inputFidelity: false,
          partialImages: false
        }
      }
    },
    "gpt-image-2.6-sunburst": {
      providerOptions: {
        openai: {
          transparentBackground: true,
          inputFidelity: false,
          partialImages: false
        }
      }
    },
    "gpt-transcribe": {
      supportedParameters: {
        add: [
          "transcribePrompt",
          "transcribeStream"
        ]
      },
      providerOptions: {
        openai: {
          transcriptionFormats: [
            "json",
            "text"
          ],
          transcriptionChunking: true
        }
      }
    },
    o3: {
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      supportedParameters: {
        add: [
          "reason",
          "seed",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "stop",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "files",
          "json",
          "tools",
          "toolsStrict",
          "structured"
        ],
        remove: [
          "hearing",
          "audio"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: false,
          responsesEfforts: [
            "low",
            "medium",
            "high"
          ],
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "flex",
            "fast"
          ],
          chatToolsWhileReasoning: true,
          parallelToolCalls: false,
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: false,
          responsesRefuses: [],
          reasoningModes: [],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "detailed"
          ]
        }
      }
    },
    "o3-pro": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "reason",
          "serviceTier"
        ],
        remove: [
          "temperature",
          "topP",
          "frequencyPenalty",
          "presencePenalty",
          "logProbabilities",
          "logitBias",
          "seed",
          "stop",
          "verbosity"
        ]
      },
      capabilities: {
        add: [
          "reasoning",
          "vision",
          "tools",
          "toolsStrict",
          "structured"
        ]
      },
      providerOptions: {
        openai: {
          responsesOnly: true,
          defaultEffort: "medium",
          reasoningOffOnly: [],
          serviceTiers: [
            "auto",
            "default",
            "fast"
          ],
          cacheBreakpoints: false,
          toolSearch: false,
          customTools: false,
          reasoningModes: [
            "pro"
          ],
          reasoningContexts: [
            "auto",
            "current_turn"
          ],
          reasoningSummaries: [
            "auto",
            "detailed"
          ]
        }
      }
    },
    "text-embedding-3-large": {
      supportedParameters: {
        add: [
          "embeddingDimensions"
        ]
      },
      providerOptions: {
        openai: {
          dimensions: true
        }
      }
    },
    "text-embedding-3-small": {
      supportedParameters: {
        add: [
          "embeddingDimensions"
        ]
      },
      providerOptions: {
        openai: {
          dimensions: true
        }
      }
    },
    "text-embedding-ada-002": {
      supportedParameters: {
        remove: [
          "embeddingDimensions"
        ]
      },
      providerOptions: {
        openai: {
          dimensions: false
        }
      }
    },
    "tts-1": {
      supportedParameters: {
        add: [
          "speechInstructions"
        ]
      }
    },
    "tts-1-1106": {
      supportedParameters: {
        add: [
          "speechInstructions"
        ]
      }
    },
    "tts-1-hd": {
      supportedParameters: {
        add: [
          "speechInstructions"
        ]
      }
    },
    "tts-1-hd-1106": {
      supportedParameters: {
        add: [
          "speechInstructions"
        ]
      }
    },
    "whisper-1": {
      supportedParameters: {
        add: [
          "transcribePrompt"
        ],
        remove: [
          "transcribeStream"
        ]
      },
      providerOptions: {
        openai: {
          transcriptionFormats: [
            "json",
            "text",
            "srt",
            "vtt",
            "verbose_json"
          ],
          transcriptionChunking: false
        }
      }
    }
  },
  // </measured>
};
