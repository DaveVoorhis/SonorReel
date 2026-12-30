import fs from 'node:fs';
import path from 'node:path';
import type { FxRatesPayload } from '@sonorreel/shared';
import { getFxCachePath } from '../config.js';

const FX_TTL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6_000;

const DEFAULT_PRIMARY_URL = 'https://api.frankfurter.dev/v1/latest?base=USD';
const DEFAULT_FALLBACK_URL = 'https://open.er-api.com/v6/latest/USD';

const memoryCache = new Map<string, FxRatesPayload>();

export function clearFxMemoryCache(): void {
  memoryCache.clear();
}

function getPrimaryUrl(): string {
  return process.env.SONORREEL_FX_PRIMARY_URL?.trim() || DEFAULT_PRIMARY_URL;
}

function getFallbackUrl(): string {
  return process.env.SONORREEL_FX_FALLBACK_URL?.trim() || DEFAULT_FALLBACK_URL;
}

function normalizeRates(raw: Record<string, unknown> | undefined): Record<string, number> {
  const out: Record<string, number> = { USD: 1 };
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const code = k.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(code) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
      out[code] = v;
    }
  }
  out.USD = 1;
  return out;
}

function readDiskCache(cachePath: string): FxRatesPayload | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as FxRatesPayload;
    if (!parsed || typeof parsed !== 'object' || !parsed.rates || typeof parsed.fetchedAt !== 'string') {
      return null;
    }
    return {
      base: 'USD',
      date: parsed.date || new Date().toISOString().slice(0, 10),
      source: parsed.source || 'frankfurter',
      fetchedAt: parsed.fetchedAt,
      rates: normalizeRates(parsed.rates),
    };
  } catch {
    return null;
  }
}

function writeDiskCache(cachePath: string, payload: FxRatesPayload): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmpPath = `${cachePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, cachePath);
  } catch {
    // ignore disk cache write failure
  }
}

function isFresh(payload: FxRatesPayload): boolean {
  const ts = Date.parse(payload.fetchedAt);
  return Number.isFinite(ts) && Date.now() - ts < FX_TTL_MS;
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`FX API HTTP ${res.status}`);
  }
  return res.json();
}

async function fetchPrimary(): Promise<FxRatesPayload> {
  const data = (await fetchJson(getPrimaryUrl())) as {
    date?: string;
    rates?: Record<string, unknown>;
  };
  const rates = normalizeRates(data?.rates);
  if (Object.keys(rates).length <= 1) {
    throw new Error('Primary FX API returned no currency rates');
  }
  return {
    base: 'USD',
    date:
      typeof data?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date)
        ? data.date
        : new Date().toISOString().slice(0, 10),
    source: 'frankfurter',
    fetchedAt: new Date().toISOString(),
    rates,
  };
}

async function fetchFallback(): Promise<FxRatesPayload> {
  const data = (await fetchJson(getFallbackUrl())) as {
    time_last_update_utc?: string;
    rates?: Record<string, unknown>;
  };
  const rates = normalizeRates(data?.rates);
  if (Object.keys(rates).length <= 1) {
    throw new Error('Fallback FX API returned no currency rates');
  }
  let dateStr = new Date().toISOString().slice(0, 10);
  if (typeof data?.time_last_update_utc === 'string') {
    const parsed = Date.parse(data.time_last_update_utc);
    if (Number.isFinite(parsed)) {
      dateStr = new Date(parsed).toISOString().slice(0, 10);
    }
  }
  return {
    base: 'USD',
    date: dateStr,
    source: 'open-er-api',
    fetchedAt: new Date().toISOString(),
    rates,
  };
}

export async function getFxRates(opts: {
  forceRefresh?: boolean;
  requireCurrency?: string;
} = {}): Promise<FxRatesPayload> {
  const cachePath = getFxCachePath();
  const reqCur = opts.requireCurrency?.trim().toUpperCase();

  const cached = memoryCache.get(cachePath) ?? readDiskCache(cachePath);
  if (cached) {
    memoryCache.set(cachePath, cached);
  }

  const satisfiesCurrency = (p: FxRatesPayload) =>
    !reqCur || reqCur === 'USD' || typeof p.rates[reqCur] === 'number';

  if (!opts.forceRefresh && cached && isFresh(cached) && satisfiesCurrency(cached)) {
    return cached;
  }

  let primaryResult: FxRatesPayload | null = null;
  try {
    primaryResult = await fetchPrimary();
    if (satisfiesCurrency(primaryResult)) {
      memoryCache.set(cachePath, primaryResult);
      writeDiskCache(cachePath, primaryResult);
      return primaryResult;
    }
  } catch {
    // try fallback below
  }

  try {
    const fallbackResult = await fetchFallback();
    const merged: FxRatesPayload = primaryResult
      ? {
          ...primaryResult,
          rates: { ...fallbackResult.rates, ...primaryResult.rates, USD: 1 },
        }
      : fallbackResult;
    memoryCache.set(cachePath, merged);
    writeDiskCache(cachePath, merged);
    return merged;
  } catch {
    if (primaryResult) {
      memoryCache.set(cachePath, primaryResult);
      writeDiskCache(cachePath, primaryResult);
      return primaryResult;
    }
  }

  if (cached) {
    return { ...cached, stale: true };
  }

  return {
    base: 'USD',
    date: new Date().toISOString().slice(0, 10),
    source: 'fallback',
    fetchedAt: new Date().toISOString(),
    rates: { USD: 1 },
    stale: true,
  };
}
