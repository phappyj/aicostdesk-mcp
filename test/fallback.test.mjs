/**
 * Checks the fallback chain: an unreachable price URL must still produce a
 * usable dataset (disk cache or the bundled snapshot), never a crash.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadPricing } from '../src/pricing.js';

const DEAD_URL = 'https://127.0.0.1:9/pricing.json';
const bundled = JSON.parse(
  await readFile(new URL('../data/pricing.json', import.meta.url), 'utf8')
);

describe('loadPricing', () => {
  test('offline mode reads the bundled snapshot', async () => {
    const { dataset, meta } = await loadPricing({ offline: true, refresh: true });
    assert.equal(meta.source, 'snapshot');
    assert.equal(dataset.models.length, bundled.models.length);
    assert.match(meta.lastUpdated, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('an unreachable price URL falls back instead of throwing', async () => {
    const { dataset, meta } = await loadPricing({
      refresh: true,
      url: DEAD_URL,
      timeoutMs: 800
    });
    assert.ok(['cache', 'snapshot'].includes(meta.source), `fell back to ${meta.source}`);
    assert.ok(dataset.models.length >= 20);
    assert.match(meta.lastUpdated, /^\d{4}-\d{2}-\d{2}$/);
  });

  test('the in-memory cache serves repeat calls', async () => {
    const first = await loadPricing({ offline: true, refresh: true });
    const second = await loadPricing({ offline: true });
    assert.equal(first.dataset, second.dataset);
  });
});
