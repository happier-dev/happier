import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CHANNEL_STATE_COLLECTION } from './collections.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { sessionPullRequestBindingFixture, settledSessionAttentionFixture } from './testkit/sessionPullRequestBindingFixture.js';
import { CHANNELS_PROVIDER_POINT_REF } from './manifest.js';
import { channelsProviderDescriptorFixture } from './testkit/operationOnlyTargetedContributionsFixture.js';
import { GITHUB_PLUGIN } from '../../scm-github/src/manifest.js';
import { GITHUB_CHANNEL_PULL_REQUESTS } from '../../scm-github/src/githubChannelContribution.js';
import { refreshSessionPullRequestBindingsForInvocation } from './management.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('refreshSessionPullRequestBindingsForInvocation concurrency', () => {
  it('parallelizes PR settlement actions and post-merge archives across sessions while keeping shared connectionRow CAS mutations sequential', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const providerObservation = channelsProviderDescriptorFixture(GITHUB_PLUGIN.manifest)
      .observeForSelf(CHANNELS_PROVIDER_POINT_REF, { onInvalidated() {} });
    const { contributions: [provider] } = await providerObservation.readCurrent();
    providerObservation.dispose();
    if (provider === undefined) throw new Error('Expected the channel provider contribution.');
    const connection = createCurrentConversationConnectionFixture({
      connectionId: 'conn-1',
      authority: {
        providerPluginId: provider.contributor.pluginId,
        providerContributionSelection: { contributionId: provider.contributor.contributionId },
        providerSetupInput: {},
        credentialRef: null,
        transportOrigin: { serverIdentityId: 'srv_test', machineId: 'machine-1' },
        providerConnectionKey: 'github:conn-1',
        providerConfig: {},
        routingIdentityKey: 'f'.repeat(43),
        integrationPrincipal: { id: 'github-bot', label: 'GitHub' },
        authorityEpoch: 1,
      },
    });
    const connectionRow = await state.put(connection, { expectedRevision: 'absent' });

    const bindingA = sessionPullRequestBindingFixture('pr-binding-a', 'session-a', 101, 'open');
    const targetA = {
      ...bindingA.payload.target,
      pullRequestWatch: { policy: { mode: 'autoFix' as const, archiveAfterMerge: true } },
    };
    const rowA = await state.put(
      withChannelStateSessionIdentity(
        { ...bindingA, 'connection-id': 'conn-1', payload: { ...bindingA.payload, target: targetA } },
        targetA,
      ),
      { expectedRevision: 'absent' },
    );

    const bindingB = sessionPullRequestBindingFixture('pr-binding-b', 'session-b', 102, 'open');
    const targetB = {
      ...bindingB.payload.target,
      pullRequestWatch: { policy: { mode: 'autoFix' as const, archiveAfterMerge: true } },
    };
    const rowB = await state.put(
      withChannelStateSessionIdentity(
        { ...bindingB, 'connection-id': 'conn-1', payload: { ...bindingB.payload, target: targetB } },
        targetB,
      ),
      { expectedRevision: 'absent' },
    );

    const settlementStarted: string[] = [];
    const settlementDeferreds = new Map<string, ReturnType<typeof createDeferred<{ ok: boolean } | ReturnType<typeof settledSessionAttentionFixture>>>>();
    const archiveStatusStarted: string[] = [];
    const archiveStatusDeferreds = new Map<string, ReturnType<typeof createDeferred<Record<string, unknown>>>>();
    const archivedSessions: string[] = [];

    const execute = vi.fn(async (actionId: string, input: { sessionId: string } | { sessionIds: string[] }) => {
      const sessionId = 'sessionIds' in input ? input.sessionIds[0] : input.sessionId;
      if (!sessionId) throw new Error('Missing settlement Session id');
      if (actionId === 'session.read_state.set' || actionId === 'session.attention.set') {
        const key = `${actionId}:${sessionId}`;
        settlementStarted.push(key);
        const deferred = createDeferred<{ ok: boolean } | ReturnType<typeof settledSessionAttentionFixture>>();
        settlementDeferreds.set(key, deferred);
        return deferred.promise;
      }
      if (actionId === 'session.status.get') {
        archiveStatusStarted.push(sessionId);
        const deferred = createDeferred<Record<string, unknown>>();
        archiveStatusDeferreds.set(sessionId, deferred);
        return deferred.promise;
      }
      if (actionId === 'session.archive') {
        archivedSessions.push(sessionId);
        return { success: true, sessionId };
      }
      throw new Error(`Unexpected action ${actionId}`);
    });

    const context = {
      signal: new AbortController().signal,
      services: {
        actions: { execute },
        logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        storage: {
          account: {
            collection: (definition: { id: string }) => {
              if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error('Unexpected collection');
              return state;
            },
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const mergedEndpointA = {
      ...bindingA.payload.endpoint,
      pullRequestState: { state: 'merged' as const, observedAt: 200 },
    };
    const mergedEndpointB = {
      ...bindingB.payload.endpoint,
      pullRequestState: { state: 'merged' as const, observedAt: 200 },
    };

    const refreshPromise = refreshSessionPullRequestBindingsForInvocation({
      provider: GITHUB_CHANNEL_PULL_REQUESTS,
      connectionRow: connectionRow as never,
      bindingRows: [rowA as never, rowB as never],
      endpoints: [mergedEndpointA as never, mergedEndpointB as never],
    }, context);

    // 1. All 4 settlement actions (2 per session) must overlap concurrently.
    await vi.waitFor(() => {
      expect(settlementStarted).toHaveLength(4);
    }, { timeout: 250 });

    for (const sessionId of ['session-a', 'session-b']) {
      settlementDeferreds.get(`session.read_state.set:${sessionId}`)?.resolve({ ok: true });
      settlementDeferreds.get(`session.attention.set:${sessionId}`)?.resolve(settledSessionAttentionFixture(sessionId));
    }

    // 2. After sequential CAS binding commits succeed, both post-merge archives must overlap concurrently.
    await vi.waitFor(() => {
      expect(archiveStatusStarted).toHaveLength(2);
    }, { timeout: 250 });

    for (const [sessionId, deferred] of archiveStatusDeferreds.entries()) {
      deferred.resolve({
        session: { id: sessionId, pendingCount: 0, pendingBlockedCount: 0, archivedAt: null },
        awareness: { runtime: 'idle', freshness: 'live', availability: 'complete' },
        pendingRequests: [],
        agentState: { pendingRequestsCount: 0 },
      });
    }

    const result = await refreshPromise;
    expect(result.bindingRows.map(row => row.revision)).toEqual([2, 2]);
    expect(archivedSessions.sort()).toEqual(['session-a', 'session-b']);
  });
});
