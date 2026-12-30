import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clearFxMemoryCache, getFxRates } from '../services/fxService.js';

let tempDataDir = '';
let mockServer: http.Server | null = null;
let primaryCalls = 0;
let fallbackCalls = 0;
let primaryStatus = 200;
let fallbackStatus = 200;
let baseUrl = '';

beforeAll(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorreel-fx-test-'));
  process.env.SONORREEL_DATA_DIR = tempDataDir;

  mockServer = http.createServer((req, res) => {
    if (req.url?.startsWith('/primary')) {
      primaryCalls += 1;
      if (primaryStatus !== 200) {
        res.writeHead(primaryStatus);
        res.end('error');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          base: 'USD',
          date: '2026-12-30',
          rates: { GBP: 0.7875, EUR: 0.9437 },
        }),
      );
      return;
    }

    if (req.url?.startsWith('/fallback')) {
      fallbackCalls += 1;
      if (fallbackStatus !== 200) {
        res.writeHead(fallbackStatus);
        res.end('error');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          result: 'success',
          time_last_update_utc: 'Wed, 30 Dec 2026 00:02:32 +0000',
          rates: { GBP: 0.79, EUR: 0.95, ARS: 1050 },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  process.env.SONORREEL_FX_PRIMARY_URL = `${baseUrl}/primary`;
  process.env.SONORREEL_FX_FALLBACK_URL = `${baseUrl}/fallback`;
});

afterAll(async () => {
  if (mockServer) {
    await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
  }
  delete process.env.SONORREEL_FX_PRIMARY_URL;
  delete process.env.SONORREEL_FX_FALLBACK_URL;
  clearFxMemoryCache();
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  primaryCalls = 0;
  fallbackCalls = 0;
  primaryStatus = 200;
  fallbackStatus = 200;
  clearFxMemoryCache();
  const cacheFile = path.join(tempDataDir, 'fx-cache.json');
  if (fs.existsSync(cacheFile)) fs.unlinkSync(cacheFile);
});

describe('fxService', () => {
  it('fetches from primary Frankfurter endpoint, caches on disk, and avoids repeat HTTP calls', async () => {
    const first = await getFxRates();
    expect(first.source).toBe('frankfurter');
    expect(first.base).toBe('USD');
    expect(first.rates.USD).toBe(1);
    expect(first.rates.GBP).toBe(0.7875);
    expect(first.stale).toBeUndefined();
    expect(primaryCalls).toBe(1);
    expect(fs.existsSync(path.join(tempDataDir, 'fx-cache.json'))).toBe(true);

    // Clear in-memory cache to prove disk cache satisfies subsequent reads.
    clearFxMemoryCache();
    const second = await getFxRates();
    expect(second.rates.GBP).toBe(0.7875);
    expect(primaryCalls).toBe(1);
  });

  it('falls back to open-er-api when primary endpoint fails', async () => {
    primaryStatus = 500;
    const res = await getFxRates({ forceRefresh: true });
    expect(res.source).toBe('open-er-api');
    expect(res.rates.GBP).toBe(0.79);
    expect(res.rates.ARS).toBe(1050);
    expect(res.rates.USD).toBe(1);
    expect(res.date).toBe('2026-12-30');
    expect(fallbackCalls).toBe(1);
  });

  it('returns stale disk cache when both APIs fail offline', async () => {
    await getFxRates();
    primaryStatus = 503;
    fallbackStatus = 503;
    clearFxMemoryCache();

    const offline = await getFxRates({ forceRefresh: true });
    expect(offline.stale).toBe(true);
    expect(offline.rates.GBP).toBe(0.7875);
  });
});
