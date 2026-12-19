#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

// node:sqlite is still flagged experimental on Node 22 and the notice helps nobody here
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name !== 'ExperimentalWarning') console.warn(warning);
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

const HELP = `
  aiusage ${pkg.version}

  Usage
    $ aiusage [options]

  Options
    -p, --port <n>    Port to listen on, or the next free one (default 4747)
    -h, --host <ip>   Address to bind (default 127.0.0.1)
        --db <path>   Where to keep the usage database
        --open        Open a browser once it is up
        --no-open     Never open a browser
    -v, --version     Print the version
        --help        Print this
`;

let args;
try {
  args = parseArgs({
    strict: true,
    options: {
      port: { type: 'string', short: 'p' },
      host: { type: 'string', short: 'h' },
      db: { type: 'string' },
      open: { type: 'boolean' },
      'no-open': { type: 'boolean' },
      version: { type: 'boolean', short: 'v' },
      help: { type: 'boolean' }
    }
  }).values;
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

if (args.help) {
  console.log(HELP);
  process.exit(0);
}
if (args.version) {
  console.log(pkg.version);
  process.exit(0);
}

const host = args.host ?? process.env.HOST ?? '127.0.0.1';
if (!host || host.startsWith('-')) {
  console.error('Invalid --host. Supply a bind address after -h or use --help for usage.');
  process.exit(1);
}
const asked = args.port ?? process.env.PORT ?? '4747';
const wanted = Number(asked);
if (args.db !== undefined) {
  if (!args.db) {
    console.error('Supply a path after --db.');
    process.exit(1);
  }
  process.env.AIUSAGE_DB = args.db;
}

if (!Number.isInteger(wanted) || wanted < 1 || wanted > 65535) {
  console.error(`${asked} is not a port. Pick a number between 1 and 65535.`);
  process.exit(1);
}

const free = (port) =>
  new Promise((done, reject) => {
    const probe = createServer()
      .once('error', (error) => {
        if (error.code === 'EADDRINUSE') done(false);
        else reject(error);
      })
      .once('listening', () => probe.close(() => done(true)))
      .listen(port, host);
  });

let port = wanted;
try {
  while (port <= Math.min(65535, wanted + 20) && !(await free(port))) port += 1;
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (port > Math.min(65535, wanted + 20)) {
  console.error(`Nothing free between ${wanted} and ${port - 1}. Try another with --port.`);
  process.exit(1);
}
if (port !== wanted) console.log(`Port ${wanted} was busy, using ${port}`);

process.env.HOST = host;
process.env.PORT = String(port);

const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
const url = `http://${shown.includes(':') ? `[${shown}]` : shown}:${port}`;
await import(resolve(root, 'build', 'index.js'));
console.log(`\n  Token usage dashboard is on ${url}\n`);

const wantsBrowser = args.open || (process.stdout.isTTY && !args['no-open']);
if (wantsBrowser) {
  const opener =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  const browser = spawn(opener, [url], {
    stdio: 'ignore',
    detached: true,
    shell: process.platform === 'win32'
  });
  browser.once('error', () => console.warn(`Open ${url} in your browser`));
  browser.unref();
}
