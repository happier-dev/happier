import { afterTx, type Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import type { Fastify } from '@/app/api/types';
import { resolveArtifactAudiencesInTx } from '@/app/artifacts/artifactAccessService';
import { automationActionTriggerConfigurationSelect } from '@/app/automations/automationActionTriggerConfiguration';
import { projectAutomationActionIndexRows, readAutomationActionWorkflowRevisionsInTx, type AutomationActionIndexDefinition } from '@/app/automations/automationActionIndex';
import { emitAutomationUpsert } from '@/app/automations/automationChangePublisher';
import { ensureAutomationEventCatalogStateTx } from '@/app/automations/automationEnabledTransition';
import { resolveAutomationPresetPoolSelections, type AutomationPresetPoolSelection } from '@/app/automations/automationPresetPoolSelection';
import { markSharedWorkflowTriggerSummariesChangedInTx } from '@/app/automations/automationSharedWorkflowSummaries';
import { admitAutomationRunsTx } from '@/app/automations/automationRunAdmissionService';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { markAccountProjectionChanges, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { isHomeMonitorTrigger } from '@/app/workers/homeMonitorStorage';
import { publishHomeMonitorWake } from '@/app/workers/homeMonitorWake';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { lockDeploymentEnvironmentsInTx } from './deploymentEnvironmentService';

export type DeploymentPreviewRetirementPoolSelections = ReadonlyMap<string, ReadonlyMap<string, AutomationPresetPoolSelection>>;

type PreviewAdmissionJob = Readonly<{
    id: string;
    accountId: string;
    deploymentEnvironmentId: string;
    templateVersion: number;
    workflowDefinitionId: string | null;
    scopeSessionId: string | null;
}>;

/** Lock Automation rows in deterministic id order on row-locking providers. */
async function lockAutomationsForRetirementInTx(tx: Tx, automationIds: readonly string[]): Promise<void> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (dialect === 'sqlite') return;
    const sortedIds = [...new Set(automationIds)].sort();
    for (const ids of portableQueryChunks({ values: sortedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        if (dialect === 'postgres') {
            const bindings = ids.map((_, index) => `$${index + 1}`).join(', ');
            await tx.$queryRawUnsafe(
                `SELECT "id" FROM "Automation" WHERE "id" IN (${bindings}) ORDER BY "id" ASC FOR NO KEY UPDATE`,
                ...ids,
            );
        } else {
            const bindings = ids.map(() => '?').join(', ');
            await tx.$queryRawUnsafe(
                `SELECT \`id\` FROM \`Automation\` WHERE \`id\` IN (${bindings}) ORDER BY \`id\` ASC FOR UPDATE`,
                ...ids,
            );
        }
    }
}

/**
 * Batch-retire preview admission Automations after Environment & publication locks are held.
 * Preserves enablement trigger transitions, Event catalog revisions, shared summary invalidation,
 * coalesced AccountChange cursors, action-index updates, and Home monitor wakes in O(1) SQL.
 */
async function disablePreviewAdmissionJobsInTx(tx: Tx, admissionJobs: readonly PreviewAdmissionJob[]): Promise<void> {
    if (admissionJobs.length === 0) return;
    const jobIds = admissionJobs.map(job => job.id);
    await lockAutomationsForRetirementInTx(tx, jobIds);

    const triggerSelect = {
        id: true,
        automationId: true,
        kind: true,
        revision: true,
        enabled: true,
        deletedAt: true,
        eventPluginId: true,
        eventLocalId: true,
        definitionEnvelope: true,
        ...automationActionTriggerConfigurationSelect,
    } as const;
    type TriggerRow = Awaited<ReturnType<typeof tx.automationTrigger.findMany<{ select: typeof triggerSelect }>>>[number];
    const triggersByAutomationId = new Map<string, TriggerRow[]>();
    for (const ids of portableQueryChunks({ values: jobIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.automationTrigger.findMany({
            where: { automationId: { in: [...ids] }, deletedAt: null },
            select: triggerSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        for (const row of rows) {
            const list = triggersByAutomationId.get(row.automationId);
            if (list) list.push(row);
            else triggersByAutomationId.set(row.automationId, [row]);
        }
    }

    const now = new Date();
    const idsByAccount = new Map<string, string[]>();
    for (const job of admissionJobs) {
        const list = idsByAccount.get(job.accountId);
        if (list) list.push(job.id);
        else idsByAccount.set(job.accountId, [job.id]);
    }
    if (idsByAccount.size > 1) {
        for (const chunk of portableQueryChunks({ values: admissionJobs, bindingsPerValue: 2, fixedBindings: 4 })) {
            const changed = await tx.automation.updateMany({
                where: {
                    enabled: true,
                    deletedAt: null,
                    OR: chunk.map((job) => ({ id: job.id, accountId: job.accountId })),
                },
                data: { enabled: false, updatedAt: now },
            });
            if (changed.count !== chunk.length) {
                throw new AutomationValidationError('Preview admission Workflow is unavailable');
            }
        }
    } else {
        for (const [accountId, ids] of idsByAccount) {
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 3 })) {
                const changed = await tx.automation.updateMany({
                    where: { id: { in: [...chunk] }, accountId, enabled: true, deletedAt: null },
                    data: { enabled: false, updatedAt: now },
                });
                if (changed.count !== chunk.length) {
                    throw new AutomationValidationError('Preview admission Workflow is unavailable');
                }
            }
        }
    }

    const scheduleAutomationIds: string[] = [];
    const eventCatalogAccountIds = new Set<string>();
    const actionDefinitions: AutomationActionIndexDefinition[] = [];
    let wakeHomeMonitor = false;

    for (const job of admissionJobs) {
        const triggers = triggersByAutomationId.get(job.id) ?? [];
        let hasActionTrigger = false;
        let hasScheduleTrigger = false;
        for (const trigger of triggers) {
            if (trigger.kind === 'schedule') hasScheduleTrigger = true;
            else if (trigger.kind === 'pluginEvent') eventCatalogAccountIds.add(job.accountId);
            else if (trigger.kind === 'action') hasActionTrigger = true;
            if (!wakeHomeMonitor && isHomeMonitorTrigger(trigger)) wakeHomeMonitor = true;
        }
        if (hasScheduleTrigger) scheduleAutomationIds.push(job.id);
        if (hasActionTrigger) {
            actionDefinitions.push({
                id: job.id,
                accountId: job.accountId,
                workflowDefinitionId: job.workflowDefinitionId,
                scopeSessionId: job.scopeSessionId,
                templateVersion: job.templateVersion,
                enabled: true,
                deletedAt: null,
                updatedAt: now,
                triggers: triggers.filter(trigger => trigger.kind === 'action'),
            });
        }
    }

    for (const chunk of portableQueryChunks({ values: scheduleAutomationIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.automationTrigger.updateMany({
            where: { automationId: { in: [...chunk] }, kind: 'schedule', deletedAt: null },
            data: { nextRunAt: null },
        });
    }

    for (const accountId of [...eventCatalogAccountIds].sort()) {
        await ensureAutomationEventCatalogStateTx({ tx, accountId, projectionChanged: true });
    }

    const sharedWorkflowAutomationIds = admissionJobs
        .filter(job => job.workflowDefinitionId !== null)
        .map(job => job.id);
    if (sharedWorkflowAutomationIds.length > 0) {
        await markSharedWorkflowTriggerSummariesChangedInTx(tx, sharedWorkflowAutomationIds);
    }

    const recipientsByEntity = new Map<string, string[]>();
    const distinctEnvironmentIds = new Set<string>();
    for (const job of admissionJobs) {
        recipientsByEntity.set(job.id, [job.accountId]);
        distinctEnvironmentIds.add(job.deploymentEnvironmentId);
    }
    const hint = distinctEnvironmentIds.size === 1
        ? { deploymentSavedCheckEnvironmentId: [...distinctEnvironmentIds][0]! }
        : undefined;
    const publications = await markAccountProjectionChanges(tx, 'automation', recipientsByEntity, hint);
    const sortedPairs = admissionJobs
        .map(job => ({ accountId: job.accountId, entityId: job.id }))
        .sort((left, right) => left.accountId < right.accountId ? -1
            : left.accountId > right.accountId ? 1
                : left.entityId < right.entityId ? -1
                    : left.entityId > right.entityId ? 1 : 0);
    const cursorByAutomationKey = new Map<string, AccountChangePublication>();
    for (let index = 0; index < sortedPairs.length; index += 1) {
        const pair = sortedPairs[index]!;
        cursorByAutomationKey.set(`${pair.accountId}\0${pair.entityId}`, publications[index]!);
    }

    const actionRevisions = actionDefinitions.length > 0
        ? await readAutomationActionWorkflowRevisionsInTx(tx, actionDefinitions)
        : new Map<string, number>();
    const actionDefById = new Map(actionDefinitions.map(definition => [definition.id, definition]));
    const sharedActionRemovals: Array<Readonly<{
        job: PreviewAdmissionJob;
        workflowDefinitionId: string;
    }>> = [];

    for (const job of admissionJobs) {
        const ownerCursor = cursorByAutomationKey.get(`${job.accountId}\0${job.id}`)!;
        const actionDef = actionDefById.get(job.id);
        const ownIndexChanged = actionDef !== undefined && projectAutomationActionIndexRows(actionDef, actionRevisions).length > 0;
        if (actionDef !== undefined && job.workflowDefinitionId !== null
            && projectAutomationActionIndexRows(actionDef, actionRevisions, true).length > 0) {
            sharedActionRemovals.push({ job, workflowDefinitionId: job.workflowDefinitionId });
        }
        afterTx(tx, () => emitAutomationUpsert({
            accountId: job.accountId,
            automation: { id: job.id, templateVersion: job.templateVersion, enabled: false, updatedAt: now },
            cursor: ownerCursor.resolveCursor(),
            ...(ownIndexChanged ? { actionIndex: { automationId: job.id, rows: [] } } : {}),
        }));
    }

    if (sharedActionRemovals.length > 0) {
        const workflowIds = [...new Set(sharedActionRemovals.map(entry => entry.workflowDefinitionId))];
        const audiencesByWorkflowId = await resolveArtifactAudiencesInTx(tx, workflowIds);
        const artifactRecipients = new Map<string, Set<string>>();
        const sharedEmits: Array<Readonly<{ job: PreviewAdmissionJob; workflowDefinitionId: string; recipientAccountId: string }>> = [];
        for (const { job, workflowDefinitionId } of sharedActionRemovals) {
            const audience = audiencesByWorkflowId.get(workflowDefinitionId) ?? [];
            for (const recipientAccountId of audience) {
                if (recipientAccountId === job.accountId) continue;
                let set = artifactRecipients.get(workflowDefinitionId);
                if (!set) {
                    set = new Set<string>();
                    artifactRecipients.set(workflowDefinitionId, set);
                }
                set.add(recipientAccountId);
                sharedEmits.push({ job, workflowDefinitionId, recipientAccountId });
            }
        }
        if (artifactRecipients.size > 0) {
            const recipientMap = new Map([...artifactRecipients].map(([workflowId, ids]) => [workflowId, [...ids]]));
            const sharedPublications = await markAccountProjectionChanges(tx, 'artifact', recipientMap);
            const sortedSharedPairs: Array<Readonly<{ accountId: string; entityId: string }>> = [];
            for (const [entityId, ids] of recipientMap) {
                for (const accountId of ids) sortedSharedPairs.push({ accountId, entityId });
            }
            sortedSharedPairs.sort((left, right) => left.accountId < right.accountId ? -1
                : left.accountId > right.accountId ? 1
                    : left.entityId < right.entityId ? -1
                        : left.entityId > right.entityId ? 1 : 0);
            const sharedCursorByKey = new Map<string, AccountChangePublication>();
            for (let index = 0; index < sortedSharedPairs.length; index += 1) {
                const pair = sortedSharedPairs[index]!;
                sharedCursorByKey.set(`${pair.accountId}\0${pair.entityId}`, sharedPublications[index]!);
            }
            for (const { job, workflowDefinitionId, recipientAccountId } of sharedEmits) {
                const cursor = sharedCursorByKey.get(`${recipientAccountId}\0${workflowDefinitionId}`)!;
                afterTx(tx, () => emitAutomationUpsert({
                    accountId: recipientAccountId,
                    automation: { id: job.id, templateVersion: job.templateVersion, enabled: false, updatedAt: now },
                    cursor: cursor.resolveCursor(),
                    actionIndex: { automationId: job.id, rows: [] },
                }));
            }
        }
    }

    if (wakeHomeMonitor) afterTx(tx, publishHomeMonitorWake);
}

/** Preflight every possible cleanup before Source CAS; the transaction still chooses the live jobs. */
export async function resolveDeploymentPreviewRetirementPoolSelections(input: Readonly<{
    projectSourceId: string;
    expectedRevision: number;
    io: MachineDaemonPresenceSocketServer;
    forwardRpcForUser: Fastify['forwardRpcForUser'];
}>): Promise<DeploymentPreviewRetirementPoolSelections> {
    const candidates = await db.automation.findMany({ where: {
        deploymentEnvironment: { projectSourceId: input.projectSourceId, purpose: 'standard', deletedAt: null },
        deploymentPreviewRole: 'preview_cleanup', deletedAt: null, enabled: true,
    }, select: { id: true, accountId: true } });
    const byAccount = new Map<string, string[]>();
    for (const candidate of candidates) {
        const ids = byAccount.get(candidate.accountId) ?? [];
        ids.push(candidate.id);
        byAccount.set(candidate.accountId, ids);
    }
    return new Map(await Promise.all([...byAccount].map(async ([accountId, ids]) => [accountId,
        await resolveAutomationPresetPoolSelections({ accountId, io: input.io,
            forwardRpcForUser: input.forwardRpcForUser,
            requests: ids.map(automationId => ({ automationId,
                requestKey: `${input.projectSourceId}:${input.expectedRevision}:${automationId}` })) })] as const)));
}

/**
 * The Source CAS calls this only for a changed repository, before publication.
 * Throwing is intentional: a cleanup refusal must unwind the Source CAS too.
 */
export async function retireDeploymentPreviewsForSourceReplacementInTx(tx: Tx, input: Readonly<{
    projectSourceId: string;
    presetPoolSelectionsByAccount?: DeploymentPreviewRetirementPoolSelections;
}>): Promise<void> {
    const templates = await tx.deploymentEnvironment.findMany({ where: {
        projectSourceId: input.projectSourceId, purpose: 'standard', deletedAt: null,
        OR: [{ automations: { some: { deletedAt: null,
            deploymentPreviewRole: { in: ['preview_admission', 'preview_cleanup'] } } } },
        { previewChildren: { some: { deletedAt: null } } }],
    }, select: { id: true }, orderBy: { id: 'asc' } });
    // Child creation and definition mutation take this same existing template lock.
    const templateIds = templates.map(template => template.id);
    await lockDeploymentEnvironmentsInTx(tx, templateIds);
    const admissionJobs: PreviewAdmissionJob[] = [];
    const cleanupJobs: { id: string; accountId: string }[] = [];
    for (const ids of portableQueryChunks({ values: templateIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const jobs = await tx.automation.findMany({ where: { deploymentEnvironmentId: { in: [...ids] },
            deploymentPreviewRole: { in: ['preview_admission', 'preview_cleanup'] }, deletedAt: null, enabled: true },
        select: {
            id: true,
            accountId: true,
            deploymentEnvironmentId: true,
            deploymentPreviewRole: true,
            templateVersion: true,
            workflowDefinitionId: true,
            scopeSessionId: true,
        }, orderBy: { id: 'asc' } });
        const live = await tx.deploymentEnvironment.groupBy({ by: ['previewTemplateEnvironmentId'],
            where: { previewTemplateEnvironmentId: { in: [...ids] }, deletedAt: null } });
        const liveTemplates = new Set(live.map(child => child.previewTemplateEnvironmentId));
        const cleanupByTemplate = new Map<string, typeof cleanupJobs>();
        const admissionByTemplate = new Map<string, PreviewAdmissionJob[]>();
        for (const job of jobs) {
            if (job.deploymentEnvironmentId === null) continue;
            if (job.deploymentPreviewRole === 'preview_admission') {
                const forTemplate = admissionByTemplate.get(job.deploymentEnvironmentId) ?? [];
                forTemplate.push({
                    id: job.id,
                    accountId: job.accountId,
                    deploymentEnvironmentId: job.deploymentEnvironmentId,
                    templateVersion: job.templateVersion,
                    workflowDefinitionId: job.workflowDefinitionId,
                    scopeSessionId: job.scopeSessionId,
                });
                admissionByTemplate.set(job.deploymentEnvironmentId, forTemplate);
            } else {
                const forTemplate = cleanupByTemplate.get(job.deploymentEnvironmentId) ?? [];
                forTemplate.push({ id: job.id, accountId: job.accountId });
                cleanupByTemplate.set(job.deploymentEnvironmentId, forTemplate);
            }
        }
        for (const id of ids) {
            admissionJobs.push(...admissionByTemplate.get(id) ?? []);
            if (!liveTemplates.has(id)) continue;
            const cleanup = cleanupByTemplate.get(id);
            if (!cleanup?.length) throw new AutomationValidationError('Live previews require an enabled cleanup Workflow');
            cleanupJobs.push(...cleanup);
        }
    }
    const changed = [...admissionJobs, ...cleanupJobs];
    if (changed.length === 0) return;
    // Compose the complete existing publication audience before any definition/Run writes.
    await acquireWorkflowPublicationLocksInTx(tx, { accountId: changed[0]!.accountId,
        automationIds: changed.map(job => job.id), sourceTriggerWhere: { automation: {
            deploymentEnvironment: { projectSourceId: input.projectSourceId },
            deploymentPreviewRole: 'preview_admission', deletedAt: null,
        } } }, cleanupJobs.length > 0 ? { intent: 'exclusive' } : undefined);
    await disablePreviewAdmissionJobsInTx(tx, admissionJobs);
    if (cleanupJobs.length === 0) return;
    const now = await readTransactionDatabaseTime(tx);
    const owners = [...new Set(cleanupJobs.map(job => job.accountId))].sort();
    for (const accountId of owners) {
        const admitted = await admitAutomationRunsTx({ tx, accountId,
            ...(input.presetPoolSelectionsByAccount?.get(accountId)
                ? { presetPoolSelections: input.presetPoolSelectionsByAccount.get(accountId) } : {}),
            admissions: cleanupJobs.filter(job => job.accountId === accountId).map(job => ({
                automationId: job.id, now, cause: { kind: 'manual', invokedAt: now.getTime() },
                // The successful Source CAS already admits this transaction once.
                // A public manual retry key could rejoin an older completed Run.
            })) });
        if (admitted.some(result => result.kind === 'ineligible')) {
            throw new AutomationValidationError('Preview cleanup Workflow could not be admitted');
        }
    }
}
