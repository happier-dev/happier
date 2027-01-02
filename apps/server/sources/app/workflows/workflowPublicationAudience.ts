import { isAutomationComposerPurposeV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { selectsLifecycleEvent, readAutomationSessionLifecycleCandidatesInTx, readNewbornAutomationSessionLifecycleCandidatesInTx, type SessionLifecycleCandidateRow } from '@/app/automations/automationSessionLifecycleSubjects';
import { AUTOMATION_RUN_TERMINAL_STATES } from "@/app/automations/automationTypes";
import type { Prisma } from "@prisma/client";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import type { WorkflowRunConsentForV1 } from '@happier-dev/protocol/workflows';
import { readAutomationComputerChoiceAccountIdsInTx } from '@/app/automations/automationPresetPoolSelection';
import { getSessionReviewProjectionIdForRun, sessionLifecycleEventInvalidatesReview } from "@/app/automations/sessionReviewProjectionInvalidation";
import { decodeAutomationSessionLifecycleConfiguration } from "@/app/automations/automationSessionLifecycleConfigurationCodec";
import { automationRunCauseSelect } from "@/app/automations/automationPersistenceSelect";
import { isAutomationCauseRow, retainedV2OriginKindForRun } from "@/app/automations/automationRunCauseCodec";
import { resolveAutomationPendingInputSessionIdsBatchTx, type AutomationPendingInputSessionTargetRequest } from "@/app/automations/automationRunSessionTarget";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { scheduledManagedCreationRunWhere } from '@/app/machines/managed/managedCreationBirth';
import { resolveCurrentMachinesRecipientAccountIdsInTx } from '@/app/machines/machineAccess';
import { readManagedWakePublicationAccountIdsInTx } from "@/app/machines/managed/managedWake";
import { resolveArtifactAudiencesInTx } from '@/app/artifacts/artifactAccessService';
import type { AutomationDefinitionCreateRequest } from '@happier-dev/protocol/automations/automationApiV3';
import type { SessionInitialTriggerAdmissionV1 } from '@happier-dev/protocol/sessions/creation/sessionInitialTriggerAdmissionV1';
import {
    resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx,
    resolveWorkflowRunAdmissionRecipientAccountIdsInTx,
    resolveWorkflowRunAdmissionVisibilityInTx,
} from "./workflowRunAccess";

const preloadedWorkflowPublicationRunSelect = {
    ...automationRunCauseSelect,
    id: true,
    accountId: true,
    automationId: true,
    state: true,
    originSessionId: true,
    producedSessionId: true,
    workflowCustodyState: true,
    sourceArtifactId: true,
    visibleTeamId: true,
} satisfies Prisma.AutomationRunSelect;

export type PreloadedWorkflowPublicationRun = Prisma.AutomationRunGetPayload<{
    select: typeof preloadedWorkflowPublicationRunSelect;
}>;

export interface WorkflowPublicationScope {
    accountId: string;
    /** Publication recipients of a composed owner outside the Workflow graph. */
    additionalAccountIds?: readonly string[];
    /** Composed list projection, admitted with the Workflow's complete publication cohort. */
    discussionId?: string;
    runIds?: readonly string[];
    /** Scalar Run facts already discovered in this transaction before lock acquisition. */
    preloadedRuns?: readonly PreloadedWorkflowPublicationRun[];
    /** Multiple filters are OR-equivalent portable query batches. */
    runWhere?: Prisma.AutomationRunWhereInput | Prisma.AutomationRunWhereInput[];
    automationIds?: readonly string[];
    /** Prospective structural facts must be admitted before a definition reseal. */
    automationDefinitionWrite?: Readonly<Pick<AutomationDefinitionCreateRequest, 'workflowDefinitionId' | 'scopeSessionId' | 'executionRecipe'> & {
        id: string; accountId: string;
    }>;
    automationWhere?: Prisma.AutomationWhereInput;
    triggerIds?: readonly string[];
    sourceTriggerWhere?: Prisma.AutomationTriggerWhereInput;
    sessionIds?: readonly string[];
    machineIds?: readonly string[];
    /** Computers that a requested trigger wants to watch its source. */
    watcherMachineIds?: readonly string[];
    /** Include computers that watch a source of these Automations now (default: definition writers). */
    includeSourceWatchers?: boolean;
    /** Succeeding a scheduled composer Run also deletes its saved item. */
    includeScheduledComposerCompletion?: true;
    /** This write can admit Runs, which wakes the owner of the computer that takes or starts them. */
    admitsRuns?: boolean;
    machineTargets?: readonly Readonly<{ accountId: string; machineId: string }>[];
    admission?: Readonly<{
        runId?: string;
        sourceArtifactId: string | null;
        consentFor?: WorkflowRunConsentForV1 | null;
        visibleTeamId?: string | null;
        authentication?: TeamOperationAuthenticationContext;
        artifactAuthentication?: SessionAccessAuthentication;
    }>;
    /** Include runLifecycle watchers & automation audience (default: true). `'if_terminal'` includes them only if a fetched Run is terminal; `'if_schedule_cause'` includes only schedule-caused Automation summary audiences. */
    includeWatchers?: boolean | 'if_terminal' | 'if_schedule_cause';
    /** Include sessionFollowEdge destinations (default: true). `'if_terminal'` includes them only if a fetched Run is terminal. */
    includeFollowDestinations?: boolean | 'if_terminal';
    /** Include managed-wake publication accounts (default: true). `'if_terminal'` includes them only if a fetched Run is terminal. */
    includeManagedWakes?: boolean | 'if_terminal';
    /** Include legacy existingSession/newSession pending-input target Sessions (default: true). Only cancellation clears pending inputs. */
    includeLegacyPendingInputSessions?: boolean;
    /** Include shared Workflow Run recipient accounts (default: true). Owner-only mutations can omit this. */
    includeWorkflowRunRecipients?: boolean;
}

export interface WorkflowPublicationAudience {
    accountIds: string[];
    sessionIds: string[];
}

/** The queued scoped Runs which admission can replace keep their frozen recipients. */
export function queuedScopedWorkflowRunsPublicationWhere(accountId: string, triggerIds: readonly string[]): Prisma.AutomationRunWhereInput[] {
    return portableQueryChunks({ values: [...new Set(triggerIds)].sort(), bindingsPerValue: 1, fixedBindings: 3 })
        .map(ids => ({
            accountId, triggerId: { in: [...ids] }, state: 'queued',
            automation: { scopeSessionId: { not: null } },
        }));
}

async function readAutomationPublicationAudienceInTx(tx: Tx, automationIds: readonly string[],
    definitionWrites: readonly Pick<AutomationDefinitionCreateRequest, 'workflowDefinitionId'>[] = [],
    options?: Readonly<{ includeMachineTargets?: boolean }>): Promise<WorkflowPublicationAudience & {
        machineTargets: { accountId: string; machineId: string }[];
        composerAutomationIds: string[];
    }> {
    if (automationIds.length === 0 && definitionWrites.length === 0) {
        return { accountIds: [], sessionIds: [], machineTargets: [], composerAutomationIds: [] };
    }
    const includeMachineTargets = options?.includeMachineTargets ?? true;
    const automations: { id: string; accountId: string; workflowDefinitionId: string | null;
        scopeSessionId: string | null; assignments?: { machineId: string;
            machine?: { accountId: string; managedResource: { id: string } | null } | null }[] }[] = [];
    // The enabled-assignment predicate and portable Prisma offset share the ID budget.
    for (const ids of portableQueryChunks({ values: [...new Set(automationIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.automation.findMany({ where: { id: { in: [...ids] } }, select: {
            id: true, accountId: true, workflowDefinitionId: true, scopeSessionId: true,
            ...(includeMachineTargets ? { assignments: { where: { enabled: true }, select: {
                machineId: true,
                machine: { select: { accountId: true, managedResource: { select: { id: true } } } },
            } } } : {}),
        } });
        automations.push(...rows);
    }
    const sessionIds = [...new Set(automations.flatMap(automation => automation.scopeSessionId ? [automation.scopeSessionId] : []))].sort();
    const machineAccountIds: string[] = [];
    const machineTargets: { accountId: string; machineId: string }[] = [];
    if (includeMachineTargets) {
        for (const automation of automations) {
            for (const assignment of automation.assignments ?? []) {
                if (assignment.machine) {
                    machineAccountIds.push(assignment.machine.accountId);
                    if (assignment.machine.managedResource !== null) {
                        machineTargets.push({ accountId: automation.accountId, machineId: assignment.machineId });
                    }
                } else {
                    machineTargets.push({ accountId: automation.accountId, machineId: assignment.machineId });
                }
            }
        }
    }
    // Use the Action-index publisher's Artifact audience owner, not the narrower
    // selected-Team schedule audience. Replacements clear the old readers too.
    const workflowIds = [...new Set([...automations, ...definitionWrites].flatMap(({ workflowDefinitionId }) =>
        workflowDefinitionId && !isAutomationComposerPurposeV1(workflowDefinitionId) ? [workflowDefinitionId] : []))];
    const artifactAccounts = workflowIds.length === 0
        ? []
        : [...(await resolveArtifactAudiencesInTx(tx, workflowIds)).values()].flat();
    return { accountIds: [...new Set([...automations.map(automation => automation.accountId), ...machineAccountIds, ...artifactAccounts])].sort(),
        sessionIds, machineTargets,
        composerAutomationIds: automations.filter(automation => isAutomationComposerPurposeV1(automation.workflowDefinitionId))
            .map(automation => automation.id) };
}

/** Session fact writers collect lifecycle admission's review/wake audience before locking their source. */
export async function getSessionLifecycleAutomationPublicationAudienceInTx(tx: Tx, sourceSessionIds: readonly string[]): Promise<WorkflowPublicationAudience & {
    hasAdmissionCandidates: boolean;
}> {
    if (sourceSessionIds.length === 0) return { accountIds: [], sessionIds: [], hasAdmissionCandidates: false };
    const readSourceChunk = (ids: readonly string[]) => tx.session.findMany({ where: { id: { in: [...ids] } },
        select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true },
    });
    const sources: Awaited<ReturnType<typeof readSourceChunk>> = [];
    for (const ids of portableQueryChunks({ values: [...new Set(sourceSessionIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        sources.push(...await readSourceChunk(ids));
    }
    const candidates = await readAutomationSessionLifecycleCandidatesInTx(tx, sources);
    const admissions = selectLifecycleAdmissionCandidates(candidates);
    const reviewSessionIds = admissions.flatMap(({ source, rows }) => rows.some(row =>
        decodeAutomationSessionLifecycleConfiguration(row).definition.events.some(sessionLifecycleEventInvalidatesReview))
        ? [source.sessionId] : []);
    const audience = await readLifecyclePublicationAudienceInTx(tx, admissions, reviewSessionIds);
    return { ...audience, sessionIds: [...new Set([...sources.map(source => source.id), ...audience.sessionIds])].sort() };
}

/** Birth consumes the same lifecycle candidate and publication owners before its first Account lock. */
export async function getNewbornSessionLifecycleAutomationPublicationAudienceInTx(
    tx: Tx,
    input: Parameters<typeof readNewbornAutomationSessionLifecycleCandidatesInTx>[1],
    definitions: readonly SessionInitialTriggerAdmissionV1[] = [],
): Promise<WorkflowPublicationAudience & { hasAdmissionCandidates: boolean }> {
    const rows = await readNewbornAutomationSessionLifecycleCandidatesInTx(tx, input);
    const admissions = selectLifecycleAdmissionCandidates([{ source: { ownerAccountId: input.accountId },
        rows: rows.filter(row => selectsLifecycleEvent(row, "sessionStarted")) }]);
    return readLifecyclePublicationAudienceInTx(tx, admissions, [], { accountId: input.accountId, definitions });
}

type LifecycleAdmissionCandidates<T extends Readonly<{ ownerAccountId: string }> = Readonly<{ ownerAccountId: string }>> = Readonly<{
    source: T; rows: readonly SessionLifecycleCandidateRow[];
}>;

function selectLifecycleAdmissionCandidates<T extends Readonly<{ ownerAccountId: string }>>(
    candidates: readonly LifecycleAdmissionCandidates<T>[],
) {
    return candidates.map(({ source, rows }) => ({
        source, rows: rows.filter(row => row.automation.accountId === source.ownerAccountId && row.enabled && row.automation.enabled),
    }));
}

async function readLifecyclePublicationAudienceInTx(tx: Tx, candidates: readonly LifecycleAdmissionCandidates[],
    reviewSessionIds: readonly string[],
    newborn?: Readonly<{ accountId: string; definitions: readonly SessionInitialTriggerAdmissionV1[] }>,
): Promise<WorkflowPublicationAudience & { hasAdmissionCandidates: boolean }> {
    const automationIds = new Set<string>();
    const scopedTriggerIdsByAccount = new Map<string, Set<string>>();
    for (const { source, rows } of candidates) {
        for (const row of rows) {
            automationIds.add(row.automationId);
            if (row.automation.scopeSessionId === null) continue;
            const triggerIds = scopedTriggerIdsByAccount.get(source.ownerAccountId) ?? new Set<string>();
            triggerIds.add(row.id);
            scopedTriggerIdsByAccount.set(source.ownerAccountId, triggerIds);
        }
    }
    const definitions = newborn?.definitions ?? [];
    const accountId = newborn?.accountId ?? candidates.find(({ rows }) => rows.length > 0)?.source.ownerAccountId;
    if (accountId === undefined || (automationIds.size === 0 && definitions.length === 0)) {
        return { accountIds: [], sessionIds: [], hasAdmissionCandidates: false };
    }
    const { accountIds, sessionIds } = await getWorkflowPublicationAudienceInTx(tx, {
        accountId, automationIds: [...automationIds], sessionIds: reviewSessionIds, admitsRuns: true,
        runWhere: [...scopedTriggerIdsByAccount].flatMap(([ownerId, triggerIds]) => queuedScopedWorkflowRunsPublicationWhere(ownerId, [...triggerIds])),
        machineTargets: definitions.flatMap(definition =>
            (definition.assignments ?? []).map(({ machineId }) => ({ accountId, machineId }))),
    }, definitions);
    return { accountIds, sessionIds, hasAdmissionCandidates: automationIds.size > 0 };
}

/** Pure census of the immediate source, watcher, review and managed-wake composition; never acquires locks. */
export async function getWorkflowPublicationAudienceInTx(tx: Tx, scope: WorkflowPublicationScope,
    initialSessionDefinitions: readonly SessionInitialTriggerAdmissionV1[] = [],
): Promise<WorkflowPublicationAudience & Readonly<{
    runIds: readonly string[];
    /** This write can start a Run that waits for one of these Runs. */
    hasLifecycleAdmissionCandidates: boolean;
    includedWatchers?: boolean;
    includedFollowDestinations?: boolean;
    includedManagedWakes?: boolean;
    includedLegacyPendingInputSessions?: boolean;
    includedWorkflowRunRecipients?: boolean;
    runRecipientsByAuthority?: ReadonlyMap<string, readonly string[]>;
}>> {
    const automationIds = new Set(scope.automationIds ?? []);
    if (scope.automationWhere) {
        const selectedAutomations = await tx.automation.findMany({
            where: { accountId: scope.accountId, AND: [scope.automationWhere] },
            select: { id: true },
        });
        for (const automation of selectedAutomations) automationIds.add(automation.id);
    }
    if (scope.triggerIds?.length) {
        for (const ids of portableQueryChunks({ values: [...new Set(scope.triggerIds)], bindingsPerValue: 1, fixedBindings: 3 })) {
            const selectedAutomations = await tx.automation.findMany({
                where: { accountId: scope.accountId, triggers: { some: { id: { in: [...ids] } } } },
                select: { id: true },
            });
            for (const automation of selectedAutomations) automationIds.add(automation.id);
        }
    }
    // Definition writers validate lifecycle sources while holding the same
    // source locks as settlement, before locking the target Automation.
    const sourceTriggers = scope.sourceTriggerWhere ? await tx.automationTrigger.findMany({ where: {
        AND: [scope.sourceTriggerWhere], kind: { in: ["runLifecycle", "sessionLifecycle"] }, deletedAt: null,
    }, select: { sourceRunId: true, sourceRunMachineId: true, sourceSessionId: true } }) : [];
    const runIds = [...new Set([...(scope.runIds ?? []), ...sourceTriggers.flatMap(trigger =>
        trigger.sourceRunId && trigger.sourceRunMachineId === null ? [trigger.sourceRunId] : [])])];
    const shouldIncludeLegacyPendingInputSessions = scope.includeLegacyPendingInputSessions ?? true;
    const shouldIncludeWorkflowRunRecipients = scope.includeWorkflowRunRecipients ?? true;
    const mayIncludeManagedWakes = scope.includeManagedWakes !== false;
    const preloadedRunById = !shouldIncludeLegacyPendingInputSessions && !mayIncludeManagedWakes && scope.preloadedRuns?.length
        ? new Map(scope.preloadedRuns
            .filter(run => typeof run.id === 'string' && typeof run.accountId === 'string' && 'workflowCustodyState' in run)
            .map(run => [run.id, run] as const))
        : undefined;
    const runIdsToQuery = preloadedRunById ? runIds.filter(id => !preloadedRunById.has(id)) : runIds;
    const runFilters: Prisma.AutomationRunWhereInput[] = portableQueryChunks({
        values: runIdsToQuery, bindingsPerValue: 1, fixedBindings: 2,
    }).map(ids => ({ id: { in: [...ids] } }));
    if (scope.runWhere) runFilters.push(...(Array.isArray(scope.runWhere) ? scope.runWhere : [scope.runWhere]));
    const runSelect = { ...preloadedWorkflowPublicationRunSelect,
        ...(shouldIncludeLegacyPendingInputSessions ? { account: { select: { encryptionMode: true } } } : {}),
        ...(mayIncludeManagedWakes ? { assignments: { select: { machineId: true } }, managedCreationId: true } : {}) } satisfies Prisma.AutomationRunSelect;
    const readRunsChunk = (where: Prisma.AutomationRunWhereInput) => tx.automationRun.findMany({
        where, select: runSelect,
    });
    const runsById = new Map<string, Awaited<ReturnType<typeof readRunsChunk>>[number] | PreloadedWorkflowPublicationRun>();
    if (preloadedRunById) {
        for (const id of runIds) {
            const preloaded = preloadedRunById.get(id);
            if (preloaded) runsById.set(id, preloaded);
        }
    }
    for (const where of runFilters) {
        for (const run of await readRunsChunk(where)) runsById.set(run.id, run);
    }
    const runs = [...runsById.values()];
    const hasTerminalRun = runs.some(run => AUTOMATION_RUN_TERMINAL_STATES.some(state => state === run.state));
    const watcherMode = scope.includeWatchers === undefined || scope.includeWatchers === true
        ? 'full'
        : scope.includeWatchers === false
            ? 'none'
            : scope.includeWatchers === 'if_terminal'
                ? (hasTerminalRun ? 'full' : 'none')
                : 'schedule_only';
    const shouldIncludeWatchers = watcherMode === 'full';
    const shouldIncludeFollowDestinations = scope.includeFollowDestinations === undefined
        ? true
        : scope.includeFollowDestinations === 'if_terminal'
            ? hasTerminalRun
            : scope.includeFollowDestinations;
    const shouldIncludeManagedWakes = scope.includeManagedWakes === undefined
        ? true
        : scope.includeManagedWakes === 'if_terminal'
            ? hasTerminalRun
            : scope.includeManagedWakes;

    let hasLifecycleAdmissionCandidates = false;
    if (watcherMode === 'full') {
        for (const run of runs) if (run.automationId) automationIds.add(run.automationId);
        const custodyRunIds = runs.filter(run => run.workflowCustodyState !== null).map(run => run.id);
        for (const ids of portableQueryChunks({
            values: custodyRunIds, bindingsPerValue: 1, fixedBindings: 7,
        })) {
            const watchers = await tx.automationTrigger.findMany({ where: {
                kind: "runLifecycle", sourceRunId: { in: [...ids] }, sourceRunMachineId: null,
                enabled: true, deletedAt: null, remainingOccurrences: 1, automation: { enabled: true, deletedAt: null },
            }, distinct: ["automationId"], select: { automationId: true } });
            for (const watcher of watchers) automationIds.add(watcher.automationId);
            hasLifecycleAdmissionCandidates ||= watchers.length > 0;
        }
    } else if (watcherMode === 'schedule_only') {
        for (const run of runs) {
            if (run.automationId && run.causeTriggerKind === 'schedule') automationIds.add(run.automationId);
        }
    }
    const definitionWrites = scope.automationDefinitionWrite
        ? [...initialSessionDefinitions, scope.automationDefinitionWrite] : initialSessionDefinitions;
    const automationAudience = await readAutomationPublicationAudienceInTx(tx, [...automationIds], definitionWrites, {
        includeMachineTargets: shouldIncludeManagedWakes,
    });
    if (scope.includeScheduledComposerCompletion && automationAudience.composerAutomationIds.length > 0) {
        const composerIds = automationAudience.composerAutomationIds;
        // Discover the deletion audience before taking any Account, Session, or Run locks.
        return await getWorkflowPublicationAudienceInTx(tx, {
            ...scope,
            includeScheduledComposerCompletion: undefined,
            automationIds: [...automationIds],
            includeSourceWatchers: true,
            includeWatchers: true,
            includeFollowDestinations: true,
            includeManagedWakes: true,
            includeLegacyPendingInputSessions: true,
            includeWorkflowRunRecipients: true,
            runWhere: composerIds.map(automationId => ({ accountId: scope.accountId, automationId })),
        }, initialSessionDefinitions);
    }
    const computerAccounts = scope.admitsRuns || hasLifecycleAdmissionCandidates
        ? await readAutomationComputerChoiceAccountIdsInTx(tx, { automationIds: [...automationIds],
            recipes: definitionWrites.flatMap(({ executionRecipe }) => executionRecipe ? [executionRecipe] : []) })
        : [];
    const watcherMachineIds = new Set(scope.watcherMachineIds ?? []);
    if (scope.includeSourceWatchers ?? (scope.sourceTriggerWhere !== undefined || scope.automationWhere !== undefined)) {
        for (const ids of portableQueryChunks({ values: [...automationIds], bindingsPerValue: 1, fixedBindings: 2 })) {
            for (const { watcherMachineId } of await tx.automationTrigger.findMany({ where: {
                automationId: { in: [...ids] }, watcherMachineId: { not: null }, deletedAt: null,
            }, select: { watcherMachineId: true } })) if (watcherMachineId) watcherMachineIds.add(watcherMachineId);
        }
    }
    const watcherAccounts: string[] = [];
    for (const ids of portableQueryChunks({ values: [...watcherMachineIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const { accountId } of await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: { accountId: true } })) watcherAccounts.push(accountId);
    }
    const followDestinations: { destinationSessionId: string }[] = [];
    const followAccounts: { accountId: string }[] = [];
    if (shouldIncludeFollowDestinations) {
        const fetchedRunIds = runs.map(run => run.id);
        for (const ids of portableQueryChunks({ values: fetchedRunIds, bindingsPerValue: 1, fixedBindings: 4 })) {
            followDestinations.push(...await tx.sessionFollowEdge.findMany({ where: {
                sourceWorkflowRunId: { in: [...ids] }, relation: 'follower',
            }, select: { destinationSessionId: true } }));
        }
        for (const ids of portableQueryChunks({ values: fetchedRunIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            followAccounts.push(...await tx.accountSessionFollow.findMany({ where: {
                sourceWorkflowRunId: { in: [...ids] },
            }, select: { accountId: true } }));
        }
    }
    const pendingTargetSessionIds: string[] = [];
    // Only legacy non-Workflow Automation runs carry an executionInputEnvelope
    // targeting an existingSession/newSession; Workflow V2 runs store large
    // definition envelopes here and never resolve legacy pending input targets.
    const legacyPendingInputRuns = shouldIncludeLegacyPendingInputSessions
        ? runs.flatMap(run => run.workflowCustodyState === null && isAutomationCauseRow(run) ? [run] : [])
        : [];
    if (legacyPendingInputRuns.length > 0) {
        const envelopeByRunId = new Map<string, string | null>();
        for (const ids of portableQueryChunks({ values: legacyPendingInputRuns.map(run => run.id), bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.automationRun.findMany({
                where: { id: { in: [...ids] } },
                select: { id: true, executionInputEnvelope: true },
            });
            for (const row of rows) envelopeByRunId.set(row.id, row.executionInputEnvelope);
        }
        const targetRequests: AutomationPendingInputSessionTargetRequest[] = [];
        for (const run of legacyPendingInputRuns) {
            // This is a pure candidate census, not mode admission. The complete
            // Account/Session cohort is fenced and reread by the caller afterward.
            const accountRow = 'account' in run ? (run as { account?: { encryptionMode: string | null } }).account : undefined;
            if (!accountRow) continue;
            const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(accountRow);
            if (mode.status !== "ready") continue;
            targetRequests.push({
                accountId: run.accountId,
                automationId: run.automationId,
                runId: run.id,
                executionInputEnvelope: envelopeByRunId.get(run.id) ?? null,
                accountEncryptionMode: mode.mode,
                retainedV2OriginKind: retainedV2OriginKindForRun(run),
            });
        }
        const resolvedSessionIds = await resolveAutomationPendingInputSessionIdsBatchTx(tx, targetRequests);
        for (const sessionId of resolvedSessionIds.values()) {
            pendingTargetSessionIds.push(sessionId);
        }
    }
    const sessionIds = [...new Set([...(scope.sessionIds ?? []), ...automationAudience.sessionIds,
        ...sourceTriggers.flatMap(trigger => trigger.sourceSessionId ? [trigger.sourceSessionId] : []),
        ...pendingTargetSessionIds,
        ...runs.flatMap(run => {
            const sourceSessionId = getSessionReviewProjectionIdForRun(run);
            return sourceSessionId === null ? [] : [sourceSessionId];
        }),
        ...followDestinations.map(edge => edge.destinationSessionId),
        ...runs.flatMap(run => [run.originSessionId, run.producedSessionId].filter((id): id is string => id !== null)),
    ])].sort();
    const accountIds = new Set([scope.accountId, ...runs.map(run => run.accountId), ...automationAudience.accountIds,
        ...computerAccounts, ...watcherAccounts,
        ...followAccounts.map(follow => follow.accountId),
        ...scope.additionalAccountIds ?? []]);
    // Each census rereads live authority. Runs with the same frozen authority
    // inputs share that decision only within this capture, recheck or precommit.
    const runRecipientsByAuthority = new Map<string, readonly string[]>();
    if (shouldIncludeWorkflowRunRecipients) {
        const pendingAuthorities: Array<Readonly<{
            authority: string;
            run: Readonly<{ accountId: string; sourceArtifactId: string | null; visibleTeamId: string | null }>;
        }>> = [];
        const seenAuthorities = new Set<string>();
        for (const run of runs) {
            if (run.workflowCustodyState === null) continue;
            const authority = JSON.stringify([run.accountId, run.sourceArtifactId, run.visibleTeamId]);
            if (seenAuthorities.has(authority)) continue;
            seenAuthorities.add(authority);
            pendingAuthorities.push({ authority, run });
        }
        if (pendingAuthorities.length === 1) {
            const single = pendingAuthorities[0]!;
            const recipients = await resolveWorkflowRunAdmissionRecipientAccountIdsInTx(tx, single.run);
            runRecipientsByAuthority.set(single.authority, recipients);
            for (const accountId of recipients) accountIds.add(accountId);
        } else if (pendingAuthorities.length > 1) {
            const batched = await resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx(
                tx,
                pendingAuthorities.map(entry => entry.run),
            );
            for (let i = 0; i < pendingAuthorities.length; i += 1) {
                const recipients = batched[i]!;
                runRecipientsByAuthority.set(pendingAuthorities[i]!.authority, recipients);
                for (const accountId of recipients) accountIds.add(accountId);
            }
        }
    }
    const rejoining = scope.admission?.runId !== undefined
        && runsById.get(scope.admission.runId)?.accountId === scope.accountId;
    if (scope.admission && !rejoining) {
        const visibleTeamId = await resolveWorkflowRunAdmissionVisibilityInTx(tx, {
            actorAccountId: scope.accountId, ...scope.admission,
        });
        const authority = JSON.stringify([scope.accountId, scope.admission.sourceArtifactId, visibleTeamId]);
        const recipients = runRecipientsByAuthority.get(authority)
            ?? await resolveWorkflowRunAdmissionRecipientAccountIdsInTx(tx, {
                accountId: scope.accountId, sourceArtifactId: scope.admission.sourceArtifactId, visibleTeamId,
            });
        runRecipientsByAuthority.set(authority, recipients);
        for (const accountId of recipients) accountIds.add(accountId);
    }
    if (shouldIncludeManagedWakes) {
        // Run-linked creations waiting for a guest still notify their controller on cancellation.
        const waitingRunIdsByRequester = new Map<string, string[]>();
        for (const run of runs) {
            if (run.state !== 'queued' || !('managedCreationId' in run) || !run.managedCreationId) continue;
            const waiting = waitingRunIdsByRequester.get(run.accountId);
            if (waiting) waiting.push(run.id);
            else waitingRunIdsByRequester.set(run.accountId, [run.id]);
        }
        const waitingControllers = new Set<string>();
        for (const [requesterAccountId, waitingRunIds] of waitingRunIdsByRequester) {
            for (const ids of portableQueryChunks({ values: waitingRunIds, bindingsPerValue: 2, fixedBindings: 16 })) {
                const creations = await tx.managedMachine.findMany({
                    where: { admittedActionRequestId: { in: [...ids] }, controllerMachineId: { not: null },
                        creationState: 'active', archivedAt: null, enrolledMachineId: null,
                        birthRuns: { some: { ...scheduledManagedCreationRunWhere({ requesterAccountId }), id: { in: [...ids] } } } },
                    select: { controllerMachineId: true },
                });
                for (const { controllerMachineId } of creations) if (controllerMachineId) waitingControllers.add(controllerMachineId);
            }
        }
        if (waitingControllers.size > 0) {
            const audiences = await resolveCurrentMachinesRecipientAccountIdsInTx(tx, [...waitingControllers]);
            for (const recipients of audiences.values()) for (const accountId of recipients) accountIds.add(accountId);
        }
        const machineTargets = [
            ...automationAudience.machineTargets,
            ...runs.flatMap(run => {
                const runAssignments = 'assignments' in run ? (run as { assignments?: readonly { machineId: string }[] }).assignments ?? [] : [];
                return runAssignments.map(assignment => ({ accountId: run.accountId, machineId: assignment.machineId }));
            }),
            ...(scope.machineIds ?? []).map(machineId => ({ accountId: scope.accountId, machineId })),
            ...(scope.machineTargets ?? []),
        ];
        if (machineTargets.length > 0 || sessionIds.length > 0) {
            for (const accountId of await readManagedWakePublicationAccountIdsInTx(tx, {
                machineTargets, sessionIds,
            })) accountIds.add(accountId);
        }
    }
    return {
        accountIds: [...accountIds].sort(),
        sessionIds,
        runIds: runs.map(run => run.id).sort(),
        hasLifecycleAdmissionCandidates,
        includedWatchers: shouldIncludeWatchers,
        includedFollowDestinations: shouldIncludeFollowDestinations,
        includedManagedWakes: shouldIncludeManagedWakes,
        includedLegacyPendingInputSessions: shouldIncludeLegacyPendingInputSessions,
        includedWorkflowRunRecipients: shouldIncludeWorkflowRunRecipients,
        runRecipientsByAuthority,
    };
}
