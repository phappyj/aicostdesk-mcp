/**
 * End-to-end protocol test: spawns the real CLI over stdio and speaks raw
 * JSON-RPC (initialize → tools/list → tools/call) to it. Runs offline so the
 * numbers come from the bundled snapshot and do not depend on the network.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startServer } from './helpers.mjs';

// Read the count from the bundled snapshot so adding a model does not break the test.
const URL = {
  calculator: 'https://aicostdesk.com/llm-api-calculator',
  subscription: 'https://aicostdesk.com/subscription-vs-api',
  compare: 'https://aicostdesk.com/compare/'
};

const snapshot = JSON.parse(
  await readFile(new globalThis.URL('../data/pricing.json', import.meta.url), 'utf8')
);
const MODEL_COUNT = snapshot.models.length;

describe('aicostdesk-mcp over stdio', () => {
  let server;

  before(async () => {
    server = startServer();
    const init = await server.initialize();
    assert.equal(init.jsonrpc, '2.0');
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.equal(init.result.serverInfo.name, 'aicostdesk-mcp');
    assert.ok(init.result.capabilities.tools, 'advertises the tools capability');
  });

  after(async () => {
    await server.close();
    assert.deepEqual(server.strayStdout, [], 'stdout carries protocol JSON only');
  });

  test('tools/list returns the four tools with JSON schemas', async () => {
    const { result } = await server.request('tools/list', {});
    const names = result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      'calculate_api_cost',
      'compare_subscription_vs_api',
      'compare_two_models',
      'list_llm_models'
    ]);
    for (const tool of result.tools) {
      assert.equal(tool.inputSchema.type, 'object', `${tool.name} has an object input schema`);
      assert.ok(tool.description.length > 40, `${tool.name} has a description`);
    }
  });

  test(`list_llm_models returns ${MODEL_COUNT} priced models with a checked date`, async () => {
    const { response, text } = await server.callTool('list_llm_models', {});
    assert.ok(!response.result.isError, text);
    assert.match(text, new RegExp(`${MODEL_COUNT} LLM API models`));
    assert.match(text, /Prices checked \d{4}-\d{2}-\d{2}/);
    assert.match(text, /\| GPT-6\.2 Sol \| gpt-6\.2-sol \| OpenAI \| mid \| \$2\.00 \| \$0\.10 \| \$10\.00 \|/);
    assert.match(text, /gemini-4-carbon/);
    assert.match(text, /https:\/\/aicostdesk\.com/);
    const rows = text.split('\n').filter((line) => line.startsWith('| ') && line.includes('| $'));
    assert.equal(rows.length, MODEL_COUNT, 'one table row per model');
  });

  test('list_llm_models filters by provider and tier', async () => {
    const { text } = await server.callTool('list_llm_models', {
      provider: 'Google',
      tier: 'budget',
      include_notes: false
    });
    assert.match(text, /1 LLM API model from Google \(budget tier\)/);
    assert.match(text, /Gemini 3\.5 Flash-Lite/);
    assert.doesNotMatch(text, /GPT-6\.2 Sol/);
  });

  test('list_llm_models errors when a filter matches nothing', async () => {
    const { response, text } = await server.callTool('list_llm_models', {
      provider: 'DeepSeek',
      tier: 'flagship'
    });
    assert.equal(response.result.isError, true);
    assert.match(text, /No models match provider DeepSeek and tier flagship/);
  });

  test('list_llm_models rejects an unknown provider', async () => {
    const { response, text } = await server.callTool('list_llm_models', { provider: 'Mistral' });
    assert.equal(response.result.isError, true);
    assert.match(text, /No models from "Mistral"/);
  });

  test('calculate_api_cost does the arithmetic and links the calculator', async () => {
    const { response, text } = await server.callTool('calculate_api_cost', {
      model: 'claude-sonnet-5.5',
      input_tokens: 1500,
      output_tokens: 500,
      requests_per_day: 1000
    });
    assert.ok(!response.result.isError, text);
    // (1500 × $2 + 500 × $10) / 1M = $0.008 per request → $240 for 30 × 1000.
    assert.match(text, /Monthly cost\s+\$240\.00/);
    assert.match(text, /Per request\s+\$0\.008/);
    assert.match(text, /Per year\s+\$2,880/);
    assert.match(text, /claude-haiku-5\.5/);
    assert.ok(text.includes(URL.calculator), 'cites the calculator page');
  });

  test('calculate_api_cost accepts a cached-input share written as a percent', async () => {
    const { text } = await server.callTool('calculate_api_cost', {
      model: 'gpt-6.2-sol',
      input_tokens: 2000,
      output_tokens: 0,
      requests_per_day: 1000,
      cache_hit_rate: 90
    });
    // 2000 × ($2 × 0.1 + $0.10 × 0.9) /1M = $0.00058 per request → $17.40.
    assert.match(text, /\$17\.40/);
    assert.match(text, /90% cache hits/);
  });

  test('calculate_api_cost names the model and fails cleanly on a bad one', async () => {
    const { response, text } = await server.callTool('calculate_api_cost', { model: 'gpt-9' });
    assert.equal(response.result.isError, true);
    assert.match(text, /Unknown model "gpt-9"/);
    assert.match(text, /gpt-6\.2-astra/);
  });

  test('compare_subscription_vs_api gives the break-even volume', async () => {
    const { response, text } = await server.callTool('compare_subscription_vs_api', {
      plan: 'claude-pro',
      messages_per_day: 40
    });
    assert.ok(!response.result.isError, text);
    // The default model is the current Sonnet, whichever version the snapshot lists first.
    assert.match(text, /Claude Pro — \$20\.00\/month \(Anthropic\) vs Claude Sonnet \d+(\.\d+)? API/);
    // 900 × $2 + 700 × $10 = $0.0088/message → $10.56/month at 40 × 30 messages.
    assert.match(text, /API at this volume\s+\$10\.56\/month/);
    assert.match(text, /API is \$9\.44\/month cheaper/);
    assert.match(text, /Break-even: 2,273 messages\/month, about 76 per day/);
    assert.ok(text.includes(URL.subscription), 'cites the subscription page');
  });

  test('compare_subscription_vs_api takes a custom monthly price', async () => {
    const { text } = await server.callTool('compare_subscription_vs_api', {
      monthly_price: 200,
      model: 'gpt-6.2-astra',
      messages_per_day: 200
    });
    // 900 × $8 + 700 × $40 = $0.0352/message → $211.20 at 200 × 30 messages.
    assert.match(text, /Custom flat plan — \$200\.00\/month/);
    assert.match(text, /API at this volume\s+\$211\.20\/month/);
    assert.match(text, /the plan is \$11\.20\/month cheaper than metered API/);
  });

  test('compare_two_models compares both models side by side', async () => {
    const { response, text } = await server.callTool('compare_two_models', {
      model_a: 'gpt-6.2-astra',
      model_b: 'gpt-6-luna'
    });
    assert.ok(!response.result.isError, text);
    assert.match(text, /\$960 a month|\$960\.00/);
    assert.match(text, /\$12\.00/);
    assert.match(text, /GPT-6 Luna is \$948\.00\/month cheaper \(99% less, \$11,376\/year\)/);
    assert.ok(text.includes(URL.compare), 'cites the comparison pages');
    assert.ok(text.includes(URL.calculator), 'cites the calculator');
  });

  test('a tool error from an unknown tool is reported, not thrown', async () => {
    const { response, text } = await server.callTool('does_not_exist', {});
    assert.equal(response.result.isError, true);
    assert.match(text, /Unknown tool "does_not_exist"/);
  });
});
