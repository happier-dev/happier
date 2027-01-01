import { lazyActionSpecArray } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { AutomationRunState as StoredAutomationRunState } from '@/storage/prisma';
import { type AutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import type { AutomationStoredActionDefinitionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { type AutomationObservationOnlyDefinitionV1, type AutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { type AutomationReplyHandoffStateV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStateV1';
import { type AutomationDefinitionPatchRequest, type AutomationRunReadinessHoldV1, type AutomationExecutionDispatchStateV3, type AutomationTriggerCreateRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationRunStateV3Schema, AUTOMATION_RUN_TERMINAL_STATES_V3, isTerminalAutomationRunStateV3, type AutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { type AutomationPluginEventDefinitionTriggerInput, type AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { type AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import { type AutomationSessionLifecycleEvent } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { automationRunCauseSelect } from './automationPersistenceSelect';
import type { AutomationActionTriggerColumns } from './automationActionTriggerConfiguration';
import type { WorkflowRunStateV1 } from '@happier-dev/protocol/workflows/workflowRunStateV1';

export type AutomationScheduleKind = import('@happier-dev/protocol/automations/automationTriggerDefinition').AutomationScheduleTrigger['schedule']['kind'];
export type AutomationTargetType = 'new_session' | 'existing_session' | 'execution_run';
/** The released V2 definition target vocabulary. */
export type AutomationLegacyTargetType = Exclude<
    AutomationTargetType,
    'execution_run'
>;
/** The canonical Run-state vocabulary; the Protocol schema is its one owner. */
export type AutomationRunState = AutomationRunStateV3;
export const AUTOMATION_RUN_STATES = lazyActionSpecArray(() => AutomationRunStateV3Schema.options);

/** Narrows the shared physical Run enum to the retained Automation contract. */
export function isAutomationRunState(state: string): state is AutomationRunState {
    return AutomationRunStateV3Schema.safeParse(state).success;
}

/** Compatibility projection for wake and lifecycle transport, where terminal values settle work. */
export function projectAutomationRunState(state: string): AutomationRunState | null {
    const projected = state === 'pause_requested' || state === 'paused'
        || state === 'interrupted' || state === 'waiting_for_review' ? 'running' : state;
    return isAutomationRunState(projected) ? projected : null;
}

/** V3 occurrence readers also receive the exact Workflow state for control and recovery. */
export function projectAutomationOccurrenceState(state: string): AutomationRunState | null {
    return state === 'interrupted' ? 'failed' : projectAutomationRunState(state);
}

/** States whose lifecycle is complete and therefore cannot hold Run capacity. */
export const AUTOMATION_RUN_TERMINAL_STATES = AUTOMATION_RUN_TERMINAL_STATES_V3;

export type AutomationRunTerminalState = typeof AUTOMATION_RUN_TERMINAL_STATES[number];

export function isTerminalAutomationRunState(
    state: string,
): state is AutomationRunTerminalState {
    return isTerminalAutomationRunStateV3(state);
}

export const AUTOMATION_RUN_NON_TERMINAL_STATES = Object.freeze(
    Object.values(StoredAutomationRunState).filter(state => !isTerminalAutomationRunState(state)),
);

/** States in which a Run holds back neither its trigger's next Run nor its computer: it ended, or it stopped part way until somebody continues it. */
export const AUTOMATION_RUN_RELEASED_STATES = [...AUTOMATION_RUN_TERMINAL_STATES, 'interrupted'] as const;

export function isReleasedAutomationRunState(state: string): boolean {
    return AUTOMATION_RUN_RELEASED_STATES.some(released => released === state);
}

export type AutomationTriggerKind = import('@happier-dev/protocol').AutomationTriggerKind;
export type AutomationObservationTransport = 'checkpointedPull' | 'durablePush' | 'socket';
export type AutomationRunCauseKind = AutomationRunCause['kind'];
/** The canonical execution-dispatch vocabulary; the Protocol schema is its one owner. */
export type AutomationExecutionDispatchState = AutomationExecutionDispatchStateV3;
export type AutomationRunReplyHandoffState = AutomationReplyHandoffStateV1;

/** States that no longer retain durable Conversation reply custody. */
export const AUTOMATION_RUN_REPLY_HANDOFF_TERMINAL_STATES = [
    'none',
    'accepted',
    'suppressed',
    'blocked',
] as const satisfies readonly AutomationRunReplyHandoffState[];

export type AutomationRunReplyHandoffTerminalState =
    typeof AUTOMATION_RUN_REPLY_HANDOFF_TERMINAL_STATES[number];

export function isTerminalAutomationRunReplyHandoffState(
    state: AutomationRunReplyHandoffState,
): state is AutomationRunReplyHandoffTerminalState {
    return AUTOMATION_RUN_REPLY_HANDOFF_TERMINAL_STATES.some(
        (terminalState) => terminalState === state,
    );
}

export type AutomationAssignmentInput = Readonly<{
    machineId: string;
    enabled?: boolean;
    priority?: number;
}>;

export type AutomationScheduleInput = Readonly<{
    kind: 'once';
    scheduledAt: number;
    everyMs?: undefined;
    scheduleExpr?: undefined;
    timezone?: undefined;
}> | Readonly<{
    kind: 'interval';
    everyMs: number;
    scheduleExpr?: undefined;
    timezone?: string | null;
}> | Readonly<{
    kind: 'cron';
    scheduleExpr: string;
    everyMs?: undefined;
    timezone?: string | null;
}>;

/** Exact released V2 schedule input; manual means no automatic trigger. */
export type AutomationLegacyScheduleInput = Exclude<AutomationScheduleInput, { kind: 'once' }> | Readonly<{
    kind: 'manual';
    everyMs?: undefined;
    scheduleExpr?: undefined;
    timezone?: undefined;
}>;

/**
 * Server-trusted evidence that an authenticated legacy HTTP request supplied
 * the one released encrypted outer target shape. This is never projected to
 * clients or accepted directly from a request body.
 */
export type AutomationLegacyTemplateEnvelopeAdmission = Readonly<{
    kind: 'legacy-encrypted-existing-session-v1';
    existingSessionId: string;
}> | Readonly<{
    kind: 'legacy-plain-existing-session-v1';
    existingSessionId: string;
}>;

type AutomationDispatchInput = Pick<AutomationDefinitionPatchRequest, 'priority' | 'maxConcurrentRuns'>;

type AutomationDefinitionInputCommon = AutomationDispatchInput & Readonly<{
    name: string;
    description?: string | null;
    enabled: boolean;
    assignments?: ReadonlyArray<AutomationAssignmentInput>;
    workflowDefinitionId?: string | null;
    scopeSessionId?: string | null;
}>;

/** Retained release-compatible definition bytes. Current V3 routes never construct this arm. */
export type AutomationLegacyDefinitionInput = AutomationDefinitionInputCommon & Readonly<{
    schedule: AutomationLegacyScheduleInput;
    targetType: AutomationLegacyTargetType;
    templateCiphertext: string;
    legacyTemplateEnvelopeAdmission?: AutomationLegacyTemplateEnvelopeAdmission;
    executionRecipe?: never;
    observationOnly?: never;
    automationId?: never;
}>;

/** Current definition content: executable Workflow or a non-executable observation marker. */
type AutomationCurrentDefinitionContent = Readonly<{
    executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2 | AutomationStoredActionDefinitionRecipeV1;
    observationOnly?: never;
}> | Readonly<{
    observationOnly: AutomationObservationOnlyDefinitionV1;
    executionRecipe?: never;
}>;

export type AutomationCurrentDefinitionInput = AutomationDefinitionInputCommon & AutomationCurrentDefinitionContent & Readonly<{
    automationId: string;
    restrictedArmingGrant?: import('@happier-dev/protocol/automations/automationApiV3').AutomationArmingGrantV1;
    cloudGrowth?: import('@happier-dev/protocol/automations/automationApiV3').AutomationCloudGrowthTarget;
    cloudDataView?: import('@happier-dev/protocol/automations/automationApiV3').AutomationCloudDataViewTarget;
    triggers: ReadonlyArray<AutomationTriggerCreateRequest>;
    targetType?: never;
    templateCiphertext?: never;
    legacyTemplateEnvelopeAdmission?: never;
}>;

export type AutomationUpsertInput = AutomationLegacyDefinitionInput | AutomationCurrentDefinitionInput;

export type AutomationLegacyUpsertInput = AutomationLegacyDefinitionInput;
export type AutomationCurrentUpsertInput = AutomationCurrentDefinitionInput;

type AutomationPatchCommon = AutomationDispatchInput & Readonly<{
    name?: string;
    description?: string | null;
    enabled?: boolean;
    restrictedArmingGrant?: import('@happier-dev/protocol/automations/automationApiV3').AutomationArmingGrantV1;
    assignments?: ReadonlyArray<AutomationAssignmentInput>;
    workflowDefinitionId?: string | null;
    scopeSessionId?: string | null;
}>;

export type AutomationCurrentPatchInput = AutomationPatchCommon & AutomationCurrentDefinitionContent & Readonly<{
    targetType?: never;
    templateCiphertext?: never;
    legacyTemplateEnvelopeAdmission?: never;
}>;

export type AutomationLegacyPatchInput = AutomationPatchCommon & Readonly<{
    schedule?: AutomationLegacyScheduleInput;
    executionRecipe?: never;
    observationOnly?: never;
    targetType?: AutomationLegacyTargetType;
    templateCiphertext?: string;
    legacyTemplateEnvelopeAdmission?: AutomationLegacyTemplateEnvelopeAdmission;
}>;

export type AutomationPatchInput =
    | AutomationCurrentPatchInput
    | AutomationLegacyPatchInput;

/** Keeps release-compatible definition input distinct from the current recipe writer. */
export function isAutomationCurrentUpsertInput(
    input: AutomationUpsertInput,
): input is AutomationCurrentUpsertInput {
    return input.automationId !== undefined;
}

/** Keeps release-compatible patch semantics distinct from the current recipe writer. */
export function isAutomationCurrentPatchInput(
    input: AutomationPatchInput,
): input is AutomationCurrentPatchInput {
    return input.executionRecipe !== undefined || input.observationOnly !== undefined;
}

export function isAutomationLegacyTargetType(
    targetType: AutomationTargetType | null,
): targetType is AutomationLegacyTargetType {
    return targetType !== null && targetType !== 'execution_run';
}

export type AutomationListItem = Readonly<{
    id: string;
    accountId: string;
    cloudSiteId: string | null;
    cloudJobKind: string | null;
    cloudDataViewId: string | null;
    cloudDataViewRevision: number | null;
    cloudScheduledPostId: string | null;
    cloudMediaHandoffs: import('@prisma/client').Prisma.JsonValue;
    cloudGrowthTarget: import('@prisma/client').Prisma.JsonValue;
    cloudTeamId: string | null;
    workflowDefinitionId: string | null;
    scopeSessionId: string | null;
    priority?: number | null;
    maxConcurrentRuns?: number | null;
    deploymentEnvironmentId?: string | null;
    deploymentPreviewRole?: string | null;
    managedTargetHomeId?: string | null;
    managedTargetManagedId?: string | null;
    managedTargetIndexed?: boolean;
    name: string;
    description: string | null;
    enabled: boolean;
    targetType: AutomationTargetType | null;
    templateCiphertext: string;
    templateVersion: number;
    createdAt: Date;
    updatedAt: Date;
    assignments: ReadonlyArray<{
        machineId: string;
        enabled: boolean;
        priority: number;
        updatedAt?: Date;
    }>;
    triggers: ReadonlyArray<AutomationTriggerItem>;
}>;

/** Batched status projection needs identity and public trigger facts, never recipe content. */
export type AutomationTriggerSummarySource = Pick<AutomationListItem, 'id' | 'accountId' | 'enabled' | 'deploymentEnvironmentId'> & Readonly<{
    triggers: readonly Omit<AutomationTriggerItem, 'definitionEnvelope'>[];
}>;

export type AutomationTriggerItem = Readonly<AutomationActionTriggerColumns & {
    id: string;
    automationId: string;
    kind: AutomationTriggerKind;
    enabled: boolean;
    revision: number;
    deletedAt: Date | null;
    scheduleKind: AutomationScheduleKind | null;
    scheduleExpr: string | null;
    everyMs: number | null;
    timezone: string | null;
    nextRunAt: Date | null;
    /** Absent only on retained/internal projections predating one-time schedules. */
    scheduledAt?: Date | null;
    chartArtifactId?: string | null;
    chartHeaderVersion?: number | null;
    chartBodyVersion?: number | null;
    watchDeadline?: Readonly<{ scheduledAt: Date; nextRunAt: Date | null; remainingOccurrences: number }>;
    eventPluginId: string | null;
    eventLocalId: string | null;
    sourceSelectorId: string | null;
    sourceContractVersion: number | null;
    observationTransport: AutomationObservationTransport | null;
    webhookEndpointId: string | null;
    observationStartsAt: Date | null;
    /** Selected by the full trigger reader for checkpointed-pull enablement. */
    checkpointedPullStartsAt?: Date | null;
    watcherMachineId: string | null;
    watcherMachineInstallationId: string | null;
    watcherPluginId: string | null;
    watcherMaterializationId: string | null;
    /** The trigger's private definition envelope. Every definition read selects it. */
    definitionEnvelope: string | null;
    schedulePolicyEnvelope?: string | null;
    sessionLifecycleEventsJson: string | null;
    sessionLifecycleFilterJson: string | null;
    sessionLifecyclePolicyKind: 'currentTurn' | 'firstMatch' | 'nextMatches' | 'everyMatch' | null;
    sessionLifecycleMatchCount: number | null;
    remainingOccurrences: number | null;
    sourceSessionId: string | null;
    sourceTurnId: string | null;
    sourceRunId?: string | null;
    sourceRunMachineId?: string | null;
    runLifecycleConfigurationJson?: string | null;
    createdAt: Date;
    updatedAt: Date;
    /**
     * Retained trigger-side status relation. No current reader projects it —
     * batched status summaries come from the status projection owner — so no
     * select loads it.
     */
    eventSourceStatus?: unknown | null;
}>;

export type AutomationRunItem = Readonly<{
    id: string;
    cloudSiteId: string | null;
    cloudJobKind: string | null;
    cloudScheduledPostId: string | null;
    cloudMediaHandoffs: import('@prisma/client').Prisma.JsonValue;
    cloudGrowthTarget: import('@prisma/client').Prisma.JsonValue;
    cloudTeamId: string | null;
    claimedByWorkerId: string | null;
    originKind: 'automation';
    automationId: string;
    /** Scoped Workflow context does not change the Run's Automation cause. */
    originSessionId: string | null;
    /** The computer its preset made for this Run or gave it. */
    managedCreationId?: string | null;
    /** Persisted admission document selected by automationRunItemSelect. */
    admittedPresetPlacement: unknown;
    accountId: string;
    state: AutomationRunState;
    triggerId: string | null;
    /** Exact current trigger absence, batch-derived by the Run read owner. */
    triggerRetired?: boolean;
    causeKind: AutomationRunCauseKind;
    causeTriggerKind: AutomationTriggerKind | null;
    causeTriggerRevision: number | null;
    causeOccurredAt: Date | null;
    causeEventPluginId: string | null;
    causeEventLocalId: string | null;
    causeScheduledFor: Date | null;
    causeScheduleTimezone: string | null;
    causeSessionLifecycleEvent: AutomationSessionLifecycleEvent | null;
    causeSourceSessionId: string | null;
    causeSourceTurnId: string | null;
    causeSourceProjectId: string | null;
    causeRunLifecycleEvidenceJson: string | null;
    causeActionEvidenceJson: string | null;
    causeOriginRunId: string | null;
    causeSessionLifecycleRequestId: string | null;
    causeSessionLifecycleRequestKind: 'permission' | 'user_action' | null;
    causeSessionLifecycleAttentionKind: 'decision' | 'approval' | 'blocked' | null;
    causeSessionLifecyclePolicyKind: 'currentTurn' | 'firstMatch' | 'nextMatches' | 'everyMatch' | null;
    causeSessionLifecycleConfiguredCount: number | null;
    occurrenceKey: string | null;
    legacyManualIdempotencyKey: string | null;
    occurrenceEvidenceEqualityTag: string | null;
    causeSourceSelectorId: string | null;
    triggerEvidenceEnvelope: string | null;
    executionInputEnvelope: string | null;
    workflowCustodyState?: 'pending' | 'settled' | null;
    /** Null until a Workflow Run is initialized; selected by `automationRunItemSelect`. */
    workflowAcceptedSnapshotEnvelope?: string | null;
    executionDispatchState: AutomationExecutionDispatchState | null;
    executionAttempt: number;
    executionDispatchCommittedAt: Date | null;
    executionDispatchDueAt: Date | null;
    executionNativeRunId: string | null;
    executionNativeCallId: string | null;
    executionNativeSidechainId: string | null;
    resultEnvelope: string | null;
    replyContextEnvelope: string | null;
    replyHandoffActionPluginId: string | null;
    replyHandoffActionLocalId: string | null;
    replyHandoffTargetMachineId: string | null;
    replyHandoffTargetMachineInstallationId: string | null;
    replyHandoffTargetMaterializationId: string | null;
    replyHandoffId: string | null;
    replyHandoffState: AutomationRunReplyHandoffState;
    replyHandoffAttempt: number;
    replyHandoffDueAt: Date | null;
    scheduledAt: Date;
    dueAt: Date;
    claimedAt: Date | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    claimedByMachineId: string | null;
    leaseExpiresAt: Date | null;
    attempt: number;
    revision: number;
    summaryCiphertext: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    producedSessionId: string | null;
    createdAt: Date;
    updatedAt: Date;
}>;

/** The authenticated current-version Run-list row. */
export type AutomationRunV3ListItem =
    Omit<Pick<
        AutomationRunItem,
        | keyof typeof automationRunCauseSelect
        | 'id'
        | 'automationId'
        | 'state'
        | 'workflowCustodyState'
        | 'executionDispatchState'
        | 'executionAttempt'
        | 'errorCode'
        | 'replyHandoffState'
        | 'replyHandoffAttempt'
        | 'replyHandoffDueAt'
        | 'dueAt'
        | 'claimedAt'
        | 'startedAt'
        | 'finishedAt'
        | 'claimedByMachineId'
        | 'leaseExpiresAt'
        | 'attempt'
        | 'revision'
        | 'producedSessionId'
        | 'createdAt'
        | 'updatedAt'
    >, 'state'> & Readonly<{ state: WorkflowRunStateV1; triggerRetired?: boolean }>;


/** One committed Run transition as persisted by the lifecycle owners. */
export type AutomationRunEventRow = Readonly<{
    ts: Date;
    type: string;
    payload: unknown;
}>;

/**
 * The authenticated detail read adds the Run's committed transition history to
 * the canonical Run row. Newest-first as selected; the detail projection is the
 * owner that presents it in ascending order.
 */
export type AutomationRunDetailItem = Omit<AutomationRunItem, 'state'> & Readonly<{
    state: WorkflowRunStateV1;
    events: readonly AutomationRunEventRow[];
    hostedDataViewArtifactId?: string;
    retainedReadinessHold?: AutomationRunReadinessHoldV1;
    accountMode: 'plain' | 'e2ee' | null;
}>;

export type AutomationRunWithAutomation = AutomationRunItem & Readonly<{
    assignments: ReadonlyArray<{ machineId: string; priority: number }>;
    automation: {
        id: string;
        name: string;
        enabled: boolean;
        targetType: AutomationTargetType | null;
        templateCiphertext: string;
    };
}>;
