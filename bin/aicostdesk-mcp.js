#!/usr/bin/env node
/**
 * stdio entry point: `npx aicostdesk-mcp` / `node bin/aicostdesk-mcp.js`.
 *
 * stdout carries the MCP protocol only — every diagnostic goes to stderr, so a
 * stray log line can never corrupt the JSON-RPC stream.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer, VERSION } from '../src/server.js';
import { loadPricing, DEFAULT_REMOTE_URL } from '../src/pricing.js';

const HELP = `aicostdesk-mcp ${VERSION} — AI Cost Desk MCP server (stdio)

Usage:
  aicostdesk-mcp            start the MCP server on stdio
  aicostdesk-mcp --version  print the version
  aicostdesk-mcp --help     show this help

Claude Desktop (claude_desktop_config.json):
  {
    "mcpServers": {
      "aicostdesk": {
        "command": "npx",
        "args": ["-y", "aicostdesk-mcp"]
      }
    }
  }

Cursor (~/.cursor/mcp.json) uses the same "mcpServers" block.
Claude Code:  claude mcp add aicostdesk -- npx -y aicostdesk-mcp

Environment:
  AICOSTDESK_MCP_OFFLINE=1       never fetch; use the bundled snapshot
  AICOSTDESK_MCP_PRICING_URL=…   override the price JSON URL
                                 (default ${DEFAULT_REMOTE_URL})

Tools: list_llm_models, calculate_api_cost, compare_subscription_vs_api, compare_two_models
Site:  https://aicostdesk.com
`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }
  if (args.includes('--version') || args.includes('-v')) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`aicostdesk-mcp ${VERSION} ready on stdio`);

  // Warm the price data while the client is still doing its handshake; a tool
  // call awaits the same promise, so a slow network delays only the first call.
  loadPricing()
    .then(({ meta }) => console.error(`aicostdesk-mcp: prices ${meta.lastUpdated} (${meta.source})`))
    .catch((error) => console.error(`aicostdesk-mcp: price preload failed — ${error.message}`));

  const shutdown = async () => {
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error(`aicostdesk-mcp failed to start: ${error?.stack ?? error}`);
  process.exit(1);
});
