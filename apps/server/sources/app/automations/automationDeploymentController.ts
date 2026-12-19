import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { markAccountProjectionChanges, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { isHomeMonitorTrigger } from '@/app/workers/homeMonitorStorage';
import { publishHomeMonitorWake } from '@/app/workers/homeMonitorWake';
import { replaceAutomationAssignmentsTx } from './automationAssignmentService';
import { emitAutomationAssignmentMutationAfterTx } from './automationCrudService';
import { isEnvironmentControllerBoundEvent, resolveEnvironmentAutomationPlacement } from './automationDeploymentEnvironment';
import { ensureAutomationEventCatalogStateTx, incrementAutomationEventCatalogRevisionsTx } from './automationEnabledTransition';
import { emitAutomationAssignmentUpdated } from './automationChangePublisher';
import { automationListItemSelect } from './automationPersistenceSelect';
import { projectAutomationPullRequestWatches } from './automationPullRequestWatch';
import { markSharedWorkflowTriggerSummariesChangedInTx, publishAutomationMutationsBatchInTx } from './automationSharedWorkflowSummaries';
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

    type AutomationRow = Awaited<ReturnType<typeof tx.automation.findMany<{ select: typeof automationListItemSelect }>>>[number];
    type AutomationTriggerRow = AutomationRow['triggers'][number];
    type LoadedAutomation = ReturnType<typeof projectAutomationPullRequestWatches<AutomationTriggerRow, AutomationRow>>;

    const loadedById = new Map<string, LoadedAutomation>();
    for (const ids of portableQueryChunks({ values: rows.map(row => row.id), bindingsPerValue: 1, fixedBindings: 2 })) {
        const batch = await tx.automation.findMany({
            where: { id: { in: [...ids] }, deploymentEnvironmentId: environmentId, deletedAt: null },
            select: automationListItemSelect,
        });
        for (const item of batch) {
            loadedById.set(item.id, projectAutomationPullRequestWatches<AutomationTriggerRow, AutomationRow>(item));
        }
    }

    let loadedControllerContext = false;
    let controllerMachine: { installationId: string | null } | null = null;
    let serverId: string | null = null;
    const claimableMaterializationsCache = new Map<
        string,
        Awaited<ReturnType<typeof resolveCurrentClaimablePluginMachineMaterializationsTx>>
    >();
    const catalogChangedAccounts = new Set<string>();
    const allPendingTriggerUpdates: Array<Readonly<{
        id: string;
        updatedAt: Date;
        watcher: Readonly<{
            watcherMachineId: string | null;
            watcherMachineInstallationId: string | null;
            watcherPluginId: string | null;
            watcherMaterializationId: string | null;
        }>;
    }>> = [];
    const changedAutomations: Array<Readonly<{
        accountId: string;
        existing: LoadedAutomation;
        nextTriggers: LoadedAutomation['triggers'];
        nextAssignments: LoadedAutomation['assignments'];
        watcherMachines: ReadonlySet<string>;
    }>> = [];

    for (const row of rows) {
        const existing = loadedById.get(row.id);
        if (!existing || existing.accountId !== row.accountId || existing.deploymentEnvironmentId !== environmentId) {
            throw new Error('Locked Environment Automation changed during controller CAS');
        }
        const placement = resolveEnvironmentAutomationPlacement({
            templateCiphertext: existing.templateCiphertext,
            deploymentPreviewRole: existing.deploymentPreviewRole,
            triggers: existing.triggers,
        });
        if (placement === 'machine') continue;
        const watcherMachines = new Set<string>();
        let nextTriggers = existing.triggers;
        let nextAssignments = existing.assignments;
        if (placement === 'observation') {
            if (!loadedControllerContext) {
                loadedControllerContext = true;
                controllerMachine = await tx.machine.findUnique({ where: { id: controllerMachineId }, select: { installationId: true } });
                serverId = await readCurrentServerIdentityId(process.env, tx);
            }
            const updatedTriggers = [...existing.triggers];
            let triggerChanged = false;
            for (const [index, trigger] of existing.triggers.entries()) {
                if (trigger.kind !== 'pluginEvent' || trigger.observationTransport !== 'checkpointedPull' || !trigger.eventPluginId
                    || !isEnvironmentControllerBoundEvent(trigger)) continue;
                let materializations: Awaited<ReturnType<typeof resolveCurrentClaimablePluginMachineMaterializationsTx>> = [];
                if (serverId && controllerMachine?.installationId) {
                    const cacheKey = `${row.accountId}:${trigger.eventPluginId}`;
                    const cached = claimableMaterializationsCache.get(cacheKey);
                    if (cached !== undefined) {
                        materializations = cached;
                    } else {
                        materializations = await resolveCurrentClaimablePluginMachineMaterializationsTx({ tx, accountId: row.accountId,
                            serverIdentityId: serverId, machineId: controllerMachineId,
                            machineInstallationId: controllerMachine.installationId, pluginId: trigger.eventPluginId });
                        claimableMaterializationsCache.set(cacheKey, materializations);
                    }
                }
                const current = materializations.length === 1 ? materializations[0] : undefined;
                const watcher = { watcherMachineId: current ? controllerMachineId : null,
                    watcherMachineInstallationId: current ? controllerMachine?.installationId ?? null : null,
                    watcherPluginId: current?.pluginId ?? null, watcherMaterializationId: current?.materializationId ?? null };
                if (trigger.watcherMachineId === watcher.watcherMachineId
                    && trigger.watcherMachineInstallationId === watcher.watcherMachineInstallationId
                    && trigger.watcherPluginId === watcher.watcherPluginId
                    && trigger.watcherMaterializationId === watcher.watcherMaterializationId) continue;
                if (trigger.watcherMachineId) watcherMachines.add(trigger.watcherMachineId);
                watcherMachines.add(controllerMachineId);
                allPendingTriggerUpdates.push({ id: trigger.id, updatedAt: trigger.updatedAt, watcher });
                updatedTriggers[index] = { ...trigger, ...watcher };
                triggerChanged = true;
            }
            if (!triggerChanged) continue;
            nextTriggers = updatedTriggers;
            catalogChangedAccounts.add(row.accountId);
        } else {
            if (existing.assignments.every(assignment => assignment.machineId === controllerMachineId)) continue;
            const assignments = existing.assignments.map(assignment => ({ ...assignment, machineId: controllerMachineId }));
            const replaced = await replaceAutomationAssignmentsTx({ tx, accountId: row.accountId, actorAccountId, authentication,
                automationId: row.id, templateCiphertext: existing.templateCiphertext, assignments });
            nextAssignments = replaced.assignments;
        }
        changedAutomations.push({
            accountId: row.accountId,
            existing,
            nextTriggers,
            nextAssignments,
            watcherMachines,
        });
    }

    if (allPendingTriggerUpdates.length > 1 && typeof (tx as Partial<Pick<Tx, '$executeRaw'>>).$executeRaw === 'function') {
        const { sql, identifier } = storageSql();
        const table = identifier('AutomationTrigger');
        const idCol = identifier('id');
        const buildNullableStringAssignment = (
            colName: 'watcherMachineId' | 'watcherMachineInstallationId' | 'watcherPluginId' | 'watcherMaterializationId',
            chunk: readonly (typeof allPendingTriggerUpdates)[number][],
        ) => {
            const col = identifier(colName);
            if (chunk.every(item => item.watcher[colName] === null)) {
                return sql.sql`${col} = NULL`;
            }
            const cases = sql.join(
                chunk.map(item => item.watcher[colName] === null
                    ? sql.sql`WHEN ${item.id} THEN NULL`
                    : sql.sql`WHEN ${item.id} THEN ${item.watcher[colName]}`),
                ' ',
            );
            return sql.sql`${col} = CASE ${idCol} ${cases} ELSE ${col} END`;
        };
        // Omitting updatedAt preserves each trigger's existing updatedAt without bumping Prisma's @updatedAt.
        for (const chunk of portableQueryChunks({ values: allPendingTriggerUpdates, bindingsPerValue: 9, fixedBindings: 0 })) {
            const idList = sql.join(chunk.map(item => sql.sql`${item.id}`));
            await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${buildNullableStringAssignment('watcherMachineId', chunk)},
                    ${buildNullableStringAssignment('watcherMachineInstallationId', chunk)},
                    ${buildNullableStringAssignment('watcherPluginId', chunk)},
                    ${buildNullableStringAssignment('watcherMaterializationId', chunk)}
                WHERE ${idCol} IN (${idList})
            `);
        }
    } else {
        for (const item of allPendingTriggerUpdates) {
            await tx.automationTrigger.update({ where: { id: item.id }, data: { ...item.watcher, updatedAt: item.updatedAt }, select: { id: true } });
        }
    }

    if (changedAutomations.length > 0) {
        const updatedAt = new Date();
        for (const chunk of portableQueryChunks({ values: changedAutomations, bindingsPerValue: 2, fixedBindings: 3 })) {
            const changed = await tx.automation.updateMany({
                where: {
                    deploymentEnvironmentId: environmentId,
                    deletedAt: null,
                    OR: chunk.map(item => ({ id: item.existing.id, templateVersion: item.existing.templateVersion })),
                },
                data: { updatedAt },
            });
            if (changed.count !== chunk.length) {
                throw new Error('Locked Environment Automation changed during assignment CAS');
            }
        }

        const sharedWorkflowAutomationIds = changedAutomations
            .filter(item => item.existing.workflowDefinitionId != null)
            .map(item => item.existing.id);
        if (sharedWorkflowAutomationIds.length > 0) {
            await markSharedWorkflowTriggerSummariesChangedInTx(tx, sharedWorkflowAutomationIds);
        }

        const recipientsByEntity = new Map<string, readonly string[]>(
            changedAutomations.map(item => [item.existing.id, [item.accountId]] as const),
        );
        const publications = await markAccountProjectionChanges(tx, 'automation', recipientsByEntity, {
            deploymentSavedCheckEnvironmentId: environmentId,
        });
        const pubsByAccount = new Map<string, AccountChangePublication[]>();
        for (const pub of publications) {
            const list = pubsByAccount.get(pub.accountId);
            if (list) list.push(pub);
            else pubsByAccount.set(pub.accountId, [pub]);
        }
        const indexByAccount = new Map<string, number>();
        const cursorByAutomationId = new Map<string, AccountChangePublication>();
        for (const automationId of [...recipientsByEntity.keys()].sort()) {
            const accountId = recipientsByEntity.get(automationId)![0]!;
            const idx = indexByAccount.get(accountId) ?? 0;
            indexByAccount.set(accountId, idx + 1);
            cursorByAutomationId.set(automationId, pubsByAccount.get(accountId)![idx]!);
        }

        const toPublicationDefinition = (definition: LoadedAutomation) => ({
            ...definition,
            triggers: definition.triggers.map(trigger => ({
                ...trigger,
                definitionEnvelope: trigger.definitionEnvelope ?? null,
            })),
        });
        const homeTriggers = (item: LoadedAutomation) => item.enabled
            ? item.triggers.filter(isHomeMonitorTrigger).map(trigger => `${trigger.id}:${trigger.revision}`).join(',') : '';

        let wakeHomeMonitor = false;
        const preparedBatch = changedAutomations.map(item => {
            const automation: LoadedAutomation = {
                ...item.existing,
                triggers: item.nextTriggers,
                assignments: item.nextAssignments,
                updatedAt,
            };
            const cursor = cursorByAutomationId.get(item.existing.id)!;
            if (!wakeHomeMonitor && homeTriggers(item.existing) !== homeTriggers(automation)) {
                wakeHomeMonitor = true;
            }
            return { item, automation, cursor };
        });

        await publishAutomationMutationsBatchInTx(tx, preparedBatch.map(({ item, automation, cursor }) => ({
            previous: toPublicationDefinition(item.existing) as Parameters<typeof publishAutomationMutationsBatchInTx>[1][number]['previous'],
            current: toPublicationDefinition(automation) as Parameters<typeof publishAutomationMutationsBatchInTx>[1][number]['current'],
            ownerCursor: cursor,
        })));
        if (wakeHomeMonitor) afterTx(tx, publishHomeMonitorWake);

        for (const { item, automation, cursor } of preparedBatch) {
            emitAutomationAssignmentMutationAfterTx({
                tx,
                accountId: item.accountId,
                automation: automation as Parameters<typeof emitAutomationAssignmentMutationAfterTx>[0]['automation'],
                cursor,
                previousAssignments: item.existing.assignments,
            });
            afterTx(tx, () => {
                for (const machineId of item.watcherMachines) emitAutomationAssignmentUpdated({
                    accountId: item.accountId,
                    machineId,
                    automationId: item.existing.id,
                    enabled: machineId === controllerMachineId && automation.enabled,
                    cursor: cursor.resolveCursor(),
                    updatedAt: automation.updatedAt,
                });
            });
        }
    }

    const catalogAccounts = [...catalogChangedAccounts].sort();
    if (catalogAccounts.length === 1) {
        await ensureAutomationEventCatalogStateTx({ tx, accountId: catalogAccounts[0]!, projectionChanged: true });
    } else if (catalogAccounts.length > 1) {
        await incrementAutomationEventCatalogRevisionsTx(tx, catalogAccounts);
    }
}
