/**
 * The four MCP tools. Each handler returns a plain-text (Markdown) result that
 * carries the numbers, the date the prices were checked and the page on
 * aicostdesk.com that shows the same calculation.
 */
import {
  breakEvenMessages,
  cheapestFor,
  costOf,
  defaultModelForPlan,
  formatUpcoming,
  money,
  pct,
  rate,
  resolveModel,
  resolvePlan,
  upcomingChangesFor
} from './models.js';

const CALC_URL = 'https://aicostdesk.com/llm-api-calculator';
const SUB_URL = 'https://aicostdesk.com/subscription-vs-api';
const COMPARE_URL = 'https://aicostdesk.com/compare/';
const SITE = 'https://aicostdesk.com';

const DATA_NOTE =
  'USD list prices, standard tier. Long-context surcharges, batch discounts, ' +
  'committed-use pricing, taxes and regional resale are not included.';

export const TOOLS = [
  {
    name: 'list_llm_models',
    title: 'List LLM API models and prices',
    description:
      'Lists the LLM API models AI Cost Desk tracks (OpenAI, Anthropic, Google, ' +
      'DeepSeek and xAI) with input, cached-input and output prices per 1,000,000 tokens, the date ' +
      'each price was last read from the provider\'s own page, and any scheduled price change. ' +
      'Use it to look up a model id or to scan the price table before a cost call (calculate_api_cost, ' +
      'compare_two_models, compare_subscription_vs_api); it answers questions about the table itself, ' +
      'not about a workload. Returns a Markdown table of model, id, provider, tier, input, cached ' +
      'input, output and checked date, then per-model caveat notes and scheduled changes, then the ' +
      'date of the data. Prices are USD list prices, standard tier. Read-only: it writes nothing ' +
      'and the only network read is the public price file. provider and tier apply together; an ' +
      'unknown provider, or filters that match nothing, return an error naming the valid values ' +
      'instead of an empty table.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          description:
            'Only models from this provider. One of OpenAI, Anthropic, Google, DeepSeek, xAI ' +
            '(case-insensitive exact name). Default: all providers.'
        },
        tier: {
          type: 'string',
          enum: ['flagship', 'mid', 'budget'],
          description:
            'Only models in this price tier: flagship (the vendor\'s top model), mid, or budget. ' +
            'Default: all tiers.'
        },
        sort: {
          type: 'string',
          enum: ['provider', 'input', 'output', 'name'],
          description:
            'Sort order: provider (default, the order used on aicostdesk.com), input or output ' +
            '(cheapest first), name (A-Z).',
          default: 'provider'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Return at most this many models after sorting. Default: all matches.'
        },
        include_notes: {
          type: 'boolean',
          description:
            'Include each model\'s caveat note (long-context surcharges, off-peak rates, ' +
            'promotional end dates). Default true; set false for a shorter table.',
          default: true
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'calculate_api_cost',
    title: 'Calculate monthly API cost',
    description:
      'Calculates what one LLM API model costs for a workload: the monthly bill, the same bill per ' +
      'day, per year and per request, plus the cheapest other models for the same workload. ' +
      'Use it for "what will this workload cost on model X"; for a subscription versus metered ' +
      'API use compare_subscription_vs_api, for two named models side by side use ' +
      'compare_two_models, and call list_llm_models first when the id is unknown. Returns ' +
      'Markdown: the model\'s input, cached-input and output rates per 1M tokens; the workload ' +
      'priced; Monthly cost, Per day, Per year and Per request in USD; cache savings when ' +
      'cache_hit_rate is above 0; up to alternatives cheaper models with monthly cost and percent ' +
      'saved (cost only, quality not compared); any scheduled price change; and the price-check ' +
      'date. Read-only and deterministic: same arguments give the same numbers, nothing is ' +
      'written, and the only network read is the public price file; an unknown or ambiguous model ' +
      'returns an error naming the ids to retry with. Prices are USD list prices, standard tier, ' +
      'without long-context surcharges, batch discounts or taxes. Mirrors ' +
      'https://aicostdesk.com/llm-api-calculator.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      properties: {
        model: {
          type: 'string',
          description:
            'Model id or name from AI Cost Desk, e.g. "gpt-6.2-sol", "claude-sonnet-5.5" or ' +
            '"Claude Sonnet 5.5". Case and punctuation are ignored; a partial name resolves only ' +
            'when it matches exactly one model, otherwise the error lists the candidates. Get ' +
            'current ids from list_llm_models.',
          examples: ['gpt-6.2-sol', 'claude-sonnet-5.5', 'Gemini 4 Carbon']
        },
        input_tokens: {
          type: 'number',
          minimum: 0,
          description:
            'Input (prompt) tokens per single request, including system prompt and conversation ' +
            'so far. cache_hit_rate discounts these tokens only. Default 1500.',
          default: 1500,
          examples: [4000]
        },
        output_tokens: {
          type: 'number',
          minimum: 0,
          description: 'Output (completion) tokens per single request. Default 500.',
          default: 500,
          examples: [800]
        },
        requests_per_day: {
          type: 'number',
          minimum: 0,
          description:
            'Requests (messages, jobs, API calls) per day. Multiplied by days_per_month for the ' +
            'monthly volume. Default 1000.',
          default: 1000,
          examples: [2000]
        },
        days_per_month: {
          type: 'integer',
          minimum: 1,
          maximum: 31,
          description: 'Billing days in a month, 1-31. Default 30.',
          default: 30
        },
        cache_hit_rate: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description:
            'Share of the input tokens served from the provider\'s prompt cache, given as a ' +
            'fraction 0-1 (0.9) or a percent 0-100 (90). Only input tokens are discounted, at the ' +
            'model\'s cached-input rate; output is never cached. Default 0 (no caching).',
          default: 0,
          examples: [0.9]
        },
        alternatives: {
          type: 'integer',
          minimum: 0,
          maximum: 5,
          description:
            'How many cheaper models to list for the same workload, 0-5. 0 skips the list. ' +
            'Default 3.',
          default: 3
        }
      },
      required: ['model'],
      additionalProperties: false
    }
  },
  {
    name: 'compare_subscription_vs_api',
    title: 'Subscription vs API break-even',
    description:
      'Compares a flat monthly AI subscription (ChatGPT Plus $20, Claude Pro $20, Cursor, ' +
      'Copilot and others, or any custom monthly price) with pay-per-token API cost at a given ' +
      'daily message volume, and gives the break-even messages per day. Use it when the question ' +
      'is "keep the subscription or move this traffic to the API"; for the cost of API traffic ' +
      'alone use calculate_api_cost, and to compare two API models use compare_two_models. ' +
      'Returns USD monthly and yearly cost for both options, which one is cheaper at that volume ' +
      'and by how much, the break-even volume in messages per month and per day, a table of API ' +
      'cost at 10, 40, 150, 600 and the requested messages per day, and the date the prices were ' +
      'checked. Plan prices are the vendor\'s USD monthly list prices; what a plan includes ' +
      'beyond tokens (app, file and image tools, rate limits, usage cap) is described but not ' +
      'priced. Read-only and deterministic. Mirrors https://aicostdesk.com/subscription-vs-api.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      properties: {
        plan: {
          type: 'string',
          description:
            'Plan id or name from AI Cost Desk, e.g. "claude-pro", "ChatGPT Plus", ' +
            '"Cursor Premium". Omit it and give monthly_price for a plan that is not in the list.',
          examples: ['ChatGPT Plus', 'claude-pro']
        },
        monthly_price: {
          type: 'number',
          minimum: 0,
          description:
            'Flat plan price in USD per month. Replaces the known plan\'s price when both are ' +
            'given, and is required when plan is omitted.',
          examples: [20]
        },
        model: {
          type: 'string',
          description:
            'API model to compare against. Default: the plan vendor\'s mid-tier model ' +
            '(e.g. Claude Pro → the current Claude Sonnet), or a mid-tier model for a custom price.'
        },
        messages_per_day: {
          type: 'number',
          minimum: 0,
          description:
            'Chat messages (or requests) per day at this plan\'s volume. Default 40.',
          default: 40,
          examples: [60]
        },
        input_tokens: {
          type: 'number',
          minimum: 0,
          description:
            'Input tokens per message, including the conversation so far. Default 900.',
          default: 900
        },
        output_tokens: {
          type: 'number',
          minimum: 0,
          description: 'Output tokens per message. Default 700.',
          default: 700
        },
        cache_hit_rate: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description:
            'Share of the input tokens served from prompt cache, as a fraction 0-1 or a percent ' +
            '0-100. Only input tokens are discounted. Default 0.',
          default: 0
        },
        days_per_month: {
          type: 'integer',
          minimum: 1,
          maximum: 31,
          description: 'Days per month you use the plan, 1-31. Default 30.',
          default: 30
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'compare_two_models',
    title: 'Compare the cost of two models',
    description:
      'Compares the cost of two LLM API models on the same workload — monthly, yearly and per ' +
      'request for each — and states how much cheaper one is in dollars, percent and per year. ' +
      'Use it when the two models are already chosen; to find the cheapest model overall for a ' +
      'workload use calculate_api_cost with alternatives, and for a subscription versus API ' +
      'question use compare_subscription_vs_api. Returns a side-by-side table (rates per 1M ' +
      'tokens, monthly, per request, yearly), the cheaper model\'s monthly and yearly saving, ' +
      'each model\'s caveat notes, scheduled price changes, and the date the prices were checked, ' +
      'all in USD list prices, standard tier. Read-only and deterministic. An unknown model name ' +
      'is an error listing the valid ids. Cost only — quality, latency, context and rate limits ' +
      'are not compared. Mirrors https://aicostdesk.com/compare/.',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    inputSchema: {
      type: 'object',
      properties: {
        model_a: {
          type: 'string',
          description: 'First model id or name, as accepted by calculate_api_cost\'s model.',
          examples: ['claude-sonnet-5.5']
        },
        model_b: {
          type: 'string',
          description: 'Second model id or name, as accepted by calculate_api_cost\'s model.',
          examples: ['gpt-6.2-sol']
        },
        input_tokens: {
          type: 'number',
          minimum: 0,
          description: 'Input tokens per request, the same for both models. Default 1500.',
          default: 1500
        },
        output_tokens: {
          type: 'number',
          minimum: 0,
          description: 'Output tokens per request, the same for both models. Default 500.',
          default: 500
        },
        requests_per_day: {
          type: 'number',
          minimum: 0,
          description: 'Requests per day. Default 1000.',
          default: 1000
        },
        days_per_month: {
          type: 'integer',
          minimum: 1,
          maximum: 31,
          description: 'Billing days in a month, 1-31. Default 30.',
          default: 30
        },
        cache_hit_rate: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description:
            'Share of the input tokens served from prompt cache, as a fraction 0-1 or a percent ' +
            '0-100, applied to both models. Default 0.',
          default: 0
        }
      },
      required: ['model_a', 'model_b'],
      additionalProperties: false
    }
  }
];

