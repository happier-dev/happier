import { isPluginActionApprovalRequestCreated, isPluginActionHandlerInvocationNotStartedAdvisory } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { NotificationAttachment, NotificationSendRequest, NotificationSendResult } from '@happier-dev/plugin-sdk/notifications';
import { decodeBase64, defineProtocolArray, defineProtocolObject, defineProtocolString, type ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';

import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1 } from '../bounds.js';
import { encodeConversationAttachmentBytesV1 } from './attachments.js';
import type { ConversationNotificationDestinationSetupResultV1 } from './notifications.js';
import { ConversationEndpointResolveResultV1Schema } from './resolution.js';
import {
    type ConversationProviderConnectionInputV1,
    ConversationProviderConnectionsSnapshotV1Schema,
    hasCurrentConversationProviderConnectionV1,
} from './connection.js';
import { type ConversationDeliveryResultV1, ConversationDeliveryInputV1Schema, ConversationDeliveryResultV1Schema } from './delivery.js';
import { ConversationNotificationDestinationV1Schema } from './notifications.js';
import { deliverConversationTextChunksV1 } from './deliveryChunks.js';
import type { ConversationOutboundTextLimitV1 } from './setup.js';

export const CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1 = 'notifications/deliver';

const notificationDeliveryInput = defineProtocolObject({
    delivery: ConversationDeliveryInputV1Schema,
    attachments: defineProtocolArray(defineProtocolObject({
        filename: defineProtocolString({ minLength: 1 }),
        mime: defineProtocolString({ minLength: 1 }),
        base64: defineProtocolString(),
    }, { policy: 'closed' })).optional(),
}, { policy: 'closed' });

/** The host facts and the one service that delivering a notification uses. */
export type ConversationNotificationContextV1 = Readonly<{
    signal: AbortSignal;
    caller?: Readonly<{ kind: string; pluginId?: string; contribution?: Readonly<{ qualifiedId: string }> }>;
    services: Readonly<{ actions: Readonly<{
        execute(action: Readonly<{ pluginId: string; localId: string }>, input: ProtocolJsonValue, options?: Readonly<{ signal?: AbortSignal }>): Promise<unknown>;
    }> }>;
}>;

/** The saved destination supplies addressing. Channels supplies the current connection and account reference. */
export async function readConversationNotificationConnectionV1(
    connectionId: string,
    context: Pick<ConversationNotificationContextV1, 'signal' | 'services'>,
): Promise<ConversationProviderConnectionInputV1 | null> {
    const connections = ConversationProviderConnectionsSnapshotV1Schema.parse(await context.services.actions.execute(
        { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead },
        { connectionId }, { signal: context.signal },
    ));
    const current = connections[connectionId];
    if (!current || !hasCurrentConversationProviderConnectionV1({
        connections: { [connectionId]: current },
        providerConnectionKey: current.providerConnectionKey,
        credentialRef: current.credentialRef,
    })) return null;
    const { v, providerConnectionKey, providerConfigVersion, providerConfig, credentialRef } = current;
    return { v, connectionId, providerConnectionKey, providerConfigVersion, providerConfig, credentialRef };
}

/** The endpoint Action admits the credential on the selected Channels connection. */
export async function searchConversationNotificationDestinationsV1(
    connection: ConversationProviderConnectionInputV1,
    endpointAction: Readonly<{ pluginId: string; localId: string }>,
    query: string,
    context: Pick<ConversationNotificationContextV1, 'signal' | 'services'>,
): Promise<ConversationNotificationDestinationSetupResultV1> {
    const executed = await context.services.actions.execute(
        endpointAction, { ...connection, query }, { signal: context.signal },
    );
    if (isPluginActionApprovalRequestCreated(executed)) return { kind: 'unavailable', reason: 'approval_required' };
    const result = ConversationEndpointResolveResultV1Schema.parse(executed);
    return result.kind === 'resolved'
        ? { kind: 'resolved', destinations: result.candidates.map(endpoint => ({ connectionId: connection.connectionId, endpoint })) }
        : { kind: 'unavailable', reason: result.reason };
}

