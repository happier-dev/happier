import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { sessionPullRequestBindingFixture } from './testkit/sessionPullRequestBindingFixture.js';
import { manageSessionPullRequestBindingForInvocation } from './management.js';

describe('disableSessionPullRequestTriggerBindings batch commit cost contract (W88-P6 W10)', () => {
  it('disables N PR trigger bindings on a shared connection in O(1) collection RTTs instead of 4N serial RTTs', async () => {
    const rawState = new MemoryCollection();
    const connection = createCurrentConversationConnectionFixture({
      connectionId: 'conn-pr-w10',
      transport: { kind: 'checkpointedPull' },
      replayContinuity: 'checkpointed',
      outboundTextLimit: { maximum: 4096, unit: 'unicodeCodePoints' },
      sharedEndpointInputModes: ['directMentionsOnly', 'addressedMessages'],
      authority: {
        providerPluginId: 'happier.channel.github',
        providerContributionSelection: { contributionId: 'github-provider' },
        providerSetupInput: { credentialRef: { service: { pluginId: 'happier.channel.github', localId: 'github' }, accountId: 'acct-1' } },
        credentialRef: { service: { pluginId: 'happier.channel.github', localId: 'github' }, accountId: 'acct-1' },
        transportOrigin: {
          serverIdentityId: 'srv_account_one',
          materializationRef: { pluginId: 'happier.channel.github', machineId: 'm-1', materializationId: 'mat-1' },
        },
        providerConnectionKey: 'github:acct-1',
        providerConfig: {},
        integrationPrincipal: { id: 'gh-bot', label: 'gh-bot', kind: 'bot' },
        routingIdentityKey: 'a'.repeat(43),
        authorityEpoch: 1,
      },
    });
    await rawState.put(connection, { expectedRevision: 'absent' });

    const bindingCount = 8;
    for (let i = 0; i < bindingCount; i += 1) {
      const fixture = sessionPullRequestBindingFixture(`pr-bind-w10-${i}`, 'session-w10', 100 + i, 'open');
      const target = {
        kind: 'automation' as const,
        automationId: 'auto-w10',
        policy: { resultDelivery: 'none' as const },
        scopedTrigger: {
          sessionId: 'session-w10',
          triggerId: 'trig-w10',
          triggerRevision: 1,
          triggerKind: 'prComment' as const,
          principalPolicy: 'repositoryWriters' as const,
          pullRequest: { repository: 'acme/widgets', number: 100 + i },
        },
      };
      await rawState.put(
        withChannelStateSessionIdentity(
          {
            ...fixture,
            'connection-id': 'conn-pr-w10',
            payload: { ...fixture.payload, connectionId: 'conn-pr-w10', defaultApprovalProfileId: null, enabled: true, target },
          },
          target,
        ),
        { expectedRevision: 'absent' },
      );
    }

    let getCount = 0;
    let batchCount = 0;
    const state = {
      get: async (...args: Parameters<MemoryCollection['get']>) => {
        getCount += 1;
        return await rawState.get(...args);
      },
      put: (...args: Parameters<MemoryCollection['put']>) => rawState.put(...args),
      delete: (...args: Parameters<MemoryCollection['delete']>) => rawState.delete(...args),
      batch: async (...args: Parameters<MemoryCollection['batch']>) => {
        batchCount += 1;
        return await rawState.batch(...args);
      },
      query: (...args: Parameters<MemoryCollection['query']>) => rawState.query(...args),
    };

    const actions = {
      execute: vi.fn(async (actionId: string) => {
        if (actionId === 'session.read' || actionId === 'session.transcript.get') {
          return { ok: true, projection: 'externalShareableV1', sessionId: 'session-w10', items: [], scannedThroughSeq: 0, hasMore: false };
        }
        throw new Error(`Unexpected action: ${actionId}`);
      }),
    } as unknown as ActionsService;

    const context = {
      signal: new AbortController().signal,
      invokedAtMs: Date.now(),
      services: {
        logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
        storage: { account: { collection: (name: string) => { expect(name).toBe(CHANNEL_STATE_COLLECTION); return state; } } },
        actions,
      },
    } as unknown as PluginInvocationContext;

    const result = await manageSessionPullRequestBindingForInvocation({
      kind: 'removeTrigger',
      sessionId: 'session-w10',
      triggerId: 'trig-w10',
    }, context);

    expect(result).toEqual({ kind: 'removed' });
    for (let i = 0; i < bindingCount; i += 1) {
      const row = await rawState.get(`pr-bind-w10-${i}`);
      expect((row?.value.payload as Record<string, unknown>)?.enabled).toBe(false);
    }
    expect(getCount).toBeLessThanOrEqual(2);
    expect(batchCount).toBe(1);
    expect((await rawState.get('conn-pr-w10'))?.value[CHANNEL_STATE_FIELD.recordKind]).toBe(CHANNEL_STATE_RECORD_KIND.connection);
  });
});
