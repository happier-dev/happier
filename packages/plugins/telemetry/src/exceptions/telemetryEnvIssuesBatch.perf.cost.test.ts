import { describe, expect, it, vi } from 'vitest';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { TriageScanResultV1Schema } from '@happier-dev/triage-protocol/v1';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';

import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, type ExceptionIssueRecord } from './issueRecord.js';
import { TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ } from './serviceFactIds.js';
import {
  scanTelemetryExceptions,
  TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1,
  TELEMETRY_EXCEPTION_SOURCE_V1,
} from './source.js';
import { TELEMETRY_EXCEPTION_SOURCE_ACTIONS } from './sourceActions.js';

const instance = {
  v: 1 as const,
  instance: {
    source: TELEMETRY_EXCEPTION_SOURCE_V1,
    sourceInstanceId: '0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b2c',
  },
  binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding,
  localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
  configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration,
};

function issueRecord(
  id: string,
  environmentId: string,
  status: ExceptionIssueRecord['status'],
  lastSeenAtMs: number,
): ExceptionIssueRecord {
  return {
    id,
    environmentId,
    fingerprint: `fp-${environmentId}-${id}`,
    title: `Error ${id}`,
    serviceName: 'api',
    status,
    count: 1,
    firstSeenAtMs: 1,
    lastSeenAtMs,
    asOfMs: lastSeenAtMs,
    createdAtMs: 1,
    updatedAtMs: lastSeenAtMs,
  };
}

