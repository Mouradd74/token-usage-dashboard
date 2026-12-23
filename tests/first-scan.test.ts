import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchFirstScan } from '../src/lib/first-scan';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('refreshes once the scan is complete and survives a failed health check', async () => {
  const health = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ scannedAt: 0 }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ scannedAt: 1 }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ scannedAt: 123 }));
  vi.stubGlobal('fetch', health);
  const refresh = vi.fn();
  const stop = watchFirstScan(refresh);
  await vi.advanceTimersByTimeAsync(6000);
  expect(refresh).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(health).toHaveBeenCalledWith('/healthz');
  expect(refresh).toHaveBeenCalledTimes(1);
  stop();
  await vi.advanceTimersByTimeAsync(30000);
  expect(health).toHaveBeenCalledTimes(4);
});

it('never overlaps probes or refreshes a page that has left', async () => {
  const pending = Promise.withResolvers<Response>();
  const health = vi.fn(() => pending.promise);
  vi.stubGlobal('fetch', health);
  const refresh = vi.fn();
  const stop = watchFirstScan(refresh);
  await vi.advanceTimersByTimeAsync(10000);
  expect(health).toHaveBeenCalledTimes(1);
  stop();
  pending.resolve(Response.json({ scannedAt: 123 }));
  await vi.advanceTimersByTimeAsync(10000);
  expect(refresh).not.toHaveBeenCalled();
  expect(health).toHaveBeenCalledTimes(1);
});
