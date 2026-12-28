import { expect, it } from 'vitest';

import type { NotificationAttachment } from '@happier-dev/plugin-sdk/notifications';

import { ConversationDeliveryInputV1Schema, type ConversationDeliveryInputV1, type ConversationDeliveryResultV1 } from './delivery.js';
import {
    type ConversationNotificationContextV1,
    createConversationNotificationDeliveryV1,
    searchConversationNotificationDestinationsV1,
} from './notificationDelivery.js';

it('reports notification destination search as unavailable while endpoint approval is pending', async () => {
    const endpointAction = { pluginId: 'example.chat', localId: 'resolve-endpoint' };
    const context: Pick<ConversationNotificationContextV1, 'signal' | 'services'> = {
        signal: new AbortController().signal,
        services: { actions: { execute: async () => ({
            kind: 'approval_request_created',
            artifactId: 'approval-1',
            actionId: 'example.chat/resolve-endpoint',
        }) } },
    };

    await expect(searchConversationNotificationDestinationsV1({
        v: 1, connectionId: 'connection-1', providerConnectionKey: 'example.chat:connection-1',
        providerConfigVersion: 1, providerConfig: {},
        credentialRef: { service: { pluginId: 'example.chat', localId: 'account' }, accountId: 'account-1' },
    }, endpointAction, 'room', context)).resolves.toEqual({ kind: 'unavailable', reason: 'approval_required' });
});

it('reports a delivery that waits for an approval as not sent instead of failing to read the reply', async () => {
    const { sender } = createConversationNotificationDeliveryV1({
        pluginId: 'example.chat', channelContributionId: 'chat', credentialPurpose: 'bot', hostAccess: [],
        deliver: async (_input, _context: ConversationNotificationContextV1) => { throw new Error('An unapproved delivery must not run'); },
    });
    const context = { signal: new AbortController().signal, services: { actions: {
        execute: async (action: { pluginId: string }) => action.pluginId === 'example.chat'
            ? { kind: 'approval_request_created', artifactId: 'approval-1', actionId: 'example.chat/notifications/deliver' }
            : { 'connection-1': { v: 1, connectionId: 'connection-1', providerConnectionKey: 'example.chat:connection-1',
                providerConfigVersion: 1, providerConfig: {}, authorityEpoch: 1, enabled: true, deletionState: 'none',
                requiresFullSharedMessageContent: false,
                credentialRef: { service: { pluginId: 'example.chat', localId: 'account' }, accountId: 'account-1' } } },
    } } };

    expect(await sender({
        deliveryId: 'delivery-1', channelId: 'example.chat/chat', title: 'Board', body: '42',
        destination: { connectionId: 'connection-1', endpoint: { kind: 'shared', audience: 'shared', id: 'room-1' } },
    } as unknown as Parameters<typeof sender>[0], context)).toMatchObject({ status: 'failed', code: 'approval_required', retryable: false });
});

function notificationBoundary(maximum: number, reply: (index: number) => ConversationDeliveryResultV1) {
    const deliveries: { input: ConversationDeliveryInputV1; attachments: readonly NotificationAttachment[] | undefined }[] = [];
    const actionResults: unknown[] = [];
    const { action, sender } = createConversationNotificationDeliveryV1({
        pluginId: 'example.chat', channelContributionId: 'chat', credentialPurpose: 'bot', hostAccess: [],
        outboundTextLimit: { maximum, unit: 'unicodeCodePoints', formatting: 'preservesNativeUnits' },
        deliver: async (input, _context: ConversationNotificationContextV1, attachments) => {
            const delivery = ConversationDeliveryInputV1Schema.parse(input);
            deliveries.push({ input: delivery, attachments });
            if (Array.from(delivery.content.text).length > maximum) return { kind: 'notDelivered', retry: 'never' };
            return reply(deliveries.length - 1);
        },
    });
    const context: ConversationNotificationContextV1 = {
        caller: { kind: 'plugin', pluginId: 'example.chat', contribution: { qualifiedId: 'example.chat/notificationChannels/chat' } },
        signal: new AbortController().signal,
        services: { actions: { execute: async (target, input) => target.pluginId === 'example.chat'
            ? action.run(input, context).then(result => { actionResults.push(result); return result; })
            : { 'connection-1': { v: 1, connectionId: 'connection-1', providerConnectionKey: 'example.chat:connection-1',
                providerConfigVersion: 1, providerConfig: {}, authorityEpoch: 1, enabled: true, deletionState: 'none',
                requiresFullSharedMessageContent: false,
                credentialRef: { service: { pluginId: 'example.chat', localId: 'account' }, accountId: 'account-1' } } } } },
    };
    return {
        deliveries,
        actionResults,
        send: (body: string, extra?: Pick<Parameters<typeof sender>[0], 'attachments' | 'destination'>) => sender({
            clientRequestId: 'request-1', deliveryId: 'delivery-1', channelId: 'example.chat/chat', title: 'Board', body,
            destination: { connectionId: 'connection-1', endpoint: { kind: 'shared', audience: 'shared', id: 'room-1' } },
            ...extra,
        }, context),
    };
}

