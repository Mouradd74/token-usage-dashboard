import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config';
import { db } from './db';
import { describe, report, resolve } from './problems';
import { settings } from './settings';

const ENDPOINT = 'https://api.anthropic.com/api/oauth/usage';

const LABELS: Record<string, [string, number]> = {
  five_hour: ['Claude 5-hour', 300],
  seven_day: ['Claude 7-day', 10080],
  seven_day_opus: ['Claude 7-day (Opus)', 10080],
  seven_day_sonnet: ['Claude 7-day (Sonnet)', 10080],
  seven_day_oauth_apps: ['Claude 7-day (apps)', 10080]
};

type Window = { used_percentage?: number; utilization?: number; resets_at?: string | number };

const KEYCHAIN = " On a Mac your login is in the Keychain, which this can't read.";

const EVERY = 10 * 60_000;
const AFTER_429 = 30 * 60_000;
let nextAt = 0;
let limitedUntil = 0;

function forget(kept: string[] = []): void {
  const holes = kept.map(() => '?').join(', ');
  db()
    .prepare(`delete from windows where tool = 'claude-code' and id not in (${holes})`)
    .run(...kept);
}

const percent = (window: Window) => window.used_percentage ?? window.utilization;

function resets(window: Window): number | null {
  if (!window.resets_at) return null;
  const at =
    typeof window.resets_at === 'number'
      ? new Date(window.resets_at * 1000)
      : new Date(window.resets_at);
  return Number.isNaN(at.getTime()) ? null : at.getTime();
}

async function token(): Promise<string> {
  const path = join(config.claudeDir, '.credentials.json');
  const raw = JSON.parse(await readFile(path, 'utf8'));
  const oauth = raw.claudeAiOauth ?? raw.oauth ?? raw;
  const access = oauth.accessToken ?? oauth.access_token;
  if (!access) throw new Error(`no OAuth access token in ${path}`);
  return access;
}

/** Asked far less often than the scan runs, as the endpoint rate-limits */
export async function refreshClaudeWindows(force = false): Promise<void> {
  if (!settings().claudeWindows) {
    resolve('windows:claude');
    return forget();
  }
  const now = Date.now();
  if (now < limitedUntil || (!force && now < nextAt)) return;
  nextAt = now + EVERY;

  try {
    const response = await fetch(ENDPOINT, {
      headers: {
        authorization: `Bearer ${await token()}`,
        'anthropic-beta': 'oauth-2025-04-20',
        accept: 'application/json'
      },
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error(`the usage endpoint answered ${response.status}`);

    const body = (await response.json()) as Record<string, Window>;
    const insert = db().prepare(
      'insert into windows (id, tool, label, used_percent, window_minutes, resets_at, detail,' +
        ' seen_at) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict(id) do update set' +
        ' used_percent = excluded.used_percent, resets_at = excluded.resets_at,' +
        ' seen_at = excluded.seen_at'
    );
    const seenAt = Date.now();
    const kept: string[] = [];

    for (const [key, [label, minutes]] of Object.entries(LABELS)) {
      const window = body[key];
      if (!window || percent(window) === undefined) continue;
      const id = `claude-${key}`;
      kept.push(id);
      insert.run(id, 'claude-code', label, percent(window)!, minutes, resets(window), '', seenAt);
    }
    if (!kept.length) throw new Error('the usage endpoint returned no windows we recognise');
    forget(kept);
    resolve('windows:claude');
  } catch (error) {
    const limited = describe(error).includes('429');
    if (limited) limitedUntil = Date.now() + AFTER_429;
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    report({
      id: 'windows:claude',
      level: 'info',
      scope: 'Claude',
      message: limited
        ? 'Anthropic is rate limiting the windows check'
        : 'Could not read your 5-hour and 7-day windows',
      hint: limited
        ? 'Trying again in half an hour. Anything shown is the last good read.'
        : `${describe(error)}. Sign in with Claude Code, or turn the check off in settings.${missing ? KEYCHAIN : ''}`
    });
  }
}
