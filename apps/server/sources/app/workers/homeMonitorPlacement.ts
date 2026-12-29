import { randomUUID } from 'node:crypto';
import type { z } from 'zod/mini';
import {
    AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, type HomeMonitorPlacementSetFailureV1Schema, type HomeMonitorPlacementSetInputV1,
    type HomeMonitorPlacementSetResultV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { MAX_HOME_MONITOR_PROBE_TIMEOUT_MS, type HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { createAutomationInTx, loadAutomationTx, publishHomeMonitorTriggerMutationInTx } from '@/app/automations/automationCrudService';
import { admitAutomationDeploymentMutationInTx } from '@/app/automations/automationDeploymentEnvironment';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { lockAlwaysOnCapacityInTx } from '@/app/plans/accountPlanAddOns';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import {
    alwaysOnLimitFailure, readAccountAlwaysOnCapacityInTx, readHomeMonitorPlacementUsageInTx,
} from '@/app/plans/accountPlanEntitlement';
import { queuedArmedWorkflowRunsWhere } from '@/app/automations/automationArmingGrant';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { resolveHomeHeartbeatEndpointInTx } from '@/app/plugins/webhooks/homeHeartbeatEndpoint';
import { resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { isMonitorHostRefused } from '@/app/net/outboundIdentityFetch';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { homeMonitorPresenceMachineWhere, isHomeMonitorTrigger, managedRepairMonitorSubject,
    readStoredHomeMonitor, type StoredHomeMonitor } from './homeMonitorStorage';
import { publishHomeMonitorWake } from './homeMonitorWake';

const hostedCheckMinimumIntervalSeconds = 60;

/** The host a check connects to. A DNS check only asks public resolvers, and the other kinds connect to nothing. */
function connectsTo({ kind, target }: Extract<HomeMonitorPlacementSetInputV1, { placement: 'server' }>['definition']): string | null {
    if (kind === 'tcp') return target.host;
    return kind === 'http' || kind === 'certificate' ? new URL(target.endpoint).hostname : null;
}

export async function setHomeMonitor(params: Readonly<{
    accountId: string; input: HomeMonitorPlacementSetInputV1; authentication?: DeploymentAuthentication; now?: Date;
}>): Promise<z.infer<typeof HomeMonitorPlacementSetResultV1Schema> | z.infer<typeof HomeMonitorPlacementSetFailureV1Schema>> {
    const { accountId, input } = params;
    const host = input.placement === 'server' ? connectsTo(input.definition) : null;
    if (input.placement === 'server' && host !== null && await isMonitorHostRefused(host,
        AbortSignal.timeout(Math.min(input.definition.timeoutMs, MAX_HOME_MONITOR_PROBE_TIMEOUT_MS)))) {
        return { ok: false, error: 'monitor_address_not_public' };
    }
    return await inTx(async tx => {
        try {
            await admitAutomationDeploymentMutationInTx(tx, { accountId, automationId: input.automationId,
                authentication: params.authentication, ...(input.placement === 'disabled' ? { removal: true } : {}) });
        } catch (error) {
            if (error instanceof AutomationValidationError) return { ok: false, error: 'environment_unavailable' };
            throw error;
        }
        const env = input.placement === 'server' ? await readHomeEffectiveEnv({ tx }) : null;
        const table = env && resolveLimitTable(env);
        if (table?.ok && table.plans.size > 0) {
            await lockAlwaysOnCapacityInTx(tx, [accountId]);
        }
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [input.automationId],
            runWhere: queuedArmedWorkflowRunsWhere(accountId, input.automationId),
            sourceTriggerWhere: { automationId: input.automationId } });
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
        if (fence.status !== 'ready') return { ok: false, error: 'revision_conflict' };
        let owner = await loadAutomationTx(tx, { accountId, automationId: input.automationId, lockForMutation: true });
        const startsNothing = input.placement === 'server' && input.startsNothing === true;
        if (!owner && !startsNothing) return { ok: false, error: 'not_found' };
        const current = await tx.automationTrigger.findUnique({ where: { id: input.triggerId },
            select: { automationId: true, kind: true, eventPluginId: true, eventLocalId: true, deletedAt: true, enabled: true,
                revision: true, definitionEnvelope: true, watcherMachineId: true, subjectKind: true },
        });
        if (current && (current.automationId !== owner?.id || current.deletedAt || !isHomeMonitorTrigger(current) || current.subjectKind === managedRepairMonitorSubject)) {
            return { ok: false, error: 'not_found' };
        }
        if ((current?.revision ?? null) !== input.expectedRevision) return { ok: false, error: 'revision_conflict' };
        const revision = current ? current.revision + 1 : 0;
        const now = params.now ?? new Date();
        if (input.placement === 'disabled') {
            if (!current) return { ok: false, error: 'not_found' };
            const result = await tx.automationTrigger.updateMany({
                where: { id: input.triggerId, revision: current.revision, deletedAt: null },
                data: { enabled: false, scheduledAt: null, revision, updatedAt: now },
            });
            if (result.count === 0) return { ok: false, error: 'revision_conflict' };
        } else {
            const capacity = env && table && await readAccountAlwaysOnCapacityInTx(tx, accountId, table, now);
            if (!capacity) return { ok: false, error: 'plan_config_unavailable' };
            if (!capacity.selfHosted && input.definition.intervalSeconds < hostedCheckMinimumIntervalSeconds) {
                return { ok: false, error: 'monitor_interval_too_short' };
            }
            const stored = current && readStoredHomeMonitor(current.definitionEnvelope);
            const subject = current ? stored?.subject : input.subject;
            const movedFrom = current ? stored?.movedFrom : input.movedFrom;
            const enabled = !input.preserveEnabled || current?.enabled !== false;
            if (enabled && capacity.serverMonitors.effective !== null) {
                const active = await readHomeMonitorPlacementUsageInTx(tx, accountId,
                    JSON.stringify({ definition: input.definition, subject }),
                    current?.enabled && current.watcherMachineId === null ? { envelope: current.definitionEnvelope } : null);
                if (active !== null && active >= capacity.serverMonitors.effective) {
                    return alwaysOnLimitFailure(capacity, 'serverMonitors', active);
                }
            }
            let definition: HomeMonitorDefinitionV1;
            if (input.definition.kind === 'heartbeat') {
                if (!isServerFeatureEnabledForRequest('plugins.webhooks', env)) return { ok: false, ...PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1 };
                const webhookEndpointId = await resolveHomeHeartbeatEndpointInTx(tx, { accountId, triggerId: input.triggerId,
                    webhookEndpointId: input.definition.target.webhookEndpointId,
                    reachable: resolveConfiguredPublicServerUrl(env) !== undefined });
                if (!webhookEndpointId) return { ok: false, error: 'heartbeat_endpoint_unavailable' };
                definition = { ...input.definition, target: { ...input.definition.target, webhookEndpointId } };
            } else definition = input.definition;
            if (input.definition.kind === 'daemon_offline' && !await tx.machine.findFirst({
                where: homeMonitorPresenceMachineWhere(accountId, input.definition.target.machineId), select: { id: true },
            })) return { ok: false, error: 'machine_monitor_unavailable' };
            const state: StoredHomeMonitor = { v: 1, definition, ...(subject && { subject }),
                ...(movedFrom && { movedFrom }), consecutiveFailures: 0,
                ...(!current && input.previousStatus && { previousStatus: input.previousStatus }) };
            const value = homeMonitorTriggerData(state, now, enabled, revision);
            // Saved last, with the check itself: a refusal above leaves nothing behind.
            owner ??= await createAutomationInTx(tx, { accountId, authentication: params.authentication, input: {
                automationId: input.automationId, name: definition.name ?? AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, enabled: true,
                observationOnly: { kind: 'observationOnly', templateVersion: 1 }, triggers: [], assignments: [] } });
            if (current) {
                const result = await tx.automationTrigger.updateMany({
                    where: { id: input.triggerId, revision: current.revision, deletedAt: null }, data: value,
                });
                if (result.count === 0) return { ok: false, error: 'revision_conflict' };
            } else {
                await tx.automationTrigger.create({ data: {
                    ...value, id: input.triggerId, automationId: owner.id, kind: 'pluginEvent',
                    sourceSelectorId: input.sourceSelectorId ?? randomUUID(),
                }, select: { id: true } });
            }
        }
        if (!owner) return { ok: false, error: 'not_found' };
        await publishHomeMonitorTriggerMutationInTx(tx, owner, input.triggerId, now);
        return { ok: true, placement: input.placement, revision };
    });
}

function homeMonitorTriggerData(state: StoredHomeMonitor, now: Date, enabled: boolean, revision: number) {
    return { definitionEnvelope: JSON.stringify(state), enabled, scheduledAt: enabled ? now : null, revision, updatedAt: now,
        eventPluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId, eventLocalId: HOME_MONITOR_EVENT_REFS_V1.monitor.localId,
        subjectKind: null, subjectKey: null,
        sourceContractVersion: 1, observationTransport: 'checkpointedPull',
        webhookEndpointId: null, observationStartsAt: null,
        watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
    } as const;
}

function managedRepairMonitorWhere(accountId: string, machineIds: readonly string[]) {
    return { subjectKind: managedRepairMonitorSubject, subjectKey: { in: [...machineIds] },
        deletedAt: null, automation: { accountId, deletedAt: null } };
}

/** Credential withdrawal retires only the enrollment-owned check. */
export async function retireManagedRepairHomeMonitorsInTx(tx: Tx, accountId: string, machineIds: readonly string[]) {
    for (const chunk of portableQueryChunks({ values: [...new Set(machineIds)], bindingsPerValue: 1, fixedBindings: 6 })) {
        await tx.automationTrigger.updateMany({
            where: { ...managedRepairMonitorWhere(accountId, chunk), enabled: true },
            data: { enabled: false, scheduledAt: null, revision: { increment: 1 } },
        });
        afterTx(tx, () => { for (const machineId of chunk) publishHomeMonitorWake(machineId); });
    }
}

/** Permanent Machine removal deletes its private check and its scheduler backing row. */
export async function deleteManagedRepairHomeMonitorInTx(tx: Tx, accountId: string, machineId: string): Promise<void> {
    const { automation, ...monitor } = managedRepairMonitorWhere(accountId, [machineId]);
    const removed = await tx.automation.deleteMany({ where: { ...automation, triggers: { some: monitor } } });
    if (removed.count > 0) afterTx(tx, () => publishHomeMonitorWake(machineId));
}

/** Signed setup activates the managed check in the same commit that makes the key usable. */
export async function refreshManagedRepairHomeMonitorInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; enabled: boolean; now: Date;
}>): Promise<void> {
    const { accountId, machineId, now } = input;
    if (!input.enabled) {
        await retireManagedRepairHomeMonitorsInTx(tx, accountId, [machineId]);
        return;
    }
    const current = await tx.automationTrigger.findFirst({
        where: managedRepairMonitorWhere(accountId, [machineId]),
        select: { id: true, revision: true },
    });
    const data = { ...homeMonitorTriggerData({ v: 1, consecutiveFailures: 0, definition: {
        kind: 'daemon_offline', target: { machineId }, intervalSeconds: hostedCheckMinimumIntervalSeconds,
        timeoutMs: MAX_HOME_MONITOR_PROBE_TIMEOUT_MS, consecutiveFailuresBeforeAlerting: 2,
    } }, now, true, (current?.revision ?? -1) + 1), subjectKind: managedRepairMonitorSubject, subjectKey: machineId };
    if (current) {
        await tx.automationTrigger.update({ where: { id: current.id }, data });
    } else {
        // This monitor has no Account Automation publication or event registration.
        const automation = await tx.automation.create({
            data: {
                id: randomUUID(), accountId, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1,
                templateVersion: 1, templateCiphertext: createCanonicalJsonSigningInput({ kind: 'observationOnly', templateVersion: 1 }),
                managedTargetIndexed: true,
            },
            select: { id: true },
        });
        await tx.automationTrigger.create({ data: {
            ...data, id: randomUUID(), automationId: automation.id, kind: 'pluginEvent', sourceSelectorId: randomUUID(),
        }, select: { id: true } });
    }
    afterTx(tx, () => publishHomeMonitorWake());
}
