import { defineConfig } from 'vitepress'

export default defineConfig({
  title: '@aeye',
  description: 'Multi-provider AI library for TypeScript with intelligent model selection, type-safe context management, and comprehensive provider support for OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama, Replicate, and AWS Bedrock.',
  base: '/aeye/',
  lang: 'en-US',
  sitemap: {
    hostname: 'https://clickermonkey.github.io/aeye/',
  },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/aeye/logo.svg' }],
    ['meta', { name: 'og:type', content: 'website' }],
    ['meta', { name: 'og:title', content: '@aeye — Multi-Provider AI Library for TypeScript' }],
    ['meta', { name: 'og:description', content: 'Type-safe AI library with intelligent model selection for OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama, Replicate, and AWS Bedrock. Tools, Prompts, Agents, streaming, cost tracking.' }],
    ['meta', { name: 'og:url', content: 'https://clickermonkey.github.io/aeye/' }],
    ['meta', { name: 'twitter:card', content: 'summary' }],
    ['meta', { name: 'twitter:title', content: '@aeye — Multi-Provider AI Library for TypeScript' }],
    ['meta', { name: 'twitter:description', content: 'Type-safe AI library with intelligent model selection for OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama, Replicate, and AWS Bedrock.' }],
    ['meta', { name: 'keywords', content: 'typescript, ai, openai, anthropic, claude, gpt, llm, aws bedrock, openrouter, replicate, tool calling, structured output, streaming, embeddings, multi-provider' }],
    ['meta', { name: 'google-site-verification', content: 'PoQ8UdU4D1j-Lr4iawc9mZaJLv7n4hoqGfta-BL9XYI' }],
  ],
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: 'Guide', link: '/getting-started/installation' },
      { text: 'Components', link: '/components/tools' },
      { text: 'Providers', link: '/providers/openai' },
      { text: 'Gin', link: '/gin/' },
      { text: 'Query', link: '/query/' },
      { text: 'API Reference', link: '/reference/core/types' },
      { text: 'Examples', link: '/examples/basic-chat' },
    ],
    sidebar: {
      '/getting-started/': [
        {
          text: 'Getting Started',
          items: [
            { text: 'Installation', link: '/getting-started/installation' },
            { text: 'Quick Start', link: '/getting-started/quick-start' },
            { text: 'Multi-Provider Setup', link: '/getting-started/multi-provider' },
          ],
        },
      ],
      '/concepts/': [
        {
          text: 'Core Concepts',
          items: [
            { text: 'AI Instance', link: '/concepts/ai-instance' },
            { text: 'Providers', link: '/concepts/providers' },
            { text: 'Models & Selection', link: '/concepts/models' },
            { text: 'Context & Metadata', link: '/concepts/context' },
            { text: 'Cost Tracking', link: '/concepts/cost-tracking' },
            { text: 'Hooks & Lifecycle', link: '/concepts/hooks' },
          ],
        },
      ],
      '/components/': [
        {
          text: 'Components',
          items: [
            { text: 'Tools', link: '/components/tools' },
            { text: 'Prompts', link: '/components/prompts' },
            { text: 'Agents', link: '/components/agents' },
            { text: 'Composition Patterns', link: '/components/composition' },
          ],
        },
      ],
      '/guides/': [
        {
          text: 'Guides',
          items: [
            { text: 'Chat Completions', link: '/guides/chat' },
            { text: 'Streaming', link: '/guides/streaming' },
            { text: 'Tool Calling', link: '/guides/tool-calling' },
            { text: 'Schemas (@aeye/schema)', link: '/guides/schemas' },
            { text: 'Structured Output', link: '/guides/structured-output' },
            { text: 'Strict Mode', link: '/guides/strict-mode' },
            { text: 'Image Generation', link: '/guides/image-generation' },
            { text: 'Image Analysis (Vision)', link: '/guides/vision' },
            { text: 'Speech Synthesis', link: '/guides/speech' },
            { text: 'Audio Transcription', link: '/guides/transcription' },
            { text: 'Embeddings', link: '/guides/embeddings' },
            { text: 'Reranking', link: '/guides/rerank' },
            { text: 'Decisions', link: '/guides/decisions' },
            { text: 'Batches', link: '/guides/batch' },
            { text: 'Reasoning Models', link: '/guides/reasoning' },
            { text: 'Model Selection', link: '/guides/model-selection' },
            { text: 'Budget & Cost Control', link: '/guides/budget' },
            { text: 'Zero Data Retention', link: '/guides/zero-data-retention' },
            { text: 'Context Management', link: '/guides/context-management' },
            { text: 'Error Handling', link: '/guides/error-handling' },
            { text: 'Custom Providers', link: '/guides/custom-providers' },
          ],
        },
      ],
      '/gin/': [
        {
          text: 'gin — LLM-authorable runtime',
          items: [
            { text: 'Overview', link: '/gin/' },
            { text: 'Type System', link: '/gin/types' },
            { text: 'Expressions', link: '/gin/expressions' },
            { text: 'Registry', link: '/gin/registry' },
            { text: 'Built-in Types', link: '/gin/built-ins' },
            { text: 'Diagnostics', link: '/gin/diagnostics' },
          ],
        },
      ],
      '/query/': [
        {
          text: 'query — LLM relational queries',
          items: [
            { text: 'Overview', link: '/query/' },
            { text: 'Types & Fields', link: '/query/types' },
            { text: 'Queries & Expressions', link: '/query/queries' },
            { text: 'Running & SQL', link: '/query/execution' },
            { text: 'Backing & Security', link: '/query/backing' },
            { text: 'Functions & Operators', link: '/query/functions' },
            { text: 'Tables & DDL', link: '/query/tables' },
            { text: 'LLM Tooling', link: '/query/llm' },
          ],
        },
      ],
      '/providers/': [
        {
          text: 'Providers',
          items: [
            { text: 'OpenAI', link: '/providers/openai' },
            { text: 'OpenRouter', link: '/providers/openrouter' },
            { text: 'Anthropic', link: '/providers/anthropic' },
            { text: 'Ollama', link: '/providers/ollama' },
            { text: 'Replicate', link: '/providers/replicate' },
            { text: 'AWS Bedrock', link: '/providers/aws' },
            { text: 'Google Gemini', link: '/providers/google' },
            { text: 'Custom Provider', link: '/providers/custom' },
          ],
        },
      ],
      '/reference/': [
        {
          text: '@aeye/core',
          items: [
            { text: 'Types', link: '/reference/core/types' },
            { text: 'Tool', link: '/reference/core/tool' },
            { text: 'Prompt', link: '/reference/core/prompt' },
            { text: 'Agent', link: '/reference/core/agent' },
            { text: 'Utilities', link: '/reference/core/utilities' },
            { text: 'Schema Utilities', link: '/reference/core/schema' },
          ],
        },
        {
          text: '@aeye/ai',
          items: [
            { text: 'AI Class', link: '/reference/ai/ai-class' },
            { text: 'ChatAPI', link: '/reference/ai/chat-api' },
            { text: 'ImageAPI', link: '/reference/ai/image-api' },
            { text: 'SpeechAPI', link: '/reference/ai/speech-api' },
            { text: 'TranscribeAPI', link: '/reference/ai/transcribe-api' },
            { text: 'EmbedAPI', link: '/reference/ai/embed-api' },
            { text: 'RerankAPI', link: '/reference/ai/rerank-api' },
            { text: 'DecideAPI', link: '/reference/ai/decide-api' },
            { text: 'BatchAPI', link: '/reference/ai/batch-api' },
            { text: 'ModelsAPI', link: '/reference/ai/models-api' },
            { text: 'Model Registry', link: '/reference/ai/registry' },
            { text: 'Types', link: '/reference/ai/types' },
          ],
        },
        {
          text: 'Providers',
          items: [
            { text: '@aeye/openai', link: '/reference/providers/openai' },
            { text: '@aeye/openrouter', link: '/reference/providers/openrouter' },
            { text: '@aeye/anthropic', link: '/reference/providers/anthropic' },
            { text: '@aeye/replicate', link: '/reference/providers/replicate' },
            { text: '@aeye/aws', link: '/reference/providers/aws' },
            { text: '@aeye/google', link: '/reference/providers/google' },
            { text: '@aeye/ollama', link: '/reference/providers/ollama' },
          ],
        },
        {
          text: 'Other packages',
          items: [
            { text: '@aeye/schema', link: '/guides/schemas' },
            { text: '@aeye/models', link: '/reference/packages/models' },
            { text: '@aeye/resources', link: '/reference/packages/resources' },
            { text: '@aeye/context', link: '/reference/packages/context' },
            { text: '@aeye/gin', link: '/gin/' },
            { text: '@aeye/query', link: '/query/' },
          ],
        },
      ],
      '/examples/': [
        {
          text: 'Examples',
          items: [
            { text: 'Basic Chat Bot', link: '/examples/basic-chat' },
            { text: 'Weather Tool Agent', link: '/examples/weather-agent' },
            { text: 'Code Reviewer', link: '/examples/code-reviewer' },
            { text: 'Todo Manager', link: '/examples/todo-manager' },
            { text: 'Knowledge Base', link: '/examples/knowledge-base' },
            { text: 'Budget Control', link: '/examples/budget-control' },
            { text: 'Multi-Provider Fallback', link: '/examples/multi-provider' },
            { text: 'Cletus — Full CLI Agent', link: '/examples/cletus' },
            { text: 'Ginny — Typed Programs', link: '/examples/ginny' },
          ],
        },
      ],
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/ClickerMonkey/aeye' },
      { icon: 'npm', link: 'https://www.npmjs.com/org/aeye' },
    ],
    search: {
      provider: 'local',
    },
    editLink: {
      pattern: 'https://github.com/ClickerMonkey/aeye/edit/main/packages/docs/:path',
    },
    footer: {
      message: 'Released under the GPL-3.0 License.',
      copyright: 'Copyright 2024-present ClickerMonkey',
    },
  },
})
