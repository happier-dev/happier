import { describe, expect, it } from 'vitest';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { ConversationBindingV1Schema } from '@happier-dev/channels-protocol/v1';
import {
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { withChannelStateSessionIdentity } from './collectionMigrations.js';
import { createConversationSessionProjectionFrontierRowId } from './sessionProjection.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';
import { finalizeConversationConnectionDeletesForInvocation } from './management.js';

const TEST_ROUTING = {
  pluginId: 'happier.channels',
  serverIdentityId: 'srv_w75',
  machineId: 'machine-w75',
} as const;

describe('Channels finalizeConversationConnectionDeletesForInvocation W75 perf cost contract', () => {
  it('finalizes multiple independent bindings concurrently on a page', async () => {
    const state = new MemoryCollection<Record<string, JsonValue>>();
    const deliveries = new MemoryCollection<Record<string, JsonValue>>();

    await state.put({
      id: 'connection-identity-key',
      'record-kind': CHANNEL_STATE_RECORD_KIND.connectionIdentityKey,
      v: 1,
      'created-at': 1,
      'updated-at': 1,
      payload: { key: 'k'.repeat(43) },
    }, { expectedRevision: 'absent' });

    const connBase = createCurrentConversationConnectionFixture({
      connectionId: 'live-conn',
      authority: {
        providerPluginId: 'happier.scm.forge.github',
        providerContributionSelection: { contributionId: 'github-pull-requests' },
        providerSetupInput: {},
        credentialRef: null,
        transportOrigin: { serverIdentityId: TEST_ROUTING.serverIdentityId, machineId: TEST_ROUTING.machineId },
        providerConnectionKey: 'github:repo:live-conn',
        providerConfig: {},
        routingIdentityKey: 'f'.repeat(43),
        integrationPrincipal: { id: 'bot-1', label: 'Bot' },
        authorityEpoch: 1,
      },
    });
    await state.put({
      ...connBase,
      payload: { ...connBase.payload, enabled: true, deletionState: 'none' },
    }, { expectedRevision: 'absent' });

    for (let i = 0; i < 6; i += 1) {
      const bindingId = `del-bind-${i}`;
      const parsed = ConversationBindingV1Schema.parse({
        v: 1,
        id: bindingId,
        createdAt: 100,
        updatedAt: 100,
        connectionId: 'live-conn',
        endpoint: { kind: 'direct', audience: 'direct', id: `chat-${bindingId}`, label: bindingId },
        target: {
          kind: 'session',
          sessionId: `sess-${i}`,
          policy: {
            deliveryMode: 'repliesOnly',
            permissionCeiling: 'read-only',
            approvals: { kind: 'off' },
            newSession: { kind: 'off' },
          },
        },
        allowedPrincipalIds: ['user-1'],
        allowBotSenders: false,
        inputMode: 'allAllowedMessages',
        inboundDebounceMs: 0,
        linkPreviewPolicy: 'suppress',
        senderFeedback: 'off',
        authorityEpoch: 1,
        enabled: false,
        deletionState: 'finalizingDelete',
      });
      const { id, v, connectionId, createdAt, updatedAt, ...payload } = parsed;
      await state.put(withChannelStateSessionIdentity({
        id,
        'record-kind': CHANNEL_STATE_RECORD_KIND.binding,
        v,
        'connection-id': connectionId,
        'binding-id': id,
        'due-at': 0,
        'created-at': createdAt,
        'updated-at': updatedAt,
        payload,
      }, parsed.target), { expectedRevision: 'absent' });
      await state.put({
        id: createConversationSessionProjectionFrontierRowId(bindingId),
        'record-kind': CHANNEL_STATE_RECORD_KIND.projectionFrontier,
        v: 1,
        'binding-id': bindingId,
        'created-at': 100,
        'updated-at': 100,
        payload: { bindingId, sessionId: `sess-${i}`, sequence: 1 },
      }, { expectedRevision: 'absent' });
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const origBatch = state.batch.bind(state);
    state.batch = (async (...args: Parameters<typeof state.batch>) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 15));
      try {
        return await origBatch(...args);
      } finally {
        inFlight -= 1;
      }
    }) as typeof state.batch;

    const context = {
      signal: new AbortController().signal,
      services: {
        actions: { getCurrentExecutionRouting: async () => TEST_ROUTING },
        storage: {
          account: {
            collection: (def: { id: string }) => def.id === CHANNEL_STATE_COLLECTION.id ? state : deliveries,
          },
        },
      },
    } as unknown as PluginInvocationContext;

    await finalizeConversationConnectionDeletesForInvocation(context);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < 6; i += 1) {
      expect(await state.get(`del-bind-${i}`)).toBeNull();
    }
  });
});
