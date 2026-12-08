import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { openDeepIndexDb, openDeepIndexReader, type DeepIndexReader } from '@/daemon/memory/deepIndex/deepIndexDb';
import { DEFAULT_MEMORY_SETTINGS } from '@/settings/memorySettings';
import { registerMachineMemoryRpcHandlers } from './rpcHandlers.memory';

describe('rpcHandlers.memory (deep search routing)', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.resetModules();
    vi.unmock('@huggingface/transformers');
  });

  it('routes deep mode queries to the deep index when available', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-rpc-memory-deep-'));
    let reader: DeepIndexReader | undefined;
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      db.init();
      db.insertChunk({
        sessionId: 's1',
        seqFrom: 0,
        seqTo: 2,
        createdAtFromMs: 1,
        createdAtToMs: 2,
        text: 'We discussed Openclaw and deep memory search.',
      });
      db.insertChunk({
        sessionId: 'active-decoy',
        seqFrom: 0,
        seqTo: 2,
        createdAtFromMs: 99,
        createdAtToMs: 100,
        text: 'We discussed Openclaw and deep memory search.',
      });
      db.close();

      const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          handlers.set(method, handler);
        },
      } as any;

      const memoryWorker = {
        stop: () => {},
        waitForReady: async () => {},
        reloadSettings: async () => {},
        clearIndex: async () => {},
        ensureUpToDate: async () => {},
      removeSessions: async () => {},
      reconcileRetainedSessionAccess: async () => {},
      listIndexedSessionIds: () => [],
      applySessionArchivedState: async () => {},
        getEmbeddingsDiagnostics: () => ({
          mode: 'disabled' as const,
          presetId: null,
          providerKind: null,
          modelId: null,
          runtimeState: 'unavailable' as const,
          usingFallback: false,
          lastError: null,
        }),
        getWorkerStatus: () => ({
          state: 'idle' as const,
          lastTickAtMs: null,
          lastInventoryAtMs: null,
          currentSessionId: null,
          currentPhase: null,
        }),
        getSettings: () => ({
          ...DEFAULT_MEMORY_SETTINGS,
          v: 1,
          enabled: true,
          enabledAtMs: 1,
          indexMode: 'deep' as const,
          defaultScope: { type: 'global' as const },
          backfillPolicy: 'new_only' as const,
          deleteOnDisable: false,
          hints: {
            ...DEFAULT_MEMORY_SETTINGS.hints,
            summarizerBackendId: 'claude',
            summarizerModelId: 'default',
            summarizerPermissionMode: 'no_tools',
            windowSizeMessages: 40,
            maxShardChars: 12_000,
            maxSummaryChars: 500,
            paddingMessagesOnVerify: 8,
            updateMode: 'onIdle',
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
            ...DEFAULT_MEMORY_SETTINGS.deep,
            recentDays: 30,
            maxChunkChars: 12_000,
            maxChunkMessages: 50,
            minChunkMessages: 5,
            includeAssistantAcpMessage: true,
            includeToolOutput: false,
            candidateLimit: 200,
            previewChars: 240,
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
          budgets: { maxDiskMbLight: 250, maxDiskMbDeep: 1500 },
          worker: {
            tickIntervalMs: 10_000,
            inventoryRefreshIntervalMs: 60_000,
            maxSessionsPerTick: 2,
            sessionListPageLimit: 50,
          },
        } as const),
        borrowSearchIndexReaders: () => ({
          signal: new AbortController().signal,
          summary: () => { throw new Error('This fixture has only a deep index'); },
          deep: () => reader ??= openDeepIndexReader({ dbPath }),
        }),
        getTier1DbPath: () => null,
        getDeepDbPath: () => dbPath,
      };

      registerMachineMemoryRpcHandlers({
        rpcHandlerManager,
        memoryWorker,
      });

      const handler = handlers.get(RPC_METHODS.DAEMON_MEMORY_SEARCH);
      expect(handler).toBeTruthy();

      expect(await handler!({ v: 1, query: 'openclaw', scope: { type: 'project', projectRef: { serverId: 'home', projectKey: 'project' } }, mode: 'deep' }))
        .toMatchObject({ ok: false, errorCode: 'memory_project_scope_unsupported' });

      const res = await handler!({
        v: 1,
        query: 'openclaw',
        scope: { type: 'global' },
        mode: 'deep',
        eligibleSessionIds: ['s1'],
        maxResults: 1,
      });
      const out = res as any;
      expect(out.ok).toBe(true);
      expect(out.hits?.[0]?.sessionId).toBe('s1');
    } finally {
      reader?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('falls back to fts-only deep search when embeddings initialization fails', async () => {
    vi.doMock('@huggingface/transformers', () => {
      throw new Error('missing onnx runtime');
    });

    const dir = await mkdtemp(join(tmpdir(), 'happier-rpc-memory-deep-emb-fail-'));
    let reader: DeepIndexReader | undefined;
    try {
      const dbPath = join(dir, 'deep.sqlite');
      const db = openDeepIndexDb({ dbPath });
      db.init();
      db.insertChunk({
        sessionId: 's1',
        seqFrom: 0,
        seqTo: 2,
        createdAtFromMs: 1,
        createdAtToMs: 2,
        text: 'banana-embeddings-qa daemon-local encrypted indexing progressive backfill',
      });
      db.close();

      const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
      const rpcHandlerManager = {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => {
          handlers.set(method, handler);
        },
      } as any;

      const memoryWorker = {
        stop: () => {},
        waitForReady: async () => {},
        reloadSettings: async () => {},
        clearIndex: async () => {},
        ensureUpToDate: async () => {},
      removeSessions: async () => {},
      reconcileRetainedSessionAccess: async () => {},
      listIndexedSessionIds: () => [],
      applySessionArchivedState: async () => {},
        getEmbeddingsDiagnostics: () => ({
          mode: 'preset' as const,
          presetId: 'balanced' as const,
          providerKind: 'local_transformers' as const,
          modelId: 'Xenova/all-MiniLM-L6-v2',
          runtimeState: 'unavailable' as const,
          usingFallback: false,
          lastError: null,
        }),
        getWorkerStatus: () => ({
          state: 'idle' as const,
          lastTickAtMs: null,
          lastInventoryAtMs: null,
          currentSessionId: null,
          currentPhase: null,
        }),
        getSettings: () => ({
          ...DEFAULT_MEMORY_SETTINGS,
          v: 1,
          enabled: true,
          enabledAtMs: 1,
          indexMode: 'deep' as const,
          defaultScope: { type: 'global' as const },
          backfillPolicy: 'new_only' as const,
          deleteOnDisable: false,
          hints: {
            ...DEFAULT_MEMORY_SETTINGS.hints,
            summarizerBackendId: 'claude',
            summarizerModelId: 'default',
            summarizerPermissionMode: 'no_tools',
            windowSizeMessages: 40,
            maxShardChars: 12_000,
            maxSummaryChars: 500,
            paddingMessagesOnVerify: 8,
            updateMode: 'onIdle',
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
            ...DEFAULT_MEMORY_SETTINGS.deep,
            recentDays: 30,
            maxChunkChars: 12_000,
            maxChunkMessages: 50,
            minChunkMessages: 5,
            includeAssistantAcpMessage: true,
            includeToolOutput: false,
            candidateLimit: 200,
            previewChars: 240,
            failureBackoffBaseMs: 60_000,
            failureBackoffMaxMs: 3_600_000,
          },
          embeddings: {
            mode: 'preset' as const,
            presetId: 'balanced' as const,
            custom: null,
            blend: {
              ftsWeight: 0.7,
              embeddingWeight: 0.3,
            },
          },
          budgets: { maxDiskMbLight: 250, maxDiskMbDeep: 1500 },
          worker: {
            tickIntervalMs: 10_000,
            inventoryRefreshIntervalMs: 60_000,
            maxSessionsPerTick: 2,
            sessionListPageLimit: 50,
          },
        } as const),
        borrowSearchIndexReaders: () => ({
          signal: new AbortController().signal,
          summary: () => { throw new Error('This fixture has only a deep index'); },
          deep: () => reader ??= openDeepIndexReader({ dbPath }),
        }),
        getTier1DbPath: () => null,
        getDeepDbPath: () => dbPath,
      };

      registerMachineMemoryRpcHandlers({
        rpcHandlerManager,
        memoryWorker,
      });

      const handler = handlers.get(RPC_METHODS.DAEMON_MEMORY_SEARCH);
      expect(handler).toBeTruthy();

      const res = await handler!({
        v: 1,
        query: 'banana-embeddings-qa',
        scope: { type: 'global' },
        mode: 'deep',
      });
      const out = res as any;
      expect(out.ok).toBe(true);
      expect(out.hits?.[0]?.sessionId).toBe('s1');
    } finally {
      reader?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
