import { expect, it, vi } from 'vitest';
import { normalizeMemorySettings } from '@happier-dev/protocol/memory/memorySettings';
import { openDeepIndexDb } from '@/daemon/memory/deepIndex/deepIndexDb';
import { externalMemoryStorageId, syncExternalMemoryTranscriptOnce } from '@/daemon/memory/externalTranscriptIndex';
import { ExternalSessionTranscriptPageResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeExternalSessionTranscriptMessages } from '../../../../../apps/ui/sources/sync/runtime/external/normalizeExternalSessionTranscriptMessages';
import { runSessionMessagesPagePipeline } from '../../../../../apps/ui/sources/sync/engine/sessions/sessionMessagesPagePipeline';
import { readStoredSessionMessage } from '../../../../../apps/ui/sources/sync/runtime/readStoredSessionContent';
import { decryptStoredSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import type { Tx } from '../../../../../apps/server/sources/storage/inTx';
import { createDbTransactionMock } from '../../../../../apps/server/sources/app/api/testkit/dbMocks';
import { createExternalSessionHistoricalImportReplay } from '@/session/external/staging/historicalImportReplay';
import { createExternalSessionOperationPrivateStagingStore } from '@/session/external/staging/operationPrivateStaging';
import { prepareExternalSessionHistoricalImportItem } from '@/api/session/external/import/importExternalSessionTranscript';
import type { LoadedLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY, createBoundedAgentExternalSessionsContribution } from '@/session/external/agentExternalSessionsInvocation';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { museExternalSessionsContribution } from './externalSessions.js';
import { readMuseRecord } from './events.js';
import { createMuseMspProcessFixture, readMuseMspProcessAudit } from './testkit/mspProcess.js';

// Loading the App's readers and the Server's writer can take most of a minute on a busy host.
vi.setConfig({ testTimeout: 120_000 });

// The Node fixture has no signed-in App reaction store. The page reader can request an
// admission token, but no reaction publication consumes it in this transcript journey.
vi.mock('../../../../../apps/ui/sources/sync/api/session/sessionMessageReactions', () => ({
  admitSessionMessageReactionPage: () => 0,
  publishSessionMessagePageReactions: vi.fn(),
}));

let publicationTx: Tx | null = null;
const publicationDbBoundary = createDbTransactionMock(() => {
  if (!publicationTx) throw new Error('No publication transaction');
  return publicationTx;
});
vi.doMock(new URL('../../../../../apps/server/sources/storage/db.ts', import.meta.url).pathname,
  () => ({ db: publicationDbBoundary.wrapDb({}) }));

function value<T>(result: AgentExternalSessionsResult<T>): T {
  expect(result.ok ? null : result).toBeNull();
  if (!result.ok) throw new Error(`External history was refused: ${result.code}`);
  return result.value;
}

async function boundary() {
  const scratch = await mkdtemp(join(tmpdir(), 'happier-muse-history-bound-'));
  const signal = new AbortController().signal;
  const audits: string[] = [];
  let native: Awaited<ReturnType<typeof createMuseMspProcessFixture>> | undefined;
  const callbacks = createBoundedAgentExternalSessionsContribution({
    contribution: museExternalSessionsContribution,
    identity: { pluginId: 'happier.agent.muse', agentId: 'muse', occurrenceId: 'history-boundary-fixture',
      contributionQualifiedId: 'happier.agent.muse/agents/muse',
      sourceCustody: { kind: 'development', registeredRootId: 'muse-history-boundary-fixture' } },
    isCurrent: () => true, retirementSignal: signal,
    async createInvocationExec(invocationSignal) {
      if (!native) throw new Error('No native playback selected');
      const { launch: _launch, ...osBoundary } = native;
      return createStablePluginExecService({ signal: invocationSignal, isOccurrenceCurrent: () => true, ...osBoundary });
    },
  });
  return {
    callbacks, invocation: { signal, maxSerializedBytes: 524_288 },
    source: { kind: 'museNative', museHome: join(scratch, 'data/muse') },
    async recording(name: 'history' | 'isolated-long-history-reader') {
      const gzip = name !== 'history';
      const bytes = await readFile(new URL(`./testkit/fixtures/${name}.json${gzip ? '.gz' : ''}`, import.meta.url));
      const text = (gzip ? gunzipSync(bytes) : bytes).toString('utf8');
      const rows = readMuseRecord(JSON.parse(text.replaceAll(gzip ? '[TEMP]/isolated-long-history' : '[TEMP]/history', scratch))).rows;
      if (!Array.isArray(rows)) throw new Error('Sanitized native capture is missing');
      return rows;
    },
    async phase(rows: readonly JsonValue[], requestRows: readonly number[]) {
      const auditPath = join(scratch, `native-${audits.length}.json`);
      audits.push(auditPath);
      const recordingPath = join(scratch, `recording-${audits.length}.json`);
      await writeFile(recordingPath, JSON.stringify({ rows }));
      native = await createMuseMspProcessFixture({ recordingPath, auditPath,
        playbackSteps: requestRows.map(requestRow => ({ requestRow, receiveUntilRow: requestRow + 2 })) });
    },
    async assertReadOnly() {
      for (const path of audits) {
        const audit = await readMuseMspProcessAudit(path);
        expect(audit.initializeCount).toBe(1);
        expect(audit.commandCount).toBe(0);
        expect(audit.methods.every(method => ['initialize', 'initialized', 'session/read', 'view/page'].includes(method))).toBe(true);
      }
    },
    async audit(index: number) { return await readMuseMspProcessAudit(audits[index]!); },
    async dispose() { await rm(scratch, { recursive: true, force: true }); },
  };
}

it.each(['forward', 'backward'] as const)('preserves both rows of one captured Tool with one admitted item, direction=%s', async direction => {
  const fixture = await boundary();
  try {
    const rows = await fixture.recording('isolated-long-history-reader');
    const read = readMuseRecord(rows[8]);
    const readMessage = readMuseRecord(read.message);
    const result = readMuseRecord(readMessage.result);
    const page = readMuseRecord(rows[10]);
    const pageMessage = readMuseRecord(page.message);
    const pageResult = readMuseRecord(pageMessage.result);
    const nativeItems = readMuseRecord(result.history).items;
    if (!Array.isArray(pageResult.events) || !Array.isArray(nativeItems)) throw new Error('Captured native history is missing');
    const completed = pageResult.events[9]!;
    const previousCursor = readMuseRecord(readMuseRecord(pageResult.events[8]).params).viewCursor;
    const eventCursor = readMuseRecord(readMuseRecord(completed).params).viewCursor;
    const sessionId = readMuseRecord(result.session).sessionId;
    if (typeof sessionId !== 'string') throw new Error('Captured native identity is missing');
    // Schema-derived one-event window at a captured native cursor. The native
    // completed reminderChild payload is unchanged; the shared Item owner
    // represents its fallback as a Tool call and result. No model turns occur.
    const before = structuredClone(rows);
    before[8] = { ...read, message: { ...readMessage, result: { ...result,
      history: { mode: 'inline', items: nativeItems.slice(0, 1), snapshot: null }, viewCursor: previousCursor } } };
    const oneEvent = structuredClone(rows);
    oneEvent[10] = { ...page, message: { ...pageMessage, result: { ...pageResult, events: [completed], nextCursor: eventCursor } } };
    const preceding = readMuseRecord(oneEvent[12]);
    const precedingMessage = readMuseRecord(preceding.message);
    oneEvent[12] = { ...preceding, message: { ...precedingMessage,
      result: { ...pageResult, events: [pageResult.events[8]!], nextCursor: previousCursor } } };
    const precedingRequest = readMuseRecord(oneEvent[11]);
    oneEvent[11] = { ...precedingRequest, message: { ...readMuseRecord(precedingRequest.message),
      params: { sessionId, cursor: eventCursor, direction: 'backward', limit: 1 } } };
    async function after(cursor: string) {
      const result = value(await fixture.callbacks.readAfterTranscript({ ...fixture.invocation, source: fixture.source,
        remoteSessionId: sessionId as string, cursor, maxItems: 1 }));
      expect(result.outcome).toBe('advanced');
      if (result.outcome !== 'advanced') throw new Error('Tool history did not advance');
      return result;
    }
    let tail: string | undefined;
    if (direction === 'forward') {
      await fixture.phase(before, [7]);
      const initial = value(await fixture.callbacks.pageTranscript({ ...fixture.invocation, source: fixture.source,
        remoteSessionId: sessionId, direction: 'older', maxItems: 100 }));
      if (!initial.tailCursor) throw new Error('Native history did not establish a tail');
      tail = initial.tailCursor;
    }
    await fixture.phase(oneEvent, direction === 'forward' ? [9] : [7, 9, 11]);
    const first = direction === 'forward' ? await after(tail!)
      : value(await fixture.callbacks.pageTranscript({ ...fixture.invocation, source: fixture.source,
        remoteSessionId: sessionId, direction: 'older', maxItems: 1 }));
    expect(first.items).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    if (!first.nextCursor) throw new Error('Split Tool did not retain a continuation');
    await fixture.phase(oneEvent, [9]);
    const second = direction === 'forward' ? await after(first.nextCursor)
      : value(await fixture.callbacks.pageTranscript({ ...fixture.invocation, source: fixture.source,
        remoteSessionId: sessionId, cursor: first.nextCursor, direction: 'older', maxItems: 1 }));
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(2);
    expect([...first.items, ...second.items].map(item => readMuseRecord(readMuseRecord(item.raw.content).data).type))
      .toEqual(direction === 'forward' ? ['tool-call', 'tool-result'] : ['tool-result', 'tool-call']);
    const resumed = await fixture.audit(direction === 'forward' ? 2 : 1);
    expect(resumed.viewPages.map(page => page.cursor)).toEqual([previousCursor]);
    if (direction === 'backward') {
      const initial = await fixture.audit(0);
      expect(initial.viewPages.map(page => page.cursor)).toEqual([null, eventCursor]);
    }
    await fixture.assertReadOnly();
  } finally { await fixture.dispose(); }
});

it.each(['paging', 'follow'] as const)('preserves a direct child answer across a Muse %s boundary', async mode => {
  const fixture = await boundary();
  try {
    const startup = (await fixture.recording('history')).slice(0, 3);
    const sessionId = '00000000-0000-7000-8000-000000000001';
    const subagentId = 'subagent-1';
    const text = 'Answer from the child';
    const launch = { method: 'item/started', params: { sessionId, viewCursor: 'child-launch', item: {
      itemId: 'launch', kind: 'subagent', subagentId, revision: 1, status: 'inProgress',
    } } };
    const result = { method: 'item/completed', params: { sessionId, viewCursor: 'child-result', item: {
      itemId: 'result', kind: 'subagentResult', subagentId, revision: 1, status: 'completed',
      resultStatus: 'completed', text, fallbackText: 'Subagent result completed', recordedAt: '2026-07-23T10:00:00.000Z',
    } } };
    async function serve(events: readonly JsonValue[], nextCursor: string | null = null) {
      await fixture.phase([...startup,
        { direction: 'send', message: { jsonrpc: '2.0', id: 'page', method: 'view/page', params: { sessionId } } },
        { direction: 'recv', message: { jsonrpc: '2.0', id: 'page', result: { events, nextCursor } } },
      ], [3]);
    }
    const request = { ...fixture.invocation, source: fixture.source, remoteSessionId: sessionId };
    const answer = { id: 'result:message', raw: { role: 'agent', content: { data: { type: 'message', message: text } } } };
    const settlement = { id: 'result:tool-result', raw: { content: { data: {
      type: 'tool-result', callId: subagentId, output: { status: 'completed', text }, isError: false,
    } } } };

    if (mode === 'paging') {
      const read = { ...request, direction: 'newer' as const };
      await serve([launch, result]);
      const combined = value(await fixture.callbacks.pageTranscript({ ...read, maxItems: 3 }));
      expect(combined.items.slice(1)).toMatchObject([settlement, answer]);
      await serve([launch, result]);
      const first = value(await fixture.callbacks.pageTranscript({ ...read, maxItems: 2 }));
      expect(first.items).toEqual(combined.items.slice(0, 2));
      if (!first.nextCursor) throw new Error('Expected to continue within the child result');
      await serve([result]);
      const second = value(await fixture.callbacks.pageTranscript({ ...read, cursor: first.nextCursor, maxItems: 2 }));
      expect(second.items).toEqual(combined.items.slice(2));
      expect(second.hasMore).toBe(false);
    } else {
      await serve([launch]);
      const initial = value(await fixture.callbacks.pageTranscript({ ...request, direction: 'older', maxItems: 2 }));
      expect(initial.items).toMatchObject([{ raw: { content: { data: { type: 'tool-call', callId: subagentId } } } }]);
      if (!initial.tailCursor) throw new Error('Expected the cursor immediately after launch');
      await serve([result]);
      const followed = value(await fixture.callbacks.readAfterTranscript({ ...request, cursor: initial.tailCursor, maxItems: 2 }));
      expect(followed).toMatchObject({
        outcome: 'advanced', items: [settlement, answer], hasMore: false,
      });
      if (followed.outcome !== 'advanced') throw new Error('Expected to advance beyond the child result');
      await serve([]);
      expect(value(await fixture.callbacks.readAfterTranscript({ ...request, cursor: followed.nextCursor, maxItems: 2 })))
        .toEqual({ outcome: 'already_current' });
      expect((await fixture.audit(2)).viewPages).toEqual([{ sessionId, cursor: 'child-result' }]);
    }
  } finally { await fixture.dispose(); }
});

it('advances through captured nonvisual native events without inventing transcript messages', async () => {
  const fixture = await boundary();
  try {
    const rows = await fixture.recording('history');
    const sessionId = readMuseRecord(readMuseRecord(rows[3]).message).params;
    const id = readMuseRecord(sessionId).sessionId;
    if (typeof id !== 'string') throw new Error('Captured native identity is missing');
    await fixture.phase(rows, [5]);
    const stringify = vi.spyOn(JSON, 'stringify');
    const initial = await (async () => {
      try {
        const page = value(await fixture.callbacks.pageTranscript({ ...fixture.invocation, source: fixture.source,
          remoteSessionId: id, direction: 'older', maxItems: 100 }));
        expect(page.items.length).toBeGreaterThan(0);
        // The producer measures its page once and the host its qualified copy
        // once. A second measurement of either page is the cost this guards.
        const pageSerializations = stringify.mock.calls.filter(([result]) => {
          const envelope = readMuseRecord(result);
          const payload = readMuseRecord(envelope.value);
          return envelope.ok === true && Array.isArray(payload.items)
            && payload.items.length === page.items.length && typeof payload.tailCursor === 'string';
        });
        expect(pageSerializations).toHaveLength(2);
        expect(new Set(pageSerializations.map(([result]) => result)).size).toBe(2);
        return page;
      } finally { stringify.mockRestore(); }
    })();
    if (!initial.tailCursor) throw new Error('Native history did not establish a tail');
    // Exact capture: two session/branchChanged records have no visual Item.
    await fixture.phase(rows, [37]);
    const advanced = value(await fixture.callbacks.readAfterTranscript({ ...fixture.invocation, source: fixture.source,
      remoteSessionId: id, cursor: initial.tailCursor, maxItems: 2 }));
    expect(advanced).toMatchObject({ outcome: 'advanced', items: [], hasMore: true,
      diagnostics: [expect.objectContaining({ severity: 'benign', count: 2 })] });
    if (advanced.outcome !== 'advanced') throw new Error('Nonvisual native cursor did not advance');
    expect(advanced.nextCursor).not.toBe(initial.tailCursor);
    await fixture.phase(rows, [39]);
    const next = value(await fixture.callbacks.readAfterTranscript({ ...fixture.invocation, source: fixture.source,
      remoteSessionId: id, cursor: advanced.nextCursor, maxItems: 2 }));
    expect(next.outcome).toBe('advanced');
    if (next.outcome !== 'advanced') throw new Error('Following native user message was lost');
    expect(next.items.filter(item => item.raw.role === 'user')).toHaveLength(1);
    await fixture.assertReadOnly();
  } finally { await fixture.dispose(); }
});


it.each(['plain', 'e2ee'] as const)('publishes and renders repeated native Tool call/progress through native and published readers (%s)', async (encryptionMode) => {
  const fixture = await boundary();
  const activeServerDir = await mkdtemp(join(tmpdir(), 'muse-import-reader-'));
  const physical = new Map<string, Record<string, unknown>>();
  let seq = 0;
  const { prismaRuntime } = await import('../../../../../apps/server/sources/storage/prisma');
  // Only Prisma persistence is substituted; storage admission, stable identity,
  // byte-backed ciphertext, transaction/after-commit and both readers stay real.
  const tx = {
    session: { findUnique: async () => ({ encryptionMode, currentStorageState: 'machine_only' }),
      update: async ({ data }: { data: { seq: { increment: number } } }) =>
        ({ seq: seq += data.seq.increment, accountId: 'account', tag: null }) },
    sessionMessage: { findMany: async ({ where }: { where: { seq?: { gte: number; lte: number } } }) =>
      [...physical.values()].filter(row => !where.seq
        || (Number(row.seq) >= where.seq.gte && Number(row.seq) <= where.seq.lte)),
      createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
        for (const row of data) physical.set(String(row.localId), { id: 'published-'+row.seq, updatedAt: row.createdAt,
          transcriptObservationProvenance: null, deliveryResolution: null, ...row,
          // A database reads Prisma's JSON-null write sentinel back as null.
          content: row.content === prismaRuntime.JsonNull ? null : row.content });
        return { count: data.length };
      } },
  } as unknown as Tx;
  publicationTx = tx;
  vi.stubEnv('HAPPIER_DB_PROVIDER', 'sqlite');
  try {
    const { inTx } = await import('../../../../../apps/server/sources/storage/inTx');
    const { writeHistoricalSessionMessageBatchInTx } = await import('../../../../../apps/server/sources/app/session/sessionTranscriptWrite');
    const rows = await fixture.recording('isolated-long-history-reader');
    const page = readMuseRecord(rows[10]);
    const message = readMuseRecord(page.message);
    const result = readMuseRecord(message.result);
    if (!Array.isArray(result.events)) throw new Error('Missing native events');
    const event = readMuseRecord(result.events[9]);
    const params = readMuseRecord(event.params);
    const nativeItem = readMuseRecord(params.item);
    const sessionId = params.sessionId;
    if (typeof sessionId !== 'string') throw new Error('Missing native identity');
    const windows = [];
    for (const recordedAt of ['2026-11-09T09:00:00Z', '2026-11-09T09:00:01Z']) {
      const window = structuredClone(rows);
      // Repeated in-progress revision exercises tool-progress, then completion
      // re-emits that same call. All are real Muse native history events.
      const revisions = ['inProgress', 'inProgress', 'completed'].map(status => ({ ...event,
        params: { ...params, item: { ...nativeItem, recordedAt, status } } }));
      window[10] = { ...page, message: { ...message, result: { ...result, events: revisions, nextCursor: null } } };
      await fixture.phase(window, [9]);
      const read = value(await fixture.callbacks.pageTranscript({ ...fixture.invocation, source: fixture.source,
        remoteSessionId: sessionId, cursor: 'native-before', direction: 'older', maxItems: 100 }));
      const call = read.items.find(item => readMuseRecord(readMuseRecord(item.raw.content).data).type === 'tool-call');
      if (!call) throw new Error('Missing Tool call');
      expect(call).not.toHaveProperty('createdAtMs');
      // The repeated call alone is the immutable overlap; result belongs to its
      // first completed revision and is not re-created with a newer revision time.
      windows.push(windows.length === 0 ? [...read.items] : [call]);
    }
    const linked = { rawSession: { id: 'import-session', encryptionMode, dataEncryptionKey: null },
      metadata: {}, sessionPath: null, agentId: 'muse', machineId: 'machine-1', remoteSessionId: sessionId,
      linkGeneration: 'generation-1', source: fixture.source } as LoadedLinkedExternalSession;
    const secret = new Uint8Array(32).fill(7);
    const credentials = { token: 'fixture', encryption: encryptionMode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
    const staging = createExternalSessionOperationPrivateStagingStore({ activeServerDir });
    const capturedSource = { sourceIdentity: 'source-1', sourceGeneration: 'generation-1', revision: 'revision-1', boundary: 'boundary-1' };
    await staging.beginOperation({ operationId: 'overlap-import', representation: 'content', capturedSource });
    for (const [index, items] of windows.entries()) {
      const prepared = await Promise.all(items.map(item => prepareExternalSessionHistoricalImportItem({ item, linked,
        credentials, sessionId: 'import-session', workingDirectory: null, sourceReadRoots: [] })));
      await staging.appendPageGroup({ operationId: 'overlap-import', captureIndex: index, groupId: 'page-'+index,
        items: prepared, sourceRead: { ...capturedSource, availability: 'reachable', relationshipToCapture: 'same', eof: index === 1 } });
    }
    await staging.completeCapture({ operationId: 'overlap-import' });
    const published = new Map<string, SessionMessageV1>();
    const replay = createExternalSessionHistoricalImportReplay({ staging, sourceGeneration: 'generation-1',
      maxBatchItems: 100, isBatchWithinSerializedByteLimit: () => true,
      writeHistoricalBatch: async batch => {
        const written = await inTx(tx => writeHistoricalSessionMessageBatchInTx(tx, { sessionId: 'import-session',
          storagePolicy: 'optional', items: batch.items.map(item => ({ ...item,
            ...(item.sourceCreatedAtMs === undefined ? {} : { sourceCreatedAt: new Date(item.sourceCreatedAtMs) }),
          })) }));
        if (!written.ok) return { ok: false, error: 'batch_conflict' };
        for (const row of written.messages) published.set(row.localId!, { id: row.id, seq: row.seq,
          localId: row.localId, sidechainId: row.sidechainId, messageRole: row.messageRole,
          content: row.content, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
          ...(row.sourceCreatedAt ? { sourceCreatedAt: row.sourceCreatedAt.getTime() } : {}) });
        return { ok: true, batchId: batch.batchId, acceptedThroughServerSeq: seq };
      } });
    await expect(replay.resume('overlap-import')).resolves.toMatchObject({ status: 'completed', acceptedThroughServerSeq: 2 });
    expect(physical.size).toBe(2);
    // Native UI reader: the same post-publication source shape must still parse
    // and reduce; this assertion fails if the shared source schema requires time.
    const nativePage = ExternalSessionTranscriptPageResponseSchema.parse({ ok: true, items: windows[0],
      hasMore: false, truncated: false, nextCursor: null, tailCursor: null });
    if (!nativePage.ok) throw new Error('Native page failed');
    const nativeRendered = reducer(createReducer(), normalizeExternalSessionTranscriptMessages(nativePage.items, { agentId: 'muse', remoteSessionId: sessionId })).messages;
    expect(nativeRendered).toHaveLength(1);
    const toolResult = nativePage.items.find(item => readMuseRecord(readMuseRecord(item.raw.content).data).type === 'tool-result');
    const expectedToolState = readMuseRecord(readMuseRecord(toolResult?.raw.content).data).isError ? 'error' : 'completed';
    expect(nativeRendered[0]).toMatchObject({ kind: 'tool-call', tool: { state: expectedToolState } });
    // Published UI reader: real HTTP page parser, envelope opening, sequential
    // normalizer and reducer receive only the canonical writer's persisted rows.
    const encryption = { decryptMessages: async (messages: SessionMessageV1[]) => Promise.all(messages.map(message =>
      readStoredSessionMessage({ message, sessionEncryptionMode: encryptionMode, decryptMessage: async row => ({
        id: row.id, seq: row.seq, localId: row.localId ?? null, messageRole: row.messageRole ?? null, createdAt: row.createdAt,
        content: row.content.t === 'encrypted' ? decryptStoredSessionPayload({ mode: 'e2ee',
          ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, value: row.content.c }) : null,
      }) }))) };
    let publishedRendered = reducer(createReducer(), []).messages;
    const read = await runSessionMessagesPagePipeline({ sessionId: 'import-session', purpose: 'initial',
      page: { direction: 'initial', requestPath: '/v1/sessions/import-session/messages', scope: 'main' },
      lifecyclePolicy: 'suppress', sessionEncryptionMode: encryptionMode, getSessionEncryption: () => encryption,
      request: async () => new Response(JSON.stringify({ messages: [...published.values()], hasMore: false }), { status: 200 }),
      sessionReceivedMessages: new Map(), applyMessages: (_id, messages) => { publishedRendered = reducer(createReducer(), messages).messages; },
      log: { log() {} } });
    expect(read.applied).toBe(2);
    expect(publishedRendered).toHaveLength(1);
    expect(publishedRendered[0]).toMatchObject({ kind: 'tool-call', tool: { state: expectedToolState } });
    const nativeTool = nativeRendered[0];
    const publishedTool = publishedRendered[0];
    if (nativeTool.kind !== 'tool-call' || publishedTool.kind !== 'tool-call') throw new Error('Expected rendered tools');
    expect(publishedTool.tool.id).toBe(nativeTool.tool.id);
    await fixture.assertReadOnly();
  } finally {
    publicationTx = null;
    vi.unstubAllEnvs();
    await fixture.dispose(); await rm(activeServerDir, { recursive: true, force: true });
  }
});


it('preserves native backfill continuation for untimed Muse Tool events under the memory semantic policy', async () => {
  const fixture = await boundary();
  const dir = await mkdtemp(join(tmpdir(), 'muse-undated-memory-'));
  const db = openDeepIndexDb({ dbPath: join(dir, 'deep.sqlite') });
  const signal = new AbortController().signal;
  try {
    const rows = await fixture.recording('isolated-long-history-reader');
    const page = readMuseRecord(rows[10]);
    const message = readMuseRecord(page.message);
    const result = readMuseRecord(message.result);
    if (!Array.isArray(result.events)) throw new Error('Missing native events');
    const event = readMuseRecord(result.events[9]);
    const params = readMuseRecord(event.params);
    const nativeItem = readMuseRecord(params.item);
    if (typeof params.sessionId !== 'string') throw new Error('Missing native identity');
    const window = structuredClone(rows);
    window[10] = { ...page, message: { ...message, result: { ...result, nextCursor: 'native-older',
      // Fill one demanded native page with revisions of the same untimed call.
      // The real projection folds them; its continuation must remain readable.
      events: Array.from({ length: EXTERNAL_SESSIONS_INVOCATION_POLICY.pageTranscript.maxItems }, () => ({ ...event,
        params: { ...params, item: { ...nativeItem, status: 'inProgress' } } })) } } };
    await fixture.phase(window, [9]);
    const source = { type: 'external_transcript' as const, agentId: 'muse', sourceKey: 'local', nativeSessionId: params.sessionId };
    const sessionId = externalMemoryStorageId(source);
    db.setExternalSourceState({ sessionId, source, cursor: JSON.stringify({ type: 'page', cursor: 'native-before' }), nextOrdinal: 1 });
    const settings = normalizeMemorySettings({ enabled: true, indexMode: 'deep', coveragePolicy: { type: 'full' },
      contentPolicy: { includeToolSummaries: true },
      conversationSearch: { indexExternal: { enabled: true, agents: ['muse'], historyDays: 1, includeToolOutput: true } } });
    const state = await syncExternalMemoryTranscriptOnce({ source,
      native: { agentId: 'muse', sourceKey: 'local', source: fixture.source, reader: fixture.callbacks },
      db, settings, nowMs: Date.now(), signal });
    expect(state).toBe('more');
    const frontier = JSON.parse(db.getExternalSourceState({ sessionId })!.cursor!);
    expect(frontier).toMatchObject({ type: 'page', cursor: expect.any(String) });
    expect(frontier.cursor).not.toBe('native-before');
    await fixture.assertReadOnly();
  } finally { db.close(); await fixture.dispose(); await rm(dir, { recursive: true, force: true }); }
});
