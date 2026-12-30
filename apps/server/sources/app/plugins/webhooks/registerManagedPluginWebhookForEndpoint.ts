import type { ManagedPluginWebhookRequestV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import {
    GITHUB_EVENT_SETUP_ACTIONS_V1, readManagedGithubRepositoryEventV1,
    type ManagedGithubRepositoryHookSaveResultV1,
} from '@happier-dev/protocol/automations/event-setup-result';

import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { ensureAutomationEventCatalogStateTx } from '@/app/automations/automationEnabledTransition';
import { readCurrentAutomationEventDurablePushWebhookContributionV1, resolveCurrentAutomationEventContributionTx } from '@/app/automations/automationEventCurrentness';
import { readAutomationTriggerDefinitionBinding, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from '@/app/automations/automationStoredContentRead';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';

import { resolveCurrentPluginWebhookContributionTxV1 } from './currentContribution';
import { resolveCurrentPluginWebhookTargetTxV1 } from './currentTarget';
import { readPluginWebhookVerificationCredentialsV1 } from './credentialStore';
import { ensurePluginWebhookEndpointV1, isManagedGithubEndpointKey, managedGithubEndpointKey, PluginWebhookEndpointStoreError } from './endpointStore';

type Registration = Extract<ManagedPluginWebhookRequestV1, { kind: 'register' }>;
type RegistrationResult = ManagedGithubRepositoryHookSaveResultV1 & Readonly<{
    observation?: ReturnType<typeof beginManagedGitHubWebhookObservation>;
}>;

function beginManagedGitHubWebhookObservation(webhookEndpointId: string) {
    const observationStartsAt = new Date();
    return {
        webhookEndpointId, observationTransport: 'durablePush' as const, observationStartsAt,
        watcherMachineId: null, watcherMachineInstallationId: null, watcherMaterializationId: null, watcherPluginId: null,
        updatedAt: observationStartsAt,
    };
}

type ManagedRegistration = Readonly<{
    accountId: string;
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    repositoryId: string;
    /** Supplied by the Home reachability owner. */
    publicBaseUrl: string | null;
    forward: ForwardManagedPluginWebhookOperation;
}>;

/**
 * The trigger was saved as polling. Admit its endpoint and record its durable
 * attachment together, then send the verifier in the private Machine call.
 */
export async function registerManagedPluginWebhookForEndpoint(
    input: ManagedRegistration,
): Promise<RegistrationResult> {
    const polling = (code: string): RegistrationResult => ({ kind: 'polling', code });
    const pluginId = GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId;
    const triggerWhere = {
        id: input.triggerId, automationId: input.automationId, revision: input.triggerRevision,
        deletedAt: null, kind: 'pluginEvent' as const,
        eventPluginId: pluginId,
        automation: { accountId: input.accountId, deletedAt: null },
    };
    try {
        const serverIdentityId = await getOrCreateServerIdentityId(process.env);
        const admitted = await inTx(async (tx) => {
            const trigger = await tx.automationTrigger.findFirst({
                where: triggerWhere,
                include: { automation: { select: { deploymentPreviewRole: true, account: { select: { encryptionMode: true } } } } },
            });
            const eventLocalId = trigger?.eventLocalId;
            const subscription = eventLocalId && readManagedGithubRepositoryEventV1({ pluginId, localId: eventLocalId });
            if (!trigger || !eventLocalId || !subscription
                || (subscription === 'pull_request' && trigger.automation.deploymentPreviewRole !== 'preview_admission')) {
                return { kind: 'result', result: polling('endpoint_unavailable') } as const;
            }
            if (trigger.observationTransport === 'durablePush') {
                if (!trigger.webhookEndpointId) {
                    return { kind: 'result', result: polling('endpoint_unavailable') } as const;
                }
                const endpoint = await tx.pluginWebhookEndpoint.findFirst({
                    where: { id: trigger.webhookEndpointId, accountId: input.accountId },
                    select: {
                        ensureIdempotencyKey: true,
                        sourceInstanceId: true,
                        enabled: true,
                        revokedAt: true,
                        releasedAt: true,
                        providerRepositoryHookId: true,
                        providerConfirmedAt: true,
                        route: { select: { enabled: true, revokedAt: true } },
                    },
                });
                const isActiveManagedEndpoint = endpoint !== null
                    && isManagedGithubEndpointKey(endpoint.ensureIdempotencyKey)
                    && endpoint.sourceInstanceId === `github:repository:${input.repositoryId}`
                    && endpoint.enabled
                    && endpoint.revokedAt === null
                    && endpoint.releasedAt === null
                    && endpoint.route.enabled
                    && endpoint.route.revokedAt === null;
                if (!isActiveManagedEndpoint || endpoint.providerRepositoryHookId === null) {
                    return { kind: 'result', result: polling('endpoint_unavailable') } as const;
                }
                const result: RegistrationResult = endpoint.providerConfirmedAt !== null
                    ? { kind: 'webhook' } : { kind: 'pendingVerification' };
                return { kind: 'result', result } as const;
            }
            if (trigger.observationTransport !== 'checkpointedPull'
                || !trigger.watcherMachineId || !trigger.watcherMaterializationId
                || !trigger.watcherMachineInstallationId || !trigger.definitionEnvelope) {
                return { kind: 'result', result: polling('endpoint_unavailable') } as const;
            }
            const binding = readAutomationTriggerDefinitionBinding({
                automationId: trigger.automationId, triggerId: trigger.id, triggerRevision: trigger.revision,
                triggerKind: trigger.kind, triggerEventPluginId: trigger.eventPluginId,
                triggerEventLocalId: trigger.eventLocalId, triggerSourceSelectorId: trigger.sourceSelectorId,
            });
            if (!binding) return { kind: 'result', result: polling('endpoint_unavailable') } as const;
            const mode = trigger.automation.account.encryptionMode;
            if (mode !== 'plain' && mode !== 'e2ee') return { kind: 'result', result: polling('endpoint_unavailable') } as const;
            const envelope = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                raw: trigger.definitionEnvelope, mode, binding,
            });
            if (envelope.kind !== 'available') return { kind: 'result', result: polling('endpoint_unavailable') } as const;
            const target = await resolveCurrentPluginWebhookTargetTxV1({
                tx, serverIdentityId, accountId: input.accountId,
                target: { pluginId, machineId: trigger.watcherMachineId, materializationId: trigger.watcherMaterializationId },
            });
            if (!target || target.machineInstallationId !== trigger.watcherMachineInstallationId) {
                return { kind: 'result', result: polling('target_unavailable') } as const;
            }
            const event = await resolveCurrentAutomationEventContributionTx({
                tx, accountId: input.accountId, pluginId, eventLocalId,
                version: target.pluginVersion, machineId: target.materialization.machineId,
                machineInstallationId: target.machineInstallationId,
            });
            const webhookContribution = readCurrentAutomationEventDurablePushWebhookContributionV1(event);
            if (!webhookContribution) return { kind: 'result', result: polling('endpoint_unavailable') } as const;
            const contribution = await resolveCurrentPluginWebhookContributionTxV1({
                tx, accountId: input.accountId, target, contribution: webhookContribution,
            });
            if (!contribution || contribution.routingKind !== 'accountEndpoint' || contribution.verifierKind !== 'github_hmac_sha256_v1') {
                return { kind: 'result', result: polling('endpoint_unavailable') } as const;
            }
            if (input.publicBaseUrl === null) {
                return { kind: 'result', result: polling('github_webhook_home_unreachable') } as const;
            }
            const sourceInstanceId = `github:repository:${input.repositoryId}`;
            const endpointKey = managedGithubEndpointKey(input.repositoryId);
            if (subscription === 'pull_request') {
                // The registered endpoint retains its delivery Machine. The exact
                // Preview trigger's watcher opens its own reviewed credential for PATCH.
                const existing = await tx.pluginWebhookEndpoint.findFirst({
                    where: { accountId: input.accountId, ensureIdempotencyKey: endpointKey,
                        pluginId, webhookContributionId: webhookContribution.localId, sourceInstanceId,
                        enabled: true, revokedAt: null, releasedAt: null,
                        route: { enabled: true, revokedAt: null }, providerRepositoryHookId: { not: null } },
                    select: { id: true, revision: true, targetMachineId: true, targetMaterializationId: true,
                        targetMachineInstallationId: true, targetPluginVersion: true, providerRepositoryHookId: true },
                });
                if (existing?.providerRepositoryHookId) {
                    if (!existing.targetMachineId || !existing.targetMaterializationId) {
                        return { kind: 'result', result: polling('target_unavailable') } as const;
                    }
                    const deliveryTarget = await resolveCurrentPluginWebhookTargetTxV1({
                        tx, serverIdentityId, accountId: input.accountId,
                        target: { pluginId, machineId: existing.targetMachineId, materializationId: existing.targetMaterializationId },
                    });
                    if (!deliveryTarget || deliveryTarget.machineInstallationId !== existing.targetMachineInstallationId
                        || deliveryTarget.pluginVersion !== existing.targetPluginVersion) {
                        return { kind: 'result', result: polling('target_unavailable') } as const;
                    }
                    return { kind: 'subscribePullRequests', endpoint: existing, target, binding,
                        storedDefinitionEnvelope: envelope.envelope, hookId: existing.providerRepositoryHookId } as const;
                }
            }
            const ensured = await ensurePluginWebhookEndpointV1({
                tx, accountId: input.accountId, contribution, target, publicBaseUrl: input.publicBaseUrl, managed: true,
                input: { webhookContribution, targetMaterialization: target.materialization, sourceInstanceId,
                    setup: { kind: 'accountEndpointV1', credential: 'serverGenerated' }, idempotencyKey: endpointKey },
            });
            const endpoint = await tx.pluginWebhookEndpoint.findUniqueOrThrow({
                where: { id: ensured.webhookEndpointId },
                select: { id: true, revision: true, routeId: true, providerRepositoryHookId: true, providerConfirmedAt: true },
            });
            // A concurrent push registration can finish between the lookup and the ensure.
            if (subscription === 'pull_request' && endpoint.providerRepositoryHookId !== null) {
                return { kind: 'subscribePullRequests', endpoint, target, binding,
                    storedDefinitionEnvelope: envelope.envelope, hookId: endpoint.providerRepositoryHookId } as const;
            }
            const observation = endpoint.providerRepositoryHookId !== null && endpoint.providerConfirmedAt !== null
                ? beginManagedGitHubWebhookObservation(endpoint.id)
                : undefined;
            const linked = await tx.automationTrigger.updateMany({
                where: { ...triggerWhere, observationTransport: 'checkpointedPull',
                    OR: [{ webhookEndpointId: null }, { webhookEndpointId: endpoint.id }] },
                data: observation ?? { webhookEndpointId: endpoint.id },
            });
            if (linked.count !== 1) throw new PluginWebhookEndpointStoreError('endpoint_unavailable');
            if (observation) {
                await ensureAutomationEventCatalogStateTx({ tx, accountId: input.accountId, projectionChanged: true });
                return { kind: 'result', result: { kind: 'webhook', observation } } as const;
            }
            if (endpoint.providerRepositoryHookId !== null) {
                return { kind: 'result', result: { kind: 'pendingVerification' } } as const;
            }
            return { kind: 'register', endpoint, target, binding, storedDefinitionEnvelope: envelope.envelope,
                publicUrl: ensured.publicUrl } as const;
        }, { isolationLevel: 'Serializable' });
        if (admitted.kind === 'result') return admitted.result;

        if (admitted.kind === 'subscribePullRequests') {
            const { endpoint, target, binding, storedDefinitionEnvelope, hookId } = admitted;
            const result = await input.forward({
                target: { accountId: input.accountId, machineId: target.materialization.machineId,
                    installationId: target.machineInstallationId },
                operation: { kind: 'subscribePullRequests', endpointId: endpoint.id, repositoryId: input.repositoryId,
                    operationId: `${endpoint.id}:subscribePullRequests:${input.triggerId}:${input.triggerRevision}`,
                    materializationId: target.materialization.materializationId, binding, storedDefinitionEnvelope, hookId },
            });
            if (result.kind === 'unavailable') return polling(result.code);
            if (result.kind !== 'registered' || result.hookId !== hookId) return polling('github_webhook_result_invalid');
            return await inTx(async tx => {
                const current = await tx.pluginWebhookEndpoint.findFirst({
                    where: { id: endpoint.id, accountId: input.accountId, revision: endpoint.revision,
                        enabled: true, revokedAt: null, providerRepositoryHookId: hookId },
                    select: { providerConfirmedAt: true },
                });
                if (!current) return polling('endpoint_unavailable');
                const observation = current.providerConfirmedAt !== null
                    ? beginManagedGitHubWebhookObservation(endpoint.id)
                    : undefined;
                const linked = await tx.automationTrigger.updateMany({
                    where: { ...triggerWhere, observationTransport: 'checkpointedPull',
                        OR: [{ webhookEndpointId: null }, { webhookEndpointId: endpoint.id }] },
                    data: observation ?? { webhookEndpointId: endpoint.id },
                });
                if (linked.count !== 1) return polling('endpoint_unavailable');
                if (!observation) return { kind: 'pendingVerification' };
                await ensureAutomationEventCatalogStateTx({ tx, accountId: input.accountId, projectionChanged: true });
                return { kind: 'webhook', observation };
            }, { isolationLevel: 'Serializable' });
        }

        // Read from the endpoint's credential owner only after it and the attachment commit.
        const [credential] = await readPluginWebhookVerificationCredentialsV1({ routeId: admitted.endpoint.routeId });
        if (!credential) return polling('endpoint_unavailable');
        const operation: Registration = {
            kind: 'register', endpointId: admitted.endpoint.id, repositoryId: input.repositoryId,
            operationId: `${admitted.endpoint.id}:register:${input.triggerId}:${input.triggerRevision}`,
            materializationId: admitted.target.materialization.materializationId,
            binding: admitted.binding, storedDefinitionEnvelope: admitted.storedDefinitionEnvelope,
            publicUrl: admitted.publicUrl, signingSecret: credential.secret,
        };
        const result = await input.forward({
            target: { accountId: input.accountId, machineId: admitted.target.materialization.machineId,
                installationId: admitted.target.machineInstallationId },
            operation,
        });
        if (result.kind === 'unavailable') return polling(result.code);
        if (result.kind !== 'registered') return polling('github_webhook_result_invalid');
        const recorded = await db.pluginWebhookEndpoint.updateMany({
            where: { id: admitted.endpoint.id, accountId: input.accountId, revision: admitted.endpoint.revision,
                enabled: true, revokedAt: null, providerRepositoryHookId: null },
            data: { providerRepositoryHookId: result.hookId },
        });
        return recorded.count === 1 ? { kind: 'pendingVerification' } : polling('github_webhook_registration_unconfirmed');
    } catch (error) {
        if (error instanceof PluginWebhookEndpointStoreError) return polling(error.code);
        // The accepted trigger survives an unavailable or inconclusive provider effect.
        return polling('github_webhook_registration_unconfirmed');
    }
}
