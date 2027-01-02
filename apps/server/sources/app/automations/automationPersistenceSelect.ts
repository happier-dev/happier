import { workflowTriggerAdmissionSlotWhere } from '@/app/workflows/workflowTriggerAdmission';
import type { AutomationRun, Prisma } from "@prisma/client";

import { AUTOMATION_V3_RUN_DETAIL_MAX_EVENTS } from '@happier-dev/protocol/automations/automationApiV3';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { automationActionTriggerConfigurationSelect } from './automationActionTriggerConfiguration';

/** The predecessor started transaction committed before any Session effect.
 * Reclaimed pre-start claims remain safe; attempt count is not effect evidence.
 */
export const automationRunWithoutExecutionWhere = {
    state: { in: ["queued", "claimed"] },
    startedAt: null, finishedAt: null, producedSessionId: null, summaryCiphertext: null, resultEnvelope: null,
    executionAttempt: 0, executionDispatchCommittedAt: null,
    executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null,
    workflowAcceptedSnapshotEnvelope: null, workflowCheckpointEnvelope: null,
    workflowInvocations: { none: { NOT: {
        ...workflowTriggerAdmissionSlotWhere,
        lifecycle: "completed",
    } } },
    events: { none: { type: "run_started" } },
    AND: [{ OR: [{ executionDispatchState: null }, { executionDispatchState: "notStarted" }] }],
} satisfies Prisma.AutomationRunWhereInput;

export const standaloneWorkflowSpendingCauseWhere = {
    causeKind: "trigger",
    OR: [
        { causeTriggerKind: "schedule", causeScheduledFor: { not: null } },
        { causeTriggerKind: "pluginEvent", causeOccurredAt: { not: null },
            causeEventPluginId: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1.pluginId,
            causeEventLocalId: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1.localId },
    ],
} satisfies Prisma.AutomationRunWhereInput;

export const automationTriggerSelect = {
    ...automationActionTriggerConfigurationSelect,
    id: true, automationId: true, kind: true, enabled: true, revision: true, deletedAt: true,
    chartArtifactId: true, chartHeaderVersion: true, chartBodyVersion: true,
    scheduleKind: true, scheduleExpr: true, everyMs: true, timezone: true, nextRunAt: true, scheduledAt: true,
    eventPluginId: true, eventLocalId: true, sourceSelectorId: true, sourceContractVersion: true,
    observationTransport: true, webhookEndpointId: true, observationStartsAt: true, checkpointedPullStartsAt: true,
    watcherMachineId: true, watcherMachineInstallationId: true, watcherPluginId: true,
    watcherMaterializationId: true, definitionEnvelope: true, schedulePolicyEnvelope: true,
    sessionLifecycleEventsJson: true, sessionLifecycleFilterJson: true, sessionLifecyclePolicyKind: true,
    sessionLifecycleMatchCount: true, remainingOccurrences: true,
    sourceSessionId: true, sourceTurnId: true,
    sourceRunId: true, sourceRunMachineId: true, runLifecycleConfigurationJson: true,
    createdAt: true, updatedAt: true,
} satisfies Prisma.AutomationTriggerSelect;

/**
 * The list-specific trigger read: everything the current list/detail DTO
 * needs, including the private definition envelope used to validate the display carrier. Status
 * summaries are batch-loaded by the status projection owner, so no trigger
 * select loads the unused status relation.
 */
export const automationTriggerListItemSelect = {
    ...automationActionTriggerConfigurationSelect,
    id: true, automationId: true, kind: true, enabled: true, revision: true, deletedAt: true,
    chartArtifactId: true, chartHeaderVersion: true, chartBodyVersion: true,
    scheduleKind: true, scheduleExpr: true, everyMs: true, timezone: true, nextRunAt: true, scheduledAt: true,
    eventPluginId: true, eventLocalId: true, sourceSelectorId: true, sourceContractVersion: true,
    observationTransport: true, webhookEndpointId: true, observationStartsAt: true,
    watcherMachineId: true, watcherMachineInstallationId: true, watcherPluginId: true,
    watcherMaterializationId: true, definitionEnvelope: true, schedulePolicyEnvelope: true,
    sessionLifecycleEventsJson: true, sessionLifecycleFilterJson: true, sessionLifecyclePolicyKind: true,
    sessionLifecycleMatchCount: true, remainingOccurrences: true,
    sourceSessionId: true, sourceTurnId: true,
    sourceRunId: true, sourceRunMachineId: true, runLifecycleConfigurationJson: true,
    createdAt: true, updatedAt: true,
} satisfies Prisma.AutomationTriggerSelect;

