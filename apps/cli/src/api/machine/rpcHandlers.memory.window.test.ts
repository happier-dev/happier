import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryWindowV1Schema } from '@happier-dev/protocol/memory/memoryWindow';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { StoredCredentials } from '@/persistence';
import type { MemoryWorkerHandle } from '@/daemon/memory/memoryWorker';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { AgentExternalSessionsTranscriptPage } from '@happier-dev/plugin-sdk/sessions/external';
import { RpcHandlerManager } from '../rpc/RpcHandlerManager';

const readStoredCredentialsMock = vi.fn<() => Promise<StoredCredentials | null>>();
const fetchSessionByIdMock = vi.fn();
const fetchEncryptedTranscriptMessagesPageMock = vi.fn();

vi.mock('@/persistence', () => ({
  readStoredCredentials: () => readStoredCredentialsMock(),
}));

vi.mock('@/session/transport/http/sessionsHttp', async () => {
  const actual = await vi.importActual<typeof import('@/session/transport/http/sessionsHttp')>('@/session/transport/http/sessionsHttp');
  return {
    ...actual,
    fetchSessionById: (args: unknown) => fetchSessionByIdMock(args),
  };
});

vi.mock('@/session/replay/fetchEncryptedTranscriptMessages', async () => {
  const actual = await vi.importActual<typeof import('@/session/replay/fetchEncryptedTranscriptMessages')>('@/session/replay/fetchEncryptedTranscriptMessages');
  return {
    ...actual,
    fetchEncryptedTranscriptMessagesPage: (args: unknown) => fetchEncryptedTranscriptMessagesPageMock(args),
  };
});

import { registerMachineMemoryRpcHandlers } from './rpcHandlers.memory';

