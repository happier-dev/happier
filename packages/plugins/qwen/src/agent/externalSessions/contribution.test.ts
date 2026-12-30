import { appendFile, mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ExternalSessionCandidateV1Schema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { resolveTranscriptBodySemanticEvent } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { AgentExternalSessionsContribution, AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';
import { AgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/plugin-sdk/sessions/external';
import { activate, PLUGIN_MANIFEST } from '../../manifest.js';
import { body, jsonl, record, records, sessionId } from './__fixtures__/qwen0253.js';
import { createQwenExternalSessionsContribution } from './contribution.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'happier-qwen-reader-')); roots.push(root);
  const chats = join(root, 'projects', '-repo', 'chats'); await mkdir(chats, { recursive: true });
  const path = join(chats, `${sessionId}.jsonl`); await writeFile(path, jsonl());
  // Native stat timestamps carry sub-millisecond precision, unlike the wire.
  await utimes(path, 1_792_488_000.12345, 1_792_488_000.12345);
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  const reader = kit.registration('agents', 'qwen')?.externalSessions;
  expect(reader, 'Qwen must register its native transcript reader').toBeDefined();
  const request = { source: { kind: 'qwenRuntimeDir', runtimeDir: root }, signal: new AbortController().signal,
    maxItems: 100, maxSerializedBytes: 1_048_576,
    exec: {} as AgentExternalSessionsInvocation['exec'],
    ripgrep: { run: vi.fn(async () => ({ exitCode: 0, stdout: path + '\0', stderr: '' })) },
  };
  return { root, chats, path, kit, reader: reader as AgentExternalSessionsContribution, request };
}

describe('Qwen v0.29.7 native reader', () => {
  it('captures native /stats token records once from the Qwen usage ledger', async () => {
    const f = await fixture();
    try {
      const usage = join(f.root, 'usage');
      await mkdir(usage);
      const ledger = join(usage, 'token-usage-2026-12.jsonl');
      const observation = {
        schemaVersion: 1, id: 'legacy-record-key', executionId: 'native-response', timestamp: '2026-12-09T12:05:00Z',
        localDate: '2026-12-09', localMonth: '2026-12', sessionId, model: 'qwen3.8-max', authType: 'qwen-subscription',
        source: 'main', inputTokens: 120, outputTokens: 26, cachedTokens: 24, thoughtsTokens: 5, totalTokens: 146,
        apiDurationMs: 560,
      };
      await writeFile(ledger, `${JSON.stringify(observation)}\n`);
      await writeFile(join(usage, 'unrelated.jsonl'), `${JSON.stringify({ ...observation, executionId: 'other' })}\n`);
      expect(await f.reader.resolveSource(f.request)).toMatchObject({ ok: true, value: { accountingSource: {
        watchFileChanges: { files: [ledger] },
      } } });
      const first = await f.reader.readAccounting?.(f.request);
      expect(first).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{
        nativeSessionId: sessionId, inferenceId: 'native-response', observedAt: Date.parse(observation.timestamp),
        accounting: { inputIncludesCache: true, outputIncludesReasoning: true },
        observation: { modelId: 'qwen3.8-max', scope: 'turn_delta',
          tokens: { input: 120, output: 26, cacheRead: 24, reasoning: 5, total: 146 } },
      }] } });
      if (!first?.ok || first.value.outcome !== 'advanced') throw new Error('Expected the native usage cursor');
      expect(await f.reader.readAccounting?.({ ...f.request, cursor: first.value.nextCursor })).toEqual({ ok: true, value: { outcome: 'unchanged' } });
      await appendFile(ledger, `${JSON.stringify({ ...observation, id: 'new-record', executionId: 'new-response' })}\n`);
      const next = await f.reader.readAccounting?.({ ...f.request, cursor: first.value.nextCursor, changedFiles: [ledger] });
      expect(next).toMatchObject({ ok: true, value: { outcome: 'advanced', observations: [{ inferenceId: 'new-response' }] } });
    } finally { await f.kit.dispose(); }
  });

  it.each(['0.29.7', '0.30.1'])('browses, imports and follows two JSONL turns from Qwen %s without exposing permission context', async (version) => {
    // Captured from Qwen Code 0.29.7 against a loopback model, then resumed
    // using --continue. Only the temporary workspace path was normalized.
    const capture = await readFile(new URL('./__fixtures__/qwen-0.29.7.jsonl', import.meta.url), 'utf8');
    // Qwen v0.30.1's chatRecordingService still writes the same JSONL conversation
    // envelope for classic sessions. Keep the captured content and change only
    // the writer version to isolate the version-admission regression.
    const newline = capture.replaceAll('"version":"0.29.7"', `"version":"${version}"`).split(/(?<=\n)/);
    const firstTurn = newline.slice(0, 10).join('');
    const secondTurn = newline.slice(10).join('');
    const remoteSessionId = JSON.parse(newline[0]!).sessionId as string;
    const f = await fixture();
    try {
      const currentPath = join(f.chats, `${remoteSessionId}.jsonl`);
      await writeFile(currentPath, firstTurn);
      const request = { ...f.request, remoteSessionId, ripgrep: undefined! };
      expect.soft(await f.reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'Reader capture reply 1.' }))
        .toMatchObject({ ok: true, value: { contentCoverage: 'complete', candidates: [{ remoteSessionId }] } });
      expect.soft(await f.reader.listCandidates({ ...request, searchTarget: 'content', searchTerm: 'Effective permissions' }))
        .toMatchObject({ ok: true, value: { contentCoverage: 'complete', candidates: [] } });
      expect.soft(await f.reader.resolveLinkIdentity(request)).toMatchObject({ ok: true, value: { remoteSessionId } });
      const firstPage = await f.reader.pageTranscript({ ...request, direction: 'older' });
      expect.soft(firstPage).toMatchObject({ ok: true, value: { hasMore: false, items: [
        { raw: { role: 'user', content: { text: 'Reader capture question 1.' } } },
        { raw: { role: 'agent', content: { data: { message: 'Reader capture reply 1.' } } } },
      ] } });
      expect(firstPage.ok && firstPage.value.tailCursor).toEqual(expect.any(String));
      if (!firstPage.ok || !firstPage.value.tailCursor) return;
      expect(firstPage.value.truncated).toBeUndefined();
      await appendFile(currentPath, secondTurn);
      expect(await f.reader.readAfterTranscript({ ...request, cursor: firstPage.value.tailCursor }))
        .toMatchObject({ ok: true, value: { outcome: 'advanced', hasMore: false, items: [
          { raw: { role: 'user', content: { text: 'Reader capture question 2.' } } },
          { raw: { role: 'agent', content: { data: { message: 'Reader capture reply 2.' } } } },
        ] } });
    } finally { await f.kit.dispose(); }
  });
});