/** Canonical definition read. Every current trigger reader starts here. */
export const automationListItemSelect = {
    id: true, accountId: true, name: true, description: true, enabled: true,
    cloudSiteId: true, cloudJobKind: true, cloudScheduledPostId: true, cloudTeamId: true, cloudMediaHandoffs: true, cloudGrowthTarget: true,
    cloudDataViewId: true, cloudDataViewRevision: true,
    priority: true, maxConcurrentRuns: true,
    workflowDefinitionId: true, scopeSessionId: true,
    deploymentEnvironmentId: true,
    deploymentPreviewRole: true,
    managedTargetHomeId: true, managedTargetManagedId: true, managedTargetIndexed: true,
    targetType: true, templateCiphertext: true, templateVersion: true,
    createdAt: true, updatedAt: true,
    assignments: {
        select: { machineId: true, enabled: true, priority: true, updatedAt: true },
        orderBy: [{ priority: "desc" }, { machineId: "asc" }],
    },
    triggers: {
        where: { deletedAt: null },
        select: automationTriggerSelect,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    },
} satisfies Prisma.AutomationSelect;

/**
 * Minimal trigger projection for compact Workflow trigger summaries.
 * Omits private envelopes, assignments, and status joins because summary
 * rows only need schedule/event/lifecycle/action metadata.
 */
export const automationTriggerWorkflowSummarySelect = {
    ...automationActionTriggerConfigurationSelect,
    id: true, kind: true, enabled: true, deletedAt: true,
    scheduleKind: true, scheduleExpr: true, everyMs: true, timezone: true, nextRunAt: true, scheduledAt: true,
    eventPluginId: true, eventLocalId: true, sourceContractVersion: true, sourceSelectorId: true,
    sessionLifecycleEventsJson: true, sessionLifecycleFilterJson: true, sessionLifecyclePolicyKind: true,
    sessionLifecycleMatchCount: true, remainingOccurrences: true,
    sourceSessionId: true, sourceTurnId: true,
    runLifecycleConfigurationJson: true,
} satisfies Prisma.AutomationTriggerSelect;

/** Minimal owned Automation projection for compact Workflow trigger summaries. */
export const automationWorkflowSummarySelect = {
    id: true,
    enabled: true,
    workflowDefinitionId: true,
    triggers: {
        where: { deletedAt: null },
        select: automationTriggerWorkflowSummarySelect,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    },
} satisfies Prisma.AutomationSelect;

/**
 * The list-specific Automation definition read. Identical to the canonical
 * definition read with the list trigger projection, including the private
 * definition envelope required by the mode-aware display-carrier reader.
 */
export const automationDefinitionListItemSelect = {
    ...automationListItemSelect,
    triggers: {
        where: { deletedAt: null },
        select: automationTriggerListItemSelect,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    },
} satisfies Prisma.AutomationSelect;

/**
 * The one physical cause column set. Every read whose rows reach
 * `decodeAutomationRunCause` starts from this fragment, so no caller can
 * select a partial immutable cause; `CauseRow` is derived from these keys.
 */
export const automationRunCauseSelect = {
    originKind: true,
    triggerId: true,
    causeKind: true, causeTriggerKind: true, causeTriggerRevision: true, causeOccurredAt: true,
    causeEventPluginId: true, causeEventLocalId: true, causeScheduledFor: true, causeScheduleTimezone: true,
    causeSessionLifecycleEvent: true, causeSourceSessionId: true, causeSourceTurnId: true,
    causeSourceProjectId: true,
    causeRunLifecycleEvidenceJson: true,
    causeActionEvidenceJson: true,
    causeOriginRunId: true,
    causeSessionLifecycleRequestId: true, causeSessionLifecycleRequestKind: true,
    causeSessionLifecycleAttentionKind: true,
    causeSessionLifecyclePolicyKind: true, causeSessionLifecycleConfiguredCount: true,
    occurrenceKey: true, causeSourceSelectorId: true, createdAt: true,
} satisfies Prisma.AutomationRunSelect;

export const automationRunUpdateSelect = {
    id: true, automationId: true, state: true, scheduledAt: true, startedAt: true, finishedAt: true,
    updatedAt: true, claimedByMachineId: true, attempt: true, replyHandoffState: true,
} satisfies Prisma.AutomationRunSelect;

export const automationRunItemSelect = {
    ...automationRunCauseSelect,
    ...automationRunUpdateSelect,
    originKind: true, originSessionId: true,
    cloudSiteId: true, cloudJobKind: true, cloudScheduledPostId: true, cloudTeamId: true, cloudMediaHandoffs: true, cloudGrowthTarget: true, claimedByWorkerId: true,
    workflowAcceptedSnapshotEnvelope: true, managedCreationId: true, admittedPresetPlacement: true,
    accountId: true,
    legacyManualIdempotencyKey: true, occurrenceEvidenceEqualityTag: true,
    triggerEvidenceEnvelope: true, executionInputEnvelope: true,
    workflowCustodyState: true,
    executionDispatchState: true, executionAttempt: true,
    executionDispatchCommittedAt: true, executionDispatchDueAt: true,
    executionNativeRunId: true, executionNativeCallId: true, executionNativeSidechainId: true,
    resultEnvelope: true, resultEnvelopeBytes: true, replyContextEnvelope: true,
    replyHandoffActionPluginId: true, replyHandoffActionLocalId: true,
    replyHandoffTargetMachineId: true, replyHandoffTargetMachineInstallationId: true,
    replyHandoffTargetMaterializationId: true, replyHandoffId: true,
    replyHandoffAttempt: true, replyHandoffDueAt: true,
    dueAt: true, claimedAt: true,
    leaseExpiresAt: true, revision: true, summaryCiphertext: true,
    errorCode: true, errorMessage: true,
    producedSessionId: true, createdAt: true,
} satisfies Prisma.AutomationRunSelect;

