/**
 * Anthropic overrides, merged over `scraped/anthropic.json` by
 * `npm run models:merge` (see overrides/types.ts for the layers).
 *
 * - `defaults`: what a Claude model the scrape lists gets where the docs and
 *   the Models API say nothing: the Anthropic schema dialect, and the
 *   request surface of the current models (no sampling, no prefill,
 *   `inference_geo` and the `_20260209` server tools taken). A new model
 *   that differs shows up in the live matrix (`npm run live:matrix -w
 *   @aeye/anthropic`), whose results land in `measured`.
 * - `models`: hand corrections by exact id.
 * - `measured`: written by `npm run models:measured -- anthropic` from
 *   packages/anthropic/live; don't edit by hand.
 */

import type { ProviderOverrides } from './types.js';

export const overrides: ProviderOverrides = {
  provider: 'anthropic',
  defaults: {
    schema: { base: 'anthropic' },
    // Zero data retention is Anthropic's per-organization arrangement, by agreement; no request parameter
    // (platform.claude.com/docs/en/manage-claude/api-and-data-retention, read 2026-11-30). Batches, the Files API,
    // code execution, skills and the MCP connector are outside it; @aeye/anthropic refuses them under ZDR.
    privacy: { zdr: true, zdrBy: 'account' },
    capabilities: { add: ['zdr' as const] },
    providerOptions: {
      anthropic: {
        sampling: false,
        prefill: false,
        inferenceGeo: true,
        dynamicWebTools: true,
      },
    },
  },
  rules: [
    {
      match: '^claude-(fable|mythos)-',
      why: 'Covered Models require 30-day data retention and refuse a ZDR organization (api-and-data-retention, 2026-11-30)',
      over: true,
      set: { privacy: { zdr: false, reason: 'Anthropic serves its Covered Models (Fable, Mythos) only with 30-day data retention' }, capabilities: { remove: ['zdr' as const] } },
    },
  ],
  models: {
    // The 4.5 models take only the older web search / web fetch tool versions
    // (the _20260209 ones with dynamic filtering came with Claude 4.6), and
    // the API also serves them under their undated names.
    'claude-opus-4-5-20251101': { providerOptions: { anthropic: { dynamicWebTools: false, aliases: ['claude-opus-4-5'] } } },
    'claude-sonnet-4-5-20250929': { providerOptions: { anthropic: { dynamicWebTools: false, aliases: ['claude-sonnet-4-5'] } } },
    'claude-haiku-4-5-20251001': { providerOptions: { anthropic: { dynamicWebTools: false, aliases: ['claude-haiku-4-5'] } } },
  },
  // <measured> written by `npm run models:measured -- anthropic` from packages/anthropic/live (params.json, limits-2.json, limits-3.json, limits-4.json, limits.json; 2026-11-29); don't edit by hand
  measured: {
    "claude-fable-5": {
      providerOptions: {
        anthropic: {
          thinking: "always",
          sampling: false,
          forcedToolChoice: true,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ]
    },
    "claude-fable-5-1": {
      providerOptions: {
        anthropic: {
          thinking: "always",
          sampling: false,
          forcedToolChoice: false,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ]
    },
    "claude-fable-5-2": {
      providerOptions: {
        anthropic: {
          thinking: "always",
          sampling: false,
          forcedToolChoice: false,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true,
          fastMode: "ga"
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 64
        },
        tools: {
          limits: {
            objectProperties: 38
          }
        },
        output: {
          limits: {
            objectProperties: 72
          }
        }
      }
    },
    "claude-haiku-4-5-20251001": {
      providerOptions: {
        anthropic: {
          thinking: "budget",
          thinkingOff: "disabled",
          sampling: true,
          forcedToolChoice: true,
          midConversationSystem: false,
          prefill: true,
          inferenceGeo: false
        }
      },
      schema: {
        limits: {
          requestProperties: 54,
          requestOptionals: 24
        },
        tools: {
          limits: {
            objectProperties: 35
          }
        },
        output: {
          limits: {
            objectProperties: 73,
            objectOptionals: 13
          }
        }
      }
    },
    "claude-haiku-5-5": {
      providerOptions: {
        anthropic: {
          thinking: "default",
          thinkingOff: "disabled",
          sampling: false,
          forcedToolChoice: true,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 64,
          requestOptionals: 24,
          requestUnions: 16
        },
        tools: {
          limits: {
            objectProperties: 38
          }
        },
        output: {
          limits: {
            objectProperties: 72,
            objectOptionals: 13
          }
        }
      }
    },
    "claude-opus-4-5-20251101": {
      providerOptions: {
        anthropic: {
          thinking: "budget",
          thinkingOff: "disabled",
          sampling: true,
          forcedToolChoice: true,
          midConversationSystem: false,
          prefill: true,
          inferenceGeo: false
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high"
      ],
      schema: {
        limits: {
          requestProperties: 54
        },
        tools: {
          limits: {
            objectProperties: 35
          }
        },
        output: {
          limits: {
            objectProperties: 73
          }
        }
      }
    },
    "claude-opus-4-6": {
      providerOptions: {
        anthropic: {
          thinking: "adaptive",
          thinkingOff: "disabled",
          sampling: true,
          forcedToolChoice: true,
          midConversationSystem: false,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 54,
          requestOptionals: 24,
          requestUnions: 16
        },
        tools: {
          limits: {
            objectProperties: 35
          }
        },
        output: {
          limits: {
            objectProperties: 73,
            objectOptionals: 13
          }
        }
      }
    },
    "claude-opus-4-7": {
      providerOptions: {
        anthropic: {
          thinking: "adaptive",
          thinkingOff: "disabled",
          sampling: false,
          forcedToolChoice: true,
          midConversationSystem: false,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 54,
          requestOptionals: 24,
          requestUnions: 16
        },
        tools: {
          limits: {
            objectProperties: 35
          }
        },
        output: {
          limits: {
            objectProperties: 73
          }
        }
      }
    },
    "claude-opus-4-8": {
      providerOptions: {
        anthropic: {
          thinking: "adaptive",
          thinkingOff: "disabled",
          sampling: false,
          forcedToolChoice: true,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true,
          fastMode: "beta"
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 66
        },
        tools: {
          limits: {
            objectProperties: 38
          }
        },
        output: {
          limits: {
            objectProperties: 73
          }
        }
      }
    },
    "claude-opus-5": {
      providerOptions: {
        anthropic: {
          thinking: "default",
          thinkingOff: "disabled",
          sampling: false,
          forcedToolChoice: true,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true,
          fastMode: "beta"
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ]
    },
    "claude-opus-5-5": {
      providerOptions: {
        anthropic: {
          thinking: "always",
          sampling: false,
          forcedToolChoice: false,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true,
          fastMode: "ga"
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 64,
          requestOptionals: 24,
          requestUnions: 16
        },
        tools: {
          limits: {
            objectProperties: 38
          }
        },
        output: {
          limits: {
            objectProperties: 72,
            objectOptionals: 13
          }
        }
      }
    },
    "claude-sonnet-4-5-20250929": {
      providerOptions: {
        anthropic: {
          thinking: "budget",
          thinkingOff: "disabled",
          sampling: true,
          forcedToolChoice: true,
          midConversationSystem: false,
          prefill: true,
          inferenceGeo: false
        }
      },
      schema: {
        limits: {
          requestProperties: 54
        },
        tools: {
          limits: {
            objectProperties: 35
          }
        },
        output: {
          limits: {
            objectProperties: 73
          }
        }
      }
    },
    "claude-sonnet-4-6": {
      providerOptions: {
        anthropic: {
          thinking: "adaptive",
          thinkingOff: "disabled",
          sampling: true,
          forcedToolChoice: true,
          midConversationSystem: false,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 54,
          requestOptionals: 24,
          requestUnions: 16
        },
        tools: {
          limits: {
            objectProperties: 35
          }
        },
        output: {
          limits: {
            objectProperties: 73,
            objectOptionals: 13
          }
        }
      }
    },
    "claude-sonnet-5": {
      providerOptions: {
        anthropic: {
          thinking: "default",
          thinkingOff: "disabled",
          sampling: false,
          forcedToolChoice: true,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ]
    },
    "claude-sonnet-5-5": {
      providerOptions: {
        anthropic: {
          thinking: "default",
          thinkingOff: "between_tools",
          sampling: false,
          forcedToolChoice: false,
          midConversationSystem: true,
          prefill: false,
          inferenceGeo: true
        }
      },
      reasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max"
      ],
      schema: {
        limits: {
          requestProperties: 64
        },
        tools: {
          limits: {
            objectProperties: 38
          }
        },
        output: {
          limits: {
            objectProperties: 72
          }
        }
      }
    }
  },
  // </measured>
};
