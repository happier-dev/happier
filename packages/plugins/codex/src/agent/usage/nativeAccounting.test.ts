import type { AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { createWriteStream } from 'node:fs';
import { appendFile, mkdir, mkdtemp, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { createCodexExternalSessionsContribution } from '../surfaces/sessions/external/contribution.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

vi.mock(import('node:fs'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, createWriteStream: vi.fn(fs.createWriteStream) };
});

it('discovers and accounts a compressed-only rollout once, then replays a replacement without duplicating observations', async () => {
  const homePath = await realpath(await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')));
  roots.push(homePath);
  const dir = join(homePath, 'archived_sessions');
  await mkdir(dir);
  const file = join(dir, 'rollout.jsonl');
  const records = [
    { type: 'session_meta', payload: { id: 'native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'token_usage_record', timestamp: '2026-01-01T00:00:01.000Z', payload: {
      thread_id: 'native', response_id: 'inference', model: 'gpt-5.4',
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
    } },
  ].map(record => JSON.stringify(record) + '\n').join('');
  await writeFile(`${file}.zst`, zstdCompressSync(records));
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const request = accountingRequest(homePath);
  expect(await contribution.resolveSource?.(request)).toMatchObject({ ok: true, value: { accountingSource: {
    discoveredFileCount: 1, watchFileChanges: { files: [`${file}.zst`] },
  } } });
  const first = await contribution.readAccounting?.(request);
  expect(first).toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: true }, observations: [
    { inferenceId: 'inference', observation: { tokens: { total: 12 } } },
  ] } });
  if (!first?.ok || first.value.outcome !== 'advanced') throw new Error('Missing accounting cursor');
  await expect(contribution.readAccounting?.({ ...request, cursor: first.value.nextCursor, changedFiles: [`${file}.zst`] }))
    .resolves.toEqual({ ok: true, value: { outcome: 'unchanged' } });
  await writeFile(file, records);
  const fresh = await contribution.readAccounting?.(request);
  if (!fresh?.ok || fresh.value.outcome !== 'advanced') throw new Error('Missing plain accounting cursor');
  expect(fresh.value.observations).toEqual(first.value.observations);
  expect(await contribution.resolveSource?.(request)).toMatchObject({ ok: true, value: { accountingSource: {
    discoveredFileCount: 1, watchFileChanges: { files: [file] },
  } } });
  await expect(contribution.readAccounting?.({ ...request, cursor: first.value.nextCursor, changedFiles: [file] }))
    .resolves.toMatchObject({ ok: true, value: { outcome: 'advanced', observations: first.value.observations, coverage: { complete: true } } });
  await expect(contribution.readAccounting?.({ ...request, cursor: fresh.value.nextCursor, changedFiles: [`${file}.zst`] }))
    .resolves.toEqual({ ok: true, value: { outcome: 'unchanged' } });
});

it.each(['append', 'create'] as const)('reads only the named log after an %s in a history folder that the home links', async kind => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')));
  roots.push(base);
  const homePath = join(base, 'profile');
  const history = join(base, 'history');
  await mkdir(homePath);
  await mkdir(history);
  await symlink(history, join(homePath, 'sessions'), 'junction');
  const reply = (id: string) => JSON.stringify({ type: 'token_usage_record', timestamp: '2026-01-01T00:00:01.000Z', payload: {
    thread_id: id, response_id: `reply-${id}`, model: 'gpt-5.4', usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
  } }) + '\n';
  await writeFile(join(history, 'rollout-first.jsonl'), reply('first'));
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const request = accountingRequest(homePath);
  const initial = await contribution.readAccounting?.(request);
  if (!initial?.ok || initial.value.outcome !== 'advanced') throw new Error('Missing accounting cursor');
  const { nextCursor: cursor } = initial.value;

  const name = kind === 'append' ? 'rollout-first.jsonl' : 'rollout-live.jsonl';
  await appendFile(join(history, name), reply('live'));
  const source = await contribution.resolveSource?.(request);
  const watched = source?.ok ? source.value.accountingSource?.watchFileChanges?.files : undefined;
  const changedFiles = watched?.filter(path => path.endsWith(name));
  expect(changedFiles).toEqual([join(history, name)]);
  const full = await contribution.readAccounting?.({ ...request, cursor });
  expect(full).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'reply-live' }] } });

  // Only a read of the whole history would find this one.
  await writeFile(join(history, 'rollout-unnamed.jsonl'), reply('unnamed'));
  expect(await contribution.readAccounting?.({ ...request, cursor, changedFiles })).toEqual(full);
});

