import { randomUUID } from 'node:crypto';
import type { z } from 'zod/mini';
import {
    type HomeMonitorPlacementSetFailureV1Schema, type HomeMonitorPlacementSetInputV1,
    type HomeMonitorPlacementSetResultV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationPluginEventDefinitionTriggerSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { HealthCheckSourceConfigV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import { AutomationTemplateMutationConflictError, AutomationTriggerMutationConflictError, loadAutomationTx,
    publishHomeMonitorTriggerMutationInTx, readPlainAutomationPluginEventDefinition, updateAutomationTrigger } from '@/app/automations/automationCrudService';
import { admitAutomationDeploymentMutationInTx } from '@/app/automations/automationDeploymentEnvironment';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { AutomationStoredContentReadError } from '@/app/automations/automationStoredContentRead';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { lockAlwaysOnCapacityInTx } from '@/app/plans/accountPlanAddOns';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import {
    alwaysOnLimitFailure, countAccountServerMonitorsInTx, hasManagedServerEnrollmentInTx,
    readAccountAlwaysOnCapacityInTx,
} from '@/app/plans/accountPlanEntitlement';
import { queuedArmedWorkflowRunsWhere } from '@/app/automations/automationArmingGrant';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { inTx } from '@/storage/inTx';

import { BUNDLED_HOME_MONITOR_DAEMON_SUBJECT, BUNDLED_HOME_MONITOR_SUBJECT_KINDS, configuredHomeMonitorWhere,
    homeMonitorPresenceMachineWhere, isHomeMonitorTrigger, isMachineBoundHomeMonitor, readStoredHomeMonitor, type StoredHomeMonitor } from './homeMonitorStorage';

export async function setHomeMonitor(params: Readonly<{
    accountId: string; input: HomeMonitorPlacementSetInputV1; authentication?: DeploymentAuthentication; now?: Date;
}>): Promise<z.infer<typeof HomeMonitorPlacementSetResultV1Schema> | z.infer<typeof HomeMonitorPlacementSetFailureV1Schema>> {
    const { accountId, input } = params;
    if (input.placement === 'machine') {
        try {
            const updated = await updateAutomationTrigger({ accountId, authentication: params.authentication,
                automationId: input.automationId, triggerId: input.triggerId, expectedRevision: input.expectedRevision,
                trigger: input.trigger, enabled: true, replaceHomeMonitor: true });
            const trigger = updated?.triggers.find(row => row.id === input.triggerId);
            return trigger ? { ok: true, placement: 'machine', revision: trigger.revision } : { ok: false, error: 'not_found' };
        } catch (error) {
            if (error instanceof AutomationTriggerMutationConflictError || error instanceof AutomationTemplateMutationConflictError) {
                return { ok: false, error: 'revision_conflict' };
            }
            if (error instanceof AutomationValidationError || error instanceof AutomationStoredContentReadError) {
                return { ok: false, error: 'machine_monitor_unavailable' };
            }
            throw error;
        }
    }
    return await inTx(async tx => {
        try {
            await admitAutomationDeploymentMutationInTx(tx, { accountId, automationId: input.automationId,
                authentication: params.authentication, ...(input.placement === 'disabled' ? { removal: true } : {}) });
        } catch (error) {
            if (error instanceof AutomationValidationError) return { ok: false, error: 'environment_unavailable' };
            throw error;
        }
        const table = input.placement === 'server' ? resolveLimitTable(await readHomeEffectiveEnv({ tx })) : null;
        if (table?.ok && (table.plans.size > 0 || (input.placement === 'server' && input.bundledMachineId))) {
            await lockAlwaysOnCapacityInTx(tx, [accountId]);
        }
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [input.automationId],
            runWhere: queuedArmedWorkflowRunsWhere(accountId, input.automationId),
            sourceTriggerWhere: { automationId: input.automationId } });
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
        if (fence.status !== 'ready') return { ok: false, error: 'revision_conflict' };
        const owner = await loadAutomationTx(tx, { accountId, automationId: input.automationId, lockForMutation: true });
        if (!owner) return { ok: false, error: 'not_found' };
        const current = await tx.automationTrigger.findUnique({ where: { id: input.triggerId },
            select: { automationId: true, kind: true, eventPluginId: true, eventLocalId: true, deletedAt: true, enabled: true,
                revision: true, subjectKind: true },
        });
        const currentlyHome = current !== null && isHomeMonitorTrigger(current);
        const machineCheck = current?.kind === 'pluginEvent' && current.eventPluginId === HEALTH_CHECK_EVENT_REFS_V1.status.pluginId
            && current.eventLocalId === HEALTH_CHECK_EVENT_REFS_V1.status.localId;
        if (current && (current.automationId !== owner.id || current.deletedAt || !(currentlyHome || machineCheck))) {
            return { ok: false, error: 'not_found' };
        }
        if ((current?.revision ?? null) !== input.expectedRevision) return { ok: false, error: 'revision_conflict' };
        const revision = current ? current.revision + 1 : 0;
        const now = params.now ?? new Date();
        const storedTrigger = owner.triggers.find(item => item.id === input.triggerId);
        let machineTrigger = currentlyHome ? readStoredHomeMonitor(storedTrigger?.definitionEnvelope)?.machineTrigger : undefined;
        if (machineCheck && input.placement === 'server') {
            // A Machine source may contain several checks. Only replace a source that is known to represent one check.
            const trigger = storedTrigger;
            if (!trigger || fence.account.currentness.encryptionMode !== 'plain') return { ok: false, error: 'machine_monitor_requires_separate_source' };
            try {
                const { v: _version, webhookRoutingSourceInstanceId: _routing, ...source } = readPlainAutomationPluginEventDefinition(owner, trigger);
                const config = HealthCheckSourceConfigV1Schema.safeParse(source.sourceConfig);
                if (!config.success || config.data.checks.length !== 1) return { ok: false, error: 'machine_monitor_requires_separate_source' };
                const { observationTransport, watcherMachineId, watcherPluginId, watcherMaterializationId } = trigger;
                const original = AutomationPluginEventDefinitionTriggerSchema.safeParse({
                    ...source, kind: 'pluginEvent', eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
                    sourceContractVersion: trigger.sourceContractVersion,
                    observationTransport: { kind: observationTransport, watcherMaterializationRef: {
                        machineId: watcherMachineId, pluginId: watcherPluginId, materializationId: watcherMaterializationId,
                    } },
                });
                machineTrigger = original.success ? original.data : undefined;
            } catch (error) {
                if (!(error instanceof AutomationValidationError)) throw error;
                return { ok: false, error: 'machine_monitor_requires_separate_source' };
            }
        }
        if (input.placement === 'disabled') {
            if (!current || !currentlyHome) return { ok: false, error: 'not_found' };
            const result = await tx.automationTrigger.updateMany({
                where: { id: input.triggerId, revision: current.revision, deletedAt: null },
                data: { enabled: false, scheduledAt: null, revision, updatedAt: now },
            });
            if (result.count === 0) return { ok: false, error: 'revision_conflict' };
        } else {
            if (parseAutomationObservationOnlyDefinitionV1(owner.templateCiphertext)) {
                return { ok: false, error: 'observation_monitor_requires_machine' };
            }
            const capacity = table && await readAccountAlwaysOnCapacityInTx(tx, accountId, table, now);
            if (!capacity) return { ok: false, error: 'plan_config_unavailable' };
            if (!capacity.selfHosted && input.definition.intervalSeconds < 60) {
                return { ok: false, error: 'monitor_interval_too_short' };
            }
            const { bundledMachineId, definition } = input;
            const subjectKind = bundledMachineId ? BUNDLED_HOME_MONITOR_DAEMON_SUBJECT : null;
            if (bundledMachineId) {
                if (capacity.managedServers.effective === 0 || !isMachineBoundHomeMonitor(definition, bundledMachineId)
                    || !await hasManagedServerEnrollmentInTx(tx, accountId, bundledMachineId)
                    || await tx.automationTrigger.findFirst({
                        where: { ...configuredHomeMonitorWhere, id: { not: input.triggerId }, subjectKind,
                            subjectKey: bundledMachineId, automation: { accountId, deletedAt: null } }, select: { id: true },
                    })) return { ok: false, error: 'bundled_monitor_unavailable' };
            }
            const currentlyStandalone = currentlyHome && current?.enabled
                && !BUNDLED_HOME_MONITOR_SUBJECT_KINDS.some(kind => kind === current.subjectKind);
            if (!bundledMachineId && !currentlyStandalone && capacity.serverMonitors.effective !== null) {
                const active = await countAccountServerMonitorsInTx(tx, accountId);
                if (active >= capacity.serverMonitors.effective) return alwaysOnLimitFailure(capacity, 'serverMonitors', active);
            }
            if (input.definition.kind === 'heartbeat') {
                const endpoint = await tx.pluginWebhookEndpoint.findFirst({
                    where: { id: input.definition.target.webhookEndpointId, accountId, setupKind: 'capabilityUrlV1',
                        routingKind: 'accountEndpoint', handlerActionId: null, enabled: true, revokedAt: null, releasedAt: null,
                        pluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId },
                    select: { id: true },
                });
                if (!endpoint) return { ok: false, error: 'heartbeat_endpoint_unavailable' };
            }
            if (input.definition.kind === 'daemon_offline' && !await tx.machine.findFirst({
                where: homeMonitorPresenceMachineWhere(accountId, input.definition.target.machineId), select: { id: true },
            })) return { ok: false, error: 'machine_monitor_unavailable' };
            const state: StoredHomeMonitor = { v: 1, definition: input.definition, consecutiveFailures: 0, ...(machineTrigger && { machineTrigger }) };
            const value = { definitionEnvelope: JSON.stringify(state), enabled: true, scheduledAt: now, revision, updatedAt: now,
                eventPluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId, eventLocalId: HOME_MONITOR_EVENT_REFS_V1.monitor.localId,
                subjectKind, subjectKey: bundledMachineId ?? null,
                sourceContractVersion: 1, observationTransport: 'checkpointedPull',
                webhookEndpointId: null, observationStartsAt: null,
                watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
            } as const;
            if (current) {
                const result = await tx.automationTrigger.updateMany({
                    where: { id: input.triggerId, revision: current.revision, deletedAt: null }, data: value,
                });
                if (result.count === 0) return { ok: false, error: 'revision_conflict' };
            } else {
                await tx.automationTrigger.create({ data: {
                    ...value, id: input.triggerId, automationId: owner.id, kind: 'pluginEvent',
                    sourceSelectorId: randomUUID(),
                }, select: { id: true } });
            }
        }
        await publishHomeMonitorTriggerMutationInTx(tx, owner, input.triggerId, now);
        return { ok: true, placement: input.placement, revision };
    });
}