/* ------------------------------- helpers -------------------------------- */

function num(args, name, fallback, { min = 0, max = Infinity, integer = false } = {}) {
  const raw = args?.[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number (got ${JSON.stringify(raw)}).`);
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}.`);
  return integer ? Math.round(value) : value;
}

function cacheShare(args) {
  const raw = args?.cache_hit_rate;
  if (raw === undefined || raw === null || raw === '') return 0;
  let value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error('cache_hit_rate must be 0-1 or 0-100.');
  if (value > 1) value /= 100; // accept "90" as 90%
  if (value > 1) throw new Error('cache_hit_rate must be 0-1 or 0-100.');
  return value;
}

function stamp(meta) {
  return `Prices checked ${meta.lastUpdated} · AI Cost Desk (${SITE})`;
}

function provenance(meta) {
  if (meta.source === 'live') return `Data: live pricing.json (checked ${meta.lastUpdated}).`;
  if (meta.source === 'cache') return `Data: cached pricing.json (checked ${meta.lastUpdated}).`;
  return `Data: offline snapshot bundled with this package (checked ${meta.lastUpdated}).`;
}

function workloadLine(w) {
  const cache = w.cacheHitRate > 0 ? `, ${pct(w.cacheHitRate)} cache hits` : ', no caching';
  return (
    `${w.requestsPerDay.toLocaleString('en-US')} requests/day × ` +
    `${w.inputTokens.toLocaleString('en-US')} input + ${w.outputTokens.toLocaleString('en-US')} output tokens` +
    `${cache}, ${w.daysPerMonth}-day month`
  );
}