it('resumes bounded archive pages using the plain rollout’s legacy observation keys', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-'));
  roots.push(homePath);
  const dir = join(homePath, 'sessions');
  await mkdir(dir);
  const file = join(dir, 'rollout.jsonl');
  const records = [
    { type: 'session_meta', payload: { id: 'legacy-native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    ...Array.from({ length: 11 }, (_, index) => ({
      type: 'token_usage_record', timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index + 1)).toISOString(),
      payload: { thread_id: 'legacy-native', response_id: `inference-${index}`, model: 'gpt-5.4',
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } },
    })),
    { type: 'event_msg', timestamp: '2026-01-01T00:00:12.000Z', payload: {
      type: 'token_count', info: { total_token_usage: { input_tokens: 120, output_tokens: 24 } },
    } },
  ].map(record => JSON.stringify(record) + '\n').join('');
  await writeFile(file, records);
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const request = accountingRequest(homePath);
  const original = await contribution.readAccounting?.(request);
  if (!original?.ok || original.value.outcome !== 'advanced') throw new Error('Missing plain accounting cursor');
  const maxSerializedBytes = Buffer.byteLength(JSON.stringify(original)) - 1;
  const partial = await contribution.readAccounting?.({ ...request, maxSerializedBytes });
  if (!partial?.ok || partial.value.outcome !== 'advanced') throw new Error('Missing partial plain accounting cursor');
  expect(partial.value.coverage).toEqual({ complete: false, reason: 'reading' });
  await writeFile(`${file}.zst`, zstdCompressSync(records));
  await rm(file);
  const writes = vi.mocked(createWriteStream);
  writes.mockClear();
  const archived = await contribution.readAccounting?.({ ...request, cursor: original.value.nextCursor, changedFiles: [`${file}.zst`] });
  expect(archived).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [], coverage: original.value.coverage } });
  if (!archived?.ok || archived.value.outcome !== 'advanced') throw new Error('Missing converted accounting cursor');
  for (let wake = 0; wake < 4; wake++) {
    await expect(contribution.readAccounting?.({ ...request, cursor: archived.value.nextCursor, changedFiles: [`${file}.zst`] }))
      .resolves.toEqual({ ok: true, value: { outcome: 'unchanged' } });
  }
  const continued = await contribution.readAccounting?.({ ...request, cursor: partial.value.nextCursor, changedFiles: [`${file}.zst`] });
  if (!continued?.ok || continued.value.outcome !== 'advanced') throw new Error('Missing continued archive accounting cursor');
  expect([...partial.value.observations, ...continued.value.observations]).toEqual(original.value.observations);
  const first = await contribution.readAccounting?.({ ...request, maxSerializedBytes });
  if (!first?.ok || first.value.outcome !== 'advanced') throw new Error('Missing bounded archive page');
  expect(first.value.coverage).toEqual({ complete: false, reason: 'reading' });
  const last = await contribution.readAccounting?.({ ...request, maxSerializedBytes, cursor: first.value.nextCursor });
  if (!last?.ok || last.value.outcome !== 'advanced') throw new Error('Missing final archive page');
  expect(last.value.coverage).toEqual(original.value.coverage);
  expect([...first.value.observations, ...last.value.observations]).toEqual(original.value.observations);
  await expect(contribution.readAccounting?.({ ...request, cursor: last.value.nextCursor }))
    .resolves.toEqual({ ok: true, value: { outcome: 'unchanged' } });
  expect(writes.mock.results.map(result => result.value.bytesWritten)).toEqual([Buffer.byteLength(records)]);
  await writeFile(`${file}.zst`, zstdCompressSync(records.replace('"input_tokens":120', '"input_tokens":121')));
  const rewritten = await contribution.readAccounting?.({ ...request, cursor: original.value.nextCursor, changedFiles: [`${file}.zst`] });
  if (!rewritten?.ok || rewritten.value.outcome !== 'advanced') throw new Error('Missing rewritten archive');
  expect(rewritten.value.coverage).toEqual(original.value.coverage);
  expect(rewritten.value.observations.slice(0, -1)).toEqual(original.value.observations.slice(0, -1));
  expect(rewritten.value.observations.at(-1)?.observation.tokens?.input).toBe(121);
});

