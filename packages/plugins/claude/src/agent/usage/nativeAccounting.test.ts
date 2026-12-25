import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { isRecord } from '@happier-dev/plugin-sdk';
import { createClaudeExternalSessionsContribution } from '../surfaces/sessions/external/contribution.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
it('preserves distinct native record keys when assistant inference identity is unavailable', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'native-session.jsonl'), ['record-a', 'record-b'].map((uuid) => JSON.stringify({
    type: 'assistant', sessionId: 'native-session', uuid, timestamp: '2026-01-01T00:00:00.000Z',
    message: { model: 'claude-sonnet-4-20250514', usage: { input_tokens: 10, output_tokens: 2 } },
  }) + '\n').join(''));
  const result = await createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } }).readAccounting?.({
    source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal,
  });
  if (!result?.ok || result.value.outcome !== 'advanced') throw new Error('Accounting setup failed');
  expect(result.value.observations.map((entry) => entry.observation.key)).toEqual(['record-a', 'record-b']);
  expect(result.value.coverage.complete).toBe(false);
  expect(result.value.observations.map((entry) => entry.inferenceId)).toEqual([undefined, undefined]);
});
it.each(['success', 'error_max_turns'])('marks a recognized %s result incomplete when its whole-call counters are missing', async (subtype) => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'native-session.jsonl'), JSON.stringify({ type: 'result', subtype,
    session_id: 'native-session', uuid: 'native-result', timestamp: '2026-01-01T00:00:00.000Z',
    usage: { input_tokens: 10, output_tokens: 2 }, total_cost_usd: 0.1 }) + '\n');
  expect(await createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } }).readAccounting?.({
    source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal,
  })).toMatchObject({ ok: true, value: { coverage: { complete: false }, observations: [] } });
});
it('preserves the native whole-call estimate without attributing a multi-model summary to one model', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'native-session.jsonl'), JSON.stringify({ type: 'result', subtype: 'success',
    session_id: 'native-session', uuid: 'native-result', timestamp: '2026-01-01T00:00:00.000Z',
    usage: { input_tokens: 1, output_tokens: 1 }, total_cost_usd: 0.1,
    modelUsage: { 'claude-sonnet-4-6': { inputTokens: 10, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      'claude-haiku-4-5': { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } }) + '\n');
  expect(await createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } }).readAccounting?.({
    source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal,
  })).toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: false }, observations: [
    { nativeSessionId: 'native-session', observation: { modelId: null,
      tokens: { total: 12 }, cost: { reportedUsd: 0.1 } } },
  ] } });
});
it('reads Claude assistant accounting through its existing live codec without transcript disclosure', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'native-session.jsonl'), JSON.stringify({ type: 'assistant', sessionId: 'native-session', uuid: 'native-record', cwd: '/native/claude-project',
    timestamp: '2026-01-01T00:00:00.000Z', message: { id: 'native-inference', model: 'claude-sonnet-4-20250514',
      content: [{ type: 'text', text: 'PRIVATE_TRANSCRIPT' }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 } } }) + '\n');
  const result = await createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } }).readAccounting?.({
    source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal, deadlineAtMs: Date.now() + 30_000, maxSerializedBytes: 100_000,
  });
  expect(result).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ nativeSessionId: 'native-session', inferenceId: 'native-inference',
    sessionSourceFields: { projectId: 'project' },
    accounting: { inputIncludesCache: false, outputIncludesReasoning: true },
    project: { rootPath: '/native/claude-project' },
    observation: { provider: 'claude', tokens: { total: 20, input: 10, output: 5, cacheRead: 3, cacheWrite: 2 } } }] } });
  expect(JSON.stringify(result)).not.toContain('PRIVATE_TRANSCRIPT');
  expect(JSON.stringify(result)).not.toContain(configDir);
});
it('goes on in each conversation when Claude only touches a log, and reads a rewritten one again', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  const reply = (sessionId: string, id: string) => JSON.stringify({ type: 'assistant', sessionId, uuid: `record-${id}`, cwd: '/project',
    timestamp: '2026-01-01T00:00:00.000Z', message: { id, model: 'claude-opus-5', usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n';
  const log = (sessionId: string) => join(dir, `${sessionId}.jsonl`);
  const contribution = createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } });
  const read = async (cursor?: string) => {
    const result = await contribution.readAccounting?.({ source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal, ...(cursor ? { cursor } : {}) });
    if (!result?.ok || result.value.outcome !== 'advanced') throw new Error(`Expected an advanced read, got ${JSON.stringify(result)}`);
    return { cursor: result.value.nextCursor, ids: result.value.observations.map(row => row.inferenceId), isComplete: result.value.coverage.complete };
  };
  for (const id of ['quiet', 'rewritten', 'touched']) await writeFile(log(id), reply(id, `${id}-1`) + reply(id, `${id}-2`));
  const first = await read();
  expect(first).toMatchObject({ ids: ['quiet-1', 'quiet-2', 'rewritten-1', 'rewritten-2', 'touched-1', 'touched-2'], isComplete: true });
  await utimes(log('touched'), new Date(2_000_000_000_000), new Date(2_000_000_000_000));
  const touched = await read(first.cursor);
  expect(touched).toMatchObject({ ids: [], isComplete: true });
  await appendFile(log('touched'), reply('touched', 'touched-3'));
  await writeFile(log('rewritten'), reply('rewritten', 'rewritten-1'));
  expect(await read(touched.cursor)).toMatchObject({ ids: ['rewritten-1', 'touched-3'], isComplete: true });
});
it('stays exact when Claude deletes an old log that was read to its end, and not before', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  const log = (sessionId: string) => join(dir, `${sessionId}.jsonl`);
  const replies = (sessionId: string, count: number) => Array.from({ length: count }, (_, index) => JSON.stringify({ type: 'assistant', sessionId,
    uuid: `record-${sessionId}-${index}`, cwd: '/project', timestamp: '2026-01-01T00:00:00.000Z',
    message: { id: `${sessionId}-${index}`, model: 'claude-opus-5', usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n').join('');
  const contribution = createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } });
  const read = async (cursor?: string) => {
    const result = await contribution.readAccounting?.({ source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal, ...(cursor ? { cursor } : {}) });
    if (!result?.ok || result.value.outcome !== 'advanced') throw new Error(`Expected an advanced read, got ${JSON.stringify(result)}`);
    return { cursor: result.value.nextCursor, rows: result.value.observations.length, coverage: result.value.coverage };
  };
  await writeFile(log('a-long'), replies('a-long', 1500)); await writeFile(log('b-old'), replies('b-old', 2));
  const half = await read();
  expect(half.coverage).toEqual({ complete: false, reason: 'reading' });
  let whole = half; let rows = half.rows;
  while (whole.coverage.reason === 'reading') { whole = await read(whole.cursor); rows += whole.rows; }
  expect({ rows, coverage: whole.coverage }).toEqual({ rows: 1502, coverage: { complete: true } });
  await rm(log('a-long')); await rm(log('b-old'));
  expect(await read(whole.cursor)).toMatchObject({ rows: 0, coverage: { complete: true } });
  expect(await read(half.cursor)).toMatchObject({ rows: 0, coverage: { complete: false, reason: 'native_history_left_unread' } });
});
it('leaves out the replies a forked conversation copied from the one it came from', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  const reply = (id: string, fields: object) => JSON.stringify({ type: 'assistant', sessionId: 'fork', uuid: `record-${id}`, cwd: '/project',
    timestamp: '2026-01-02T00:00:00.000Z', message: { id, model: 'claude-opus-5', usage: { input_tokens: 10, output_tokens: 5 } }, ...fields }) + '\n';
  await writeFile(join(dir, 'fork.jsonl'), reply('copied', { forkedFrom: { sessionId: 'first', messageUuid: 'first-record' } }) + reply('own', {}));
  expect(await createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } }).readAccounting?.({
    source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal, deadlineAtMs: Date.now() + 30_000, maxSerializedBytes: 100_000,
  })).toMatchObject({ ok: true, value: { coverage: { complete: true }, observations: [{ nativeSessionId: 'fork', inferenceId: 'own' }] } });
});