function upcomingLines(dataset, modelIds) {
  const lines = [];
  for (const id of modelIds) {
    for (const change of upcomingChangesFor(dataset, id)) lines.push(`- ${formatUpcoming(change)}`);
  }
  return [...new Set(lines)];
}

function noteFor(model) {
  return model.note ? ` Note: ${model.note}` : '';
}

/* ------------------------------- handlers -------------------------------- */

function listModels(args, { dataset, meta }) {
  const provider = typeof args?.provider === 'string' ? args.provider.trim() : '';
  const tier = typeof args?.tier === 'string' ? args.tier.trim() : '';
  const sort = typeof args?.sort === 'string' ? args.sort : 'provider';
  const limit = num(args, 'limit', 0, { min: 1, max: 100, integer: true });
  const includeNotes = args?.include_notes !== false;

  let models = [...dataset.models];
  if (provider) {
    const wanted = provider.toLowerCase();
    models = models.filter((m) => m.provider.toLowerCase() === wanted);
    if (models.length === 0) {
      const providers = [...new Set(dataset.models.map((m) => m.provider))].join(', ');
      throw new Error(`No models from "${provider}". Providers: ${providers}.`);
    }
  }
  if (tier) {
    if (!['flagship', 'mid', 'budget'].includes(tier)) {
      throw new Error('tier must be flagship, mid or budget.');
    }
    models = models.filter((m) => m.tier === tier);
  }
  if (models.length === 0) {
    throw new Error(
      `No models match${provider ? ` provider ${provider}` : ''}${tier ? ` and tier ${tier}` : ''}.`
    );
  }

  if (sort === 'input') models.sort((a, b) => a.input - b.input);
  else if (sort === 'output') models.sort((a, b) => a.output - b.output);
  else if (sort === 'name') models.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort !== 'provider') {
    throw new Error('sort must be provider, input, output or name.');
  }
  if (limit) models = models.slice(0, limit);

  const head =
    `AI Cost Desk — ${models.length} LLM API model${models.length === 1 ? '' : 's'}` +
    `${provider ? ` from ${models[0].provider}` : ''}${tier ? ` (${tier} tier)` : ''}, ` +
    `USD per 1,000,000 tokens. ${stamp(meta)}\n\n`;
  const header =
    '| Model | id | Provider | Tier | Input | Cached in | Output | Checked |\n' +
    '| --- | --- | --- | --- | ---: | ---: | ---: | --- |';
  const rows = models.map(
    (m) =>
      `| ${m.name} | ${m.id} | ${m.provider} | ${m.tier} | ${rate(m.input)} | ${rate(
        m.cachedInput
      )} | ${rate(m.output)} | ${m.lastChecked ?? dataset.lastUpdated} |`
  );

  const parts = [head + header + '\n' + rows.join('\n')];

  if (includeNotes) {
    const notes = models.filter((m) => m.note);
    if (notes.length) {
      parts.push(
        '\nNotes\n' + notes.map((m) => `- ${m.id}: ${m.note}`).join('\n')
      );
    }
  }

  const upcoming = upcomingLines(
    dataset,
    models.map((m) => m.id)
  );
  if (upcoming.length) parts.push('\nScheduled price changes\n' + upcoming.join('\n'));

  parts.push(
    `\n${provenance(meta)}\n${DATA_NOTE}\n` +
      `Full tables, history and sources: ${SITE} · calculator: ${CALC_URL}`
  );
  return parts.join('\n');
}

