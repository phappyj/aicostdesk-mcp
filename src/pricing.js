/**
 * Price data loading.
 *
 * Order of preference:
 *   1. the published JSON (phappyj/llm-pricing-json, the file aicostdesk.com
 *      generates from the same table that drives its calculators),
 *   2. a disk cache from an earlier successful fetch (7 days),
 *   3. the snapshot bundled in this package.
 *
 * The server therefore always starts, offline included, and always says which
 * of the three it used plus the date the prices were checked.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const SNAPSHOT_PATH = path.join(HERE, '..', 'data', 'pricing.json');
export const SITE_URL = 'https://aicostdesk.com';
export const DEFAULT_REMOTE_URL =
  'https://raw.githubusercontent.com/phappyj/llm-pricing-json/main/pricing.json';

const CACHE_DIR = path.join(tmpdir(), 'aicostdesk-mcp');
const CACHE_PATH = path.join(CACHE_DIR, 'pricing-cache.json');
const DISK_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MEMORY_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 3000;

let memory = null; // { dataset, meta }

function isValidDataset(value) {
  return (
    value &&
    typeof value === 'object' &&
    Array.isArray(value.models) &&
    value.models.length > 0 &&
    typeof value.lastUpdated === 'string' &&
    value.models.every((m) => m && typeof m.id === 'string' && typeof m.input === 'number')
  );
}

async function readJson(file) {
  const raw = await readFile(file, 'utf8');
  return JSON.parse(raw);
}

async function fetchRemote(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'aicostdesk-mcp' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    const data = await res.json();
    if (!isValidDataset(data)) throw new Error(`unexpected payload from ${url}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function mergeSnapshotDates(remote, snapshot) {
  // The published JSON dates the whole table; the snapshot knows the day each
  // provider's page was actually read, so keep that per-model when the number
  // has not moved since.
  const previous = new Map((snapshot.models ?? []).map((m) => [m.id, m]));
  const models = remote.models.map((m) => {
    const old = previous.get(m.id);
    const unchanged = old && old.input === m.input && old.output === m.output;
    return {
      ...m,
      lastChecked: unchanged && old.lastChecked ? old.lastChecked : remote.lastUpdated
    };
  });
  const plans = (remote.plans ?? []).map((p) => {
    const old = (snapshot.plans ?? []).find((q) => q.id === p.id);
    return { ...p, lastChecked: old?.lastChecked ?? remote.lastUpdated };
  });
  return { ...remote, models, plans, imageModels: remote.imageModels ?? [], videoModels: remote.videoModels ?? [] };
}

/**
 * @param {object} [options]
 * @param {boolean} [options.offline] skip the network entirely
 * @param {boolean} [options.refresh] ignore the in-memory cache
 * @param {string}  [options.url]
 * @param {number}  [options.timeoutMs]
 */
export async function loadPricing(options = {}) {
  const offline = options.offline ?? process.env.AICOSTDESK_MCP_OFFLINE === '1';
  const url = options.url || process.env.AICOSTDESK_MCP_PRICING_URL || DEFAULT_REMOTE_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (!options.refresh && memory && Date.now() - memory.meta.loadedAt < MEMORY_TTL_MS) {
    return memory;
  }

  const snapshot = await readJson(SNAPSHOT_PATH);
  const note = [];

  if (!offline) {
    try {
      const remote = await fetchRemote(url, timeoutMs);
      const dataset = mergeSnapshotDates(remote, snapshot);
      await mkdir(CACHE_DIR, { recursive: true }).catch(() => {});
      await writeFile(CACHE_PATH, JSON.stringify({ fetchedAt: Date.now(), dataset }), {
        mode: 0o600
      }).catch(() => {});
      memory = {
        dataset,
        meta: {
          source: 'live',
          url,
          lastUpdated: dataset.lastUpdated,
          loadedAt: Date.now(),
          note: `Prices fetched from ${url}`
        }
      };
      return memory;
    } catch (error) {
      note.push(`live fetch failed (${error.message})`);
    }

    try {
      const cached = await readJson(CACHE_PATH);
      const age = Date.now() - Number(cached.fetchedAt || 0);
      if (isValidDataset(cached.dataset) && age < DISK_CACHE_MAX_AGE_MS) {
        memory = {
          dataset: cached.dataset,
          meta: {
            source: 'cache',
            url,
            lastUpdated: cached.dataset.lastUpdated,
            loadedAt: Date.now(),
            note: `Using cached prices fetched ${new Date(cached.fetchedAt).toISOString().slice(0, 10)}`
          }
        };
        return memory;
      }
      note.push('disk cache missing or too old');
    } catch {
      note.push('no disk cache');
    }
  }

  memory = {
    dataset: snapshot,
    meta: {
      source: 'snapshot',
      url: SNAPSHOT_PATH,
      lastUpdated: snapshot.lastUpdated,
      loadedAt: Date.now(),
      note: `Offline snapshot bundled with aicostdesk-mcp ${snapshot.lastUpdated}${note.length ? ` (${note.join('; ')})` : ''}`
    }
  };
  return memory;
}