it('counts a reply that Claude wrote again into a branched conversation for the first one', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  // Claude names the branch in sessionId and leaves the first conversation in session_id.
  const reply = (id: string, sessionId: string, writtenIn: string, usage: object = { input_tokens: 10, output_tokens: 5 }) => ({ type: 'assistant', sessionId, session_id: writtenIn, uuid: `record-${id}`, cwd: '/project',
    timestamp: '2026-01-02T00:00:00.000Z', message: { id, model: 'claude-opus-5', usage } });
  const log = (name: string, records: readonly object[]) => appendFile(join(dir, `${name}.jsonl`), records.map(record => JSON.stringify(record) + '\n').join(''));
  let cursor: string | undefined;
  const read = async () => {
    const result = await createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } }).readAccounting?.({ ...(cursor ? { cursor } : {}),
      source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal, deadlineAtMs: Date.now() + 30_000, maxSerializedBytes: 100_000,
    });
    if (!result?.ok || result.value.outcome !== 'advanced') throw new Error('Reading the logs failed');
    cursor = result.value.nextCursor;
    return result.value.observations.map(({ nativeSessionId, inferenceId }) => `${nativeSessionId}: ${inferenceId}`).sort();
  };
  const clear = (sessionId: string) => ({ type: 'user', sessionId, uuid: 'clear', message: { role: 'user', content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>' } });
  await log('first', [reply('shared', 'first', 'first')]);
  await log('branch', [reply('shared', 'branch', 'first'), reply('own', 'branch', 'branch')]);
  // Claude sets some copies to 0 and leaves only their details. Whether read before or after the first log, they say nothing about the reply.
  const emptied = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    cache_creation: { ephemeral_1h_input_tokens: 4 }, output_tokens_details: { thinking_tokens: 3 } };
  for (const name of ['a-zero', 'z-zero']) await log(name, [reply('shared', name, 'first', emptied)]);
  // A helper started from another one has such copies in its own log, without naming where they came from.
  await log('z-helper', [{ ...reply('shared', 'first', 'first', emptied), session_id: undefined, isSidechain: true }]);
  await log('cleared', [clear('cleared')]);
  expect(await read()).toEqual(['branch: own', 'first: shared', 'first: shared']);

  // After /clear and /branch, Claude goes on under a new id in a new log, but session_id keeps the old one until Claude ends.
  await log('cleared', [reply('after-clear', 'cleared', 'first'), reply('resumed', 'cleared', 'cleared')]);
  await log('fork', [{ ...reply('shared', 'fork', 'first'), forkedFrom: { sessionId: 'first', messageUuid: 'record-shared' } }, reply('after-branch', 'fork', 'first')]);
  // The log doesn't say which conversation a branched reply after /clear came from, so that one still counts twice.
  await log('cleared-branch', [clear('cleared-branch'), reply('after-clear', 'cleared-branch', 'first'), reply('resumed', 'cleared-branch', 'cleared')]);
  expect(await read()).toEqual(['cleared-branch: after-clear', 'cleared: after-clear', 'cleared: resumed', 'cleared: resumed', 'fork: after-branch']);
});

