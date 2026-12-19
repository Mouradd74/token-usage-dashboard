import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';

// Exercise the real launcher without building SvelteKit or opening a user's database.
const root = mkdtempSync(join(tmpdir(), 'aiusage-cli-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'bin'));
mkdirSync(join(root, 'build'));
const cli = join(root, 'bin/token-usage-dashboard.js');
copyFileSync('bin/token-usage-dashboard.js', cli);
writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', version: '1.0.0' }));
writeFileSync(join(root, 'build/index.js'), 'console.log(process.env.AIUSAGE_DB);');

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, '--no-open', ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOST: '127.0.0.1', PORT: '4747' }
  });
}

it('accepts inline values, including an equals sign in the database path', () => {
  const result = run('--db=usage=a.db', '--port=5999');
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('usage=a.db');
  expect(result.stdout).toMatch(/:5999\b|Port 5999 was busy/);
});

it('tries another port when the requested one is busy', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing TCP address');
    const result = run('-p', String(address.port), '-h', '127.0.0.1');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Port ${address.port} was busy, using`);
  } finally {
    server.close();
  }
});

it('reports an unavailable bind address without retrying ports', () => {
  const result = run('--host', '203.0.113.1');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('EADDRNOTAVAIL');
  expect(result.stderr).not.toContain('Nothing free');
});

it.each([
  ['--unknown', '--unknown'],
  ['--db', '--db'],
  ['--db=', '--db'],
  ['--host=-bad', '--host'],
  ['--port=70000', '70000']
])('rejects %s before startup', (arg, expected) => {
  const result = run(arg);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(expected);
  expect(result.stdout).toBe('');
});

it.skipIf(process.platform === 'win32')('keeps running when no browser opener is installed', () => {
  const result = spawnSync(process.execPath, [cli, '--open'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: root, HOST: '127.0.0.1', PORT: '4747' }
  });
  expect(result.status).toBe(0);
  const url = result.stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  expect(url).toBeDefined();
  expect(result.stderr).toContain(`Open ${url} in your browser`);
});
