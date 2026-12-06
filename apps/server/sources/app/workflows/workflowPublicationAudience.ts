import { readAutomationSessionLifecycleCandidatesInTx } from '@/app/automations/automationSessionLifecycleSubjects';
import { AUTOMATION_RUN_TERMINAL_STATES } from "@/app/automations/automationTypes";
import type { Prisma } from "@prisma/client";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import type { WorkflowRunConsentForV1 } from '@happier-dev/protocol/workflows';
import { getSessionReviewProjectionIdForRun } from "@/app/automations/sessionReviewProjectionInvalidation";
import { automationRunCauseSelect } from "@/app/automations/automationPersistenceSelect";
import { isAutomationCauseRow, retainedV2OriginKindForRun } from "@/app/automations/automationRunCauseCodec";
import { resolveAutomationPendingInputSessionIdTx } from "@/app/automations/automationRunSessionTarget";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { readManagedWakePublicationAccountIdsInTx } from "@/app/machines/managed/managedWake";
import { resolveArtifactAudienceInTx } from '@/app/artifacts/artifactAccessService';
import type { AutomationDefinitionCreateRequest } from '@happier-dev/protocol/automations/automationApiV3';
import {
    resolveWorkflowRunAdmissionRecipientAccountIdsInTx,
    resolveWorkflowRunAdmissionVisibilityInTx,
} from "./workflowRunAccess";

export interface WorkflowPublicationScope {
    accountId: string;
    /** Publication recipients of a composed owner outside the Workflow graph. */
    additionalAccountIds?: readonly string[];
    /** Composed list projection, admitted with the Workflow's complete publication cohort. */
    discussionId?: string;
    runIds?: readonly string[];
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
    machineTargets?: readonly Readonly<{ accountId: string; machineId: string }>[];
    admission?: Readonly<{
        sourceArtifactId: string | null;
        consentFor?: WorkflowRunConsentForV1 | null;
        visibleTeamId?: string | null;
        authentication?: TeamOperationAuthenticationContext;
    }>;
    /** Include runLifecycle watchers & automation audience (default: true). `'if_terminal'` includes them only if a fetched Run is terminal. */
    includeWatchers?: boolean | 'if_terminal';
    /** Include sessionFollowEdge destinations (default: true). `'if_terminal'` includes them only if a fetched Run is terminal. */
    includeFollowDestinations?: boolean | 'if_terminal';
    /** Include managed-wake publication accounts (default: true). `'if_terminal'` includes them only if a fetched Run is terminal. */
    includeManagedWakes?: boolean | 'if_terminal';
}

export interface WorkflowPublicationAudience {
    accountIds: string[];
    sessionIds: string[];
}

