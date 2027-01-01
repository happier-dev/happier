import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/acquireActionIdV1';
import { resolveDefaultAutomationOverlapPolicyV1 } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { BrokerRentalStartV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { APPROVAL_REQUEST_CREATE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { WorkflowWebhookPermissionChange } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, HomeBrokerPermissionEnrollmentSuccessV1Schema, type BrokerEventPermissionV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildSep3415EventSourceIdentityV1, readSep3415ManagedWebhookSourceV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { PluginWebhookActionHttpPathsV1, pluginWebhookEndpointReadResultV1Answer } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { enrollInstalledBrokerWebhookVerifier } from '@/sync/api/plugins/webhooks/brokerVerifier';

import { withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority, type SelectedBrokerEntry } from './actionAccountAutomationArming';
import {
    prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal, verifyInstalledBrokerPermissionWithdrawal,
    type PrepareEventPermission,
} from './actionBrokerSchedulePermission';

type BrokerAccount = Readonly<{
    authority: () => Promise<InstalledBrokerJobAuthority>;
    pin: Readonly<{ brokerId: string; wrappingKey: Readonly<{ keyId: string; publicKey: string }> }>;
    post: (path: string, value: unknown) => Promise<unknown>;
}>;

type ReadDeploymentTarget = (input: Readonly<{
    serverId: string; environmentId: string; repositoryId: string;
}>) => Promise<Readonly<{
    entry?: SelectedBrokerEntry; target: JsonValue; teamDeployment?: BrokerEventPermissionV1['subject']['teamDeployment'];
}>>;

function fail(code: 'broker_signer_unavailable' | 'broker_operation_outcome_uncertain' | 'broker_operation_unavailable' | 'automation_rearm_required'): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

function webhookTriggers(row: WorkflowWebhookPermissionChange['previous']) {
    return row?.triggers.flatMap(trigger =>
        trigger.kind === 'pluginEvent' && trigger.observation.kind === 'durablePush' && trigger.observation.webhookEndpointId
            ? [{ trigger, webhookEndpointId: trigger.observation.webhookEndpointId, enabled: row.enabled && trigger.enabled }]
            : []) ?? [];
}

export async function reconcileInstalledBrokerWebhookPermissions(
    account: BrokerAccount, { previous, next, openEvent, openWorkflow, onWithdrawalFailure, onManagedSep3415Webhook, webhookEndpointId: onlyEndpoint }: WorkflowWebhookPermissionChange,
    readDeploymentTarget?: ReadDeploymentTarget,
) {
    const automationId = next?.id ?? previous?.id;
    if (!automationId) return;
    const before = webhookTriggers(previous);
    const after = webhookTriggers(next);
    if (!before.length && !after.length) return;
    const affected = onlyEndpoint
        ? after.filter(item => item.enabled && item.webhookEndpointId === onlyEndpoint)
        : [...before, ...after];
    const endpoints = new Set(affected.map(item => item.webhookEndpointId));
    const rental = next?.executionRecipe?.v === 2 && next.executionRecipe.presetTarget
        ? (await openWorkflow?.(next))?.brokerEventRental : undefined;
    for (const webhookEndpointId of endpoints) {
        const response = await account.post(PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.read'], {
            webhookEndpointId, includeBrokerVerifier: true,
        });
        const endpoint = pluginWebhookEndpointReadResultV1Answer.parse(response);
        const verifier = endpoint.brokerVerifier;
        const active = after.filter(item => item.webhookEndpointId === webhookEndpointId && item.enabled);
        let installed: Awaited<ReturnType<typeof enrollInstalledBrokerWebhookVerifier>> | undefined;
        if (next && verifier?.kind === 'standard_webhooks_v1' && !verifier.current && active.length === 1) {
            const { trigger } = active[0]!;
            const definition = await openEvent(next, trigger.id);
            if (definition.sep3415WebhookSigningSecret && readSep3415ManagedWebhookSourceV1(trigger.eventRef, definition.sourceConfig)) {
                installed = await enrollInstalledBrokerWebhookVerifier(account, {
                    routeId: verifier.routeId, webhookEndpointId, revision: endpoint.revision,
                    contribution: endpoint.contribution, kind: verifier.kind, signingSecret: definition.sep3415WebhookSigningSecret,
                });
            }
        }
        const current = installed ?? verifier?.current;
        const deployment = next?.deploymentEnvironment && next.executionRecipe?.v === 2 && next.executionRecipe.placement === 'hosted_deploy_on_push' ? await openWorkflow?.(next) : undefined;
        const hostsDeployment = Boolean(verifier?.githubInstallationId || verifier?.hostedRepository);
        if (!verifier || !current || (deployment && !hostsDeployment)) {
            if (rental && active.some(({ trigger }) => trigger.id === rental.arm.triggerId)) fail('broker_operation_unavailable');
            if (after.some(({ trigger, enabled, webhookEndpointId: id }) => enabled && id === webhookEndpointId
                && deployment?.deploymentTriggers?.some(row => row.triggerId === trigger.id && row.brokerManaged))) {
                fail('broker_operation_unavailable');
            }
            continue;
        }
        const { entryDigest, signedEntry } = current;
        const eventPermissions = verifier.current?.eventPermissions ?? [];
        const authority = await account.authority();
        const { brokerId } = account.pin;
        const ownPermissions = eventPermissions.filter(ref => ref.trigger?.automationId === automationId);
        for (const { trigger } of active) {
            const prior = ownPermissions.find(ref => ref.trigger?.triggerId === trigger.id);
            if (!next) continue;
            const deploymentTrigger = deployment?.deploymentTriggers?.find(row => row.triggerId === trigger.id && row.brokerManaged);
            const rented = rental?.arm.triggerId === trigger.id ? rental : undefined;
            const automationTemplateVersion = rented || hostsDeployment ? next.templateVersion : undefined;
            const retryManagedSubscription = verifier.kind === 'standard_webhooks_v1' && endpoint.readiness !== 'ready'
                && prior?.trigger?.triggerRevision === trigger.revision
                && Boolean((await openEvent(next, trigger.id)).sep3415WebhookSigningSecret);
            if (!retryManagedSubscription && prior?.trigger?.triggerRevision === trigger.revision
                && prior.trigger.automationTemplateVersion === automationTemplateVersion
                && deploymentTrigger === undefined) continue;
            const target = { automationId, triggerId: trigger.id, triggerRevision: trigger.revision,
                ...(automationTemplateVersion === undefined ? {} : { automationTemplateVersion }) };
            const event = { endpoint: { routeId: verifier.routeId, endpointId: webhookEndpointId,
                endpointRevision: endpoint.revision }, verifierEntryDigest: entryDigest, trigger: target };
            const replaces = prior ? { replaces: { permissionId: prior.permissionId, permissionDigest: prior.permissionDigest } } : {};
            const input = await (async (): Promise<PrepareEventPermission | null> => {
                if (hostsDeployment) {
                    if (!deploymentTrigger || !deployment) return null;
                    const definition = await openEvent(next, trigger.id);
                    const sourceConfig = definition.sourceConfig;
                    const repositoryId = sourceConfig && typeof sourceConfig === 'object' && !Array.isArray(sourceConfig)
                        && 'repositoryId' in sourceConfig && typeof sourceConfig.repositoryId === 'string'
                        ? sourceConfig.repositoryId : undefined;
                    const { serverId, environmentId } = deployment.inputs ?? {};
                    if (!readDeploymentTarget || !repositoryId || typeof serverId !== 'string'
                        || typeof environmentId !== 'string') fail('broker_operation_unavailable');
                    if (deploymentTrigger.paths?.length) fail('broker_operation_unavailable');
                    const destination = await readDeploymentTarget({ serverId, environmentId, repositoryId });
                    const branch = deploymentTrigger.branch;
                    const filter: Record<string, JsonValue> = branch ? { ref: branch.startsWith('refs/') ? branch : 'refs/heads/' + branch } : {};
                    const { entry, teamDeployment } = destination;
                    if (teamDeployment && (!branch || deployment.actionAsks?.includes(trigger.id))) fail('broker_operation_unavailable');
                    const entries = entry ? [entry] : [];
                    if (!verifier.githubInstallationId) {
                        if (!signedEntry) fail('broker_signer_unavailable');
                        entries.push({ entryDigest, signedEntry });
                    }
                    return { ...account.pin, ...replaces, entries,
                        actionId: deployment.actionAsks?.includes(trigger.id) ? APPROVAL_REQUEST_CREATE_ACTION_ID_V1 : DEPLOYMENT_DEPLOY_ACTION_ID_V1,
                        event: { ...event, ...(verifier.githubInstallationId ? { githubInstallationId: verifier.githubInstallationId } : {}), events: ['push'], filter, ...(teamDeployment ? { teamDeployment } : {}) },
                        target: destination.target };
                }
                const definition = await openEvent(next, trigger.id);
                const source = readSep3415ManagedWebhookSourceV1(trigger.eventRef, definition.sourceConfig);
                if (!source) return rented ? fail('broker_operation_unavailable') : null;
                if (!signedEntry) fail('broker_signer_unavailable');
                if (rented) {
                    const { arm, armingGrantId } = rented;
                    // This save's permission is used up; only a new save makes another.
                    if (prior?.permissionId === armingGrantId) fail('automation_rearm_required');
                    if (arm.brokerId !== brokerId) fail('broker_operation_unavailable');
                    const { eventRef, sourceSelectorId, sourceContractVersion } = trigger;
                    const { sourceInstanceId, filter, maximumObservationAgeMs, defaultApprovalProfileId } = definition;
                    return { ...account.pin, ...replaces, permissionId: armingGrantId, entries: [{ entryDigest, signedEntry }],
                        rentalProviderDigests: BrokerRentalStartV1Schema.parse(arm.input).entries.map(pin => pin.entryDigest),
                        actionId: MANAGED_ACQUIRE_ACTION_ID_V1, event: { ...event, events: [source.eventName], filter: {} },
                        target: { input: arm.input, source: { eventRef, sourceSelectorId, sourceContractVersion, sourceInstanceId },
                            sourceIdentity: buildSep3415EventSourceIdentityV1(source), filter, maximumObservationAgeMs,
                            overlapPolicy: definition.overlapPolicy ?? resolveDefaultAutomationOverlapPolicyV1(trigger.kind),
                            ...(defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId }) } };
                }
                return { ...account.pin, ...replaces, entries: [{ entryDigest, signedEntry }],
                    actionId: WORKFLOW_RUN_START_ACTION_ID_V1, event: { ...event, events: [source.eventName], filter: {} }, target };
            })();
            if (!input) continue;
            const prepared = await prepareInstalledBrokerPermission(authority, input);
            if (!prepared) fail('broker_signer_unavailable');
            // The Broker may have consumed the predecessor before the Home published the successor.
            // Reuse the signed enrollment so the Broker can acknowledge the same decision.
            for (let mayReplay = prior !== undefined; ; mayReplay = false) {
                try {
                    const result = HomeBrokerPermissionEnrollmentSuccessV1Schema.safeParse(
                        await account.post(HOME_BROKER_PERMISSIONS_PATH_V1, prepared.enrollment));
                    if (!result.success || result.data.permissionId !== prepared.ref.permissionId
                        || result.data.permissionDigest !== prepared.ref.permissionDigest) fail('broker_operation_outcome_uncertain');
                    if (result.data.managedSep3415Webhook) onManagedSep3415Webhook?.({ triggerId: trigger.id, result: result.data.managedSep3415Webhook });
                    break;
                } catch (error) {
                    if (!mayReplay || !authority.isCurrent()
                        || parseActionExecuteFailure(error)?.errorCode !== 'broker_operation_outcome_uncertain') throw error;
                }
            }
        }
        for (const ref of ownPermissions) {
            if (active.some(item => item.trigger.id === ref.trigger?.triggerId)) continue;
            try {
                if (!ref.receiptPublicKey) fail('broker_signer_unavailable');
                const withdrawal = await withInstalledBrokerJobSigningSeed(authority, false, (homeId, seed) =>
                    signInstalledBrokerPermissionWithdrawal({
                        v: 1, homeId, brokerId, ownerAccountId: authority.accountId,
                        permissionId: ref.permissionId, permissionDigest: ref.permissionDigest,
                    }, encodeBase64(seed, 'base64url')));
                if (!withdrawal) fail('broker_signer_unavailable');
                const receipt = await account.post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, { ...withdrawal, webhookEndpointId });
                if (!await verifyInstalledBrokerPermissionWithdrawal({ ...withdrawal.request, receiptPublicKey: ref.receiptPublicKey }, receipt)) {
                    fail('broker_operation_outcome_uncertain');
                }
            } catch (cause) {
                if (!onWithdrawalFailure) throw cause;
                onWithdrawalFailure(cause);
            }
        }
    }
}