it('collects every compressed accounting file while keeping only the last scratch view', async () => {
  const homePath = await realpath(await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')));
  roots.push(homePath);
  const directory = join(homePath, 'archived_sessions');
  await mkdir(directory);
  const inferenceIds = Array.from({ length: 16 }, (_, index) => `inference-${index}`);
  const files = await Promise.all(inferenceIds.map(async (inferenceId, index) => {
    const records = [
      { type: 'session_meta', payload: { id: inferenceId }, timestamp: '2026-01-01T00:00:00.000Z' },
      { type: 'token_usage_record', timestamp: '2026-01-01T00:00:01.000Z', payload: {
        thread_id: inferenceId, response_id: inferenceId, model: 'gpt-5.4',
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      } },
    ].map(record => JSON.stringify(record) + '\n').join('');
    await writeFile(join(directory, `rollout-${String(index).padStart(2, '0')}.jsonl.zst`), zstdCompressSync(records));
    return Buffer.byteLength(records);
  }));
  const writes = vi.mocked(createWriteStream);
  writes.mockClear();
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const result = await contribution.readAccounting?.(accountingRequest(homePath));
  if (!result?.ok || result.value.outcome !== 'advanced') throw new Error('Missing accounting result');
  expect(result.value.observations.map(row => row.inferenceId)).toEqual(inferenceIds);
  expect(writes.mock.results.map(result => result.value.bytesWritten)).toEqual(files);
  const scratchSizes = await Promise.all(writes.mock.calls.map(([path]) =>
    stat(path).then(info => info.size, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return 0;
    })));
  expect(scratchSizes.filter(Boolean)).toEqual([files.at(-1)]);
});

async function unavailableHostOperation(): Promise<never> {
  throw new Error('Native accounting fixtures only provide the local file store');
}

function accountingRequest(homePath: string): AgentExternalSessionsReadAccountingRequest {
  return {
    source: { kind: 'codexHome', home: 'user', homePath },
    signal: new AbortController().signal,
    managedEndpointRead: unavailableHostOperation,
    ripgrep: { run: unavailableHostOperation },
    exec: {
      agentCli: { checkReadiness: unavailableHostOperation },
      systemTools: { resolve: unavailableHostOperation },
      prepareNativeSocketDirectory: unavailableHostOperation,
      withSpawnAdmission: unavailableHostOperation,
      run: unavailableHostOperation,
      spawn: unavailableHostOperation,
      clients: { connectJsonRpc: unavailableHostOperation, spawn: unavailableHostOperation },
    },
  };
}

