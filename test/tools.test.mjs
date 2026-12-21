/**
 * Direct tests for the tool handlers (no process spawning).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runTool } from '../src/tools.js';
import { cheapestFor } from '../src/models.js';

const dataset = JSON.parse(
  await readFile(new URL('../data/pricing.json', import.meta.url), 'utf8')
);
const context = { dataset, meta: { source: 'snapshot', lastUpdated: dataset.lastUpdated } };
const defaultWorkload = {
  inputTokens: 1500,
  outputTokens: 500,
  requestsPerDay: 1000,
  daysPerMonth: 30,
  cacheHitRate: 0
};

describe('calculate_api_cost', () => {
  test('works for the cheapest model, where no cheaper alternative exists', () => {
    const [cheapest, next] = cheapestFor(dataset, defaultWorkload);
    const text = runTool('calculate_api_cost', { model: cheapest.model.id }, context);
    assert.match(
      text,
      new RegExp(`This is the cheapest of the ${dataset.models.length} models tracked`)
    );
    assert.ok(text.includes(`Next: ${next.model.name}`), text);
  });

  test('works for every tracked model with the default workload', () => {
    for (const m of dataset.models) {
      assert.doesNotThrow(() => runTool('calculate_api_cost', { model: m.id }, context), m.id);
    }
  });

  test('works for every tracked model with alternatives turned off', () => {
    for (const m of dataset.models) {
      const text = runTool('calculate_api_cost', { model: m.id, alternatives: 0 }, context);
      assert.match(text, /Monthly cost/);
    }
  });
});
