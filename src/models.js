/**
 * Pure pricing maths and lookups. No I/O, so it can be unit tested directly.
 *
 * The formula is the one aicostdesk.com publishes:
 *   cost per request = (input tokens × input rate
 *                       + cached input tokens × cached rate
 *                       + output tokens × output rate) / 1,000,000
 * with every rate in USD per 1,000,000 tokens.
 */

export const TIERS = ['flagship', 'mid', 'budget'];

export function money(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'n/a';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs === 0) return '$0';
  if (abs < 0.0001) return `${sign}$${abs.toFixed(7).replace(/0+$/, '').replace(/\.$/, '')}`;
  if (abs < 0.01) return `${sign}$${abs.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
  if (abs < 1) return `${sign}$${abs.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
  if (abs < 1000) return `${sign}$${abs.toFixed(2)}`;
  return `${sign}$${abs.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export function pct(fraction) {
  if (!Number.isFinite(fraction)) return 'n/a';
  const value = fraction * 100;
  const rounded = Math.abs(value) >= 10 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded}%`;
}

export function rate(value) {
  if (value === null || value === undefined) return '—';
  const number = Number(value);
  if (number >= 0.1) return `$${number.toFixed(2)}`;
  if (number >= 0.01) return `$${number.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}`;
  return `$${number.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;
}

/** Normalise an id/name for fuzzy matching: lowercase, letters and digits only. */
function key(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function resolveModel(dataset, query) {
  const models = dataset.models;
  const wanted = key(query);
  if (!wanted) throw new Error('model is required');

  const byId = models.find((m) => key(m.id) === wanted);
  if (byId) return byId;
  const byName = models.find((m) => key(m.name) === wanted);
  if (byName) return byName;

  const partial = models.filter((m) => key(m.id).includes(wanted) || key(m.name).includes(wanted));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new Error(
      `"${query}" matches ${partial.length} models (${partial.map((m) => m.id).join(', ')}). ` +
        'Use the exact id from list_llm_models.'
    );
  }
  throw new Error(
    `Unknown model "${query}". Available ids: ${models.map((m) => m.id).join(', ')}.`
  );
}

export function resolvePlan(dataset, query) {
  const plans = dataset.plans ?? [];
  const wanted = key(query);
  const byId = plans.find((p) => key(p.id) === wanted);
  if (byId) return byId;
  const byName = plans.find((p) => key(p.name) === wanted);
  if (byName) return byName;
  const partial = plans.filter((p) => key(p.name).includes(wanted) || key(p.id).includes(wanted));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new Error(
      `"${query}" matches ${partial.length} plans (${partial.map((p) => p.id).join(', ')}).`
    );
  }
  throw new Error(
    `Unknown plan "${query}". Known plans: ${plans.map((p) => `${p.id} (${p.name})`).join(', ')}.`
  );
}

/** Best default model for a plan: the vendor's mid tier, else its cheapest flagship. */
export function defaultModelForPlan(dataset, plan) {
  const family = dataset.models.filter((m) => m.provider === plan.vendor);
  if (family.length === 0) return dataset.models.find((m) => m.tier === 'mid') ?? dataset.models[0];
  return (
    family.find((m) => m.tier === 'mid') ??
    family.find((m) => m.tier === 'budget') ??
    family[0]
  );
}

/**
 * @param {object} model
 * @param {{inputTokens:number, outputTokens:number, requestsPerDay:number, cacheHitRate?:number, daysPerMonth?:number}} workload
 */
export function costOf(model, workload) {
  const days = workload.daysPerMonth ?? 30;
  const cacheHitRate = Math.min(Math.max(workload.cacheHitRate ?? 0, 0), 1);
  const cachedRate = model.cachedInput ?? model.input;
  const inputCost = workload.inputTokens * (1 - cacheHitRate) * model.input;
  const cachedCost = workload.inputTokens * cacheHitRate * cachedRate;
  const outputCost = workload.outputTokens * model.output;
  const perRequest = (inputCost + cachedCost + outputCost) / 1_000_000;
  return {
    perRequest,
    perDay: perRequest * workload.requestsPerDay,
    monthly: perRequest * workload.requestsPerDay * days,
    yearly: perRequest * workload.requestsPerDay * days * 12,
    savedByCache: (workload.inputTokens * (model.input - cachedRate)) / 1_000_000 * cacheHitRate
  };
}

export function cheapestFor(dataset, workload, excludeId) {
  const rows = dataset.models
    .filter((m) => m.id !== excludeId)
    .map((m) => ({ model: m, cost: costOf(m, workload) }));
  rows.sort((a, b) => a.cost.monthly - b.cost.monthly);
  return rows;
}

/** Monthly API spend divided by one message's cost → messages a plan's price buys. */
export function breakEvenMessages(cost, monthlyPrice) {
  if (cost.perRequest <= 0) return Infinity;
  return monthlyPrice / cost.perRequest;
}

export function upcomingChangesFor(dataset, modelId) {
  const list = dataset.upcomingChanges ?? [];
  return list.filter((c) => (c.affectedModels ?? []).includes(modelId));
}

export function formatUpcoming(change) {
  if (change.summary) return `${change.effective}: ${change.summary}`;
  const before = change.before ?? {};
  const after = change.after ?? {};
  const parts = [];
  if (typeof before.input === 'number' && typeof after.input === 'number') {
    parts.push(`input ${rate(before.input)} → ${rate(after.input)}`);
  }
  if (typeof before.output === 'number' && typeof after.output === 'number') {
    parts.push(`output ${rate(before.output)} → ${rate(after.output)}`);
  }
  return `${change.effective}: ${parts.join(', ')} per 1M tokens`;
}