it('replays measured zero explicitly while preserving omitted native counters and billing as unknown', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  await writeFile(join(dir, 'rollout.jsonl'), [
    { type: 'session_meta', payload: { id: 'native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'token_usage_record', payload: { thread_id: 'native', response_id: 'partial', model: 'gpt-5.4',
      usage: { input_tokens: 0 } }, timestamp: '2026-01-01T00:00:01.000Z' },
    { type: 'token_usage_record', payload: { thread_id: 'native', response_id: 'zero', model: 'gpt-5.4',
      usage: { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0,
        reasoning_output_tokens: 0, total_tokens: 0 } }, timestamp: '2026-01-01T00:00:02.000Z' },
  ].map(record => JSON.stringify(record) + '\n').join(''));
  const result = await createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } }).readAccounting?.(accountingRequest(homePath));
  expect(result).toMatchObject({ ok: true, value: { observations: [
    { inferenceId: 'partial', observation: { tokens: { input: 0, output: null, cacheRead: null, cacheWrite: null, reasoning: null, total: null }, cost: null } },
    { inferenceId: 'zero', observation: { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
      cost: { reportedUsd: null, estimatedUsd: 0 } } },
  ] } });
});
it('retains separate legacy records when a rewritten source reuses a native Session and byte position', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  const file = join(dir, 'rollout.jsonl');
  const snapshot = (input: number, timestamp: string) => [
    { type: 'session_meta', payload: { id: 'codex-native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'turn_context', payload: { turn_id: 'turn-native', model: 'gpt-5' }, timestamp: '2026-01-01T00:00:01.000Z' },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, output_tokens: 2 } } }, timestamp },
  ].map((record) => JSON.stringify(record) + '\n').join('');
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const request = accountingRequest(homePath);
  await writeFile(file, snapshot(100, '2026-01-01T00:00:02.000Z'));
  const initial = await contribution.readAccounting?.(request);
  if (!initial?.ok || initial.value.outcome !== 'advanced') throw new Error('Initial accounting failed');
  const metadata = await contribution.resolveSource?.(request);
  expect(metadata).toMatchObject({ ok: true, value: { accountingSource: { accountingSources: ['codex-native-accounting'] } } });
  expect(initial.value.observations[0].observation.source).toBe('codex-native-accounting');
  await writeFile(file, snapshot(10, '2026-01-01T00:00:03.000Z'));
  const replaced = await contribution.readAccounting?.({ ...request, cursor: initial.value.nextCursor });
  if (!replaced?.ok || replaced.value.outcome !== 'advanced') throw new Error('Source replay failed');
  expect(initial.value.observations[0]?.observation.tokens?.total).toBe(102);
  expect(replaced.value.observations[0]?.observation.tokens?.total).toBe(12);
  expect(replaced.value.observations[0]?.observation.key).not.toBe(initial.value.observations[0]?.observation.key);
  expect(replaced.value.observations[0]?.inferenceId).toBeUndefined();
});
it('rejects last-only active-context usage instead of treating it as a paid inference delta', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  await writeFile(join(dir, 'rollout.jsonl'), [
    { type: 'session_meta', payload: { id: 'codex-native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } }, timestamp: '2026-01-01T00:00:02.000Z' },
  ].map((value) => JSON.stringify(value) + '\n').join(''));
  expect(await createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } }).readAccounting?.(accountingRequest(homePath)))
    .toMatchObject({ ok: true, value: { coverage: { complete: false }, observations: [] } });
});
it('uses the pinned modern recorder native thread and response identities with its authoritative total', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'archived_sessions'); await mkdir(dir);
  await writeFile(join(dir, 'rollout.jsonl'), [
    { type: 'session_meta', payload: { id: 'root-native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'turn_context', payload: { turn_id: 'turn_1', model: 'gpt-5' }, timestamp: '2026-01-01T00:00:01.000Z' },
    { type: 'token_usage_record', payload: { thread_id: 'paid-thread', session_id: 'root-native', response_id: 'resp_1', turn_id: 'turn_1',
      usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 123 } }, timestamp: '2026-01-01T00:00:02.000Z' },
  ].map((value) => JSON.stringify(value) + '\n').join(''));
  expect(await createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } }).readAccounting?.(accountingRequest(homePath)))
    .toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: true }, observations: [
    { nativeSessionId: 'paid-thread', inferenceId: 'resp_1', accounting: { inputIncludesCache: true, outputIncludesReasoning: true },
      observation: { scope: 'turn_delta', key: 'resp_1', tokens: { input: 100, output: 20, cacheRead: 40, reasoning: 5, total: 123 } } },
  ] } });
});
it('retains a native paid record without assigning another turn or thread model', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  await writeFile(join(dir, 'rollout.jsonl'), [
    { type: 'session_meta', payload: { id: 'root-native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'turn_context', payload: { turn_id: 'coding-turn', model: 'gpt-5' }, timestamp: '2026-01-01T00:00:01.000Z' },
    { type: 'token_usage_record', payload: { thread_id: 'other-thread', response_id: 'resp_other', turn_id: 'other-turn',
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } }, timestamp: '2026-01-01T00:00:02.000Z' },
  ].map((value) => JSON.stringify(value) + '\n').join(''));
  expect(await createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } }).readAccounting?.(accountingRequest(homePath)))
    .toMatchObject({ ok: true, value: { outcome: 'advanced', coverage: { complete: false }, observations: [
    { nativeSessionId: 'other-thread', inferenceId: 'resp_other', observation: { modelId: null, cost: null, tokens: { total: 12 } } },
  ] } });
});
it('accounts the legacy counter grammar without adding cached input or reasoning twice', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  const usage = { input_tokens: 100, output_tokens: 20, cached_input_tokens: 40, reasoning_output_tokens: 5 };
  await writeFile(join(dir, 'rollout.jsonl'), [
    { type: 'session_meta', payload: { id: 'codex-native', cwd: '/native/codex-project' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'turn_context', payload: { turn_id: 'turn-native', model: 'gpt-5' }, timestamp: '2026-01-01T00:00:01.000Z' },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } }, timestamp: '2026-01-01T00:00:02.000Z' },
  ].map((value) => JSON.stringify(value) + '\n').join(''));
  const result = await createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } }).readAccounting?.({
    ...accountingRequest(homePath), deadlineAtMs: Date.now() + 30_000, maxSerializedBytes: 100_000,
  });
  expect(result).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ nativeSessionId: 'codex-native',
    accounting: { inputIncludesCache: true, outputIncludesReasoning: true },
    project: { rootPath: '/native/codex-project' },
    observation: { provider: 'codex', tokens: { total: 120, input: 100, output: 20, cacheRead: 40, reasoning: 5 } } }] } });
});

