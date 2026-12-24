import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