it.each([[2_000, 0], [2_000, 1], [4_096, 0], [4_096, 1]])(
    'delivers joined notification text at a %i-code-point limit with %i extra points',
    async (maximum, extra) => {
        const boundary = notificationBoundary(maximum, index => ({ kind: 'delivered', providerMessageIds: [`message-${index}`] }));
        const body = '😀'.repeat(maximum - 'Board\n'.length + extra);
        expect(await boundary.send(body)).toMatchObject({ status: 'accepted', evidence: 'provider' });
        expect(boundary.deliveries).toHaveLength(1 + extra);
        expect(boundary.deliveries.map(({ input }) => input.content.text).join('')).toBe(`Board\n${body}`);
        expect(new Set(boundary.deliveries.map(({ input }) => input.deliveryKey)).size).toBe(1 + extra);
    },
);

it('continues in the first chunk’s thread without repeating attachments and reports a later refusal as uncertain', async () => {
    const endpoint = { kind: 'thread', audience: 'shared', id: 'thread-1', parentId: 'room-1' } as const;
    const boundary = notificationBoundary(2_000, index => index === 0
        ? { kind: 'delivered', providerMessageIds: ['message-0'], endpoint }
        : { kind: 'notDelivered', retry: 'never' });
    const attachments = [{ filename: 'report.txt', mime: 'text/plain', bytes: new Uint8Array([42]) }];
    const newThread = { subject: 'Report', recipients: ['person-1'] };

    expect(await boundary.send('😀'.repeat(2_000), {
        destination: { connectionId: 'connection-1', endpoint: { kind: 'shared', audience: 'shared', id: 'room-1' }, newThread },
        attachments,
    })).toMatchObject({ status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown' });
    expect(boundary.deliveries).toHaveLength(2);
    expect(boundary.deliveries[0]).toMatchObject({ input: { newThread }, attachments });
    expect(boundary.deliveries[1]).toMatchObject({ input: { endpoint } });
    expect(boundary.deliveries[1]!.input.newThread).toBeUndefined();
    expect(boundary.deliveries[1]!.attachments).toBeUndefined();
    expect(boundary.actionResults).toEqual([{ kind: 'outcomeUnknown', providerMessageIds: ['message-0'], endpoint }]);
});

it('preserves partial delivery evidence when a later chunk is refused in an existing destination', async () => {
    const boundary = notificationBoundary(4_096, index => index === 0
        ? { kind: 'delivered', providerMessageIds: ['message-0'] }
        : { kind: 'notDelivered', retry: 'safe' });

    expect(await boundary.send('😀'.repeat(4_096))).toMatchObject({ status: 'outcomeUnknown' });
    expect(boundary.actionResults).toEqual([{ kind: 'partial', providerMessageIds: ['message-0'], failedChunk: 1 }]);
});

it('retains the archived destination recovery and does not retry the delivery', async () => {
    const boundary = notificationBoundary(4_096, () => ({
        kind: 'endpointArchived', recovery: 'ownerMustUnarchiveOrRebind',
    }));

    expect(await boundary.send('Build finished')).toMatchObject({
        status: 'failed', code: 'ownerMustUnarchiveOrRebind', retryable: false,
    });
});
