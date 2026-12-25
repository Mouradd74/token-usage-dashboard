import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { db, writeMeta } from './db';
import { isLineEnd, readLines } from './read';
import { SOURCES } from './sources';
import type { Parsed, Source } from './sources/types';
import { describe, report, resolve } from './problems';

export type SourceStat = {
  id: string;
  label: string;
  root: string;
  present: boolean;
  unreadable?: boolean;
  files: number;
  events: number;
};

type FileRow = {
  path: string;
  size: number;
  mtime: number;
  events: number;
  state: string | null;
};

type Part = { parsed: Parsed; size: number; events: number };

let running: Promise<SourceStat[]> | null = null;
let last: SourceStat[] = [];
let finishedAt = 0;

async function listFiles(source: Source): Promise<string[] | null> {
  if ('load' in source) return stat(source.root).then(() => [source.root]);
  const roots = source.subdirs?.map((dir) => join(source.root, dir)) ?? [source.root];
  const files: string[] = [];
  let found = false;
  for (const root of roots) {
    try {
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      found = true;
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(source.ext))
          files.push(join(entry.parentPath, entry.name));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return found ? files : null;
}

/** Transcripts only ever grow, so a file carries on from where the last scan stopped */
async function* readParts(
  source: Source,
  path: string,
  size: number,
  cached?: FileRow
): AsyncGenerator<Part> {
  if ('load' in source) {
    const parsed = source.load(path);
    yield { parsed, size, events: parsed.events.length };
    return;
  }
  const resume = cached?.state && (await isLineEnd(path, cached.size)) ? cached : null;
  let state = JSON.parse(resume?.state ?? '{}');
  let events = resume?.events ?? 0;
  for await (const { text, end } of readLines(path, resume?.size)) {
    const parsed = source.parse(path, text, state);
    state = parsed.state;
    events += parsed.events.length;
    yield { parsed, size: end, events };
  }
}

const INSERT =
  'insert into events (id, tool, model, session, project, ts, day, dow, hour, input, output,' +
  ' cache_read, cache_write, cache_write_long, reasoning, subagent)' +
  ' values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)' +
  ' on conflict(id) do update set input = max(input, excluded.input),' +
  ' output = max(output, excluded.output), cache_read = max(cache_read, excluded.cache_read),' +
  ' cache_write = max(cache_write, excluded.cache_write),' +
  ' cache_write_long = max(cache_write_long, excluded.cache_write_long),' +
  ' reasoning = max(reasoning, excluded.reasoning),' +
  ' subagent = coalesce(excluded.subagent, subagent)';

const INSERT_NAME =
  'insert into names (tool, session, name) values (?, ?, ?)' +
  ' on conflict(tool, session) do update set name = excluded.name';

const INSERT_WINDOW =
  'insert into windows (id, tool, label, used_percent, window_minutes, resets_at, detail, seen_at)' +
  ' values (?, ?, ?, ?, ?, ?, ?, ?) on conflict(id) do update set' +
  ' used_percent = excluded.used_percent, resets_at = excluded.resets_at,' +
  ' detail = excluded.detail, seen_at = excluded.seen_at where excluded.seen_at >= windows.seen_at';

async function scanSource(source: Source): Promise<SourceStat> {
  const state: SourceStat = {
    id: source.id,
    label: source.label,
    root: source.root,
    present: true,
    files: 0,
    events: 0
  };

  const problem = `source:${source.id}`;
  let paths: string[] | null;
  try {
    paths = await listFiles(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      report({
        id: problem,
        level: 'warn',
        scope: source.label,
        message: `Could not read ${source.root}`,
        hint: describe(error)
      });
      return { ...state, present: false, unreadable: true };
    }
    paths = null;
  }
  resolve(problem);
  if (!paths) return { ...state, present: false };

  const handle = db();
  const known = new Map(
    (
      handle
        .prepare('select path, size, mtime, events, state from files where tool = ?')
        .all(source.id) as FileRow[]
    ).map((row) => [row.path, row])
  );
  const insert = handle.prepare(INSERT);
  const insertFork = handle.prepare(
    INSERT + ', session = excluded.session, project = excluded.project'
  );
  const removeReplay = handle.prepare('delete from events where tool = ? and id = ? and ts = ?');
  const insertWindow = handle.prepare(INSERT_WINDOW);
  const insertName = handle.prepare(INSERT_NAME);
  const touch = handle.prepare(
    'insert into files (path, tool, size, mtime, events, scanned_at, state)' +
      ' values (?, ?, ?, ?, ?, ?, ?) on conflict(path) do update set size = excluded.size,' +
      ' mtime = excluded.mtime, events = excluded.events, scanned_at = excluded.scanned_at,' +
      ' state = excluded.state'
  );

  let failures = 0;
  const now = Date.now();

  const save = (path: string, mtime: number, { parsed, size, events }: Part) => {
    handle.exec('begin');
    for (const replay of parsed.replays ?? []) {
      removeReplay.run(source.id, replay.id, replay.ts);
    }
    const upsert = parsed.state?.forkedAt ? insertFork : insert;
    for (const event of parsed.events) {
      const at = new Date(event.ts);
      upsert.run(
        event.id,
        source.id,
        event.model,
        event.session,
        event.project,
        event.ts,
        localDay(at),
        at.getDay(),
        at.getHours(),
        event.input,
        event.output,
        event.cache_read,
        event.cache_write,
        event.cache_write_long ?? 0,
        event.reasoning,
        event.subagent === undefined ? null : Number(event.subagent)
      );
    }
    for (const [session, name] of Object.entries(parsed.names ?? {})) {
      insertName.run(source.id, session, name);
    }
    for (const window of parsed.windows ?? []) {
      insertWindow.run(
        window.id,
        source.id,
        window.label,
        window.used_percent,
        window.window_minutes,
        window.resets_at,
        window.detail,
        window.seen_at
      );
    }
    const state = parsed.state ? JSON.stringify(parsed.state) : null;
    touch.run(path, source.id, size, mtime, events, now, state);
    handle.exec('commit');
  };

  for (const path of paths) {
    state.files += 1;
    let size = 0;
    let mtime = 0;
    try {
      const info = await stampOf(source, path);
      size = info.size;
      mtime = info.mtime;
    } catch {
      continue;
    }

    try {
      // Older checkpoints cannot distinguish replayed counts. Reread
      // available Codex files once, keeping rows from transcripts that are gone.
      let cached = known.get(path);
      if (
        source.id === 'codex' &&
        cached &&
        JSON.parse(cached.state ?? '{}').forkedAt === undefined
      ) {
        cached = undefined;
      }
      if (cached && cached.size === size && cached.mtime === mtime) {
        state.events += cached.events;
        continue;
      }

      let events = 0;
      for await (const part of readParts(source, path, size, cached)) {
        save(path, mtime, part);
        events = part.events;
      }
      state.events += events;
    } catch (error) {
      try {
        handle.exec('rollback');
      } catch {
        // a parse that fell over before `begin` has nothing open
      }
      failures += 1;
      if (failures === 1) {
        report({
          id: `scan:${source.id}`,
          level: 'warn',
          scope: source.label,
          message: `Could not read ${path}`,
          hint: describe(error)
        });
      }
    }
  }

  if (!failures) resolve(`scan:${source.id}`);
  if (state.files && !state.events) {
    report({
      id: `empty:${source.id}`,
      level: 'warn',
      scope: source.label,
      message: `Found ${state.files} files under ${source.root} but no usage in any of them`,
      hint: 'The format may have moved on. Open an issue with a sample and we will follow it.'
    });
  } else {
    resolve(`empty:${source.id}`);
  }
  return state;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Local, not UTC, so a day on the calendar is the day the user had. */
export const localDay = (at: Date) =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

async function statOf(path: string) {
  const info = await stat(path);
  return { size: info.size, mtime: Math.round(info.mtimeMs) };
}

/** A database's newest rows sit in its -wal until a checkpoint */
async function stampOf(source: Source, path: string) {
  const main = await statOf(path);
  if (!('load' in source)) return main;
  const wal = await statOf(`${path}-wal`).catch(() => ({ size: 0, mtime: 0 }));
  return { size: main.size + wal.size, mtime: Math.max(main.mtime, wal.mtime) };
}

async function run(): Promise<SourceStat[]> {
  const stats: SourceStat[] = [];
  for (const source of SOURCES) stats.push(await scanSource(source));
  last = stats;
  finishedAt = Date.now();
  writeMeta('scanned_at', String(finishedAt));
  return stats;
}

/** One at a time, and rows outlive their files on purpose */
export function scan(): Promise<SourceStat[]> {
  if (!running) running = run().finally(() => (running = null));
  return running;
}

export const scanState = () => ({ sources: last, scannedAt: finishedAt, busy: running !== null });
