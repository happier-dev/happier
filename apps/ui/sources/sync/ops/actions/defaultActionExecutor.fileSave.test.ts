import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { buildLogIndexV1 } from '@happier-dev/forge-ci/runtime';
import { createExpoFileSystemFileMock } from '@/dev/testkit/mocks/expoFileSystem';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionListSourceFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

const native = vi.hoisted(() => ({
  fileSystem: null as ReturnType<typeof createExpoFileSystemFileMock> | null,
  handoff: vi.fn<(input: { fileUri: string }) => Promise<{ canceled: boolean }>>(),
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'android' }));
vi.mock('expo-file-system', async () => {
  native.fileSystem = (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock();
  return native.fileSystem.module;
});
// Only the OS chooser is replaced; Home, admission, log projection and file custody remain real.
vi.mock('@/sync/runtime/files/nativeFileActions', () => ({ performAndroidFileAction: native.handoff }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { exportMachineServiceLogIndex } = await import('@/components/machines/services/exportMachineServiceLogIndex');
const { createUiClientActionReverseHandler } = await import('./clientActionReverseDispatch');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const initialState = storage.getState();

describe('file exports through answering-client Action composition', () => {
  beforeEach(async () => {
    await homes.reset();
    storage.setState(initialState, true);
    await import('expo-file-system');
    native.fileSystem!.files.clear();
    native.handoff.mockReset().mockResolvedValue({ canceled: false });
  });
  afterEach(() => standardCleanup());

  it('saves the same masked bytes for the native log UI and an admitted agent request', async () => {
    const serverId = await homes.addHome({ name: 'Files', serverUrl: 'https://file-actions.test', accountId: 'alice', currentAccount: true });
    const text = 'redacted token=***\r\npart 🌍\n';
    const index = buildLogIndexV1({ sourceKey: 'machine/worker/generation', positionBasis: 'page',
      log: { logId: 'native-source', text, startLine: 1, startByte: 0,
        complete: false, continuation: { sourceRevision: 'native-source', token: 'next-page' } } });
    const handedOff: number[][] = [];
    native.handoff.mockImplementation(async ({ fileUri }) => {
      handedOff.push([...native.fileSystem!.files.get(fileUri)!]);
      return { canceled: false };
    });
    expect(await exportMachineServiceLogIndex({ index, fileName: 'worker.log',
      scope: { serverId, accountId: 'alice' }, isCurrent: () => true })).toBe('saved');
    const receive = createUiClientActionReverseHandler({ serverId, accountId: 'alice', isCurrent: () => true });
    const request = UiActionDispatchRequestV1Schema.parse({ v: 1, actionId: 'files.save',
      input: { fileName: 'agent.log', source: { kind: 'text', text } },
      context: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'background-agent' } });
    expect(await receive(JSON.parse(JSON.stringify(request)), { signal: new AbortController().signal }))
      .toEqual({ v: 1, execution: { ok: true, result: { status: 'saved' } } });
    expect(handedOff).toEqual([[...new TextEncoder().encode(text)], [...new TextEncoder().encode(text)]]);
    expect(native.fileSystem!.files.size).toBe(0);
  });

  it('saves the selected plaintext transcript from the admitted Home as JSON', async () => {
    const accountId = 'export-owner';
    const serverId = await homes.addHome({ name: 'Exports', serverUrl: 'https://export.test',
      accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const sessionId = 'export-session';
    homes.answer(serverId, `GET /v2/sessions/${sessionId}`, {
      body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, encryptionMode: 'plain', currentStorageState: 'hosted' })),
    });
    const messagesPath = buildSessionMessagesPath({ sessionId, scope: 'all', messageSeq: 2 });
    const message = (seq: number, text: string) => ({
      id: `message-${seq}`, seq, localId: null, sidechainId: null, createdAt: seq, updatedAt: seq,
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
    });
    homes.answer(serverId, `GET ${messagesPath}`, {
      body: { messages: [message(2, 'keep this')], selectedMessageSeq: 2, nextBeforeSeq: null, hasMore: false },
    });
    setRuntimeFetch(createSessionReadBatchFetchBoundary(homes.request));
    let saved: unknown;
    native.handoff.mockImplementation(async ({ fileUri }) => {
      saved = JSON.parse(new TextDecoder().decode(Uint8Array.from(native.fileSystem!.files.get(fileUri)!)));
      return { canceled: false };
    });
    const phases: (string | undefined)[] = [];
    const result = await createDefaultActionExecutor().execute('session.export', { sessionId, seqs: [2], format: 'json' },
      { surface: 'ui', serverId, expectedAccountId: accountId, operationProgress: { update: (progress) => phases.push(progress.phase) } });
    // The sheet names the saved file and its size, and walks the same phases the job reports.
    expect(phases).toEqual(['reading', 'saving']);
    expect(result).toEqual({ ok: true, result: { saved: true, fileName: 'happier-export-session-selection.json', byteCount: expect.any(Number) } });
    expect(saved).toMatchObject([{ seq: 2, text: 'keep this' }]);
  });

  it('saves exactly the sessions the export sheet names, an archived one included', async () => {
    const accountId = 'batch-owner';
    const serverId = await homes.addHome({ name: 'Batch', serverUrl: 'https://export-batch.test',
      accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    // The Home's session list answers with a third session only: archived sessions are never in it.
    const ids = ['leaving-open', 'leaving-archived'];
    for (const id of [...ids, 'not-leaving']) {
      homes.answer(serverId, `GET /v2/sessions/${id}`, {
        body: createPlainSessionByIdResponseFixture(createSessionFixture({ id, encryptionMode: 'plain', currentStorageState: 'hosted',
          archivedAt: id === 'leaving-archived' ? 1 : null })),
      });
      homes.answer(serverId, `GET ${buildSessionMessagesPath({ sessionId: id, scope: 'all' })}`, {
        body: { messages: [{ id: `message-${id}`, seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `said in ${id}` } } } }], nextBeforeSeq: null, hasMore: false },
      });
    }
    let archive: Uint8Array<ArrayBuffer> | null = null;
    native.handoff.mockImplementation(async ({ fileUri }) => {
      archive = Uint8Array.from(native.fileSystem!.files.get(fileUri)!);
      return { canceled: false };
    });
    const progress: unknown[] = [];
    const result = await createDefaultActionExecutor().execute('session.export',
      { all: true, format: 'markdown', includeSubagents: true, retrySessionIds: ids },
      { surface: 'ui', serverId, expectedAccountId: accountId, operationProgress: { update: (value) => { progress.push(value); } } });
    expect(result).toEqual({ ok: true, result: { saved: true, fileName: expect.stringMatching(/^happier-export-\d{4}-\d{2}-\d{2}-2-sessions\.zip$/),
      byteCount: archive!.byteLength, failedSessionIds: [], skippedExternalCount: 0 } });
    const reader = new ZipReader(new BlobReader(new Blob([archive!])), { useWebWorkers: false, useCompressionStream: false });
    const saved: Record<string, string> = {};
    for (const entry of await reader.getEntries()) if (!entry.directory) saved[entry.filename] = await entry.getData(new TextWriter());
    await reader.close();
    expect(Object.keys(saved)).toEqual(['leaving-open.md', 'leaving-archived.md', 'README.txt']);
    expect(saved['leaving-archived.md']).toContain('said in leaving-archived');
    expect(progress).toEqual([{ phase: 'reading', current: 0 }, { phase: 'reading', current: 1 }, { phase: 'reading', current: 2 }, { phase: 'saving' }]);
  });

  it('exports every session, the archived ones included', async () => {
    const accountId = 'everything-owner';
    const serverId = await homes.addHome({ name: 'Everything', serverUrl: 'https://export-everything.test',
      accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const open = createSessionFixture({ id: 'still-open', encryptionMode: 'plain', currentStorageState: 'hosted', archivedAt: null });
    const archived = createSessionFixture({ id: 'put-away', encryptionMode: 'plain', currentStorageState: 'hosted', archivedAt: 1 });
    const listPage = (session: typeof open) => ({ body: createSessionListSourceFixture({
      sessions: [createPlainSessionByIdResponseFixture(session).session],
      nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
    }) });
    // The Home keeps archived sessions on their own list, as the server does.
    homes.answer(serverId, 'GET /v2/sessions', listPage(open));
    homes.answer(serverId, 'GET /v2/sessions/archived', listPage(archived));
    for (const session of [open, archived]) {
      homes.answer(serverId, `GET /v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
      homes.answer(serverId, `GET ${buildSessionMessagesPath({ sessionId: session.id, scope: 'all' })}`, {
        body: { messages: [{ id: `message-${session.id}`, seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `said in ${session.id}` } } } }], nextBeforeSeq: null, hasMore: false },
      });
    }
    let archive: Uint8Array<ArrayBuffer> | null = null;
    native.handoff.mockImplementation(async ({ fileUri }) => {
      archive = Uint8Array.from(native.fileSystem!.files.get(fileUri)!);
      return { canceled: false };
    });
    const result = await createDefaultActionExecutor().execute('session.export', { all: true, format: 'markdown' },
      { surface: 'ui', serverId, expectedAccountId: accountId });
    expect(result).toMatchObject({ ok: true, result: { saved: true, failedSessionIds: [] } });
    const reader = new ZipReader(new BlobReader(new Blob([archive!])), { useWebWorkers: false, useCompressionStream: false });
    const saved: Record<string, string> = {};
    for (const entry of await reader.getEntries()) if (!entry.directory) saved[entry.filename] = await entry.getData(new TextWriter());
    await reader.close();
    expect(Object.keys(saved)).toEqual(['still-open.md', 'put-away.md', 'README.txt']);
    expect(saved['put-away.md']).toContain('said in put-away');
  });

  it('refuses disabled UI file exports before writing any native file', async () => {
    const serverId = await homes.addHome({ name: 'Files', serverUrl: 'https://file-policy.test', accountId: 'alice', currentAccount: true });
    await storage.getState().activateSettingsScope({ serverId, accountId: 'alice' });
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'files.save': { enabled: false } } });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 } });
    storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1 } }));
    const index = buildLogIndexV1({ sourceKey: 'log', positionBasis: 'page',
      log: { logId: 'source', text: '***', startLine: 1, startByte: 0, complete: true, continuation: null } });
    expect(await exportMachineServiceLogIndex({ index, fileName: 'worker.log',
      scope: { serverId, accountId: 'alice' }, isCurrent: () => true })).toBe('failed');
    expect(native.handoff).not.toHaveBeenCalled();
    expect(native.fileSystem!.files.size).toBe(0);
  });
});
