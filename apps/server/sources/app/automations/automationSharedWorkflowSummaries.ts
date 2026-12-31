import { isDeepStrictEqual } from 'node:util';
import { parseAutomationStoredWorkflowDefinitionRecipeV2, AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { summarizeWorkflowTriggerRowsV1, type WorkflowTriggerSummarySourceTriggerV1, type WorkflowTriggerSummaryV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import {
    resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx,
    resolveWorkflowRunVisibilityScopesInTx,
} from '@/app/workflows/workflowRunAccess';
import { removeHomeMonitorNotice } from '@/app/workers/homeMonitorNotices';
import { isConfiguredHomeMonitor, readStoredHomeMonitor } from '@/app/workers/homeMonitorStorage';
import { markAccountsChangedForPlanInTx } from '@/app/plans/accountPlanState';
import { afterTx, inReadSnapshot, type Tx } from '@/storage/inTx';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { markAccountProjectionChanges, markAccountsChanged, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { automationTriggerWorkflowSummarySelect, automationWorkflowSummarySelect } from './automationPersistenceSelect';
import { decodeAutomationActionTriggerConfiguration } from './automationActionTriggerConfiguration';
import { decodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import { decodeAutomationRunLifecycleConfiguration } from './automationRunLifecycleConfigurationCodec';
import { projectAutomationPullRequestWatches, type AutomationPullRequestWatchProjectionTrigger } from './automationPullRequestWatch';
import { readArtifactForCallerInTx, artifactReceivedCandidateArms, readArtifactCandidateAccessInTx, resolveArtifactAccessBatchInTx, resolveArtifactAudiencesInTx,
    type ArtifactHeaderForCaller } from '@/app/artifacts/artifactAccessService';
import { artifactAccessFactsSelect, resolveArtifactAccessFromFacts, withArtifactAccessFactsInTx } from '@/app/artifacts/artifactGrantStorageAdapter';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';

import { automationConsentReferenceSelect, readAutomationDefinitionConsentFor } from './automationActionTriggerConfiguration';
import { automationActionIndexSelect, canProjectSharedAutomationTriggerSummary, readAutomationActionWorkflowRevisionsInTx, projectAutomationActionIndexRows,
    type AutomationActionIndexDefinition } from './automationActionIndex';
import { emitAutomationUpsert, publishAutomationAssignmentResidencyChangesInTx, type AutomationAssignmentResidencyTarget } from './automationChangePublisher';
import { isRunnableAutomationSchedule, projectStoredAutomationSchedule } from './automationSchedulingService';
import type { AutomationListItem } from './automationTypes';
import { readAssignedAutomationSourceTargets } from './automationEventStoredDefinitionService';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import type { ActionAutomationIndexSelectionV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import type { AutomationTrigger, Prisma } from '@prisma/client';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import { AutomationSharedChartCheckV1Schema, type AutomationSharedChartCheckV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { projectAutomationCheckChartRef } from './automationCheckChartRef';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, ArtifactCoarseKindV1Schema, getArtifactTeamResourceStoredKindsV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

/** Project a Check's existence through the Chart's own current Account-content admission. */
export async function readSharedChartCheckSummaries(input: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; artifactId: string;
}>): Promise<Readonly<{ checks: AutomationSharedChartCheckV1[] }>> {
    return inReadSnapshot(async tx => {
        const chart = await readArtifactForCallerInTx(tx, {
            actorAccountId: input.accountId, authentication: input.authentication, artifactId: input.artifactId,
        });
        if (!chart.ok || chart.artifact.kindHint !== ANALYTICS_VIEW_ARTIFACT_KIND_V1) return { checks: [] };

        const rows = await tx.automationTrigger.findMany({
            where: { kind: 'schedule', chartArtifactId: input.artifactId, deletedAt: null,
                automation: { is: { accountId: { not: input.accountId }, scopeSessionId: null, deletedAt: null } } },
            select: { id: true, automationId: true, chartArtifactId: true, chartHeaderVersion: true, chartBodyVersion: true,
                automation: { select: { accountId: true } } },
            orderBy: { id: 'asc' },
        });
        const { owner, ownerAccountId, ownerDisplayName } = chart.artifact;
        const checks = rows.flatMap(row => {
            const chartRef = projectAutomationCheckChartRef(row);
            if (!chartRef) return [];
            const checkOwner = owner.kind === 'account' && ownerAccountId === row.automation.accountId && ownerDisplayName
                ? { accountId: ownerAccountId, displayName: ownerDisplayName } : undefined;
            return [AutomationSharedChartCheckV1Schema.parse({
                checkRef: { automationId: row.automationId, triggerId: row.id }, chartRef,
                ...(checkOwner ? { checkOwner } : {}),
            })];
        });
        return { checks };
    });
}

export type WorkflowSummaryArtifactAccess = Pick<ArtifactHeaderForCaller, 'ownerAccountId' | 'access'>;

/** Preserve the Artifact owner's admitted sharing facts for selected rows, without another access read. */
export async function readWorkflowSummaryArtifactAccessInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; workflowDefinitionIds: readonly string[];
}>): Promise<ReadonlyMap<string, WorkflowSummaryArtifactAccess>> {
    const access = await resolveArtifactAccessBatchInTx(tx, {
        actorAccountId: input.accountId, authentication: input.authentication, artifactIds: input.workflowDefinitionIds,
    });
    return new Map([...access].map(([artifactId, decision]) => [artifactId, {
        ownerAccountId: decision.ownerAccountId, access: decision.level,
    }]));
}

export const workflowSummaryArtifactCandidateKinds = [...getArtifactTeamResourceStoredKindsV1().workflows, ...ArtifactCoarseKindV1Schema.options];

/** Resolve Artifact access and bodyVersion in one Artifact pass so Action index never queries Artifacts twice. */
async function readWorkflowSummaryArtifactAccessAndRevisionsInTx(tx: Tx, input: Readonly<{
    accountId: string;
    authentication?: SessionAccessAuthentication;
    artifactIds?: readonly string[];
    discoverCandidates?: boolean;
}>): Promise<Readonly<{
    accessById: ReadonlyMap<string, WorkflowSummaryArtifactAccess>;
    revisions: ReadonlyMap<string, number>;
}>> {
    const accessById = new Map<string, WorkflowSummaryArtifactAccess>();
    const revisions = new Map<string, number>();
    const rows = [];
    if (input.discoverCandidates) {
        const access = await readArtifactCandidateAccessInTx(tx, input.accountId);
        const { owned } = access;
        // Query each access arm separately so every shipped engine uses its own index
        // instead of scanning Artifact for an OR of correlated grant subqueries.
        const candidateArms = [
            ...(owned ? [owned] : []),
            ...artifactReceivedCandidateArms(access, input.accountId, 5 + workflowSummaryArtifactCandidateKinds.length),
        ];
        // Retained Workflows may precede the persisted kind hint.
        const kindFilter = { OR: [{ kind: null }, { kind: { in: workflowSummaryArtifactCandidateKinds } }] };
        const seenIds = new Set<string>();
        for (const arm of candidateArms) {
            const matched = await tx.artifact.findMany({
                where: {
                    ...artifactVisibleWhere,
                    AND: [arm, kindFilter],
                },
                select: { ...artifactAccessFactsSelect(input.accountId), bodyVersion: true },
            });
            for (const row of matched) {
                if (seenIds.has(row.id)) continue;
                seenIds.add(row.id);
                rows.push(row);
            }
        }
    } else {
        for (const ids of portableQueryChunks({ values: [...new Set(input.artifactIds ?? [])], bindingsPerValue: 1, fixedBindings: 3 })) {
            rows.push(...await tx.artifact.findMany({
                where: { id: { in: [...ids] }, ...artifactVisibleWhere },
                select: { ...artifactAccessFactsSelect(input.accountId), bodyVersion: true },
            }));
        }
    }
    if (rows.length === 0) return { accessById, revisions };
    for (const row of await withArtifactAccessFactsInTx(tx, rows, input.accountId, undefined, undefined, input.authentication)) {
        const decision = resolveArtifactAccessFromFacts(row, input.accountId);
        if (!decision) continue;
        accessById.set(row.id, { ownerAccountId: decision.ownerAccountId, access: decision.level });
        revisions.set(row.id, row.bodyVersion);
    }
    return { accessById, revisions };
}

/** Candidate-scoped Artifact admission includes direct-person grants without a Team selection. */
export async function readVisibleWorkflowSummaryIdsInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; workflowDefinitionIds: readonly string[];
}>): Promise<ReadonlySet<string>> {
    return new Set((await readWorkflowSummaryArtifactAccessInTx(tx, input)).keys());
}

function readSelectedTeam(row: Pick<SharedWorkflowSummaryDefinition, 'templateCiphertext' | 'account' | 'consentFor'>): string | null {
    if (row.consentFor) return null;
    const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(row.templateCiphertext);
    if (parsed.kind !== 'available') return null;
    const recipe = parsed.recipe;
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(row.account);
    if (mode.status !== 'ready' || (mode.mode === 'plain' ? recipe.workflow.t !== 'plain' : recipe.workflow.t !== 'encrypted')) return null;
    // Retained plain recipes carry this fact in the explicit plain arm. Encrypted
    // predecessors without public audience metadata remain private until re-saved.
    return (recipe.workflow.t === 'plain'
        ? AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.v).visibleTeamId
        : recipe.visibleTeamId) ?? null;
}