it('takes the thinking part from records that report it and leaves it unknown in older ones', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-accounting-')); roots.push(configDir);
  const dir = join(configDir, 'projects', 'project'); await mkdir(dir, { recursive: true });
  // Claude Code 2.1.339 as captured; older versions wrote the same record without output_tokens_details.
  const captured: unknown = (await readFile(new URL('../surfaces/sessions/external/__fixtures__/claude-2.1.339-initial.jsonl', import.meta.url), 'utf8'))
    .split('\n').filter(Boolean).map(line => JSON.parse(line)).find(record => record.message?.usage?.output_tokens_details);
  if (!isRecord(captured) || !isRecord(captured.message) || !isRecord(captured.message.usage)) throw new Error('The capture holds an assistant record');
  const { message } = captured;
  const { output_tokens_details: _details, ...older } = captured.message.usage;
  const record = (id: string, usage: unknown) => ({ ...captured, uuid: id, message: { ...message, id, usage } });
  await writeFile(join(dir, `${String(captured.sessionId)}.jsonl`), [
    record('older', older), record('newer', { ...message.usage as object, output_tokens: 50, output_tokens_details: { thinking_tokens: 30 } }),
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const result = await createClaudeExternalSessionsContribution({ env: { CLAUDE_CONFIG_DIR: configDir } }).readAccounting?.({
    source: { kind: 'claudeConfig', configDir }, signal: new AbortController().signal,
  });
  expect(result).toMatchObject({ ok: true, value: { observations: [
    { inferenceId: 'older', observation: { tokens: { input: 20, output: 5, reasoning: null, total: 25 } } },
    { inferenceId: 'newer', observation: { tokens: { input: 20, output: 50, reasoning: 30, total: 70 } } },
  ] } });
});
