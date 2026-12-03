#!/usr/bin/env node
/**
 * Builds the bundled offline snapshot (data/pricing.json) that the MCP server
 * falls back to when it cannot reach the network.
 *
 * Two sources, both reduced to the same shape:
 *
 *   node scripts/build-snapshot.mjs            # from ../ai-cost-hub/assets/pricing-data.js
 *   node scripts/build-snapshot.mjs --remote   # from the published pricing.json
 *
 * The hub file is the single source of truth the site itself edits, so the
 * default mode keeps the MCP snapshot in lockstep with the calculators. It also
 * carries the per-source `checked` dates, which the published JSON does not, so
 * every model in the snapshot gets its own `lastChecked`.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'data', 'pricing.json');
const HUB_FILE = path.join(HERE, '..', '..', 'ai-cost-hub', 'assets', 'pricing-data.js');
const REMOTE = 'https://raw.githubusercontent.com/phappyj/llm-pricing-json/main/pricing.json';

const args = new Set(process.argv.slice(2));
const useRemote = args.has('--remote');

function usd(n) {
  const value = Number(n);
  if (value >= 0.1) return `$${value.toFixed(2)}`;
  if (value >= 0.01) return `$${parseFloat(value.toFixed(3))}`;
  return `$${parseFloat(value.toFixed(4))}`;
}

function round(n) {
  return typeof n === 'number' ? Math.round(n * 1e6) / 1e6 : n;
}

function normalizeModels(models, checkedFor) {
  return models.map((m) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    tier: m.tier,
    input: round(m.input),
    cachedInput: m.cachedInput === null || m.cachedInput === undefined ? null : round(m.cachedInput),
    output: round(m.output),
    contextWindow: m.contextWindow ?? null,
    note: m.note ?? null,
    sourceUrl: m.sourceUrl ?? m.sourceUrlFallback ?? null,
    lastChecked: checkedFor(m)
  }));
}

async function fromHub() {
  const require = createRequire(path.join(HERE, '..', '..', 'ai-cost-hub') + path.sep);
  const pricing = require(HUB_FILE);
  const sourceUrl = (key) => pricing.sources[key]?.url ?? null;
  const sourceChecked = (key) => pricing.sources[key]?.checked ?? pricing.lastUpdated;

  return {
    name: 'AI Cost Desk pricing snapshot',
    source: 'https://aicostdesk.com',
    lastUpdated: pricing.lastUpdated,
    lastUpdatedLabel: pricing.lastUpdatedLabel ?? null,
    currency: 'USD',
    units: { models: 'USD per 1,000,000 tokens', plans: 'USD per month' },
    generatedFrom: 'projects/ai-cost-hub/assets/pricing-data.js',
    models: pricing.llmModels.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      tier: m.tier,
      input: round(m.input),
      cachedInput: m.cachedInput === undefined ? null : round(m.cachedInput),
      output: round(m.output),
      contextWindow: m.contextWindow ?? null,
      note: m.note ?? null,
      sourceUrl: sourceUrl(m.source),
      lastChecked: sourceChecked(m.source)
    })),
    plans: pricing.plans.map((p) => ({
      id: p.id,
      name: p.name,
      vendor: p.vendor,
      price: round(p.price),
      annualMonthlyEquivalent: p.annual === undefined ? null : p.annual,
      note: p.note ?? null,
      sourceUrl: sourceUrl(p.source),
      lastChecked: sourceChecked(p.source)
    })),
    imageModels: pricing.imageModels.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      variants: m.variants,
      note: m.note ?? null,
      sourceUrl: sourceUrl(m.source),
      lastChecked: sourceChecked(m.source)
    })),
    videoModels: pricing.videoModels.map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      perSecond: m.perSecond,
      note: m.note ?? null,
      sourceUrl: sourceUrl(m.source),
      lastChecked: sourceChecked(m.source)
    })),
    upcomingChanges: (pricing.priceChanges ?? [])
      .filter((c) => c.date > pricing.lastUpdated)
      .map((c) => ({
        effective: c.date,
        affectedModels: c.modelIds,
        before: c.from,
        after: c.to,
        summary:
          `${c.labelEn}: ${usd(c.from.input)} / ${usd(c.from.output)} → ` +
          `${usd(c.to.input)} / ${usd(c.to.output)} per 1M tokens`
      })),
    recentChanges: (pricing.changelog ?? [])
      .filter((c) => c.date <= pricing.lastUpdated)
      .map((c) => ({ date: c.date, summary: c.text })),
    sources: pricing.sources
  };
}

async function fromRemote() {
  const res = await fetch(REMOTE, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`GET ${REMOTE} → ${res.status}`);
  const remote = await res.json();

  // Reuse the per-source checked dates already recorded in the current snapshot
  // (the published JSON only carries one dataset-wide date).
  const previous = JSON.parse(await readFile(OUT, 'utf8'));
  const checkedFor = (m) => {
    const sameModel = previous.models?.find((p) => p.id === m.id);
    if (sameModel?.lastChecked && m.input === sameModel.input && m.output === sameModel.output) {
      return sameModel.lastChecked;
    }
    return remote.lastUpdated;
  };

  return {
    ...remote,
    generatedFrom: REMOTE,
    models: normalizeModels(remote.models, checkedFor),
    plans: remote.plans.map((p) => ({
      ...p,
      lastChecked:
        previous.plans?.find((q) => q.id === p.id)?.lastChecked ?? remote.lastUpdated
    }))
  };
}

const snapshot = useRemote ? await fromRemote() : await fromHub();
await writeFile(OUT, JSON.stringify(snapshot, null, 2) + '\n');
console.log(
  `wrote ${path.relative(process.cwd(), OUT)} — ${snapshot.models.length} models, ` +
    `${snapshot.plans.length} plans, lastUpdated ${snapshot.lastUpdated} (${snapshot.generatedFrom})`
);
