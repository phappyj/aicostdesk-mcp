/**
 * Manual check against the live price feed and the official SDK client.
 * Not part of `npm test` (it needs the network): run `npm run test:live`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'aicostdesk-mcp.js');

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [BIN],
  stderr: 'inherit'
});
const client = new Client({ name: 'aicostdesk-mcp-live-check', version: '0.0.0' });

await client.connect(transport);
const { tools } = await client.listTools();
console.log('tools:', tools.map((t) => t.name).join(', '));
assert.equal(tools.length, 4);

const listed = await client.callTool({ name: 'list_llm_models', arguments: {} });
const listedText = listed.content[0].text;
const dataLine = listedText.split('\n').find((line) => line.startsWith('Data:'));
console.log('list_llm_models →', dataLine ?? '(no data line)');
console.log('checked:', listedText.match(/Prices checked (\d{4}-\d{2}-\d{2})/)?.[1]);
assert.match(listedText, /Prices checked \d{4}-\d{2}-\d{2}/);

const calc = await client.callTool({
  name: 'calculate_api_cost',
  arguments: { model: 'gemini-4-carbon', input_tokens: 4000, output_tokens: 800, requests_per_day: 250 }
});
console.log('\n--- calculate_api_cost ---\n' + calc.content[0].text);
assert.match(calc.content[0].text, /https:\/\/aicostdesk\.com\/llm-api-calculator/);

const sub = await client.callTool({
  name: 'compare_subscription_vs_api',
  arguments: { plan: 'chatgpt-plus', messages_per_day: 60 }
});
console.log('\n--- compare_subscription_vs_api ---\n' + sub.content[0].text);
assert.match(sub.content[0].text, /https:\/\/aicostdesk\.com\/subscription-vs-api/);

const pair = await client.callTool({
  name: 'compare_two_models',
  arguments: { model_a: 'claude-opus-5.5', model_b: 'gpt-6.2-sol', requests_per_day: 500 }
});
console.log('\n--- compare_two_models ---\n' + pair.content[0].text);
assert.match(pair.content[0].text, /https:\/\/aicostdesk\.com\/compare\//);

await client.close();
console.log('\nlive check passed');
