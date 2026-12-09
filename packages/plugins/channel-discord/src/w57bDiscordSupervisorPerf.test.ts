import {
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationProviderConnectionReconciliationSnapshotV1Schema,
  type ConversationProviderConnectionReconciliationSnapshotV1,
} from '@happier-dev/channels-protocol/v1';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { createDiscordGatewaySupervisor } from './discordGatewaySupervisor.js';
import { DISCORD_GATEWAY_BACKGROUND_SERVICE_ID } from './discordPluginConstants.js';

function snapshot(connectionId: string): ConversationProviderConnectionReconciliationSnapshotV1 {
  return ConversationProviderConnectionReconciliationSnapshotV1Schema.parse({
    v: 1,
    connectionId,
    providerConnectionKey: `discord:application:${connectionId}`,
    providerConfigVersion: 1,
    providerConfig: {
      applicationId: `app-${connectionId}`,
      botUserId: `bot-${connectionId}`,
      inviteUrl: 'https://discord.com/oauth2/authorize?client_id=1&scope=bot&permissions=1',
    },
    credentialRef: null,
    authorityEpoch: 1,
    enabled: false,
    deletionState: 'none',
    requiresFullSharedMessageContent: false,
  });
}

describe('W57-B Discord gateway supervisor multi-connection invalidation cost contract', () => {
  it('reconciles 4 targeted invalidated connections concurrently instead of sequentially', async () => {
    const controller = new AbortController();
    const ids = ['conn-1', 'conn-2', 'conn-3', 'conn-4'];
    let inFlight = 0;
    let maxInFlight = 0;
    let initialDone = false;
    const resolvers: Array<() => void> = [];
    let resolveFourArrived: (() => void) | undefined;
    const fourArrived = new Promise<void>((resolve) => { resolveFourArrived = resolve; });

    const execute = vi.fn(async (action: { localId: string }, input: { connectionId?: string }) => {
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList) {
        if (!initialDone) {
          initialDone = true;
          // Queue 4 distinct targeted invalidations right after initial census finishes.
          queueMicrotask(() => {
            for (const id of ids) supervisor.invalidateConnections(id);
          });
        }
        return {};
      }
      if (action.localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead && input.connectionId) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
          if (resolvers.length === ids.length) resolveFourArrived?.();
          // Fail-safe release after 40ms so sequential HEAD still completes instead of hanging.
          setTimeout(resolve, 40);
        });
        inFlight -= 1;
        if (resolvers.length >= ids.length) {
          queueMicrotask(() => controller.abort());
        }
        return { [input.connectionId]: snapshot(input.connectionId) };
      }
      return {};
    });

    const supervisor = createDiscordGatewaySupervisor();
    const ctx = {
      plugin: { id: 'happier.channel.discord', version: '0.0.0' },
      contribution: {
        id: DISCORD_GATEWAY_BACKGROUND_SERVICE_ID,
        qualifiedId: `happier.channel.discord/backgroundServices/${DISCORD_GATEWAY_BACKGROUND_SERVICE_ID}`,
      },
      surface: 'background',
      invokedAtMs: 1_700_000_000_000,
      signal: controller.signal,
      services: {
        actions: { execute } as unknown as PluginInvocationContext['services']['actions'],
        connectedAccounts: { watch: () => ({ dispose: () => {} }) } as unknown as PluginInvocationContext['services']['connectedAccounts'],
        http: {} as unknown as PluginInvocationContext['services']['http'],
        logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
      },
    } as unknown as BackgroundServiceContext;

    const runPromise = supervisor.run(ctx);
    await Promise.race([fourArrived, new Promise((r) => setTimeout(r, 400))]);
    for (const r of resolvers) r();
    await runPromise;

    expect(maxInFlight).toBe(4);
  });
});
