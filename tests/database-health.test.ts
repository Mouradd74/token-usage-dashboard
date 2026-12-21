import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let dir: string;

beforeEach(() => {
  vi.resetModules();
  dir = mkdtempSync(join(tmpdir(), 'aiusage-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('reports the path and a remedy before scheduling scans if the database cannot open', async () => {
  vi.stubEnv('AIUSAGE_DB', dir);
  const { boot } = await import('../src/lib/server/refresh');
  expect(boot).toThrow(`Can't open the database at ${dir}`);
  expect(boot).toThrow(/--db/);
});

it('checks the live database on each health request without leaking the error', async () => {
  vi.stubEnv('AIUSAGE_DB', join(dir, 'usage.db'));
  const { db } = await import('../src/lib/server/db');
  const { GET } = await import('../src/routes/healthz/+server');
  const health = () => GET({} as Parameters<typeof GET>[0]);
  const connection = db();
  try {
    const healthy = await health();
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toHaveProperty('scannedAt');
    connection.exec('drop table meta');
    const unavailable = await health();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: 'Database unavailable' });
  } finally {
    connection.close();
  }
});
