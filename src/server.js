/**
 * Builds the MCP server object. Transport is attached by the caller, so the
 * same server can run over stdio (bin) or be embedded in a test/client.
 */
import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { loadPricing, SITE_URL } from './pricing.js';
import { TOOLS, runTool } from './tools.js';

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);

export const VERSION = pkg.version;
export const SERVER_NAME = 'aicostdesk-mcp';

const INSTRUCTIONS = `AI Cost Desk (${SITE_URL}) answers "what will this cost?" for LLM APIs and AI plans.

Tools:
- list_llm_models: the tracked LLM API models with input / cached-input / output prices per 1M tokens, the date each was checked and scheduled price changes.
- calculate_api_cost: monthly and yearly bill for a workload on one model, plus cheaper alternatives.
- compare_subscription_vs_api: flat monthly plan ($20 ChatGPT Plus, $20 Claude Pro, …) versus pay-per-token at a daily message volume, with the break-even volume.
- compare_two_models: same workload on two models, side by side.

Prices are USD list prices for the standard tier, each with the date it was read from the provider's own page. Say the date when you quote a price ("checked 2026-12-01"). Long-context surcharges, batch discounts and taxes are not included; cost says nothing about quality.`;

export function createServer(options = {}) {
  const server = new Server(
    { name: SERVER_NAME, version: options.version ?? VERSION },
    {
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params ?? {};
    try {
      const { dataset, meta } = await loadPricing(options.pricing);
      const text = runTool(name, args, { dataset, meta });
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Error: ${error?.message ?? String(error)}`
          }
        ],
        isError: true
      };
    }
  });

  return server;
}
