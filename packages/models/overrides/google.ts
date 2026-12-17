/**
 * Google Gemini API overrides: what the scrape (`scraped/google.json`:
 * models.list and the docs pages) can't say, merged over it by
 * `npm run models:merge` into `src/models/google.ts`. See types.ts for how
 * the layers apply.
 *
 * Sources: https://aistudio.google.com/docs/thinking (budgets on Gemini 2.5,
 * levels on Gemini 3 and later), /api-reference/generate-content (sampling
 * "silently ignored on Gemini 3.6 Flash and newer models"; image
 * `aspectRatio`/`imageSize`), /docs/whats-new-gemini-3.6 and
 * /docs/whats-new-gemini-4-neon (remove temperature, topP, topK),
 * /docs/function-calling (thought signatures, multimodal function responses
 * and server-side tool invocations on Gemini 3), /docs/speech-generation
 * (voice ids and `speechMetadata.style` on Gemini 3.8 TTS), and the live
 * matrix (packages/google/docs/measured), whose results are the `measured`
 * block below.
 */

import type { ProviderOverrides } from './types.js';

const RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
/** Nano Banana 2 and 2.1 also take the extra-wide ratios. */
const WIDE_RATIOS = [...RATIOS, '1:4', '4:1', '1:8', '8:1'];
const SIZES = ['1K', '2K', '4K'];
/** Budget models' efforts, mapped to budgets (`none` where a budget of 0 is taken). */
const BUDGET_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'max'] as const;
/** Gemini 3 and later: the features of the current generation. */
const GEMINI_3 = { partMediaResolution: true, functionResponseParts: true, thoughtSignatures: true, serverToolInvocations: true, toolsWithOutput: true };
/** Gemini 2.x: none of them. */
const GEMINI_2 = { partMediaResolution: false, functionResponseParts: false, thoughtSignatures: false, serverToolInvocations: false, toolsWithOutput: false };