type SharedWorkflowSummaryDefinition = Readonly<{
    accountId: string; workflowDefinitionId: string | null; scopeSessionId: string | null;
    templateCiphertext: string; account: { encryptionMode: unknown };
    consentFor: ReturnType<typeof readAutomationDefinitionConsentFor>;
}>;

const workflowTriggerAudienceSelect = {
    id: true, accountId: true, workflowDefinitionId: true, scopeSessionId: true, templateCiphertext: true,
    account: { select: { encryptionMode: true } },
    triggers: { select: automationConsentReferenceSelect },
} as const;

type WorkflowTriggerAudienceDefinition = Omit<Prisma.AutomationGetPayload<{
    select: typeof workflowTriggerAudienceSelect;
}>, 'account' | 'triggers'> & Readonly<{
    triggers: readonly Partial<Pick<AutomationTrigger, keyof typeof automationConsentReferenceSelect>>[];
}>;

function readWorkflowTriggerAudience(row: WorkflowTriggerAudienceDefinition & Pick<SharedWorkflowSummaryDefinition, 'account'>) {
    if (row.scopeSessionId !== null || row.workflowDefinitionId === null) return null;
    const visibleTeamId = readSelectedTeam({ ...row, consentFor: readAutomationDefinitionConsentFor(row.triggers) });
    return visibleTeamId === null ? null : {
        automationId: row.id, accountId: row.accountId, sourceArtifactId: row.workflowDefinitionId, visibleTeamId,
    };
}

