import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { claudeCode } from '../src/lib/server/sources/claude';
import { codex } from '../src/lib/server/sources/codex';
import { opencode } from '../src/lib/server/sources/opencode';

const claudeLine = (id: string, usage: Record<string, unknown>, extra = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: '2026-09-08T10:00:00.000Z',
    sessionId: 'session-a',
    cwd: '/work/thing',
    message: { id, model: 'claude-opus-5', usage },
    ...extra
  });

describe('the Claude Code reader', () => {
  it('keeps the largest value seen for a message that was rewritten as it streamed', () => {
    const text = [
      claudeLine('msg_1', { input_tokens: 4, output_tokens: 10, cache_read_input_tokens: 100 }),
      claudeLine('msg_1', { input_tokens: 4, output_tokens: 260, cache_read_input_tokens: 100 })
    ].join('\n');

    const { events } = claudeCode.parse('/x.jsonl', text);

    expect(events).toHaveLength(2);
    expect(events[0].id).toBe(events[1].id);
    expect(Math.max(...events.map((event) => event.output))).toBe(260);
  });

  it('takes the session from the line, so a subagent transcript is not its own session', () => {
    const text = claudeLine('msg_2', { output_tokens: 5 }, { sessionId: 'parent-session' });
    const { events } = claudeCode.parse('/parent/subagents/agent-ff.jsonl', text);

    expect(events[0].session).toBe('parent-session');
    expect(events[0].project).toBe('/work/thing');
  });

  it('prefers a name somebody typed over the one Claude guessed, whatever the order', () => {
    const title = (type: string, field: string, value: string) =>
      JSON.stringify({ type, [field]: value, sessionId: 'session-a' });
    const text = [
      title('custom-title', 'customTitle', 'maintain'),
      title('ai-title', 'aiTitle', 'Fixing the thing')
    ].join('\n');

    expect(claudeCode.parse('/x.jsonl', text).names).toEqual({ 'session-a': 'maintain' });
  });

  it('remembers a typed name when only a guessed one was added since', () => {
    const typed = JSON.stringify({ type: 'custom-title', customTitle: 'maintain', sessionId: 'a' });
    const guessed = JSON.stringify({ type: 'ai-title', aiTitle: 'Fixing things', sessionId: 'a' });
    const { state } = claudeCode.parse('/x.jsonl', typed);

    expect(claudeCode.parse('/x.jsonl', guessed, state).names).toEqual({ a: 'maintain' });
  });

  it('flags subagent lines so their share can be told apart', () => {
    const text = [
      claudeLine('msg_4', { output_tokens: 5 }),
      claudeLine('msg_5', { output_tokens: 5 }, { isSidechain: true })
    ].join('\n');

    expect(claudeCode.parse('/x.jsonl', text).events.map((event) => event.subagent)).toEqual([
      false,
      true
    ]);
  });

  it('keeps the hour-long part of a cache write apart, since it bills higher', () => {
    const text = claudeLine('msg_6', {
      cache_creation_input_tokens: 300,
      cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 }
    });

    expect(claudeCode.parse('/x.jsonl', text).events[0]).toMatchObject({
      cache_write: 300,
      cache_write_long: 200
    });
  });

  it('skips synthetic models and anything without usage', () => {
    const text = [
      JSON.stringify({ type: 'user', message: { content: 'hello' } }),
      claudeLine('msg_3', { output_tokens: 9 }).replace('claude-opus-5', '<synthetic>')
    ].join('\n');

    expect(claudeCode.parse('/x.jsonl', text).events).toEqual([]);
  });
});

