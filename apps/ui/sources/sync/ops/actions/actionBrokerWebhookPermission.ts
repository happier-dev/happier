import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { WorkflowWebhookPermissionChange } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, BrokerPermissionEnrollmentSuccessV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readSep3415ManagedWebhookSourceV1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { PluginWebhookActionHttpPathsV1, PluginWebhookEndpointReadResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { withInstalledBrokerJobSigningSeed, type InstalledBrokerJobAuthority } from './actionAccountAutomationArming';
import {
    prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal, verifyInstalledBrokerPermissionWithdrawal,
} from './actionBrokerSchedulePermission';

type BrokerAccount = Readonly<{
    authority: () => Promise<InstalledBrokerJobAuthority>;
    pin: Readonly<{ brokerId: string; wrappingKey: Readonly<{ keyId: string; publicKey: string }> }>;
    post: (path: string, value: unknown) => Promise<unknown>;
}>;

function fail(code: 'broker_signer_unavailable' | 'broker_operation_outcome_uncertain'): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

function webhookTriggers(row: WorkflowWebhookPermissionChange['previous']) {
    return row?.triggers.flatMap(trigger =>
        trigger.kind === 'pluginEvent' && trigger.observation.kind === 'durablePush' && trigger.observation.webhookEndpointId
            ? [{ trigger, webhookEndpointId: trigger.observation.webhookEndpointId, enabled: row.enabled && trigger.enabled }]
            : []) ?? [];
}

export async function reconcileInstalledBrokerWebhookPermissions(
    account: BrokerAccount, { previous, next, openEvent, webhookEndpointId: onlyEndpoint }: WorkflowWebhookPermissionChange,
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
    for (const webhookEndpointId of endpoints) {
        const response = await account.post(PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.read'], {
            webhookEndpointId, includeBrokerVerifier: true,
        });
        const endpoint = PluginWebhookEndpointReadResultV1Schema.parse(response);
        const verifier = endpoint.brokerVerifier;
        if (!verifier?.current) continue;
        const { entryDigest, signedEntry, eventPermissions = [] } = verifier.current;
        const authority = await account.authority();
        const { brokerId } = account.pin;
        const ownPermissions = eventPermissions.filter(ref => ref.trigger?.automationId === automationId);
        const active = after.filter(item => item.webhookEndpointId === webhookEndpointId && item.enabled);
        for (const { trigger } of active) {
            const prior = ownPermissions.find(ref => ref.trigger?.triggerId === trigger.id);
            if (prior?.trigger?.triggerRevision === trigger.revision) continue;
            if (!next) continue;
            const definition = await openEvent(next, trigger.id);
            const source = readSep3415ManagedWebhookSourceV1(trigger.eventRef, definition.sourceConfig);
            if (!source) continue;
            if (!signedEntry) fail('broker_signer_unavailable');
            const target = { automationId, triggerId: trigger.id, triggerRevision: trigger.revision };
            const prepared = await prepareInstalledBrokerPermission(authority, {
                ...account.pin, entries: [{ entryDigest, signedEntry }],
                ...(prior ? { replaces: { permissionId: prior.permissionId, permissionDigest: prior.permissionDigest } } : {}),
                actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
                event: { endpoint: { routeId: verifier.routeId, endpointId: webhookEndpointId,
                    endpointRevision: endpoint.revision }, verifierEntryDigest: entryDigest,
                    events: [source.eventName], filter: {}, trigger: target },
                target,
            });
            if (!prepared) fail('broker_signer_unavailable');
            // The Broker may have consumed the predecessor before the Home published the successor.
            // Reuse the signed enrollment so the Broker can acknowledge the same decision.
            for (let mayReplay = prior !== undefined; ; mayReplay = false) {
                try {
                    const result = BrokerPermissionEnrollmentSuccessV1Schema.safeParse(
                        await account.post(HOME_BROKER_PERMISSIONS_PATH_V1, prepared.enrollment));
                    if (!result.success || result.data.permissionId !== prepared.ref.permissionId
                        || result.data.permissionDigest !== prepared.ref.permissionDigest) fail('broker_operation_outcome_uncertain');
                    break;
                } catch (error) {
                    if (!mayReplay || !authority.isCurrent()
                        || parseActionExecuteFailure(error)?.errorCode !== 'broker_operation_outcome_uncertain') throw error;
                }
            }
        }
        for (const ref of ownPermissions) {
            if (active.some(item => item.trigger.id === ref.trigger?.triggerId)) continue;
            if (!signedEntry || !ref.receiptPublicKey) fail('broker_signer_unavailable');
            const scope = { v: 1 as const, homeId: signedEntry.entry.homeId, brokerId,
                ownerAccountId: authority.accountId, permissionId: ref.permissionId, permissionDigest: ref.permissionDigest };
            const withdrawal = await withInstalledBrokerJobSigningSeed(authority, false,
                (_home, seed) => signInstalledBrokerPermissionWithdrawal(scope, encodeBase64(seed, 'base64url')));
            if (!withdrawal) fail('broker_signer_unavailable');
            const receipt = await account.post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, { ...withdrawal, webhookEndpointId });
            if (!await verifyInstalledBrokerPermissionWithdrawal({ ...scope, receiptPublicKey: ref.receiptPublicKey }, receipt)) {
                fail('broker_operation_outcome_uncertain');
            }
        }
    }
}
