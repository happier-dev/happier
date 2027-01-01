import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1, GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED, readGithubRepositoryIdFromEventSourceV1, readManagedGithubRepositoryEventV1 } from '@happier-dev/protocol/automations/event-setup-result';
import { MCP_WEBHOOK_REMOVAL_UNCONFIRMED, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { ManagedPluginWebhookRequestV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';

import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { readAutomationTriggerDefinitionBinding, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from '@/app/automations/automationStoredContentRead';
import type { AutomationTriggerItem } from '@/app/automations/automationTypes';
import { db } from '@/storage/db';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { inTx } from '@/storage/inTx';
import { ensureAutomationEventCatalogStateTx } from '@/app/automations/automationEnabledTransition';

import { isManagedGithubEndpointKey, livePluginWebhookConsumerWhereV1, revokePluginWebhookEndpointV1 } from './endpointStore';
import { retireHostedRepositoryWebhook } from './hostedRepositoryWebhook';
import { HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND } from './routingKind';
import { hasManagedSep3415PrivateVerifier, hasStoredSep3415SubscriptionWithoutFiniteExpiry, isSep3415WebhookContributionV1, readStoredSep3415SubscriptionMetadata } from './sep3415SubscriptionMetadata';

export type DeletedManagedWebhookConsumer = Pick<AutomationTriggerItem,
    'id' | 'automationId' | 'revision' | 'kind' | 'eventPluginId' | 'eventLocalId'
    | 'sourceSelectorId' | 'definitionEnvelope' | 'webhookEndpointId'>;

export type ManagedWebhookCleanupResult = Readonly<{ kind: 'retained' | 'removed' }>
    | Readonly<{ kind: 'unavailable'; code: string }>;

const unavailable = (code: string): ManagedWebhookCleanupResult => ({ kind: 'unavailable', code });

/** The endpoint owns both remote removal and route retirement, after the consumer has committed deletion. */
export async function removeUnusedManagedRepositoryWebhook(params: Readonly<{
    accountId: string;
    consumer: DeletedManagedWebhookConsumer;
    forward: ForwardManagedPluginWebhookOperation;
    suspend?: true;
}>): Promise<ManagedWebhookCleanupResult> {
    const { consumer, accountId, suspend } = params;
    if (!consumer.webhookEndpointId) return { kind: 'retained' };
    try {
        const endpoint = await db.pluginWebhookEndpoint.findFirst({
            where: { id: consumer.webhookEndpointId, accountId, enabled: true, revokedAt: null },
            select: {
                id: true, revision: true, pluginId: true, webhookContributionId: true, ensureIdempotencyKey: true, sourceInstanceId: true,
                providerRepositoryHookId: true, targetMachineId: true, targetMachineInstallationId: true,
                targetMaterializationId: true, account: { select: { encryptionMode: true } }, routingPolicy: true, setupKind: true,
                routeId: true, route: { select: { privateBrokerCredential: true } },
            },
        });
        if (!endpoint) return { kind: 'retained' };
        if (endpoint.setupKind === HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND) {
            return await retireHostedRepositoryWebhook(accountId, endpoint.id, new AbortController().signal);
        }
        const managedSep3415 = isSep3415WebhookContributionV1(endpoint.pluginId, endpoint.webhookContributionId);
        if (!managedSep3415 && !isManagedGithubEndpointKey(endpoint.ensureIdempotencyKey)) return { kind: 'retained' };
        if (suspend && (!managedSep3415 || endpoint.providerRepositoryHookId === null
            || endpoint.account?.encryptionMode !== 'e2ee'
            || !hasManagedSep3415PrivateVerifier(endpoint.id, endpoint.routeId, endpoint.route?.privateBrokerCredential))) {
            return { kind: 'retained' };
        }
        const remaining = livePluginWebhookConsumerWhereV1(accountId, endpoint.id);
        const otherConsumer = await db.automationTrigger.findFirst({
            where: suspend ? { ...remaining, enabled: true, automation: { ...remaining.automation, enabled: true } } : remaining,
            select: { id: true },
        });
        const readBoundRemoval = () => {
            const binding = readAutomationTriggerDefinitionBinding({
                automationId: consumer.automationId, triggerId: consumer.id, triggerRevision: consumer.revision,
                triggerKind: consumer.kind, triggerEventPluginId: consumer.eventPluginId,
                triggerEventLocalId: consumer.eventLocalId, triggerSourceSelectorId: consumer.sourceSelectorId,
            });
            const mode = endpoint.account?.encryptionMode;
            if (!binding || !consumer.definitionEnvelope || (mode !== 'plain' && mode !== 'e2ee') || !endpoint.targetMachineId
                || !endpoint.targetMachineInstallationId || !endpoint.targetMaterializationId) return null;
            const envelope = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                raw: consumer.definitionEnvelope, mode, binding,
            });
            if (envelope.kind !== 'available') return null;
            return {
                target: { accountId, machineId: endpoint.targetMachineId, installationId: endpoint.targetMachineInstallationId },
                operands: { endpointId: endpoint.id, materializationId: endpoint.targetMaterializationId,
                    binding, storedDefinitionEnvelope: envelope.envelope },
            };
        };
        if (managedSep3415) {
            if (otherConsumer) return { kind: 'retained' };
            const operationId = `${endpoint.id}:remove:${endpoint.revision}`;
            if (!suspend) await revokePluginWebhookEndpointV1({
                accountId, webhookEndpointId: endpoint.id, expectedRevision: endpoint.revision,
                idempotencyKey: operationId,
            });
            const grant = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
            if (grant && endpoint.sourceInstanceId) {
                const bound = readBoundRemoval();
                if (bound) {
                    const result = await params.forward({
                        target: bound.target,
                        operation: { ...bound.operands, kind: 'unsubscribeSep3415', operationId,
                            publicUrl: grant.callbackUrl, sourceInstanceId: endpoint.sourceInstanceId },
                    }).catch(() => undefined);
                    if (result?.kind === 'removed') {
                        if (suspend) await inTx(async tx => {
                            const cleared = await tx.pluginWebhookEndpoint.updateMany({
                                where: { id: endpoint.id, revision: endpoint.revision, providerRepositoryHookId: endpoint.providerRepositoryHookId },
                                data: { providerRepositoryHookId: null, providerConfirmedAt: null, routingPolicy: getActivePrismaRuntime().DbNull },
                            });
                            if (cleared.count > 0) await ensureAutomationEventCatalogStateTx({ tx, accountId, projectionChanged: true });
                        });
                        return { kind: 'removed' };
                    }
                    if (suspend && result?.kind === 'unavailable') return result;
                }
            }
            // An unconfirmed grant with no known deadline requires revocation at the provider.
            if (suspend || hasStoredSep3415SubscriptionWithoutFiniteExpiry(endpoint.routingPolicy, endpoint.providerRepositoryHookId)) {
                return unavailable(MCP_WEBHOOK_REMOVAL_UNCONFIRMED);
            }
            return { kind: 'removed' };
        }
        const event = consumer.eventPluginId && consumer.eventLocalId
            ? readManagedGithubRepositoryEventV1({ pluginId: consumer.eventPluginId, localId: consumer.eventLocalId }) : null;
        if (otherConsumer && (event !== 'pull_request' || await db.automationTrigger.findFirst({
            where: { ...remaining, eventPluginId: consumer.eventPluginId, eventLocalId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1,
                enabled: true, automation: { ...remaining.automation, enabled: true, deploymentPreviewRole: 'preview_admission' } },
            select: { id: true },
        }))) return { kind: 'retained' };
        const kind = otherConsumer ? 'unsubscribePullRequests' : 'remove';
        const operationId = `${endpoint.id}:${kind}:${endpoint.revision}`;
        const removeRemoteSubscription = async () => {
            if (endpoint.providerRepositoryHookId === null) return undefined;
            const repositoryId = endpoint.sourceInstanceId && readGithubRepositoryIdFromEventSourceV1(endpoint.sourceInstanceId);
            const bound = readBoundRemoval();
            if (!repositoryId || !bound) return 'endpoint_unavailable';
            const operation: Extract<ManagedPluginWebhookRequestV1, { kind: typeof kind }> = {
                ...bound.operands, kind, repositoryId, hookId: endpoint.providerRepositoryHookId, operationId,
            };
            const result = await params.forward({ target: bound.target, operation });
            if (kind === 'remove' && result.kind === 'removed'
                || kind === 'unsubscribePullRequests' && result.kind === 'registered'
                    && result.hookId === endpoint.providerRepositoryHookId) return undefined;
            return result.kind === 'unavailable' ? result.code : 'github_webhook_result_invalid';
        };
        // Retire the route before the slow provider call. A trigger saved meanwhile then sets up
        // its own webhook, and one attached just before keeps this one.
        if (!otherConsumer && (await revokePluginWebhookEndpointV1({
            accountId, webhookEndpointId: endpoint.id, expectedRevision: endpoint.revision,
            idempotencyKey: operationId, onlyIfUnused: true,
        })).kind === 'inUse') return { kind: 'retained' };
        const removalError = await removeRemoteSubscription().catch(() => GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED);
        // The webhook still serves another trigger. Nobody has to delete it because of events nothing uses.
        if (otherConsumer) return { kind: 'retained' };
        // A failed provider write can leave a visible hook in GitHub. Its route is already retired.
        return removalError ? unavailable(removalError) : { kind: 'removed' };
    } catch {
        return unavailable(consumer.eventPluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
            ? MCP_WEBHOOK_REMOVAL_UNCONFIRMED : GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED);
    }
}
