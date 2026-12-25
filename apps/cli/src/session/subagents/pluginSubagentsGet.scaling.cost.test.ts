import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1 } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { readCapturedField } from '@/testkit/http/capturedRequest';

import { createHostSubagentStore } from './hostSubagentStore';
import { createPluginSubagentsService, type PluginSubagentHostIdentity } from './pluginSubagentsService';
import { createServerPluginSubagentDurableCustody } from './serverPluginSubagentDurableCustody';

const identity: PluginSubagentHostIdentity = {
  pluginId: 'acme.plugin',
  contributionId: 'assistant',
  sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-scaling', installSource: 'npm' },
  parentSessionId: 'session-scaling-1',
};

const credentials = {
  token: 'account-token',
  encryption: null,
} as const;

const capability = {
  capability: 'session.subagents.durable-custody.v1',
  summaryPageSize: 256,
  maxReceipts: 4_096,
  receiptRetentionMs: 86_400_000,
};

function rawPlainSession(id = identity.parentSessionId) {
  return {
    id,
    seq: 1,
    createdAt: 10,
    updatedAt: 20,
    active: true,
    activeAt: 20,
    archivedAt: null,
    encryptionMode: 'plain' as const,
    metadata: '{}',
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 1,
    dataEncryptionKey: null,
  };
}

type StoredRecord = {
  subagentId: string;
  groupId: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'aborted';
  revision: number;
  updatedAt: number;
  content: Record<string, unknown>;
};