/** Read the addressed trigger's currently selected Team before checking live Artifact access. */
export async function readSharedWorkflowTriggerAudienceInTx(tx: Tx, input: Readonly<{
    accountId: string; triggerId: string; automationId?: string; sourceArtifactIds?: readonly string[];
}>) {
    const row = await tx.automation.findFirst({
        where: {
            ...(input.automationId === undefined ? {} : { id: input.automationId }),
            accountId: { not: input.accountId }, deletedAt: null, scopeSessionId: null,
            workflowDefinitionId: input.sourceArtifactIds === undefined ? { not: null } : { in: [...input.sourceArtifactIds] },
            triggers: { some: { id: input.triggerId, deletedAt: null } },
        },
        select: workflowTriggerAudienceSelect,
    });
    return row === null ? null : readWorkflowTriggerAudience(row);
}

/** Reuse Artifact invalidation so every mounted library consumer refreshes without private Automation events. */
export async function markSharedWorkflowTriggerSummaryChangedInTx(
    tx: Tx, automationId: string, previous?: WorkflowTriggerAudienceDefinition,
): Promise<void> {
    await markSharedWorkflowTriggerSummariesChangedInTx(tx, [automationId], previous);
}

/** Batched sibling for multi-Automation trigger/cursor updates: 1 Automation query + 1 Artifact projection batch. */
export async function markSharedWorkflowTriggerSummariesChangedInTx(
    tx: Tx, automationIds: readonly string[], previous?: WorkflowTriggerAudienceDefinition,
): Promise<void> {
    const recipientsByArtifactId = new Map<string, Set<string>>();
    for (const { accountId, sourceArtifactId, recipients } of await readSharedWorkflowTriggerRecipientsInTx(tx, automationIds, previous)) {
        let set = recipientsByArtifactId.get(sourceArtifactId);
        for (const recipientId of recipients) {
            if (recipientId === accountId) continue;
            if (!set) {
                set = new Set<string>();
                recipientsByArtifactId.set(sourceArtifactId, set);
            }
            set.add(recipientId);
        }
    }
    if (recipientsByArtifactId.size === 0) return;
    await markAccountProjectionChanges(
        tx,
        'artifact',
        new Map([...recipientsByArtifactId].map(([artifactId, ids]) => [artifactId, [...ids]])),
    );
}

/** Batch wake recipients through the same selected Team and Artifact audience as Run admission. */
export async function readSharedWorkflowTriggerRecipientsInTx(
    tx: Tx, automationIds: readonly string[], previous?: WorkflowTriggerAudienceDefinition,
) {
    if (automationIds.length === 0) return [];
    const uniqueIds = [...new Set(automationIds)];
    const rows = [];
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.automation.findMany({
            where: { id: { in: [...ids] },
                ...(previous ? {} : { scopeSessionId: null, workflowDefinitionId: { not: null } }) },
            select: workflowTriggerAudienceSelect,
        }));
    }
    const audiences = rows.flatMap(row => {
        const current = readWorkflowTriggerAudience(row);
        const prior = previous?.id === row.id ? readWorkflowTriggerAudience({ ...previous, account: row.account }) : null;
        return [...(current ? [current] : []),
            ...(prior && (!current || prior.sourceArtifactId !== current.sourceArtifactId || prior.visibleTeamId !== current.visibleTeamId) ? [prior] : [])];
    });
    const recipients = await resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx(tx, audiences);
    return audiences.map((audience, index) => ({ ...audience, recipients: recipients[index] ?? [] }));
}

/** The attachment and Workflow surfaces disclose the same Action facts. */
export function redactSharedWorkflowTriggerSubject(summary: WorkflowTriggerSummaryV1['triggers'][number]) {
    if (summary.kind !== 'action') return summary;
    const { subjectKind: _subjectKind, subjectKey: _subjectKey, ...shared } = summary;
    return shared;
}

