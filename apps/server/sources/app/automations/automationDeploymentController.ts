import { afterTx, type Tx } from '@/storage/inTx';
import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { replaceAutomationAssignmentsTx } from './automationAssignmentService';
import { emitAutomationAssignmentMutationAfterTx, loadAutomationTx, markAutomationChangedTx } from './automationCrudService';
import { isEnvironmentControllerBoundEvent } from './automationDeploymentEnvironment';
import { ensureAutomationEventCatalogStateTx } from './automationEnabledTransition';
import { emitAutomationAssignmentUpdated } from './automationChangePublisher';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveCurrentClaimablePluginMachineMaterializationsTx } from '@/app/plugins/availability/claimableMaterializations';

/** Environment CAS moves future definition assignments; admitted Run assignments remain immutable. */
export async function reassignDeploymentEnvironmentAutomationsInTx(tx: Tx, actorAccountId: string,
    environmentId: string, controllerMachineId: string, authentication: DeploymentAuthentication = {},
): Promise<void> {
    const rows = await tx.automation.findMany({ where: { deploymentEnvironmentId: environmentId, deletedAt: null },
        select: { id: true, accountId: true }, orderBy: { id: 'asc' } });
    if (!rows.length) return;
    await acquireWorkflowPublicationLocksInTx(tx, { accountId: actorAccountId,
        automationIds: rows.map(row => row.id),
        machineTargets: rows.map(row => ({ accountId: row.accountId, machineId: controllerMachineId })) });
    let controllerMachinePromise: Promise<{ installationId: string | null } | null> | null = null;
    let serverIdentityPromise: Promise<string | null> | null = null;
    const claimableMaterializationsCache = new Map<
        string,
        Awaited<ReturnType<typeof resolveCurrentClaimablePluginMachineMaterializationsTx>>
    >();
    const catalogChangedAccounts = new Set<string>();
    for (const row of rows) {
        const existing = await loadAutomationTx(tx, { accountId: row.accountId, automationId: row.id, lockForMutation: true });
        if (!existing || existing.deploymentEnvironmentId !== environmentId) {
            throw new Error('Locked Environment Automation changed during controller CAS');
        }
        const watcherMachines = new Set<string>();
        let nextTriggers = existing.triggers;
        let nextAssignments = existing.assignments;
        if (parseAutomationObservationOnlyDefinitionV1(existing.templateCiphertext)) {
            controllerMachinePromise ??= tx.machine.findUnique({ where: { id: controllerMachineId }, select: { installationId: true } });
            serverIdentityPromise ??= readCurrentServerIdentityId(process.env, tx);
            const [machine, serverId] = await Promise.all([controllerMachinePromise, serverIdentityPromise]);
            let changed = false;
            const updatedTriggers = [...existing.triggers];
            for (const [index, trigger] of existing.triggers.entries()) {
                if (trigger.kind !== 'pluginEvent' || trigger.observationTransport !== 'checkpointedPull' || !trigger.eventPluginId
                    || !isEnvironmentControllerBoundEvent(trigger)) continue;
                let materializations: Awaited<ReturnType<typeof resolveCurrentClaimablePluginMachineMaterializationsTx>> = [];
                if (serverId && machine?.installationId) {
                    const cacheKey = `${row.accountId}:${trigger.eventPluginId}`;
                    const cached = claimableMaterializationsCache.get(cacheKey);
                    if (cached !== undefined) {
                        materializations = cached;
                    } else {
                        materializations = await resolveCurrentClaimablePluginMachineMaterializationsTx({ tx, accountId: row.accountId,
                            serverIdentityId: serverId, machineId: controllerMachineId,
                            machineInstallationId: machine.installationId, pluginId: trigger.eventPluginId });
                        claimableMaterializationsCache.set(cacheKey, materializations);
                    }
                }
                const current = materializations.length === 1 ? materializations[0] : undefined;
                const watcher = { watcherMachineId: current ? controllerMachineId : null,
                    watcherMachineInstallationId: current ? machine?.installationId ?? null : null,
                    watcherPluginId: current?.pluginId ?? null, watcherMaterializationId: current?.materializationId ?? null };
                if (trigger.watcherMachineId === watcher.watcherMachineId
                    && trigger.watcherMachineInstallationId === watcher.watcherMachineInstallationId
                    && trigger.watcherPluginId === watcher.watcherPluginId
                    && trigger.watcherMaterializationId === watcher.watcherMaterializationId) continue;
                if (trigger.watcherMachineId) watcherMachines.add(trigger.watcherMachineId);
                watcherMachines.add(controllerMachineId);
                await tx.automationTrigger.update({ where: { id: trigger.id }, data: { ...watcher, updatedAt: trigger.updatedAt } });
                updatedTriggers[index] = { ...trigger, ...watcher };
                changed = true;
            }
            if (!changed) continue;
            nextTriggers = updatedTriggers;
            catalogChangedAccounts.add(row.accountId);
        } else {
            if (existing.assignments.every(assignment => assignment.machineId === controllerMachineId)) continue;
            const assignments = existing.assignments.map(assignment => ({ ...assignment, machineId: controllerMachineId }));
            const replaced = await replaceAutomationAssignmentsTx({ tx, accountId: row.accountId, actorAccountId, authentication,
                automationId: row.id, templateCiphertext: existing.templateCiphertext, assignments });
            nextAssignments = replaced.assignments;
        }
        const updatedAt = new Date();
        const changed = await tx.automation.updateMany({ where: { id: row.id, deploymentEnvironmentId: environmentId,
            deletedAt: null, templateVersion: existing.templateVersion }, data: { updatedAt } });
        if (changed.count !== 1) throw new Error('Locked Environment Automation changed during assignment CAS');
        const automation = {
            ...existing,
            triggers: nextTriggers,
            assignments: nextAssignments,
            updatedAt,
        };
        const toPublicationDefinition = (definition: typeof existing) => ({
            ...definition,
            triggers: definition.triggers.map(trigger => ({
                ...trigger,
                definitionEnvelope: trigger.definitionEnvelope ?? null,
            })),
        });
        const cursor = await markAutomationChangedTx(tx, { accountId: row.accountId, automationId: row.id,
            publication: { previous: toPublicationDefinition(existing), current: toPublicationDefinition(automation) } });
        emitAutomationAssignmentMutationAfterTx({ tx, accountId: row.accountId, automation, cursor,
            previousAssignments: existing.assignments });
        afterTx(tx, () => {
            for (const machineId of watcherMachines) emitAutomationAssignmentUpdated({ accountId: row.accountId,
                machineId, automationId: row.id, enabled: machineId === controllerMachineId && automation.enabled,
                cursor: cursor.resolveCursor(), updatedAt: automation.updatedAt });
        });
    }
    for (const accountId of catalogChangedAccounts) {
        await ensureAutomationEventCatalogStateTx({ tx, accountId, projectionChanged: true });
    }
}