it('counts only its own tokens for a conversation that continues the running total of the one it was forked from', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  const file = join(dir, 'rollout.jsonl');
  const usage = (input_tokens: number, cached_input_tokens: number, output_tokens: number) =>
    ({ input_tokens, cached_input_tokens, output_tokens, total_tokens: input_tokens + output_tokens });
  const count = (total: object, last: object, second: number) => JSON.stringify({ type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } }, timestamp: `2026-01-01T00:00:0${second}.000Z` }) + '\n';
  await writeFile(file, JSON.stringify({ type: 'session_meta', payload: { id: 'fork', forked_from_id: 'parent' }, timestamp: '2026-01-01T00:00:00.000Z' }) + '\n'
    + count(usage(9_100, 8_050, 520), usage(100, 50, 20), 1));
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const request = accountingRequest(homePath);
  const first = await contribution.readAccounting?.(request);
  if (!first?.ok || first.value.outcome !== 'advanced') throw new Error('Fork accounting failed');
  expect(first.value.observations).toMatchObject([
    { nativeSessionId: 'fork', parentNativeSessionId: 'parent', observation: { tokens: { input: 100, cacheRead: 50, output: 20, total: 120 } } },
  ]);
  // The starting point is remembered between reads.
  await appendFile(file, count(usage(9_300, 8_150, 560), usage(200, 100, 40), 2));
  expect(await contribution.readAccounting?.({ ...request, cursor: first.value.nextCursor })).toMatchObject({ ok: true, value: { observations: [
    { observation: { tokens: { input: 300, cacheRead: 150, output: 60, total: 360 } } },
  ] } });
});