type WorkflowSummaryTriggerRow = Prisma.AutomationTriggerGetPayload<{
    select: typeof automationTriggerWorkflowSummarySelect;
}> & Pick<AutomationPullRequestWatchProjectionTrigger, 'watchDeadline'>;

function requiredSummaryField<T>(value: T | null | undefined, field: string): T {
    if (value === null || value === undefined) {
        throw new Error(`Automation summary trigger row has no ${field} for its declared arm`);
    }
    return value;
}

function projectWorkflowSummaryTrigger(trigger: WorkflowSummaryTriggerRow): WorkflowTriggerSummarySourceTriggerV1 {
    const base = { id: trigger.id, enabled: trigger.enabled };
    if (trigger.kind === 'action') {
        return { ...base, ...decodeAutomationActionTriggerConfiguration(trigger) };
    }
    if (trigger.kind === 'schedule') {
        const schedule = projectStoredAutomationSchedule(trigger);
        return {
            ...base,
            kind: 'schedule',
            schedule,
            nextRunAt: trigger.nextRunAt?.getTime() ?? null,
            ...(schedule.kind === 'once' && trigger.remainingOccurrences !== null
                ? { remainingOccurrences: trigger.remainingOccurrences } : {}),
        };
    }
    if (trigger.kind === 'pluginEvent') {
        return {
            ...base,
            kind: 'pluginEvent',
            eventRef: {
                pluginId: requiredSummaryField(trigger.eventPluginId, 'eventPluginId'),
                localId: requiredSummaryField(trigger.eventLocalId, 'eventLocalId'),
            },
            sourceContractVersion: trigger.sourceContractVersion,
            sourceSelectorId: trigger.sourceSelectorId,
        };
    }
    if (trigger.kind === 'sessionLifecycle') {
        return {
            ...base,
            kind: 'sessionLifecycle',
            events: decodeAutomationSessionLifecycleConfiguration(trigger).definition.events,
        };
    }
    if (trigger.kind === 'runLifecycle') {
        return {
            ...base,
            kind: 'runLifecycle',
            condition: decodeAutomationRunLifecycleConfiguration(trigger).condition,
        };
    }
    return {
        ...base,
        kind: trigger.kind === 'ciFailed' ? 'ciFailed' : 'prComment',
        ...(trigger.watchDeadline ? { watch: { nextRunAt: trigger.watchDeadline.nextRunAt?.getTime() ?? null } } : {}),
    };
}

async function readSharedWorkflowTriggerSummariesInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; workflowDefinitionIds: readonly string[];
}>): Promise<WorkflowTriggerSummaryV1[]> {
    const workflowDefinitionIds = [...new Set(input.workflowDefinitionIds)];
    if (workflowDefinitionIds.length === 0) return [];
    const scopes = await resolveWorkflowRunVisibilityScopesInTx(tx, {
        actorAccountId: input.accountId, authentication: input.authentication, sourceArtifactIds: workflowDefinitionIds,
    });
    const teamsBySource = new Map(scopes.map(scope => [scope.sourceArtifactId, new Set(scope.visibleTeamIds)]));
    const otherVisibleIds = await readVisibleWorkflowSummaryIdsInTx(tx, {
        accountId: input.accountId, authentication: input.authentication,
        workflowDefinitionIds: workflowDefinitionIds.filter(id => !teamsBySource.has(id)),
    });
    const visibleIds = [...teamsBySource.keys(), ...otherVisibleIds];
    if (visibleIds.length === 0) return [];
    const candidates = [];
    for (const ids of portableQueryChunks({ values: visibleIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        candidates.push(...await tx.automation.findMany({
            where: {
                accountId: { not: input.accountId }, deletedAt: null,
                scopeSessionId: null, workflowDefinitionId: { in: [...ids] },
            },
            select: {
                id: true, accountId: true, enabled: true, workflowDefinitionId: true, scopeSessionId: true,
                templateCiphertext: true,
                account: { select: { encryptionMode: true, ...ACCOUNT_DISPLAY_PROFILE_SELECT } },
                triggers: {
                    where: { OR: [{ deletedAt: null }, { consentForAutomationId: { not: null } }] },
                    select: automationTriggerWorkflowSummarySelect,
                    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                },
            },
        }));
    }
    const projectedRows = candidates.flatMap(row => {
        const visibleTeamId = readSelectedTeam({ ...row, consentFor: readAutomationDefinitionConsentFor(row.triggers) });
        const visibleToTeam = visibleTeamId !== null && row.workflowDefinitionId !== null
            && teamsBySource.get(row.workflowDefinitionId)?.has(visibleTeamId) === true;
        const activeTriggers = row.triggers.filter(trigger => trigger.deletedAt === null
            && (visibleToTeam || canProjectSharedAutomationTriggerSummary(row, trigger)));
        if (activeTriggers.length === 0) return [];
        const withWatches = projectAutomationPullRequestWatches({
            id: row.id,
            enabled: row.enabled,
            workflowDefinitionId: row.workflowDefinitionId,
            triggers: activeTriggers as WorkflowSummaryTriggerRow[],
        });
        return [{
            id: withWatches.id,
            enabled: withWatches.enabled,
            workflowDefinitionId: withWatches.workflowDefinitionId,
            setUpBy: { accountId: row.accountId, displayName: resolveAccountDisplayLabelV1(row.account) },
            triggers: withWatches.triggers.map(projectWorkflowSummaryTrigger),
        }];
    });
    return [...summarizeWorkflowTriggerRowsV1(projectedRows).values()]
        .map(summary => ({ ...summary, triggers: summary.triggers.map(redactSharedWorkflowTriggerSubject) }));
}

/** Attached triggers follow Artifact access, while schedules follow the selected Team audience. */
export async function readSharedWorkflowTriggerSummaries(input: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; workflowDefinitionIds: readonly string[];
}>): Promise<WorkflowTriggerSummaryV1[]> {
    if (input.workflowDefinitionIds.length === 0) return [];
    return inReadSnapshot(tx => readSharedWorkflowTriggerSummariesInTx(tx, input));
}

/**
 * Compact owned + shared Workflow trigger summaries for one demanded library page
 * in a single read snapshot, without loading private envelopes, assignments,
 * run history, or event/lifecycle status projections.
 */
export async function readWorkflowTriggerSummaries(input: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; workflowDefinitionIds: readonly string[];
}>): Promise<WorkflowTriggerSummaryV1[]> {
    const workflowDefinitionIds = [...new Set(input.workflowDefinitionIds)];
    if (workflowDefinitionIds.length === 0) return [];
    return inReadSnapshot(async tx => {
        const ownedRows = [];
        for (const ids of portableQueryChunks({ values: workflowDefinitionIds, bindingsPerValue: 1, fixedBindings: 4 })) {
            ownedRows.push(...await tx.automation.findMany({
                where: {
                    accountId: input.accountId,
                    deletedAt: null,
                    scopeSessionId: null,
                    workflowDefinitionId: { in: [...ids] },
                    triggers: { none: { consentForAutomationId: { not: null } } },
                },
                select: automationWorkflowSummarySelect,
                orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
            }));
        }
        const sharedSummaries = await readSharedWorkflowTriggerSummariesInTx(tx, {
            accountId: input.accountId, authentication: input.authentication, workflowDefinitionIds,
        });
        const merged = summarizeWorkflowTriggerRowsV1(ownedRows.map(row => {
            const withWatches = projectAutomationPullRequestWatches({
                id: row.id,
                enabled: row.enabled,
                workflowDefinitionId: row.workflowDefinitionId,
                triggers: row.triggers as WorkflowSummaryTriggerRow[],
            });
            return {
                id: withWatches.id,
                enabled: withWatches.enabled,
                workflowDefinitionId: withWatches.workflowDefinitionId,
                triggers: withWatches.triggers.map(projectWorkflowSummaryTrigger),
            };
        }));
        for (const shared of sharedSummaries) {
            const existing = merged.get(shared.workflowDefinitionId);
            if (!existing) {
                merged.set(shared.workflowDefinitionId, shared);
            } else {
                existing.triggers.push(...shared.triggers);
                if (shared.nextRunAt !== null) {
                    existing.nextRunAt = existing.nextRunAt === null
                        ? shared.nextRunAt
                        : Math.min(existing.nextRunAt, shared.nextRunAt);
                }
            }
        }
        return [...merged.values()];
    });
}

