import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { expect, it } from 'vitest';

import { createConversationNotificationDeliveryV1 } from './notificationDelivery.js';

it('reports a delivery that waits for an approval as not sent instead of failing to read the reply', async () => {
    const { sender } = createConversationNotificationDeliveryV1({
        pluginId: 'example.chat', channelContributionId: 'chat', credentialPurpose: 'bot', hostAccess: [],
        deliver: async () => { throw new Error('An unapproved delivery must not run'); },
    });
    const context = { signal: new AbortController().signal, services: { actions: {
        execute: async (action: { pluginId: string }) => action.pluginId === 'example.chat'
            ? { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'example.chat/notifications/deliver' }
            : { 'connection-1': { v: 1, connectionId: 'connection-1', providerConnectionKey: 'example.chat:connection-1',
                providerConfigVersion: 1, providerConfig: {}, authorityEpoch: 1, enabled: true, deletionState: 'none',
                requiresFullSharedMessageContent: false,
                credentialRef: { service: { pluginId: 'example.chat', localId: 'account' }, accountId: 'account-1' } } },
    } } } as unknown as PluginInvocationContext; // Only the host's Action port is reached by this sender.

    expect(await sender({
        deliveryId: 'delivery-1', channelId: 'example.chat/chat', title: 'Board', body: '42',
        destination: { connectionId: 'connection-1', endpoint: { kind: 'shared', audience: 'shared', id: 'room-1' } },
    } as unknown as Parameters<typeof sender>[0], context)).toMatchObject({ status: 'failed', code: 'approval_required', retryable: false });
});