function calculateApiCost(args, { dataset, meta }) {
  if (!args?.model) throw new Error('model is required, e.g. "claude-sonnet-5.5".');
  const model = resolveModel(dataset, args.model);
  const w = {
    inputTokens: num(args, 'input_tokens', 1500),
    outputTokens: num(args, 'output_tokens', 500),
    requestsPerDay: num(args, 'requests_per_day', 1000),
    daysPerMonth: num(args, 'days_per_month', 30, { min: 1, max: 31, integer: true }),
    cacheHitRate: cacheShare(args)
  };
  const cost = costOf(model, w);
  const alternatives = num(args, 'alternatives', 3, { min: 0, max: 5, integer: true });

  const lines = [
    `${model.name} (${model.provider}, ${model.tier}) — ${rate(model.input)} in / ${rate(
      model.cachedInput
    )} cached in / ${rate(model.output)} out per 1M tokens.${noteFor(model)}`,
    `Workload: ${workloadLine(w)}`,
    '',
    `Monthly cost   ${money(cost.monthly)}`,
    `Per day        ${money(cost.perDay)}`,
    `Per year       ${money(cost.yearly)}`,
    `Per request    ${money(cost.perRequest)}`
  ];
  if (w.cacheHitRate > 0) {
    lines.push(
      `Cache saves    ${money(cost.savedByCache * w.requestsPerDay * w.daysPerMonth)}/month ` +
        `(${pct(w.cacheHitRate)} of input at the cached rate)`
    );
  }

  if (alternatives > 0) {
    const cheaper = cheapestFor(dataset, w, model.id)
      .filter((row) => row.cost.monthly < cost.monthly)
      .slice(0, alternatives);
    if (cheaper.length) {
      lines.push('', 'Cheaper models for the same workload');
      for (const row of cheaper) {
        const saving = 1 - row.cost.monthly / cost.monthly;
        lines.push(
          `- ${row.model.name} (${row.model.id}) — ${money(row.cost.monthly)}/month, ` +
            `${pct(saving)} less (${row.model.tier})`
        );
      }
      lines.push('Cost only: quality, latency, context limits and rate limits are not compared.');
    } else {
      const cheapest = cheapestFor(dataset, w, model.id)[0];
      if (cheapest) {
        lines.push(
          '',
          `This is the cheapest of the ${dataset.models.length} models tracked for this workload. Next: ${cheapest.model.name} at ${money(
            cheapest.cost.monthly
          )}/month.`
        );
      }
    }
  }

  const upcoming = upcomingLines(dataset, [model.id]);
  if (upcoming.length) lines.push('', 'Scheduled price change', ...upcoming);

  lines.push(
    '',
    `${stamp(meta)} · source page for this calculation: ${CALC_URL}`,
    `${provenance(meta)} ${DATA_NOTE}`
  );
  return lines.join('\n');
}