/** Codex ids are UUIDv7: they begin with the time they were made. */
const idMadeAt = (second: number, tail = 'a') => {
  const time = (Date.UTC(2026, 0, 1) + second * 1_000).toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-${tail.repeat(12)}`;
};
const usageOf = (input_tokens: number, output_tokens: number) => ({ input_tokens, output_tokens, total_tokens: input_tokens + output_tokens });
const atSecond = (second: number) => new Date(Date.UTC(2026, 0, 1) + second * 1_000).toISOString();
const totalAt = (second: number, total: object, last?: object) => ({ type: 'event_msg', timestamp: atSecond(second),
  payload: { type: 'token_count', info: { total_token_usage: total, ...(last ? { last_token_usage: last } : {}) } } });
async function readRollouts(...rollouts: object[][]) {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  for (const [index, records] of rollouts.entries()) {
    await writeFile(join(dir, `rollout-${index}.jsonl`), records.map(value => JSON.stringify(value) + '\n').join(''));
  }
  const result = await createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } }).readAccounting?.(accountingRequest(homePath));
  if (!result?.ok || result.value.outcome !== 'advanced') throw new Error('Accounting failed');
  return result.value.observations;
}

it('leaves out the history an older Codex copied into a forked conversation, however long the copy took', async () => {
  const parent = idMadeAt(0), fork = idMadeAt(100);
  const reply = (thread_id: string, response_id: string, second: number, usage: object) => ({ type: 'token_usage_record', timestamp: atSecond(second),
    payload: { thread_id, response_id, usage } });
  const own = [reply(parent, 'resp_parent', 10, usageOf(500, 40)), totalAt(10, usageOf(900, 90), usageOf(500, 40))];
  const observations = await readRollouts([
    { type: 'session_meta', payload: { id: parent, cwd: '/parent' }, timestamp: atSecond(0) },
    totalAt(5, usageOf(400, 50), usageOf(400, 50)), ...own,
  ], [
    { type: 'session_meta', payload: { id: fork, forked_from_id: parent, cwd: '/fork' }, timestamp: atSecond(100) },
    { type: 'session_meta', payload: { id: parent, cwd: '/parent' }, timestamp: atSecond(100) },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: idMadeAt(1) }, timestamp: atSecond(100) },
    { type: 'turn_context', payload: { turn_id: idMadeAt(1), model: 'gpt-5' }, timestamp: atSecond(100) },
    // Some older turns have an id without a time.
    { type: 'turn_context', payload: { turn_id: 'f0000000-0000-4000-8000-000000000000', model: 'gpt-5' }, timestamp: atSecond(100) },
    totalAt(100, usageOf(400, 50), usageOf(400, 50)),
    // Writing a long copy pauses for seconds.
    ...own.map(record => ({ ...record, timestamp: atSecond(108) })),
    { type: 'event_msg', payload: { type: 'task_started', turn_id: idMadeAt(110) }, timestamp: atSecond(110) },
    { type: 'turn_context', payload: { turn_id: idMadeAt(110), model: 'gpt-5' }, timestamp: atSecond(110) },
    totalAt(119, usageOf(1_000, 110), usageOf(100, 20)),
  ]);
  expect(observations.filter(({ inferenceId }) => inferenceId)).toMatchObject([
    { nativeSessionId: parent, observedAt: Date.parse(atSecond(10)), observation: { tokens: { total: 540 } } },
  ]);
  expect(observations.filter(({ nativeSessionId }) => nativeSessionId === fork)).toMatchObject([
    { project: { rootPath: '/fork' }, observation: { tokens: { input: 100, output: 20, total: 120 } } },
  ]);
  expect(observations).toHaveLength(4);
});

it('leaves out the end of a history that Codex copied into a helper without saying whose it is', async () => {
  const parent = idMadeAt(0), fork = idMadeAt(100);
  const observations = await readRollouts([
    { type: 'session_meta', payload: { id: fork, forked_from_id: parent, parent_thread_id: parent }, timestamp: atSecond(100) },
    // The copy begins in the middle of a turn of the parent.
    totalAt(100, usageOf(9_000, 400), usageOf(800, 40)),
    { type: 'event_msg', payload: { type: 'task_started', turn_id: idMadeAt(50) }, timestamp: atSecond(100) },
    totalAt(100, usageOf(9_500, 450), usageOf(500, 50)),
    { type: 'event_msg', payload: { type: 'task_started', turn_id: idMadeAt(101) }, timestamp: atSecond(100) },
    totalAt(105, usageOf(9_600, 470), usageOf(100, 20)),
  ]);
  expect(observations).toMatchObject([{ nativeSessionId: fork, observation: { tokens: { input: 100, output: 20, total: 120 } } }]);
});

it('goes on counting when Codex continues from an earlier running total', async () => {
  const observations = await readRollouts([
    { type: 'session_meta', payload: { id: idMadeAt(0) }, timestamp: atSecond(0) },
    totalAt(1, usageOf(1_000, 100), usageOf(1_000, 100)),
    totalAt(2, usageOf(5_000, 500), usageOf(4_000, 400)),
    // Reopened with the first total, then from the start, then at its context limit.
    totalAt(3, usageOf(1_200, 130), usageOf(200, 30)),
    totalAt(4, usageOf(1_500, 170), usageOf(300, 40)),
    totalAt(5, usageOf(50, 5), usageOf(50, 5)),
    totalAt(6, { input_tokens: 0, output_tokens: 0, total_tokens: 9_000 }, usageOf(0, 0)),
    totalAt(7, usageOf(70, 7), usageOf(70, 7)),
  ]);
  expect(observations.map(({ observation: { tokens } }) => [tokens?.input, tokens?.output, tokens?.total])).toEqual([
    [1_000, 100, 1_100], [5_000, 500, 5_500], [5_200, 530, 5_730], [5_500, 570, 6_070], [5_550, 575, 6_125], [5_550, 575, 6_125], [5_620, 582, 6_202],
  ]);
});

it('drains a bounded backfill of running totals to an exact end', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'sessions'); await mkdir(dir);
  await writeFile(join(dir, 'rollout.jsonl'), [
    { type: 'session_meta', payload: { id: 'legacy-native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    { type: 'turn_context', payload: { turn_id: 'turn-native', model: 'gpt-5' }, timestamp: '2026-01-01T00:00:00.500Z' },
    ...Array.from({ length: 12 }, (_, index) => ({
      type: 'event_msg', timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index + 1)).toISOString(),
      payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 10 * (index + 1), output_tokens: 2 } } },
    })),
  ].map(record => JSON.stringify(record) + '\n').join(''));

  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const request = accountingRequest(homePath);
  const all = await contribution.readAccounting?.(request);
  if (!all?.ok || all.value.outcome !== 'advanced') throw new Error('Legacy accounting setup failed');
  expect(all.value.observations).toHaveLength(12);
  expect(all.value.coverage).toEqual({ complete: true });

  const maxSerializedBytes = Buffer.byteLength(JSON.stringify(all)) - 1;
  const first = await contribution.readAccounting?.({ ...request, maxSerializedBytes });
  if (!first?.ok || first.value.outcome !== 'advanced') throw new Error('Expected bounded legacy accounting');
  expect(first.value.coverage).toEqual({ complete: false, reason: 'reading' });
  expect(first.value.observations.length).toBeLessThan(all.value.observations.length);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(maxSerializedBytes);
  const last = await contribution.readAccounting?.({ ...request, maxSerializedBytes, cursor: first.value.nextCursor });
  if (!last?.ok || last.value.outcome !== 'advanced') throw new Error('Expected remaining legacy accounting');
  expect(last.value.coverage).toEqual(all.value.coverage);
  expect([...first.value.observations, ...last.value.observations]).toEqual(all.value.observations);
  expect(last.value.nextCursor).toBe(all.value.nextCursor);
});
it.each(['', '.zst'])('goes on in each log while others are touched or rewritten (rollout.jsonl%s)', async extension => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'archived_sessions'); await mkdir(dir);
  const write = (name: string, totals: readonly number[]) => {
    const records = [{ type: 'session_meta', payload: { id: name }, timestamp: '2026-01-01T00:00:00.000Z' },
      ...totals.map((input, index) => ({ type: 'event_msg', timestamp: `2026-01-01T00:00:0${index + 1}.000Z`,
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, output_tokens: 0 } } } }))]
      .map(record => JSON.stringify(record) + '\n').join('');
    return writeFile(join(dir, `rollout-${name}.jsonl${extension}`), extension ? zstdCompressSync(records) : records);
  };
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const read = async (cursor?: string) => {
    const result = await contribution.readAccounting?.({ ...accountingRequest(homePath), ...(cursor ? { cursor } : {}) });
    if (!result?.ok || result.value.outcome !== 'advanced') throw new Error(`Expected an advanced read, got ${JSON.stringify(result)}`);
    return { cursor: result.value.nextCursor, rows: result.value.observations.map(row => `${row.nativeSessionId}:${row.observation.tokens?.input}`) };
  };
  await write('quiet', [10, 20]); await write('rewritten', [30, 40]); await write('touched', [50, 60]);
  const first = await read();
  expect(first.rows).toEqual(['quiet:10', 'quiet:20', 'rewritten:30', 'rewritten:40', 'touched:50', 'touched:60']);
  await utimes(join(dir, `rollout-touched.jsonl${extension}`), new Date(2_000_000_000_000), new Date(2_000_000_000_000));
  await write('rewritten', [31, 41]);
  expect((await read(first.cursor)).rows).toEqual(['rewritten:31', 'rewritten:41']);
});
it.each(['', '.zst'])('stays exact when a rollout goes after it was read to its end, and not before (rollout.jsonl%s)', async extension => {
  const homePath = await mkdtemp(join(tmpdir(), 'happier-codex-accounting-')); roots.push(homePath);
  const dir = join(homePath, 'archived_sessions'); await mkdir(dir);
  const records = [{ type: 'session_meta', payload: { id: 'native' }, timestamp: '2026-01-01T00:00:00.000Z' },
    ...Array.from({ length: 2000 }, (_, index) => ({ type: 'token_usage_record', timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index + 1)).toISOString(),
      payload: { thread_id: 'native', response_id: `reply-${index}`, model: 'gpt-5.4', usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } }))]
    .map(record => JSON.stringify(record) + '\n').join('');
  const file = join(dir, `rollout.jsonl${extension}`);
  await writeFile(file, extension ? zstdCompressSync(records) : records);
  const contribution = createCodexExternalSessionsContribution({ env: { CODEX_HOME: homePath } });
  const read = async (cursor?: string) => {
    const result = await contribution.readAccounting?.({ ...accountingRequest(homePath), ...(cursor ? { cursor } : {}) });
    if (!result?.ok || result.value.outcome !== 'advanced') throw new Error(`Expected an advanced read, got ${JSON.stringify(result)}`);
    return { cursor: result.value.nextCursor, rows: result.value.observations.length, coverage: result.value.coverage };
  };
  const half = await read();
  expect(half.coverage).toEqual({ complete: false, reason: 'reading' });
  let whole = half; let rows = half.rows;
  while (whole.coverage.reason === 'reading') { whole = await read(whole.cursor); rows += whole.rows; }
  expect({ rows, coverage: whole.coverage }).toEqual({ rows: 2000, coverage: { complete: true } });
  await rm(file);
  expect(await read(whole.cursor)).toMatchObject({ rows: 0, coverage: { complete: true } });
  expect(await read(half.cursor)).toMatchObject({ rows: 0, coverage: { complete: false, reason: 'native_history_left_unread' } });
});