async function readAutomationPublicationAudienceInTx(tx: Tx, automationIds: readonly string[],
    definitionWrite?: WorkflowPublicationScope['automationDefinitionWrite']): Promise<WorkflowPublicationAudience & {
        machineTargets: { accountId: string; machineId: string }[];
    }> {
    if (automationIds.length === 0 && !definitionWrite) return { accountIds: [], sessionIds: [], machineTargets: [] };
    const automations: { id: string; accountId: string; workflowDefinitionId: string | null;
        scopeSessionId: string | null; assignments: { machineId: string }[] }[] = [];
    // The enabled-assignment predicate and portable Prisma offset share the ID budget.
    for (const ids of portableQueryChunks({ values: [...new Set(automationIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.automation.findMany({ where: { id: { in: [...ids] } }, select: {
            id: true, accountId: true, workflowDefinitionId: true, scopeSessionId: true,
            assignments: { where: { enabled: true }, select: { machineId: true } },
        } });
        automations.push(...rows);
    }
    const sessionIds = [...new Set(automations.flatMap(automation => automation.scopeSessionId ? [automation.scopeSessionId] : []))].sort();
    const machineTargets = automations.flatMap(automation => automation.assignments.map(assignment => ({
        accountId: automation.accountId, machineId: assignment.machineId,
    })));
    // Use the Action-index publisher's Artifact audience owner, not the narrower
    // selected-Team schedule audience. Replacements clear the old readers too.
    const workflowIds = [...new Set([...automations.flatMap(row => row.workflowDefinitionId ? [row.workflowDefinitionId] : []),
        ...(definitionWrite?.workflowDefinitionId ? [definitionWrite.workflowDefinitionId] : [])])];
    const artifactAccounts = (await Promise.all(workflowIds.map(id => resolveArtifactAudienceInTx(tx, id)))).flat();
    return { accountIds: [...new Set([...automations.map(automation => automation.accountId), ...artifactAccounts])].sort(),
        sessionIds, machineTargets };
}

/** Session fact writers collect lifecycle admission's review/wake audience before locking their source. */
export async function getSessionLifecycleAutomationPublicationAudienceInTx(tx: Tx, sourceSessionIds: readonly string[]): Promise<WorkflowPublicationAudience> {
    if (sourceSessionIds.length === 0) return { accountIds: [], sessionIds: [] };
    const sources = (await Promise.all(portableQueryChunks({
        values: [...new Set(sourceSessionIds)], bindingsPerValue: 1,
    }).map(ids => tx.session.findMany({ where: { id: { in: [...ids] } },
        select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true },
    })))).flat();
    const candidates = await readAutomationSessionLifecycleCandidatesInTx(tx, sources);
    const automationIds = [...new Set(candidates.flatMap(({ source, rows }) => rows
        .filter(row => row.automation.accountId === source.ownerAccountId && row.enabled && row.automation.enabled)
        .map(row => row.automationId)))];
    const audience = await readAutomationPublicationAudienceInTx(tx, automationIds);
    const managedAccounts = await readManagedWakePublicationAccountIdsInTx(tx, {
        machineTargets: audience.machineTargets, sessionIds: audience.sessionIds,
    });
    return { accountIds: [...new Set([...audience.accountIds, ...managedAccounts])].sort(),
        sessionIds: [...new Set([...sources.map(source => source.id), ...audience.sessionIds])].sort() };

}

/** Pure census of the immediate source, watcher, review and managed-wake composition; never acquires locks. */
export async function getWorkflowPublicationAudienceInTx(tx: Tx, scope: WorkflowPublicationScope): Promise<WorkflowPublicationAudience & Readonly<{
    runIds: readonly string[];
    includedWatchers?: boolean;
    includedFollowDestinations?: boolean;
    includedManagedWakes?: boolean;
    runRecipientsByAuthority?: ReadonlyMap<string, readonly string[]>;
}>> {
    const selectedAutomations = scope.automationWhere || scope.triggerIds?.length ? await tx.automation.findMany({
        where: { accountId: scope.accountId, OR: [
            ...(scope.automationWhere ? [scope.automationWhere] : []),
            ...(scope.triggerIds?.length ? [{ triggers: { some: { id: { in: [...scope.triggerIds] } } } }] : []),
        ] }, select: { id: true },
    }) : [];
    const automationIds = new Set([...(scope.automationIds ?? []), ...selectedAutomations.map(automation => automation.id)]);
    // Definition writers validate lifecycle sources while holding the same
    // source locks as settlement, before locking the target Automation.
    const sourceTriggers = scope.sourceTriggerWhere ? await tx.automationTrigger.findMany({ where: {
        AND: [scope.sourceTriggerWhere], kind: { in: ["runLifecycle", "sessionLifecycle"] }, deletedAt: null,
    }, select: { sourceRunId: true, sourceRunMachineId: true, sourceSessionId: true } }) : [];
    const runIds = [...new Set([...(scope.runIds ?? []), ...sourceTriggers.flatMap(trigger =>
        trigger.sourceRunId && trigger.sourceRunMachineId === null ? [trigger.sourceRunId] : [])])];
    const runFilters: Prisma.AutomationRunWhereInput[] = portableQueryChunks({
        values: runIds, bindingsPerValue: 1, fixedBindings: 1,
    }).map(ids => ({ id: { in: [...ids] } }));
    if (scope.runWhere) runFilters.push(...(Array.isArray(scope.runWhere) ? scope.runWhere : [scope.runWhere]));
    const runSelect = { ...automationRunCauseSelect, id: true, accountId: true, automationId: true,
        state: true,
        originSessionId: true, producedSessionId: true,
        account: { select: { encryptionMode: true } },
        workflowCustodyState: true, sourceArtifactId: true, visibleTeamId: true,
        assignments: { select: { machineId: true } } } satisfies Prisma.AutomationRunSelect;
    const runs = [...new Map((await Promise.all(runFilters.map(where => tx.automationRun.findMany({
        where, select: runSelect,
    })))).flat().map(run => [run.id, run] as const)).values()];
    const hasTerminalRun = runs.some(run => AUTOMATION_RUN_TERMINAL_STATES.some(state => state === run.state));
    const shouldIncludeWatchers = scope.includeWatchers === undefined
        ? true
        : scope.includeWatchers === 'if_terminal'
            ? hasTerminalRun
            : scope.includeWatchers;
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

    if (shouldIncludeWatchers) {
        for (const run of runs) if (run.automationId) automationIds.add(run.automationId);
        const watchers = (await Promise.all(portableQueryChunks({
            values: runs.map(run => run.id), bindingsPerValue: 1, fixedBindings: 5,
        }).map(ids => tx.automationTrigger.findMany({ where: {
            kind: "runLifecycle", sourceRunId: { in: [...ids] }, sourceRunMachineId: null,
            enabled: true, deletedAt: null, remainingOccurrences: 1, automation: { enabled: true, deletedAt: null },
        }, distinct: ["automationId"], select: { automationId: true } })))).flat();
        for (const watcher of watchers) automationIds.add(watcher.automationId);
    }
    const automationAudience = automationIds.size > 0 || scope.automationDefinitionWrite
        ? await readAutomationPublicationAudienceInTx(tx, [...automationIds], scope.automationDefinitionWrite)
        : { accountIds: [], sessionIds: [], machineTargets: [] };
    const followDestinations = shouldIncludeFollowDestinations ? (await Promise.all(portableQueryChunks({
        values: runs.map(run => run.id), bindingsPerValue: 1, fixedBindings: 2,
    }).map(ids => tx.sessionFollowEdge.findMany({ where: {
        sourceWorkflowRunId: { in: [...ids] }, relation: 'follower',
    }, select: { destinationSessionId: true } })))).flat() : [];
    const followAccounts = shouldIncludeFollowDestinations ? (await Promise.all(portableQueryChunks({
        values: runs.map(run => run.id), bindingsPerValue: 1, fixedBindings: 1,
    }).map(ids => tx.accountSessionFollow.findMany({ where: {
        sourceWorkflowRunId: { in: [...ids] },
    }, select: { accountId: true } })))).flat() : [];
    const pendingTargetSessionIds: string[] = [];
    // Only legacy non-Workflow Automation runs carry an executionInputEnvelope
    // targeting an existingSession/newSession; Workflow V2 runs store large
    // definition envelopes here and never resolve legacy pending input targets.
    const legacyPendingInputRuns = runs.flatMap(run =>
        run.workflowCustodyState === null && isAutomationCauseRow(run) ? [run] : []);
    if (legacyPendingInputRuns.length > 0) {
        const envelopeByRunId = new Map<string, string | null>();
        for (const ids of portableQueryChunks({ values: legacyPendingInputRuns.map(run => run.id), bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.automationRun.findMany({
                where: { id: { in: [...ids] } },
                select: { id: true, executionInputEnvelope: true },
            });
            for (const row of rows) envelopeByRunId.set(row.id, row.executionInputEnvelope);
        }
        for (const run of legacyPendingInputRuns) {
            // This is a pure candidate census, not mode admission. The complete
            // Account/Session cohort is fenced and reread by the caller afterward.
            const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(run.account);
            if (mode.status !== "ready") continue;
            const sessionId = await resolveAutomationPendingInputSessionIdTx({
                tx, accountId: run.accountId, automationId: run.automationId, runId: run.id,
                executionInputEnvelope: envelopeByRunId.get(run.id) ?? null, accountEncryptionMode: mode.mode,
                retainedV2OriginKind: retainedV2OriginKindForRun(run),
            });
            if (sessionId !== null) pendingTargetSessionIds.push(sessionId);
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
        ...followAccounts.map(follow => follow.accountId),
        ...scope.additionalAccountIds ?? []]);
    // Each census rereads live authority. Runs with the same frozen authority
    // inputs share that decision only within this capture, recheck or precommit.
    const runRecipientsByAuthority = new Map<string, readonly string[]>();
    for (const run of runs) {
        if (run.workflowCustodyState === null) continue;
        const authority = JSON.stringify([run.accountId, run.sourceArtifactId, run.visibleTeamId]);
        if (runRecipientsByAuthority.has(authority)) continue;
        const recipients = await resolveWorkflowRunAdmissionRecipientAccountIdsInTx(tx, run);
        runRecipientsByAuthority.set(authority, recipients);
        for (const accountId of recipients) accountIds.add(accountId);
    }
    if (scope.admission) {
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
        for (const accountId of await readManagedWakePublicationAccountIdsInTx(tx, {
            machineTargets: [
                ...automationAudience.machineTargets,
                ...runs.flatMap(run => run.assignments.map(assignment => ({ accountId: run.accountId, machineId: assignment.machineId }))),
                ...(scope.machineIds ?? []).map(machineId => ({ accountId: scope.accountId, machineId })),
                ...(scope.machineTargets ?? []),
            ], sessionIds,
        })) accountIds.add(accountId);
    }
    return {
        accountIds: [...accountIds].sort(),
        sessionIds,
        runIds: runs.map(run => run.id).sort(),
        includedWatchers: shouldIncludeWatchers,
        includedFollowDestinations: shouldIncludeFollowDestinations,
        includedManagedWakes: shouldIncludeManagedWakes,
        runRecipientsByAuthority,
    };
}