function createScaledSubagentHarness(count: number) {
  const targetIndex = Math.floor(count / 2);
  const records = new Map<string, StoredRecord>();
  for (let i = 0; i < count; i += 1) {
    const subagentId = `plugin-subagent-v1:sha256:${String(i).padStart(64, '0')}`;
    records.set(subagentId, {
      subagentId,
      groupId: 'workers',
      status: 'running',
      revision: 1,
      updatedAt: 1_000 + i,
      content: i === targetIndex
        ? {
            t: 'plain',
            format: SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1,
            v: {
              observation: { index: i },
              nativeChild: { vendorSessionId: `vendor-${i}`, sidechainId: `side-${i}`, label: `Target ${i}` },
            },
          }
        : { t: 'plain', v: { index: i } },
    });
  }
  const targetId = `plugin-subagent-v1:sha256:${String(targetIndex).padStart(64, '0')}`;

  const counters = {
    listGetCalls: 0,
    contentForCalls: [] as string[],
    recordsTransferred: 0,
    sessionFetchCalls: 0,
    storeListCalls: 0,
    storeListCustodyCalls: 0,
    storeMaterializeCustodyCalls: 0,
  };

  let httpFailure: { status: number; data: unknown } | null = null;
  let currentCredentials: typeof credentials | null = credentials;

  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const href = String(url);
    if (href.endsWith('/capability')) return { status: 200, data: capability } as never;
    if (href.includes('/subagents/custody')) {
      if (httpFailure) return httpFailure as never;
      const selected = readCapturedField(config?.params, 'contentFor');
      if (typeof selected === 'string') {
        counters.contentForCalls.push(selected);
        const record = records.get(selected);
        const returned = record ? [record] : [];
        counters.recordsTransferred += returned.length;
        return { status: 200, data: { records: returned } } as never;
      }
      counters.listGetCalls += 1;
      const summaries = [...records.values()].map(({ content: _content, ...summary }) => summary);
      counters.recordsTransferred += summaries.length;
      return { status: 200, data: { records: summaries } } as never;
    }
    counters.sessionFetchCalls += 1;
    return { status: 200, data: { session: rawPlainSession() } } as never;
  });

  const store = createHostSubagentStore();
  const trackedStore = {
    ...store,
    list: (...args: Parameters<typeof store.list>) => {
      counters.storeListCalls += 1;
      return store.list(...args);
    },
    listCustody: (...args: Parameters<typeof store.listCustody>) => {
      counters.storeListCustodyCalls += 1;
      return store.listCustody(...args);
    },
    materializeCustody: (...args: Parameters<typeof store.materializeCustody>) => {
      counters.storeMaterializeCustodyCalls += 1;
      return store.materializeCustody(...args);
    },
  };

  const service = createPluginSubagentsService({
    store: trackedStore,
    identity,
    isCurrent: () => true,
    durableCustody: createServerPluginSubagentDurableCustody({
      credentials,
      readCredentials: async () => currentCredentials,
      identity,
    }),
  });

  const resetCounters = () => {
    counters.listGetCalls = 0;
    counters.contentForCalls.length = 0;
    counters.recordsTransferred = 0;
    counters.sessionFetchCalls = 0;
    counters.storeListCalls = 0;
    counters.storeListCustodyCalls = 0;
    counters.storeMaterializeCustodyCalls = 0;
  };

  return {
    records,
    targetIndex,
    targetId,
    store,
    service,
    counters,
    resetCounters,
    setHttpFailure: (failure: { status: number; data: unknown } | null) => { httpFailure = failure; },
    setCredentials: (next: typeof credentials | null) => { currentCredentials = next; },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pluginSubagentsService.get(id) O(1) scaling and steady-state cost contracts', () => {
  for (const count of [10, 100]) {
    it(`matched real-N (N=${count}): cold and steady-state get(id) stay O(1) with 0 list GETs and 0 store.listCustody scans`, async () => {
      const harness = createScaledSubagentHarness(count);
      const { service, store, records, targetId, targetIndex, counters, resetCounters } = harness;

      // 1. Cold get(targetId): 0 full list GETs, 0 store.listCustody scans, 1 contentFor GET, 1 record transferred, 1 materialize.
      const found = await service.get(targetId);
      expect(found).toMatchObject({
        id: targetId,
        groupId: 'workers',
        status: 'running',
        updatedAtMs: 1_000 + targetIndex,
      });
      expect(await store.get({ id: targetId, parentSessionId: identity.parentSessionId })).toMatchObject({
        origin: 'agent',
        kind: 'native',
        label: `Target ${targetIndex}`,
        vendorRef: { agentSessionId: `vendor-${targetIndex}` },
        transcript: { parentSessionId: identity.parentSessionId, sidechainId: `side-${targetIndex}` },
      });
      expect(counters.listGetCalls).toBe(0);
      expect(counters.storeListCalls).toBe(0);
      expect(counters.storeListCustodyCalls).toBe(0);
      expect(counters.storeMaterializeCustodyCalls).toBe(1);
      expect(counters.contentForCalls).toEqual([targetId]);
      expect(counters.recordsTransferred).toBe(1);

      // 2. Warm the entire session inventory via list() (so all N subagents are materialized in steady state).
      resetCounters();
      const page = await service.list({ limit: count });
      expect(page.items).toHaveLength(count);
      expect(counters.listGetCalls).toBe(1);

      // 3. Steady-state control: K=5 repeated get(targetId) calls with all N subagents locally cached
      //    do 0 full list GETs, 0 store.listCustody scans, 0 materializations, 0 session crypto re-fetches,
      //    and transfer exactly 1 targeted record per call (K=5 total, NOT K*N).
      const steadyCalls = 5;
      resetCounters();
      for (let i = 0; i < steadyCalls; i += 1) {
        const steady = await service.get(targetId);
        expect(steady).toEqual(found);
      }
      expect(counters.listGetCalls).toBe(0);
      expect(counters.storeListCalls).toBe(0);
      expect(counters.storeListCustodyCalls).toBe(0);
      expect(counters.storeMaterializeCustodyCalls).toBe(0);
      expect(counters.sessionFetchCalls).toBe(0);
      expect(counters.contentForCalls).toEqual(Array.from({ length: steadyCalls }, () => targetId));
      expect(counters.recordsTransferred).toBe(steadyCalls);

      // 4. Server-side revision advance is observed and mirrored on exact get(targetId).
      const existing = records.get(targetId)!;
      records.set(targetId, { ...existing, status: 'completed', revision: 2, updatedAt: 2_000 });
      resetCounters();
      const updated = await service.get(targetId);
      expect(updated).toMatchObject({ id: targetId, status: 'completed', updatedAtMs: 2_000 });
      expect(counters.listGetCalls).toBe(0);
      expect(counters.storeListCustodyCalls).toBe(0);
      expect(counters.storeMaterializeCustodyCalls).toBe(1);
      expect(counters.contentForCalls).toEqual([targetId]);
      expect(counters.recordsTransferred).toBe(1);
    });
  }

  it('preserves missing/blank, auth/retirement refusals, and missing-credentials semantics on get(id)', async () => {
    const harness = createScaledSubagentHarness(25);
    const { service, targetId, counters, resetCounters, setHttpFailure, setCredentials } = harness;

    // 1. Missing or blank subagentId returns null with 0 full list GETs.
    resetCounters();
    await expect(service.get('missing-subagent')).resolves.toBeNull();
    await expect(service.get('   ')).resolves.toBeNull();
    expect(counters.listGetCalls).toBe(0);
    expect(counters.storeListCustodyCalls).toBe(0);
    expect(counters.contentForCalls).toEqual(['missing-subagent']);

    // 2. Authorization, retirement, and missing-credentials failures propagate unchanged on get(id).
    setHttpFailure({ status: 401, data: { error: 'unauthorized' } });
    await expect(service.get(targetId)).rejects.toMatchObject({ code: 'not_authenticated' });
    setHttpFailure({ status: 409, data: { error: 'source-retired' } });
    await expect(service.get(targetId)).rejects.toMatchObject({ code: 'plugin_subagent_source_retired' });
    setHttpFailure(null);
    setCredentials(null);
    await expect(service.get(targetId)).rejects.toMatchObject({ code: 'plugin_subagent_credentials_unavailable' });
  });
});