/** A notification invokes the same finite credential admission used by targeted transport Actions. */
export function createConversationNotificationDeliveryV1<TContext extends ConversationNotificationContextV1>(options: Readonly<{
    pluginId: string;
    channelContributionId: string;
    credentialPurpose: string;
    hostAccess: readonly string[];
    outboundTextLimit?: ConversationOutboundTextLimitV1;
    deliver(input: unknown, context: TContext, attachments?: readonly NotificationAttachment[]): Promise<ConversationDeliveryResultV1>;
}>) {
    const action = {
        title: 'Deliver a notification to the selected destination',
        surfaces: ['plugin'],
        dangerLevel: 'writesRemote',
        inputSchema: notificationDeliveryInput.jsonSchema,
        resultSchema: ConversationDeliveryResultV1Schema.jsonSchema,
        hostAccess: options.hostAccess,
        connectedAccountPurposeBindings: [{ path: 'delivery.credentialRef', purpose: options.credentialPurpose }],
        async run(input: unknown, context: TContext) {
            const caller = context.caller;
            if (caller?.kind !== 'plugin' || caller.pluginId !== options.pluginId
                || caller.contribution?.qualifiedId !== `${options.pluginId}/notificationChannels/${options.channelContributionId}`) {
                throw new PluginError({ code: 'notification_sender_required', message: 'Delivery requires the registered notification sender.' });
            }
            const { delivery, attachments } = notificationDeliveryInput.parse(input);
            const files = attachments?.map(({ filename, mime, base64 }) => ({ filename, mime, bytes: decodeBase64(base64) }));
            const result = await deliverConversationTextChunksV1({
                delivery,
                ...(options.outboundTextLimit === undefined ? {} : { limit: options.outboundTextLimit }),
                signal: context.signal,
                deliver: chunk => options.deliver(chunk, context, chunk.chunkIndex ? undefined : files),
            });
            return result.kind === 'suppressedBeforeProviderEffect' ? { kind: 'notDelivered', retry: 'safe' } as const : result;
        },
    } as const;

    const sender = async (request: NotificationSendRequest, context: TContext): Promise<NotificationSendResult> => {
        const selected = ConversationNotificationDestinationV1Schema.safeParse(request.destination);
        const identity = { deliveryId: request.deliveryId, channelId: request.channelId };
        if (!selected.success) return { ...identity, status: 'failed', code: 'notification_destination_unavailable' };
        const { connectionId, endpoint, newThread } = selected.data;
        const connection = await readConversationNotificationConnectionV1(connectionId, context);
        if (!connection) return { ...identity, status: 'failed', code: 'notification_connection_unavailable' };
        let result: ConversationDeliveryResultV1;
        try {
            const executed = await context.services.actions.execute(
                { pluginId: options.pluginId, localId: CONVERSATION_NOTIFICATION_DELIVERY_ACTION_ID_V1 },
                {
                    delivery: { ...connection, endpoint, ...(newThread ? { newThread } : {}), deliveryKey: request.deliveryId,
                        content: { text: [request.title, request.body].filter(Boolean).join('\n') }, linkPreviewPolicy: 'suppress' },
                    ...(request.attachments ? { attachments: request.attachments.map(({ filename, mime, bytes }) => ({
                        filename, mime, base64: encodeConversationAttachmentBytesV1(bytes),
                    })) } : {}),
                },
                { signal: context.signal },
            );
            if (isPluginActionApprovalRequestCreated(executed)) return { ...identity, status: 'failed', code: 'approval_required', retryable: false };
            result = ConversationDeliveryResultV1Schema.parse(executed);
        } catch (error) {
            if (isPluginError(error) && isPluginActionHandlerInvocationNotStartedAdvisory(error)) {
                return { ...identity, status: 'failed', code: error.code,
                    ...(error.retryable === undefined ? {} : { retryable: error.retryable }) };
            }
            throw error;
        }
        if (result.kind === 'delivered') return { ...identity, status: 'accepted', evidence: 'provider' };
        if (result.kind === 'outcomeUnknown' || result.kind === 'partial') {
            return { ...identity, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown' };
        }
        if (result.kind === 'endpointArchived') {
            return { ...identity, status: 'failed', code: result.recovery, retryable: false };
        }
        return { ...identity, status: 'failed', code: 'notification_delivery_unavailable',
            retryable: result.kind === 'notDelivered' && result.retry !== 'never' };
    };
    return { action, sender };
}