function compareSubscriptionVsApi(args, { dataset, meta }) {
  const planQuery = typeof args?.plan === 'string' ? args.plan.trim() : '';
  const customPrice = args?.monthly_price === undefined ? null : num(args, 'monthly_price', 0);
  if (!planQuery && customPrice === null) {
    throw new Error(
      'Give a plan ("claude-pro", "ChatGPT Plus", …) or a monthly_price in USD.'
    );
  }

  const plan = planQuery ? resolvePlan(dataset, planQuery) : null;
  const monthlyPrice = customPrice ?? plan.price;
  const model = args?.model
    ? resolveModel(dataset, args.model)
    : defaultModelForPlan(dataset, plan ?? { vendor: '' });

  const w = {
    inputTokens: num(args, 'input_tokens', 900),
    outputTokens: num(args, 'output_tokens', 700),
    requestsPerDay: num(args, 'messages_per_day', 40),
    daysPerMonth: num(args, 'days_per_month', 30, { min: 1, max: 31, integer: true }),
    cacheHitRate: cacheShare(args)
  };
  const cost = costOf(model, w);
  const breakEven = breakEvenMessages(cost, monthlyPrice);
  const breakEvenPerDay = Number.isFinite(breakEven) ? breakEven / w.daysPerMonth : Infinity;
  const diff = monthlyPrice - cost.monthly;

  const planLabel = plan
    ? `${plan.name} — ${money(monthlyPrice)}/month (${plan.vendor})`
    : `Custom flat plan — ${money(monthlyPrice)}/month`;
  const lines = [
    `${planLabel} vs ${model.name} API (${rate(model.input)} in / ${rate(model.output)} out per 1M tokens)`,
    `Volume: ${workloadLine(w)}`,
    '',
    `API at this volume   ${money(cost.monthly)}/month (${money(cost.yearly)}/year)`,
    `Flat plan            ${money(monthlyPrice)}/month (${money(monthlyPrice * 12)}/year)`
  ];
  if (plan?.annualMonthlyEquivalent) {
    lines.push(
      `Plan billed yearly   ${money(plan.annualMonthlyEquivalent)}/month (${money(
        plan.annualMonthlyEquivalent * 12
      )}/year)`
    );
  }
  if (plan?.note) lines.push(`Plan note            ${plan.note}`);

  if (diff > 0) {
    lines.push(
      '',
      `At ${w.requestsPerDay.toLocaleString('en-US')} messages/day the API is ${money(
        diff
      )}/month cheaper than the plan.`
    );
  } else if (diff < 0) {
    lines.push(
      '',
      `At ${w.requestsPerDay.toLocaleString('en-US')} messages/day the plan is ${money(
        -diff
      )}/month cheaper than metered API.`
    );
  } else {
    lines.push('', 'At this volume the plan and the API cost the same.');
  }

  if (Number.isFinite(breakEvenPerDay)) {
    lines.push(
      `Break-even: ${Math.round(breakEven).toLocaleString('en-US')} messages/month, about ` +
        `${breakEvenPerDay < 10 ? breakEvenPerDay.toFixed(1) : Math.round(breakEvenPerDay)} per day. ` +
        `Below that pay-per-token is cheaper; above it the flat plan wins (${money(
          monthlyPrice
        )} ÷ ${money(cost.perRequest)} per message).`
    );
  }

  const grid = [10, 40, 150, 600];
  if (!grid.includes(w.requestsPerDay)) grid.push(w.requestsPerDay);
  grid.sort((a, b) => a - b);
  lines.push('', 'API cost by daily volume', '| Messages/day | API $/month | Plan $/month | Cheaper |', '| ---: | ---: | ---: | --- |');
  for (const perDay of grid) {
    const c = costOf(model, { ...w, requestsPerDay: perDay });
    const cheaper = c.monthly < monthlyPrice ? 'API' : c.monthly > monthlyPrice ? 'plan' : 'same';
    lines.push(
      `| ${perDay.toLocaleString('en-US')} | ${money(c.monthly)} | ${money(monthlyPrice)} | ${cheaper} |`
    );
  }

  lines.push(
    '',
    'A flat plan also buys things metered API does not: the chat app, file and image tools, ' +
      'higher rate limits, and a hard usage cap that protects your bill. ' + DATA_NOTE,
    '',
    `${stamp(meta)} · source page for this calculation: ${SUB_URL}`,
    provenance(meta)
  );
  return lines.join('\n');
}