export async function readAutomationActionIndex(input: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; selection?: ActionAutomationIndexSelectionV1; actionId?: string;
}>) {
    const selectedScopes = input.selection ? [
        ...[...new Set(input.selection.automationIds)].map(id => ({ id })),
        ...[...new Set(input.selection.workflowDefinitionIds)].map(workflowDefinitionId => ({ workflowDefinitionId })),
    ] : undefined;
    if (selectedScopes?.length === 0) return { v: 1 as const, rows: [] };
    return inReadSnapshot(async tx => {
        const own = { accountId: input.accountId };
        const shared = { accountId: { not: input.accountId }, scopeSessionId: null,
            triggers: { some: { kind: 'action', enabled: true, deletedAt: null, reachesOthers: true,
                subjectKey: { not: null }, subjectKind: { not: 'plugin' } } },
        } satisfies Prisma.AutomationWhereInput;
        // Exact change recovery is already rooted in addressed definitions or Artifacts.
        // A seed has no such roots, so discover the caller's Workflow candidates once with access + revisions.
        const discovered = selectedScopes
            ? null
            : await readWorkflowSummaryArtifactAccessAndRevisionsInTx(tx, { accountId: input.accountId, authentication: input.authentication, discoverCandidates: true });
        const scopes: Prisma.AutomationWhereInput[] = selectedScopes
            ? portableQueryChunks({ values: selectedScopes, bindingsPerValue: 1, fixedBindings: 12 }).map(scope => {
                const ids = scope.flatMap(item => 'id' in item ? [item.id] : []);
                const workflows = scope.flatMap(item => 'workflowDefinitionId' in item ? [item.workflowDefinitionId] : []);
                return { AND: [{ OR: [own, { ...shared, workflowDefinitionId: { not: null } }] }, { OR: [
                    ...(ids.length ? [{ id: { in: ids } }] : []),
                    ...(workflows.length ? [{ workflowDefinitionId: { in: workflows } }] : []),
                ] }] };
            })
            : (() => {
                const sharedChunks = portableQueryChunks({ values: [...discovered!.accessById.keys()], bindingsPerValue: 1, fixedBindings: 14 })
                    .map(ids => ({ ...shared, workflowDefinitionId: { in: [...ids] } }));
                return sharedChunks.length === 0
                    ? [own]
                    : [{ OR: [own, sharedChunks[0]!] }, ...sharedChunks.slice(1)];
            })();
        const candidateMeta = new Map<string, Readonly<{ accountId: string; workflowDefinitionId: string | null }>>();
        for (const scope of scopes) {
            const candidateWhere = { kind: 'action', enabled: true, deletedAt: null,
                ...(input.actionId === undefined ? {} : { actionIdsJson: { contains: JSON.stringify(input.actionId) } }),
                automation: { is: { enabled: true, deletedAt: null, ...scope } } } satisfies Prisma.AutomationTriggerWhereInput;
            const rows = await tx.automationTrigger.findMany({ where: candidateWhere,
                select: { automationId: true, automation: { select: { accountId: true, workflowDefinitionId: true } } },
                distinct: ['automationId'] });
            for (const row of rows) candidateMeta.set(row.automationId, row.automation);
        }
        const sharedIds = [...new Set([...candidateMeta.values()].flatMap(meta => meta.accountId !== input.accountId
            && meta.workflowDefinitionId !== null ? [meta.workflowDefinitionId] : []))];
        const artifactAccess = discovered ?? (sharedIds.length === 0
            ? { accessById: new Map<string, WorkflowSummaryArtifactAccess>(), revisions: new Map<string, number>() }
            : await readWorkflowSummaryArtifactAccessAndRevisionsInTx(tx, { accountId: input.accountId, authentication: input.authentication, artifactIds: sharedIds }));
        // Admit before loading full Automation definitions so unauthorized shared rows are never opened.
        const admittedIds = [...candidateMeta.entries()].flatMap(([automationId, meta]) =>
            meta.accountId === input.accountId || (meta.workflowDefinitionId !== null && artifactAccess.accessById.has(meta.workflowDefinitionId))
                ? [automationId] : []);
        const admitted: AutomationActionIndexDefinition[] = [];
        for (const ids of portableQueryChunks({ values: admittedIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            admitted.push(...await tx.automation.findMany({ where: { id: { in: [...ids] } }, select: automationActionIndexSelect }));
        }
        const revisions = await readAutomationActionWorkflowRevisionsInTx(tx, admitted, artifactAccess.revisions);
        const rows = admitted.flatMap(row => projectAutomationActionIndexRows(row, revisions, row.accountId !== input.accountId));
        const actionId = input.actionId;
        return { v: 1 as const, rows: actionId === undefined ? rows
            : rows.filter(row => 'actionIds' in row && row.actionIds.includes(actionId)) };
    });
}

export type AutomationActorConsentReference = Readonly<{
    automationId: string;
    triggerId: string;
    consentFor: NonNullable<ReturnType<typeof readAutomationDefinitionConsentFor>>;
}>;

/** Selected history retains every actor reference; activation and currentness have separate owners. */
export async function readAutomationActorConsentReferencesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    sourceTriggers: readonly Readonly<{ automationId: string; triggerId: string }>[];
}>): Promise<readonly AutomationActorConsentReference[]> {
    const references = new Map<string, AutomationActorConsentReference>();
    for (const sourceTriggers of portableQueryChunks({ values: input.sourceTriggers,
        bindingsPerValue: 2, fixedBindings: 2 })) {
        const rows = await tx.automationTrigger.findMany({ where: {
            kind: 'action', automation: { is: { accountId: input.accountId } },
            OR: sourceTriggers.map(source => ({ consentForAutomationId: source.automationId,
                consentForTriggerId: source.triggerId })),
        }, select: { id: true, automationId: true, ...automationConsentReferenceSelect } });
        for (const row of rows) {
            const consentFor = readAutomationDefinitionConsentFor([row]);
            if (consentFor) references.set(row.id, { automationId: row.automationId, triggerId: row.id, consentFor });
        }
    }
    return [...references.values()];
}

type PublishedAutomationDefinition = Omit<AutomationActionIndexDefinition, 'triggers'> & Pick<AutomationListItem, 'deploymentEnvironmentId' | 'cloudJobKind'> & Readonly<{
    assignments: readonly Pick<AutomationListItem['assignments'][number], 'machineId' | 'enabled'>[];
    triggers: readonly (AutomationActionIndexDefinition['triggers'][number] & Pick<AutomationTrigger,
        'scheduleKind' | 'remainingOccurrences' | 'observationTransport' | 'watcherMachineId' | 'watcherMachineInstallationId'>)[];
}>;

