import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import { SessionSubagentCustodyMutationRequestV1Schema } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';

import { createHostSubagentStore } from './hostSubagentStore';
import {
  createPluginSubagentsService,
  type PluginSubagentDurableSummary,
  type PluginSubagentHostIdentity,
} from './pluginSubagentsService';
import { createServerPluginSubagentDurableCustody } from './serverPluginSubagentDurableCustody';

const identity: PluginSubagentHostIdentity = {
  pluginId: 'acme.plugin',
  contributionId: 'assistant',
  sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-cost', installSource: 'npm' },
  parentSessionId: 'session-cost-1',
};

const credentials = {
  token: 'account-token',
  encryption: null,
} as const;

const capability = {
  capability: 'session.subagents.durable-custody.v1',
  summaryPageSize: 256,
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plugin subagents & durable custody cost contracts', () => {
  it('serverPluginSubagentDurableCustody tracks known revisions to eliminate 409 CAS conflicts and list fallback GETs on updates', async () => {
    const records = new Map<string, { subagentId: string; groupId: string | null; status: string; revision: number; updatedAt: number }>();
    let custodyPostCalls = 0;
    let custodyListGetCalls = 0;
    let casConflicts = 0;

    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const href = String(url);
      if (href.endsWith('/capability')) return { status: 200, data: capability } as never;
      if (href.includes('/subagents/custody')) {
        custodyListGetCalls += 1;
        const contentFor = readCapturedField(config?.params, 'contentFor');
        if (typeof contentFor === 'string') {
          const record = records.get(contentFor);
          return { status: 200, data: { records: record ? [{ ...record, content: { t: 'plain', v: null } }] : [] } } as never;
        }
        return { status: 200, data: { records: [...records.values()] } } as never;
      }
      return { status: 200, data: { session: rawPlainSession() } } as never;
    });

    vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
      custodyPostCalls += 1;
      const req = body as {
        subagentId: string;
        groupId: string | null;
        expectedRevision: number | null;
        status: string;
      };
      const existing = records.get(req.subagentId);
      if (!existing) {
        if (req.expectedRevision !== null) {
          casConflicts += 1;
          return { status: 409, data: { error: 'cas-conflict' } } as never;
        }
        const created = { subagentId: req.subagentId, groupId: req.groupId, status: req.status, revision: 0, updatedAt: 100 };
        records.set(req.subagentId, created);
        return { status: 200, data: { replayed: false, record: created } } as never;
      }
      if (req.expectedRevision !== existing.revision) {
        casConflicts += 1;
        return { status: 409, data: { error: 'cas-conflict' } } as never;
      }
      const next = {
        subagentId: req.subagentId,
        groupId: req.groupId,
        status: req.status,
        revision: existing.revision + 1,
        updatedAt: existing.updatedAt + 10,
      };
      records.set(req.subagentId, next);
      return { status: 200, data: { replayed: false, record: next } } as never;
    });

    const custody = createServerPluginSubagentDurableCustody({ credentials, identity });
    const fullRequestParseSpy = vi.spyOn(SessionSubagentCustodyMutationRequestV1Schema, 'safeParse');

    // 1 create + 19 updates on the same subagent.
    for (let step = 0; step < 20; step += 1) {
      const result = await custody.mutate({
        scope: 'scope-1',
        operationId: `op-${step}`,
        subagentId: 'subagent-hot',
        groupId: 'workers',
        status: step === 19 ? 'completed' : 'running',
        detail: { step },
      });
      expect(result.revision).toBe(String(step));
    }

    // Zero guaranteed 409 CAS conflicts and zero fallback list GETs on linear self-updates.
    expect(casConflicts).toBe(0);
    expect(custodyPostCalls).toBe(20);
    expect(custodyListGetCalls).toBe(0);
    // boundedGroupId validates groupId directly without building/parsing a fake 10-field mutation request
    // (only the 20 real HTTP POST validations invoke SessionSubagentCustodyMutationRequestV1Schema.safeParse, vs 60 before).
    expect(fullRequestParseSpy).toHaveBeenCalledTimes(20);
    for (let i = 0; i < 50; i += 1) {
      expect(custody.normalizeGroupId(`workers-${i}`)).toBe(`workers-${i}`);
    }
    expect(fullRequestParseSpy).toHaveBeenCalledTimes(20);

    // Concurrent external writer advancing revision still triggers conflict recovery cleanly.
    const existing = records.get('subagent-hot')!;
    records.set('subagent-hot', { ...existing, revision: existing.revision + 1 });
    const recovered = await custody.mutate({
      scope: 'scope-1',
      operationId: 'op-external-cas',
      subagentId: 'subagent-hot',
      groupId: 'workers',
      status: 'completed',
      detail: { recovered: true },
    });
    expect(recovered.revision).toBe('21');
    expect(casConflicts).toBe(1);
    expect(custodyListGetCalls).toBe(1);
  });

  it('pluginSubagentsService preloads store refs in reconcile (O(1) store reads) and avoids double metadata parsing on list', async () => {
    const store = createHostSubagentStore();
    const count = 80;
    const durableSummaries: PluginSubagentDurableSummary[] = Array.from({ length: count }, (_, i) => ({
      id: `plugin-subagent-v1:sha256:${String(i).padStart(64, '0')}`,
      parentSessionId: identity.parentSessionId,
      groupId: 'workers',
      status: 'running' as const,
      revision: '1',
      updatedAtMs: 1_000 + i,
    }));

    // Pre-populate store at revision 1 so reconcile only needs to verify currentness.
    for (const summary of durableSummaries) {
      await store.materializeCustody({
        actor: { kind: 'plugin', pluginId: identity.pluginId, agentId: identity.contributionId },
        input: {
          id: summary.id,
          parentSessionId: summary.parentSessionId,
          origin: 'plugin',
          kind: 'custom',
          agentRef: { agentId: identity.contributionId },
          status: 'running',
          groupRef: { groupId: 'workers', groupKind: 'custom', memberId: summary.id },
          agentMetadata: {
            pluginServiceV1: {
              pluginId: identity.pluginId,
              contributionId: identity.contributionId,
              sourceCustody: identity.sourceCustody,
              localId: summary.id,
              revision: '1',
              updatedAtMs: summary.updatedAtMs,
            },
          },
          createdAt: summary.updatedAtMs,
        },
      });
    }

    let getCalls = 0;
    let listCalls = 0;
    const trackedStore = {
      ...store,
      get: (...args: Parameters<typeof store.get>) => {
        getCalls += 1;
        return store.get(...args);
      },
      listCustody: (...args: Parameters<typeof store.listCustody>) => {
        listCalls += 1;
        return store.listCustody(...args);
      },
    };
    const sourceCustodyParseSpy = vi.spyOn(PluginSourceCustodyV1Schema, 'safeParse');

    const service = createPluginSubagentsService({
      store: trackedStore,
      identity,
      isCurrent: () => true,
      durableCustody: {
        availability: () => ({ status: 'available' }),
        normalizeGroupId: (g) => g,
        list: async () => durableSummaries,
        mutate: async () => { throw new Error('unused'); },
        retire: async () => {},
      },
    });

    const page = await service.list({ limit: 100 });
    expect(page.items).toHaveLength(count);
    // Preloading via store.listCustody eliminates 80 serial store.get calls inside reconcile().
    expect(getCalls).toBe(0);
    expect(listCalls).toBe(2);
    // Single-pass metadata projection in projectOwnedSummary + reconcile (<= 2*count total vs 3*count before).
    expect(sourceCustodyParseSpy.mock.calls.length).toBeLessThanOrEqual(count * 2);
  });
});
