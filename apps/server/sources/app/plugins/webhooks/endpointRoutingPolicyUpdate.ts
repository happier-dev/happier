import {
    PluginWebhookEditableRoutingPolicyV1Schema,
    PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema,
    PluginWebhookRoutingPolicyV1Schema,
    type PluginWebhookPairingUpdateV1,
    type PluginWebhookRoutingPolicyV1,
    type PluginWebhookEndpointRoutingPolicyUpdateInputV1,
    type PluginWebhookEndpointRoutingPolicyUpdateResultV1,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { inTx } from '@/storage/inTx';

import { markPluginWebhookAccountChangedInTxV1 } from './accountChange';
import { PluginWebhookEndpointStoreError } from './endpointStore';
import { isPluginWebhookRoutingPolicyCompatibleV1 } from './routingKind';
import { readPublicWebhookRoutingPolicyV1 } from './sep3415SubscriptionMetadata';
import { isPluginWebhookRouteVerifierKindV1 } from './verifiers/catalog';

function readEditedSenderList(requested: Extract<PluginWebhookEndpointRoutingPolicyUpdateInputV1, { routingPolicy: unknown }>['routingPolicy']) {
    const routingPolicy = PluginWebhookEditableRoutingPolicyV1Schema.parse(requested.kind === 'emailSenderAllowListV1'
        ? { ...requested, allowedSenderIds: requested.allowedSenderIds.map((senderId) => senderId.toLowerCase()) }
        : requested);
    if (new Set(routingPolicy.allowedSenderIds).size !== routingPolicy.allowedSenderIds.length) {
        throw new PluginWebhookEndpointStoreError('invalid_routing_policy');
    }
    return routingPolicy;
}

function telegramPlaceId(chatId: string, messageThreadId: string | null): string {
    return messageThreadId === null ? chatId : `${chatId}:${messageThreadId}`;
}

/**
 * What the person's pairing step makes of the stored rule. A new code may replace an older one, and a chat that the
 * message chose only when they say so; without that, offering a code leaves the chat and answers with it. Once they
 * confirm it, the rule is an ordinary allow-list and no step reopens it.
 */
function resolvePairingStep(stored: PluginWebhookRoutingPolicyV1 | null, step: PluginWebhookPairingUpdateV1): PluginWebhookRoutingPolicyV1 {
    if (step.kind === 'confirm') {
        if ('endpointId' in step) {
            if (stored?.kind === 'telegramSenderAllowListV1'
                && telegramPlaceId(stored.chatId, stored.messageThreadId) === step.endpointId
                && stored.allowedSenderIds.includes(step.senderId)) return stored;
            if (stored?.kind === 'telegramSenderPairingV1' && 'pairedSenderId' in stored
                && stored.pairedSenderId === step.senderId
                && telegramPlaceId(stored.pairedChatId, stored.pairedMessageThreadId) === step.endpointId) {
                return { kind: 'telegramSenderAllowListV1', chatId: stored.pairedChatId,
                    messageThreadId: stored.pairedMessageThreadId, allowedSenderIds: [stored.pairedSenderId] };
            }
        } else {
            if (stored?.kind === 'telegramSenderAllowListV1' && stored.chatId === step.chatId
                && stored.messageThreadId === null && stored.allowedSenderIds.includes(step.chatId)) return stored;
            if (stored?.kind === 'telegramSenderPairingV1' && 'pairedChatId' in stored
                && !('pairedSenderId' in stored) && stored.pairedChatId === step.chatId) {
                return { kind: 'telegramSenderAllowListV1', chatId: step.chatId, messageThreadId: null, allowedSenderIds: [step.chatId] };
            }
        }
    } else if (stored?.kind === 'telegramSenderPairingV1' && (!('pairedChatId' in stored) || step.replacePairedSender)) {
        return { kind: stored.kind, code: {
            digest: step.codeDigest, expiresAtMs: step.expiresAtMs,
            ...(step.botUsername === undefined ? {} : { botUsername: step.botUsername.toLowerCase() }),
        } };
    } else if (!step.replacePairedSender && (stored?.kind === 'telegramSenderPairingV1' || stored?.kind === 'telegramSenderAllowListV1')) {
        return stored;
    }
    throw new PluginWebhookEndpointStoreError('resource_changed');
}

/** Replace one Account endpoint's sender allow-list, or take its next pairing step, under its revision. */
export async function updatePluginWebhookEndpointRoutingPolicyV1(params: Readonly<{
    accountId: string;
    input: PluginWebhookEndpointRoutingPolicyUpdateInputV1;
}>): Promise<PluginWebhookEndpointRoutingPolicyUpdateResultV1> {
    const { input } = params;
    const edited = 'pairing' in input ? null : readEditedSenderList(input.routingPolicy);
    return await inTx(async (tx) => {
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({
            where: { id: input.webhookEndpointId, accountId: params.accountId },
            select: {
                revision: true,
                enabled: true,
                revokedAt: true,
                releasedAt: true,
                pluginId: true,
                webhookContributionId: true,
                routingPolicy: true,
                route: { select: { verifierKind: true } },
            },
        });
        if (!endpoint || !endpoint.enabled || endpoint.revokedAt !== null || endpoint.releasedAt !== null
            || endpoint.pluginId === null || !isPluginWebhookRouteVerifierKindV1(endpoint.route.verifierKind)) {
            throw new PluginWebhookEndpointStoreError('endpoint_unavailable');
        }
        const stored = endpoint.routingPolicy === null ? null : PluginWebhookRoutingPolicyV1Schema.safeParse(endpoint.routingPolicy);
        if (stored && !stored.success) throw new PluginWebhookEndpointStoreError('endpoint_unavailable');
        const previous = stored?.data ?? null;
        let routingPolicy: PluginWebhookRoutingPolicyV1;
        if ('pairing' in input) {
            routingPolicy = resolvePairingStep(previous, input.pairing);
        } else if (edited?.kind === 'telegramSenderAllowListV1') {
            if (previous?.kind !== edited.kind || !previous.chatId.startsWith('-')) {
                throw new PluginWebhookEndpointStoreError('resource_changed');
            }
            routingPolicy = { ...previous, allowedSenderIds: edited.allowedSenderIds };
        } else {
            routingPolicy = edited!;
        }
        if (!isPluginWebhookRoutingPolicyCompatibleV1({ verifierKind: endpoint.route.verifierKind, routingPolicy })) {
            throw new PluginWebhookEndpointStoreError('endpoint_unavailable');
        }
        const publicPolicy = readPublicWebhookRoutingPolicyV1(endpoint.pluginId, endpoint.webhookContributionId, routingPolicy);
        if (stored?.data && sameStrictJsonValue(stored.data, routingPolicy)) {
            return PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema.parse({
                webhookEndpointId: input.webhookEndpointId,
                revision: endpoint.revision,
                routingPolicy: publicPolicy,
            });
        }
        if ('expectedRevision' in input && endpoint.revision !== input.expectedRevision) {
            throw new PluginWebhookEndpointStoreError('idempotency_conflict');
        }
        const updated = await tx.pluginWebhookEndpoint.updateMany({
            where: { id: input.webhookEndpointId, accountId: params.accountId, revision: endpoint.revision },
            data: { routingPolicy, revision: { increment: 1 } },
        });
        if (updated.count !== 1) throw new PluginWebhookEndpointStoreError('idempotency_conflict');
        await markPluginWebhookAccountChangedInTxV1(tx, { accountId: params.accountId, pluginId: endpoint.pluginId });
        return PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema.parse({
            webhookEndpointId: input.webhookEndpointId,
            revision: endpoint.revision + 1,
            routingPolicy: publicPolicy,
        });
    }, { isolationLevel: 'Serializable' });
}