function compareTwoModels(args, { dataset, meta }) {
  if (!args?.model_a || !args?.model_b) throw new Error('model_a and model_b are required.');
  const a = resolveModel(dataset, args.model_a);
  const b = resolveModel(dataset, args.model_b);
  const w = {
    inputTokens: num(args, 'input_tokens', 1500),
    outputTokens: num(args, 'output_tokens', 500),
    requestsPerDay: num(args, 'requests_per_day', 1000),
    daysPerMonth: num(args, 'days_per_month', 30, { min: 1, max: 31, integer: true }),
    cacheHitRate: cacheShare(args)
  };
  const ca = costOf(a, w);
  const cb = costOf(b, w);
  const cheap = ca.monthly <= cb.monthly ? a : b;
  const dear = cheap === a ? b : a;
  const cheapCost = Math.min(ca.monthly, cb.monthly);
  const dearCost = Math.max(ca.monthly, cb.monthly);
  const diff = dearCost - cheapCost;
  const ratio = dearCost > 0 ? diff / dearCost : 0;

  const lines = [
    `${a.name} vs ${b.name} — workload: ${workloadLine(w)}`,
    '',
    '| | Model | In / Out per 1M | Cached in | Monthly | Per request | Yearly |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: |',
    `| A | ${a.name} (${a.id}) | ${rate(a.input)} / ${rate(a.output)} | ${rate(
      a.cachedInput
    )} | ${money(ca.monthly)} | ${money(ca.perRequest)} | ${money(ca.yearly)} |`,
    `| B | ${b.name} (${b.id}) | ${rate(b.input)} / ${rate(b.output)} | ${rate(
      b.cachedInput
    )} | ${money(cb.monthly)} | ${money(cb.perRequest)} | ${money(cb.yearly)} |`
  ];

  if (diff === 0) {
    lines.push('', 'The two models cost the same for this workload.');
  } else {
    lines.push(
      '',
      `${cheap.name} is ${money(diff)}/month cheaper (${pct(ratio)} less, ${money(
        diff * 12
      )}/year).`
    );
  }

  const notes = [a, b].filter((m) => m.note);
  if (notes.length) {
    lines.push('', 'Notes', ...notes.map((m) => `- ${m.id}: ${m.note}`));
  }

  const upcoming = upcomingLines(dataset, [a.id, b.id]);
  if (upcoming.length) lines.push('', 'Scheduled price changes', ...upcoming);

  lines.push(
    '',
    `${stamp(meta)} · head-to-head page: ${COMPARE_URL} · calculator: ${CALC_URL}`,
    `${provenance(meta)} ${DATA_NOTE}`
  );
  return lines.join('\n');
}

const HANDLERS = {
  list_llm_models: listModels,
  calculate_api_cost: calculateApiCost,
  compare_subscription_vs_api: compareSubscriptionVsApi,
  compare_two_models: compareTwoModels
};

export function hasTool(name) {
  return Object.hasOwn(HANDLERS, name);
}

/** @returns {string} markdown text for the tool result */
export function runTool(name, args, context) {
  const handler = HANDLERS[name];
  if (!handler) throw new Error(`Unknown tool "${name}".`);
  return handler(args ?? {}, context);
}