const rollout = (turns: [number, number][], repeatLast = false) => {
  const lines = [
    JSON.stringify({
      type: 'session_meta',
      timestamp: '2026-09-08T09:00:00.000Z',
      payload: { session_id: 'roll-1', cwd: '/work/api' }
    }),
    JSON.stringify({
      type: 'turn_context',
      timestamp: '2026-09-08T09:00:01.000Z',
      payload: { model: 'gpt-5.6-sol' }
    })
  ];

  let running = { input: 0, output: 0 };
  for (const [input, output] of turns) {
    running = { input: running.input + input, output: running.output + output };
    lines.push(
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-09-08T09:01:00.000Z',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: {
              input_tokens: input,
              cached_input_tokens: 0,
              output_tokens: output
            },
            total_token_usage: {
              input_tokens: running.input,
              output_tokens: running.output,
              total_tokens: running.input + running.output
            }
          },
          rate_limits: {
            primary: { used_percent: 12, window_minutes: 300, resets_at: 1788922768 },
            plan_type: 'plus'
          }
        }
      })
    );
    if (repeatLast && input === turns[turns.length - 1][0]) lines.push(lines[lines.length - 1]);
  }
  return lines.join('\n');
};

describe('the Codex reader', () => {
  it('skips replayed counts and windows across chunks but keeps the fork identity', () => {
    const header = JSON.stringify({
      type: 'session_meta',
      timestamp: '2026-09-08T09:01:00.000Z',
      payload: { id: 'child', forked_from_id: 'roll-1', cwd: '/work/fork', history_mode: 'legacy' }
    });
    const start = codex.parse('/child.jsonl', header);
    const replay = rollout([[10, 2]]).replace('09:01:00.000', '09:01:00.999');
    const copied = codex.parse('/child.jsonl', replay, start.state);
    expect(copied.events).toEqual([]);
    expect(copied.windows).toEqual([]);

    const own = rollout([[20, 3]])
      .split('\n')
      .at(-1)!
      .replace('09:01:00.000', '09:01:01.000');
    const next = codex.parse('/child.jsonl', own, copied.state);
    expect(next.events).toMatchObject([{ session: 'child', project: '/work/fork', output: 3 }]);
    expect(next.windows).toHaveLength(1);
  });

  it('ignores the last copied total even if Codex repeats it in a later chunk', () => {
    const header = JSON.stringify({
      type: 'session_meta',
      timestamp: '2026-09-08T09:01:00.000Z',
      payload: { id: 'child', forked_from_id: 'parent' }
    });
    const count = rollout([[10, 2]])
      .split('\n')
      .at(-1)!;
    const initial = codex.parse(
      '/fork.jsonl',
      header + '\n' + count.replace('09:01:00', '09:00:59')
    );
    expect(initial.events).toEqual([]);
    const later = codex.parse('/fork.jsonl', count.replace('09:01:00', '09:01:05'), initial.state);
    expect(later.events).toEqual([]);
    expect(later.windows).toEqual([]);
  });

  it('counts the repeated token_count at the end of a rollout only once', () => {
    const once = codex.parse(
      '/r.jsonl',
      rollout([
        [10, 2],
        [20, 3]
      ])
    );
    const twice = codex.parse(
      '/r.jsonl',
      rollout(
        [
          [10, 2],
          [20, 3]
        ],
        true
      )
    );

    const ids = new Set(twice.events.map((event) => event.id));
    expect(ids.size).toBe(once.events.length);
  });

  it('splits cached input out of the input count so it is not billed twice', () => {
    const text = rollout([[10, 2]]).replace('"cached_input_tokens":0', '"cached_input_tokens":6');
    const [event] = codex.parse('/r.jsonl', text).events;

    expect(event.input).toBe(4);
    expect(event.cache_read).toBe(6);
    expect(event.model).toBe('gpt-5.6-sol');
    expect(event.project).toBe('/work/api');
  });

  it('reads the plan windows that ride along with every count', () => {
    const { windows } = codex.parse('/r.jsonl', rollout([[10, 2]]));

    expect(windows?.[0]).toMatchObject({
      label: 'Codex 5-hour',
      used_percent: 12,
      detail: 'plus plan'
    });
  });
});

describe('event identity across files', () => {
  it('will not merge two rollouts that both restart their running total', () => {
    const text = rollout([[10, 2]]);
    const first = codex.parse('/s/rollout-2026-09-08T09-00-00-abc.jsonl', text);
    const second = codex.parse('/s/rollout-2026-09-08T11-00-00-def.jsonl', text);

    expect(first.events[0].id).not.toBe(second.events[0].id);
  });

  it('falls back to the rollout name when a file has lost its session header', () => {
    const text = rollout([[10, 2]])
      .split('\n')
      .filter((line) => !line.includes('session_meta'))
      .join('\n');
    const { events } = codex.parse('/s/rollout-2026-09-08T09-00-00-abc.jsonl', text);

    expect(events[0].session).toBe('rollout-2026-09-08T09-00-00-abc');
  });
});

