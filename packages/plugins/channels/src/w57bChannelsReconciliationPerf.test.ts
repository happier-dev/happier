import { describe, expect, it } from 'vitest';
import type { PluginInvocationCaller, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1 } from '@happier-dev/channels-protocol/v1';
import {
  CHANNEL_STATE_COLLECTION,
  CHANNEL_STATE_FIELD,
  CHANNEL_STATE_INDEX_ID,
  CHANNEL_STATE_RECORD_KIND,
} from './collections.js';
import { listConversationProviderConnectionsForInvocation } from './reconciliation.js';
import { createCurrentConversationConnectionFixture } from './testkit/currentConnectionFixture.js';
import { MemoryCollection } from './testkit/memoryCollection.js';

type PluginCaller = Extract<PluginInvocationCaller, Readonly<{ kind: 'plugin' }>>;

function caller(pluginId: string): PluginCaller {
  return {
    kind: 'plugin',
    pluginId,
    contribution: { id: 'channel-background', qualifiedId: `${pluginId}/background/channel-background` },
    occurrenceId: `${pluginId}-occ`,
    sourceCustody: { kind: 'development', registeredRootId: `${pluginId}-root` },
    materialization: { machineId: 'machine-1', materializationId: 'discord-install-1', pluginId },
    executionOrigin: {
      serverIdentityId: 'srv_w57b',
      materializationRef: { machineId: 'machine-1', materializationId: 'discord-install-1', pluginId },
    },
  };
}

describe('W57-B Channels reconciliation binding demand index cost contract', () => {
  it('queries byConnectionKindV1 with targeted prefixes instead of scanning 500 unrelated Account bindings via byKind', async () => {
    const collection = new MemoryCollection();
    const authority = {
      v: 1 as const,
      connectionId: 'conn-discord-1',
      transport: { kind: 'socket' as const },
      providerConnectionKey: 'discord:application-1',
      providerConfigVersion: 1,
      providerConfig: { applicationId: 'application-1' },
      credentialRef: null,
      providerPluginId: 'happier.channel.discord',
      overlapSafety: 'safe' as const,
      authorityEpoch: 4,
      enabled: true,
      deletionState: 'none' as const,
      historyGap: null,
      transportOrigin: { serverIdentityId: 'srv_w57b', machineId: 'machine-1' },
      providerContributionSelection: { contributionId: 'discord-provider' },
      providerSetupInput: {},
      routingIdentityKey: 'r'.repeat(43),
      integrationPrincipal: { id: 'discord:application-1' },
    };

    for (const connectionId of ['conn-discord-1', 'conn-discord-2']) {
      collection.rows.set(connectionId, {
        rowId: connectionId,
        revision: 1,
        value: createCurrentConversationConnectionFixture({
          connectionId,
          authority: { ...authority, providerConnectionKey: `discord:${connectionId}` },
          transport: { kind: 'socket' },
        }),
      });
    }
    // 500 unrelated bindings belonging to another provider connection (Telegram)
    for (let i = 0; i < 500; i++) {
      const bindingId = `tg-binding-${String(i).padStart(4, '0')}`;
      collection.rows.set(bindingId, {
        rowId: bindingId,
        revision: 1,
        value: {
          id: bindingId,
          [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.binding,
          [CHANNEL_STATE_FIELD.connectionId]: 'conn-telegram-other',
          [CHANNEL_STATE_FIELD.bindingId]: bindingId,
          payload: { enabled: true, endpoint: { audience: 'shared' }, inputMode: 'allAllowedMessages' },
        },
      });
    }
    // 1 shared-content binding on conn-discord-1 (none on conn-discord-2)
    collection.rows.set('discord-binding-1', {
      rowId: 'discord-binding-1',
      revision: 1,
      value: {
        id: 'discord-binding-1',
        [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.binding,
        [CHANNEL_STATE_FIELD.connectionId]: 'conn-discord-1',
        [CHANNEL_STATE_FIELD.bindingId]: 'discord-binding-1',
        payload: { enabled: true, endpoint: { audience: 'shared' }, inputMode: 'allAllowedMessages' },
      },
    });

    let bindingRowsScanned = 0;
    const bindingQueries: Array<{ index?: string; prefix?: unknown; prefixes?: unknown }> = [];

    const context = {
      caller: caller('happier.channel.discord'),
      signal: new AbortController().signal,
      services: {
        storage: {
          account: {
            collection: (definition: { id: string }) => {
              if (definition.id !== CHANNEL_STATE_COLLECTION.id) throw new Error(`unexpected collection ${definition.id}`);
              return {
                async query(request: Parameters<MemoryCollection['query']>[0]) {
                  const page = await collection.query(request);
                  const isConnectionQuery = request.index === CHANNEL_STATE_INDEX_ID.byKind
                    && request.prefix?.[0] === CHANNEL_STATE_RECORD_KIND.connection;
                  if (!isConnectionQuery) {
                    bindingQueries.push({ index: request.index, prefix: request.prefix, prefixes: request.prefixes });
                    bindingRowsScanned += page.rows.length;
                  }
                  return page;
                },
              };
            },
          },
        },
        targetedContributions: {
          observeForSelf: () => ({
            readCurrent: async () => ({
              contributions: [{
                protocol: CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_REF_V1.protocol,
                contributor: { pluginId: 'happier.channel.discord', contributionId: 'discord-provider', qualifiedId: 'happier.channel.discord/conversationProviders/discord-provider' },
                descriptor: { providerPluginId: 'happier.channel.discord' },
                operations: {},
              }],
            }),
            dispose() {},
          }),
        },
      },
    } as unknown as PluginInvocationContext;

    const snapshots = await listConversationProviderConnectionsForInvocation({}, context);
    expect(snapshots['conn-discord-1']?.requiresFullSharedMessageContent).toBe(true);
    expect(snapshots['conn-discord-2']?.requiresFullSharedMessageContent).toBe(false);
    // Cost contract: must query byConnectionKindV1 with targeted prefixes, scanning ONLY 1 binding row (NOT 501).
    expect(bindingQueries.length).toBeGreaterThan(0);
    expect(bindingQueries.every((q) => q.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1)).toBe(true);
    expect(bindingRowsScanned).toBe(1);
  });
});
