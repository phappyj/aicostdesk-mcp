/**
 * Unit tests for the pricing maths and lookups (no process spawning).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  breakEvenMessages,
  costOf,
  formatUpcoming,
  money,
  pct,
  resolveModel,
  resolvePlan,
  defaultModelForPlan,
  cheapestFor
} from '../src/models.js';

const dataset = JSON.parse(
  await readFile(new URL('../data/pricing.json', import.meta.url), 'utf8')
);
const model = (id) => resolveModel(dataset, id);

const workload = (overrides = {}) => ({
  inputTokens: 1000,
  outputTokens: 500,
  requestsPerDay: 100,
  daysPerMonth: 30,
  cacheHitRate: 0,
  ...overrides
});

describe('costOf', () => {
  test('bills input and output at their per-million rates', () => {
    const cost = costOf(model('gpt-6.2-sol'), workload());
    // 1000 × $2 + 500 × $10 = $0.007 per request.
    assert.equal(Number(cost.perRequest.toFixed(6)), 0.007);
    assert.equal(Number(cost.monthly.toFixed(4)), 21);
    assert.equal(Number(cost.yearly.toFixed(4)), 252);
  });

  test('bills the cached share of input at the cached rate', () => {
    const m = model('claude-sonnet-5.5'); // $2 in / $0.10 cached
    const cost = costOf(m, workload({ inputTokens: 2000, outputTokens: 0, cacheHitRate: 0.5 }));
    // 1000 × $2 + 1000 × $0.10 = $0.0021.
    assert.equal(Number(cost.perRequest.toFixed(6)), 0.0021);
    assert.equal(Number(cost.savedByCache.toFixed(6)), 0.0019);
  });

  test('falls back to the input rate when a model has no cached price', () => {
    const noCache = { ...model('gpt-6.2-sol'), cachedInput: null };
    const cost = costOf(noCache, workload({ cacheHitRate: 0.5 }));
    assert.equal(cost.perRequest, costOf(model('gpt-6.2-sol'), workload()).perRequest);
  });

  test('a zero-token workload costs nothing', () => {
    const cost = costOf(model('gpt-6.2-sol'), workload({ inputTokens: 0, outputTokens: 0 }));
    assert.equal(cost.monthly, 0);
  });

  test('respects a 31-day month', () => {
    const cost = costOf(model('gpt-6.2-sol'), workload({ daysPerMonth: 31, requestsPerDay: 1000 }));
    assert.equal(Number(cost.monthly.toFixed(4)), Number((0.007 * 1000 * 31).toFixed(4)));
  });
});

describe('break-even', () => {
  test('divides the plan price by the per-message cost', () => {
    const cost = costOf(model('claude-sonnet-5.5'), workload({ inputTokens: 900, outputTokens: 700 }));
    assert.equal(Math.round(breakEvenMessages(cost, 20)), 2273);
  });

  test('returns Infinity for a free workload instead of dividing by zero', () => {
    const cost = costOf(model('claude-sonnet-5.5'), workload({ inputTokens: 0, outputTokens: 0 }));
    assert.equal(breakEvenMessages(cost, 20), Infinity);
  });
});

describe('lookups', () => {
  test('resolves by id, name and a unique fragment', () => {
    assert.equal(model('gpt-6.2-sol').name, 'GPT-6.2 Sol');
    assert.equal(model('Claude Sonnet 5.5').id, 'claude-sonnet-5.5');
    // A version fragment stays unique when a newer model of the same family is added.
    assert.equal(model('sonnet 5.5').id, 'claude-sonnet-5.5');
    assert.equal(model('fable').id, 'claude-fable-5.2');
  });

  test('reports ambiguity instead of guessing', () => {
    assert.throws(() => model('claude'), /matches \d+ models/);
    // Two Sonnet versions are listed, so the bare family name is ambiguous too.
    assert.throws(() => model('sonnet'), /matches \d+ models/);
  });

  test('resolves plans and picks the vendor mid tier as the default model', () => {
    const plan = resolvePlan(dataset, 'Claude Pro');
    assert.equal(plan.id, 'claude-pro');
    // The vendor's first mid-tier model in the snapshot (the current Sonnet), so a new
    // Sonnet release in the weekly snapshot does not break this test.
    const expected = dataset.models.find((m) => m.provider === 'Anthropic' && m.tier === 'mid');
    const chosen = defaultModelForPlan(dataset, plan);
    assert.equal(chosen.id, expected.id);
    assert.match(chosen.name, /^Claude Sonnet /);
    assert.equal(resolvePlan(dataset, 'chatgpt-plus').price, 20);
  });

  test('cheapestFor sorts by monthly cost and can exclude the reference model', () => {
    const rows = cheapestFor(dataset, workload(), 'gpt-6.2-astra');
    assert.ok(rows[0].cost.monthly <= rows[1].cost.monthly);
    assert.ok(rows.every((row) => row.model.id !== 'gpt-6.2-astra'));
  });
});

describe('formatting', () => {
  test('money keeps small rates readable', () => {
    assert.equal(money(0), '$0');
    assert.equal(money(0.0000004), '$0.0000004');
    assert.equal(money(0.0088), '$0.0088');
    assert.equal(money(21), '$21.00');
    assert.equal(money(1234.5), '$1,235');
    assert.equal(money(NaN), 'n/a');
  });

  test('pct rounds to whole or one decimal place', () => {
    assert.equal(pct(0.96), '96%');
    assert.equal(pct(0.0125), '1.3%');
  });

  test('upcoming change renders before → after', () => {
    const change = dataset.upcomingChanges[0];
    const text = formatUpcoming(change);
    assert.match(text, /2027-01-01/);
    assert.match(text, /\$0\.75 \/ \$3\.75.*\$1\.50 \/ \$7\.50/);
  });
});

describe('snapshot integrity', () => {
  test('covers at least 20 models, 20 plans and the current check date', () => {
    assert.ok(dataset.models.length >= 20, `models: ${dataset.models.length}`);
    assert.ok(dataset.plans.length >= 20, `plans: ${dataset.plans.length}`);
    const ids = dataset.models.map((m) => m.id);
    assert.equal(new Set(ids).size, ids.length, 'model ids are unique');
    const planIds = dataset.plans.map((p) => p.id);
    assert.equal(new Set(planIds).size, planIds.length, 'plan ids are unique');
    assert.match(dataset.lastUpdated, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(dataset.source, 'https://aicostdesk.com');
  });

  test('every model carries a source URL, a checked date and numeric rates', () => {
    for (const m of dataset.models) {
      assert.match(m.sourceUrl, /^https:\/\//, `${m.id} has a source URL`);
      assert.match(m.lastChecked, /^\d{4}-\d{2}-\d{2}$/, `${m.id} has a checked date`);
      assert.equal(typeof m.input, 'number');
      assert.equal(typeof m.output, 'number');
      assert.ok(m.output >= m.input, `${m.id}: output is not cheaper than input`);
    }
  });

  test('the Gemini 4 re-check is in the data', () => {
    const carbon = model('gemini-4-carbon');
    assert.equal(carbon.input, 4);
    assert.equal(carbon.output, 20);
    assert.equal(carbon.lastChecked, dataset.lastUpdated);
  });
});
