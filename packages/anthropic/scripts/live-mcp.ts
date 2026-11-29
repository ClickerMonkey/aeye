/**
 * MCP connector through the provider: a public MCP server (DeepWiki, no
 * auth) as a hosted `mcp` tool.
 *
 *   npx tsx scripts/live-mcp.ts [model]
 */
import { anthropicModels } from '../../models/src/models/anthropic';
import { AnthropicProvider } from '../src/anthropic';

const model = process.argv[2] ?? 'claude-haiku-5-5';
const provider = new AnthropicProvider({ models: anthropicModels });
const response = await provider.createExecutor()({
  messages: [{ role: 'user', content: 'Use the DeepWiki tools to tell me, in one sentence, what the GitHub repository facebook/react is.' }],
  hostedTools: [{ type: 'mcp', label: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp' }],
  maxTokens: 4000,
}, {}, { model });
console.log(JSON.stringify({ finish: response.finishReason, content: response.content.slice(0, 300), cost: response.usage?.cost }));