export const overrides: ProviderOverrides = {
  provider: 'google',

  // Every model, under the scrape: a model that appears is a current-generation Gemini model
  defaults: {
    // The Gemini API offers no zero data retention: paid-tier prompts and responses are logged for a limited period
    // for abuse monitoring, and Google points to Vertex AI for ZDR (aistudio.google.com/docs/zdr.md.txt, 2026-11-30)
    privacy: { zdr: false, reason: 'the Gemini API logs prompts and responses for abuse monitoring and offers no zero data retention (Vertex AI does)' },
    tier: 'efficient',
    schema: { base: 'google' },
    providerOptions: { google: { thinking: { style: 'level' }, ...GEMINI_3 } },
  },

  exclude: [
    { match: '^(lyria|genie|veo|aqa|antigravity|deep-research)', why: 'music, world, video, answer and agent models: served on generateContent, but not chat (the Interactions API, music and video generation)' },
    { match: 'omni|computer-use', why: 'video-generation and computer-use models: computer use "requires the use of the Computer Use tool" (measured 2026-11-29)' },
  ],

  // Pattern rules, last wins, all under the scrape. Google documents these per generation or family, not per model.
  rules: [
    {
      match: 'pro|ultra|^gemini-4-(carbon|neon)',
      why: 'tiers: Pro and the larger Gemini 4 models are the flagships',
      set: { tier: 'flagship' },
    },
    {
      match: '^gemini-2\\.\\d-(flash|pro)(-lite)?$',
      why: 'Gemini 2.x text models: thinking budgets (/docs/thinking "Thinking budgets"), sampling honored, none of the Gemini 3 features; the previous generation',
      set: {
        tier: 'legacy',
        reasoningEfforts: [...BUDGET_EFFORTS],
        supportedParameters: { add: ['temperature', 'topP'] },
        providerOptions: { google: { thinking: { style: 'budget', budget: { min: 1, max: 24576, off: true } }, ...GEMINI_2 } },
      },
    },
    {
      match: '^gemini-2(\\.\\d)?-flash(-lite)?$',
      why: 'presence and frequency penalties: Gemini 2.x Flash only; every Gemini 3 and 4 model and Gemma refuse them ("Penalty is not enabled for this model", measured 2026-11-29)',
      set: { supportedParameters: { add: ['frequencyPenalty', 'presencePenalty'] } },
    },
    {
      match: '^(gemini-3-(flash|pro)|gemini-3\\.1-(pro|flash-lite|flash-image)|gemma-|gemini-pro-latest$|gemini-robotics-er-|(gemini-)?nano-banana)',
      why: 'temperature and topP still honored: models before Gemini 3.5 Flash-Lite and 3.6 Flash (the reference: "silently ignored on Gemini 3.6 Flash and newer"; the 3.6 and Gemini 4 guides: remove them)',
      set: { supportedParameters: { add: ['temperature', 'topP'] } },
    },
    {
      match: '^gemma-',
      why: 'Gemma (open models): function declarations and response schemas without VALIDATED-grade adherence, text and images only (measured 2026-11-29)',
      over: true,
      set: {
        tokenizer: 'Gemma',
        capabilities: { remove: ['toolsStrict', 'files', 'videoInput', 'hearing'] },
        supportedParameters: { remove: ['toolsStrict'] },
        providerOptions: { google: GEMINI_2 },
      },
    },
    {
      match: 'preview|exp',
      why: 'tiers: preview and experimental models',
      set: { tier: 'experimental' },
    },
  ],

  // Exact models: what neither the scrape nor a rule says
  models: {
    // Thinking budgets (/docs/thinking "Thinking budgets")
    'gemini-2.5-pro': { reasoningEfforts: ['minimal', 'low', 'medium', 'high', 'max'], providerOptions: { google: { thinking: { style: 'budget', budget: { min: 128, max: 32768, off: false } } } } },
    'gemini-2.5-flash-lite': { providerOptions: { google: { thinking: { style: 'budget', budget: { min: 512, max: 24576, off: true } } } } },
    // Nano Banana 1 (Gemini 2.5 Flash Image): the previous generation, sampling honored, no imageSize
    'gemini-2.5-flash-image': { tier: 'legacy', supportedParameters: { add: ['temperature', 'topP'] }, providerOptions: { google: { thinking: { style: 'budget', budget: { min: 0, max: 24576, off: true } }, ...GEMINI_2, image: { aspectRatios: RATIOS, sizes: [] } } } },

    // Image models: aspect ratios and sizes (/api-reference/generate-content `imageConfig`; Nano Banana 1 takes no
    // imageSize, Nano Banana 2 also 512 and the extra-wide ratios) and thinking levels (/docs/thinking "Thinking
    // levels"; the media phase of the matrix doesn't probe them). The preview endpoints have no docs page: `kind`
    // tells the scraper what they are.
    'gemini-3-pro-image': { reasoningEfforts: ['high'], providerOptions: { google: { image: { aspectRatios: RATIOS, sizes: SIZES } } } },
    'gemini-3-pro-image-preview': { reasoningEfforts: ['high'], providerOptions: { google: { kind: 'image', image: { aspectRatios: RATIOS, sizes: SIZES } } } },
    'nano-banana-pro-preview': { reasoningEfforts: ['high'], providerOptions: { google: { kind: 'image', aliasOf: 'gemini-3-pro-image', image: { aspectRatios: RATIOS, sizes: SIZES } } } },
    'gemini-3.1-flash-image': { reasoningEfforts: ['minimal', 'high'], providerOptions: { google: { image: { aspectRatios: WIDE_RATIOS, sizes: ['512', ...SIZES] } } } },
    'gemini-3.1-flash-image-preview': { reasoningEfforts: ['minimal', 'high'], providerOptions: { google: { kind: 'image', image: { aspectRatios: WIDE_RATIOS, sizes: ['512', ...SIZES] } } } },
    'gemini-3.1-flash-lite-image': { reasoningEfforts: ['minimal', 'high'], providerOptions: { google: { image: { aspectRatios: RATIOS, sizes: SIZES } } } },
    'gemini-nano-banana-2.1': { reasoningEfforts: ['minimal', 'high'], providerOptions: { google: { image: { aspectRatios: WIDE_RATIOS, sizes: SIZES } } } },
    // Nano Banana 3 also outputs 8K, which @aeye/google doesn't send yet (its imageSize stops at 4K)
    'gemini-nano-banana-3': { reasoningEfforts: ['minimal', 'medium', 'high'], providerOptions: { google: { image: { aspectRatios: WIDE_RATIOS, sizes: SIZES } } } },

    // Robotics-ER 2: the Gemini 3 request features the matrix doesn't probe (thought signatures, media in function
    // responses, server-side tool invocations) stay off; what it measured (per-part media resolution, functions with a
    // response schema) the measured block turns on
    'gemini-robotics-er-2-preview': { providerOptions: { google: { partMediaResolution: false, functionResponseParts: false, thoughtSignatures: false, serverToolInvocations: false, toolsWithOutput: false } } },

    // Speech: Gemini 3.8 TTS takes any voice id and a speaking style; earlier TTS models prebuilt voices and a spoken direction
    'gemini-2.5-flash-preview-tts': { providerOptions: { google: { speech: { voices: 'prebuilt', style: 'prompt' } } } },
    'gemini-2.5-pro-preview-tts': { providerOptions: { google: { speech: { voices: 'prebuilt', style: 'prompt' } } } },
    'gemini-3.1-flash-tts-preview': { providerOptions: { google: { speech: { voices: 'prebuilt', style: 'prompt' } } } },
    'gemini-3.8-flash-tts': { providerOptions: { google: { speech: { voices: 'any', style: 'metadata' } } } },
    'gemini-3.8-flash-lite-tts': { providerOptions: { google: { speech: { voices: 'any', style: 'metadata' } } } },

    // Served under another model's name, priced as it (/docs/deprecations, /docs/models "Latest")
    'gemini-3.5-flash': { providerOptions: { google: { aliasOf: 'gemini-3.6-flash' } } },
    'gemini-3.7-flash': { providerOptions: { google: { aliasOf: 'gemini-3.8-flash' } } },
    'gemini-4-argon': { providerOptions: { google: { aliasOf: 'gemini-4-carbon' } } }, // routed to it since 2026-12-15, at its prices
    // (no docs page of their own: Flex and Priority inference as their targets)
    'gemini-3.1-pro-preview-customtools': { supportedParameters: { add: ['serviceTier'] }, providerOptions: { google: { aliasOf: 'gemini-3.1-pro-preview' } } },
    'gemini-flash-latest': { supportedParameters: { add: ['serviceTier'] }, providerOptions: { google: { aliasOf: 'gemini-3.8-flash' } } },
    'gemini-flash-lite-latest': { supportedParameters: { add: ['serviceTier'] }, providerOptions: { google: { aliasOf: 'gemini-3.5-flash-lite' } } },
    'gemini-pro-latest': { supportedParameters: { add: ['serviceTier'] }, providerOptions: { google: { aliasOf: 'gemini-3.1-pro-preview' } } },
  },

  // <measured> written by `npm run models:measured -- google` from packages/google/docs/measured/gemini-2026-11-29.json (2026-11-29); don't edit by hand
  measured: {
    "gemini-2.5-pro-preview-tts": {
      providerOptions: {
        google: {
          speech: {
            style: "prompt"
          }
        }
      }
    },
    "gemini-3-flash-preview": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.1-flash-lite": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.1-flash-lite-preview": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.1-flash-tts-preview": {
      providerOptions: {
        google: {
          speech: {
            style: "prompt"
          }
        }
      }
    },
    "gemini-3.1-pro-preview": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.1-pro-preview-customtools": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.5-flash": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.5-flash-lite": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.6-flash": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.7-flash": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.8-flash": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-3.8-flash-lite-tts": {
      providerOptions: {
        google: {
          speech: {
            style: "metadata"
          }
        }
      }
    },
    "gemini-3.8-flash-tts": {
      providerOptions: {
        google: {
          speech: {
            style: "metadata"
          }
        }
      }
    },
    "gemini-4-argon": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: false
        }
      }
    },
    "gemini-4-carbon": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: false
        }
      }
    },
    "gemini-4-hydrogen": {
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: false
        }
      }
    },
    "gemini-4-neon": {
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: false
        }
      }
    },
    "gemini-embedding-001": {
      providerOptions: {
        google: {
          embedding: {
            multimodal: false
          }
        }
      }
    },
    "gemini-embedding-2": {
      providerOptions: {
        google: {
          embedding: {
            multimodal: true
          }
        }
      }
    },
    "gemini-embedding-2-preview": {
      providerOptions: {
        google: {
          embedding: {
            multimodal: true
          }
        }
      }
    },
    "gemini-flash-latest": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-flash-lite-latest": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-pro-latest": {
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemini-robotics-er-2-preview": {
      reasoningEfforts: [
        "minimal",
        "low",
        "medium",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: true
        }
      }
    },
    "gemma-4-26b-a4b-it": {
      reasoningEfforts: [
        "minimal",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: false
        }
      }
    },
    "gemma-4-31b-it": {
      reasoningEfforts: [
        "minimal",
        "high"
      ],
      supportedParameters: {
        add: [
          "seed",
          "stop",
          "serviceTier"
        ],
        remove: [
          "presencePenalty",
          "frequencyPenalty",
          "logProbabilities"
        ]
      },
      providerOptions: {
        google: {
          partMediaResolution: true,
          thinking: {
            style: "level"
          },
          toolsWithOutput: true,
          explicitCaching: false
        }
      }
    }
  },
  // </measured>
};
