import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol';
import { readDeploymentSavedCheckChangeTargetsV1 } from '@happier-dev/protocol/changes';
import { isSuccessfulDeploymentReceiptEventV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import {
    AutomationStoredWorkflowDefinitionV2ReadSchema,
    parseAutomationObservationOnlyDefinitionV1,
    parseAutomationStoredWorkflowDefinitionRecipeV2,
    type AutomationStoredWorkflowDefinitionRecipeV2,
} from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { readManagedGithubRepositoryEventV1 } from '@happier-dev/protocol/automations/event-setup-result';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { afterTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getActivePrismaRuntime } from '@/storage/prisma';

import { markAccountProjectionChanges, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { admitDeploymentMachineInTx, type DeploymentAuthentication, type DeploymentSourceAdmission } from '@/app/deployments/deploymentAdmission';
import { loadDeploymentEnvironmentInTx, lockDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { homeMonitorEnvironmentId, homeMonitorEnvironmentWhere, isHomeMonitorTrigger, readStoredHomeMonitor } from '@/app/workers/homeMonitorStorage';
import { publishHomeMonitorWake } from '@/app/workers/homeMonitorWake';
import { AutomationValidationError } from './automationValidation';
import { incrementAutomationEventCatalogRevisionsTx } from './automationEnabledTransition';
import { automationTriggerTombstoneUpdate, readSavedCheckEnvironment } from './automationCrudService';
import { automationListItemSelect } from './automationPersistenceSelect';
import { projectAutomationPullRequestWatches } from './automationPullRequestWatch';
import { markSharedWorkflowTriggerSummariesChangedInTx, publishAutomationMutationsBatchInTx } from './automationSharedWorkflowSummaries';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { getWorkflowPublicationAudienceInTx, type WorkflowPublicationAudience } from '@/app/workflows/workflowPublicationAudience';

/** Withdraw attached Automations and remove their Environment references from stored hints. */
export async function clearErasedAccountDeploymentEnvironmentReferencesInTx(tx: Tx, input: Readonly<{
    accountId: string; environmentIds: readonly string[];
}>): Promise<void> {
    if (input.environmentIds.length === 0) return;
    for (const id of input.environmentIds) await disableDeploymentEnvironmentAutomationsInTx(tx, id);
    for (const ids of portableQueryChunks({ values: input.environmentIds, bindingsPerValue: 1 })) {
        await tx.automation.updateMany({ where: { deploymentEnvironmentId: { in: [...ids] } },
            data: { deploymentEnvironmentId: null, deploymentPreviewRole: null } });
    }
    const erasedEnvironmentIds = [...new Set(input.environmentIds)];
    const erasedEnvironmentIdSet = new Set(erasedEnvironmentIds);
    const { DbNull } = getActivePrismaRuntime();
    const survivingHints: Array<{ accountId: string; entityId: string; hint: unknown }> = [];
    for (const ids of portableQueryChunks({ values: erasedEnvironmentIds, bindingsPerValue: 2, fixedBindings: 3 })) {
        const hintFilter = ids.length === 1
            ? { hint: jsonPathEquals(['deploymentSavedCheckEnvironmentId'], ids[0]!) }
            : { OR: ids.map(environmentId => ({ hint: jsonPathEquals(['deploymentSavedCheckEnvironmentId'], environmentId) })) };
        survivingHints.push(...await tx.accountChange.findMany({
            where: { kind: 'automation', accountId: { not: input.accountId }, ...hintFilter },
            select: { accountId: true, entityId: true, hint: true },
        }));
    }
    const toScrub = survivingHints.filter(row => {
        const targets = readDeploymentSavedCheckChangeTargetsV1([{ kind: 'automation', entityId: row.entityId, hint: row.hint }]);
        return targets !== undefined && targets.some(id => erasedEnvironmentIdSet.has(id));
    });
    for (const chunk of portableQueryChunks({ values: toScrub, bindingsPerValue: 2, fixedBindings: 2 })) {
        await tx.accountChange.updateMany({
            where: {
                kind: 'automation',
                OR: chunk.map(({ accountId, entityId }) => ({ accountId, entityId })),
            },
            data: { hint: DbNull },
        });
    }
}

type EnvironmentAutomationWithdrawal = Readonly<{
    observationOnly?: boolean;
    /** Only removal withdraws private Home checks held by the admitted Project Source audience. */
    homeCheckAccountIds?: readonly string[];
}>;

async function readDeploymentEnvironmentAutomationDisableSelectionInTx(tx: Tx, environmentId: string,
    options: EnvironmentAutomationWithdrawal,
) {
    const observationOnly = options.observationOnly === true;
    const candidates = await tx.automation.findMany({
        where: { deploymentEnvironmentId: environmentId, deletedAt: null, enabled: true },
        select: observationOnly ? { id: true, accountId: true, templateCiphertext: true } : { id: true, accountId: true },
        orderBy: { id: 'asc' },
    });
    const jobs = observationOnly
        ? candidates.filter(row => parseAutomationObservationOnlyDefinitionV1((row as { templateCiphertext: string }).templateCiphertext))
        : candidates;
    const selected = new Map(jobs.map(({ id, accountId }) => [id, { id, accountId }]));
    const linkedIds = new Set(selected.keys());
    const homeCheckAccountIds = new Set(options.homeCheckAccountIds);
    for (const accountIds of portableQueryChunks({ values: [...homeCheckAccountIds], bindingsPerValue: 1, fixedBindings: 6 })) {
        const owners = await tx.automation.findMany({
            where: { accountId: { in: [...accountIds] }, deletedAt: null, triggers: { some: homeMonitorEnvironmentWhere(environmentId) } },
            select: { id: true, accountId: true },
            orderBy: { id: 'asc' },
        });
        for (const owner of owners) selected.set(owner.id, owner);
    }
    const first = selected.values().next().value;
    return first ? { jobs: [...selected.values()], linkedIds, homeCheckAccountIds, scope: { accountId: first.accountId,
        automationIds: [...selected.keys()], sourceTriggerWhere: { automation: { deploymentEnvironmentId: environmentId } } } } : null;
}

/** Enclosing disposition admits the same definition and source-trigger publication as disable. */
export async function readDeploymentEnvironmentAutomationDisableAudienceInTx(tx: Tx, environmentId: string,
    options: EnvironmentAutomationWithdrawal = {},
): Promise<WorkflowPublicationAudience> {
    const selected = await readDeploymentEnvironmentAutomationDisableSelectionInTx(tx, environmentId, options);
    return selected ? getWorkflowPublicationAudienceInTx(tx, selected.scope) : { accountIds: [], sessionIds: [] };
}

/** Environment lifecycle withdraws its existing definitions through the Automation publication owner. */
export async function disableDeploymentEnvironmentAutomationsInTx(tx: Tx, environmentId: string,
    options: EnvironmentAutomationWithdrawal & Readonly<{ additionalAccountIds?: readonly string[] }> = {},
): Promise<void> {
    const selected = await readDeploymentEnvironmentAutomationDisableSelectionInTx(tx, environmentId, options);
    if (!selected) return;
    await acquireWorkflowPublicationLocksInTx(tx, {
        ...selected.scope,
        ...(options.additionalAccountIds?.length ? { additionalAccountIds: options.additionalAccountIds } : {}),
    });
    type AutomationRow = Awaited<ReturnType<typeof tx.automation.findMany<{ select: typeof automationListItemSelect }>>>[number];
    type AutomationTriggerRow = AutomationRow['triggers'][number];
    const rawById = new Map<string, AutomationRow>();
    for (const ids of portableQueryChunks({ values: selected.jobs.map(job => job.id), bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.automation.findMany({
            where: { id: { in: [...ids] }, deletedAt: null },
            select: automationListItemSelect,
        });
        for (const row of rows) rawById.set(row.id, row);
    }
    const affectedJobs = selected.jobs.flatMap(job => {
        const raw = rawById.get(job.id);
        if (!raw || raw.accountId !== job.accountId) {
            throw new Error('Deployment disposition lost locked Automation authority');
        }
        const disable = raw.enabled && selected.linkedIds.has(job.id);
        const homeTriggers = selected.homeCheckAccountIds.has(job.accountId)
            ? new Set(raw.triggers.filter(trigger => isHomeMonitorTrigger(trigger)
                && homeMonitorEnvironmentId(readStoredHomeMonitor(trigger.definitionEnvelope)) === environmentId).map(trigger => trigger.id))
            : new Set<string>();
        return disable || homeTriggers.size ? [{ ...job, raw, disable, homeTriggers }] : [];
    });
    if (affectedJobs.length === 0) return;

    const now = new Date();
    const removedTriggerIds = affectedJobs.flatMap(job => [...job.homeTriggers]);
    for (const ids of portableQueryChunks({ values: removedTriggerIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        await tx.automationTrigger.updateMany({
            where: { id: { in: [...ids] }, deletedAt: null },
            data: automationTriggerTombstoneUpdate(now, 'pluginEvent'),
        });
    }

    const enabledJobs = affectedJobs.filter(job => job.disable);
    const idsByAccount = new Map<string, string[]>();
    for (const job of enabledJobs) {
        const list = idsByAccount.get(job.accountId);
        if (list) list.push(job.id);
        else idsByAccount.set(job.accountId, [job.id]);
    }
    if (idsByAccount.size > 1) {
        for (const chunk of portableQueryChunks({ values: enabledJobs, bindingsPerValue: 2, fixedBindings: 4 })) {
            const changed = await tx.automation.updateMany({
                where: {
                    enabled: true,
                    deletedAt: null,
                    OR: chunk.map((job) => ({ id: job.id, accountId: job.accountId })),
                },
                data: { enabled: false, updatedAt: now },
            });
            if (changed.count !== chunk.length) {
                throw new Error('Deployment disposition lost locked Automation authority');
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
                    throw new Error('Deployment disposition lost locked Automation authority');
                }
            }
        }
    }

    const scheduleAutomationIds = enabledJobs
        .filter(job => job.raw.triggers.some(trigger => trigger.kind === 'schedule' && trigger.deletedAt === null))
        .map(job => job.id);
    for (const chunk of portableQueryChunks({ values: scheduleAutomationIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.automationTrigger.updateMany({
            where: { automationId: { in: [...chunk] }, kind: 'schedule', deletedAt: null },
            data: { nextRunAt: null },
        });
    }

    const eventCatalogAccountIds = [...new Set(affectedJobs
        .filter(job => job.homeTriggers.size > 0 || job.raw.triggers.some(trigger => trigger.kind === 'pluginEvent'))
        .map(job => job.accountId))].sort();
    if (eventCatalogAccountIds.length > 0) {
        await incrementAutomationEventCatalogRevisionsTx(tx, eventCatalogAccountIds);
    }

    const sharedWorkflowAutomationIds = affectedJobs
        .filter(job => job.raw.workflowDefinitionId !== null)
        .map(job => job.id);
    if (sharedWorkflowAutomationIds.length > 0) {
        await markSharedWorkflowTriggerSummariesChangedInTx(tx, sharedWorkflowAutomationIds);
    }

    let wakeHomeMonitor = false;
    const prepared = affectedJobs.map(job => {
        const previous = projectAutomationPullRequestWatches<AutomationTriggerRow, AutomationRow>(job.raw);
        const current = projectAutomationPullRequestWatches<AutomationTriggerRow, AutomationRow>({
            ...job.raw,
            enabled: job.raw.enabled && !job.disable,
            updatedAt: job.disable ? now : job.raw.updatedAt,
            triggers: job.raw.triggers.filter(trigger => !job.homeTriggers.has(trigger.id)).map(trigger => (
                job.disable && trigger.kind === 'schedule' && trigger.deletedAt === null
                    ? { ...trigger, nextRunAt: null }
                    : trigger
            )),
        });
        if (!wakeHomeMonitor && previous.triggers.some(isHomeMonitorTrigger)) {
            wakeHomeMonitor = true;
        }
        return { job, previous, current };
    });

    // Group by uniform deploymentEnvironmentId hint (1 group for an environment disable)
    // so Account seq UPDATE and AccountChange writes run in O(1) batched SQL instead of N.
    const groupsByEnvId = new Map<string | null | undefined, typeof prepared>();
    for (const item of prepared) {
        const key = item.job.homeTriggers.size ? readSavedCheckEnvironment(item) : item.current.deploymentEnvironmentId ?? undefined;
        const list = groupsByEnvId.get(key);
        if (list) list.push(item);
        else groupsByEnvId.set(key, [item]);
    }
    const cursorByJobId = new Map<string, AccountChangePublication>();
    for (const [envId, group] of groupsByEnvId) {
        const recipientsByEntity = new Map<string, readonly string[]>(
            group.map(({ job }) => [job.id, [job.accountId]] as const),
        );
        const hint = envId === undefined ? undefined : { deploymentSavedCheckEnvironmentId: envId };
        const publications = await markAccountProjectionChanges(tx, 'automation', recipientsByEntity, hint);
        const pubsByAccount = new Map<string, AccountChangePublication[]>();
        for (const pub of publications) {
            const list = pubsByAccount.get(pub.accountId);
            if (list) list.push(pub);
            else pubsByAccount.set(pub.accountId, [pub]);
        }
        const indexByAccount = new Map<string, number>();
        for (const jobId of [...recipientsByEntity.keys()].sort()) {
            const accountId = recipientsByEntity.get(jobId)![0]!;
            const idx = indexByAccount.get(accountId) ?? 0;
            indexByAccount.set(accountId, idx + 1);
            cursorByJobId.set(jobId, pubsByAccount.get(accountId)![idx]!);
        }
    }
    await publishAutomationMutationsBatchInTx(tx, prepared.map(({ job, previous, current }) => ({
        previous: previous as Parameters<typeof publishAutomationMutationsBatchInTx>[1][number]['previous'],
        current: current as Parameters<typeof publishAutomationMutationsBatchInTx>[1][number]['current'],
        ownerCursor: cursorByJobId.get(job.id)!,
    })));
    if (wakeHomeMonitor) afterTx(tx, publishHomeMonitorWake);
}

/** The immutable Environment relationship is locked before the existing Automation publication locks. */
export async function lockAutomationDeploymentEnvironmentInTx(tx: Tx,
    input: Readonly<{ automationId?: string; deploymentEnvironment?: Pick<DeploymentEnvironmentRefV1, 'environmentId'> }>,
): Promise<void> {
    const existing = input.automationId ? await tx.automation.findUnique({ where: { id: input.automationId },
        select: { deploymentEnvironmentId: true } }) : null;
    const environmentId = existing?.deploymentEnvironmentId ?? input.deploymentEnvironment?.environmentId;
    if (environmentId) await lockDeploymentEnvironmentInTx(tx, environmentId);
}

type EnvironmentEventIdentity = Readonly<{
    eventPluginId: string | null; eventLocalId: string | null; sourceContractVersion: number | null;
}>;

export function isSavedEnvironmentHealthStatusEvent(input: EnvironmentEventIdentity): boolean {
    return input.eventPluginId === HEALTH_CHECK_EVENT_REFS_V1.status.pluginId
        && input.eventLocalId === HEALTH_CHECK_EVENT_REFS_V1.status.localId
        && input.sourceContractVersion === HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.sourceContractVersion;
}

export function isEnvironmentDeploymentSuccessWatcher(input: EnvironmentEventIdentity & Readonly<{
    kind: string; observationTransport: string | null;
}>): boolean {
    return input.kind === 'pluginEvent' && input.observationTransport === 'checkpointedPull'
        && input.eventPluginId !== null && input.eventLocalId !== null && input.sourceContractVersion !== null
        && isSuccessfulDeploymentReceiptEventV1({
            eventRef: { pluginId: input.eventPluginId, localId: input.eventLocalId },
            sourceContractVersion: input.sourceContractVersion,
        });
}

/** Saved probes and successful deployment Events retain the watcher their author set up. */
export function isEnvironmentControllerBoundEvent(input: Parameters<typeof isEnvironmentDeploymentSuccessWatcher>[0]): boolean {
    return !isSavedEnvironmentHealthStatusEvent(input) && !isEnvironmentDeploymentSuccessWatcher(input);
}

type EnvironmentAutomationPlacement =
    | Readonly<{ kind: 'cloud' | 'machine' }>
    | Readonly<{ kind: 'observation' | 'controller' }>
    | Readonly<{ kind: 'hosted'; recipe: AutomationStoredWorkflowDefinitionRecipeV2 }>;

type EnvironmentTriggerPlacement = Readonly<{
    id: string;
    kind: string;
    observationTransport: string | null;
}> & EnvironmentEventIdentity;

const environmentTriggerPlacementSelect = {
    id: true, kind: true, observationTransport: true, eventPluginId: true, eventLocalId: true, sourceContractVersion: true,
} as const;

/** A hosted deployment uses its Environment's runtime target. Schedules use ordinary Workflow Machine admission. */
export function resolveEnvironmentAutomationPlacement(automation: Readonly<{
    templateCiphertext: string;
    cloudJobKind: string | null;
    deploymentPreviewRole?: string | null;
    triggers: readonly Readonly<{ kind: string }>[];
}>): EnvironmentAutomationPlacement {
    if (automation.cloudJobKind === 'seo_crawl') return { kind: 'cloud' };
    if (parseAutomationObservationOnlyDefinitionV1(automation.templateCiphertext) !== null) return { kind: 'observation' };
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(automation.templateCiphertext);
    if (recipe.kind === 'available' && recipe.recipe.placement === 'hosted_deploy_on_push') {
        return { kind: 'hosted', recipe: recipe.recipe };
    }
    return { kind: automation.deploymentPreviewRole == null
        && automation.triggers.length > 0
        && automation.triggers.every(trigger => trigger.kind === 'schedule')
        ? 'machine' : 'controller' };
}

type AdmittedEnvironmentController = Readonly<{
    owner: DeploymentSourceAdmission['owner'];
    controllerMachineId: string | null;
    buildMachineId: string | null;
    runtimeTargetLinkId: string | null;
    id: string;
    serverId: string;
}>;

async function assertEnvironmentPlacementInTx(tx: Tx, admitted: AdmittedEnvironmentController,
    placement: EnvironmentAutomationPlacement,
    assignments: readonly Readonly<{ machineId: string }>[], triggers: readonly EnvironmentTriggerPlacement[],
) {
    if (placement.kind === 'hosted') {
        const [trigger] = triggers;
        if (assignments.length !== 0 || admitted.controllerMachineId || admitted.buildMachineId
            || !admitted.runtimeTargetLinkId || triggers.length !== 1 || trigger?.kind !== 'pluginEvent'
            || trigger.observationTransport !== 'durablePush' || !trigger.eventPluginId || !trigger.eventLocalId
            || readManagedGithubRepositoryEventV1({ pluginId: trigger.eventPluginId, localId: trigger.eventLocalId }) !== 'push') {
            throw new AutomationValidationError('Hosted Deploy on push requires an unassigned GitHub push and a hosted runtime target');
        }
        const target = await tx.deploymentTargetLink.findFirst({
            where: { id: admitted.runtimeTargetLinkId, environmentId: admitted.id, role: 'runtime', sourceKind: 'plugin',
                machineId: null, deletedAt: null, detachedAt: null, machines: { none: {} } },
            select: { pluginId: true, targetKind: true },
        });
        if (!target || !requiresPrivateBrokerDeploymentCustodyV1(target.pluginId, target.targetKind)) {
            throw new AutomationValidationError('Hosted Deploy on push runtime target is unavailable');
        }
        if (placement.recipe.workflow.t === 'plain') {
            const workflow = AutomationStoredWorkflowDefinitionV2ReadSchema.parse(placement.recipe.workflow.v);
            if (workflow.actionAsks?.length) throw new AutomationValidationError('approval_required');
            const [filter] = workflow.deploymentTriggers ?? [];
            const [block] = workflow.inlineDefinition?.blocks ?? [];
            // The signed push permit pins the current link. Saved recipe inputs can predate a relink.
            if (workflow.executionTarget?.kind !== 'detached_run'
                || workflow.deploymentTriggers?.length !== 1 || filter?.triggerId !== trigger.id || !filter.brokerManaged
                || workflow.inputs?.serverId !== admitted.serverId || workflow.inputs?.environmentId !== admitted.id
                || workflow.inlineDefinition?.blocks.length !== 1 || block?.kind !== 'action'
                || block.actionId !== DEPLOYMENT_DEPLOY_ACTION_ID_V1) {
                throw new AutomationValidationError('Hosted Deploy on push requires its saved deployment Workflow');
            }
        }
        return;
    }
    if (placement.kind === 'observation' ? assignments.length !== 0 : assignments.length !== 1
        || assignments[0]?.machineId !== admitted.controllerMachineId) {
        throw new AutomationValidationError('Change the Environment controller to move this Automation, or duplicate the Workflow to add the trigger separately');
    }
    if (!admitted.controllerMachineId
        || await admitDeploymentMachineInTx(tx, admitted.owner, admitted.controllerMachineId, 'controller')) {
        throw new AutomationValidationError('Automation Environment controller is unavailable');
    }
}

/** A direct trigger edit must satisfy the controller rule for the resulting set. */
export async function assertEnvironmentTriggerPlacementChangeInTx(tx: Tx, admitted: AdmittedEnvironmentController | null,
    automation: Parameters<typeof resolveEnvironmentAutomationPlacement>[0] & Readonly<{
        assignments: readonly Readonly<{ machineId: string }>[];
        triggers: readonly EnvironmentTriggerPlacement[];
    }>,
) {
    if (!admitted) return;
    const placement = resolveEnvironmentAutomationPlacement(automation);
    if (placement.kind !== 'controller' && placement.kind !== 'hosted') return;
    await assertEnvironmentPlacementInTx(tx, admitted, placement, automation.assignments, automation.triggers);
}

/** Existing V3 authoring admits one Source-managed Environment; later edits retain that relationship. */
export async function admitAutomationDeploymentEnvironmentInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    deploymentEnvironment?: DeploymentEnvironmentRefV1;
    retainedPreviewEnvironment?: Omit<DeploymentEnvironmentRefV1, 'projectSourceId'>;
    existing?: Readonly<{ deploymentEnvironmentId?: string | null; deploymentPreviewRole?: string | null }>;
    /** Pure removal or pause uses the Automation owner's Account custody, without Source admission. */
    removal?: true;
}>): Promise<Readonly<{ reference: DeploymentEnvironmentRefV1; controller: AdmittedEnvironmentController }> | null> {
    // Cleanup callers load the Automation by accountId; withdrawing their own
    // definition neither authors the Environment nor needs current Source manage.
    if (input.removal) return null;
    const existingId = input.existing?.deploymentEnvironmentId ?? null;
    const existingRole = input.existing?.deploymentPreviewRole ?? null;
    const requested = input.deploymentEnvironment ?? input.retainedPreviewEnvironment;
    if (input.existing && requested && requested.environmentId !== existingId) {
        throw new AutomationValidationError('An Automation Environment relationship cannot be changed');
    }
    if (input.existing && requested?.previewRole !== undefined && requested.previewRole !== existingRole) {
        throw new AutomationValidationError('An Automation preview role cannot be changed');
    }
    const previewRole = requested?.previewRole ?? existingRole;
    if (previewRole !== null && previewRole !== 'preview_admission' && previewRole !== 'preview_cleanup') {
        throw new AutomationValidationError('Automation preview role is unavailable');
    }
    const environmentId = existingId ?? requested?.environmentId;
    if (!environmentId) return null;
    const serverId = await readCurrentServerIdentityId(process.env, tx);
    if (!serverId || requested && requested.serverId !== serverId) {
        throw new AutomationValidationError('Automation Environment is unavailable');
    }
    const loaded = await loadDeploymentEnvironmentInTx(tx, input.accountId, serverId, environmentId, input.authentication);
    if (!loaded.ok || loaded.row.deletedAt || !loaded.admission.canManage
        || (previewRole || input.retainedPreviewEnvironment) && loaded.row.purpose !== 'standard'
        || input.deploymentEnvironment && input.deploymentEnvironment.projectSourceId !== loaded.row.projectSourceId) {
        throw new AutomationValidationError('Automation Environment management is unavailable');
    }
    return {
        reference: { serverId, projectSourceId: loaded.row.projectSourceId, environmentId: loaded.row.id,
            ...(previewRole ? { previewRole } : {}) },
        controller: { ...loaded.row, serverId, owner: loaded.admission.owner },
    };
}

type AutomationDeploymentMutation = Readonly<{
    accountId: string;
    automationId: string;
    authentication?: DeploymentAuthentication;
    removal?: true;
}>;

async function admitStoredAutomationDeploymentMutationInTx(tx: Tx, input: AutomationDeploymentMutation,
    existing: Readonly<{ deploymentEnvironmentId: string | null; deploymentPreviewRole: string | null }>,
): Promise<AdmittedEnvironmentController | null> {
    if (!existing.deploymentEnvironmentId) return null;
    await lockDeploymentEnvironmentInTx(tx, existing.deploymentEnvironmentId);
    const admitted = await admitAutomationDeploymentEnvironmentInTx(tx, {
        accountId: input.accountId, authentication: input.authentication, existing,
        ...(input.removal ? { removal: true } : {}),
    });
    return admitted?.controller ?? null;
}

/** Public authoring and manual runs retain Account custody and Source authority. */
export async function admitAutomationDeploymentMutationInTx(tx: Tx, input: AutomationDeploymentMutation): Promise<AdmittedEnvironmentController | null> {
    const existing = await tx.automation.findFirst({ where: { id: input.automationId, accountId: input.accountId, deletedAt: null },
        select: { deploymentEnvironmentId: true, deploymentPreviewRole: true } });
    return existing ? admitStoredAutomationDeploymentMutationInTx(tx, input, existing) : null;
}

/** Environment management may withdraw an exact attachment without opening its Account's definition. */
export async function admitAutomationTriggerMutationInTx(tx: Tx, input: AutomationDeploymentMutation & Readonly<{
    triggerId: string;
    environmentWithdrawal?: 'pauseSchedule' | 'remove';
}>): Promise<Readonly<{ automationAccountId: string; kind: 'owner' | 'environmentWithdrawal'; controller: AdmittedEnvironmentController | null }> | null> {
    const existing = await tx.automation.findFirst({
        where: {
            id: input.automationId, deletedAt: null,
            ...(input.environmentWithdrawal ? { OR: [
                { accountId: input.accountId },
                { deploymentEnvironmentId: { not: null }, triggers: { some: {
                    id: input.triggerId, deletedAt: null,
                    ...(input.environmentWithdrawal === 'pauseSchedule' ? { kind: 'schedule' as const } : {}),
                } } },
            ] } : { accountId: input.accountId }),
        },
        select: { accountId: true, deploymentEnvironmentId: true, deploymentPreviewRole: true },
    });
    if (!existing) return null;
    if (existing.accountId === input.accountId) {
        const controller = await admitStoredAutomationDeploymentMutationInTx(tx, input, existing);
        return { automationAccountId: existing.accountId, kind: 'owner', controller };
    }
    try {
        const controller = await admitStoredAutomationDeploymentMutationInTx(tx, {
            accountId: input.accountId, automationId: input.automationId, authentication: input.authentication,
        }, existing);
        return controller ? { automationAccountId: existing.accountId, kind: 'environmentWithdrawal', controller: null } : null;
    } catch (error) {
        // Indistinguishable from an unrelated Automation for a requester without Environment management.
        if (error instanceof AutomationValidationError) return null;
        throw error;
    }
}

/** Authorize placement from the saved trigger set, including triggers written in this transaction. */
export async function admitAutomationDeploymentAssignmentsInTx(tx: Tx, input: Readonly<{
    accountId: string;
    actorAccountId?: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    templateCiphertext?: string;
    assignments: readonly Readonly<{ machineId: string; enabled?: boolean }>[];
}>): Promise<boolean> {
    const automation = await tx.automation.findUnique({ where: { id: input.automationId },
        select: { deploymentEnvironmentId: true, deploymentPreviewRole: true, templateCiphertext: true, cloudJobKind: true,
            triggers: { where: { deletedAt: null }, select: environmentTriggerPlacementSelect } } });
    if (!automation?.deploymentEnvironmentId) return false;
    const serverId = await readCurrentServerIdentityId(process.env, tx);
    if (!serverId) throw new AutomationValidationError('Automation Environment is unavailable');
    const loaded = await loadDeploymentEnvironmentInTx(tx, input.actorAccountId ?? input.accountId, serverId,
        automation.deploymentEnvironmentId, input.authentication);
    if (!loaded.ok || loaded.row.deletedAt || !loaded.admission.canManage) {
        throw new AutomationValidationError('Automation Environment management is unavailable');
    }
    const placement = resolveEnvironmentAutomationPlacement({ ...automation,
        templateCiphertext: input.templateCiphertext ?? automation.templateCiphertext });
    if (placement.kind === 'machine') return false;
    if (placement.kind === 'cloud') {
        if (input.assignments.length !== 0) throw new AutomationValidationError('Cloud Automations cannot have Machine assignments');
        return true;
    }
    await assertEnvironmentPlacementInTx(tx, {
        ...loaded.row, serverId, owner: loaded.admission.owner,
    }, placement, input.assignments, automation.triggers);
    return true;
}