export const automationRunDetailSelect = {
    ...automationRunItemSelect,
    cloudDataViewId: true, cloudDataViewRevision: true,
    events: {
        select: { ts: true, type: true, payload: true },
        orderBy: [{ ts: "desc" }, { id: "desc" }],
        take: AUTOMATION_V3_RUN_DETAIL_MAX_EVENTS,
    },
} satisfies Prisma.AutomationRunSelect;

/** The current V3 Run-list read: public list facts and immutable cause only. */
export const automationRunV3ListItemSelect = {
    ...automationRunCauseSelect,
    id: true, automationId: true, state: true,
    workflowCustodyState: true,
    executionDispatchState: true, executionAttempt: true,
    errorCode: true,
    replyHandoffState: true, replyHandoffAttempt: true, replyHandoffDueAt: true,
    dueAt: true,
    claimedAt: true, startedAt: true, finishedAt: true, claimedByMachineId: true,
    leaseExpiresAt: true, attempt: true, revision: true,
    producedSessionId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.AutomationRunSelect;

export const automationRunWithAutomationSelect = {
    ...automationRunItemSelect,
    causeInvokedByOwner: true,
    workflowResumeRequestedRevision: true,
    assignments: {
        select: { machineId: true, priority: true },
        orderBy: [{ priority: "desc" }, { machineId: "asc" }],
    },
    automation: {
        select: { id: true, name: true, enabled: true, targetType: true, templateCiphertext: true,
            workflowDefinitionId: true, scopeSessionId: true },
    },
} satisfies Prisma.AutomationRunSelect;

type TriggerRunScope = Readonly<{
    accountId: string; triggerId: string; causeTriggerKind: AutomationRun["causeTriggerKind"];
}>;

// Use admission order because an older Run can finish later. The cause filters
// let AutomationRun_trigger_cause_created_id_state_idx provide this order.
function latestTriggerRunQuery(run: TriggerRunScope) {
    return {
        where: { accountId: run.accountId, triggerId: run.triggerId, causeKind: "trigger",
            causeTriggerKind: run.causeTriggerKind },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    } satisfies Prisma.AutomationRunFindFirstArgs;
}

export function latestSucceededTriggerRunQuery(run: TriggerRunScope) {
    const query = latestTriggerRunQuery(run);
    return { ...query, where: { ...query.where, state: "succeeded" } } satisfies Prisma.AutomationRunFindFirstArgs;
}

const quietObservationOutcome = { state: "skipped", errorCode: "no_work" } as const;
const completeObservationOutcomes = [{ state: "succeeded" }, quietObservationOutcome] satisfies Prisma.AutomationRunWhereInput[];

// A non-trigger comparison reuses the Run's reservation column. Its namespaced
// key cannot be mistaken for a historical base64url trigger reservation.
const manualObservationComparisonNamespace = "manual:";
export const MANUAL_OBSERVATION_COMPARISON_PENDING = `${manualObservationComparisonNamespace}compare`;
export function isManualObservationComparison(key: string | null): boolean {
    return key?.startsWith(manualObservationComparisonNamespace) === true;
}

export function manualObservationReservationKeys(scopeDigest: string, readingDigest: string) {
    // Lowercase hex preserves byte equality with case-insensitive collations and
    // contains no SQL LIKE wildcard characters in the scoped prefix query.
    const prefix = `${manualObservationComparisonNamespace}${Buffer.from(scopeDigest, "base64url").toString("hex")}:`;
    return { prefix, key: prefix + Buffer.from(readingDigest, "base64url").toString("hex") };
}

export function latestObservedManualRunQuery(accountId: string, keyPrefix: string) {
    return {
        where: { accountId, observationReservationKey: { startsWith: keyPrefix }, OR: completeObservationOutcomes },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    } satisfies Prisma.AutomationRunFindFirstArgs;
}

export function releasedObservationReservationKey(run: Pick<AutomationRun, "id" | "state" | "errorCode">): string | null {
    if (run.state !== quietObservationOutcome.state || run.errorCode !== quietObservationOutcome.errorCode) return null;
    // The reservation accepts only base64url keys. Keep the confirmed reading visible
    // without holding the key that the next admitted Run needs.
    return `confirmed:${run.id}`;
}

/** A quiet Run that reserved a reading can supersede an earlier finding. */
export function latestObservedTriggerRunQuery(run: TriggerRunScope & Pick<AutomationRun, "subjectKind" | "subjectKey">) {
    const query = latestTriggerRunQuery(run);
    return {
        ...query,
        where: {
            ...query.where,
            ...(run.causeTriggerKind === "pluginEvent" ? { subjectKind: run.subjectKind, subjectKey: run.subjectKey } : {}),
            observationReservationKey: { not: null },
            OR: completeObservationOutcomes,
        },
    } satisfies Prisma.AutomationRunFindFirstArgs;
}