describe('rpcHandlers.memory (window retrieval)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function createMemoryWorker(): MemoryWorkerHandle {
    return {
      stop: () => {},
      waitForReady: async () => {},
      reloadSettings: async () => {},
      clearIndex: async () => {},
      ensureUpToDate: async () => {},
      removeSessions: async () => {},
      reconcileRetainedSessionAccess: async () => {},
      listIndexedSessionIds: () => [],
      applySessionArchivedState: async () => {},
      getWorkerStatus: () => ({
        state: 'idle',
        lastTickAtMs: null,
        lastInventoryAtMs: null,
        currentSessionId: null,
        currentPhase: null,
      }),
      getEmbeddingsDiagnostics: () => ({
        mode: 'disabled' as const,
        presetId: null,
        providerKind: null,
        modelId: null,
        runtimeState: 'unavailable' as const,
        usingFallback: false,
        lastError: null,
      }),
      getSettings: () => ({
        v: 1,
        enabled: true,
        enabledAtMs: 1,
        indexMode: 'hints' as const,
        defaultScope: { type: 'global' as const },
        backfillPolicy: 'new_only' as const,
        includeArchivedSessions: false,
        conversationSearch: {
          standardSearch: { enabled: true },
          indexExternal: { enabled: false, agents: [], historyDays: null, includeToolOutput: false },
        },
        deleteOnDisable: false,
        coveragePolicy: { type: 'full' as const },
        contentPolicy: {
          includeUserMessages: true,
          includeAssistantMessages: true,
          includeReasoning: true,
          includeToolSummaries: false,
          includeToolOutputs: false,
        },
        hints: {
          enabled: false,
          summarizerBackendId: 'claude',
          summarizerModelId: 'default',
          summarizerPermissionMode: 'no_tools',
          windowSizeMessages: 40,
          targetShardMessages: 16,
          minShardMessages: 1,
          targetShardChars: 8_000,
          maxShardChars: 12_000,
          maxSummaryChars: 500,
          paddingMessagesOnVerify: 0,
          updateMode: 'onIdle' as const,
          idleDelayMs: 15_000,
          maxRunsPerHour: 12,
          failureBackoffBaseMs: 60_000,
          failureBackoffMaxMs: 3_600_000,
          maxShardsPerSession: 250,
          maxKeywords: 12,
          maxEntities: 12,
          maxDecisions: 12,
        },
        deep: {
          recentDays: 30,
          maxChunkChars: 12_000,
          maxChunkMessages: 50,
          targetChunkMessages: 50,
          minChunkMessages: 5,
          includeAssistantAcpMessage: true,
          includeToolOutput: false,
          candidateLimit: 200,
          previewChars: 800,
          failureBackoffBaseMs: 60_000,
          failureBackoffMaxMs: 3_600_000,
        },
        embeddings: {
          mode: 'disabled' as const,
          presetId: 'balanced' as const,
          custom: null,
          blend: {
            ftsWeight: 0.7,
            embeddingWeight: 0.3,
          },
        },
        budgets: { maxDiskMbLight: 250, maxDiskMbDeep: 1_500 },
        worker: {
          tickIntervalMs: 10_000,
          inventoryRefreshIntervalMs: 60_000,
          maxSessionsPerTick: 2,
          sessionListPageLimit: 50,
        },
      }),
      borrowSearchIndexReaders: () => { throw new Error('Memory search is outside this fixture'); },
      getTier1DbPath: () => null,
      getDeepDbPath: () => null,
    };
  }

  it('passes the configured content policy into citation windows', async () => {
    readStoredCredentialsMock.mockResolvedValue({
      token: 'token-memory-window',
      encryption: null,
    });
    fetchSessionByIdMock.mockResolvedValue(
      createSessionRecordFixture({
        id: 'sess-memory-window',
        active: true,
        activeAt: 1,
        metadata: '{}',
        encryptionMode: 'plain',
      }),
    );
    fetchEncryptedTranscriptMessagesPageMock.mockResolvedValue({
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
      messages: [
        {
          seq: 1,
          createdAt: 1000,
          messageRole: 'agent',
          content: {
            t: 'plain' as const,
            v: {
              role: 'agent',
              content: { type: 'codex', data: { type: 'reasoning', message: 'handler reasoning sentinel' } },
            },
          },
        },
      ],
    });

    const handlers = new Map<string, (raw: unknown, context?: Readonly<{ signal: AbortSignal }>) => Promise<unknown>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (params: unknown, context?: Readonly<{ signal: AbortSignal }>) => Promise<unknown>) => {
        handlers.set(method, handler);
      },
    } as unknown as RpcHandlerManager; // Test boundary: this registration helper only reads registerHandler.

    registerMachineMemoryRpcHandlers({ rpcHandlerManager, memoryWorker: createMemoryWorker() });

    const handler = handlers.get(RPC_METHODS.DAEMON_MEMORY_GET_WINDOW);
    expect(handler).toBeTruthy();

    const controller = new AbortController();
    const result = await handler!({
      v: 1,
      sessionId: 'sess-memory-window',
      seqFrom: 1,
      seqTo: 1,
    }, { signal: controller.signal });

    const window = result as { snippets: Array<{ text: string }> };
    expect(window.snippets).toHaveLength(1);
    expect(window.snippets[0]!.text).toContain('handler reasoning sentinel');
    expect(fetchSessionByIdMock).toHaveBeenCalledWith(expect.objectContaining({ signal: controller.signal }));
  });

  it('uses the Deep tool-output setting for Session citation windows', async () => {
    const sessionId = 'sess-deep-citation';
    const output = 'distinctive inline result';
    readStoredCredentialsMock.mockResolvedValue({ token: 'token-memory-window', encryption: null });
    fetchSessionByIdMock.mockResolvedValue(createSessionRecordFixture({
      id: sessionId, active: true, activeAt: 1, metadata: '{}', encryptionMode: 'plain',
    }));
    fetchEncryptedTranscriptMessagesPageMock.mockResolvedValue({
      hasMore: false,
      nextBeforeSeq: null,
      nextAfterSeq: null,
      messages: [
        {
          seq: 1, createdAt: 1_000, messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'ordinary context' } } },
        },
        {
          seq: 2, createdAt: 2_000, messageRole: 'agent',
          content: { t: 'plain', v: {
            role: 'agent',
            content: { type: 'acp', agentId: 'codex', data: { type: 'tool-result', callId: 'call-1', output } },
          } },
        },
      ],
    });

    const worker = createMemoryWorker();
    const settings = worker.getSettings();
    let indexMode: 'hints' | 'deep' = 'hints';
    const manager = new RpcHandlerManager({ scopePrefix: 'machine_1', encryptionMode: 'plain', logger: () => {} });
    registerMachineMemoryRpcHandlers({
      rpcHandlerManager: manager,
      memoryWorker: {
        ...worker,
        getSettings: () => ({
          ...settings, indexMode, deep: { ...settings.deep, includeToolOutput: true },
        }),
      },
    });
    const readWindow = async () => MemoryWindowV1Schema.parse(await manager.handleRequest({
      method: `machine_1:${RPC_METHODS.DAEMON_MEMORY_GET_WINDOW}`,
      params: { v: 1, sessionId, seqFrom: 1, seqTo: 2 },
    })).snippets[0]?.text;

    const hints = await readWindow();
    expect(hints).toContain('ordinary context');
    expect(hints).not.toContain(output);

    indexMode = 'deep';
    const deep = await readWindow();
    expect(deep).toContain(output);
  });

  it.each(['implicit', 'explicit'] as const)('retains newer messages across short native pages when the open is %s', async (opening) => {
    const source = { type: 'external_transcript', agentId: 'pi', sourceKey: 'local', nativeSessionId: 'native' } as const;
    const item = (createdAtMs: number) => ({
      id: String(createdAtMs),
      createdAtMs,
      raw: { role: 'user', content: { type: 'text', text: `Message ${createdAtMs}` } },
    } as const);
    // The native reader returns each page oldest-first and pages toward older history.
    const pages = new Map<string | undefined, AgentExternalSessionsTranscriptPage>([
      [undefined, { items: [item(6), item(7)], nextCursor: 'sidechain', hasMore: true }],
      ['sidechain', { items: [{ ...item(5), id: 'hidden', sidechainId: 'side-thread' }], nextCursor: 'middle', hasMore: true }],
      ['middle', { items: [item(4), item(5)], nextCursor: 'target', hasMore: true }],
      ['target', { items: [item(1), item(2), item(3)], nextCursor: null, hasMore: false }],
    ]);
    const worker = createMemoryWorker();
    const settings = worker.getSettings();
    const manager = new RpcHandlerManager({ scopePrefix: 'machine_1', encryptionMode: 'plain', logger: () => {} });
    registerMachineMemoryRpcHandlers({
      rpcHandlerManager: manager,
      memoryWorker: {
        ...worker,
        getSettings: () => ({
          ...settings,
          conversationSearch: {
            ...settings.conversationSearch,
            indexExternal: { ...settings.conversationSearch.indexExternal, enabled: true, agents: [source.agentId] },
          },
          hints: { ...settings.hints, paddingMessagesOnVerify: 4 },
        }),
        readExternalTranscriptPage: async ({ cursor }) => pages.get(cursor) ?? null,
      },
    });

    const window = MemoryWindowV1Schema.parse(await manager.handleRequest({
      method: `machine_1:${RPC_METHODS.DAEMON_MEMORY_GET_WINDOW}`,
      params: { v: 1, source, sourceItemId: '2', ...(opening === 'explicit' ? { cursor: 'target' } : {}) },
    }));

    expect(window.externalSnippets?.map(({ sourceItemId, text }) => [sourceItemId, text])).toEqual(
      [1, 2, 3, 4, 5, 6].map((id) => [String(id), `User: Message ${id}`]),
    );
  });
});