function retireRemovedHomeMonitorNoticesAfterCommit(tx: Tx, { previous, current }: AutomationMutationPublication) {
    if (!previous || previous.deletedAt) return;
    const wasOnHome = previous.triggers.filter(isConfiguredHomeMonitor);
    if (wasOnHome.length === 0) return;
    const stillOnHome = new Map((current?.deletedAt ? [] : current?.triggers ?? [])
        .filter(isConfiguredHomeMonitor)
        .map(trigger => [trigger.id, trigger.definitionEnvelope]));
    for (const trigger of wasOnHome) {
        const next = stillOnHome.get(trigger.id);
        if (next === trigger.definitionEnvelope) continue;
        const noticeId = readStoredHomeMonitor(trigger.definitionEnvelope)?.openNoticeId;
        if (noticeId && readStoredHomeMonitor(next)?.openNoticeId !== noticeId) {
            afterTx(tx, () => {
                void removeHomeMonitorNotice(previous.accountId, noticeId);
            });
        }
    }
}

function readScheduleResidencyMachines(definition: PublishedAutomationDefinition | null): ReadonlySet<string> {
    if (!definition?.enabled || definition.deletedAt || !definition.triggers.some(isRunnableAutomationSchedule)) return new Set();
    return new Set(definition.assignments.flatMap(assignment => assignment.enabled ? [assignment.machineId] : []));
}

export type AutomationMutationPublication = Readonly<{
    previous: (PublishedAutomationDefinition & Partial<Pick<AutomationListItem, 'templateCiphertext'>>) | null;
    current: PublishedAutomationDefinition | null;
}>;

export type AutomationMutationPublicationEntry = AutomationMutationPublication & Readonly<{
    ownerCursor: AccountChangePublication;
}>;