describe('Qwen v0.25.3 native reader', () => {
  it('preserves the scanner diagnostic for malformed UTF-8 in the page and tail', async () => {
    const f = await fixture();
    try {
      const request = { ...f.request, remoteSessionId: sessionId };
      const before = await f.reader.pageTranscript({ ...request, direction: 'older' });
      if (!before.ok || !before.value.tailCursor) throw new Error('Expected an intact Qwen tail');
      const { size } = await stat(f.path);
      await appendFile(f.path, Buffer.from([0xff, 0x0a]));
      const diagnostics = [{ code: 'malformed_source_utf8', severity: 'required', count: 1, positions: [size] }];
      expect.soft(await f.reader.pageTranscript({ ...request, direction: 'older' }))
        .toMatchObject({ ok: true, value: { diagnostics } });
      expect.soft(await f.reader.readAfterTranscript({ ...request, cursor: before.value.tailCursor }))
        .toMatchObject({ ok: true, value: { outcome: 'read_failed', diagnostics } });
    } finally { await f.kit.dispose(); }
  });
  it('projects prompt-derived titles without delivery metadata and preserves native custom titles', async () => {
    const f = await fixture();
    try {
      const prompt = renderSessionInputContextPromptV1({ inputProvenance: { v: 1, kind: 'host', producer: 'sessionAction' },
        transformedUserText: 'Find the missing allowance' });
      const user = record('u1', null, 'user', { message: { role: 'user', parts: [{ text: prompt }] } });
      await writeFile(f.path, jsonl([user]));
      expect(await f.reader.listCandidates(f.request)).toMatchObject({ ok: true,
        value: { candidates: [{ title: 'Find the missing allowance' }] } });
      await appendFile(f.path, jsonl([record('custom', 'u1', 'system', {
        subtype: 'custom_title', systemPayload: { title: 'A native custom title' },
      })]));
      expect(await f.reader.listCandidates(f.request)).toMatchObject({ ok: true,
        value: { candidates: [{ title: 'A native custom title' }] } });
    } finally { await f.kit.dispose(); }
  });
  it('honors native runtime-root precedence and keeps the admitted source pinned', async () => {
    const f = await fixture();
    try {
      const reader = createQwenExternalSessionsContribution({ env: { QWEN_RUNTIME_DIR: f.root, QWEN_HOME: join(f.root, 'other') } });
      const resolved = await reader.resolveSource({ ...f.request, source: { kind: 'qwenRuntimeDir' }, includeAccountingSource: false });
      expect(resolved).toEqual({ ok: true, value: { source: f.request.source } });
      expect(await createQwenExternalSessionsContribution({ env: { QWEN_HOME: f.root } }).resolveSource({ ...f.request, source: { kind: 'qwenRuntimeDir' }, includeAccountingSource: false }))
        .toEqual({ ok: true, value: { source: f.request.source } });
      expect(await reader.resolveSource({ ...f.request, includeAccountingSource: false })).toEqual(resolved);
    } finally { await f.kit.dispose(); }
  });
  it('registers a body search with decoded Unicode, long bodies and stable locators, excluding metadata and compression', async () => {
    const f = await fixture();
    try {
      const transcript = await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older' });
      expect(transcript.ok).toBe(true); if (!transcript.ok) return;
      expect(transcript.value.items.map(item => item.id)).toEqual(['u1', 'a1', 'tools:tool:call', 'result']);
      for (const item of transcript.value.items) {
        expect(AgentExternalSessionTranscriptRawRecordSchema.safeParse(item.raw).success).toBe(true);
        const derivedRole = item.raw.role === 'user' ? 'user'
          : resolveTranscriptBodySemanticEvent({ protocol: 'acp', body: item.raw.content })?.role;
        expect(derivedRole).toBeDefined();
        if (item.messageRole !== undefined && item.messageRole !== null) expect(item.messageRole).toBe(derivedRole);
      }
      expect(transcript.value.items[1]?.raw).toMatchObject({ content: { data: { message: body } } });
      for (const searchTerm of ['sapphire', '"quotes"\n東京 café', 'long visible body', 'visible tool emerald']) {
        const page = await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm });
        expect(page).toMatchObject({ ok: true, value: { contentCoverage: 'complete', candidates: [{ remoteSessionId: sessionId,
          match: { snippet: expect.stringContaining(searchTerm), sourceItemId: expect.any(String) } }] } });
        if (page.ok) {
          expect(ExternalSessionCandidateV1Schema.safeParse(page.value.candidates[0]).success).toBe(true);
          expect(transcript.value.items[page.value.candidates[0]!.match!.messageIndex]?.id).toBe(page.value.candidates[0]!.match!.sourceItemId);
        }
      }
      for (const searchTerm of ['metadata-only topaz', 'model-only compression secret']) expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm }))
        .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'complete' } });
      await writeFile(f.path, jsonl([records[0], record('split', 'u1', 'assistant', { message: { role: 'model', parts: [
        { text: 'spanning ' }, { text: 'quartz' },
      ] } })]));
      // A real raw-text prefilter cannot see the phrase across JSON parts.
      // Matching must remain authoritative on the already-decoded body.
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'spanning quartz',
        ripgrep: { run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) } }))
        .toMatchObject({ ok: true, value: { candidates: [{ match: { sourceItemId: 'split', snippet: expect.stringContaining('spanning quartz') } }] } });
    } finally { await f.kit.dispose(); }
  });

  it('pages and appends with stable ids, but rewinds and same-UUID edits require source replacement', async () => {
    const f = await fixture();
    try {
      const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older', maxItems: 1 });
      expect(page).toMatchObject({ ok: true, value: { items: [{ id: 'result' }], hasMore: true, nextCursor: expect.any(String), tailCursor: expect.any(String) } });
      if (!page.ok) return;
      expect(await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older', maxItems: 1, cursor: page.value.nextCursor! }))
        .toMatchObject({ ok: true, value: { items: [{ id: 'tools:tool:call' }] } });
      await appendFile(f.path, jsonl([record('append', 'result', 'user', { message: { role: 'user', parts: [{ text: 'appended ruby' }] } })]));
      expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: sessionId, cursor: page.value.tailCursor! }))
        .toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'append' }], hasMore: false } });
      await appendFile(f.path, jsonl([record('rewind', 'u1', 'system', { subtype: 'rewind', systemPayload: { truncatedCount: 4 } }),
        record('new', 'rewind', 'assistant', { message: { role: 'model', parts: [{ text: 'current amber' }] } })]));
      expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: sessionId, cursor: page.value.tailCursor! }))
        .toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'sapphire' }))
        .toMatchObject({ ok: true, value: { candidates: [] } });
      const current = await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older' });
      expect(current).toMatchObject({ ok: true, value: { items: [{ id: 'u1' }, { id: 'new' }] } });
      if (!current.ok) return;
      await writeFile(f.path, (await readFile(f.path, 'utf8')).replace('ordinary title', 'changed title'));
      expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: sessionId, cursor: current.value.tailCursor! }))
        .toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
    } finally { await f.kit.dispose(); }
  });

  it('reports an equal-count rewind through the cursor returned by a linear append', async () => {
    const f = await fixture();
    try {
      const request = { ...f.request, remoteSessionId: sessionId };
      const initial = await f.reader.pageTranscript({ ...request, direction: 'older' });
      if (!initial.ok || !initial.value.tailCursor) throw new Error(JSON.stringify(initial));
      await appendFile(f.path, jsonl([record('append', 'result', 'user', {
        message: { role: 'user', parts: [{ text: 'old turn' }] },
      })]));
      const appended = await f.reader.readAfterTranscript({ ...request, cursor: initial.value.tailCursor });
      expect(appended).toMatchObject({ ok: true, value: {
        outcome: 'advanced', items: [{ id: 'append', raw: { content: { text: 'old turn' } } }], hasMore: false,
      } });
      if (!appended.ok || appended.value.outcome !== 'advanced' || !appended.value.nextCursor) throw new Error(JSON.stringify(appended));

      await appendFile(f.path, jsonl([
        record('rewind', 'result', 'system', { subtype: 'rewind', systemPayload: { truncatedCount: 1 } }),
        record('replacement', 'rewind', 'user', { message: { role: 'user', parts: [{ text: 'replacement turn' }] } }),
      ]));
      const replacement = await f.reader.readAfterTranscript({ ...request, cursor: appended.value.nextCursor });
      expect.soft(replacement).toMatchObject({ ok: true, value: { outcome: 'source_replaced' } });
      const fresh = await f.reader.pageTranscript({ ...request, direction: 'older' });
      expect(fresh).toMatchObject({ ok: true, value: { items: [
        ...initial.value.items,
        { id: 'replacement', raw: { content: { text: 'replacement turn' } } },
      ] } });
    } finally { await f.kit.dispose(); }
  });

  it('aggregates native assistant fragments and reads archives without mutating their state', async () => {
    const f = await fixture();
    try {
      await writeFile(f.path, jsonl([records[0], record('stream', 'u1', 'assistant', { message: { role: 'model', parts: [{ text: 'fragment ' }] } }),
        record('stream', 'u1', 'assistant', { message: { role: 'model', parts: [{ text: 'joined amber' }] } })]));
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'fragment joined amber' }))
        .toMatchObject({ ok: true, value: { candidates: [{ match: { sourceItemId: 'stream' } }] } });
      const archive = join(f.chats, 'archive'); await mkdir(archive);
      const archivedId = '5b11e49d-35ef-4adf-b533-096a427e7af5';
      await writeFile(join(archive, `${archivedId}.jsonl`), jsonl(records.map(r => ({ ...r, sessionId: archivedId }))));
      const page = await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'sapphire', ripgrep: undefined! });
      expect(page).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: archivedId, archived: true }] } });
      expect(await f.reader.resolveLinkIdentity({ ...f.request, remoteSessionId: archivedId })).toMatchObject({ ok: true, value: { remoteSessionId: archivedId } });
    } finally { await f.kit.dispose(); }
  });

  it('completes recent history with a session at the cutoff and an older unsupported archive', async () => {
    const f = await fixture();
    try {
      const updatedAfterMs = Math.trunc((await stat(f.path)).mtimeMs);
      const archive = join(f.chats, 'archive');
      await mkdir(archive);
      const archivedId = '5b11e49d-35ef-4adf-b533-096a427e7af5';
      const archivePath = join(archive, `${archivedId}.jsonl`);
      await writeFile(archivePath, jsonl(records.map(r => ({ ...r, sessionId: archivedId, version: '99.0.0' }))));
      const oldTime = (updatedAfterMs - 1_000) / 1_000;
      await utimes(archivePath, oldTime, oldTime);

      const recent = await f.reader.listCandidates({ ...f.request, updatedAfterMs });
      expect(recent).toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: sessionId, updatedAtMs: updatedAfterMs }], nextCursor: null } });
      expect.soft(recent).not.toHaveProperty('value.searchIncomplete');
      expect(await f.reader.listCandidates({ ...f.request, updatedAfterMs: updatedAfterMs - 1_000 }))
        .toMatchObject({ ok: true, value: { candidates: [{ remoteSessionId: sessionId, updatedAtMs: updatedAfterMs }], nextCursor: null, searchIncomplete: true } });
    } finally { await f.kit.dispose(); }
  });

  it('observes source files and topology, rejects unknown versions, and reports torn sources as partial', async () => {
    const f = await fixture();
    try {
      expect(await f.reader.resolveSource(f.request)).toMatchObject({ ok: true, value: { accountingSource: { rootPath: f.root,
        rootField: 'runtimeDir', changeObservation: 'watch_file_changes', watchFileChanges: { files: [],
          topologyDirectories: [f.root, join(f.root, 'usage')] } } } });
      expect(await f.reader.resolveSource({ ...f.request, includeAccountingSource: false })).toEqual({ ok: true, value: { source: f.request.source } });
      await writeFile(f.path, jsonl(records.map(r => ({ ...r, version: '99.0.0' }))));
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'sapphire' }))
        .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial', searchIncomplete: true } });
      expect(await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older' }))
        .toMatchObject({ ok: false, code: 'unsupported' });
      await writeFile(f.path, jsonl([records[0], record('unknown', 'u1', 'assistant', { message: { futureBody: 'private unparsed ruby' } })]));
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'private unparsed ruby' }))
        .toMatchObject({ ok: true, value: { candidates: [], contentCoverage: 'partial' } });
      const unsupported = await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older' });
      expect(unsupported)
        .toMatchObject({ ok: true, value: { truncated: true, items: [{ id: 'u1' }, { id: 'unknown', raw: { content: { data: {
          message: expect.any(String),
        } } } }] } });
      expect(JSON.stringify(unsupported)).not.toContain('private unparsed ruby');
      await writeFile(f.path, jsonl([records[0], record('known', 'u1', 'assistant', {
        daemonPromptId: 'prompt', gitBranch: 'main', usageMetadata: { totalTokenCount: 7 },
        agentRunId: 'run', forkedFrom: { sessionId: 'parent', messageUuid: 'known' },
        message: { role: 'model', parts: [{ text: 'known sapphire body', thoughtSignature: 'opaque' }] },
      })]));
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'sapphire' }))
        .toMatchObject({ ok: true, value: { contentCoverage: 'complete', candidates: [{ remoteSessionId: sessionId }] } });
      for (const fields of [
        { futureNativeMetadata: 'unparsed top-level ruby', message: { role: 'model', parts: [{ text: 'known sapphire body' }] } },
        { message: { role: 'model', parts: [{ text: 'known sapphire body' }], futureBody: 'unparsed message ruby' } },
        { message: { role: 'model', parts: [{ text: 'known sapphire body', futurePart: 'unparsed part ruby' }] } },
      ]) {
        await writeFile(f.path, jsonl([records[0], record('future', 'u1', 'assistant', fields)]));
        expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'sapphire' }))
          .toMatchObject({ ok: true, value: { contentCoverage: 'partial', candidates: [{ remoteSessionId: sessionId }] } });
        const future = await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older' });
        expect(future).toMatchObject({ ok: true, value: { truncated: true } });
        expect(JSON.stringify(future)).not.toContain('unparsed');
      }
      await writeFile(f.path, jsonl() + '{"uuid":"torn');
      expect(await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'sapphire' }))
        .toMatchObject({ ok: true, value: { contentCoverage: 'partial', candidates: [{ remoteSessionId: sessionId }] } });
    } finally { await f.kit.dispose(); }
  });

  it('continues cooperative deadline pages without losing or repeating a match', async () => {
    const f = await fixture();
    try {
      let clock = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => ++clock);
      let cursor: string | undefined; let sawPartial = false; const hits: string[] = [];
      for (let round = 0; round < 30; round += 1) {
        const page = await f.reader.listCandidates({ ...f.request, searchTarget: 'content', searchTerm: 'sapphire', scanDeadlineAtMs: clock + 3,
          ...(cursor ? { cursor } : {}) });
        expect(page.ok).toBe(true); if (!page.ok) return;
        sawPartial ||= page.value.contentCoverage === 'partial'; hits.push(...page.value.candidates.map(c => c.remoteSessionId));
        if (!page.value.nextCursor) { cursor = undefined; break; }
        expect(page.value.nextCursor).not.toBe(cursor); cursor = page.value.nextCursor;
      }
      expect(sawPartial).toBe(true); expect(hits).toEqual([sessionId]); expect(cursor).toBeUndefined();
    } finally { await f.kit.dispose(); }
  });

  it('confines native paths and ids, and preserves cancellation', async () => {
    const f = await fixture();
    try {
      expect(await f.reader.pageTranscript({ ...f.request, remoteSessionId: '../escape', direction: 'older' })).toMatchObject({ ok: false, code: 'invalid_request' });
      await rm(f.path); await symlink(join(tmpdir(), 'foreign-qwen.jsonl'), f.path);
      expect(await f.reader.listCandidates(f.request)).toMatchObject({ ok: false, code: 'source_invalid' });
      const outside = await mkdtemp(join(tmpdir(), 'happier-qwen-outside-')); roots.push(outside);
      await mkdir(join(outside, 'project', 'chats'), { recursive: true });
      await writeFile(join(outside, 'project', 'chats', `${sessionId}.jsonl`), jsonl());
      await rm(join(f.root, 'projects'), { recursive: true });
      await symlink(outside, join(f.root, 'projects'), 'dir');
      expect(await f.reader.resolveSource(f.request)).toMatchObject({ ok: false, code: 'source_invalid' });
      await symlink(outside, join(f.root, 'usage'), 'dir');
      expect(await f.reader.readAccounting?.(f.request)).toMatchObject({ ok: false, code: 'source_invalid' });
      const controller = new AbortController(); controller.abort();
      expect(await f.reader.listCandidates({ ...f.request, signal: controller.signal })).toMatchObject({ ok: false, code: 'cancelled' });
    } finally { await f.kit.dispose(); }
  });

  it('distinguishes confirmed session removal from an unavailable source store', async () => {
    const f = await fixture();
    try {
      const page = await f.reader.pageTranscript({ ...f.request, remoteSessionId: sessionId, direction: 'older' });
      expect(page.ok).toBe(true); if (!page.ok) return;
      await rm(f.path);
      expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: sessionId, cursor: page.value.tailCursor! }))
        .toMatchObject({ ok: true, value: { outcome: 'source_unavailable' } });
      await rm(join(f.root, 'projects'), { recursive: true });
      expect(await f.reader.readAfterTranscript({ ...f.request, remoteSessionId: sessionId, cursor: page.value.tailCursor! }))
        .toMatchObject({ ok: false, code: 'agent_unavailable' });
    } finally { await f.kit.dispose(); }
  });
});
