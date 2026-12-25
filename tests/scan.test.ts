import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readLines } from '../src/lib/server/read';

const claudeLine = (id: string, output: number) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: '2026-09-08T10:00:00.000Z',
    sessionId: 'session-a',
    cwd: '/work/thing',
    message: { id, model: 'claude-opus-5', usage: { output_tokens: output } }
  }) + '\n';

const codexLine = (type: string, payload: object) =>
  JSON.stringify({ type, timestamp: '2026-09-08T10:00:00.000Z', payload }) + '\n';

const codexCount = (total: number) =>
  codexLine('event_msg', {
    type: 'token_count',
    info: { last_token_usage: { output_tokens: 5 }, total_token_usage: { total_tokens: total } }
  });

let root: string;

/** A fresh copy of the modules, pointed at an empty home */
async function load() {
  vi.resetModules();
  const { scan } = await import('../src/lib/server/scan');
  const { db } = await import('../src/lib/server/db');
  const rows = (columns: string) =>
    db().prepare(`select ${columns} from events order by id`).all().map(Object.values);
  return { scan, rows };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aiusage-'));
  mkdirSync(join(root, 'projects'));
  mkdirSync(join(root, 'sessions'));
  process.env.AIUSAGE_DB = join(root, 'usage.db');
  process.env.AIUSAGE_CLAUDE_DIR = root;
  process.env.AIUSAGE_CODEX_DIR = root;
  process.env.AIUSAGE_OPENCODE_DIR = join(root, 'none');
});

it('distinguishes an unreadable root from a missing one and clears the warning on recovery', async () => {
  const projects = join(root, 'projects');
  renameSync(projects, join(root, 'saved'));
  const { scan } = await load();
  const { problems } = await import('../src/lib/server/problems');
  const claude = async () => (await scan()).find((stat) => stat.id === 'claude-code');
  expect(await claude()).toMatchObject({ present: false });
  expect(problems()).toEqual([]);

  // A file in place of a directory fails even when tests run as root.
  writeFileSync(projects, 'not a directory');
  expect(await claude()).toMatchObject({ unreadable: true });
  expect(problems()).toContainEqual(
    expect.objectContaining({ scope: 'Claude Code', message: expect.stringContaining(projects) })
  );
  renameSync(projects, join(root, 'file'));
  renameSync(join(root, 'saved'), projects);
  expect(await claude()).toMatchObject({ present: true });
  expect(problems()).toEqual([]);
});

describe('rescanning a transcript that grew', () => {
  it('reads only the lines added since the last scan', async () => {
    const path = join(root, 'projects', 'a.jsonl');
    const { scan, rows } = await load();
    writeFileSync(path, claudeLine('msg_1', 10));
    await scan();
    writeFileSync(path, readFileSync(path, 'utf8').replace(':10}', ':99}'));
    appendFileSync(path, claudeLine('msg_2', 20));
    await scan();

    expect(rows('output')).toEqual([[10], [20]]);
  });

  it('starts over when the file was cut and rewritten', async () => {
    const path = join(root, 'projects', 'a.jsonl');
    const { scan, rows } = await load();
    writeFileSync(path, claudeLine('msg_1', 10));
    await scan();
    writeFileSync(path, claudeLine('msg_longer', 30) + claudeLine('msg_2', 20));
    await scan();

    expect(rows('output')).toEqual([[10], [20], [30]]);
  });

  it('waits for the rest of a half-written line', async () => {
    const path = join(root, 'projects', 'a.jsonl');
    const { scan, rows } = await load();
    const line = claudeLine('msg_2', 20);
    writeFileSync(path, claudeLine('msg_1', 10) + line.slice(0, 40));
    await scan();
    appendFileSync(path, line.slice(40));
    await scan();

    expect(rows('output')).toEqual([[10], [20]]);
  });

  it('repairs a cached fork without dropping usage from missing transcripts', async () => {
    const path = join(root, 'sessions', 'fork.jsonl');
    const original = join(root, 'sessions', 'original.jsonl');
    const header = codexLine('session_meta', { id: 'child', forked_from_id: 'parent' });
    const parent = codexLine('session_meta', { id: 'parent' });
    const own = codexCount(10).replace('10:00:00', '10:00:05');
    writeFileSync(original, parent + codexCount(5));
    writeFileSync(path, header + parent + codexCount(5) + own);

    // Seed the cache as it looked when the reader counted the replay as new usage.
    const { scan, rows } = await load();
    const { codex } = await import('../src/lib/server/sources/codex');
    const parse = codex.parse;
    const old = vi.spyOn(codex, 'parse').mockImplementation((file, text) => {
      const result = parse(file, text.replace(header, ''));
      result.state = { session: 'parent', model: 'unknown', project: '' };
      return result;
    });
    await scan();
    old.mockRestore();
    expect(rows('id')).toHaveLength(3);
    renameSync(original, join(root, 'removed'));

    const upgraded = await load();
    await upgraded.scan();
    expect(upgraded.rows('id, session')).toEqual([
      ['codex:fork:10', 'child'],
      ['codex:original:5', 'parent']
    ]);
    await upgraded.scan();
    expect(upgraded.rows('id')).toHaveLength(2);
  });

  it('counts archived Codex sessions without counting moved rollouts twice', async () => {
    const archive = join(root, 'archived_sessions');
    mkdirSync(archive);
    const { scan, rows } = await load();
    writeFileSync(join(root, 'sessions', 'live.jsonl'), codexCount(5));
    writeFileSync(join(archive, 'old.jsonl'), codexCount(5));
    await scan();
    expect(rows('session')).toEqual([['live'], ['old']]);

    renameSync(join(root, 'sessions', 'live.jsonl'), join(archive, 'live.jsonl'));
    await scan();
    expect(rows('session')).toEqual([['live'], ['old']]);
  });

  it('reads the archive when no active Codex sessions directory exists', async () => {
    renameSync(join(root, 'sessions'), join(root, 'archived_sessions'));
    writeFileSync(join(root, 'archived_sessions', 'old.jsonl'), codexCount(5));
    const { scan, rows } = await load();
    await scan();
    expect(rows('session')).toEqual([['old']]);
  });

  it('remembers which model and project a Codex rollout was on', async () => {
    const path = join(root, 'sessions', 'r.jsonl');
    const { scan, rows } = await load();
    writeFileSync(
      path,
      codexLine('session_meta', { session_id: 'roll-1', cwd: '/work/api' }) +
        codexLine('turn_context', { model: 'gpt-5.6-sol' })
    );
    await scan();
    appendFileSync(path, codexCount(5));
    await scan();

    expect(rows('session, project, model')).toEqual([['roll-1', '/work/api', 'gpt-5.6-sol']]);
  });
});

it('keeps lines whole when they span several chunks', async () => {
  const path = join(root, 'long.jsonl');
  const lines = ['short', 'a much longer line with a £ and a 🐧 in it', 'tail'];
  writeFileSync(path, lines.join('\n'));

  const texts: string[] = [];
  for await (const { text } of readLines(path, 0, 7)) texts.push(text);

  expect(texts.join('')).toBe(lines.join('\n'));
  expect(texts.at(-1)).toBe('tail');
});
