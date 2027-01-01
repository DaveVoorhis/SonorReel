import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createAutoStopController } from '../utils/autoStop.js';

describe('createAutoStopController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shuts down after startupTimeoutMs if no client ever connects', () => {
    vi.useFakeTimers();
    const onShutdown = vi.fn();

    createAutoStopController({
      idleTimeoutMs: 2_000,
      startupTimeoutMs: 5_000,
      hasActiveJobs: () => false,
      onShutdown,
    });

    vi.advanceTimersByTime(4_999);
    expect(onShutdown).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith('startup-timeout');
  });

  it('cancels startup timeout on connect and shuts down after idleTimeoutMs on disconnect', () => {
    vi.useFakeTimers();
    const onShutdown = vi.fn();

    const ctrl = createAutoStopController({
      idleTimeoutMs: 3_000,
      startupTimeoutMs: 5_000,
      hasActiveJobs: () => false,
      onShutdown,
    });

    ctrl.onClientCountChange(1);
    vi.advanceTimersByTime(10_000);
    expect(onShutdown).not.toHaveBeenCalled();

    ctrl.onClientCountChange(0);
    vi.advanceTimersByTime(2_999);
    expect(onShutdown).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith('idle');
  });

  it('cancels shutdown if a client reconnects within idleTimeoutMs (page reload)', () => {
    vi.useFakeTimers();
    const onShutdown = vi.fn();

    const ctrl = createAutoStopController({
      idleTimeoutMs: 3_000,
      startupTimeoutMs: 10_000,
      hasActiveJobs: () => false,
      onShutdown,
    });

    ctrl.onClientCountChange(1);
    ctrl.onClientCountChange(0);
    vi.advanceTimersByTime(1_500);
    ctrl.onClientCountChange(1);
    vi.advanceTimersByTime(10_000);

    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('defers shutdown while jobs are active and shuts down once jobs complete', () => {
    vi.useFakeTimers();
    let busy = true;
    const onShutdown = vi.fn();
    const log = vi.fn();

    const ctrl = createAutoStopController({
      idleTimeoutMs: 2_000,
      startupTimeoutMs: 10_000,
      jobCheckIntervalMs: 1_000,
      hasActiveJobs: () => busy,
      onShutdown,
      log,
    });

    ctrl.onClientCountChange(1);
    ctrl.onClientCountChange(0);

    vi.advanceTimersByTime(2_000);
    expect(onShutdown).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(3_000);
    expect(onShutdown).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);

    busy = false;
    vi.advanceTimersByTime(1_000);
    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect(onShutdown).toHaveBeenCalledWith('idle');
  });

  it('prevents scheduled shutdown after stop() is called', () => {
    vi.useFakeTimers();
    const onShutdown = vi.fn();

    const ctrl = createAutoStopController({
      idleTimeoutMs: 1_000,
      startupTimeoutMs: 5_000,
      hasActiveJobs: () => false,
      onShutdown,
    });

    ctrl.onClientCountChange(1);
    ctrl.onClientCountChange(0);
    ctrl.stop();
    vi.advanceTimersByTime(10_000);

    expect(onShutdown).not.toHaveBeenCalled();
  });
});

describe('GET /api/session/stream', () => {
  it('increments client count on connect and decrements on disconnect', async () => {
    const counts: number[] = [];
    const app = createApp({
      onSessionClientCountChange: (count) => {
        counts.push(count);
      },
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const firstChunk = await new Promise<string>((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/api/session/stream`, (res) => {
          expect(res.headers['content-type']).toMatch(/text\/event-stream/);
          res.once('data', (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            req.destroy();
            resolve(text);
          });
        });
        req.on('error', reject);
      });

      expect(firstChunk).toContain('event: connected');
      expect(firstChunk).toContain('"clients":1');

      const deadline = Date.now() + 2_000;
      while (counts[counts.length - 1] !== 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(counts).toEqual([1, 0]);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