/** Batched canonical owner for multi-Automation publication (1 revision read + 1 audience read + 1 shared projection batch). */
export async function publishAutomationMutationsBatchInTx(
    tx: Tx,
    inputs: readonly AutomationMutationPublicationEntry[],
): Promise<void> {
    const active = inputs.flatMap(input => {
        const definition = input.current ?? input.previous;
        return definition ? [{ input, definition }] : [];
    });
    if (active.length === 0) return;

    const allDefinitions = active.flatMap(({ input }) =>
        [input.previous, input.current].filter((row): row is PublishedAutomationDefinition => row !== null),
    );
    const revisions = await readAutomationActionWorkflowRevisionsInTx(tx, allDefinitions);

    type SharedPending = Readonly<{
        definition: PublishedAutomationDefinition;
        newShared: ReturnType<typeof projectAutomationActionIndexRows>;
        oldWorkflowId: string | null;
        newWorkflowId: string | null;
    }>;
    const sharedPending: SharedPending[] = [];
    const workflowIdsToResolve = new Set<string>();
    const residencyChanges: AutomationAssignmentResidencyTarget[] = [];
    const changedPlanAccountIds = new Set<string>();
    // An edit can change the target that decides whether the check is included in a Machine's enrollment.
    const configuredChecks = (item: PublishedAutomationDefinition | null) => new Map(
        (item?.deletedAt ? [] : item?.triggers ?? []).filter(isConfiguredHomeMonitor).map(trigger => [trigger.id, trigger.revision]),
    );

    for (const { input, definition } of active) {
        retireRemovedHomeMonitorNoticesAfterCommit(tx, input);
        if (!changedPlanAccountIds.has(definition.accountId)
            && !isDeepStrictEqual(configuredChecks(input.previous), configuredChecks(input.current))) {
            changedPlanAccountIds.add(definition.accountId);
        }
        const previousSources = readAssignedAutomationSourceTargets(input.previous);
        const currentSources = readAssignedAutomationSourceTargets(input.current);
        for (const [target, machineId] of previousSources) {
            if (!currentSources.has(target)) residencyChanges.push(machineId);
        }
        for (const [target, machineId] of currentSources) {
            if (!previousSources.has(target)) residencyChanges.push(machineId);
        }
        const previousSchedules = readScheduleResidencyMachines(input.previous);
        const currentSchedules = readScheduleResidencyMachines(input.current);
        for (const machineId of previousSchedules) {
            if (!currentSchedules.has(machineId)) residencyChanges.push({ machineId, excludingAccountId: definition.accountId });
        }
        for (const machineId of currentSchedules) {
            if (!previousSchedules.has(machineId)) residencyChanges.push({ machineId, excludingAccountId: definition.accountId });
        }
        const oldOwn = input.previous ? projectAutomationActionIndexRows(input.previous, revisions) : [];
        const newOwn = input.current ? projectAutomationActionIndexRows(input.current, revisions) : [];
        const currentDefinition = input.current;
        if (currentDefinition && currentDefinition.deletedAt == null) {
            afterTx(tx, () => emitAutomationUpsert({ accountId: definition.accountId, automation: currentDefinition,
                cursor: input.ownerCursor.resolveCursor(),
                ...(!isDeepStrictEqual(oldOwn, newOwn)
                    ? { actionIndex: { automationId: definition.id, rows: newOwn } } : {}),
            }));
        }
        const oldShared = input.previous ? projectAutomationActionIndexRows(input.previous, revisions, true) : [];
        const newShared = input.current ? projectAutomationActionIndexRows(input.current, revisions, true) : [];
        if (isDeepStrictEqual(oldShared, newShared)) continue;
        const oldWorkflowId = oldShared.length ? input.previous?.workflowDefinitionId ?? null : null;
        const newWorkflowId = newShared.length ? input.current?.workflowDefinitionId ?? null : null;
        if (!oldWorkflowId && !newWorkflowId) continue;
        if (oldWorkflowId) workflowIdsToResolve.add(oldWorkflowId);
        if (newWorkflowId) workflowIdsToResolve.add(newWorkflowId);
        sharedPending.push({ definition, newShared, oldWorkflowId, newWorkflowId });
    }
    await publishAutomationAssignmentResidencyChangesInTx(tx, residencyChanges);
    await markAccountsChangedForPlanInTx(tx, [...changedPlanAccountIds]);
    if (sharedPending.length === 0) return;

    const audiencesByWorkflowId = await resolveArtifactAudiencesInTx(tx, [...workflowIdsToResolve]);
    const recipientsByWorkflowId = new Map<string, Set<string>>();
    const pendingEmits: Array<Readonly<{
        definition: PublishedAutomationDefinition;
        changes: readonly Readonly<{ accountId: string; workflowIds: string[]; rows: ReturnType<typeof projectAutomationActionIndexRows> }>[];
    }>> = [];
    for (const entry of sharedPending) {
        const workflowIdsByRecipient = new Map<string, Set<string>>();
        for (const workflowId of new Set([entry.oldWorkflowId, entry.newWorkflowId])) {
            if (!workflowId) continue;
            const recipients = recipientsByWorkflowId.get(workflowId) ?? new Set<string>();
            for (const accountId of audiencesByWorkflowId.get(workflowId) ?? []) {
                if (accountId === entry.definition.accountId) continue;
                recipients.add(accountId);
                const workflowIds = workflowIdsByRecipient.get(accountId) ?? new Set<string>();
                workflowIds.add(workflowId);
                workflowIdsByRecipient.set(accountId, workflowIds);
            }
            if (recipients.size) recipientsByWorkflowId.set(workflowId, recipients);
        }
        pendingEmits.push({ definition: entry.definition, changes: [...workflowIdsByRecipient].map(([accountId, ids]) => ({
            accountId, workflowIds: [...ids].sort(),
            rows: entry.newWorkflowId && ids.has(entry.newWorkflowId) ? entry.newShared : [],
        })) });
    }
    if (recipientsByWorkflowId.size === 0) return;

    const sortedRecipientsByWorkflowId = new Map(
        [...recipientsByWorkflowId.entries()].map(([workflowId, accountIds]) => [workflowId, [...accountIds].sort()] as const),
    );
    const allPublications = await markAccountProjectionChanges(tx, 'artifact', sortedRecipientsByWorkflowId);
    const pubsByAccount = new Map<string, AccountChangePublication[]>();
    for (const pub of allPublications) {
        const list = pubsByAccount.get(pub.accountId);
        if (list) list.push(pub);
        else pubsByAccount.set(pub.accountId, [pub]);
    }
    const cursorIndexByAccount = new Map<string, number>();
    const cursorByWorkflowAndAccount = new Map<string, Map<string, AccountChangePublication>>();
    for (const workflowId of [...sortedRecipientsByWorkflowId.keys()].sort()) {
        const perAccount = new Map<string, AccountChangePublication>();
        for (const accountId of sortedRecipientsByWorkflowId.get(workflowId)!) {
            const idx = cursorIndexByAccount.get(accountId) ?? 0;
            cursorIndexByAccount.set(accountId, idx + 1);
            perAccount.set(accountId, pubsByAccount.get(accountId)![idx]!);
        }
        cursorByWorkflowAndAccount.set(workflowId, perAccount);
    }
    for (const emit of pendingEmits) {
        for (const change of emit.changes) {
            const cursor = cursorByWorkflowAndAccount.get(change.workflowIds.at(-1)!)!.get(change.accountId)!;
            afterTx(tx, () => emitAutomationUpsert({ accountId: change.accountId, automation: emit.definition,
                cursor: cursor.resolveCursor(), actionIndex: { automationId: emit.definition.id, rows: change.rows } }));
        }
    }
}

/** Routing changes carry complete replacements; ordinary editor changes retain their upsert. */
export async function publishAutomationMutationInTx(tx: Tx, input: AutomationMutationPublicationEntry): Promise<void> {
    await publishAutomationMutationsBatchInTx(tx, [input]);
}