describe('the OpenCode reader', () => {
  const tokens = { input: 10, output: 20, reasoning: 5, cache: { read: 100, write: 1 } };
  const assistant = (model: string, created: number) => ({
    role: 'assistant',
    providerID: 'openai',
    modelID: model,
    time: { created },
    path: { cwd: '/work/old' },
    tokens
  });

  const build = () => {
    const path = join(mkdtempSync(join(tmpdir(), 'opencode-')), 'opencode.db');
    const db = new DatabaseSync(path);
    db.exec(`
      pragma journal_mode = wal;
      create table session (id text, directory text, version text);
      create table message (id text, session_id text, data text);
      create table session_v2 (id text, directory text, version text);
      create table session_message (id text, session_id text, type text, data text);
    `);
    const run = (sql: string, ...values: string[]) => db.prepare(sql).run(...values);
    run("insert into session values ('ses_old', '/work/old', '1.3.17')");
    run("insert into session values ('ses_new', '/work/old', '1.19.6')");
    run("insert into session_v2 values ('ses_new', '/work/new', '1.19.6')");
    run("insert into session values ('ses_mid', '/work/mid', '1.19.6')");
    const v1 = (id: string, session: string, data: object) =>
      run('insert into message values (?, ?, ?)', id, session, JSON.stringify(data));
    v1('msg_a', 'ses_old', assistant('gpt-5', 1_700_000_000_000));
    v1('msg_b', 'ses_new', assistant('gpt-5.5', 1_800_000_000_000));
    v1('msg_c', 'ses_new', { role: 'user', time: { created: 1_800_000_000_000 } });
    const v2 = (id: string, type: string, data: object, session = 'ses_new') =>
      run(
        'insert into session_message values (?, ?, ?, ?)',
        id,
        session,
        type,
        JSON.stringify(data)
      );
    const model = { id: 'gpt-5.5', providerID: 'openai' };
    v2('msg_b', 'assistant', { model, time: { created: 1_800_000_000_000 }, tokens });
    v2('msg_d', 'assistant', { model, time: { created: 1_800_000_100_000 }, tokens });
    v2('msg_e', 'assistant', { model, time: { created: 1_800_000_200_000 } });
    v2('msg_f', 'user', { time: { created: 1_800_000_000_000 } });
    v2('msg_g', 'assistant', { model, time: { created: 1_800_000_300_000 }, tokens }, 'ses_mid');
    db.close();
    return path;
  };

  it('reads both tables, and a message copied across keeps its one id', () => {
    const { events } = opencode.load(build());
    const ids = events.map((event) => event.id).sort();

    expect(ids).toEqual([
      'opencode:msg_a',
      'opencode:msg_b',
      'opencode:msg_b',
      'opencode:msg_d',
      'opencode:msg_g'
    ]);
    expect(events.find((event) => event.id === 'opencode:msg_d')).toMatchObject({
      model: 'openai/gpt-5.5',
      session: 'ses_new',
      project: '/work/new',
      cache_read: 100
    });
    expect(events.find((event) => event.id === 'opencode:msg_g')?.project).toBe('/work/mid');
  });

  it('adds reasoning back into output only for sessions begun on 1.4 or later', () => {
    const { events } = opencode.load(build());
    const output = (id: string) => events.find((event) => event.id === id)?.output;

    expect(output('opencode:msg_a')).toBe(20);
    expect(output('opencode:msg_d')).toBe(25);
    expect(output('opencode:msg_g')).toBe(25);
    expect(events.every((event) => event.reasoning === 5)).toBe(true);
  });

  it('still reads a closed database from a read-only folder, as a :ro mount gives it', () => {
    const path = build();
    chmodSync(dirname(path), 0o555);
    try {
      expect(opencode.load(path).events).toHaveLength(5);
    } finally {
      chmodSync(dirname(path), 0o755);
    }
  });
});
