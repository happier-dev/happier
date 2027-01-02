import { resolveAutomationScheduleOccurrenceTimezone } from '@happier-dev/protocol/automations/automationSchedule';
import { derivePrivateProvisionBrokerIdsV1, namesPrivateProvisionBrokerArmV1, type PrivateProvisionBrokerPressV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import type { Prisma } from "@prisma/client";
import { readSchedulesWithoutKeptSignIn } from "@/app/auth/accountSignIns";
import { storeKeptWorkflowRunAssignment } from "@/app/workflows/pressedWorkflowRunAdmission";
import { RECOVERY_ROTATED_SCHEDULE_REASON, readRecoveryRotatedScheduleSignInsInTx } from "./automationTriggerDispositionStore";
import { matchesAutomationKeptStartPlacement, readAutomationKeptConversationRecipient, readAutomationKeptStartGrant } from "./automationKeptStart";
import { prismaRuntime } from "@/storage/prisma";
import type { WorkflowRunCustodyState } from "@/storage/enums.generated";
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { projectMachineDriveReachDenial, readEffectiveMachineDriveReachInTx, readRestrictedDriveTargetsInTx, type MachineDriveCaller } from '../machines/machineDriveReach';
import { AutomationRunAdmissionCauseSchema, type AutomationRunAdmissionCause, type AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import { AccountArmedWorkflowGrantV1Schema, AutomationCloudDeploymentVersionEffectTargetSchema, AutomationCloudGscTargetSchema, DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND, AutomationRunExecutionInputV1Schema, toAutomationRunExecutionInputV1Origin, type AutomationRunNowBodyV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { readCloudSocialRunTarget, readCloudSocialScheduledPostIds } from './automationCloudSocialTarget';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunTriageSubjectIndexV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { deriveAutomationManualOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { normalizeAutomationTemplateEnvelopeStoredRead } from '@happier-dev/protocol/automations/automationTemplateEnvelope';
import { AutomationEncryptedTriggerEvidenceEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from '@happier-dev/protocol/automations/automationSubjectV1';
import { automationRunExecutionTargetTypeV1, parseAutomationStoredDefinitionExecutionRecipeV1, serializeAutomationRunExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AutomationStoredWorkflowDefinitionV2ReadSchema, parseAutomationObservationOnlyDefinitionV1, parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { automationReplyHandoffIdForRunV1 } from '@happier-dev/protocol/automations/automationReplyHandoffIdentityV1';
import { type AutomationConversationScopedTriggerRefV1 } from '@happier-dev/protocol/automations/result-delivery';
import type { MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { COMPOSER_MESSAGE_PURPOSE_V1, COMPOSER_SESSION_START_PURPOSE_V1, isAutomationComposerPurposeV1, parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';

import { afterTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { publishManagedPresetAcquisitionWakeInTx, publishManagedRunWakeInTx, type AdmittedManagedPresetTarget } from '@/app/machines/managed/managedWake';
import { readManagedWakeTargetBindingsInTx, type readManagedWakeTargetBindingInTx } from '@/app/machines/managed/managedWakeBinding';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { admitScheduledManagedPresetInTx, type ResolvedManagedAcquirePreset } from '@/app/machines/managed/managedAcquire';
import { canManagedControllerAcquirePresetForRequesterV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { choosesComputerAtAdmission, PRESET_MANAGED_BY_OTHER_MEMBER, readAutomationMachinePoolSelection, readPresetsManagedByOtherMembersInTx, type AutomationMachinePoolRefusalCode, type AutomationPresetPoolSelection } from './automationPresetPoolSelection';
import { allowsHostedAutomationReportPreset, projectAdmittedAutomationPresetPlacement, withAdmittedTriggerDefinition } from './automationRunPresetPlacement';
import { readAutomationPriorSchedulePeriodMs, type AutomationScheduleTiming } from './automationSchedulingService';
import { getSessionReviewProjectionIdForRun, invalidateSessionReviewProjectionForRunInTx } from './sessionReviewProjectionInvalidation';
import { deriveBrokerRentalEventIdsV1, type BrokerRentalEventProofV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { queuedScopedWorkflowRunsPublicationWhere } from '@/app/workflows/workflowPublicationAudience';
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { readCurrentCommittedSessionInputMachineTargetForSessionInTx, readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { classifyMachinePresenceAtInstant } from "@/app/presence/machinePresenceAtInstant";
import { resolveMachineAdmissionsInTx, type WorkflowMachineAdmission } from '@/app/machines/machineAccess';
import {
    classifyMachineDaemonPresence,
    getMachineDaemonPresenceInventory,
    type MachineDaemonPresenceSocketServer,
} from '@/app/machines/machineDaemonPresence';
import { acquireAccountEncryptionTransitionFenceInTx, type ReadyAccountEncryptionTransitionFence } from "@/app/encryption/accountEncryptionTransition";
import { readAccountScopedWritesRejectionInTx, type AccountScopedWrite, type AccountScopedWritePolicyChanged } from "@/app/encryption/accountScopedWritePolicy";
import { publishWorkflowRunMachineWakeInTx } from '@/app/workflows/workflowRunMachineRouting';
import { publishOwnedAutomationWorkflowRunSummaryChangeTx, WorkflowRunServiceError } from "@/app/workflows/workflowRunService";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { decodeScheduleTriggerPolicyEnvelopeV1 } from "@/app/workflows/workflowPreflightAndDedupe";
import { isServerFeatureEnabledForHome, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import { projectActivatedScheduledSocialDraftInTx, readGrowthPlacementForAdmissionInTx } from '@/app/growth/growthStore';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { preparePlainCloudWorkflowRun } from '@/app/workflows/settleCloudWorkflowTemplateOutput';
import { freezeCloudGrowthLearningOccurrence } from '@/app/growth/verifiedCloudGrowthJobs';
import { isVerifiedCloudGrowthJobKind, readCloudSeoCrawlTarget } from '@/app/growth/verifiedCloudGrowthJobs';
import { StoredCloudMediaHandoffsSchema } from './automationCloudMediaHandoffs';
import {
    admitAutomationConcurrentRunInTx,
    admitHostedIngressEventInTx,
    HostedGrowthPlacementPlanError,
    requireHostedGrowthPlacementPlanInTx,
} from "@/app/plans/accountPlanEntitlement";
import {
    automationTriggerHasPrivateDefinition,
    readRetainedAutomationRunExecutionInputForWorkflowAdmission,
    validateAutomationStoredContentEnvelopeOuterForMode,
} from "./automationStoredContentRead";

import { readHostedDeploymentVersionOccurrenceKind } from './deploymentVersionCloseOccurrence';
import { automationRunItemSelect } from "./automationPersistenceSelect";
import { isCanonicalScheduleKind } from "./automationSchedulingService";
import {
    automationActionTriggerConfigurationSelect,
    type AutomationActionTriggerColumns,
} from "./automationActionTriggerConfiguration";
import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import { invalidateHostedSavedQueryEditsInTx } from "@/app/dataViews/hostedSavedQueryConsent";
import { automationPullRequestWatchDeadlineId, isPullRequestWatchDeadlineId } from "./automationPullRequestWatch";
import { emitAutomationScheduleWake } from "./automationScheduleWake";
import { matchScopedAutomationConversationTriggersBatchTx } from "./automationConversationTargetVerificationService";
import { applyAutomationRunTerminalEffectsTx, readQueuedAutomationRunsForSupersessionTx, supersedeQueuedAutomationRunsTx } from "./automationRunSucceeded";
import type { WorkflowOverlapAdmissionResultV1 } from "@/app/workflows/workflowPreflightAndDedupe";
import {
    decodeAutomationRunCause,
    encodeAutomationRunCause,
    isAutomationCauseRow,
    projectAutomationOriginRun,
    retainedV2OriginKindForRun,
    type CauseRow,
} from "./automationRunCauseCodec";
import {
    AUTOMATION_RUN_RELEASED_STATES,
    type AutomationRunItem,
} from "./automationTypes";
import {
    emitAutomationRunTransition,
    emitAutomationRunUpdatedToMachineOnly,
    markAutomationRunSummaryChangedTx,
} from "./automationChangePublisher";

import { HOSTED_SQL_CONCURRENCY_UNAVAILABLE, readHostedDataViewAdmissionRefusal } from './automationValidation';

export class AutomationRunAdmissionFeatureDisabledError extends Error {
    readonly code = "feature_disabled";

    constructor() {
        super("feature_disabled");
        this.name = "AutomationRunAdmissionFeatureDisabledError";
    }
}

export type AutomationRunAdmissionIneligibleReason =
    | AutomationMachinePoolRefusalCode
    | typeof PRESET_MANAGED_BY_OTHER_MEMBER
    | "automationNotFound"
    | "automationDisabled"
    | "noEnabledAssignment"
    | "target_unavailable"
    | "machineRequired"
    | "workflow_conversation_unavailable"
    | "triggerNotFound"
    | "triggerDisabled"
    | "triggerRevisionMismatch"
    | "triggerKindMismatch"
    | "watchCompleted"
    | "originRunNotFound"
    | "causeSuppressed"
    | "subjectMismatch"
    | "idempotencyKeyInvalid"
    | "featureDisabled"
    | "definitionInvalid"
    | "automation_rearm_required"
    | "check_now_unsupported"
    | "machine_offline"
    | "account_scoped_write_policy_changed"
    | "observationOnly"
    | "scheduled_occurrence_required"
    | "seo_crawl_definition_changed"
    | "currentness_conflict"
    | "concurrentRunLimitReached"
    | "hostedEventLimitReached"
    | typeof HOSTED_SQL_CONCURRENCY_UNAVAILABLE
    | "planConfigUnavailable";

export type AutomationRunAdmissionResult =
    | Readonly<{ kind: "admitted"; run: AutomationRunItem }>
    | Readonly<{ kind: "rejoined"; run: AutomationRunItem }>
    | Readonly<{ kind: "ineligible"; reason: AutomationRunAdmissionIneligibleReason; writePolicyRefusal?: AccountScopedWritePolicyChanged }>;

export type AutomationRunReplyHandoffAdmission = Readonly<{
    contextEnvelope: string;
    actionPluginId: string;
    actionLocalId: string;
    targetMachineId: string;
    targetMachineInstallationId: string;
    targetMaterializationId: string;
}>;

function sameOccurrenceCause(left: AutomationRunCause, right: AutomationRunCause): boolean {
    // A manual idempotency key identifies the invocation. Retry wall-clock
    // time is not a second immutable fact and must not make that retry collide.
    if (left.kind === "manual" && right.kind === "manual") return true;
    const withoutMutableOccurrenceFields = (cause: AutomationRunCause): unknown => {
        if (cause.kind !== "trigger") return cause;
        if (cause.triggerKind === "action") {
            // Approval replay retains the material request id but may rebuild
            // the host timestamp. Status and safe evidence remain immutable.
            const { triggerRevision: _revision, occurredAt: _timestamp, ...immutableAction } = cause;
            return immutableAction;
        }
        if (cause.triggerKind === "sessionLifecycle" && cause.evidence.event === "costThresholdReached") {
            // Further spend can rediscover the same configured amount for this Session.
            // Keep the first Run's time and turn; neither identifies this occurrence.
            const { triggerRevision: _revision, occurredAt: _timestamp, evidence, ...occurrence } = cause;
            const { sourceTurnId: _turnId, ...sessionEvidence } = evidence;
            return { ...occurrence, evidence: sessionEvidence };
        }
        const { triggerRevision: _mutableRevision, ...immutableOccurrence } = cause;
        if (immutableOccurrence.triggerKind === "schedule") {
            // The first admission owns the calendar zone; it does not identify a due instant.
            return { ...immutableOccurrence, evidence: { scheduledFor: immutableOccurrence.evidence.scheduledFor } };
        }
        return immutableOccurrence;
    };
    return createCanonicalJsonSigningInput(withoutMutableOccurrenceFields(left))
        === createCanonicalJsonSigningInput(withoutMutableOccurrenceFields(right));
}

type RunOccurrenceEvidenceInput = string | Readonly<{
    kind: "serviceDatabaseFinding" | "brokerRentalEvent";
    envelope: Readonly<{ t: "encrypted"; c: string }>;
}>;

export type AutomationRunAdmissionRequest = Readonly<{
    earlySchedulePress?: true;
    automationId: string;
    /** Invocation placement, frozen on this Run rather than the consent definition. */
    runTargetMachineId?: string;
    /** Routing from the admitted lifecycle publisher's own source Session. */
    sourceSessionMachineId?: string;
    now: Date;
    cause: AutomationRunCause;
    /** Effective calendar zone for the occurrence already selected by the scheduler. */
    scheduleTimezone?: string | null;
    /** Timing of the schedule occurrence already selected by the scheduler. */
    schedule?: AutomationScheduleTiming;
    triggerEvidenceEnvelope?: RunOccurrenceEvidenceInput | null;
    executionTriggerEvidenceEnvelope?: string | null;
    workflowSubject?: WorkflowRunTriageSubjectIndexV1;
    occurrenceEvidenceEqualityTag?: string | null;
    predecessorOccurrenceEvidenceEqualityTag?: string;
    /** Current V3 manual retry identity, projected to the canonical occurrence key. */
    manualIdempotencyKey?: string;
    workflowDefinition?: AutomationRunNowBodyV1['workflowDefinition'];
    /** A reading of this exact saved schedule, never a normal manual Run. */
    checkTriggerId?: string;
    privateProvisionPress?: PrivateProvisionBrokerPressV1;
    brokerRentalEvent?: BrokerRentalEventProofV1;
    /** Run now only: the route verified that this Account's person pressed it. */
    invokedByOwner?: true;
    scheduledSocialPostId?: string;
    scheduledSocialDraftRevision?: number;
    socialBrokerPress?: import('@happier-dev/protocol/broker/brokerJobV1').SignedBrokerPressV1;
    expectedCloudSeoTarget?: NonNullable<ReturnType<typeof readCloudSeoCrawlTarget>>;
    /** Set only by the Home deployment receipt publisher, never by an Event observer. */
    homeDeploymentEnvironmentId?: string;
    replyHandoff?: AutomationRunReplyHandoffAdmission;
    /** Host-authenticated PR correspondence, revalidated after the existing scoped lock. */
    scopedConversationTrigger?: AutomationConversationScopedTriggerRefV1 | Omit<AutomationConversationScopedTriggerRefV1, 'pullRequest'>;
    /** Coalesced occurrences settle without acquiring a worker. */
    terminalSkippedReason?: "overlap_coalesced";
    /** The overlap owner already decided whether pending scoped occurrences survive. */
    queuedRunDisposition?: WorkflowOverlapAdmissionResultV1['queuedRunDisposition'];
}>;

function replacesQueuedScopedOccurrences(request: AutomationRunAdmissionRequest, cause: AutomationRunCause): boolean {
    if (request.queuedRunDisposition !== undefined) return request.queuedRunDisposition === 'replace';
    // Causes without a Workflow overlap decision retain their established latest-pending
    // behavior, except immutable Action requests and admitted PR feedback.
    return !((cause.kind === "trigger" && cause.triggerKind === "action")
        || (cause.kind === "conversation" && request.scopedConversationTrigger !== undefined));
}

function parseTriggerEvidenceEnvelope(raw: string | null | undefined): unknown | null {
    if (raw === null || raw === undefined) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return undefined;
    }
}

function readAccountScopedAdmissionCiphertext(raw: RunOccurrenceEvidenceInput | null | undefined): string | null {
    if (typeof raw !== "string") return null;
    const parsed = AutomationEncryptedTriggerEvidenceEnvelopeV1Schema.safeParse(parseTriggerEvidenceEnvelope(raw));
    return parsed.success ? parsed.data.c : null;
}

export function causeCarriesOccurrenceEvidence(cause: AutomationRunCause): cause is Extract<AutomationRunCause,
    { kind: "conversation" } | { kind: "trigger"; triggerKind: "pluginEvent" }> {
    return cause.kind === "conversation" || (cause.kind === "trigger" && cause.triggerKind === "pluginEvent");
}

function triggerEvidenceMatchesCause(
    cause: AutomationRunCause,
    triggerEvidence: unknown | null,
): boolean {
    return causeCarriesOccurrenceEvidence(cause)
        ? triggerEvidence !== null
        : triggerEvidence === null;
}

/**
 * The one persisted occurrence identity for an admission request. Trigger and
 * Conversation causes carry the key their evidence already derived; an
 * idempotent V3 manual invocation derives the canonical manual key so a lost
 * response rejoins the same Run. A non-idempotent invocation has no occurrence
 * key. Retained predecessor rows keep their stored retry column unchanged.
 */
function admissionOccurrenceKey(params: Readonly<{
    automationId: string;
    cause: AutomationRunCause;
    manualIdempotencyKey?: string;
}>): string | null {
    if (params.cause.kind !== "manual") return params.cause.occurrenceKey;
    return params.manualIdempotencyKey
        ? deriveAutomationManualOccurrenceKeyV1({
            automationId: params.automationId,
            idempotencyKey: params.manualIdempotencyKey,
        })
        : null;
}

function occurrenceDiscriminator(params: Readonly<{
    automationId: string;
    cause: AutomationRunCause;
    manualIdempotencyKey?: string;
}>): Prisma.AutomationRunWhereInput | null {
    const occurrenceKey = admissionOccurrenceKey(params);
    if (occurrenceKey !== null) return { automationId: params.automationId, occurrenceKey };
    return null;
}

const {
    workflowAcceptedSnapshotEnvelope: _workflowAcceptedSnapshotEnvelope,
    triggerEvidenceEnvelope: _triggerEvidenceEnvelope,
    executionInputEnvelope: _executionInputEnvelope,
    resultEnvelope: _resultEnvelope,
    resultEnvelopeBytes: _resultEnvelopeBytes,
    replyContextEnvelope: _replyContextEnvelope,
    summaryCiphertext: _summaryCiphertext,
    ...automationRunRejoinProjection
} = automationRunItemSelect;

const automationRunRejoinProbeSelect = {
    ...automationRunRejoinProjection,
    admittedPresetPlacement: true,
    cloudJobKind: true,
    cloudScheduledPostId: true,
    cloudGrowthTarget: true,
} as const;

type AutomationRunRejoinProbeRow = Prisma.AutomationRunGetPayload<{
    select: typeof automationRunRejoinProbeSelect;
}>;

/** Equality is checked after the occurrence key and the immutable cause select a row. */
export function matchesAutomationRunOccurrenceEvidenceEquality(
    retained: string | null,
    admission: Pick<AutomationRunAdmissionRequest, "occurrenceEvidenceEqualityTag" | "predecessorOccurrenceEvidenceEqualityTag">,
): boolean {
    return retained === (admission.occurrenceEvidenceEqualityTag ?? null)
        || (retained !== null && retained === admission.predecessorOccurrenceEvidenceEqualityTag);
}

function findExistingRun(params: Readonly<{
    rows: ReadonlyMap<string, AutomationRunRejoinProbeRow>;
    automationId: string;
    cause: AutomationRunCause;
    manualIdempotencyKey?: string;
    occurrenceEvidenceEqualityTag?: string | null;
    predecessorOccurrenceEvidenceEqualityTag?: string;
}>): AutomationRunRejoinProbeRow | null {
    // The `(automationId, occurrenceKey)` unique is the single rejoin owner,
    // so the key alone selects the candidate row. A same-key row admitted
    // under a different cause is a collision, not a second namespace, and the
    // immutable-evidence check below rejects it.
    const occurrenceKey = admissionOccurrenceKey(params);
    const existing = occurrenceKey === null ? undefined
        : params.rows.get(JSON.stringify([params.automationId, occurrenceKey]));
    if (!existing) return null;
    const decodedCause = decodeAutomationRunCause(existing);
    if (!decodedCause
        || !sameOccurrenceCause(decodedCause, params.cause)
        || !matchesAutomationRunOccurrenceEvidenceEquality(existing.occurrenceEvidenceEqualityTag, params)) {
        throw new Error("Automation occurrence identity collided with different immutable cause evidence");
    }
    return existing;
}

const automationAssignmentMachineSelect = {
    accountId: true,
    installationId: true,
    revokedAt: true,
    replacedByMachineId: true,
    active: true,
    presenceTransitions: true,
    managedResource: { select: { id: true } },
} satisfies Prisma.MachineSelect;

const automationAdmissionDefinitionSelect = {
    id: true,
    accountId: true,
    cloudSiteId: true, cloudJobKind: true, cloudScheduledPostId: true, cloudTeamId: true, cloudMediaHandoffs: true, cloudGrowthTarget: true,
    deploymentEnvironmentId: true,
    cloudDataViewId: true, cloudDataViewRevision: true,
    enabled: true,
    scopeSessionId: true,
    workflowDefinitionId: true,
    targetType: true,
    templateVersion: true,
    templateCiphertext: true,
    updatedAt: true,
    armedWorkflowGrant: true,
    assignments: {
        where: { enabled: true },
        select: {
            machineId: true,
            priority: true,
            machine: { select: automationAssignmentMachineSelect },
        },
        orderBy: [{ priority: "desc" as const }, { machineId: "asc" as const }],
    },
} satisfies Prisma.AutomationSelect;

type AutomationAdmissionDefinitionRow = Prisma.AutomationGetPayload<{
    select: typeof automationAdmissionDefinitionSelect;
}>;
type AutomationAdmissionDefinition = Omit<AutomationAdmissionDefinitionRow, 'assignments'> & Readonly<{
    assignments: readonly (AutomationAdmissionDefinitionRow['assignments'][number] & Readonly<{
        admittedMachineRole?: MachineAccessRoleV1;
        restricted?: true;
        keptStart?: ReturnType<typeof storeKeptWorkflowRunAssignment>;
    }>)[];
}>;

const automationAdmissionTriggerSelect = {
    id: true,
    automationId: true,
    enabled: true,
    revision: true,
    kind: true,
    scheduleKind: true,
    eventPluginId: true,
    eventLocalId: true,
    definitionEnvelope: true,
    schedulePolicyEnvelope: true,
    chartArtifactId: true,
} satisfies Prisma.AutomationTriggerSelect;

type AutomationAdmissionTrigger = Prisma.AutomationTriggerGetPayload<{
    select: typeof automationAdmissionTriggerSelect;
}>;

export type AutomationTriggerAdmissionRef = Readonly<{
    accountId: string;
    automationId: string;
    triggerId: string;
    triggerRevision?: number;
    automationTemplateVersion?: number;
}>;

export async function readEnabledAutomationTriggerRefsInTx(
    tx: Tx,
    refs: readonly AutomationTriggerAdmissionRef[],
): Promise<ReadonlySet<string>> {
    if (refs.length === 0) return new Set();
    const refKeys = new Map(refs.map(ref => [`${ref.accountId}:${ref.automationId}:${ref.triggerId}`, ref]));
    const rows = await tx.automationTrigger.findMany({
        where: {
            id: { in: [...new Set(refs.map(ref => ref.triggerId))] },
            deletedAt: null,
            automation: { deletedAt: null },
        },
        select: {
            id: true,
            automationId: true,
            enabled: true,
            revision: true,
            automation: { select: { accountId: true, enabled: true, templateVersion: true } },
        },
    });
    return new Set(rows.flatMap(row => {
        const key = `${row.automation.accountId}:${row.automationId}:${row.id}`;
        const expected = refKeys.get(key);
        return row.automation.enabled && row.enabled && expected
            && (expected.triggerRevision === undefined || row.revision === expected.triggerRevision)
            && (expected.automationTemplateVersion === undefined || row.automation.templateVersion === expected.automationTemplateVersion)
            ? [key] : [];
    }));
}

function watchDeadlineId(request: AutomationRunAdmissionRequest, cause: AutomationRunCause): string | undefined {
    if (cause.kind === "conversation" && cause.triggerId && request.scopedConversationTrigger) {
        return automationPullRequestWatchDeadlineId(cause.triggerId);
    }
    if (cause.kind === "trigger" && cause.triggerKind === "schedule" && isPullRequestWatchDeadlineId(cause.triggerId)) {
        return cause.triggerId;
    }
}

type NewAutomationRunQualification =
    | Readonly<{ runTargetMachineId: string }>
    | Extract<AutomationRunAdmissionResult, { kind: "ineligible" }>;

type QualifyNewAutomationRuns = (
    requests: readonly AutomationRunAdmissionRequest[],
    triggers: ReadonlyMap<string, AutomationAdmissionTrigger & AutomationActionTriggerColumns>,
) => Promise<ReadonlyMap<AutomationRunAdmissionRequest, NewAutomationRunQualification>>;

type ManagedWakeBindings = ReadonlyMap<string, Awaited<ReturnType<typeof readManagedWakeTargetBindingInTx>>>;

type PreparedAutomationRunAdmission = Readonly<{
    request: AutomationRunAdmissionRequest;
    removedSocialTarget?: true;
    storedTriggerEvidenceEnvelope: string | null;
    cause: AutomationRunAdmissionCause;
    executionInputEnvelope: string | null;
    triggerDefinitionEnvelope: string | null;
    chartCheckArtifactId?: string;
    workflowDefinitionEnvelope: string | null;
    reportOnly?: true;
    selectedSessionId?: string;
    cloudLearning?: NonNullable<Awaited<ReturnType<typeof freezeCloudGrowthLearningOccurrence>>>;
    automation: Omit<AutomationAdmissionDefinition, 'assignments'> & Readonly<{
        assignments: readonly Readonly<{ machineId: string; priority: number; admittedMachineRole?: MachineAccessRoleV1;
            keptStart?: ReturnType<typeof storeKeptWorkflowRunAssignment>;
            machine: Readonly<{ accountId: string; installationId: string | null }> }>[];
    }>;
    presetTarget?: AdmittedManagedPresetTarget;
    scheduledPreset?: ResolvedManagedAcquirePreset;
    admittedWakeBindings?: ManagedWakeBindings;
    /** The Machine Pool the preset's new computer is made for. */
    presetPoolId?: string;
    terminal: { state: "skipped"; errorCode: "bot_paused" | "no_work" | "overlap_coalesced" | "source_unavailable"
        | HostedGrowthPlacementPlanError['code'] }
        | { state: "missed"; errorCode: "machine_offline" | "machine_presence_at_due_unavailable" }
        | { state: "failed"; errorCode: "data_view_revision_invalidated" | AutomationRunAdmissionIneligibleReason }
        | null;
}>;

type PreparedAutomationRunAdmissionResult =
    | AutomationRunAdmissionResult
    | Readonly<{ kind: "prepared"; admission: PreparedAutomationRunAdmission }>;

export type PreloadedAutomationAdmissionTrigger = AutomationAdmissionTrigger & Readonly<{
    scopeSessionId: string | null;
}>;

export function toPreloadedAdmissionTrigger(
    trigger: Omit<AutomationAdmissionTrigger, "chartArtifactId" | "definitionEnvelope" | "eventPluginId" | "eventLocalId" | "schedulePolicyEnvelope">
        & Partial<Pick<AutomationAdmissionTrigger, "chartArtifactId" | "definitionEnvelope" | "eventPluginId" | "eventLocalId" | "schedulePolicyEnvelope">> & Readonly<{
        automation: { scopeSessionId: string | null };
    }>,
): PreloadedAutomationAdmissionTrigger {
    // An Event's saved definition holds its approval choice, which its Run keeps.
    const { id, automationId, enabled, revision, kind, scheduleKind, chartArtifactId = null, eventPluginId = null, eventLocalId = null,
        definitionEnvelope = null, schedulePolicyEnvelope = null } = trigger;
    return { id, automationId, enabled, revision, kind, scheduleKind, chartArtifactId: kind === "schedule" ? chartArtifactId : null, eventPluginId, eventLocalId, definitionEnvelope, schedulePolicyEnvelope,
        scopeSessionId: trigger.automation.scopeSessionId };
}

type ParsedAutomationTemplate =
    | Readonly<{
        kind: "workflow";
        recipe: Extract<ReturnType<typeof parseAutomationStoredWorkflowDefinitionRecipeV2>, { kind: "available" }>["recipe"];
    }>
    | Readonly<{
        kind: "execution";
        recipe: Extract<ReturnType<typeof parseAutomationStoredDefinitionExecutionRecipeV1>, { kind: "available" }>["recipe"];
    }>
    | Readonly<{ kind: "observationOnly" }>
    | Readonly<{ kind: "other" }>;

function parseAutomationTemplateOnce(templateCiphertext: string): ParsedAutomationTemplate {
    const workflow = parseAutomationStoredWorkflowDefinitionRecipeV2(templateCiphertext);
    if (workflow.kind === "available") return { kind: "workflow", recipe: workflow.recipe };
    if (parseAutomationObservationOnlyDefinitionV1(templateCiphertext) !== null) {
        return { kind: "observationOnly" };
    }
    const execution = parseAutomationStoredDefinitionExecutionRecipeV1(templateCiphertext);
    if (execution.kind === "available") return { kind: "execution", recipe: execution.recipe };
    return { kind: "other" };
}

/**
 * Machine reach for an Agent's saved Workflow Run Now, decided once when Home
 * admits the Agent's request and before any approval prompt. A preset acquires
 * a new Machine; otherwise every enabled assignment must be within reach.
 */
export async function readAutomationRunNowMachineReachRefusalInTx(tx: Tx, input: Readonly<{
    accountId: string;
    automationId: string;
    callerMachineId: MachineDriveCaller;
}>) {
    const automation = await tx.automation.findFirst({
        where: { id: input.automationId, accountId: input.accountId, deletedAt: null },
        select: { templateCiphertext: true, assignments: { where: { enabled: true }, select: { machineId: true } } },
    });
    if (!automation) return null;
    const parsed = parseAutomationTemplateOnce(automation.templateCiphertext);
    const policy = await readEffectiveMachineDriveReachInTx(tx, input.callerMachineId);
    if (parsed.kind === "workflow" && choosesComputerAtAdmission(parsed.recipe)) {
        return projectMachineDriveReachDenial(policy, input.callerMachineId, null);
    }
    const targets = automation.assignments.map((assignment: Readonly<{ machineId: string }>) => assignment.machineId);
    const restrictedTargets = await readRestrictedDriveTargetsInTx(tx, policy, input.callerMachineId, targets);
    for (const machineId of targets) {
        const refusal = projectMachineDriveReachDenial(policy, input.callerMachineId, machineId, restrictedTargets);
        if (refusal) return refusal;
    }
    return null;
}

function isSessionLifecycleCause(cause: AutomationRunCause): boolean {
    return cause.kind === "trigger"
        && cause.triggerKind === "sessionLifecycle";
}

/** The same definition-to-frozen-input owner serves new admission and safe predecessor claims. */
export function freezeAutomationRunInput(params: Readonly<{
    definition: Pick<AutomationAdmissionDefinition, "targetType" | "templateVersion" | "templateCiphertext">;
    cause: AutomationRunCause;
    assignmentMachineIds: readonly string[];
    triggerEvidenceEnvelope: string | null | undefined;
    parsedTemplate?: ParsedAutomationTemplate;
    workflowDefinition?: AutomationRunNowBodyV1['workflowDefinition'];
}>): Readonly<{ kind: "available"; executionInputEnvelope: string; workflowDefinitionEnvelope: string | null; reportOnly?: true }>
    | Readonly<{ kind: "ineligible"; reason: "definitionInvalid" }> {
    const automation = params.definition;
    const cause = params.cause;
    const triggerEvidence = parseTriggerEvidenceEnvelope(params.triggerEvidenceEnvelope);
    const executionRecipe = params.parsedTemplate !== undefined
        ? (params.parsedTemplate.kind === "execution" ? params.parsedTemplate.recipe : null)
        : (() => {
            const parsed = parseAutomationStoredDefinitionExecutionRecipeV1(automation.templateCiphertext);
            return parsed.kind === "available" ? parsed.recipe : null;
        })();
    if (executionRecipe !== null) {
        if (
            params.workflowDefinition !== undefined
            || executionRecipe.templateVersion !== automation.templateVersion
            || executionRecipe.triggerEvidence !== null
            || automationRunExecutionTargetTypeV1(executionRecipe.target) !== automation.targetType
            || triggerEvidence === undefined
            || !triggerEvidenceMatchesCause(cause, triggerEvidence)
        ) return { kind: "ineligible", reason: "definitionInvalid" };
        const frozen = serializeAutomationRunExecutionRecipeV1({
            ...executionRecipe,
            triggerEvidence,
            assignmentMachineIds: [...params.assignmentMachineIds],
        });
        return frozen.kind === "available"
            ? { kind: "available", executionInputEnvelope: frozen.serialized, workflowDefinitionEnvelope: null }
            : { kind: "ineligible", reason: "definitionInvalid" };
    }
    const workflowRecipe = params.parsedTemplate !== undefined
        ? (params.parsedTemplate.kind === "workflow" ? params.parsedTemplate.recipe : null)
        : (() => {
            const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(automation.templateCiphertext);
            return parsed.kind === "available" ? parsed.recipe : null;
        })();
    if (workflowRecipe !== null) {
        if (
            workflowRecipe.templateVersion !== automation.templateVersion
            || workflowRecipe.triggerEvidence !== null
            || automation.targetType !== null
            || triggerEvidence === undefined
            || !triggerEvidenceMatchesCause(cause, triggerEvidence)
        ) return { kind: "ineligible", reason: "definitionInvalid" };
        const replacement = params.workflowDefinition;
        if (replacement !== undefined) {
            if (cause.kind !== "manual" || replacement.templateVersion !== automation.templateVersion
                || replacement.envelope.t !== workflowRecipe.workflow.t || workflowRecipe.privateProvisionArm) {
                return { kind: "ineligible", reason: "definitionInvalid" };
            }
            if (replacement.envelope.t === "plain") {
                const supplied = replacement.envelope.v;
                const saved = workflowRecipe.workflow.t === "plain" ? workflowRecipe.workflow.v : null;
                if (!isJsonObject(supplied) || !isJsonObject(saved)
                    || !AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(supplied).success) {
                    return { kind: "ineligible", reason: "definitionInvalid" };
                }
                const { inputs: _nextInputs, ...nextDefinition } = supplied;
                const { inputs: _savedInputs, ...savedDefinition } = saved;
                if (!isDeepStrictEqual(nextDefinition, savedDefinition)) {
                    return { kind: "ineligible", reason: "definitionInvalid" };
                }
            }
        }
        const workflowDefinitionEnvelope = createCanonicalJsonSigningInput(replacement?.envelope ?? workflowRecipe.workflow);
        return { kind: "available", executionInputEnvelope: workflowDefinitionEnvelope, workflowDefinitionEnvelope,
            ...(workflowRecipe.reportOnly ? { reportOnly: true } : {}) };
    }
    if (params.workflowDefinition !== undefined) return { kind: "ineligible", reason: "definitionInvalid" };
    const legacyCause = cause.kind === "manual" || (cause.kind === "trigger" && cause.triggerKind === "schedule");
    let legacyTemplate: unknown;
    try { legacyTemplate = JSON.parse(automation.templateCiphertext); } catch { legacyTemplate = null; }
    const retainedTemplate = normalizeAutomationTemplateEnvelopeStoredRead(legacyTemplate);
    if (
        !legacyCause
        || automation.targetType === null
        || automation.targetType === "execution_run"
        || triggerEvidence !== null
        || retainedTemplate === null
    ) return { kind: "ineligible", reason: "definitionInvalid" };
    const origin = toAutomationRunExecutionInputV1Origin(cause);
    if (!origin) return { kind: "ineligible", reason: "definitionInvalid" };
    return {
        kind: "available",
        executionInputEnvelope: JSON.stringify(AutomationRunExecutionInputV1Schema.parse({
            kind: "happier_automation_run_execution_input_v1",
            targetType: automation.targetType,
            templateVersion: automation.templateVersion,
            templateCiphertext: automation.templateCiphertext,
            origin,
        })),
        workflowDefinitionEnvelope: null,
    };
}

/** Prepares first-freeze bytes; only the existing claim CAS may commit them. */
export async function prepareUnstartedPredecessorInputTx(tx: Tx, params: Readonly<{
    accountId: string;
    candidate: CauseRow & Readonly<{ automationId: string | null }>;
    accountMode: "plain" | "e2ee";
    assignmentMachineIds: readonly string[];
}>) {
    const candidate = params.candidate;
    if (!isAutomationCauseRow(candidate)) return null;
    const cause = decodeAutomationRunCause(candidate);
    if (!cause) return null;
    const definition = await tx.automation.findFirst({
        where: { id: candidate.automationId, accountId: params.accountId },
        select: { targetType: true, templateVersion: true, templateCiphertext: true },
    });
    if (!definition) return null;
    const frozen = freezeAutomationRunInput({
        definition,
        cause,
        assignmentMachineIds: params.assignmentMachineIds,
        triggerEvidenceEnvelope: null,
    });
    if (frozen.kind !== "available") return null;
    if (frozen.workflowDefinitionEnvelope !== null) {
        const definition = validateAutomationStoredContentEnvelopeOuterForMode({
            raw: frozen.workflowDefinitionEnvelope, mode: params.accountMode,
        });
        return definition.kind === "available" ? { ...frozen, predecessorInput: null } : null;
    }
    const predecessorInput = readRetainedAutomationRunExecutionInputForWorkflowAdmission({
        raw: frozen.executionInputEnvelope, mode: params.accountMode,
        retainedV2OriginKind: retainedV2OriginKindForRun(candidate),
    });
    // Null when this Account's mode can't read the retained template; the claim owner settles that.
    return { ...frozen, predecessorInput };
}

export function readManualCheckTriggerRefusal(
    trigger: Pick<AutomationAdmissionTrigger, "automationId" | "kind" | "enabled" | "schedulePolicyEnvelope"> | undefined,
    automationId: string,
    now: Date,
): "check_now_unsupported" | "triggerDisabled" | undefined {
    if (!trigger || trigger.automationId !== automationId || trigger.kind !== "schedule") return "check_now_unsupported";
    if (!trigger.enabled || (decodeScheduleTriggerPolicyEnvelopeV1(trigger.schedulePolicyEnvelope).pausedUntil ?? 0) > now.getTime()) {
        return "triggerDisabled";
    }
}

function prepareAutomationRunAdmission(params: Readonly<{
    request: AutomationRunAdmissionRequest;
    cause: AutomationRunAdmissionCause;
    automationsById: ReadonlyMap<string, AutomationAdmissionDefinition>;
    triggersById: ReadonlyMap<string, AutomationAdmissionTrigger>;
    oneTimeWakeBindings: ManagedWakeBindings;
    selectedScheduleAssignment?: AutomationAdmissionDefinition["assignments"][number] | null;
    recoveryEndedScheduleSignIn: boolean;
    scopedConversationMatches: boolean;
    placement: Extract<ParsedAutomationTemplate, { kind: 'workflow' }>['recipe']['placement'];
    checkNowReadyMachineIds: ReadonlySet<string>;
    runTargetAdmissions: readonly (WorkflowMachineAdmission | undefined)[] | undefined;
    assignmentAccessDenied: Readonly<{ some: boolean; all: boolean }>;
    pausedBotSessionIds: ReadonlySet<string>;
    parsedTemplate?: ParsedAutomationTemplate;
    presetPlacement?: Readonly<{ kind: "admitted"; target: AdmittedManagedPresetTarget; scheduledPreset?: ResolvedManagedAcquirePreset }
        | { kind: "unavailable"; reason: AutomationRunAdmissionIneligibleReason }>;
    /** The Machine Pool that chooses this Run's computer. Its refusal is a Run the person can see. */
    poolId?: string;
    cloudLearning: NonNullable<Awaited<ReturnType<typeof freezeCloudGrowthLearningOccurrence>>> | undefined;
    cloudPlacementRefusal: 'target_unavailable' | 'data_view_revision_invalidated' | typeof HOSTED_SQL_CONCURRENCY_UNAVAILABLE | null;
}>): PreparedAutomationRunAdmissionResult {
    const cause = params.cause;
    const automation = params.automationsById.get(params.request.automationId);
    if (!automation) return { kind: "ineligible", reason: "automationNotFound" };
    if (!automation.enabled) return { kind: "ineligible", reason: "automationDisabled" };
    if (isAutomationComposerPurposeV1(automation.workflowDefinitionId)
        && (cause.kind !== "trigger" || cause.triggerKind !== "schedule")) {
        return { kind: "ineligible", reason: "scheduled_occurrence_required" };
    }
    const checkTriggerId = params.request.checkTriggerId;
    const checkNow = checkTriggerId !== undefined;
    if (checkNow) {
        const refusal = cause.kind === "manual"
            ? readManualCheckTriggerRefusal(params.triggersById.get(checkTriggerId), params.request.automationId, params.request.now)
            : "check_now_unsupported";
        if (refusal) return { kind: "ineligible", reason: refusal };
    }
    const cloud = automation.cloudJobKind !== null;
    if (checkNow && cloud) {
        return { kind: "ineligible", reason: "check_now_unsupported" };
    }
    if (checkNow && (params.parsedTemplate?.kind !== "workflow"
        || params.placement !== undefined || choosesComputerAtAdmission(params.parsedTemplate.recipe))) {
        return { kind: "ineligible", reason: "check_now_unsupported" };
    }
    const requestedSocialPost = params.request.scheduledSocialPostId;
    if (requestedSocialPost !== undefined && (cause.kind !== 'manual' || automation.cloudJobKind !== 'social_publish')) {
        return { kind: 'ineligible', reason: 'definitionInvalid' };
    }
    let socialPost = automation.cloudScheduledPostId;
    let socialTargets = automation.cloudGrowthTarget;
    let cloudMedia = automation.cloudMediaHandoffs;
    let removedSocialTarget = false;
    const cloudPlacementRefusal = params.cloudPlacementRefusal;
    if (cloud) {
        if (cloudPlacementRefusal && cloudPlacementRefusal !== 'data_view_revision_invalidated') {
            return { kind: 'ineligible', reason: cloudPlacementRefusal };
        }
        if (automation.cloudJobKind === 'seo_crawl') {
            const target = readCloudSeoCrawlTarget(automation.cloudGrowthTarget);
            const scheduled = cause.kind === 'trigger' && cause.triggerKind === 'schedule';
            const expected = params.request.expectedCloudSeoTarget;
            const deployed = cause.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
                && params.request.homeDeploymentEnvironmentId !== undefined
                && automation.deploymentEnvironmentId === params.request.homeDeploymentEnvironmentId;
            if (expected && (!target || target.siteId !== expected.siteId
                || target.baseUrl !== expected.baseUrl || target.maxPages !== expected.maxPages
                || (expected.noSitemapPageLimit !== undefined
                    && (target.noSitemapPageLimit ?? target.maxPages) !== expected.noSitemapPageLimit))) {
                return { kind: 'ineligible', reason: 'seo_crawl_definition_changed' };
            }
            if (!(scheduled || deployed || cause.kind === 'manual') || !target || target.siteId !== automation.cloudSiteId
                || automation.cloudScheduledPostId !== null || automation.cloudTeamId !== null
                || automation.cloudDataViewId !== null || automation.cloudDataViewRevision !== null) {
                return { kind: 'ineligible', reason: 'definitionInvalid' };
            }
        } else if ((cause.kind !== 'trigger' || cause.triggerKind !== 'schedule')
            && !(automation.cloudJobKind === 'social_publish' && cause.kind === 'manual')) {
            return { kind: 'ineligible', reason: 'definitionInvalid' };
        } else if (automation.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND) {
            const target = AutomationCloudDeploymentVersionEffectTargetSchema.safeParse(automation.cloudGrowthTarget);
            if (!target.success || cause.kind !== 'trigger' || cause.triggerKind !== 'schedule'
                || !readHostedDeploymentVersionOccurrenceKind(target.data, cause.triggerId, cause.evidence.scheduledFor) || automation.cloudSiteId !== null) {
                return { kind: 'ineligible', reason: 'definitionInvalid' };
            }
        } else if (automation.cloudJobKind === 'workflow_template') {
            if (!params.cloudLearning || params.cloudLearning.target.siteId !== automation.cloudSiteId
                || automation.cloudScheduledPostId !== null || automation.cloudTeamId !== null
                || automation.cloudDataViewId !== null || automation.cloudDataViewRevision !== null) {
                return { kind: 'ineligible', reason: 'definitionInvalid' };
            }
        } else if (automation.cloudJobKind === 'gsc_sync') {
            const target = AutomationCloudGscTargetSchema.safeParse(automation.cloudGrowthTarget);
            if (!isVerifiedCloudGrowthJobKind(automation.cloudJobKind) || !target.success
                || target.data.siteId !== automation.cloudSiteId
                || automation.cloudScheduledPostId !== null || automation.cloudTeamId !== null
                || automation.cloudDataViewId !== null || automation.cloudDataViewRevision !== null) {
                return { kind: 'ineligible', reason: 'definitionInvalid' };
            }
            const handoffs = StoredCloudMediaHandoffsSchema.safeParse(automation.cloudMediaHandoffs ?? []);
            if (!handoffs.success || handoffs.data.length !== 0) return { kind: 'ineligible', reason: 'definitionInvalid' };
        } else if (automation.cloudJobKind === 'social_publish') {
            const postIds = readCloudSocialScheduledPostIds(automation);
            if (!isVerifiedCloudGrowthJobKind(automation.cloudJobKind)
                || !automation.cloudSiteId || !postIds
                || automation.cloudDataViewId !== null || automation.cloudDataViewRevision !== null) {
                return { kind: 'ineligible', reason: 'definitionInvalid' };
            }
            const handoffs = StoredCloudMediaHandoffsSchema.safeParse(automation.cloudMediaHandoffs ?? []);
            if (!handoffs.success || handoffs.data.some(({ handoff }) => (
                handoff.binding.requesterAccountId !== automation.accountId
                || handoff.binding.teamId !== automation.cloudTeamId
                || !postIds.includes(handoff.binding.scheduledPostId)
                || (cause.kind === 'trigger' && handoff.binding.scheduledAt !== cause.evidence.scheduledFor)
            ))) return { kind: 'ineligible', reason: 'definitionInvalid' };
            if (cause.kind === 'manual') {
                const press = params.request.invokedByOwner && params.request.socialBrokerPress;
                removedSocialTarget = requestedSocialPost !== undefined && !postIds.includes(requestedSocialPost);
                if ((requestedSocialPost === undefined && postIds.length > 1 && (!press || press.request.entries.length !== postIds.length))
                    || (removedSocialTarget && ((!press || !press.request.schedulePermission) || params.request.scheduledSocialDraftRevision === undefined))
                    || (press && requestedSocialPost !== undefined && press.request.entries.length !== 1)) {
                    return { kind: 'ineligible', reason: 'target_unavailable' };
                }
                if (requestedSocialPost !== undefined && (removedSocialTarget || postIds.length > 1)) {
                    socialPost = requestedSocialPost;
                    // A selected press keeps its siblings in the frozen binding so settlement
                    // leaves their schedule in place. The signed press sends the selected post.
                    socialTargets = { additionalScheduledPostIds: postIds.filter(id => id !== requestedSocialPost) };
                    cloudMedia = handoffs.data.filter(({ handoff }) => handoff.binding.scheduledPostId === requestedSocialPost);
                }
            }
        } else if (automation.cloudJobKind === 'data_view_run') {
            if (!automation.cloudDataViewId || automation.cloudDataViewRevision === null
                || automation.cloudSiteId !== null || automation.cloudScheduledPostId !== null) {
                return { kind: 'ineligible', reason: 'definitionInvalid' };
            }
        } else return { kind: 'ineligible', reason: 'definitionInvalid' };
    } else if (automation.cloudSiteId !== null || automation.cloudDataViewId !== null) {
        return { kind: 'ineligible', reason: 'definitionInvalid' };
    }
    if (!cloud && params.parsedTemplate !== undefined) {
        if (params.parsedTemplate.kind === "observationOnly") {
            return { kind: "ineligible", reason: "observationOnly" };
        }
    } else if (!cloud && parseAutomationObservationOnlyDefinitionV1(automation.templateCiphertext) !== null) {
        return { kind: "ineligible", reason: "observationOnly" };
    }
    const botPaused = automation.workflowDefinitionId !== COMPOSER_MESSAGE_PURPOSE_V1
        && cause.kind !== "manual" && automation.scopeSessionId !== null
        && params.pausedBotSessionIds.has(automation.scopeSessionId);
    const keptConversationRecipient = cause.kind === 'conversation' && cause.triggerId === undefined
        ? readAutomationKeptConversationRecipient(automation.armedWorkflowGrant) : null;
    const occurrenceEvidence = params.request.triggerEvidenceEnvelope;
    const storedTriggerEvidenceEnvelope = occurrenceEvidence != null && typeof occurrenceEvidence !== "string"
        ? createCanonicalJsonSigningInput(occurrenceEvidence.envelope)
        : occurrenceEvidence ?? null;
    const keptConversationEvidence = keptConversationRecipient
        ? AutomationEncryptedTriggerEvidenceEnvelopeV1Schema.safeParse(parseTriggerEvidenceEnvelope(storedTriggerEvidenceEnvelope)).data
            ?.installationRecipient : undefined;
    if (params.request.workflowDefinition !== undefined) {
        if (cloud || checkTriggerId !== undefined) {
            return { kind: "ineligible", reason: "definitionInvalid" };
        }
        // A kept start opens its own definition on the computer.
        if (automation.assignments.some(assignment => assignment.restricted || assignment.keptStart)) {
            return { kind: "ineligible", reason: "target_unavailable" };
        }
    }
    const assignmentMayBeFrozen = (assignment: AutomationAdmissionDefinition["assignments"][number]): boolean => {
        if (assignment.restricted && (!assignment.keptStart || !(
            (cause.kind === 'trigger' && cause.triggerKind === 'schedule' && !isPullRequestWatchDeadlineId(cause.triggerId))
            || (cause.kind === 'conversation' && cause.triggerId === undefined
                && (assignment.keptStart.keptStart.encryptionMode === 'plain'
                    || (keptConversationEvidence && 'keptTag' in keptConversationEvidence)))
        ))) return false;
        const availability = classifyMachineAvailabilityState(assignment.machine);
        return availability === "available"
            || (availability === "replaced" && isSessionLifecycleCause(cause));
    };
    const selected = params.selectedScheduleAssignment;
    const availableAssignments = (selected === undefined ? automation.assignments : selected ? [selected] : [])
        .filter(assignmentMayBeFrozen);
    const checkNowAssignments = checkNow
        ? availableAssignments.filter(assignment => params.checkNowReadyMachineIds.has(assignment.machineId))
        : availableAssignments;
    if (checkNow && checkNowAssignments.length === 0) {
        return { kind: "ineligible", reason: "machine_offline" };
    }
    const waitsForComputer = automation.workflowDefinitionId === COMPOSER_MESSAGE_PURPOSE_V1;
    const once = !waitsForComputer && !params.request.earlySchedulePress && cause.kind === "trigger" && cause.triggerKind === "schedule"
        && params.triggersById.get(cause.triggerId)?.scheduleKind === "once";
    const dueBeforeHomeStart = once && automation.workflowDefinitionId === COMPOSER_SESSION_START_PURPOSE_V1
        && cause.kind === "trigger" && cause.triggerKind === "schedule" && cause.evidence.scheduledFor < performance.timeOrigin;
    const presenceAtDue = !dueBeforeHomeStart && once && cause.kind === "trigger" && cause.triggerKind === "schedule"
        ? checkNowAssignments.map(assignment => ({
            assignment,
            presence: params.oneTimeWakeBindings.get(assignment.machineId)?.wakeOnAcceptedMessage
                ? "present" as const
                : classifyMachinePresenceAtInstant(assignment.machine, cause.evidence.scheduledFor),
        }))
        : null;
    const onTimeAssignments = presenceAtDue?.filter(item => item.presence === "present").map(item => item.assignment)
        ?? checkNowAssignments;
    const placement = params.presetPlacement;
    const scheduledPreset = placement?.kind === 'admitted' ? placement.scheduledPreset : undefined;
    // A verified press can authorize the same allocation as a saved trigger.
    const refusesScheduledPreset = scheduledPreset !== undefined
        && (cause.kind === 'manual' ? params.request.invokedByOwner !== true : !cause.triggerId);
    const admittedPreset = placement?.kind === 'admitted' && !refusesScheduledPreset ? placement.target : undefined;
    const missedReason = dueBeforeHomeStart
        ? "machine_presence_at_due_unavailable"
        : !cloud && once && onTimeAssignments.length === 0 && admittedPreset === undefined
            ? presenceAtDue?.some(item => item.presence === "unavailable")
                ? "machine_presence_at_due_unavailable" : "machine_offline"
            : null;
    const target = params.runTargetAdmissions?.[0];
    if (params.placement === 'source_session'
        && (target?.kind !== 'admitted' || target.custodianAccountId !== automation.accountId)) {
        return { kind: "ineligible", reason: "target_unavailable" };
    }
    const hasRunTarget = params.runTargetAdmissions !== undefined;
    const targetAssignments = params.runTargetAdmissions?.flatMap(admission =>
        admission?.kind === 'admitted' && admission.availability === 'available' && admission.effectiveAccessClass !== 'restricted'
            ? [{ machineId: admission.machineId, priority: 0, admittedMachineRole: admission.role,
                machine: { accountId: admission.custodianAccountId, installationId: admission.installationId } }]
            : []) ?? [];
    const usePresetTarget = !hasRunTarget && params.presetPlacement !== undefined;
    // Pool placement supplies eligible reconnecting computers or a terminal refusal.
    // A person's own start is refused at once.
    const neverStarts = usePresetTarget && params.presetPlacement?.kind === "unavailable"
        && (params.presetPlacement.reason === PRESET_MANAGED_BY_OTHER_MEMBER
            || params.presetPlacement.reason === "preset_not_found"
            || params.presetPlacement.reason === "preset_archived"
            || params.presetPlacement.reason === "permission_denied");
    const fixedScheduleAccessDenied = cause.kind === "trigger" && cause.triggerKind === "schedule"
        && !hasRunTarget && !usePresetTarget && params.poolId === undefined
        && params.assignmentAccessDenied.all;
    const recoveryHold = !hasRunTarget && !usePresetTarget && params.poolId === undefined
        && availableAssignments.length === 0 && params.recoveryEndedScheduleSignIn;
    const placementRefusal = recoveryHold ? RECOVERY_ROTATED_SCHEDULE_REASON
        : selected === null ? "workflow_conversation_unavailable"
        : selected === undefined && fixedScheduleAccessDenied ? "permission_denied"
        : cause.kind === "manual" || params.poolId === undefined && !neverStarts ? null
        : params.presetPlacement?.kind === "unavailable" ? params.presetPlacement.reason
        : !usePresetTarget && targetAssignments.length === 0 ? "pool_no_available_machine" as const : null;
    const admissionAutomation: PreparedAutomationRunAdmission['automation'] = {
        ...automation,
        assignments: usePresetTarget ? [] : !hasRunTarget
            ? missedReason !== null ? checkNowAssignments : onTimeAssignments
            : targetAssignments,
    };
    // The select loads only enabled assignments. Replayable causes freeze only
    // presently available machines; every Session-lifecycle occurrence is
    // non-replayable and may retain a reversibly replaced machine so undo can
    // make the already-admitted Run claimable. An empty post-policy snapshot
    // is permanently unclaimable unless an admitted preset target will acquire
    // a sandbox for this Run.
    const terminalSkippedReason = params.request.terminalSkippedReason;
    if (!cloud && !botPaused && !terminalSkippedReason && placementRefusal === null && admissionAutomation.assignments.length === 0) {
        if (usePresetTarget) {
            if (admittedPreset === undefined) {
                return { kind: "ineligible", reason: placement?.kind === 'unavailable' ? placement.reason
                    : refusesScheduledPreset ? PRESET_MANAGED_BY_OTHER_MEMBER : 'target_unavailable' };
            }
        } else {
            if (cause.kind === "manual" && params.assignmentAccessDenied.some) {
                return { kind: "ineligible", reason: "target_unavailable" };
            }
            return { kind: "ineligible", reason: params.placement === 'action_invocation' && cause.kind === "trigger"
                && cause.triggerKind === "action" ? "machineRequired" : "noEnabledAssignment" };
        }
    }
    const sourceTriggerId = cause.kind === "manual" ? checkTriggerId : cause.triggerId;
    const sourceTrigger = sourceTriggerId ? params.triggersById.get(sourceTriggerId) : undefined;
    if (sourceTriggerId) {
        // Conversation preflight is not admission authority: CRUD may commit
        // while this transaction waits for the trigger's existing row lock.
        if (!sourceTrigger || sourceTrigger.automationId !== params.request.automationId) {
            return { kind: "ineligible", reason: "triggerNotFound" };
        }
        if (!sourceTrigger.enabled) return { kind: "ineligible", reason: "triggerDisabled" };
        if (cause.kind === "trigger" && sourceTrigger.revision !== cause.triggerRevision) {
            return { kind: "ineligible", reason: "triggerRevisionMismatch" };
        }
        if ((cause.kind === "trigger" && sourceTrigger.kind !== cause.triggerKind)
            || (cause.kind === "conversation" && !params.scopedConversationMatches)) {
            return { kind: "ineligible", reason: "triggerKindMismatch" };
        }
    }

    const frozen = cloud ? { kind: 'available' as const, executionInputEnvelope: null, workflowDefinitionEnvelope: null, reportOnly: undefined }
        : freezeAutomationRunInput({
        definition: automation,
        cause,
        assignmentMachineIds: admissionAutomation.assignments.map((assignment) => assignment.machineId),
        triggerEvidenceEnvelope: params.request.executionTriggerEvidenceEnvelope ?? storedTriggerEvidenceEnvelope,
        parsedTemplate: params.parsedTemplate,
        workflowDefinition: params.request.workflowDefinition,
    });
    if (frozen.kind === "ineligible") return frozen;

    const workflowDefinitionEnvelope = frozen.workflowDefinitionEnvelope;
    const selectedSessionId = selected && params.parsedTemplate?.kind === "workflow"
        ? params.parsedTemplate.recipe.selectedSessionId : undefined;
    const hostedReport = usePresetTarget && admittedPreset !== undefined && 'hostedAccountId' in admittedPreset;
    return {
        kind: "prepared",
        admission: {
            request: params.request,
            storedTriggerEvidenceEnvelope,
            cause,
            // The queued row must already carry its frozen bytes; the Workflow
            // attachment below changes custody under the same transaction.
            executionInputEnvelope: workflowDefinitionEnvelope ?? frozen.executionInputEnvelope,
            // A check this Home runs keeps the Home's own state there; no computer opens it.
            triggerDefinitionEnvelope: sourceTrigger && automationTriggerHasPrivateDefinition(sourceTrigger)
                && ((cause.kind === "trigger" && workflowDefinitionEnvelope !== null
                    && (cause.triggerKind === "pluginEvent" || cause.triggerKind === "sessionLifecycle"))
                    || (cause.kind === "conversation" && params.scopedConversationMatches))
                ? sourceTrigger.definitionEnvelope
                : null,
            ...(cause.kind === 'trigger' && workflowDefinitionEnvelope !== null && sourceTrigger?.chartArtifactId
                ? { chartCheckArtifactId: sourceTrigger.chartArtifactId } : {}),
            workflowDefinitionEnvelope,
            ...(frozen.reportOnly && automation.scopeSessionId !== null
                && (cause.kind === "trigger" && cause.triggerKind === "schedule" || cause.kind === "manual" && hostedReport)
                ? { reportOnly: true } : {}),
            ...(selectedSessionId === undefined ? {} : { selectedSessionId }),
            automation: { ...admissionAutomation, cloudScheduledPostId: socialPost,
                cloudMediaHandoffs: cloudMedia, cloudGrowthTarget: socialTargets },
            ...(removedSocialTarget ? { removedSocialTarget: true } : {}),
            ...(params.cloudLearning ? { cloudLearning: params.cloudLearning } : {}),
            ...(once && !hasRunTarget ? { admittedWakeBindings: params.oneTimeWakeBindings } : {}),
            ...(usePresetTarget && admittedPreset ? { presetTarget: admittedPreset, scheduledPreset,
                ...(params.poolId ? { presetPoolId: params.poolId } : {}) } : {}),
            terminal: botPaused ? { state: "skipped", errorCode: "bot_paused" }
                : terminalSkippedReason ? { state: "skipped", errorCode: terminalSkippedReason }
                : cloudPlacementRefusal === 'data_view_revision_invalidated' ? { state: "failed", errorCode: cloudPlacementRefusal }
                : placementRefusal !== null ? { state: "failed", errorCode: placementRefusal }
                : missedReason !== null && !hasRunTarget ? { state: "missed", errorCode: missedReason }
                : null,
        },
    };
}

type AutomationRunBatchAdmissionCache = {
    accountFence?: Awaited<ReturnType<typeof acquireAccountEncryptionTransitionFenceInTx>>;
    homeEffectiveEnv?: NodeJS.ProcessEnv;
    concurrentRunUnlimited?: boolean;
    cloudLearningPlanRefusal?: HostedGrowthPlacementPlanError['code'] | null;
};

async function insertPreparedAutomationRunTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    admission: PreparedAutomationRunAdmission;
    batchCache?: AutomationRunBatchAdmissionCache;
}>): Promise<AutomationRunAdmissionResult> {
    const { request, cause, workflowDefinitionEnvelope, storedTriggerEvidenceEnvelope, automation, presetTarget, scheduledPreset } = params.admission;
    let { terminal } = params.admission;
    if (terminal === null && automation.cloudJobKind === 'workflow_template') {
        // New Cloud Learning occurrences in this Account batch share the plan decision.
        let refusal = params.batchCache?.cloudLearningPlanRefusal;
        if (refusal === undefined) {
            const env = params.batchCache?.homeEffectiveEnv ?? await readHomeEffectiveEnv({ tx: params.tx });
            refusal = await requireHostedGrowthPlacementPlanInTx(params.tx, params.accountId, env).then(
                () => null,
                (error: unknown) => {
                    if (error instanceof HostedGrowthPlacementPlanError) return error.code;
                    throw error;
                },
            );
            if (params.batchCache) params.batchCache.cloudLearningPlanRefusal = refusal;
        }
        if (refusal !== null) terminal = { state: 'skipped', errorCode: refusal };
    }
    const botPaused = terminal?.state === 'skipped';
    const executionInputEnvelope = botPaused ? null : params.admission.executionInputEnvelope;
    const triggerId = cause.kind === "manual" ? undefined : cause.triggerId;
    const supersededTriggerId = !terminal && automation.scopeSessionId !== null && triggerId
        && replacesQueuedScopedOccurrences(request, cause) ? triggerId : undefined;
    let pendingRows: Awaited<ReturnType<typeof readQueuedAutomationRunsForSupersessionTx>> | undefined;
    const scheduledFor = cause.kind === 'trigger' && cause.triggerKind === 'schedule' ? cause.evidence.scheduledFor : undefined;
    const requestedPress = cause.kind === 'manual' ? request.privateProvisionPress : undefined;
    const storedArm = !terminal && presetTarget && 'hostedAccountId' in presetTarget
        && automation.armedWorkflowGrant !== null
        ? AccountArmedWorkflowGrantV1Schema.safeParse(automation.armedWorkflowGrant).data : undefined;
    const arm = storedArm?.issuerMode === 'private_provision_broker' ? storedArm.brokerArm : undefined;
    const matchingArm = arm && presetTarget?.homeId === arm.homeId && presetTarget.presetId === arm.presetId
        && arm.accountId === params.accountId && arm.automationId === automation.id
        && arm.templateVersion === automation.templateVersion ? arm : undefined;
    const privateProvisionPress = matchingArm && requestedPress && namesPrivateProvisionBrokerArmV1(requestedPress, matchingArm)
        ? requestedPress : undefined;
    const brokerTime = privateProvisionPress?.pressedAt ?? (matchingArm?.triggerId === triggerId ? scheduledFor : undefined);
    const rental = storedArm?.issuerMode === 'private_provision_broker' && storedArm.brokerRental;
    if (rental && cause.kind === 'manual') return { kind: 'ineligible', reason: 'automation_rearm_required' };
    const matchesRental = storedArm && rental && cause.kind === 'trigger'
        && rental.triggerId === triggerId
        && presetTarget?.homeId === storedArm.homeId && presetTarget.presetId === rental.presetId
        && storedArm.accountId === params.accountId && storedArm.automationId === automation.id
        && storedArm.templateVersion === automation.templateVersion;
    const brokerRentalEvent = request.brokerRentalEvent;
    const occurrence = brokerRentalEvent?.occurrence;
    // An event starts a rented computer only with the occurrence its private Broker signed for the present arm.
    if (occurrence ? !matchesRental || terminal || 'permission' in rental || occurrence.permission.permissionId !== storedArm.armingGrantId
        : rental && !('permission' in rental)) return { kind: 'ineligible', reason: 'automation_rearm_required' };
    const pinnedRunId = occurrence ? deriveBrokerRentalEventIdsV1(occurrence).runId
        : matchingArm && brokerTime !== undefined ? derivePrivateProvisionBrokerIdsV1(matchingArm, brokerTime).runId
        : matchesRental && 'permission' in rental && rental.triggerRevision === cause.triggerRevision && scheduledFor !== undefined
            ? derivePrivateProvisionBrokerIdsV1({ homeId: storedArm.homeId, accountId: params.accountId,
                armId: rental.permission.permissionId }, scheduledFor).runId : null;
    if (pinnedRunId) {
        // A replay, or a press and a schedule at the very same time, shares the Broker's Run.
        const existing = await params.tx.automationRun.findUnique({ where: { id: pinnedRunId }, select: automationRunItemSelect });
        if (existing) {
            const run = projectAutomationOriginRun(existing);
            if (!run) throw new Error('Stored Broker Run has invalid origin correspondence');
            return { kind: 'rejoined', run };
        }
    }
    const dueAt = scheduledFor === undefined || request.earlySchedulePress ? request.now : new Date(scheduledFor);
    const causeFields = encodeAutomationRunCause(cause, request.scheduleTimezone);
    const cloudLearning = !terminal ? params.admission.cloudLearning : undefined;
    const scheduledRunId = !terminal && scheduledPreset ? pinnedRunId ?? randomUUID() : null;
    const runId = pinnedRunId ?? scheduledRunId ?? (cloudLearning || (!botPaused && request.replyHandoff) ? randomUUID() : null);
    const workflowSource = parseWorkflowDefinitionRefV1(automation.workflowDefinitionId);
    let workflowCustodyState: WorkflowRunCustodyState | null = workflowDefinitionEnvelope !== null
        ? (terminal ? "settled" : "pending")
        : null;
    let cloudWorkflow: ReturnType<typeof preparePlainCloudWorkflowRun> | undefined;
    if (workflowCustodyState !== null || cloudLearning) {
        const fence = params.batchCache?.accountFence
            ?? await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, "content");
        if (params.batchCache) params.batchCache.accountFence = fence;
        if (fence.status !== "ready") {
            throw new WorkflowRunServiceError("content_unavailable");
        }
        if (params.admission.reportOnly && params.admission.presetTarget && 'hostedAccountId' in params.admission.presetTarget
            && fence.account.currentness.encryptionMode !== 'plain') {
            throw new WorkflowRunServiceError("content_unavailable");
        }
        if (workflowDefinitionEnvelope !== null) {
            const definitionOuter = validateAutomationStoredContentEnvelopeOuterForMode({
                raw: workflowDefinitionEnvelope,
                mode: fence.account.currentness.encryptionMode,
            });
            if (definitionOuter.kind !== "available") {
                throw new WorkflowRunServiceError(definitionOuter.kind === "modeMismatch" ? "content_unavailable" : "invalid_input");
            }
        } else if (cloudLearning && runId && fence.account.currentness.encryptionMode === 'plain') {
            cloudWorkflow = preparePlainCloudWorkflowRun({ accountId: params.accountId, runId,
                acceptedSnapshot: cloudLearning.accepted });
            workflowCustodyState = 'settled';
        }
    }
    if (!terminal) {
        const homeEffectiveEnv = params.batchCache?.homeEffectiveEnv
            ?? await readHomeEffectiveEnv({ tx: params.tx });
        if (params.batchCache) params.batchCache.homeEffectiveEnv = homeEffectiveEnv;
        if (privateProvisionPress) {
            await acceptHostedTermsOptInInTx(params.tx, {
                accountId: params.accountId, context: 'cloud_machine', env: homeEffectiveEnv,
            });
        }
        if (!params.batchCache?.concurrentRunUnlimited) {
            const concurrentAdmission = await admitAutomationConcurrentRunInTx(
                params.tx, params.accountId, homeEffectiveEnv, request.now,
                supersededTriggerId === undefined ? undefined : async () => {
                    pendingRows = await readQueuedAutomationRunsForSupersessionTx(params.tx, params.accountId, supersededTriggerId);
                    return pendingRows.length;
                },
            );
            if (!concurrentAdmission.ok) {
                return { kind: 'ineligible', reason: concurrentAdmission.error === 'plan_config_unavailable'
                    ? 'planConfigUnavailable' : 'concurrentRunLimitReached' };
            }
            if (params.batchCache && concurrentAdmission.allowance.kind === 'unlimited') {
                params.batchCache.concurrentRunUnlimited = true;
            }
        }
        if (automation.cloudJobKind === 'data_view_run') {
            const eventAdmission = await admitHostedIngressEventInTx(params.tx, {
                accountId: params.accountId, env: homeEffectiveEnv, now: request.now,
            });
            if (!eventAdmission.ok) return { kind: 'ineligible',
                reason: eventAdmission.error === 'plan_config_unavailable'
                    ? 'planConfigUnavailable' : 'hostedEventLimitReached' };
        }
    }
    let managedCreationId: string | undefined;
    if (scheduledRunId && scheduledPreset) {
        try {
            managedCreationId = await admitScheduledManagedPresetInTx(params.tx, { accountId: params.accountId,
                runId: scheduledRunId, selected: scheduledPreset, poolId: params.admission.presetPoolId });
        } catch (error) {
            if (!(error instanceof ManagedMachineError)) throw error;
            if (cause.kind === 'manual') return { kind: 'ineligible', reason: error.code };
            terminal = { state: 'failed', errorCode: error.code };
            if (workflowCustodyState !== null) workflowCustodyState = 'settled';
        }
    }
    const invalidatedReviewSessionIds = scheduledRunId && !managedCreationId || supersededTriggerId === undefined ? new Set<string>() : await supersedeQueuedAutomationRunsTx({
        tx: params.tx,
        accountId: params.accountId,
        triggerId: supersededTriggerId,
        now: request.now,
        pendingRows,
    });
    const schedulePeriodMs = workflowDefinitionEnvelope !== null && terminal === null && request.schedule && scheduledFor !== undefined
        ? readAutomationPriorSchedulePeriodMs(request.schedule, new Date(scheduledFor)) : undefined;
    const sourceArtifactId = workflowDefinitionEnvelope !== null && workflowSource?.kind === "artifact"
        ? workflowSource.artifactId
        : null;
    const manualSocial = cause.kind === 'manual' && automation.cloudJobKind === 'social_publish';
    const socialBrokerPress = manualSocial && request.invokedByOwner ? request.socialBrokerPress : undefined;
    let cloudMediaHandoffs = automation.cloudMediaHandoffs;
    if (manualSocial && automation.cloudScheduledPostId) {
        const postIds = request.scheduledSocialPostId !== undefined
            ? [request.scheduledSocialPostId]
            : readCloudSocialScheduledPostIds(automation) ?? [];
        for (const postId of postIds) {
            const result = await projectActivatedScheduledSocialDraftInTx(params.tx, params.accountId, automation.id,
                postId, request.scheduledSocialDraftRevision, request.scheduledSocialPostId === undefined ? undefined : {
                    removed: params.admission.removedSocialTarget === true,
                    hasMediaHandoffs: Array.isArray(cloudMediaHandoffs) && cloudMediaHandoffs.length > 0,
                    press: socialBrokerPress?.request, siteId: automation.cloudSiteId, teamId: automation.cloudTeamId,
                });
            if (typeof result === 'string') return { kind: 'ineligible', reason: result };
            if (result) cloudMediaHandoffs = result.mediaHandoffs;
        }
    }
    const inserted = await params.tx.automationRun.create({
        data: {
            ...(runId !== null ? { id: runId } : {}),
            ...(managedCreationId ? { managedCreationId } : {}),
            automationId: request.automationId,
            cloudSiteId: automation.cloudSiteId,
            cloudJobKind: automation.cloudJobKind,
            cloudScheduledPostId: automation.cloudScheduledPostId,
            cloudTeamId: automation.cloudTeamId,
            cloudMediaHandoffs: cloudMediaHandoffs ?? prismaRuntime.DbNull,
            cloudGrowthTarget: cloudLearning ?? automation.cloudGrowthTarget ?? prismaRuntime.DbNull,
            ...cloudWorkflow,
            cloudDataViewId: automation.cloudDataViewId,
            cloudDataViewRevision: automation.cloudDataViewRevision,
            automationScopeCaptured: true,
            automationScopeSessionId: automation.scopeSessionId,
            accountId: params.accountId,
            linkedAccountId: params.accountId,
            ...(workflowDefinitionEnvelope !== null || automation.cloudJobKind === 'workflow_template' ? {
                originKind: "automation",
                sourceArtifactId,
                ...(request.checkTriggerId !== undefined
                    ? { subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: request.checkTriggerId }
                    : request.workflowSubject),
            } : {}),
            ...(workflowCustodyState !== null ? { workflowCustodyState } : {}),
            state: terminal?.state ?? "queued",
            ...(terminal ? { finishedAt: request.now, errorCode: terminal.errorCode } : {}),
            ...causeFields,
            ...(request.invokedByOwner ? { causeInvokedByOwner: true } : {}),
            // One derivation owner for the persisted identity and the rejoin
            // probe: the cause codec cannot see a manual invocation's
            // idempotency key, so it writes null and this overrides it.
            occurrenceKey: admissionOccurrenceKey({
                automationId: request.automationId,
                cause,
                manualIdempotencyKey: request.manualIdempotencyKey
                    ?? (automation.cloudJobKind === 'social_publish' && cause.kind === 'manual' ? randomUUID() : undefined),
            }),
            occurrenceEvidenceEqualityTag: request.occurrenceEvidenceEqualityTag ?? null,
            triggerEvidenceEnvelope: storedTriggerEvidenceEnvelope,
            executionInputEnvelope,
            admittedPresetPlacement: withAdmittedTriggerDefinition({
                ...(presetTarget && (!scheduledPreset || managedCreationId)
                    ? { ...projectAdmittedAutomationPresetPlacement(presetTarget, automation.templateVersion, params.admission.presetPoolId),
                        ...(privateProvisionPress ? { privateProvisionPress } : {}),
                        ...(brokerRentalEvent ? { brokerRentalEvent } : {}) }
                    : { kind: 'none', ...(socialBrokerPress ? { socialBrokerPress } : {}) }),
                ...(params.admission.chartCheckArtifactId ? { chartCheckArtifactId: params.admission.chartCheckArtifactId } : {}),
                ...(schedulePeriodMs === undefined ? {} : { schedulePeriodMs }),
                ...(params.admission.reportOnly ? { reportOnly: true } : {}),
                ...(params.admission.selectedSessionId === undefined ? {} : { selectedSessionId: params.admission.selectedSessionId }),
            }, terminal === null ? params.admission.triggerDefinitionEnvelope : null),
            executionDispatchState: null,
            assignments: {
                // Frozen assignment index also serves retained predecessor
                // inputs, which have no embedded assignmentMachineIds.
                create: (botPaused ? [] : automation.assignments).map((assignment) => ({
                    machineId: assignment.machineId,
                    priority: assignment.priority,
                    ...(workflowDefinitionEnvelope !== null
                        ? { admittedMachineInstallationId: assignment.machine.installationId,
                            admittedMachineRole: assignment.admittedMachineRole ?? null,
                            ...(!terminal && assignment.keptStart ? { restrictedRunGrant: assignment.keptStart } : {}),
                        } : {}),
                })),
            },
            scheduledAt: request.now,
            dueAt,
            ...(request.replyHandoff && runId !== null
                ? {
                    replyContextEnvelope: request.replyHandoff.contextEnvelope,
                    replyHandoffActionPluginId: request.replyHandoff.actionPluginId,
                    replyHandoffActionLocalId: request.replyHandoff.actionLocalId,
                    replyHandoffTargetMachineId: request.replyHandoff.targetMachineId,
                    replyHandoffTargetMachineInstallationId: request.replyHandoff.targetMachineInstallationId,
                    replyHandoffTargetMaterializationId: request.replyHandoff.targetMaterializationId,
                    replyHandoffId: automationReplyHandoffIdForRunV1(runId),
                    replyHandoffState: "awaitingResult" as const,
                }
                : {}),
        } satisfies Prisma.AutomationRunUncheckedCreateInput,
        select: automationRunItemSelect,
    });
    const run = projectAutomationOriginRun(inserted);
    if (!run) throw new Error("Admitted Automation Run has invalid origin correspondence");
    if (automation.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND) {
        if (!terminal) afterTx(params.tx, () => publishHomeWorkerWake('growth'));
        return { kind: "admitted", run };
    }
    if (workflowCustodyState !== null || automation.cloudJobKind === "data_view_run") {
        await publishOwnedAutomationWorkflowRunSummaryChangeTx(params.tx, {
            accountId: params.accountId,
            runId: run.id,
            automationId: request.automationId,
            sourceArtifactId,
        });
    }
    const newReviewSessionId = getSessionReviewProjectionIdForRun(run);
    if (newReviewSessionId === null || !invalidatedReviewSessionIds.has(newReviewSessionId)) {
        await invalidateSessionReviewProjectionForRunInTx(params.tx, run);
    }
    const cursor = await markAutomationRunSummaryChangedTx(params.tx, {
        accountId: params.accountId,
        automationId: request.automationId,
        runId: run.id,
    });
    if (terminal) await params.tx.automationRunEvent.create({ data: {
        runId: run.id, ts: request.now, type: `run_${terminal.state}`,
        payload: { errorCode: terminal.errorCode },
    } });
    if (!terminal && automation.cloudJobKind === null) {
        if (presetTarget && !managedCreationId) await publishManagedPresetAcquisitionWakeInTx(params.tx, presetTarget, run.id);
        else if (automation.assignments.some((assignment) => (
            !("managedResource" in assignment.machine) || assignment.machine.managedResource !== null
        ))) {
            await publishManagedRunWakeInTx(params.tx, {
                accountId: params.accountId,
                runId: run.id,
                cursor,
                admittedWakeBindings: params.admission.admittedWakeBindings,
                prefetchedRun: {
                    ...run,
                    assignments: automation.assignments,
                },
            });
        }
    }
    if (!terminal && workflowDefinitionEnvelope !== null) await publishWorkflowRunMachineWakeInTx(params.tx,
        { accountId: params.accountId, run, cursor, admittedTargets: automation.assignments.map(assignment => ({
            machineId: assignment.machineId, custodianAccountId: assignment.machine.accountId,
            ...(assignment.keptStart ? { pressedStart: true } : {}),
        })) });
    afterTx(params.tx, () => {
        if (!terminal && automation.cloudJobKind !== null) publishHomeWorkerWake('growth');
        emitAutomationRunTransition({
            accountId: params.accountId,
            run,
            previousState: null,
            cursor: cursor.resolveCursor(),
        });
        for (const assignment of automation.assignments) {
            if (terminal) continue;
            if (workflowDefinitionEnvelope !== null) continue;
            emitAutomationRunUpdatedToMachineOnly({
                accountId: params.accountId,
                machineId: assignment.machineId,
                run,
                cursor: cursor.resolveCursor(),
            });
        }
    });
    return { kind: "admitted", run };
}

/** Execute portable query chunks sequentially so a single Prisma tx never multiplexes concurrent queries. */
async function collectTxChunks<TItem, TResult>(
    chunks: readonly (readonly TItem[])[],
    readChunk: (chunk: readonly TItem[]) => Promise<readonly TResult[]>,
): Promise<TResult[]> {
    const out: TResult[] = [];
    for (const chunk of chunks) {
        out.push(...await readChunk(chunk));
    }
    return out;
}

/** Lock scoped triggers in sorted ID order without redundant per-row reread queries. */
async function lockScopedAutomationTriggerIdsInTx(
    tx: Tx,
    accountId: string,
    triggerIds: readonly string[],
): Promise<void> {
    if (triggerIds.length === 0) return;
    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider === "postgres" && triggerIds.length > 1 && typeof tx.$queryRawUnsafe === "function") {
        await tx.$queryRawUnsafe(
            'SELECT t."id" FROM "AutomationTrigger" t INNER JOIN "Automation" a ON a."id" = t."automationId" WHERE t."id" = ANY($1::text[]) AND a."accountId" = $2 AND a."scopeSessionId" IS NOT NULL ORDER BY t."id" FOR NO KEY UPDATE OF t',
            triggerIds,
            accountId,
        );
        return;
    }
    for (const chunk of automationPortableQueryChunks({ values: triggerIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.automationTrigger.updateMany({
            where: { id: { in: [...chunk] }, automation: { accountId, scopeSessionId: { not: null } } },
            data: { revision: { increment: 0 } },
        });
    }
}

/**
 * The one admission owner for trigger and direct invocation batches. It
 * rejoins immutable occurrences before mutable checks and freezes the current
 * recipe and assignments for each eligible new occurrence.
 */
export async function admitAutomationRunsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    admissions: readonly AutomationRunAdmissionRequest[];
    /** Pool selection captured before this write transaction; exact controller is re-admitted below. */
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
    /** The caller can replay its write after preparing a newly eligible Pool outside the transaction. */
    onUnpreparedPool?: () => never;
    /** Action matching uses current trigger routing only for occurrences that have no retained Run. */
    qualifyNew?: QualifyNewAutomationRuns;
    /** Triggers already read inside this transaction; unscoped rows skip redundant trigger queries. */
    preloadedTriggers?: ReadonlyMap<string, PreloadedAutomationAdmissionTrigger>;
    /** Caller already verified all occurrence keys are absent in this transaction (trusted only when no new scoped lock wait occurs). */
    knownAbsentOccurrences?: boolean;
    /** Scoped triggers already row-locked in this transaction by the caller. */
    alreadyLockedScopedTriggerIds?: ReadonlySet<string>;
    /** Already-acquired Account encryption transition fence for this transaction attempt. */
    accountFence?: ReadyAccountEncryptionTransitionFence;
    /** Current daemon transport, used only for an authorized immediate computer check. */
    checkNowMachineDaemonPresence?: MachineDaemonPresenceSocketServer;
    /** Cooperative stop check before each new Run insert; stopped positions are omitted from results. */
    shouldStop?: () => boolean;
}>): Promise<readonly AutomationRunAdmissionResult[]> {
    if (params.admissions.length === 0) return [];
    const parsedAdmissions = params.admissions.map((request) => ({
        request,
        cause: AutomationRunAdmissionCauseSchema.parse(request.cause),
    }));
    const supersededTriggerIds = parsedAdmissions.flatMap(({ request, cause }) => {
        if (cause.kind === 'manual' || !cause.triggerId || !replacesQueuedScopedOccurrences(request, cause)) {
            return [];
        }
        const preloaded = params.preloadedTriggers?.get(cause.triggerId);
        if (preloaded && preloaded.scopeSessionId === null) return [];
        return [cause.triggerId];
    });
    const machineIds = parsedAdmissions.flatMap(({ request, cause }) => {
        const machineId = request.runTargetMachineId
            ?? (cause.kind === "trigger" && cause.triggerKind === "action" ? cause.evidence.machineId : undefined);
        return machineId === undefined ? [] : [machineId];
    });
    for (const selection of params.presetPoolSelections?.values() ?? []) {
        if (selection.kind === 'pool_computer') machineIds.push(...selection.machineIds);
    }
    const sessionIds = parsedAdmissions.flatMap(({ cause }) => {
        const sourceSessionId = getSessionReviewProjectionIdForRun(encodeAutomationRunCause(cause));
        return sourceSessionId === null ? [] : [sourceSessionId];
    });
    await acquireWorkflowPublicationLocksInTx(params.tx, { accountId: params.accountId,
        automationIds: [...new Set(params.admissions.map(request => request.automationId))],
        machineIds,
        sessionIds,
        ...(supersededTriggerIds.length ? { runWhere: queuedScopedWorkflowRunsPublicationWhere(params.accountId, supersededTriggerIds) } : {}),
    }, { intent: "exclusive" });
    // The same trigger row also serializes claims. Lock before mutable reads
    // so concurrent admissions observe the incumbent pending reservation.
    const scopedLockCandidates = [...new Set(parsedAdmissions.flatMap(({ request, cause }) => {
        if (cause.kind === "manual" || !cause.triggerId) return [];
        const deadline = watchDeadlineId(request, cause);
        return deadline ? [cause.triggerId, deadline] : [cause.triggerId];
    }))].sort();
    const uncachedScopedLockCandidates = scopedLockCandidates.filter((id) => {
        if (params.alreadyLockedScopedTriggerIds?.has(id)) return false;
        const preloaded = params.preloadedTriggers?.get(id);
        return preloaded === undefined;
    });
    const preloadedScopedToLock = scopedLockCandidates.filter((id) => {
        if (params.alreadyLockedScopedTriggerIds?.has(id)) return false;
        const preloaded = params.preloadedTriggers?.get(id);
        return preloaded !== undefined && preloaded.scopeSessionId !== null;
    });
    const queriedScopedTriggerIds = uncachedScopedLockCandidates.length === 0
        ? []
        : (await collectTxChunks(
            automationPortableQueryChunks({ values: uncachedScopedLockCandidates, bindingsPerValue: 1 }),
            (ids) => params.tx.automationTrigger.findMany({
                where: { id: { in: [...ids] }, automation: { accountId: params.accountId, scopeSessionId: { not: null } } },
                select: { id: true },
            }),
        )).map((row) => row.id);
    const scopedTriggerIds = [...new Set([...preloadedScopedToLock, ...queriedScopedTriggerIds])].sort();
    await lockScopedAutomationTriggerIdsInTx(params.tx, params.accountId, scopedTriggerIds);
    const occurrenceDiscriminators = [...new Map(parsedAdmissions.flatMap(({ request, cause }) => {
        const discriminator = occurrenceDiscriminator({
            automationId: request.automationId,
            cause,
            manualIdempotencyKey: request.manualIdempotencyKey,
        });
        return discriminator === null ? [] : [[JSON.stringify(discriminator), discriminator] as const];
    })).values()];
    // Membership probes fan out with the triggering batch; SQLite's portable
    // bind ceiling is a provider transport fact, never a cap on admitted work.
    const skipExistingOccurrenceProbe = params.knownAbsentOccurrences === true && scopedTriggerIds.length === 0;
    const existingRunRows = skipExistingOccurrenceProbe || occurrenceDiscriminators.length === 0
        ? []
        : await collectTxChunks(
            automationPortableQueryChunks({
                values: occurrenceDiscriminators,
                // Each arm binds `(automationId, occurrenceKey)`. Prisma SQLite
                // also binds Account, originKind, LIMIT and OFFSET, even without
                // an authored limit: 497 arms produce 998 parameters; 498 exceed
                // the compiler's 999-parameter boundary.
                bindingsPerValue: 2,
                fixedBindings: 4,
            }),
            (chunk) => params.tx.automationRun.findMany({
                where: {
                    accountId: params.accountId,
                    originKind: "automation",
                    automationId: { not: null },
                    causeKind: { not: null },
                    OR: [...chunk],
                },
                select: automationRunRejoinProbeSelect,
            }),
        );
    const existingRuns = new Map(existingRunRows.map((row) => {
        if (row.automationId === null || row.occurrenceKey === null || row.causeKind === null) {
            throw new Error("Stored Automation Run has invalid origin correspondence");
        }
        return [JSON.stringify([row.automationId, row.occurrenceKey]), row] as const;
    }));
    const results: AutomationRunAdmissionResult[] = [];
    const rejoinedMatches: Array<{ position: number; runId: string }> = [];
    const newAdmissions = parsedAdmissions.flatMap(({ request, cause }, position) => {
        const existing = findExistingRun({ rows: existingRuns, ...request, cause });
        if (!existing) return [{ request, cause, position }];
        if (cause.kind === 'manual' && existing.cloudJobKind === 'social_publish') {
            const target = readCloudSocialRunTarget(existing);
            const requestedPress = request.invokedByOwner ? request.socialBrokerPress : undefined;
            const differentPress = !isDeepStrictEqual(target?.press, requestedPress);
            const differentTarget = request.scheduledSocialPostId !== undefined
                ? target?.postIds.length !== 1 || target.postIds[0] !== request.scheduledSocialPostId
                : existing.cloudGrowthTarget !== null && (target?.postIds.length ?? 0) <= 1;
            if (differentPress || differentTarget) {
                results[position] = { kind: 'ineligible', reason: 'target_unavailable' };
                return [];
            }
        } else if (cause.kind === 'manual' && request.scheduledSocialPostId !== undefined) {
            results[position] = { kind: 'ineligible', reason: 'target_unavailable' };
            return [];
        }
        rejoinedMatches.push({ position, runId: existing.id });
        return [];
    });
    if (rejoinedMatches.length > 0) {
        const rejoinedIds = [...new Set(rejoinedMatches.map((match) => match.runId))];
        const fullRejoinedRows = await collectTxChunks(
            automationPortableQueryChunks({ values: rejoinedIds, bindingsPerValue: 1, fixedBindings: 1 }),
            (chunk) => params.tx.automationRun.findMany({
                where: { id: { in: [...chunk] } },
                select: automationRunItemSelect,
            }),
        );
        const fullRejoinedById = new Map(fullRejoinedRows.map((row) => {
            const run = projectAutomationOriginRun(row);
            if (!run) throw new Error("Stored Automation Run has invalid origin correspondence");
            return [run.id, run] as const;
        }));
        for (const match of rejoinedMatches) {
            const run = fullRejoinedById.get(match.runId);
            if (!run) throw new Error("Stored Automation Run disappeared during rejoin");
            results[match.position] = { kind: "rejoined", run };
        }
    }
    if (newAdmissions.length === 0) return results;

    const triggerIds = [...new Set(newAdmissions.flatMap(({ request, cause }) => {
        if (cause.kind === "manual") return request.checkTriggerId === undefined ? [] : [request.checkTriggerId];
        if (!cause.triggerId) return [];
        const deadline = watchDeadlineId(request, cause);
        return deadline ? [cause.triggerId, deadline] : [cause.triggerId];
    }))];
    const triggersById = new Map<string, AutomationAdmissionTrigger & AutomationActionTriggerColumns>();
    const triggerIdsToQuery: string[] = [];
    for (const id of triggerIds) {
        const preloaded = !params.qualifyNew ? params.preloadedTriggers?.get(id) : undefined;
        // Reuse preloaded triggers only when unscoped (no post-lock state could have changed).
        if (preloaded && preloaded.scopeSessionId === null) {
            triggersById.set(id, preloaded as AutomationAdmissionTrigger & AutomationActionTriggerColumns);
        } else {
            triggerIdsToQuery.push(id);
        }
    }
    const queriedTriggers = triggerIdsToQuery.length === 0
        ? []
        : await collectTxChunks(
            automationPortableQueryChunks({
                values: triggerIdsToQuery,
                bindingsPerValue: 1,
                fixedBindings: 2,
            }),
            (chunk) => params.tx.automationTrigger.findMany({
                where: { id: { in: [...chunk] }, deletedAt: null, automation: { accountId: params.accountId } },
                select: { ...automationAdmissionTriggerSelect, ...(params.qualifyNew ? automationActionTriggerConfigurationSelect : {}) },
            }),
        );
    for (const trigger of queriedTriggers) {
        triggersById.set(trigger.id, trigger as AutomationAdmissionTrigger & AutomationActionTriggerColumns);
    }
    const qualifications = await params.qualifyNew?.(newAdmissions.map(({ request }) => request), triggersById);
    const eligibleAdmissions = newAdmissions.flatMap(({ request, cause, position }) => {
        const qualification = qualifications?.get(request);
        if (qualification && "kind" in qualification) {
            results[position] = qualification;
            return [];
        }
        return [{ request: qualification ? { ...request, ...qualification } : request, cause, position }];
    });
    if (eligibleAdmissions.length === 0) return results;

    const homeEffectiveEnv = await readHomeEffectiveEnv({ tx: params.tx });
    if (!await isServerFeatureEnabledForHome("workflows", { env: homeEffectiveEnv })) {
        for (const { position } of eligibleAdmissions) {
            results[position] = { kind: "ineligible", reason: "featureDisabled" };
        }
        return results;
    }
    const automationIds = [...new Set(eligibleAdmissions.map(({ request }) => request.automationId))];
    const automations = await collectTxChunks(
        automationPortableQueryChunks({
            values: automationIds,
            bindingsPerValue: 1,
            fixedBindings: 1,
        }),
        (chunk) => params.tx.automation.findMany({
            where: {
                id: { in: [...chunk] },
                accountId: params.accountId,
                deletedAt: null,
            },
            select: automationAdmissionDefinitionSelect,
        }),
    );
    const cloudPlacementReadyBySite = new Map<string, boolean>();
    for (const automation of automations) {
        if (!automation.cloudSiteId || cloudPlacementReadyBySite.has(automation.cloudSiteId)) continue;
        const placement = await readGrowthPlacementForAdmissionInTx(params.tx, params.accountId, automation.cloudSiteId);
        cloudPlacementReadyBySite.set(automation.cloudSiteId, placement?.placement.kind === 'cloud');
    }
    const dataViewIds = [...new Set(automations.flatMap(row => row.cloudDataViewId ? [row.cloudDataViewId] : []))];
    const dataViews = dataViewIds.length === 0 ? [] : await collectTxChunks(
        automationPortableQueryChunks({ values: dataViewIds, bindingsPerValue: 1, fixedBindings: 1 }),
        chunk => params.tx.dataView.findMany({ where: { id: { in: [...chunk] }, accountId: params.accountId },
            select: { id: true, revision: true, sourceKind: true, sourceRef: true, invalidatedAt: true } }),
    );
    const editedDataViews = await invalidateHostedSavedQueryEditsInTx(params.tx, dataViews);
    const dataViewAdmissionsById = new Map(dataViews.map(view => [view.id, {
        revision: view.revision,
        refusal: view.invalidatedAt !== null || editedDataViews.has(view.id)
            ? 'data_view_revision_invalidated' : readHostedDataViewAdmissionRefusal(view.sourceKind),
    }] as const));
    const triggeredAutomationIds = new Set(eligibleAdmissions.flatMap(({ request, cause }) =>
        cause.kind === "manual" ? [] : [request.automationId]));
    const scopedSessionIds = [...new Set(automations.flatMap(row =>
        row.scopeSessionId && triggeredAutomationIds.has(row.id) ? [row.scopeSessionId] : []))];
    // The preparation owner freezes availability according to the cause.
    const parsedTemplatesById = new Map(automations.map((automation) => [
        automation.id,
        parseAutomationTemplateOnce(automation.templateCiphertext),
    ] as const));
    const hostedDeployOnPush = new Map<string, boolean>();
    const workflowRecipes = new Map(automations.flatMap((automation) => {
        const parsed = parsedTemplatesById.get(automation.id);
        if (parsed?.kind !== 'workflow') return [];
        if (parsed.recipe.placement === 'hosted_deploy_on_push') {
            hostedDeployOnPush.set(automation.id, automation.enabled);
            return [];
        }
        return [[automation.id, parsed.recipe] as const];
    }));
    const workflowRunAdmissions = eligibleAdmissions.filter(({ request, position }) => {
        const enabled = hostedDeployOnPush.get(request.automationId);
        if (enabled === undefined) return true;
        // The signed Broker deployment admission owns this push. It must not also create a Workflow Run.
        results[position] = { kind: 'ineligible', reason: !enabled ? 'automationDisabled'
            : request.checkTriggerId !== undefined ? 'check_now_unsupported' : 'target_unavailable' };
        return false;
    });
    if (workflowRunAdmissions.length === 0) return results;
    const manualWorkflowIds = [...new Set(workflowRunAdmissions.flatMap(({ request, cause }) => {
        const workflow = workflowRecipes.get(request.automationId)?.workflow;
        if (cause.kind !== "manual" || !workflow) return [];
        const inline = workflow.t === "plain"
            ? AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(workflow.v).data?.inlineDefinition : undefined;
        // Only a calendar input can use the schedule zone. Named or encrypted definitions are opened later.
        if (inline && !inline.inputs.some(input => typeof input.defaultFrom === "object")) return [];
        return [request.automationId];
    }))];
    const savedSchedules = await collectTxChunks(
        automationPortableQueryChunks({ values: manualWorkflowIds, bindingsPerValue: 1, fixedBindings: 1 }),
        chunk => params.tx.automationTrigger.findMany({
            where: { automationId: { in: [...chunk] }, kind: "schedule", deletedAt: null },
            select: { automationId: true, scheduleKind: true, timezone: true },
        }),
    );
    // Run now identifies the saved Automation. Its schedules supply a zone when they agree.
    const manualScheduleZones = new Map<string, string | null>();
    for (const { automationId, scheduleKind, timezone } of savedSchedules) {
        if (!isCanonicalScheduleKind(scheduleKind)) continue;
        const zone = resolveAutomationScheduleOccurrenceTimezone(scheduleKind, timezone);
        const previous = manualScheduleZones.get(automationId);
        manualScheduleZones.set(automationId, previous === undefined || previous === zone ? zone : null);
    }
    const scopedAutomations = new Set(automations.flatMap(row => row.scopeSessionId ? [row.id] : []));
    const placedAdmissions = workflowRunAdmissions.map(({ request, cause, position }) => {
        const recipe = workflowRecipes.get(request.automationId);
        const placement = recipe?.placement;
        const selectedSessionId = cause.kind === "trigger" && cause.triggerKind === "schedule" && scopedAutomations.has(request.automationId)
            ? recipe?.selectedSessionId : undefined;
        const machineId = selectedSessionId !== undefined ? undefined : placement === "source_session"
            ? cause.kind === "trigger" && cause.triggerKind === "sessionLifecycle" ? request.sourceSessionMachineId : undefined
            : placement === "action_invocation" && cause.kind === "trigger" && cause.triggerKind === "action"
                ? cause.evidence.machineId : request.runTargetMachineId;
        const pool = machineId === undefined ? workflowRecipes.get(request.automationId)?.poolTarget : undefined;
        const poolSelection = pool && (readAutomationMachinePoolSelection(params.presetPoolSelections?.get(request.automationId), pool)
            ?? params.onUnpreparedPool?.()
            ?? { kind: 'pool_unavailable' as const, ...pool, code: 'pool_no_available_machine' as const });
        const runTargetMachineIds = poolSelection?.kind === 'pool_computer' ? poolSelection.machineIds
            : machineId === undefined ? undefined : [machineId];
        return { request: { ...request,
            ...(cause.kind === "manual" && workflowRecipes.has(request.automationId)
                ? { scheduleTimezone: manualScheduleZones.get(request.automationId) ?? null }
                : {}) },
            cause, placement, position, poolSelection, selectedSessionId, runTargetMachineIds };
    });
    const selectedSessionIds = [...new Set(placedAdmissions.flatMap(({ selectedSessionId }) => selectedSessionId ? [selectedSessionId] : []))];
    const selectedSessionRows = await collectTxChunks(
        automationPortableQueryChunks({ values: selectedSessionIds, bindingsPerValue: 1, fixedBindings: 1 }),
        chunk => params.tx.session.findMany({
            where: { id: { in: [...chunk] }, accountId: params.accountId, archivedAt: null },
            select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true },
        }),
    );
    const selectedSessionBindings = selectedSessionRows.flatMap(session => {
        const placement = readStoredSessionMachineBinding(session);
        return placement ? [{ session, placement }] : [];
    });
    const selectedMachineIds = [...new Set(selectedSessionBindings.map(({ placement }) => placement.machineId))];
    const selectedMachines = await collectTxChunks(
        automationPortableQueryChunks({ values: selectedMachineIds, bindingsPerValue: 1, fixedBindings: 0 }),
        chunk => params.tx.machine.findMany({
            where: { id: { in: [...chunk] } },
            select: { id: true, ...automationAssignmentMachineSelect },
        }),
    );
    const pausedSessionRows = await collectTxChunks(
        automationPortableQueryChunks({ values: scopedSessionIds, bindingsPerValue: 1, fixedBindings: 0 }),
        chunk => params.tx.session.findMany({
            where: { id: { in: [...chunk] }, botPausedAt: { not: null } },
            select: { id: true },
        }),
    );
    const machineAdmissions = await resolveMachineAdmissionsInTx(params.tx, { actorAccountId: params.accountId, purpose: 'workflow', requesterStart: { kind: 'kept_workflow' },
        machineIds: [
            ...automations.filter(row => workflowRecipes.has(row.id))
                .flatMap(row => row.assignments.map(assignment => assignment.machineId)),
            ...placedAdmissions.flatMap(({ request, runTargetMachineIds }) => workflowRecipes.has(request.automationId)
                ? runTargetMachineIds ?? [] : []),
            ...selectedMachineIds,
        ] });
    const selectedMachinesById = new Map(selectedMachines.map(({ id, ...machine }) => [id, machine]));
    const selectedAssignmentsBySession = new Map<string, AutomationAdmissionDefinitionRow["assignments"][number]>();
    for (const { session, placement } of selectedSessionBindings) {
        const machine = selectedMachinesById.get(placement.machineId);
        const admission = machineAdmissions.get(placement.machineId);
        if (!machine || admission?.kind !== "admitted" || admission.availability !== "available"
            || admission.installationId === null || admission.effectiveAccessClass === "restricted") continue;
        const target = await readCurrentCommittedSessionInputMachineTargetForSessionInTx(params.tx, session,
            { admitted: { ...admission, installationId: admission.installationId } });
        if (target) selectedAssignmentsBySession.set(session.id, { machineId: target.machineId, priority: 0, machine });
    }
    const selectedAssignmentsByAutomation = new Map(placedAdmissions.flatMap(({ request, selectedSessionId }) =>
        selectedSessionId === undefined ? [] : [[request.automationId, selectedAssignmentsBySession.get(selectedSessionId) ?? null] as const]));
    const pausedBotSessionIds = new Set(pausedSessionRows.map(row => row.id));
    // An ordinary missing sign-in holds its schedule. Recovery rotation ends the due Run with the saved hold reason.
    const scheduledAutomationIds = new Set(placedAdmissions.flatMap(({ request, cause }) =>
        cause.kind === "trigger" && cause.triggerKind === "schedule" ? [request.automationId] : []));
    const signInChecks: Array<{
        automationId: string;
        assignment: AutomationAdmissionDefinitionRow["assignments"][number];
        machineId: string;
        custodianAccountId: string;
        schedule: Readonly<{ updatedAt: Date; armedWorkflowGrant: unknown }>;
    }> = [];
    const keptStarts = new Map(automations.map(row => [row.id, readAutomationKeptStartGrant(row.armedWorkflowGrant)]));
    for (const automation of automations) {
        if (!scheduledAutomationIds.has(automation.id) || !workflowRecipes.has(automation.id)) continue;
        const selected = selectedAssignmentsByAutomation.get(automation.id);
        for (const assignment of selected === undefined ? automation.assignments : selected ? [selected] : []) {
            const admission = machineAdmissions.get(assignment.machineId);
            if (admission?.kind === "admitted" && admission.effectiveAccessClass !== "restricted") {
                signInChecks.push({ automationId: automation.id, assignment, machineId: assignment.machineId, custodianAccountId: admission.custodianAccountId,
                    schedule: { updatedAt: automation.updatedAt,
                        armedWorkflowGrant: keptStarts.get(automation.id) ? null : automation.armedWorkflowGrant } });
            }
        }
    }
    const refusedSignIns = await readSchedulesWithoutKeptSignIn(params.tx, params.accountId, signInChecks);
    const refusedByAutomation = new Map<string, typeof refusedSignIns>();
    for (const refusal of refusedSignIns) {
        const previous = refusedByAutomation.get(refusal.automationId);
        if (previous) previous.push(refusal);
        else refusedByAutomation.set(refusal.automationId, [refusal]);
    }
    const rotationsByTrigger = await readRecoveryRotatedScheduleSignInsInTx(params.tx, placedAdmissions.flatMap(({ request, cause }) =>
        cause.kind === "trigger" && cause.triggerKind === "schedule" && refusedByAutomation.has(request.automationId) ? [cause.triggerId] : []));
    const assignmentsWithoutSignIn = new Set(refusedSignIns.map(({ assignment }) => assignment));
    const selectedScheduleAssignments = new Map([...selectedAssignmentsByAutomation].map(([automationId, assignment]) => {
        const admission = assignment ? machineAdmissions.get(assignment.machineId) : undefined;
        const admitted = assignment && !assignmentsWithoutSignIn.has(assignment) && admission?.kind === "admitted"
            ? { ...assignment, admittedMachineRole: admission.role } : null;
        return [automationId, admitted] as const;
    }));
    const automationsById = new Map(automations.map((automation) => {
        let someAccessDenied = false;
        let deniedAvailableAssignments = 0;
        const assignments = automation.assignments.flatMap(assignment => {
            const availability = classifyMachineAvailabilityState(assignment.machine);
            if (!workflowRecipes.has(automation.id)) {
                return assignment.machine.accountId === params.accountId
                    && availability !== "revoked" ? [assignment] : [];
            }
            const admission = machineAdmissions.get(assignment.machineId);
            if (admission?.kind === "denied" && admission.code === "access_denied") {
                someAccessDenied = true;
                if (availability === "available") deniedAvailableAssignments += 1;
            }
            if (admission?.kind !== "admitted" || assignmentsWithoutSignIn.has(assignment) || availability === "revoked") return [];
            const grant = keptStarts.get(automation.id);
            const restricted = admission.effectiveAccessClass === 'restricted';
            const keptStart = restricted && grant && grant.accountId === params.accountId && grant.automationId === automation.id
                && admission.installationId !== null && matchesAutomationKeptStartPlacement(grant, admission)
                ? storeKeptWorkflowRunAssignment({ v: 1, homeId: grant.homeId, automationId: grant.automationId,
                    actorAccountId: params.accountId, custodianAccountId: admission.custodianAccountId,
                    machineId: admission.machineId, installationId: admission.installationId, role: admission.role,
                    encryptionMode: grant.keptMaterial.mode, tokenEpoch: grant.tokenEpoch })
                : undefined;
            return [{ ...assignment, admittedMachineRole: admission.role, machine: { ...assignment.machine, installationId: admission.installationId,
                accountId: admission.custodianAccountId }, ...(restricted ? { restricted: true as const, keptStart } : {}) }];
        });
        return [automation.id, {
            ...automation,
            assignments,
            assignmentAccessDenied: {
                some: someAccessDenied,
                all: deniedAvailableAssignments > 0 && deniedAvailableAssignments === automation.assignments.length,
            },
        }];
    }));
    const checkNowMachineIds = [...new Set(placedAdmissions.flatMap(({ request }) => {
        if (request.checkTriggerId === undefined) return [];
        const recipe = workflowRecipes.get(request.automationId);
        if (!recipe || recipe.placement !== undefined || choosesComputerAtAdmission(recipe)) return [];
        return automationsById.get(request.automationId)?.assignments.map(assignment => assignment.machineId) ?? [];
    }))];
    const checkNowReadyMachineIds = new Set<string>();
    if (params.checkNowMachineDaemonPresence && checkNowMachineIds.length > 0) {
        const daemonPresence = await getMachineDaemonPresenceInventory({
            accountId: params.accountId,
            io: params.checkNowMachineDaemonPresence,
            machineIds: checkNowMachineIds,
        });
        for (const machineId of checkNowMachineIds) {
            if (classifyMachineDaemonPresence(daemonPresence, machineId) === 'connected') {
                checkNowReadyMachineIds.add(machineId);
            }
        }
    }
    const scopedConversationMatches = new Array<boolean>(placedAdmissions.length).fill(false);
    const pendingConversationChecks: Array<{
        position: number;
        automationId: string;
        scopeSessionId: string | null;
        scopedTrigger: typeof placedAdmissions[number]["request"]["scopedConversationTrigger"];
    }> = [];
    for (let index = 0; index < placedAdmissions.length; index += 1) {
        const { request, cause } = placedAdmissions[index]!;
        if (cause.kind !== "conversation" || !cause.triggerId) {
            scopedConversationMatches[index] = true;
            continue;
        }
        if (request.scopedConversationTrigger?.triggerId !== cause.triggerId) {
            scopedConversationMatches[index] = false;
            continue;
        }
        const automation = automationsById.get(request.automationId);
        if (!automation) {
            scopedConversationMatches[index] = false;
            continue;
        }
        pendingConversationChecks.push({
            position: index,
            automationId: automation.id,
            scopeSessionId: automation.scopeSessionId,
            scopedTrigger: request.scopedConversationTrigger,
        });
    }
    if (pendingConversationChecks.length > 0) {
        const batchMatches = await matchScopedAutomationConversationTriggersBatchTx({
            tx: params.tx,
            accountId: params.accountId,
            checks: pendingConversationChecks,
        });
        for (let i = 0; i < pendingConversationChecks.length; i += 1) {
            scopedConversationMatches[pendingConversationChecks[i]!.position] = batchMatches[i] ?? false;
        }
    }
    const managedPresetOwner = [...workflowRecipes.values()].some(recipe => choosesComputerAtAdmission(recipe))
        ? await import('@/app/machines/managed/machinePresetService') : null;
    const presetPlacements = new Map<string, NonNullable<Parameters<typeof prepareAutomationRunAdmission>[0]['presetPlacement']>>();
    const presetTargets = [...workflowRecipes].flatMap(([automationId, recipe]) => {
        const chosen = params.presetPoolSelections?.get(automationId);
        const pool = recipe.poolTarget && readAutomationMachinePoolSelection(chosen, recipe.poolTarget);
        const target = pool?.kind === 'pool_start' ? { homeId: pool.homeId, presetId: pool.presetId } : recipe.presetTarget;
        const selection = pool?.kind === 'pool_start' ? pool.controller
            : chosen?.kind === 'resolved' || chosen?.kind === 'unavailable' ? chosen : undefined;
        return target ? [{ automationId, target, selection: selection?.homeId === target.homeId
            && selection.presetId === target.presetId ? selection : undefined }] : [];
    });
    const unavailablePresetIds = presetTargets.flatMap(({ target, selection }) => selection?.kind === 'unavailable' ? [target.presetId] : []);
    let presetAccountFence = params.accountFence;
    if (unavailablePresetIds.length > 0) {
        const fence = presetAccountFence ?? await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, 'content');
        if (fence.status === 'ready') presetAccountFence = fence;
    }
    const unavailableManagedByOthers = presetAccountFence?.account.currentness.encryptionMode === 'e2ee'
        ? await readPresetsManagedByOtherMembersInTx(params.tx, { accountId: params.accountId, presetIds: unavailablePresetIds })
        : new Set<string>();
    for (const { automationId, target, selection } of presetTargets) {
        if (!managedPresetOwner) continue;
        if (selection?.kind === 'unavailable') {
            presetPlacements.set(automationId, { kind: 'unavailable', reason: unavailableManagedByOthers.has(target.presetId)
                ? PRESET_MANAGED_BY_OTHER_MEMBER : selection.code });
            continue;
        }
        try {
            const boundController = selection
                ? { machineId: selection.controllerMachineId, installationId: selection.controllerInstallationId }
                : undefined;
            const result = await managedPresetOwner.resolveMachinePresetForAcquireInTx(params.tx, {
                accountId: params.accountId, homeId: target.homeId, id: target.presetId,
                authentication: { authenticationAuthority: 'account_automation' },
                checkCapacity: false,
                ...(boundController && selection?.kind === 'resolved' ? { revision: selection.presetRevision } : {}),
                ...(boundController ? { boundController } : {}),
            });
            if (result.kind !== 'ready') {
                presetPlacements.set(automationId, { kind: 'unavailable', reason: result.kind === 'refused'
                    ? result.code : 'request_conflict' });
                continue;
            }
            const controller = result.preset.controller;
            const reportRecipe = workflowRecipes.get(automationId);
            if (reportRecipe?.reportOnly && automations.some(row => row.id === automationId && row.scopeSessionId !== null)) {
                const definition = reportRecipe.workflow.t === 'plain'
                    ? AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(reportRecipe.workflow.v).data?.inlineDefinition : undefined;
                if (!allowsHostedAutomationReportPreset({ accountId: params.accountId, preset: result.preset, definition })) {
                    presetPlacements.set(automationId, { kind: 'unavailable', reason: 'permission_denied' });
                    continue;
                }
            }
            const scheduledPreset = controller && !canManagedControllerAcquirePresetForRequesterV1(params.accountId, result.custodianAccountId)
                ? result : undefined;
            if (scheduledPreset) {
                const fence = presetAccountFence ?? await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, 'content');
                if (fence.status !== 'ready') throw new WorkflowRunServiceError('content_unavailable');
                presetAccountFence = fence;
                if (fence.account.currentness.encryptionMode !== 'plain') {
                    presetPlacements.set(automationId, { kind: 'unavailable', reason: PRESET_MANAGED_BY_OTHER_MEMBER });
                    continue;
                }
            }
            presetPlacements.set(automationId, { kind: 'admitted', scheduledPreset, target: controller
                ? { homeId: target.homeId, presetId: target.presetId, controller: {
                    ...controller, custodianAccountId: result.custodianAccountId,
                } }
                : { homeId: target.homeId, presetId: target.presetId, hostedAccountId: params.accountId } });
        } catch (error) {
            if (!(error instanceof ManagedMachineError)) throw error;
            presetPlacements.set(automationId, { kind: 'unavailable', reason: error.code });
        }
    }
    const cloudLearningByAutomation = new Map(await Promise.all(automations
        .filter(row => row.cloudJobKind === 'workflow_template')
        .map(async row => [row.id, await freezeCloudGrowthLearningOccurrence({ automationId: row.id,
            workflow: row.workflowDefinitionId, target: row.cloudGrowthTarget })] as const)));
    const managedOneTimeMachineIds = new Set(placedAdmissions.flatMap(({ request, cause, selectedSessionId, runTargetMachineIds }) => {
        if (cause.kind !== 'trigger' || cause.triggerKind !== 'schedule'
            || triggersById.get(cause.triggerId)?.scheduleKind !== 'once') return [];
        const automation = automationsById.get(request.automationId);
        if (!automation || automation.cloudJobKind !== null || runTargetMachineIds !== undefined) return [];
        const selected = selectedSessionId === undefined ? undefined : selectedScheduleAssignments.get(automation.id);
        return (selected === undefined ? automation.assignments : selected ? [selected] : []).flatMap(assignment =>
            assignment.machine.managedResource ? [assignment.machineId] : []);
    }));
    const oneTimeTargets = [...managedOneTimeMachineIds].map(machineId => ({ actorAccountId: params.accountId, machineId }));
    const oneTimeBindings = await readManagedWakeTargetBindingsInTx(params.tx, oneTimeTargets);
    const oneTimeWakeBindings = new Map(oneTimeTargets.map(({ machineId }, index) => [machineId, oneTimeBindings[index]]));
    const prepared = placedAdmissions.map(({ request, cause, placement, poolSelection, selectedSessionId, runTargetMachineIds }, index) => {
        const cloudAutomation = automationsById.get(request.automationId);
        const cloudSiteId = cloudAutomation?.cloudSiteId;
        const cloudDataViewId = cloudAutomation?.cloudDataViewId;
        const dataViewAdmission = cloudDataViewId ? dataViewAdmissionsById.get(cloudDataViewId) : undefined;
        const presetTarget = workflowRecipes.get(request.automationId)?.presetTarget;
        const presetPlacement = poolSelection?.kind === 'pool_unavailable'
            ? { kind: 'unavailable' as const, reason: poolSelection.code }
            : !presetTarget && poolSelection?.kind !== 'pool_start' ? undefined
            : presetPlacements.get(request.automationId) ?? { kind: 'unavailable' as const, reason: 'target_unavailable' as const };
        const rotations = cause.kind === "trigger" && cause.triggerKind === "schedule" ? rotationsByTrigger.get(cause.triggerId) : undefined;
        const recoveryEndedScheduleSignIn = rotations !== undefined && (refusedByAutomation.get(request.automationId)?.some(({ machineId, schedule }) => {
            const endedAt = rotations.get(machineId);
            return endedAt !== undefined && endedAt >= schedule.updatedAt;
        }) ?? false);
        return prepareAutomationRunAdmission({
            request,
            cause,
            automationsById,
            triggersById,
            oneTimeWakeBindings,
            selectedScheduleAssignment: selectedSessionId === undefined ? undefined : selectedScheduleAssignments.get(request.automationId) ?? null,
            recoveryEndedScheduleSignIn,
            scopedConversationMatches: scopedConversationMatches[index] === true,
            placement,
            checkNowReadyMachineIds,
            runTargetAdmissions: runTargetMachineIds?.map(machineId => machineAdmissions.get(machineId)),
            assignmentAccessDenied: cloudAutomation?.assignmentAccessDenied ?? { some: false, all: false },
            pausedBotSessionIds,
            parsedTemplate: parsedTemplatesById.get(request.automationId),
            presetPlacement,
            poolId: poolSelection?.poolId,
            cloudLearning: cloudLearningByAutomation.get(request.automationId) ?? undefined,
            cloudPlacementRefusal: cloudSiteId
                ? cloudPlacementReadyBySite.get(cloudSiteId) ? null : 'target_unavailable'
                : cloudAutomation?.cloudJobKind === 'workflow_template'
                    || cloudAutomation?.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND ? null
                : dataViewAdmission && dataViewAdmission.revision === cloudAutomation?.cloudDataViewRevision
                    ? dataViewAdmission.refusal : 'target_unavailable',
        });
    });

    if (presetAccountFence) {
        presetAccountFence.assertOwner(params.tx, params.accountId);
    }
    const batchCache: AutomationRunBatchAdmissionCache = {
        ...(presetAccountFence ? { accountFence: presetAccountFence } : {}),
        homeEffectiveEnv,
    };
    for (const [index, result] of prepared.entries()) {
        if (params.shouldStop?.()) break;
        const { position } = placedAdmissions[index]!;
        if (result.kind === "prepared") {
            const { request, cause, terminal, workflowDefinitionEnvelope, executionInputEnvelope } = result.admission;
            if (request.checkTriggerId !== undefined) {
                const existing = await params.tx.automationRun.findFirst({
                    where: {
                        accountId: params.accountId,
                        automationId: request.automationId,
                        originKind: 'automation',
                        causeKind: 'manual',
                        subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND,
                        subjectKey: request.checkTriggerId,
                        state: { notIn: [...AUTOMATION_RUN_RELEASED_STATES] },
                    },
                    select: automationRunItemSelect,
                });
                if (existing) {
                    const run = projectAutomationOriginRun(existing);
                    if (!run) throw new Error('Stored Automation Run has invalid origin correspondence');
                    results[position] = { kind: 'rejoined', run };
                    continue;
                }
            }
            // A freeze copies the admitted definition. The Account write rule covers newly supplied
            // Account ciphertext. Service findings carry the starter's recipient box in the typed input.
            const writes: AccountScopedWrite[] = [];
            const replacement = request.workflowDefinition?.envelope;
            if (replacement?.t === "encrypted") {
                writes.push({ kind: "automation_template_payload", ciphertext: replacement.c });
            }
            const occurrenceEvidence = readAccountScopedAdmissionCiphertext(request.triggerEvidenceEnvelope);
            if (occurrenceEvidence !== null) writes.push({ kind: "automation_trigger_evidence", ciphertext: occurrenceEvidence });
            if (terminal?.state !== "skipped") {
                const executionEvidence = workflowDefinitionEnvelope === null && executionInputEnvelope !== null
                    ? readAccountScopedAdmissionCiphertext(request.executionTriggerEvidenceEnvelope) : null;
                if (executionEvidence !== null && executionEvidence !== occurrenceEvidence) {
                    writes.push({ kind: "automation_trigger_evidence", ciphertext: executionEvidence });
                }
                const replyContext = readAccountScopedAdmissionCiphertext(request.replyHandoff?.contextEnvelope);
                if (replyContext !== null) writes.push({ kind: "automation_conversation_reply_context", ciphertext: replyContext });
            }
            if (writes.length > 0) {
                const fence = batchCache.accountFence
                    ?? await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, "content");
                batchCache.accountFence = fence;
                if (fence.status !== "ready") {
                    results[position] = { kind: "ineligible", reason: "definitionInvalid" };
                    continue;
                }
                const refusal = await readAccountScopedWritesRejectionInTx(params.tx, params.accountId, writes, fence);
                if (refusal) {
                    results[position] = { kind: "ineligible", reason: refusal.status, writePolicyRefusal: refusal };
                    continue;
                }
            }
            const deadlineId = watchDeadlineId(request, cause);
            const deadline = deadlineId ? triggersById.get(deadlineId) : undefined;
            if (deadline?.scheduleKind === "once" && deadline.automationId === request.automationId) {
                // Both arrivals consume the existing once reservation in the same
                // transaction as the immutable Run.
                const spent = await params.tx.automationTrigger.updateMany({
                    where: { id: deadline.id, revision: deadline.revision, enabled: true,
                        deletedAt: null, remainingOccurrences: 1 },
                    data: { remainingOccurrences: 0, nextRunAt: null },
                });
                if (spent.count === 0) {
                    results[position] = { kind: "ineligible", reason: "watchCompleted" };
                    continue;
                }
                afterTx(params.tx, emitAutomationScheduleWake);
            }
        }
        results[position] = result.kind !== "prepared" ? result : await insertPreparedAutomationRunTx({
            tx: params.tx,
            accountId: params.accountId,
            admission: result.admission,
            batchCache,
        });
    }
    return results;
}

/** The scalar adapter over the canonical admission owner. */
export async function admitAutomationRunTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    knownAbsentOccurrences?: boolean;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
    accountFence?: ReadyAccountEncryptionTransitionFence;
    checkNowMachineDaemonPresence?: MachineDaemonPresenceSocketServer;
}> & AutomationRunAdmissionRequest): Promise<AutomationRunAdmissionResult> {
    const [result] = await admitAutomationRunsTx({
        tx: params.tx,
        accountId: params.accountId,
        admissions: [params],
        ...(params.knownAbsentOccurrences !== undefined ? { knownAbsentOccurrences: params.knownAbsentOccurrences } : {}),
        ...(params.presetPoolSelections ? { presetPoolSelections: params.presetPoolSelections } : {}),
        ...(params.accountFence ? { accountFence: params.accountFence } : {}),
        ...(params.checkNowMachineDaemonPresence ? { checkNowMachineDaemonPresence: params.checkNowMachineDaemonPresence } : {}),
    });
    if (!result) throw new Error("Automation admission produced no result");
    return result;
}
