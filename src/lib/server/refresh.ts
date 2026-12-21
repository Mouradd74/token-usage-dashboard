import { config } from './config';
import { db } from './db';
import { scan } from './scan';
import { refreshClaudeWindows } from './windows';
import { settings } from './settings';
import { describe, report, resolve } from './problems';

let timer: NodeJS.Timeout | null = null;

export async function refresh(force = false): Promise<void> {
  await Promise.all([
    scan().then(
      () => resolve('scan'),
      (error) =>
        report({
          id: 'scan',
          level: 'error',
          scope: 'Scan',
          message: 'The scan stopped early',
          hint: describe(error)
        })
    ),
    refreshClaudeWindows(force)
  ]);
}

/** Starts the rescans, or swaps them onto whatever interval is saved now */
export function schedule(): void {
  if (timer) clearInterval(timer);
  const every = Math.max(15, settings().scanIntervalSec) * 1000;
  timer = setInterval(() => void refresh(), every);
  timer.unref?.();
}

export function boot(): void {
  if (timer) return;
  try {
    db();
  } catch (error) {
    throw new Error(
      `Can't open the database at ${config.dbPath}: ${describe(error)}. Pass --db somewhere writable.`,
      { cause: error }
    );
  }
  schedule();
  void refresh();
}
