import {
    PluginWebhookEditableRoutingPolicyV1Schema,
    PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema,
    PluginWebhookRoutingPolicyV1Schema,
    type PluginWebhookEndpointRoutingPolicyUpdateInputV1,
    type PluginWebhookEndpointRoutingPolicyUpdateResultV1,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { inTx } from '@/storage/inTx';

import { markPluginWebhookAccountChangedInTxV1 } from './accountChange';
import { PluginWebhookEndpointStoreError } from './endpointStore';
import { isPluginWebhookRoutingPolicyCompatibleV1 } from './routingKind';
import { isPluginWebhookRouteVerifierKindV1 } from './verifiers/catalog';

/** Replace one Account endpoint's sender allow-list under its revision. */
export async function updatePluginWebhookEndpointRoutingPolicyV1(params: Readonly<{
    accountId: string;
    input: PluginWebhookEndpointRoutingPolicyUpdateInputV1;
}>): Promise<PluginWebhookEndpointRoutingPolicyUpdateResultV1> {
    const requested = params.input.routingPolicy;
    const routingPolicy = PluginWebhookEditableRoutingPolicyV1Schema.parse(requested.kind === 'emailSenderAllowListV1'
        ? { ...requested, allowedSenderIds: requested.allowedSenderIds.map((senderId) => senderId.toLowerCase()) }
        : requested);
    if (new Set(routingPolicy.allowedSenderIds).size !== routingPolicy.allowedSenderIds.length) {
        throw new PluginWebhookEndpointStoreError('invalid_routing_policy');
    }
    return await inTx(async (tx) => {
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({
            where: { id: params.input.webhookEndpointId, accountId: params.accountId },
            select: {
                revision: true,
                enabled: true,
                revokedAt: true,
                releasedAt: true,
                pluginId: true,
                routingPolicy: true,
                route: { select: { verifierKind: true } },
            },
        });
        if (!endpoint || !endpoint.enabled || endpoint.revokedAt !== null || endpoint.releasedAt !== null
            || endpoint.pluginId === null || !isPluginWebhookRouteVerifierKindV1(endpoint.route.verifierKind)
            || !isPluginWebhookRoutingPolicyCompatibleV1({
                verifierKind: endpoint.route.verifierKind,
                routingPolicy,
            })) {
            throw new PluginWebhookEndpointStoreError('endpoint_unavailable');
        }
        const stored = endpoint.routingPolicy === null ? null : PluginWebhookRoutingPolicyV1Schema.safeParse(endpoint.routingPolicy);
        if (stored && !stored.success) throw new PluginWebhookEndpointStoreError('endpoint_unavailable');
        if (stored?.data && JSON.stringify(stored.data) === JSON.stringify(routingPolicy)) {
            return PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema.parse({
                webhookEndpointId: params.input.webhookEndpointId,
                revision: endpoint.revision,
                routingPolicy,
            });
        }
        if (endpoint.revision !== params.input.expectedRevision) {
            throw new PluginWebhookEndpointStoreError('idempotency_conflict');
        }
        const updated = await tx.pluginWebhookEndpoint.updateMany({
            where: { id: params.input.webhookEndpointId, accountId: params.accountId, revision: params.input.expectedRevision },
            data: { routingPolicy, revision: { increment: 1 } },
        });
        if (updated.count !== 1) throw new PluginWebhookEndpointStoreError('idempotency_conflict');
        await markPluginWebhookAccountChangedInTxV1(tx, { accountId: params.accountId, pluginId: endpoint.pluginId });
        return PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema.parse({
            webhookEndpointId: params.input.webhookEndpointId,
            revision: endpoint.revision + 1,
            routingPolicy,
        });
    }, { isolationLevel: 'Serializable' });
}