describe('Telemetry Environment issue batching and concurrency cost contracts (W14)', () => {
  it('batches Environment header reads via deployments.environments.list and reads collector Environments in parallel in readEnvironmentIssueFacts', async () => {
    const account = createInMemoryAccountCollection({
      definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
      pluginId: 'happier.telemetry',
    });
    account.control.seed(issueRecord('own-1', 'env-1', 'open', 100));

    const envIds = ['env-1', 'env-2', 'env-3', 'env-4', 'env-5', 'env-6'] as const;
    const collectorEnvs = new Set(['env-1', 'env-2', 'env-3', 'env-4']);

    const envGetCalls: unknown[] = [];
    const envListCalls: unknown[] = [];
    let inFlightCollectors = 0;
    let maxInFlightCollectors = 0;
    let enteredCollectors = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    const execute = vi.fn(async (action: unknown, input: Record<string, unknown>) => {
      if (action === 'deployments.environments.get') {
        envGetCalls.push(input);
        const environmentId = String(input.environmentId);
        return {
          ok: true,
          environment: {
            id: environmentId,
            serverId: 'home',
            telemetryMachineId: collectorEnvs.has(environmentId) ? `collector-${environmentId}` : null,
          },
        };
      }
      if (action === 'deployments.environments.list') {
        envListCalls.push(input);
        const requested = Array.isArray(input.environmentIds) ? input.environmentIds.map(String) : [];
        return {
          ok: true,
          items: requested.map((id) => ({
            id,
            serverId: 'home',
            telemetryMachineId: collectorEnvs.has(id) ? `collector-${id}` : null,
          })),
          nextCursor: null,
        };
      }
      // Collector read: environment-issues
      const environmentId = String(input.environmentId);
      inFlightCollectors += 1;
      enteredCollectors += 1;
      maxInFlightCollectors = Math.max(maxInFlightCollectors, inFlightCollectors);
      if (enteredCollectors === collectorEnvs.size) {
        releaseBarrier();
      } else {
        // Yield so serial callers settle without deadlocking while parallel callers all overlap.
        await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 25))]);
      }
      inFlightCollectors -= 1;

      if (environmentId === 'env-4') {
        throw new Error('collector_offline');
      }
      const { fingerprint: _fp, ...visible } = issueRecord(`remote-${environmentId}`, environmentId, 'open', 500);
      return {
        kind: 'page' as const,
        items: environmentId === 'env-1'
          ? [{ ...visible, id: 'own-1', lastSeenAtMs: 100 }, visible]
          : [visible],
      };
    });

    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'reader' },
      services: {
        storage: { account: { collection: () => account.collection } },
        actions: { execute },
      },
    } as unknown as PluginAccountActionContext;

    const result = await TELEMETRY_EXCEPTION_SOURCE_ACTIONS[TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ.localId].run(
      { environmentIds: [...envIds] },
      context,
    );

    // Cost contract: 1 batched deployments.environments.list instead of N deployments.environments.get.
    expect(envGetCalls).toHaveLength(0);
    expect(envListCalls).toHaveLength(1);
    expect(envListCalls[0]).toMatchObject({ serverId: 'home', environmentIds: [...envIds] });
    // Cost contract: all 4 collector Environments execute concurrently, not sequentially.
    expect(maxInFlightCollectors).toBe(4);

    // Correctness: own + remote deduplicated, offline collector gracefully skipped, order preserved.
    expect(result.map((entry) => ({ environmentId: entry.environmentId, openCount: entry.openCount }))).toEqual([
      { environmentId: 'env-1', openCount: 2 },
      { environmentId: 'env-2', openCount: 1 },
      { environmentId: 'env-3', openCount: 1 },
      { environmentId: 'env-4', openCount: 0 },
      { environmentId: 'env-5', openCount: 0 },
      { environmentId: 'env-6', openCount: 0 },
    ]);
    expect(result[0]?.latest?.seenAtMs).toBe(500);
  });

  it('pages deployments.environments.list by full pages instead of limit:1 and avoids re-fetching per Environment or issue page in scanTelemetryExceptions', async () => {
    const account = createInMemoryAccountCollection({
      definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
      pluginId: 'happier.telemetry',
    });

    const environments = Array.from({ length: 12 }, (_, idx) => ({
      id: `env-${idx + 1}`,
      serverId: 'home',
      telemetryMachineId: idx === 2 || idx === 7 || idx === 11 ? `collector-${idx + 1}` : null,
    }));

    const envListCalls: Array<Record<string, unknown>> = [];
    const execute = vi.fn(async (action: unknown, input: Record<string, unknown>) => {
      if (action === 'deployments.environments.list') {
        envListCalls.push(input);
        const start = typeof input.cursor === 'string' ? Number(input.cursor) : 0;
        const pageSize = typeof input.limit === 'number' ? input.limit : 50;
        const slice = environments.slice(start, start + pageSize);
        const nextIndex = start + slice.length;
        return {
          ok: true,
          items: slice,
          nextCursor: nextIndex < environments.length ? String(nextIndex) : null,
        };
      }
      const environmentId = String(input.environmentId);
      const cursor = typeof input.cursor === 'string' ? input.cursor : undefined;
      if (environmentId === 'env-3') {
        const id = cursor === 'p2' ? 'issue-3b' : 'issue-3a';
        const { fingerprint: _fp, ...visible } = issueRecord(id, environmentId, 'open', cursor === 'p2' ? 20 : 10);
        return {
          kind: 'page' as const,
          items: [visible],
          ...(cursor === 'p2' ? {} : { nextCursor: 'p2' }),
          changeCursor: 1,
        };
      }
      if (environmentId === 'env-8') {
        const { fingerprint: _fp, ...visible } = issueRecord('issue-8a', environmentId, 'open', 30);
        return { kind: 'page' as const, items: [visible], changeCursor: 1 };
      }
      if (environmentId === 'env-12') {
        const { fingerprint: _fp, ...visible } = issueRecord('issue-12a', environmentId, 'open', 40);
        return { kind: 'page' as const, items: [visible], changeCursor: 1 };
      }
      return { kind: 'page' as const, items: [], changeCursor: 1 };
    });

    const collectionWithSharing = {
      ...account.collection,
      sharing: { sharedWithMe: async () => ({ rows: [], changeCursor: 0 }) },
    };
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'reader' },
      services: {
        storage: { account: { collection: () => collectionWithSharing } },
        actions: { execute },
      },
    } as unknown as PluginAccountActionContext;

    const full = TriageScanResultV1Schema.parse(
      await scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 50 } }, context),
    );
    expect(full.kind).toBe('complete');
    if (full.kind !== 'complete') throw new Error('Expected complete scan');
    expect(full.evidence).toEqual({ kind: 'walkFinished' });
    expect(full.observations.map((obs) => obs.localRef.entryId)).toEqual([
      'issue-3a',
      'issue-3b',
      'issue-8a',
      'issue-12a',
    ]);
    // Cost contract: 1 full-page deployments.environments.list call instead of 13 limit:1 calls.
    expect(envListCalls).toHaveLength(1);
    expect(envListCalls[0]).not.toHaveProperty('limit', 1);

    // Also verify continuation mid-page across Environments does not drop or duplicate entries.
    envListCalls.length = 0;
    const collected: string[] = [];
    let page = TriageScanResultV1Schema.parse(
      await scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 2 } }, context),
    );
    while (page.kind === 'page') {
      collected.push(...page.observations.map((obs) => obs.localRef.entryId));
      page = TriageScanResultV1Schema.parse(
        await scanTelemetryExceptions({ v: 1, instance, page: { kind: 'continuation', continuation: page.continuation } }, context),
      );
    }
    expect(page.kind).toBe('complete');
    if (page.kind !== 'complete') throw new Error('Expected complete continuation walk');
    collected.push(...page.observations.map((obs) => obs.localRef.entryId));
    expect(collected).toEqual(['issue-3a', 'issue-3b', 'issue-8a', 'issue-12a']);
  });
});
