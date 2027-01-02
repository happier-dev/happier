import { classifyMachinePresenceAtInstant } from '@/app/presence/machinePresenceAtInstant';
import { COMPOSER_SESSION_START_PURPOSE_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { readAutomationCalendarInputTime } from '@happier-dev/protocol/automations/automationSchedule';
import {
    AUTOMATION_CHECK_NOW_SUBJECT_KIND,
    WorkflowRunMetricCheckSubjectV1Schema,
    type WorkflowRunMetricCheckSubjectV1,
} from '@happier-dev/protocol/automations/automationSubjectV1';
import { decodeStoredText } from '@/storage/storedContent';
import { persistentMachineWhere } from "@/app/machines/machineSelection";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv, isPrismaErrorCode, prismaRuntime } from "@/storage/prisma";
import { db } from "@/storage/db";
import type { AutomationV3RunMoveRequest, AutomationV3WorkerAssignmentsResponse, AutomationV3WorkerClaimRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { hasKeptScheduleSignIn } from "@/app/auth/accountSignIns";
import { readActiveMachineAdmissionInTx, resolveMachineAdmissionInTx } from "@/app/machines/machineAccess";
import { readMachineDriveRefusalInTx, type readRequestMachineDriveCaller } from "@/app/machines/machineDriveReach";
import { ManagedMachineError } from "@/app/machines/managed/managedRows";
import { publishManagedRunWakeInTx } from "@/app/machines/managed/managedWake";
import { publishQueuedRunWakesInTx, publishWorkflowRunMachineWakeInTx } from "@/app/workflows/workflowRunMachineRouting";
import { listProjectAccountRowsInTx } from "@/app/projects/projectAccountRowService";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { readMachineAvailabilityStateInTx } from "@/app/machines/machineStateGuards";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { resolveEffectiveAccountEncryptionModeFromAccountRow, type EffectiveAccountEncryptionMode } from "@/app/encryption/accountEncryptionMode";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { workflowResultRecipientSelect } from "@/app/workflows/workflowResultRecipient";
import { projectWorkflowRunKeysFromOwnerInTx } from "@/app/workflows/workflowRunAccess";
import { projectWorkflowRunSummary, publishOwnedAutomationWorkflowRunSummaryChangeTx } from "@/app/workflows/workflowRunService";
import { readPressedWorkflowPickupRefusalInTx } from "@/app/workflows/workflowRunHeldByMachine";
import type { WorkflowRunSummaryV1 } from "@happier-dev/protocol/workflows/workflowProgressV1";
import type { WorkflowRunRecipientCensusResponseV1 } from "@happier-dev/protocol/workflows/workflowRunKeyV1";
import { AutomationV3WorkerClaimReceiptRunSchema, AutomationV3WorkerClaimedAutomationSchema, AutomationV3WorkerClaimedRunSchema, type AutomationV3WorkerClaimResponse, type AutomationV3WorkerClaimedAutomation, type AutomationV3WorkerClaimReceiptRun, type AutomationV3WorkerClaimedRun } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { automationComposerPurposeForTargetV1, isRepositoryWorkflowBindingV1, WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { resolveScheduledRepositoryWorkflowCheckoutV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { validateWorkflowStoredEnvelopeOuterForModeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { parseAutomationRunExecutionRecipeV1, serializeAutomationRunExecutionRecipeV1, validateAutomationRunExecutionRecipeOuterV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { type AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { canHomeCreateFromPresetContentV1 } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { MachineAccessRoleV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

import { emitAutomationRunTransition, emitAutomationRunUpdatedToMachineOnly, markRunPickupChangedTx } from "./automationChangePublisher";
import { failAutomationRunWithoutContentInTx } from "./automationRunSucceeded";
import { readAutomationRunsWithoutMachineInTx } from "./automationRunMachineLoss";
import { lockScopedAutomationTriggersInTx } from "./automationScopedTrigger";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { AUTOMATION_RUN_RELEASED_STATES } from "./automationTypes";
import {
    automationRunClaimCandidateStateWhere,
    automationRunClaimCandidateStates,
    automationRunLeasedClaimStates,
    leasedAutomationRunClaimStateSql,
    buildAutomationRuleOccupancyWhere,
    buildAutomationRunClaimEligibilityBaseWhere,
    leasedAutomationRunClaimStateWhere,
    leasedAutomationRunClaimWhere,
    readAutomationRunClaimEligibilityWhereInTx,
} from './automationRunClaimEligibility';
import { endUnbegunArmedWorkflowRunInTx, readArmedWorkflowStartForRunInTx, readHostedRestrictedWorkflowClaimGrantInTx, verifyRestrictedWorkflowClaimGrantInTx,
    type HostedRestrictedWorkflowClaimTarget } from "./automationArmingGrant";
import { automationRunTakenWhere, expectedRunTriggerCauseWhere, hasAutomationRunBeenTaken, tryClaimAutomationRunInTx } from './automationRunClaim';
import {
    fetchAutomationAccountCurrentnessWitnessTx,
    projectAutomationAccountCurrentnessWitnessFromFence,
} from "./automationAccountCurrentness";
import { isUnstartedRetainedAutomationRun, readRetainedAutomationRunHoldInTx, readRetainedAutomationRunInput } from './automationRetainedRunReadiness';
import { prepareUnstartedPredecessorInputTx } from "./automationRunAdmissionService";
import { scheduledComposerOccurrenceKey } from "./automationRunQueueService";
import { allowsHostedAutomationReportPreset, allowsScheduledAutomationRunScopeMove, hasAdmittedReportOnlyPlacement, readAdmittedSelectedSessionId, readAdmittedSchedulePeriodMs, readAdmittedChartCheckArtifactId, readAdmittedTriggerDefinition, readAutomationRunPresetPlacement, replaceExplicitAutomationRunTargetWithHostedPreset,
    sameAdmittedHostedAutomationPreset } from './automationRunPresetPlacement';
import { readSharedChartCheckRecipients } from './sharedChartCheckConsent';
import {
    automationRunCauseSelect,
    automationRunItemSelect,
    automationRunWithAutomationSelect,
    latestSucceededTriggerRunQuery,
    automationRunWithoutExecutionWhere,
    isManualObservationComparison,
} from "./automationPersistenceSelect";
import {
    validateAutomationStoredContentEnvelopeOuterForMode,
    isRetainedAutomationRunInputEncryptedInPlainAccount,
    validateRetainedAutomationRunExecutionInputV2OuterForMode,
} from "./automationStoredContentRead";
import {
    decodeAutomationRunCause,
    isAutomationCauseRow,
    projectAutomationOriginRun,
    retainedV2OriginKindForRun,
} from "./automationRunCauseCodec";
import {
    failInvalidAutomationRunBeforeClaimTx,
    markAbandonedAutomationExecutionDispatchOutcomeUnknownTx,
} from "./automationRunService";
import type {
    AutomationRunWithAutomation,
    AutomationTriggerKind,
} from "./automationTypes";
import {
    isWorkerLeaseExpired,
    resolveWorkerLeaseExpiresAt,
    workerLeaseActiveWhere,
} from "@/app/workers/workerLeaseContract";

import { freezeKeptWorkflowRunAssignment, isPressedWorkflowRunAssignment, keptWorkflowRunAssignmentWhere,
    pressedWorkflowRunAssignmentWhere, readFrozenKeptWorkflowRunAssignment, readKeptWorkflowRunAssignment, sqlitePressedWorkflowRunAssignmentPredicate,
    readPressedWorkflowClaimDelivery, type PressedWorkflowSignInsRefusal } from '@/app/workflows/pressedWorkflowRunAdmission';
import { freezeAutomationKeptStartInTx, openAutomationKeptStartClaim, projectAutomationKeptStartForClaimantInTx } from './automationKeptStart';

type ClaimCandidateState = "queued" | "claimed" | "running" | "pause_requested";

const PROJECTED_V3_CLAIM_RESULT = Symbol("projectedAutomationV3ClaimReceiptResult");

type ProjectedAutomationV3ClaimReceiptResult = Readonly<{
    accountId?: string;
    run: AutomationV3WorkerClaimedRun | null;
    automation: AutomationV3WorkerClaimedAutomation | null;
}>;

type AutomationClaimResult = Readonly<{
    run: AutomationClaimRun | null;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1 | null;
    workflowSnapshot?: Readonly<{
        run: WorkflowRunSummaryV1;
        keyCensus: WorkflowRunRecipientCensusResponseV1;
        checkpointEnvelope: null;
        resultEnvelope: null;
        compareObservation?: true;
    }>;
    restrictedRunGrant?: AutomationV3WorkerClaimResponse["restrictedRunGrant"];
    pressedWorkflowStart?: AutomationV3WorkerClaimResponse["pressedWorkflowStart"];
    keptStart?: AutomationV3WorkerClaimResponse["keptStart"];
    workflowRunProviderSignIns?: AutomationV3WorkerClaimResponse["workflowRunProviderSignIns"];
    claimRefusal?: "automation_rearm_required" | PressedWorkflowSignInsRefusal;
    /** Signed receipt result, with private material and admitted facts from the same Run. */
    receiptReplay?: Readonly<{
        run: AutomationV3WorkerClaimedRun;
        automation: AutomationV3WorkerClaimedAutomation | null;
        admittedScheduleTimezone: string | null;
        subjectKind: string | null;
        subjectKey: string | null;
    }>;
    [PROJECTED_V3_CLAIM_RESULT]?: ProjectedAutomationV3ClaimReceiptResult;
}>;

type AutomationClaimRun = Prisma.AutomationRunGetPayload<{
    select: typeof automationRunWithAutomationSelect;
}> & Readonly<{ triggerRetired?: boolean; admittedSelectedSessionId?: string; triggerDefinitionEnvelope?: string | null; recipeKind?: AutomationV3WorkerClaimedRun['recipeKind']; causeWorkDepth?: number;
    lastSucceededRun?: Readonly<{ runId: string; checkpointEnvelope: string }>;
    machineAdmission?: AutomationV3WorkerClaimedRun['machineAdmission'];
    sharedChartCheckArtifactId?: string;
    requiresSealedReportOnly?: true;
    composerBirthRecoveryOnly?: true;
    subjectKind: string | null;
    subjectKey: string | null }>;

function recipeKindForClaimRun(
    run: Pick<AutomationClaimRun, "workflowCustodyState" | "executionInputEnvelope">,
    parsedRecipe?: ReturnType<typeof parseAutomationRunExecutionRecipeV1>,
): AutomationV3WorkerClaimedRun['recipeKind'] {
    if (run.workflowCustodyState !== null) return "workflow-v2";
    const recipe = parsedRecipe ?? parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
    if (recipe.kind !== "available") return "legacy";
    if (automationComposerPurposeForTargetV1(recipe.recipe.target.kind)) return "composer-v1";
    return recipe.recipe.target.kind === "contributedAction" ? "action-v1" : "legacy";
}

function projectMetricCheckSubject(run: Pick<AutomationClaimRun, "subjectKind" | "subjectKey">): WorkflowRunMetricCheckSubjectV1 | undefined {
    if (run.subjectKind !== AUTOMATION_CHECK_NOW_SUBJECT_KIND) {
        return undefined;
    }
    return WorkflowRunMetricCheckSubjectV1Schema.parse({
        subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND,
        subjectKey: run.subjectKey,
    });
}

function assertAutomationClaimRun(
    run: AutomationClaimRun,
): asserts run is AutomationClaimRun & AutomationRunWithAutomation {
    if (
        !isAutomationCauseRow(run)
        || run.automation === null
    ) {
        throw new TypeError("Automation-origin claim has invalid origin correspondence");
    }
}

type AutomationClaimRequest = Readonly<{
    machineInstallationId: string;
    nonce: string;
    expiresAt: Date;
}>;

/** A signed claim request names one durable claim decision, including no-Run. */
function deriveClaimRequestNonceDigest(params: Readonly<{
    machineId: string;
    machineInstallationId: string;
    nonce: string;
}>): string {
    return createHash("sha256")
        .update("happier.automationClaimRequest.v1\0", "utf8")
        .update(JSON.stringify([
            params.machineId,
            params.machineInstallationId,
            params.nonce,
        ]), "utf8")
        .digest("base64url");
}

class AutomationClaimReceiptConflictError extends Error {}

type AutomationClaimReceiptResultV2 = Readonly<{
    v: 2;
    run: AutomationV3WorkerClaimReceiptRun | null;
    automation: AutomationV3WorkerClaimedAutomation | null;
}>;

function projectAutomationV3ClaimReceiptResult(
    result: AutomationClaimResult,
    accountId?: string,
): Readonly<{ v: 2; run: AutomationV3WorkerClaimedRun | null; automation: AutomationV3WorkerClaimedAutomation | null }> {
    const cached = result[PROJECTED_V3_CLAIM_RESULT];
    if (cached && (accountId === undefined || cached.accountId === accountId)) {
        return {
            v: 2,
            run: cached.run,
            automation: cached.automation,
        };
    }
    if (result.receiptReplay) {
        return {
            v: 2,
            run: result.receiptReplay.run,
            automation: result.receiptReplay.automation,
        };
    }
    if (!result.run) return { v: 2, run: null, automation: null };
    if (result.run.originKind === "direct") {
        if (!result.run.leaseExpiresAt) throw new Error("Direct workflow claim requires leaseExpiresAt");
        if (result.run.workflowAcceptedSnapshotEnvelope === null) throw new Error("Direct workflow claim requires workflowAcceptedSnapshotEnvelope");
        const run: AutomationV3WorkerClaimedRun = {
            id: result.run.id,
            automationId: null,
            leaseExpiresAt: result.run.leaseExpiresAt.getTime(),
            attempt: result.run.attempt,
            revision: result.run.revision,
            ...(result.run.workflowResumeRequestedRevision === null ? {} : {
                workflowResumeRequestedRevision: result.run.workflowResumeRequestedRevision,
            }),
            recipeKind: "workflow-v2",
            ...(result.run.machineAdmission ? { machineAdmission: result.run.machineAdmission } : {}),
            origin: {
                kind: "direct",
                ...(result.run.originSessionId === null ? {} : { originSessionId: result.run.originSessionId }),
            },
            workflowAcceptedSnapshotEnvelope: result.run.workflowAcceptedSnapshotEnvelope,
            triggerId: null,
            triggerRetired: false,
        };
        return {
            v: 2,
            run,
            automation: null,
        };
    }
    assertAutomationClaimRun(result.run);
    if (!result.run.leaseExpiresAt) throw new Error("Automation claim requires leaseExpiresAt");
    const cause = decodeAutomationRunCause(result.run);
    const subject = projectMetricCheckSubject(result.run);
    const workflowAdmission = result.run.workflowCustodyState !== null && result.run.workflowAcceptedSnapshotEnvelope === null
        ? { createdAt: result.run.createdAt.getTime(), schedulePeriodMs: readAdmittedSchedulePeriodMs(result.run.admittedPresetPlacement) }
        : undefined;
    const run: AutomationV3WorkerClaimedRun = {
        id: result.run.id,
        automationId: result.run.automationId,
        leaseExpiresAt: result.run.leaseExpiresAt.getTime(),
        triggerId: result.run.triggerId as AutomationV3WorkerClaimedRun['triggerId'],
        triggerRetired: result.run.triggerRetired ?? false,
        attempt: result.run.attempt,
        revision: result.run.revision,
        ...(result.run.workflowResumeRequestedRevision === null ? {} : {
            workflowResumeRequestedRevision: result.run.workflowResumeRequestedRevision,
        }),
        recipeKind: result.run.recipeKind ?? recipeKindForClaimRun(result.run),
        ...(result.run.composerBirthRecoveryOnly ? { composerBirthRecoveryOnly: true } : {}),
        ...(result.run.machineAdmission ? { machineAdmission: result.run.machineAdmission } : {}),
        executionInputEnvelope: result.run.executionInputEnvelope,
        ...(workflowAdmission === undefined ? {} : { workflowAdmission }),
        ...(result.run.workflowAcceptedSnapshotEnvelope === null ? {} : {
            workflowAcceptedSnapshotEnvelope: result.run.workflowAcceptedSnapshotEnvelope,
        }),
        ...(result.run.workflowCustodyState !== null
            ? { automationEvidenceEnvelope: result.run.triggerEvidenceEnvelope }
            : {}),
        ...(result.run.admittedSelectedSessionId === undefined ? {} : { admittedSelectedSessionId: result.run.admittedSelectedSessionId }),
        ...(result.run.triggerDefinitionEnvelope !== undefined
            ? { triggerDefinitionEnvelope: result.run.triggerDefinitionEnvelope }
            : {}),
        cause,
        ...(result.run.sharedChartCheckArtifactId ? { sharedChartCheckArtifactId: result.run.sharedChartCheckArtifactId } : {}),
        ...(result.run.requiresSealedReportOnly ? { requiresSealedReportOnly: true } : {}),
        ...(subject ? { subject } : {}),
        ...(result.run.causeInvokedByOwner && result.run.workflowCustodyState !== null ? { invokedByOwner: true } : {}),
        causeWorkDepth: result.run.causeWorkDepth,
        ...(result.run.lastSucceededRun ? { lastSucceededRun: result.run.lastSucceededRun } : {}),
        ...(cause.kind === "conversation"
            && result.run.replyHandoffState === "awaitingResult"
            && typeof result.run.replyHandoffId === "string"
            && result.run.replyHandoffId.trim().length > 0
            ? {
                resultDelivery: {
                    kind: "finalResult" as const,
                    accountId: accountId ?? result.run.accountId,
                    handoffId: result.run.replyHandoffId,
                },
            }
            : {}),
    };
    const automation: AutomationV3WorkerClaimedAutomation = {
        id: result.run.automation.id,
        name: result.run.automation.name,
        enabled: result.run.automation.enabled,
        workflowDefinitionId: result.run.automation.workflowDefinitionId,
        scopeSessionId: result.run.automation.scopeSessionId,
    };
    return {
        v: 2,
        run,
        automation,
    };
}

/**
 * The receipt is the one idempotency owner for a signed claim. It stores the
 * bounded V3 wire projection selected for that response rather than the broad
 * internal Run row or a pointer back to mutable Run state — except the private
 * Run recipe envelope. Those bytes are owned by the AutomationRun row, which
 * the Account encryption transition rewrites in place; a receipt copy would
 * sit outside that transition census and resurface mode-stale private content
 * on replay. Replay therefore re-reads the envelope from the Run row and
 * validates it under the current Account content witness instead.
 */
function serializeProjectedAutomationClaimReceiptResultV2(
    projected: Readonly<{ v: 2; run: AutomationV3WorkerClaimedRun | null; automation: AutomationV3WorkerClaimedAutomation | null }>,
): string {
    if (projected.run === null) return JSON.stringify(projected);
    if (projected.run.automationId === null) {
        return JSON.stringify({
            ...projected,
            run: { ...projected.run, workflowAcceptedSnapshotEnvelope: null },
        });
    }
    const { automationEvidenceEnvelope: _automationEvidenceEnvelope,
        workflowAcceptedSnapshotEnvelope: _workflowAcceptedSnapshotEnvelope,
        triggerDefinitionEnvelope: _triggerDefinitionEnvelope, ...receiptRun } = projected.run;
    return JSON.stringify({
        ...projected,
        run: {
            ...receiptRun,
            executionInputEnvelope: null,
            ...(receiptRun.lastSucceededRun ? { lastSucceededRun: {
                runId: receiptRun.lastSucceededRun.runId, checkpointEnvelope: null,
            } } : {}),
        },
    });
}

function parseAutomationClaimReceiptResultV2(
    serialized: string,
): Readonly<{ ok: true; result: AutomationClaimReceiptResultV2 }> | Readonly<{ ok: false }> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(serialized);
    } catch {
        return { ok: false };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false };
    const record = parsed as Record<string, unknown>;
    if (record.v !== 2) return { ok: false };
    const run = record.run === null
        ? null
        : AutomationV3WorkerClaimReceiptRunSchema.safeParse(record.run);
    const automation = record.automation === null
        ? null
        : AutomationV3WorkerClaimedAutomationSchema.safeParse(record.automation);
    if (run !== null && !run.success) return { ok: false };
    if (automation !== null && !automation.success) return { ok: false };
    const parsedRun = run === null ? null : run.data;
    const parsedAutomation = automation === null ? null : automation.data;
    if (
        (parsedRun === null && parsedAutomation !== null)
        || (parsedRun?.automationId !== null && parsedAutomation === null)
        || (parsedRun?.automationId === null && parsedAutomation !== null)
    ) return { ok: false };
    return {
        ok: true,
        result: { v: 2, run: parsedRun, automation: parsedAutomation },
    };
}

/** The sole V3 claim wire projector, shared by first response and receipt replay. */
export function toAutomationV3WorkerClaimResponse(
    result: AutomationClaimResult,
    accountId?: string,
    options: Readonly<{ includeAdmittedScheduleTimezone?: boolean; includeEventSubject?: boolean }> = {},
): AutomationV3WorkerClaimResponse {
    const projected = projectAutomationV3ClaimReceiptResult(result, accountId);
    const cause = projected.run && projected.run.automationId !== null ? projected.run.cause : undefined;
    const hasCalendarInputTime = readAutomationCalendarInputTime(cause) !== undefined
        && (cause?.kind !== 'manual' || projected.run?.recipeKind === 'workflow-v2');
    const admittedScheduleTimezone = result.receiptReplay ? result.receiptReplay.admittedScheduleTimezone : result.run?.causeScheduleTimezone;
    const subject = result.receiptReplay ?? result.run;
    const eventSubject = options.includeEventSubject && projected.run?.recipeKind === 'workflow-v2'
        && cause?.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
        && subject?.subjectKind === 'plugin' && subject.subjectKey !== null
        ? { subjectKind: subject.subjectKind, subjectKey: subject.subjectKey }
        : undefined;
    return {
        run: projected.run,
        ...(eventSubject ? { eventSubject } : {}),
        ...(options.includeAdmittedScheduleTimezone && hasCalendarInputTime
            ? { admittedScheduleTimezone: admittedScheduleTimezone ?? null }
            : {}),
        automation: projected.automation,
        accountCurrentness: projected.run ? result.accountCurrentness : null,
        ...(projected.run && result.restrictedRunGrant ? { restrictedRunGrant: result.restrictedRunGrant } : {}),
        ...(projected.run && result.pressedWorkflowStart ? { pressedWorkflowStart: result.pressedWorkflowStart } : {}),
        ...(projected.run && result.keptStart ? { keptStart: result.keptStart } : {}),
        ...(projected.run && result.workflowRunProviderSignIns ? { workflowRunProviderSignIns: result.workflowRunProviderSignIns } : {}),
    };
}

function isClaimCandidateState(state: string): state is ClaimCandidateState {
    return state === "queued" || state === "claimed" || state === "running" || state === "pause_requested";
}

/**
 * Current recipe bytes are admitted only through Protocol. The retained V2
 * parser reads frozen Run data created by 0.2 for current V3 claims; it never
 * grants predecessor worker authority or produces or rewrites a recipe.
 */
function hasClaimableFrozenRecipe(params: {
    accountId: string;
    runId: string;
    executionInputEnvelope: string | null;
    originKind?: string;
    workflowAcceptedSnapshotEnvelope?: string | null;
    workflowCustodyState?: string | null;
    retainedV2OriginKind?: "scheduled" | "manual";
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    parsedRecipe?: ReturnType<typeof parseAutomationRunExecutionRecipeV1>;
}): boolean {
    const acceptedSnapshot = params.workflowAcceptedSnapshotEnvelope;
    // Adoption freezes the Workflow recipe even when its original trigger input keeps the retained format.
    if (params.originKind === "direct" || (params.workflowCustodyState === "pending" && acceptedSnapshot != null)) {
        if (acceptedSnapshot == null) return false;
        return validateWorkflowStoredEnvelopeOuterForModeV1({
            mode: params.accountCurrentness.mode,
            binding: {
                v: 1,
                purpose: "accepted_snapshot",
                accountId: params.accountId,
                runId: params.runId,
            },
            serializedEnvelope: acceptedSnapshot,
        }).kind === "available";
    }

    if (params.workflowCustodyState === "pending") {
        if (params.executionInputEnvelope === null) return false;
        return validateAutomationStoredContentEnvelopeOuterForMode({
            raw: params.executionInputEnvelope,
            mode: params.accountCurrentness.mode,
        }).kind === "available";
    }
    const strictRecipe = params.parsedRecipe ?? parseAutomationRunExecutionRecipeV1(params.executionInputEnvelope);
    if (strictRecipe.kind === "available") {
        return validateAutomationRunExecutionRecipeOuterV1({
            recipe: strictRecipe.recipe,
            accountCurrentness: params.accountCurrentness,
        }).kind === "available";
    }

    if (params.executionInputEnvelope === null) return false;
    if (params.retainedV2OriginKind === undefined) return false;
    return validateRetainedAutomationRunExecutionInputV2OuterForMode({
        raw: params.executionInputEnvelope,
        mode: params.accountCurrentness.mode,
        retainedV2OriginKind: params.retainedV2OriginKind,
    })?.kind === "available";
}

export function resolveClaimLeaseExpiresAt(params: { now: Date; leaseDurationMs: number }): Date {
    return resolveWorkerLeaseExpiresAt({
        now: params.now,
        leaseDurationMs: params.leaseDurationMs,
        defaultDurationMs: 30_000,
    });
}

export function isRunClaimableState(params: {
    state: string;
    leaseExpiresAt: Date | null;
    now: Date;
}): boolean {
    if (params.state === "queued") return true;
    if (params.state !== "claimed" && params.state !== "running" && params.state !== "pause_requested") return false;
    return isWorkerLeaseExpired(params.leaseExpiresAt, params.now);
}

/**
 * Retained direct Runs have no Automation assignment row. Expose only their
 * lease/due wake facts through catch-up; claim still checks the admitted recipe and current Machine
 * authority before changing custody.
 */
export async function listDirectRunClaimDeadlines(params: Readonly<{
    accountId: string;
    machineId: string;
    installationId?: string;
}>): Promise<NonNullable<AutomationV3WorkerAssignmentsResponse['directRunClaimDeadlines']>> {
    const leasedState = leasedAutomationRunClaimStateWhere();
    const placement = params.installationId
        ? { machineId: params.machineId, installationId: params.installationId }
        : undefined;
    const pendingRun = {
        workflowCustodyState: 'pending',
        OR: [{ state: 'queued' }, leasedState],
    } satisfies Prisma.AutomationRunWhereInput;
    const ownRun = {
        originKind: 'direct',
        accountId: params.accountId,
        workflowCustodyState: { not: null },
        leaseExpiresAt: { not: null },
        ...leasedState,
    } satisfies Prisma.AutomationRunWhereInput;
    const foreignRun = { ...pendingRun, originKind: 'direct', accountId: { not: params.accountId } } as const;
    const automationRun = { ...pendingRun, originKind: 'automation' } as const;
    const pressedAssignment = placement && pressedWorkflowRunAssignmentWhere(placement);
    const keptAssignment = placement && pressedWorkflowRunAssignmentWhere(placement, true);
    const select = { id: true, dueAt: true, leaseExpiresAt: true } as const;
    const rows = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
        ? await inReadSnapshot(async tx => {
            const sql = prismaRuntime.sql;
            // SQLite opens later Run fields only after finding the Machine's exact assignment.
            const own = await tx.$queryRaw<Array<{ id: string; dueAt: Date; leaseExpiresAt: Date | null }>>(sql`
                SELECT r.id, r.dueAt, r.leaseExpiresAt
                FROM AutomationRun candidate INDEXED BY AutomationRun_accountId_state_dueAt_idx
                CROSS JOIN AutomationRunAssignment a ON a.runId = candidate.id AND a.machineId = ${params.machineId}
                CROSS JOIN AutomationRun r ON r.rowid = candidate.rowid
                WHERE candidate.accountId = ${params.accountId}
                    AND candidate.state IN (${prismaRuntime.join(automationRunLeasedClaimStates)})
                    AND r.originKind = 'direct' AND r.workflowCustodyState IS NOT NULL AND r.leaseExpiresAt IS NOT NULL
                    AND ${leasedAutomationRunClaimStateSql()}`);
            if (placement) {
                for (const originKind of ['direct', 'automation'] as const) {
                    const keptOnly = originKind === 'automation';
                    const rows = await tx.$queryRaw<typeof own>(sql`
                        SELECT r.id, r.dueAt, r.leaseExpiresAt
                        FROM AutomationRun candidate INDEXED BY AutomationRun_state_dueAt_idx
                        CROSS JOIN AutomationRunAssignment a ON a.runId = candidate.id AND a.machineId = ${params.machineId}
                        CROSS JOIN AutomationRun r ON r.rowid = candidate.rowid
                        WHERE candidate.state IN (${prismaRuntime.join(automationRunClaimCandidateStates)})
                            AND r.originKind = ${originKind} AND r.workflowCustodyState = 'pending'
                            ${keptOnly ? prismaRuntime.empty : sql`AND r.accountId <> ${params.accountId}`}
                            AND a.admittedMachineInstallationId = ${placement.installationId}
                            AND ${sqlitePressedWorkflowRunAssignmentPredicate(sql`a.restrictedRunGrant`, keptOnly)}`);
                    for (const row of rows) own.push(row);
                }
            }
            // The arms are disjoint by origin and Account. Match SQLite's binary Run ID order.
            return own.sort((left, right) => Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)));
        })
        : (await db.automationRunAssignment.findMany({
            where: {
                machineId: params.machineId,
                OR: [
                    { run: ownRun },
                    ...(pressedAssignment && keptAssignment ? [
                        { ...pressedAssignment, run: foreignRun },
                        { ...keptAssignment, run: automationRun },
                    ] : []),
                ],
            },
            select: { run: { select } },
            orderBy: { runId: 'asc' },
            relationLoadStrategy: 'join',
        })).map(({ run }) => run);
    return rows.map(run => ({
        runId: run.id,
        // Claim eligibility follows workerLeaseContract: dueAt <= now and leaseExpiresAt <= now.
        nextClaimAt: Math.max(run.dueAt.getTime(), run.leaseExpiresAt?.getTime() ?? 0),
    }));
}

/**
 * Current Run recipes are the immutable assignment snapshot. The child rows
 * are only the queryable claim index written from that snapshot by admission.
 */
function hasExactDerivedAssignmentIndex(
    run: Readonly<{
        executionInputEnvelope: string | null;
        assignments: readonly Readonly<{ machineId: string }>[];
    }>,
    parsedRecipe?: ReturnType<typeof parseAutomationRunExecutionRecipeV1>,
): boolean {
    const parsed = parsedRecipe ?? parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
    if (parsed.kind !== "available") return true;
    const recipeIds = [...parsed.recipe.assignmentMachineIds].sort();
    const indexIds = run.assignments.map((assignment) => assignment.machineId).sort();
    return recipeIds.length === indexIds.length
        && recipeIds.every((machineId, index) => machineId === indexIds[index]);
}

type ScheduledAutomationRunRevision = Readonly<{
    accountId: string;
    runId: string;
    expectedRevision: number;
}>;

type MoveQueuedAutomationRun = ScheduledAutomationRunRevision & AutomationV3RunMoveRequest & Readonly<{
    driveCaller?: ReturnType<typeof readRequestMachineDriveCaller>;
}>;

/** A Move and the worker's first claim compete on the same queued Run revision. */
export function moveQueuedAutomationRun(params: MoveQueuedAutomationRun) {
    return mutateScheduledAutomationRun({ ...params, kind: "move" });
}

export function undoSkippedAutomationRun(params: ScheduledAutomationRunRevision) {
    return mutateScheduledAutomationRun({ ...params, kind: "undo_skip" });
}

function mutateScheduledAutomationRun(params: (MoveQueuedAutomationRun & { kind: "move" })
    | (ScheduledAutomationRunRevision & { kind: "undo_skip" })) {
    return inTx(async tx => {
        const { accountId, runId, expectedRevision } = params;
        const machineId = params.kind === "move" && "machineId" in params ? params.machineId : null;
        const presetTarget = params.kind === "move" && "presetTarget" in params ? params.presetTarget : null;
        const scheduleScope = { accountId, originKind: "automation", causeKind: "trigger", causeTriggerKind: "schedule" } as const;
        const scope = { id: runId, ...scheduleScope };
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId, runIds: [runId], includeWatchers: "if_schedule_cause",
            ...(machineId ? { machineTargets: [{ accountId, machineId }] } : {}),
            includeFollowDestinations: false, includeLegacyPendingInputSessions: false, includeWorkflowRunRecipients: false,
        });
        const candidate = await tx.automationRun.findFirst({
            where: scope,
            select: {
                ...automationRunItemSelect, automationScopeCaptured: true, automationScopeSessionId: true,
                workflowCheckpointEnvelope: true, sourceArtifactId: true,
                automation: { select: { updatedAt: true, armedWorkflowGrant: true, templateCiphertext: true } },
                assignments: { select: { machineId: true, restrictedRunGrant: true } },
            },
        });
        const run = candidate && projectAutomationOriginRun(candidate);
        if (!candidate || !run || !candidate.automation) return { error: "automation_run_not_found" } as const;
        const current = {
            ...scope, state: candidate.state, attempt: candidate.attempt, claimedAt: candidate.claimedAt,
            claimedByMachineId: candidate.claimedByMachineId, revision: expectedRevision, executionInputEnvelope: candidate.executionInputEnvelope,
        };
        const requiresRearm = candidate.assignments.some(assignment => assignment.restrictedRunGrant !== null)
            || candidate.automation.armedWorkflowGrant !== null || candidate.managedCreationId !== null
            || readAutomationRunPresetPlacement(candidate);
        if (params.kind === "undo_skip") {
            if (candidate.revision !== expectedRevision) return { error: "currentness_conflict" } as const;
            if (candidate.state !== "cancelled" || hasAutomationRunBeenTaken(candidate) || candidate.errorCode !== null
                || candidate.cloudSiteId !== null || candidate.cloudJobKind !== null) {
                return { error: "ineligible_state" } as const;
            }
            if (requiresRearm) return { error: "automation_rearm_required" } as const;
            if (candidate.executionInputEnvelope === null || candidate.assignments.length === 0
                || candidate.triggerId === null || candidate.causeScheduledFor === null) {
                return { error: "ineligible_state" } as const;
            }
            const laterTaken = await tx.automationRun.findFirst({
                where: {
                    ...scheduleScope,
                    automationId: run.automationId,
                    triggerId: candidate.triggerId,
                    causeScheduledFor: { gt: candidate.causeScheduledFor },
                    ...automationRunTakenWhere,
                },
                select: { id: true },
            });
            if (laterTaken) return { error: "automation_later_occurrence_taken" } as const;

            if ((await readAutomationRunsWithoutMachineInTx(tx, [runId])).length > 0) {
                return { error: "target_unavailable" } as const;
            }
            const restoreFields = {
                state: "queued", finishedAt: null, updatedAt: new Date(),
                workflowCustodyState: candidate.workflowCustodyState === null ? null : "pending",
            } as const;
            const changed = await tx.automationRun.updateMany({
                where: current, data: { ...restoreFields, revision: { increment: 1 } },
            });
            if (changed.count !== 1) return { error: "currentness_conflict" } as const;
            const restored = { ...run, ...restoreFields, revision: expectedRevision + 1 };
            if (restored.workflowCustodyState !== null) {
                await publishOwnedAutomationWorkflowRunSummaryChangeTx(tx, {
                    accountId, runId, automationId: restored.automationId, sourceArtifactId: candidate.sourceArtifactId,
                });
            }
            const cursor = await markRunPickupChangedTx(tx, { accountId, automationId: restored.automationId, runId });
            await publishQueuedRunWakesInTx(tx, { accountId, run: restored, cursor });
            afterTx(tx, () => emitAutomationRunTransition({
                accountId, run: restored, previousState: run.state, cursor: cursor.resolveCursor(),
            }));
            return { run: restored } as const;
        }

        const presetReplay = presetTarget !== null && candidate.revision > expectedRevision
            && sameAdmittedHostedAutomationPreset(candidate.admittedPresetPlacement, presetTarget);
        const sameTarget = machineId !== null && candidate.assignments.length === 1 && candidate.assignments[0]?.machineId === machineId;
        const replay = sameTarget && candidate.revision === expectedRevision + 1;
        const claimedReplay = sameTarget && candidate.claimedByMachineId === machineId
            && candidate.claimedAt !== null && candidate.revision > expectedRevision;
        const retryCheckout = candidate.state === "failed" && candidate.workflowCustodyState === "settled"
            && candidate.errorCode === WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1;
        const waiting = candidate.state === "queued" && candidate.claimedAt === null && candidate.claimedByMachineId === null
            && (candidate.attempt === 0 || candidate.workflowCustodyState === "pending");
        if ((!waiting && !retryCheckout && !claimedReplay && !presetReplay)
            || (!claimedReplay && !presetReplay && (candidate.startedAt !== null || candidate.producedSessionId !== null
                || candidate.workflowAcceptedSnapshotEnvelope !== null || candidate.workflowCheckpointEnvelope !== null))
            || !allowsScheduledAutomationRunScopeMove(candidate)
            || candidate.replyHandoffTargetMachineId !== null || candidate.cloudSiteId !== null
            || candidate.executionInputEnvelope === null || (candidate.assignments.length === 0 && !presetReplay)) {
            return { error: "ineligible_state" } as const;
        }
        if (requiresRearm && !presetReplay) return { error: "automation_rearm_required" } as const;

        const recipe = parseAutomationRunExecutionRecipeV1(candidate.executionInputEnvelope);
        const workflow = candidate.workflowCustodyState === "pending" || retryCheckout
            || ((claimedReplay || presetReplay) && candidate.workflowCustodyState !== null);
        if (!hasExactDerivedAssignmentIndex(candidate, recipe)
            || (recipe.kind === "available" ? presetTarget !== null || recipe.recipe.target.kind === "existingSession" : !workflow)) {
            return { error: "ineligible_state" } as const;
        }
        if (candidate.revision !== expectedRevision && !(waiting && replay) && !claimedReplay && !presetReplay) {
            return { error: "currentness_conflict" } as const;
        }
        const driveRefusal = params.driveCaller && await readMachineDriveRefusalInTx(tx, {
            callerMachineId: params.driveCaller.callerMachineId, targetMachineId: machineId, policy: params.driveCaller.verifiedDriveReach,
        });
        if (driveRefusal) return { error: driveRefusal.code, details: driveRefusal.details } as const;
        if (presetReplay || claimedReplay || (sameTarget && !retryCheckout)) return { run } as const;

        const target = machineId === null ? null : await resolveMachineAdmissionInTx(tx, {
            actorAccountId: accountId, machineId, purpose: "workflow", requesterStart: { kind: "kept_workflow" },
        });
        if (target && (target.kind !== "admitted" || target.availability !== "available" || target.installationId === null
            || target.effectiveAccessClass === "restricted"
            || (!workflow && target.custodianAccountId !== accountId))) {
            return { error: "target_unavailable" } as const;
        }
        if (target && machineId && target.custodianAccountId !== accountId) {
            // The daemon opens this requester by trigger id. The saved trigger must already publish that scope on this computer.
            const publishedScope = candidate.triggerId !== null && await tx.automationTrigger.findFirst({
                where: { id: candidate.triggerId, automationId: run.automationId, enabled: true, deletedAt: null,
                    automation: { enabled: true, deletedAt: null, assignments: { some: { machineId, enabled: true } } } },
                select: { id: true },
            });
            if (!publishedScope || !await hasKeptScheduleSignIn(tx, {
                accountId, machineId, custodianAccountId: target.custodianAccountId, schedule: candidate.automation,
            })) return { error: "requester_custody_unavailable" } as const;
        }

        let hostedPlacement: Prisma.InputJsonObject | undefined;
        if (workflow) {
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "content");
            if (fence.status !== "ready") return { error: "ineligible_state" } as const;
            const content = validateAutomationStoredContentEnvelopeOuterForMode({
                raw: candidate.executionInputEnvelope,
                mode: fence.account.currentness.encryptionMode,
            });
            if (content.kind !== "available") return { error: "ineligible_state" } as const;
            if (presetTarget && content.envelope.t !== "plain") {
                return { error: "target_unavailable", details: { reason: "permission_denied" } } as const;
            }
            if (content.envelope.t === "plain") {
                const definition = AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(content.envelope.v);
                if (!definition.success) return { error: "ineligible_state" } as const;
                const { workspace, workflowTarget } = definition.data;
                const repositoryWorkflow = isRepositoryWorkflowBindingV1(workflowTarget?.workflowDefinitionId);
                if ((repositoryWorkflow || workspace?.workspaceRefId) && machineId === null) {
                    return { error: "target_unavailable", details: { reason: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } } as const;
                }
                if ((repositoryWorkflow || workspace?.workspaceRefId) && machineId !== null) {
                    const serverId = await readCurrentServerIdentityId(process.env, tx);
                    const census = serverId && await listProjectAccountRowsInTx(tx, { accountId, serverId, kinds: ["workspace-ref"] });
                    const refs = census && census.status === "listed" ? census.rows.flatMap(({ content }) =>
                        content?.t === "plain" && "rootPath" in content.v.value ? [content.v.value] : []) : [];
                    const checkout = serverId
                        ? resolveScheduledRepositoryWorkflowCheckoutV1(refs, workspace, { serverId, machineId }, { repositoryWorkflow })
                        : repositoryWorkflow ? null : workspace;
                    if (!checkout) {
                        return { error: "target_unavailable", details: { reason: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } } as const;
                    }
                }
                if (presetTarget) {
                    const { resolveMachinePresetForAcquireInTx } = await import('@/app/machines/managed/machinePresetService');
                    try {
                        const preset = await resolveMachinePresetForAcquireInTx(tx, {
                            accountId, homeId: presetTarget.homeId, id: presetTarget.presetId,
                            authentication: { authenticationAuthority: 'account_automation' },
                            accountOwned: true, hosted: true, checkCapacity: false,
                        });
                        if (preset.kind !== 'ready') {
                            return { error: "target_unavailable", details: {
                                reason: preset.kind === 'refused' ? preset.code : 'request_conflict',
                            } } as const;
                        }
                        if (preset.preset.controller || (candidate.automationScopeSessionId !== null
                            && !allowsHostedAutomationReportPreset({ accountId, preset: preset.preset, definition: definition.data.inlineDefinition }))) {
                            return { error: "target_unavailable", details: { reason: "permission_denied" } } as const;
                        }
                        if (candidate.automationScopeSessionId === null) {
                            const content = ManagedMachinePresetStoredContentV1Schema.safeParse(preset.presetContent.content).data;
                            if (content?.t !== 'plain' || !canHomeCreateFromPresetContentV1(content.v)) {
                                return { error: "target_unavailable", details: { reason: "cloud_runs_required" } } as const;
                            }
                        }
                        hostedPlacement = replaceExplicitAutomationRunTargetWithHostedPreset(candidate.admittedPresetPlacement,
                            { ...presetTarget, hostedAccountId: accountId });
                    } catch (error) {
                        if (!(error instanceof ManagedMachineError)) throw error;
                        return { error: "target_unavailable", details: { reason: error.code } } as const;
                    }
                }
            }
        }
        if (presetTarget && !hostedPlacement) return { error: "ineligible_state" } as const;

        let executionInputEnvelope = candidate.executionInputEnvelope;
        if (recipe.kind === "available" && machineId !== null) {
            const previousTarget = recipe.recipe.target;
            const frozen = serializeAutomationRunExecutionRecipeV1({
                ...recipe.recipe, assignmentMachineIds: [machineId],
                target: previousTarget.kind === "newSession" ? {
                    ...previousTarget, spawn: { ...previousTarget.spawn,
                        executionTarget: { ...previousTarget.spawn.executionTarget, machineId } },
                } : previousTarget,
            });
            if (frozen.kind !== "available") return { error: "ineligible_state" } as const;
            executionInputEnvelope = frozen.serialized;
        }
        // V2 keeps its frozen Workflow and replaces either the concrete assignment or the preset arm.
        const updatedAt = new Date();
        const retryFields = retryCheckout ? {
            state: "queued", workflowCustodyState: "pending", claimedAt: null, claimedByMachineId: null,
            leaseExpiresAt: null, finishedAt: null, errorCode: null, errorMessage: null,
        } as const : {};
        const changed = await tx.automationRun.updateMany({
            where: current,
            data: { ...retryFields, executionInputEnvelope, revision: { increment: 1 }, updatedAt,
                ...(retryCheckout ? { attentionSeenFailureAt: null } : {}),
                ...(hostedPlacement ? { admittedPresetPlacement: hostedPlacement } : {}) },
        });
        if (changed.count !== 1) return { error: "currentness_conflict" } as const;
        await tx.automationRunAssignment.deleteMany({ where: { runId } });
        const assignments = machineId && target ? [await tx.automationRunAssignment.create({ data: {
            runId, machineId, ...(workflow ? { admittedMachineInstallationId: target.installationId, admittedMachineRole: target.role } : {}),
        }, select: { machineId: true } })] : [];
        const moved = { ...run, ...retryFields, executionInputEnvelope, revision: expectedRevision + 1, updatedAt };
        if (moved.workflowCustodyState !== null) {
            await publishOwnedAutomationWorkflowRunSummaryChangeTx(tx, {
                accountId, runId, automationId: moved.automationId, sourceArtifactId: candidate.sourceArtifactId,
            });
        }
        const cursor = await markRunPickupChangedTx(tx, { accountId, automationId: run.automationId, runId });
        await publishManagedRunWakeInTx(tx, { accountId, runId, cursor,
            prefetchedRun: { ...moved, assignments, admittedPresetPlacement: hostedPlacement ?? candidate.admittedPresetPlacement } });
        if (target) await publishWorkflowRunMachineWakeInTx(tx, { accountId, run: moved, cursor, admittedTargets: [target] });
        if (retryCheckout) afterTx(tx, () => emitAutomationRunTransition({
            accountId, run: moved, previousState: run.state, cursor: cursor.resolveCursor(),
        }));
        return { run: moved } as const;
    }, { transactionClass: params.kind === "move" ? "automation-run-move" : "automation-run-undo-skip" });
}

/**
 * The claim-candidate read: frozen state, immutable cause, assignment facts, and
 * canonical Run projection columns so the winning CAS needs no post-update re-read.
 */
const automationClaimCandidateSelect = {
    ...automationRunWithAutomationSelect,
    ...workflowResultRecipientSelect,
    resultRecipientEnvelope: true,
    subjectKind: true,
    subjectKey: true,
    admittedPresetPlacement: true,
    managedCreationId: true,
    starterOrigin: true,
    sourceArtifactId: true,
    visibleTeamId: true,
    automationScopeCaptured: true,
    automationScopeSessionId: true,
    originDeliveryAckRevision: true,
    attentionSeenFailureAt: true,
    workflowHasCleanup: true,
    workflowCheckpointEnvelope: true,
    workflowCheckpointEnvelopeBytes: true,
    observationReservationKey: true,
    automation: {
        select: {
            ...automationRunWithAutomationSelect.automation.select,
            maxConcurrentRuns: true,
        },
    },
    assignments: {
        select: {
            machineId: true,
            priority: true,
            admittedMachineInstallationId: true,
            admittedMachineRole: true,
            restrictedRunGrant: true,
        },
        orderBy: [{ priority: "desc" as const }, { machineId: "asc" as const }],
    },
} satisfies Prisma.AutomationRunSelect;

type ClaimCandidateRow = Prisma.AutomationRunGetPayload<{
    select: typeof automationClaimCandidateSelect;
}>;
const CLAIM_CANDIDATE_PAGE_SIZE = 8;

const claimDiscoveryRunSelect = {
    id: true,
    accountId: true,
    automationId: true,
    state: true,
    originSessionId: true,
    producedSessionId: true,
    workflowCustodyState: true,
    sourceArtifactId: true,
    visibleTeamId: true,
    ...automationRunCauseSelect,
} satisfies Prisma.AutomationRunSelect;

type ClaimCandidateDiscoveryRow = Prisma.AutomationRunGetPayload<{
    select: typeof claimDiscoveryRunSelect;
}>;
type ClaimDueOrder = Readonly<{ id: string; dueAt: Date; createdAt: Date }>;

type FindClaimCandidatesParams = Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
    now: Date;
    runIds?: readonly string[];
    skip?: number;
    take?: number;
    expectedTriggerKind?: AutomationTriggerKind;
    restrictedRunId?: string;
    beforePressedRun?: ClaimDueOrder;
    scope?: "session_scoped" | "workflow" | "execution";
    admittedMachineInstallationId?: string | null;
    allowUnboundMachineAssignment?: boolean;
    pressedClaim?: boolean;
}>;

/** Reads only frozen Run state and the recipe-derived assignment index. */
async function findClaimCandidates(params: FindClaimCandidatesParams & Readonly<{ idsOnly: true }>): Promise<ClaimCandidateDiscoveryRow[]>;
async function findClaimCandidates(params: FindClaimCandidatesParams & Readonly<{ idsOnly?: false }>): Promise<ClaimCandidateRow[]>;
async function findClaimCandidates(params: FindClaimCandidatesParams & Readonly<{ idsOnly?: boolean }>): Promise<ClaimCandidateDiscoveryRow[] | ClaimCandidateRow[]> {
    if (params.runIds?.length === 0) return [];
    const eligibility = params.runIds !== undefined
        ? buildAutomationRunClaimEligibilityBaseWhere(params)
        : await readAutomationRunClaimEligibilityWhereInTx(params.tx, params);
    const before = params.beforePressedRun;
    const where: Prisma.AutomationRunWhereInput = {
        ...(params.runIds ? { id: { in: [...params.runIds] } } : {}),
        // SQLite can bound the account/state/due-date index before it reads lease and custody fields.
        ...(params.runIds === undefined && !params.restrictedRunId && getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
            ? automationRunClaimCandidateStateWhere()
            : {}),
        ...expectedRunTriggerCauseWhere(params.expectedTriggerKind),
        AND: [eligibility, ...(!params.pressedClaim ? [{ NOT: { assignments: { some: {
            machineId: params.machineId, ...keptWorkflowRunAssignmentWhere(),
        } } } }] : []), ...(before ? [{ OR: [
            { dueAt: { lt: before.dueAt } },
            { dueAt: before.dueAt, createdAt: { lt: before.createdAt } },
            { dueAt: before.dueAt, createdAt: before.createdAt, id: { lt: before.id } },
        ] }] : []), ...(params.restrictedRunId ? [{ id: params.restrictedRunId,
            // A person may have paused it after a computer took it and before it began.
            OR: [{ state: "queued" as const, workflowCheckpointEnvelope: null },
            // A stopped computer takes its Run back once the lease has ended, also before it began.
            { state: "claimed" as const }, { workflowCheckpointEnvelope: { not: null } }] }] : [])],
    };
    const orderBy: Prisma.AutomationRunOrderByWithRelationInput[] = [
        { automation: { priority: { sort: "desc", nulls: "last" } } },
        { dueAt: "asc" }, { createdAt: "asc" }, { id: "asc" },
    ];
    const pagination = {
        ...(params.skip !== undefined ? { skip: params.skip } : {}),
        ...(params.take !== undefined ? { take: params.take } : {}),
    };
    if (params.idsOnly) {
        return await params.tx.automationRun.findMany({
            where,
            orderBy,
            ...pagination,
            select: claimDiscoveryRunSelect,
        });
    }
    return await params.tx.automationRun.findMany({
        where,
        orderBy,
        ...pagination,
        select: automationClaimCandidateSelect,
    });
}

async function projectClaimedRunWithTriggerCurrentness(
    tx: Tx,
    run: AutomationClaimRun & Pick<Prisma.AutomationRunGetPayload<{ select: typeof automationClaimCandidateSelect }>, 'admittedPresetPlacement'>,
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1 | null,
): Promise<AutomationClaimRun> {
    if (run.originKind === "direct") return { ...run, triggerRetired: false };
    assertAutomationClaimRun(run);
    const sharedChartCheckArtifactId = readAdmittedChartCheckArtifactId(run.admittedPresetPlacement);
    const currentTrigger = run.triggerId === null
        ? null
        : await tx.automationTrigger.findFirst({
            where: {
                id: run.triggerId,
                automationId: run.automationId,
                deletedAt: null,
            },
            select: {
                id: true,
                ...(sharedChartCheckArtifactId ? { chartArtifactId: true, sharedChartNoticeRecipientsJson: true } : {}),
            },
        });
    const sharedChartRelay = sharedChartCheckArtifactId
        && currentTrigger?.chartArtifactId === sharedChartCheckArtifactId
        && readSharedChartCheckRecipients(currentTrigger.sharedChartNoticeRecipientsJson).some(recipient => recipient.state === 'accepted')
        ? { sharedChartCheckArtifactId } : {};
    const lastSucceeded = await readLastSucceededTriggerRunTx(tx, run, accountCurrentness);
    return {
        ...run,
        triggerRetired: run.triggerId !== null && currentTrigger === null,
        admittedSelectedSessionId: readAdmittedSelectedSessionId(run.admittedPresetPlacement),
        triggerDefinitionEnvelope: readAdmittedTriggerDefinition(run.admittedPresetPlacement),
        ...sharedChartRelay,
        ...(run.workflowAcceptedSnapshotEnvelope === null && hasAdmittedReportOnlyPlacement(run.admittedPresetPlacement)
            ? { requiresSealedReportOnly: true } : {}),
        ...lastSucceeded,
    };
}

const succeededCheckpointRowSelect = {
    id: true,
    workflowCheckpointEnvelope: true,
    workflowCheckpointEnvelopeBytes: true,
} satisfies Prisma.AutomationRunSelect;

async function projectSucceededCheckpointTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        previous: Prisma.AutomationRunGetPayload<{ select: typeof succeededCheckpointRowSelect }>;
        accountCurrentness?: AutomationAccountCurrentnessWitnessV1 | null;
    }>,
): Promise<Readonly<{ runId: string; checkpointEnvelope: string }> | undefined> {
    const checkpointEnvelope = decodeStoredText(params.previous.workflowCheckpointEnvelope, params.previous.workflowCheckpointEnvelopeBytes);
    if (!checkpointEnvelope) return undefined;
    const witness = params.accountCurrentness !== undefined
        ? params.accountCurrentness
        : await fetchAutomationAccountCurrentnessWitnessTx(tx, params.accountId);
    if (!witness
        || validateWorkflowStoredEnvelopeOuterForModeV1({ mode: witness.mode,
            binding: { v: 1, purpose: "checkpoint", accountId: params.accountId, runId: params.previous.id },
            serializedEnvelope: checkpointEnvelope,
        }).kind !== "available") return undefined;
    return { runId: params.previous.id, checkpointEnvelope };
}

/** Private checkpoint bytes always come from their transition-managed Run owner. */
async function readSucceededCheckpointTx(tx: Tx, params: Readonly<{
    accountId: string; runId: string; triggerId: string;
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1 | null;
}>): Promise<Readonly<{ runId: string; checkpointEnvelope: string }> | undefined> {
    const previous = await tx.automationRun.findFirst({
        where: { id: params.runId, accountId: params.accountId, triggerId: params.triggerId, state: "succeeded" },
        select: succeededCheckpointRowSelect,
    });
    return previous
        ? await projectSucceededCheckpointTx(tx, { accountId: params.accountId, previous, accountCurrentness: params.accountCurrentness })
        : undefined;
}

async function readLastSucceededTriggerRunTx(
    tx: Tx,
    run: AutomationClaimRun,
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1 | null,
) {
    if (run.triggerId === null) return {};
    // Do not filter missing checkpoints: an uncertified latest success means always review.
    const previous = await tx.automationRun.findFirst({
        ...latestSucceededTriggerRunQuery({ accountId: run.accountId, triggerId: run.triggerId, causeTriggerKind: run.causeTriggerKind }),
        select: succeededCheckpointRowSelect,
    });
    if (!previous) return {};
    const lastSucceededRun = await projectSucceededCheckpointTx(tx, {
        accountId: run.accountId,
        previous,
        accountCurrentness,
    });
    return lastSucceededRun ? { lastSucceededRun } : {};
}

/** Reads the host-stamped firing fact and scoped source; missing facts never imply depth zero. */
export async function readAutomationCauseWorkDepthTx(tx: Tx, run: Readonly<{
    accountId: string;
    causeKind: string | null;
    causeTriggerKind: string | null;
    causeSourceSessionId: string | null;
    causeSourceTurnId: string | null;
    automation: Readonly<{ scopeSessionId: string | null }> | null;
}>): Promise<Readonly<{ kind: "available"; workDepth: number }>
    | Readonly<{ kind: "unavailable"; errorCode: "source_unavailable" }>> {
    const isLifecycleCause = run.causeKind === "trigger" && run.causeTriggerKind === "sessionLifecycle";
    const scopeSessionId = run.automation?.scopeSessionId;
    // A lifecycle source read below also proves its identical scoped Session.
    if (scopeSessionId && (!isLifecycleCause || scopeSessionId !== run.causeSourceSessionId)
        && !await tx.session.findFirst({ where: { id: scopeSessionId, accountId: run.accountId }, select: { id: true } })) {
        return { kind: "unavailable", errorCode: "source_unavailable" };
    }
    if (!isLifecycleCause) return { kind: "available", workDepth: 0 };
    if (run.causeSourceSessionId === null) return { kind: "unavailable", errorCode: "source_unavailable" };
    const source = run.causeSourceTurnId === null
        ? await tx.session.findFirst({
            where: { id: run.causeSourceSessionId, accountId: run.accountId }, select: { workDepth: true },
        })
        : await tx.sessionTurn.findFirst({
            where: { sessionId: run.causeSourceSessionId, turnId: run.causeSourceTurnId,
                session: { accountId: run.accountId } }, select: { workDepth: true },
        });
    if (!source || !Number.isSafeInteger(source.workDepth) || source.workDepth < 0) {
        return { kind: "unavailable", errorCode: "source_unavailable" };
    }
    return { kind: "available", workDepth: source.workDepth };
}

/**
 * Rejoins the already-committed effect of the same signed claim request without
 * mutating anything: no attempt increment, no lease extension, no re-emitted
 * transition. The replay validates the Run's canonical recipe envelope, re-read
 * from its transition-managed row, under the current Account witness, so a
 * retried request receives the same committed claim effect — same Run and
 * attempt — without resurfacing a mode-stale recipe or Account witness. Any
 * receipt whose strict result no longer re-verifies against current canonical
 * state fails closed as the same no-Run shape.
 */
async function resolveClaimReceiptTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
    machineInstallationId: string;
    claimRequestNonceDigest: string;
    now: Date;
    expectedTriggerKind?: AutomationTriggerKind;
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1 | null;
    restrictedRunId?: string;
    pressedCustodianAccountId?: string;
    includeKeptWorkSettings?: boolean;
}>): Promise<AutomationClaimResult | undefined> {
    const receipt = await params.tx.automationWorkerClaimReceipt.findUnique({
        where: { id: params.claimRequestNonceDigest },
        select: {
            accountId: true,
            machineId: true,
            machineInstallationId: true,
            claimResultJson: true,
            expiresAt: true,
        },
    });
    if (!receipt) return undefined;
    if (
        receipt.accountId !== params.accountId
        || receipt.machineId !== params.machineId
        || receipt.machineInstallationId !== params.machineInstallationId
        || receipt.expiresAt === null
        || receipt.expiresAt.getTime() <= params.now.getTime()
    ) {
        return { run: null, accountCurrentness: null };
    }
    const committedResult = parseAutomationClaimReceiptResultV2(receipt.claimResultJson);
    if (!committedResult.ok) return { run: null, accountCurrentness: null };

    // The strict committed result is the receipt's only outcome owner: it
    // names the claimed Run and attempt, or the empty outcome, for this signed
    // request.
    const run = committedResult.result.run;
    const automation = committedResult.result.automation;
    if (
        !run
        || (params.restrictedRunId !== undefined && run.id !== params.restrictedRunId)
        || (run.automationId !== null && !automation)
        || (run.automationId === null && automation !== null)
        || (params.expectedTriggerKind !== undefined && (
            run.automationId === null
            || !("cause" in run)
            ||
            run.cause.kind !== "trigger"
            || run.cause.triggerKind !== params.expectedTriggerKind
        ))
    ) return { run: null, accountCurrentness: null };
    // A newer lease attempt supersedes the old claim authority. Read only the
    // attempt, canonical recipe envelope and immutable schedule zone from the live row.
    // The projected claim comes from the frozen receipt so normal
    // state/revision/settlement changes cannot rewrite the result of the
    // original signed request. The envelope is not stored in the receipt (its
    // canonical owner is the transition-managed Run row), so replay validates
    // the live bytes under the current Account witness instead of resurfacing
    // stale private content or delaying this claimed attempt until lease expiry.
    const currentAttempt = await params.tx.automationRun.findFirst({
        where: {
            id: run.id,
            accountId: params.accountId,
        },
        select: {
            attempt: true,
            causeScheduleTimezone: true,
            subjectKind: true,
            subjectKey: true,
            executionInputEnvelope: true,
            admittedPresetPlacement: true,
            triggerEvidenceEnvelope: true,
            workflowCustodyState: true,
            originKind: true,
            workflowAcceptedSnapshotEnvelope: true,
        },
    });
    if (!currentAttempt || currentAttempt.attempt !== run.attempt) {
        return { run: null, accountCurrentness: null };
    }
    const pressedAssignment = params.pressedCustodianAccountId ? await params.tx.automationRunAssignment.findUnique({
        where: { runId_machineId: { runId: run.id, machineId: params.machineId } },
        select: { admittedMachineInstallationId: true, restrictedRunGrant: true },
    }) : null;
    const identity = params.pressedCustodianAccountId && pressedAssignment?.admittedMachineInstallationId === params.machineInstallationId
        ? { runId: run.id, accountId: params.accountId, custodianAccountId: params.pressedCustodianAccountId,
            machineId: params.machineId, installationId: params.machineInstallationId, automationId: run.automationId } : null;
    const pressedDelivery = identity ? readPressedWorkflowClaimDelivery(pressedAssignment?.restrictedRunGrant, identity) : null;
    const frozenKept = identity && currentAttempt.originKind === 'automation'
        ? readFrozenKeptWorkflowRunAssignment(pressedAssignment?.restrictedRunGrant, identity) : null;
    const keptStart = frozenKept ? openAutomationKeptStartClaim(frozenKept) : null;
    if (pressedDelivery?.refusal) return { run: null, accountCurrentness: null, claimRefusal: pressedDelivery.refusal };
    if (params.pressedCustodianAccountId && !pressedDelivery && !keptStart) {
        return { run: null, accountCurrentness: null };
    }
    const retainedV2OriginKind = run.automationId !== null && run.cause.kind === "manual"
        ? "manual" as const
        : run.automationId !== null && run.cause.kind === "trigger" && run.cause.triggerKind === "schedule"
            ? "scheduled" as const
            : undefined;
    const replayWitness = params.accountCurrentness !== undefined
        ? params.accountCurrentness
        : await fetchAutomationAccountCurrentnessWitnessTx(
            params.tx,
            params.accountId,
        );
    if (!replayWitness || !hasClaimableFrozenRecipe({
        accountId: params.accountId,
        runId: run.id,
        originKind: currentAttempt.originKind,
        executionInputEnvelope: currentAttempt.executionInputEnvelope,
        workflowAcceptedSnapshotEnvelope: currentAttempt.workflowAcceptedSnapshotEnvelope,
        workflowCustodyState: currentAttempt.workflowCustodyState,
        retainedV2OriginKind,
        accountCurrentness: replayWitness,
    })) return { run: null, accountCurrentness: null };
    const lastSucceededRun = run.automationId !== null && run.lastSucceededRun && run.triggerId !== null
        ? await readSucceededCheckpointTx(params.tx, {
            accountId: params.accountId,
            runId: run.lastSucceededRun.runId,
            triggerId: run.triggerId,
            accountCurrentness: replayWitness,
        }) : undefined;
    return {
        run: null,
        accountCurrentness: replayWitness,
        ...pressedDelivery,
        ...(keptStart ? { keptStart: await projectAutomationKeptStartForClaimantInTx(params.tx, keptStart,
            params.includeKeptWorkSettings === true && currentAttempt.workflowAcceptedSnapshotEnvelope === null) } : {}),
        receiptReplay: {
            run: AutomationV3WorkerClaimedRunSchema.parse(run.automationId === null
                ? {
                    ...run,
                    workflowAcceptedSnapshotEnvelope: currentAttempt.workflowAcceptedSnapshotEnvelope,
                }
                : {
                    ...run,
                    executionInputEnvelope: currentAttempt.executionInputEnvelope,
                    ...(currentAttempt.workflowAcceptedSnapshotEnvelope === null ? {} : {
                        workflowAcceptedSnapshotEnvelope: currentAttempt.workflowAcceptedSnapshotEnvelope,
                    }),
                    lastSucceededRun,
                    ...(currentAttempt.workflowCustodyState !== null
                        ? { automationEvidenceEnvelope: currentAttempt.triggerEvidenceEnvelope }
                        : {}),
                    triggerDefinitionEnvelope: readAdmittedTriggerDefinition(currentAttempt.admittedPresetPlacement),
                }),
            automation,
            admittedScheduleTimezone: currentAttempt.causeScheduleTimezone,
            subjectKind: currentAttempt.subjectKind,
            subjectKey: currentAttempt.subjectKey,
        },
    };
}

async function createClaimReceiptTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
    machineInstallationId: string;
    claimRequestNonceDigest: string;
    expiresAt: Date;
    result: AutomationClaimResult;
}>): Promise<AutomationClaimResult> {
    const projected = projectAutomationV3ClaimReceiptResult(params.result, params.accountId);
    try {
        await params.tx.automationWorkerClaimReceipt.create({
            data: {
                id: params.claimRequestNonceDigest,
                accountId: params.accountId,
                machineId: params.machineId,
                machineInstallationId: params.machineInstallationId,
                claimResultJson: serializeProjectedAutomationClaimReceiptResultV2(projected),
                expiresAt: params.expiresAt,
            },
        });
    } catch (error) {
        if (isPrismaErrorCode(error, "P2002")) {
            throw new AutomationClaimReceiptConflictError();
        }
        throw error;
    }
    return Object.defineProperty({ ...params.result }, PROJECTED_V3_CLAIM_RESULT, {
        value: {
            accountId: params.accountId,
            run: projected.run,
            automation: projected.automation,
        } satisfies ProjectedAutomationV3ClaimReceiptResult,
        enumerable: false,
    });
}

/** Resolve the existing receipt or the next eligible Run for this pressed installation. */
export async function selectPressedWorkflowClaimTarget(params: Readonly<{
    custodianAccountId: string; machineId: string; claimRequest: AutomationClaimRequest;
    includeOwnExecution?: boolean;
    rental?: Readonly<{ requestId: string; managedId: string }>;
}>): Promise<Readonly<{ accountId: string; runId?: string; dueOrder?: ClaimDueOrder;
    claimRefusal?: PressedWorkflowSignInsRefusal }>> {
    return await inReadSnapshot(async tx => {
        const { machineId, custodianAccountId, claimRequest } = params;
        const now = new Date();
        if (claimRequest.expiresAt <= now) return { accountId: custodianAccountId };
        const receipt = await tx.automationWorkerClaimReceipt.findUnique({
            where: { id: deriveClaimRequestNonceDigest({ machineId, ...claimRequest }) },
            select: { accountId: true, claimResultJson: true },
        });
        if (receipt) {
            const result = parseAutomationClaimReceiptResultV2(receipt.claimResultJson);
            const runId = result.ok ? result.result.run?.id : undefined;
            if (params.rental && runId !== params.rental.requestId) return { accountId: custodianAccountId };
            if (params.includeOwnExecution && receipt.accountId === custodianAccountId) {
                const keptAssignment = runId && await tx.automationRunAssignment.findFirst({
                    where: { runId, ...pressedWorkflowRunAssignmentWhere({ machineId, installationId: claimRequest.machineInstallationId }, true) },
                    select: { runId: true },
                });
                if (!keptAssignment) return { accountId: custodianAccountId };
            }
            return { accountId: receipt.accountId, ...(runId ? { runId } : {}) };
        }
        const assignment = pressedWorkflowRunAssignmentWhere({ machineId, installationId: claimRequest.machineInstallationId });
        const keptAssignment = pressedWorkflowRunAssignmentWhere({ machineId, installationId: claimRequest.machineInstallationId }, true);
        const where: Prisma.AutomationRunWhereInput = {
            workflowCustodyState: 'pending',
            managedCreationId: params.rental?.managedId ?? null,
            AND: [buildAutomationRunClaimEligibilityBaseWhere({ machineId, now }), { assignments: { some: assignment } },
                ...(params.rental ? [{ id: params.rental.requestId, originKind: 'automation' as const, causeKind: 'manual' as const,
                    workflowAcceptedSnapshotEnvelope: { not: null } }] : [{ OR: [
                    { originKind: 'direct' as const, workflowAcceptedSnapshotEnvelope: { not: null } },
                    { originKind: 'automation' as const, assignments: { some: keptAssignment } },
                ] }]),
                ...(params.includeOwnExecution ? [{ OR: [
                    { accountId: { not: custodianAccountId } }, { assignments: { some: keptAssignment } },
                ] }] : [])],
        };
        const orderBy: Prisma.AutomationRunOrderByWithRelationInput[] = [{ dueAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }];
        let afterId: string | undefined;
        let claimRefusal: PressedWorkflowSignInsRefusal | undefined;
        for (;;) {
            const page = await tx.automationRun.findMany({
                where, orderBy, take: CLAIM_CANDIDATE_PAGE_SIZE,
                ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
                select: { id: true, accountId: true, dueAt: true, createdAt: true,
                    assignments: { where: assignment, take: 1, select: { restrictedRunGrant: true } } },
            });
            for (const candidate of page) {
                const raw = candidate.assignments[0]?.restrictedRunGrant;
                const identity = {
                    runId: candidate.id, accountId: candidate.accountId, custodianAccountId,
                    machineId, installationId: claimRequest.machineInstallationId,
                };
                const delivery = readPressedWorkflowClaimDelivery(raw, identity);
                if (delivery?.refusal) {
                    claimRefusal ??= delivery.refusal;
                    continue;
                }
                if (!delivery && !readKeptWorkflowRunAssignment(raw, identity)) continue;
                return { accountId: candidate.accountId, runId: candidate.id,
                    dueOrder: { id: candidate.id, dueAt: candidate.dueAt, createdAt: candidate.createdAt } };
            }
            if (page.length < CLAIM_CANDIDATE_PAGE_SIZE) return { accountId: custodianAccountId, claimRefusal };
            afterId = page.at(-1)?.id;
        }
    }, { transactionClass: 'pressed-workflow-claim-target' });
}

export async function claimAutomationRun(params: {
    accountId: string;
    machineId: string;
    leaseDurationMs: number;
    expectedTriggerKind?: AutomationTriggerKind;

    /** Exact signed HTTP claim identity; direct service callers may omit a receipt. */
    claimRequest?: AutomationClaimRequest;
    restrictedRunGrant?: AutomationV3WorkerClaimRequest["restrictedRunGrant"];
    hostedRestrictedClaim?: HostedRestrictedWorkflowClaimTarget;
    /** An authenticated, exact installation selected a pressed direct Run. */
    pressedRestrictedClaim?: Readonly<{ runId?: string; custodianAccountId: string }>;
    /** An empty search ahead of this guest leaves the signed request open for the guest claim. */
    beforePressedRun?: ClaimDueOrder;
    deferEmptyClaim?: boolean;
    /** Pre-verified Machine snapshot from publisher-proof admission to avoid a duplicate Machine read. */
    verifiedMachine?: Readonly<{
        accountId: string;
        kind: string;
        installationId: string;
        encryptionMode: string | null;
    }>;
    scope?: "session_scoped" | "workflow" | "execution";
    /** Project the initial attempt-1 Workflow snapshot inside the same claim transaction. */
    includeInitialWorkflowSnapshot?: boolean;
    includeKeptWorkSettings?: boolean;
}): Promise<AutomationClaimResult> {
    const restrictedGrant = params.restrictedRunGrant;
    const hostedClaim = params.hostedRestrictedClaim;
    const pressedClaim = params.pressedRestrictedClaim;
    const signedClaimDeadlineMs = params.claimRequest?.expiresAt.getTime();
    const isSignedClaimCurrentAt = (timeMs: number) =>
        signedClaimDeadlineMs === undefined || signedClaimDeadlineMs > timeMs;
    const exactRunId = restrictedGrant?.runId ?? hostedClaim?.runId ?? pressedClaim?.runId;
    if (hostedClaim && (restrictedGrant || params.scope !== "workflow"
        || params.accountId !== hostedClaim.accountId || params.machineId !== hostedClaim.machineId
        || params.claimRequest?.machineInstallationId !== hostedClaim.installationId
        || params.verifiedMachine?.accountId !== hostedClaim.accountId)) {
        return { run: null, accountCurrentness: null, claimRefusal: "automation_rearm_required" };
    }
    if (restrictedGrant && (params.scope !== "workflow" || params.accountId !== restrictedGrant.accountId
        || params.machineId !== restrictedGrant.machineId || params.claimRequest?.machineInstallationId !== restrictedGrant.installationId)) {
        return { run: null, accountCurrentness: null };
    }
    const execute = async (): Promise<AutomationClaimResult> => await inTx(async (tx) => {
        let machineCustodianAccountId: string | null = null;
        let machineInstallationId: string | null = null;
        let machineEncryptionMode: EffectiveAccountEncryptionMode | null = null;
        const readCurrentMachineClaimTime = async () => {
            const now = new Date();
            if (params.verifiedMachine) {
                if (
                    params.verifiedMachine.kind !== persistentMachineWhere.kind
                    || (!(params.scope === "workflow" && params.claimRequest) && params.verifiedMachine.accountId !== params.accountId)
                ) {
                    return null;
                }
                machineCustodianAccountId = params.verifiedMachine.accountId;
                machineInstallationId = params.verifiedMachine.installationId;
                const mode = resolveEffectiveAccountEncryptionModeFromAccountRow({
                    encryptionMode: params.verifiedMachine.encryptionMode,
                });
                machineEncryptionMode = mode.status === "ready" ? mode.mode : null;
                return !params.claimRequest || (
                    params.verifiedMachine.installationId === params.claimRequest.machineInstallationId
                    && isSignedClaimCurrentAt(now.getTime())
                ) ? now : null;
            }
            const machine = await tx.machine.findFirst({
                where: { ...(params.scope === 'workflow' && params.claimRequest ? {} : { accountId: params.accountId }), id: params.machineId, ...persistentMachineWhere,
                    revokedAt: null, replacedByMachineId: null },
                select: { id: true, accountId: true, installationId: true,
                    account: { select: { encryptionMode: true } } },
            });
            machineCustodianAccountId = machine?.accountId ?? null;
            machineInstallationId = machine?.installationId ?? null;
            const mode = machine?.account && resolveEffectiveAccountEncryptionModeFromAccountRow(machine.account);
            machineEncryptionMode = mode?.status === 'ready' ? mode.mode : null;
            return machine && (!params.claimRequest || (
                machine.installationId === params.claimRequest.machineInstallationId
                && isSignedClaimCurrentAt(now.getTime())
            )) ? now : null;
        };
        const initialClaimTime = await readCurrentMachineClaimTime();
        if (!initialClaimTime) return { run: null, accountCurrentness: null };
        const candidateSearch = {
            tx,
            accountId: params.accountId,
            machineId: params.machineId,
            expectedTriggerKind: params.expectedTriggerKind,
            scope: params.scope,
            admittedMachineInstallationId: machineInstallationId,
            allowUnboundMachineAssignment: !exactRunId && machineCustodianAccountId === params.accountId,
            restrictedRunId: exactRunId,
            beforePressedRun: params.beforePressedRun,
            pressedClaim: pressedClaim !== undefined,
            ...(pressedClaim && !exactRunId ? { runIds: [] } : {}),
        };
        // SQLite serializes writers at BEGIN IMMEDIATE and acquireWorkflowPublicationLocksInTx
        // is a no-op, so one full candidate read suffices without a second post-lock pass.
        // Page in bounded chunks so draining a large queued backlog stays O(N) instead of O(N^2),
        // while continuing to subsequent pages if every candidate in a page is skipped/invalid.
        const singlePassDiscovery = getDbProviderFromEnv(process.env, "postgres") === "sqlite";
        let preloadedCandidates: ClaimCandidateRow[] | undefined;
        let discoveredRuns: ClaimCandidateDiscoveryRow[] | undefined;
        let candidateRunIds: string[];
        let discoveredCount = 0;
        if (singlePassDiscovery) {
            preloadedCandidates = await findClaimCandidates({
                ...candidateSearch,
                now: initialClaimTime,
                skip: 0,
                take: CLAIM_CANDIDATE_PAGE_SIZE,
            });
            candidateRunIds = preloadedCandidates.map(candidate => candidate.id);
            discoveredCount = preloadedCandidates.length;
        } else {
            // Discover the first bounded cohort before locking its publication audience.
            // If every candidate in the first page is skipped/invalid, subsequent pages
            // continue below so invalid candidates never impose a semantic ceiling.
            discoveredRuns = await findClaimCandidates({
                ...candidateSearch,
                now: new Date(),
                idsOnly: true,
                skip: 0,
                take: CLAIM_CANDIDATE_PAGE_SIZE,
            });
            candidateRunIds = discoveredRuns.map(candidate => candidate.id);
            discoveredCount = discoveredRuns.length;
        }
        const claimRequestNonceDigest = params.claimRequest
            ? deriveClaimRequestNonceDigest({
                machineId: params.machineId,
                machineInstallationId: params.claimRequest.machineInstallationId,
                nonce: params.claimRequest.nonce,
            })
            : null;
        const settleClaimRequest = async (result: AutomationClaimResult) =>
            claimRequestNonceDigest && (result.run || !params.beforePressedRun && !params.deferEmptyClaim)
                ? await createClaimReceiptTx({
                    tx,
                    accountId: params.accountId,
                    machineId: params.machineId,
                    machineInstallationId: params.claimRequest!.machineInstallationId,
                    claimRequestNonceDigest,
                    expiresAt: params.claimRequest!.expiresAt,
                    result,
                })
                : result;
        if (candidateRunIds.length === 0 && !hostedClaim) {
            // A new empty request publishes no Run or Account content. Its
            // receipt alone needs current Machine identity; it must not queue
            // behind unrelated Account cursor publication. Existing receipts
            // retain the fenced replay below: they can name a previously
            // claimed Run whose transition-managed envelope must be readmitted.
            const receipt = claimRequestNonceDigest
                ? await tx.automationWorkerClaimReceipt.findUnique({ where: { id: claimRequestNonceDigest }, select: { id: true } })
                : null;
            if (!receipt) {
                return restrictedGrant || !isSignedClaimCurrentAt(Date.now()) ? { run: null, accountCurrentness: null }
                    : await settleClaimRequest({ run: null, accountCurrentness: null });
            }
        }
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId,
            runIds: exactRunId ? [exactRunId] : candidateRunIds,
            ...(discoveredRuns?.length ? { preloadedRuns: discoveredRuns } : {}),
            includeWatchers: "if_schedule_cause",
            includeFollowDestinations: false,
            includeManagedWakes: false,
            includeLegacyPendingInputSessions: false,
            includeWorkflowRunRecipients: false,
        });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status === "account_not_found") {
            return { run: null, accountCurrentness: null };
        }
        const fencedCurrentness = projectAutomationAccountCurrentnessWitnessFromFence(accountFence);
        if (machineCustodianAccountId === params.accountId && fencedCurrentness) {
            machineEncryptionMode = fencedCurrentness.mode;
        }
        const now = new Date();
        if (!isSignedClaimCurrentAt(now.getTime())) {
            return { run: null, accountCurrentness: null };
        }
        if (exactRunId && !pressedClaim) await endUnbegunArmedWorkflowRunInTx(tx, { accountId: params.accountId, runId: exactRunId, machineId: params.machineId, now });
        if (restrictedGrant && !await verifyRestrictedWorkflowClaimGrantInTx(tx, { grant: restrictedGrant, now })) {
            return { run: null, accountCurrentness: null };
        }
        const hostedGrant = hostedClaim ? await readHostedRestrictedWorkflowClaimGrantInTx(tx, { target: hostedClaim, now }) : null;
        if (hostedClaim && (!hostedGrant || "status" in hostedGrant)) {
            return { run: null, accountCurrentness: null, ...(hostedGrant ? { claimRefusal: hostedGrant.status } : {}) };
        }
        if (claimRequestNonceDigest) {
            const replayed = await resolveClaimReceiptTx({
                tx,
                accountId: params.accountId,
                machineId: params.machineId,
                machineInstallationId: params.claimRequest!.machineInstallationId,
                claimRequestNonceDigest,
                now,
                expectedTriggerKind: params.expectedTriggerKind,
                accountCurrentness: fencedCurrentness,
                restrictedRunId: exactRunId,
                pressedCustodianAccountId: pressedClaim?.custodianAccountId,
                includeKeptWorkSettings: params.includeKeptWorkSettings,
            });
            // A receipt miss can reflect expiry cleanup during the lookup.
            // Admit a new claim only while the signed request is still valid.
            if (!isSignedClaimCurrentAt(Date.now())) return { run: null, accountCurrentness: null };
            if (replayed !== undefined) return { ...replayed,
                ...(replayed.receiptReplay && hostedGrant && !("status" in hostedGrant) ? { restrictedRunGrant: hostedGrant } : {}) };
        }
        if (accountFence.status !== "ready" || !fencedCurrentness) {
            return await settleClaimRequest({ run: null, accountCurrentness: null });
        }
        const leaseExpiresAt = resolveClaimLeaseExpiresAt({ now, leaseDurationMs: params.leaseDurationMs });

        // Discovery preceded the publication and Account-mode fences on row-locking
        // providers. Re-read eligibility under those locks, using only the captured IDs.
        let candidates = preloadedCandidates ?? await findClaimCandidates({
            ...candidateSearch,
            admittedMachineInstallationId: machineInstallationId,
            now,
            runIds: candidateRunIds,
        });
        const seenCandidateIds = new Set<string>(candidateRunIds);
        let discoverySkip = 0;
        let discoveredPageIds: readonly string[] = candidateRunIds;
        let mayHaveMoreCandidates = discoveredCount === CLAIM_CANDIDATE_PAGE_SIZE;

        const cappedRulesAtCapacity = new Map<string, boolean>();
        const scopedTriggerState = new Map<string, "unscoped" | "scoped_unchecked" | "scoped_busy" | "scoped_free">();
        const invalidateCandidateOccupancyCaches = (candidate: ClaimCandidateRow) => {
            if (candidate.triggerId && scopedTriggerState.get(candidate.triggerId) === "scoped_busy") {
                scopedTriggerState.set(candidate.triggerId, "scoped_unchecked");
            }
            if (candidate.automationId) {
                cappedRulesAtCapacity.delete(candidate.automationId);
            }
        };

        let retainedReadinessHold: Awaited<ReturnType<typeof readRetainedAutomationRunHoldInTx>> | undefined;
        let claimRefusal: PressedWorkflowSignInsRefusal | undefined;
        while (candidates.length > 0) {
        for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
            let candidate = candidates[candidateIndex]!;
            const candidateState = candidate.state;
            const candidateAssignment = candidate.assignments.find(assignment => assignment.machineId === params.machineId
                && assignment.admittedMachineInstallationId === machineInstallationId);
            const pressedIdentity = pressedClaim && machineInstallationId
                ? { runId: candidate.id, automationId: candidate.automationId,
                    accountId: params.accountId, custodianAccountId: pressedClaim.custodianAccountId,
                    machineId: params.machineId, installationId: machineInstallationId } : null;
            const pressedDelivery = pressedIdentity ? readPressedWorkflowClaimDelivery(candidateAssignment?.restrictedRunGrant, pressedIdentity) : null;
            if (pressedDelivery?.refusal) {
                claimRefusal ??= pressedDelivery.refusal;
                continue;
            }
            const keptAssignment = pressedIdentity && candidate.originKind === 'automation'
                ? readKeptWorkflowRunAssignment(candidateAssignment?.restrictedRunGrant, pressedIdentity) : null;
            if (pressedClaim && !pressedDelivery && !keptAssignment
                || !pressedClaim && (isPressedWorkflowRunAssignment(candidateAssignment?.restrictedRunGrant)
                    || candidate.originKind === 'direct' && candidateAssignment?.restrictedRunGrant != null)) continue;
            if (candidate.triggerId) {
                let triggerState = scopedTriggerState.get(candidate.triggerId);
                if (triggerState === undefined) {
                    if (candidate.automation !== null && candidate.automation.scopeSessionId === null) {
                        triggerState = "unscoped";
                        scopedTriggerState.set(candidate.triggerId, triggerState);
                    } else {
                        const pendingTriggerIds: string[] = [];
                        for (let j = candidateIndex; j < candidates.length; j += 1) {
                            const next = candidates[j]!;
                            if (!next.triggerId || scopedTriggerState.has(next.triggerId)) continue;
                            if (next.automation !== null && next.automation.scopeSessionId === null) {
                                scopedTriggerState.set(next.triggerId, "unscoped");
                                continue;
                            }
                            pendingTriggerIds.push(next.triggerId);
                        }
                        const lockedScopedIds = await lockScopedAutomationTriggersInTx(tx, params.accountId, pendingTriggerIds);
                        for (const triggerId of pendingTriggerIds) {
                            scopedTriggerState.set(triggerId, lockedScopedIds.has(triggerId) ? "scoped_unchecked" : "unscoped");
                        }
                        triggerState = scopedTriggerState.get(candidate.triggerId) ?? "unscoped";
                    }
                }
                if (candidateState === "queued") {
                    if (triggerState === "scoped_unchecked") {
                        const uncheckedTriggerIds: string[] = [];
                        for (let j = candidateIndex; j < candidates.length; j += 1) {
                            const next = candidates[j]!;
                            if (next.state === "queued" && next.triggerId
                                && scopedTriggerState.get(next.triggerId) === "scoped_unchecked") {
                                uncheckedTriggerIds.push(next.triggerId);
                            }
                        }
                        const uniqueUnchecked = [...new Set(uncheckedTriggerIds)];
                        if (uniqueUnchecked.length === 1) {
                            const active = await tx.automationRun.findFirst({ where: {
                                accountId: params.accountId, triggerId: candidate.triggerId,
                                state: { notIn: ["queued", ...AUTOMATION_RUN_RELEASED_STATES] },
                            }, select: { id: true } });
                            triggerState = active ? "scoped_busy" : "scoped_free";
                            scopedTriggerState.set(candidate.triggerId, triggerState);
                        } else {
                            const busyTriggerIds = new Set<string>();
                            for (const chunk of portableQueryChunks({
                                values: uniqueUnchecked,
                                bindingsPerValue: 1,
                                fixedBindings: 2 + AUTOMATION_RUN_RELEASED_STATES.length,
                            })) {
                                const activeRows = await tx.automationRun.findMany({
                                    where: {
                                        accountId: params.accountId,
                                        triggerId: { in: [...chunk] },
                                        state: { notIn: ["queued", ...AUTOMATION_RUN_RELEASED_STATES] },
                                    },
                                    distinct: ["triggerId"],
                                    select: { triggerId: true },
                                });
                                for (const row of activeRows) {
                                    if (row.triggerId) busyTriggerIds.add(row.triggerId);
                                }
                            }
                            for (const triggerId of uniqueUnchecked) {
                                scopedTriggerState.set(triggerId, busyTriggerIds.has(triggerId) ? "scoped_busy" : "scoped_free");
                            }
                            triggerState = scopedTriggerState.get(candidate.triggerId) ?? "scoped_free";
                        }
                    }
                    if (triggerState === "scoped_busy") continue;
                }
            }
            if (
                candidateState === "queued"
                && candidate.automationId !== null
                && typeof candidate.automation?.maxConcurrentRuns === "number"
            ) {
                const maxConcurrentRuns = candidate.automation.maxConcurrentRuns;
                let atCapacity = cappedRulesAtCapacity.get(candidate.automationId);
                if (atCapacity === undefined) {
                    const pendingRuleCaps = new Map<string, number>();
                    for (let j = candidateIndex; j < candidates.length; j += 1) {
                        const next = candidates[j]!;
                        if (
                            next.state === "queued"
                            && next.automationId !== null
                            && typeof next.automation?.maxConcurrentRuns === "number"
                            && !cappedRulesAtCapacity.has(next.automationId)
                        ) {
                            pendingRuleCaps.set(next.automationId, next.automation.maxConcurrentRuns);
                        }
                    }
                    if (pendingRuleCaps.size <= 1) {
                        const activeCount = await tx.automationRun.count({
                            where: buildAutomationRuleOccupancyWhere(params.accountId, candidate.automationId),
                        });
                        atCapacity = activeCount >= maxConcurrentRuns;
                        cappedRulesAtCapacity.set(candidate.automationId, atCapacity);
                    } else {
                        const activeCounts = new Map<string, number>();
                        const baseOccupancy = buildAutomationRuleOccupancyWhere(params.accountId, candidate.automationId);
                        for (const chunk of portableQueryChunks({
                            values: [...pendingRuleCaps.keys()],
                            bindingsPerValue: 1,
                            fixedBindings: 5,
                        })) {
                            const grouped = await tx.automationRun.groupBy({
                                by: ["automationId"],
                                where: {
                                    ...baseOccupancy,
                                    automationId: { in: [...chunk] },
                                },
                                _count: { _all: true },
                            });
                            for (const row of grouped) {
                                if (row.automationId) activeCounts.set(row.automationId, row._count._all);
                            }
                        }
                        for (const [ruleId, cap] of pendingRuleCaps) {
                            cappedRulesAtCapacity.set(ruleId, (activeCounts.get(ruleId) ?? 0) >= cap);
                        }
                        atCapacity = cappedRulesAtCapacity.get(candidate.automationId) ?? false;
                    }
                }
                if (atCapacity) continue;
            }
            if (!isClaimCandidateState(candidateState)) {
                continue;
            }
            if (!isRunClaimableState({
                state: candidateState,
                leaseExpiresAt: candidate.leaseExpiresAt,
                now,
            })) {
                continue;
            }
            const preclaimCurrentness = fencedCurrentness;
            const originalExecutionInputEnvelope = candidate.executionInputEnvelope;
            let firstFreeze: Awaited<ReturnType<typeof prepareUnstartedPredecessorInputTx>> = null;
            if ((params.scope === "workflow" || params.scope === "execution") && candidate.workflowCustodyState === null && candidate.executionInputEnvelope === null) {
                firstFreeze = await prepareUnstartedPredecessorInputTx(tx, {
                    accountId: params.accountId, candidate, accountMode: preclaimCurrentness.mode,
                    assignmentMachineIds: candidate.assignments.map(assignment => assignment.machineId),
                });
                if (!firstFreeze) continue;
                candidate = { ...candidate, executionInputEnvelope: firstFreeze.executionInputEnvelope,
                    workflowCustodyState: firstFreeze.workflowDefinitionEnvelope !== null ? "pending" : null };
            }
            // Frozen template bridges may enter the same Workflow admission
            // owner. Retained ciphertext is never opened here, nor is consent
            // inferred from the Automation's now-mutable definition.
            const parsedCandidateRecipe = parseAutomationRunExecutionRecipeV1(candidate.executionInputEnvelope);
            const candidateRecipeKind = recipeKindForClaimRun(candidate, parsedCandidateRecipe);
            let composerBirthRecoveryOnly: true | undefined;
            if (candidateRecipeKind === 'composer-v1' && parsedCandidateRecipe.kind === 'available'
                && automationComposerPurposeForTargetV1(parsedCandidateRecipe.recipe.target.kind) === COMPOSER_SESSION_START_PURPOSE_V1
                && candidate.causeScheduledFor !== null && candidate.automationId !== null
                && candidate.triggerId !== null && candidate.causeTriggerRevision !== null) {
                const scheduledFor = candidate.causeScheduledFor.getTime();
                const dueAt = candidate.dueAt.getTime();
                // Early presses have their own due instant. Retries also have a distinct occurrence key.
                const savedOccurrence = dueAt === scheduledFor && candidate.occurrenceKey === scheduledComposerOccurrenceKey({
                    automationId: candidate.automationId, triggerId: candidate.triggerId,
                    triggerRevision: candidate.causeTriggerRevision, scheduledFor,
                });
                if (savedOccurrence && candidate.attempt > 0) {
                    composerBirthRecoveryOnly = true;
                } else if (savedOccurrence && candidateState === 'queued') {
                    const presence = await tx.machine.findUnique({
                        where: { id: params.machineId }, select: { active: true, presenceTransitions: true },
                    });
                    const presenceAtDue = presence && classifyMachinePresenceAtInstant(presence, dueAt);
                    if (presenceAtDue !== 'present') {
                        await failAutomationRunWithoutContentInTx({
                            tx, accountId: params.accountId, runId: candidate.id, previousState: 'queued',
                            where: { revision: candidate.revision, attempt: 0 }, now, state: 'missed', settleWorkflowCustody: false,
                            errorCode: presenceAtDue === 'unavailable' ? 'machine_presence_at_due_unavailable' : 'machine_offline',
                        });
                        continue;
                    }
                }
            }
            const predecessorInput = candidateRecipeKind === "legacy"
                && (params.scope === "workflow" || params.scope === "execution")
                ? firstFreeze?.predecessorInput ?? readRetainedAutomationRunInput(candidate, preclaimCurrentness.mode) : null;
            if (candidateRecipeKind === "legacy"
                && (params.scope === "workflow" || params.scope === "execution") && !predecessorInput) {
                if (candidateState === "queued" && candidate.automationId !== null
                    && isRetainedAutomationRunInputEncryptedInPlainAccount(candidate.executionInputEnvelope, preclaimCurrentness.mode)) {
                    await failInvalidAutomationRunBeforeClaimTx({
                        tx, accountId: params.accountId, automationId: candidate.automationId,
                        runId: candidate.id, state: candidateState, runRevision: candidate.revision,
                        executionInputEnvelope: originalExecutionInputEnvelope,
                        errorCode: "automation_rearm_required", accountCurrentness: preclaimCurrentness, now,
                    });
                }
                continue;
            }
            if (predecessorInput && isUnstartedRetainedAutomationRun(candidate, preclaimCurrentness.mode)) {
                if (retainedReadinessHold === undefined) {
                    const machine = machineCustodianAccountId === params.accountId && machineInstallationId
                        ? { machineId: params.machineId, installationId: machineInstallationId } : undefined;
                    retainedReadinessHold = await readRetainedAutomationRunHoldInTx(tx, { accountId: params.accountId, machine });
                }
                if (retainedReadinessHold) continue;
            }
            // Causal depth is first-admission input. Once accepted, the Run's
            // immutable snapshot owns it; reclaim must survive source deletion.
            // The worker still revalidates accepted authorization before effects.
            const causeWorkDepth = candidate.workflowCustodyState === "pending"
                && candidate.workflowAcceptedSnapshotEnvelope !== null
                ? undefined
                : await readAutomationCauseWorkDepthTx(tx, { ...candidate, accountId: params.accountId,
                // Template bridge occurrences were Account-scoped. Their
                // immutable cause cannot acquire a later mutable Session scope.
                ...(predecessorInput ? { automation: { scopeSessionId: null } } : {}) });
            if (causeWorkDepth?.kind === "unavailable") {
                if (candidateState === "queued" && candidate.automationId !== null
                    && (candidate.workflowCustodyState === null || candidate.workflowCustodyState === "pending")) {
                    await failInvalidAutomationRunBeforeClaimTx({
                        tx, accountId: params.accountId, automationId: candidate.automationId,
                        runId: candidate.id, state: candidateState, runRevision: candidate.revision,
                        executionInputEnvelope: candidate.executionInputEnvelope,
                        workflowCustodyState: candidate.workflowCustodyState,
                        errorCode: causeWorkDepth.errorCode, accountCurrentness: preclaimCurrentness, now,
                    });
                }
                // Reclaim never terminalizes already-started custody from a missing source.
                continue;
            }
            if (!hasExactDerivedAssignmentIndex(candidate, parsedCandidateRecipe)) {
                if (candidateState === "queued" && candidate.automationId !== null) {
                    await failInvalidAutomationRunBeforeClaimTx({
                        tx,
                        accountId: params.accountId,
                        automationId: candidate.automationId,
                        runId: candidate.id,
                        state: candidateState,
                        runRevision: candidate.revision,
                        executionInputEnvelope: candidate.executionInputEnvelope,
                        accountCurrentness: preclaimCurrentness,
                        now,
                    });
                }
                continue;
            }

            if (
                candidateState !== "queued" && candidateState !== "pause_requested"
                && candidate.executionDispatchState === "dispatchPermitted"
            ) {
                if (!isAutomationCauseRow(candidate)) continue;
                await markAbandonedAutomationExecutionDispatchOutcomeUnknownTx({
                    tx,
                    accountId: params.accountId,
                    automationId: candidate.automationId,
                    runId: candidate.id,
                    state: candidateState,
                    runRevision: candidate.revision,
                    executionInputEnvelope: candidate.executionInputEnvelope,
                    expectedExecutionDispatchState: candidate.executionDispatchState,
                    accountCurrentness: preclaimCurrentness,
                    accountFence,
                    now,
                });
                invalidateCandidateOccupancyCaches(candidate);
                continue;
            }
            if (
                !hasClaimableFrozenRecipe({
                    accountId: params.accountId,
                    runId: candidate.id,
                    originKind: candidate.originKind,
                    executionInputEnvelope: candidate.executionInputEnvelope,
                    workflowAcceptedSnapshotEnvelope: candidate.workflowAcceptedSnapshotEnvelope,
                    workflowCustodyState: candidate.workflowCustodyState,
                    retainedV2OriginKind: candidate.originKind === "automation"
                        ? retainedV2OriginKindForRun(candidate)
                        : undefined,
                    accountCurrentness: preclaimCurrentness,
                    parsedRecipe: parsedCandidateRecipe,
                })
            ) {
                if (candidate.automationId !== null && candidateState !== "pause_requested") {
                    await failInvalidAutomationRunBeforeClaimTx({
                        tx,
                        accountId: params.accountId,
                        automationId: candidate.automationId,
                        runId: candidate.id,
                        state: candidateState,
                        runRevision: candidate.revision,
                        executionInputEnvelope: candidate.executionInputEnvelope,
                        accountCurrentness: preclaimCurrentness,
                        now,
                    });
                    if (candidateState !== "queued") invalidateCandidateOccupancyCaches(candidate);
                }
                continue;
            }

            if (!exactRunId && candidateState === "queued" && (candidate.attempt === 0
                || candidate.workflowCheckpointEnvelope === null)
                && candidate.workflowCustodyState === "pending" && candidate.automationId !== null) {
                const arm = await readArmedWorkflowStartForRunInTx(tx, { accountId: params.accountId, runId: candidate.id });
                if (arm.status === "automation_rearm_required") {
                    if ("privateStartRequired" in arm) continue;
                    await failInvalidAutomationRunBeforeClaimTx({
                        tx, accountId: params.accountId, automationId: candidate.automationId,
                        runId: candidate.id, state: candidateState, runRevision: candidate.revision,
                        executionInputEnvelope: candidate.executionInputEnvelope,
                        workflowCustodyState: candidate.workflowCustodyState,
                        errorCode: arm.status, accountCurrentness: preclaimCurrentness, now,
                    });
                    continue;
                }
            }

            const keptIdentity = keptAssignment && pressedIdentity && candidate.automationId !== null
                ? { ...pressedIdentity, automationId: candidate.automationId } : null;
            const pickupRefusal = pressedIdentity && (pressedDelivery || keptIdentity)
                ? await readPressedWorkflowPickupRefusalInTx(tx, {
                    ...pressedIdentity, checkpointEnvelope: candidate.workflowCheckpointEnvelope,
                }) : null;
            if (pickupRefusal) {
                const ended = await failAutomationRunWithoutContentInTx({
                    tx, accountId: candidate.accountId, runId: candidate.id, previousState: candidateState,
                    where: { revision: candidate.revision, workflowCheckpointEnvelope: null, workflowCustodyState: 'pending' },
                    errorCode: pickupRefusal, settleWorkflowCustody: true, tellPerson: keptIdentity !== null, now,
                });
                if (ended.changed) await markRunPickupChangedTx(tx, {
                    accountId: candidate.accountId, automationId: keptIdentity?.automationId ?? null, runId: candidate.id,
                });
                continue;
            }

            const frozenKept = keptIdentity && keptAssignment ? candidate.attempt === 0
                ? await freezeAutomationKeptStartInTx(tx, { ...keptIdentity, assignment: keptAssignment,
                    scheduled: candidate.causeKind === 'trigger' && candidate.causeTriggerKind === 'schedule' })
                : readFrozenKeptWorkflowRunAssignment(candidateAssignment?.restrictedRunGrant, keptIdentity) : null;
            const keptStart = frozenKept && frozenKept.encryptionMode === preclaimCurrentness.mode
                ? openAutomationKeptStartClaim(frozenKept) : null;
            if (keptIdentity && !keptStart) {
                if (candidateState === 'queued' && candidate.attempt === 0) await failInvalidAutomationRunBeforeClaimTx({
                    tx, accountId: params.accountId, automationId: keptIdentity.automationId,
                    runId: candidate.id, state: candidateState, runRevision: candidate.revision,
                    executionInputEnvelope: candidate.executionInputEnvelope, workflowCustodyState: 'pending',
                    errorCode: 'automation_rearm_required', accountCurrentness: preclaimCurrentness, now,
                });
                continue;
            }
            const updated = await tryClaimAutomationRunInTx({
                tx,
                runId: candidate.id,
                previousState: candidateState,
                expectedRunRevision: candidate.revision,
                executionInputEnvelope: originalExecutionInputEnvelope,
                errorCode: candidate.errorCode,
                ...(firstFreeze ? { firstFreeze } : {}),
                now,
                machineId: params.machineId,
                leaseExpiresAt,
                expectedTriggerKind: params.expectedTriggerKind,
            });
            if (updated.count !== 1) {
                continue;
            }
            if (frozenKept && candidate.attempt === 0) {
                await tx.automationRunAssignment.update({
                    where: { runId_machineId: { runId: candidate.id, machineId: params.machineId } },
                    data: { restrictedRunGrant: freezeKeptWorkflowRunAssignment(frozenKept) },
                });
            }

            const nextState = candidateState === "pause_requested" ? "pause_requested" : "claimed";
            const run = {
                ...candidate,
                state: nextState,
                workflowResumeRequestedRevision: null,
                claimedAt: now,
                claimedByMachineId: params.machineId,
                leaseExpiresAt,
                attempt: candidate.attempt + 1,
                revision: candidate.revision + 1,
                updatedAt: now,
                resultEnvelope: decodeStoredText(candidate.resultEnvelope, candidate.resultEnvelopeBytes),
                resultEnvelopeBytes: null,
            } satisfies AutomationClaimRun;
            const projectedRun = await projectClaimedRunWithTriggerCurrentness(tx, run, preclaimCurrentness);

            if (run.originKind !== "direct") assertAutomationClaimRun(run);
            const cursor = await markRunPickupChangedTx(tx, {
                accountId: params.accountId,
                automationId: run.originKind === "direct" ? null : run.automationId,
                runId: run.id,
            });
            const accountCurrentness = preclaimCurrentness;

            if (candidateState === "pause_requested") {
                // Workflow control states use the existing machine-only
                // projection; they are not Automation lifecycle enum members.
                afterTx(tx, () => emitAutomationRunUpdatedToMachineOnly({
                    accountId: params.accountId,
                    machineId: params.machineId,
                    run: { ...run, state: "pause_requested" },
                    cursor: cursor.resolveCursor(),
                }));
            } else if (run.originKind === "automation") {
                const automationRun = projectAutomationOriginRun(projectedRun);
                if (!automationRun) throw new Error("Claimed Automation Run has invalid origin correspondence");
                const previousState = candidateState;
                afterTx(tx, () => {
                    emitAutomationRunTransition({
                        accountId: params.accountId,
                        run: automationRun,
                        previousState,
                        cursor: cursor.resolveCursor(),
                    });
                });
            }

            const recipeKind = projectedRun.workflowCustodyState === candidate.workflowCustodyState
                && projectedRun.executionInputEnvelope === candidate.executionInputEnvelope
                ? candidateRecipeKind
                : recipeKindForClaimRun(projectedRun);
            // Discovery offers a retained 0.2 assignment, which names no installation, only to the Account's own computer.
            const isOwnUnboundAssignment = !candidateAssignment && candidateSearch.allowUnboundMachineAssignment
                && candidate.assignments.some(item => item.machineId === params.machineId && item.admittedMachineInstallationId === null);
            const role = MachineAccessRoleV1Schema.safeParse(isOwnUnboundAssignment ? "manage" : candidateAssignment?.admittedMachineRole);
            const admissionMode = pressedClaim ? accountCurrentness.mode : machineEncryptionMode;
            // The computer compares another person's start with its owner's share record.
            const ownerShareFacts = params.claimRequest && machineCustodianAccountId !== params.accountId
                ? await readActiveMachineAdmissionInTx(tx, { actorAccountId: params.accountId, machineId: params.machineId }) : null;
            const machineAdmission = (recipeKind === "workflow-v2" || recipeKind === "legacy") && params.claimRequest
                && role.success && machineInstallationId && machineCustodianAccountId && admissionMode ? {
                    actorAccountId: params.accountId, custodianAccountId: machineCustodianAccountId,
                    machineId: params.machineId, installationId: machineInstallationId,
                    role: role.data, encryptionMode: admissionMode,
                    ...(ownerShareFacts?.admittedTeamIds ? { admittedTeamIds: ownerShareFacts.admittedTeamIds } : {}),
                    ...(ownerShareFacts?.metadataVersion === undefined ? {} : { metadataVersion: ownerShareFacts.metadataVersion }),
                } : undefined;
            let workflowSnapshot: AutomationClaimResult["workflowSnapshot"];
            if (
                params.includeInitialWorkflowSnapshot === true
                && run.attempt === 1
                && run.state === "claimed"
                && run.workflowCustodyState !== null
                && run.workflowAcceptedSnapshotEnvelope !== null
                && candidate.workflowCheckpointEnvelope === null
                && run.resultEnvelope === null
            ) {
                const existingInvocation = await tx.workflowRunInvocation.findFirst({
                    where: { runId: run.id },
                    select: { id: true },
                });
                if (!existingInvocation) {
                    const keyCensus = await projectWorkflowRunKeysFromOwnerInTx(tx, {
                        actorAccountId: params.accountId,
                        runId: run.id,
                        row: {
                            accountId: run.accountId,
                            sourceArtifactId: candidate.sourceArtifactId,
                            visibleTeamId: candidate.visibleTeamId,
                        },
                        ownerAccount: {
                            id: params.accountId,
                            publicKey: accountFence.account.publicKey,
                            encryptionMode: accountFence.account.encryptionMode,
                            contentPublicKey: accountFence.account.contentPublicKey,
                            contentPublicKeySig: accountFence.account.contentPublicKeySig,
                            seq: accountFence.account.version,
                        },
                    });
                    const ascAssignments = [...candidate.assignments]
                        .sort((left, right) => left.priority - right.priority)
                        .slice(0, 1)
                        .map((item) => ({ machineId: item.machineId }));
                    const summary = projectWorkflowRunSummary({
                        ...candidate,
                        state: "claimed",
                        revision: run.revision,
                        attempt: run.attempt,
                        claimedByMachineId: run.claimedByMachineId,
                        updatedAt: run.updatedAt,
                        assignments: ascAssignments,
                        workflowInvocations: [],
                        _count: { workflowInvocations: 0 },
                        invocationAttentionRequired: false,
                        frontierContinuationAvailable: false,
                    }, params.accountId);
                    workflowSnapshot = {
                        run: summary,
                        keyCensus,
                        checkpointEnvelope: null,
                        resultEnvelope: null,
                        ...(isManualObservationComparison(candidate.observationReservationKey) ? { compareObservation: true } : {}),
                    };
                }
            }
            const settled = await settleClaimRequest({
                run: { ...projectedRun, recipeKind, ...(machineAdmission ? { machineAdmission } : {}),
                    ...(composerBirthRecoveryOnly ? { composerBirthRecoveryOnly } : {}),
                    // The CAS consumed this request. Keep it only in this exact
                    // claim/receipt, never in the re-read mutable Run row.
                    workflowResumeRequestedRevision: candidate.workflowResumeRequestedRevision,
                    ...(causeWorkDepth?.kind === "available" ? { causeWorkDepth: causeWorkDepth.workDepth } : {}) },
                accountCurrentness,
                ...(workflowSnapshot ? { workflowSnapshot } : {}),
                ...pressedDelivery,
                ...(keptStart ? { keptStart: await projectAutomationKeptStartForClaimantInTx(tx, keptStart,
                    params.includeKeptWorkSettings === true && candidate.workflowAcceptedSnapshotEnvelope === null) } : {}),
                ...(hostedGrant && !("status" in hostedGrant) ? { restrictedRunGrant: hostedGrant } : {}),
            });
            return settled;
        }
            if (!mayHaveMoreCandidates) break;
            // Runs ended above have left the search. Skipping them too would jump over as many waiting Runs.
            discoverySkip += (await findClaimCandidates({
                ...candidateSearch,
                admittedMachineInstallationId: machineInstallationId,
                now,
                idsOnly: true,
                runIds: discoveredPageIds,
            })).length;
            if (singlePassDiscovery) {
                const nextPage = await findClaimCandidates({
                    ...candidateSearch,
                    admittedMachineInstallationId: machineInstallationId,
                    now,
                    skip: discoverySkip,
                    take: CLAIM_CANDIDATE_PAGE_SIZE,
                });
                discoveredPageIds = nextPage.map((candidate) => candidate.id);
                mayHaveMoreCandidates = nextPage.length === CLAIM_CANDIDATE_PAGE_SIZE;
                candidates = nextPage.filter((candidate) => !seenCandidateIds.has(candidate.id));
                for (const candidate of candidates) seenCandidateIds.add(candidate.id);
            } else {
                const nextDiscovered = await findClaimCandidates({
                    ...candidateSearch,
                    admittedMachineInstallationId: machineInstallationId,
                    now,
                    idsOnly: true,
                    skip: discoverySkip,
                    take: CLAIM_CANDIDATE_PAGE_SIZE,
                });
                discoveredPageIds = nextDiscovered.map((candidate) => candidate.id);
                mayHaveMoreCandidates = nextDiscovered.length === CLAIM_CANDIDATE_PAGE_SIZE;
                const nextDiscoveredRows = nextDiscovered.filter((candidate) => !seenCandidateIds.has(candidate.id));
                const nextIds = nextDiscoveredRows.map((candidate) => candidate.id);
                for (const id of nextIds) seenCandidateIds.add(id);
                if (nextIds.length === 0) {
                    candidates = [];
                    continue;
                }
                await acquireWorkflowPublicationLocksInTx(tx, {
                    accountId: params.accountId,
                    runIds: nextIds,
                    preloadedRuns: nextDiscoveredRows,
                    includeWatchers: "if_schedule_cause",
                    includeFollowDestinations: false,
                    includeManagedWakes: false,
                    includeLegacyPendingInputSessions: false,
                    includeWorkflowRunRecipients: false,
                });
                candidates = await findClaimCandidates({
                    ...candidateSearch,
                    admittedMachineInstallationId: machineInstallationId,
                    now,
                    runIds: nextIds,
                });
            }
        }

        if (claimRefusal) return { run: null, accountCurrentness: null, claimRefusal };
        return await settleClaimRequest({ run: null, accountCurrentness: null });
    }, { transactionClass: "automation-run-claim" });

    try {
        return await execute();
    } catch (error) {
        if (!params.claimRequest || !(error instanceof AutomationClaimReceiptConflictError)) {
            throw error;
        }
        const claimRequestNonceDigest = deriveClaimRequestNonceDigest({
            machineId: params.machineId,
            machineInstallationId: params.claimRequest.machineInstallationId,
            nonce: params.claimRequest.nonce,
        });
        return await inTx(async (tx) => {
            const now = new Date();
            if (restrictedGrant && !await verifyRestrictedWorkflowClaimGrantInTx(tx, { grant: restrictedGrant, now })) {
                return { run: null, accountCurrentness: null };
            }
            const hostedGrant = hostedClaim ? await readHostedRestrictedWorkflowClaimGrantInTx(tx, { target: hostedClaim, now }) : null;
            if (hostedClaim && (!hostedGrant || "status" in hostedGrant)) {
                return { run: null, accountCurrentness: null, ...(hostedGrant ? { claimRefusal: hostedGrant.status } : {}) };
            }
            const result = await resolveClaimReceiptTx({
                tx,
                accountId: params.accountId,
                machineId: params.machineId,
                machineInstallationId: params.claimRequest!.machineInstallationId,
                claimRequestNonceDigest,
                now,
                expectedTriggerKind: params.expectedTriggerKind,
                restrictedRunId: exactRunId,
                pressedCustodianAccountId: pressedClaim?.custodianAccountId,
                includeKeptWorkSettings: params.includeKeptWorkSettings,
            });
            if (!isSignedClaimCurrentAt(Date.now())) return { run: null, accountCurrentness: null };
            const replayed = result && { ...result,
                ...(result.receiptReplay && hostedGrant && !("status" in hostedGrant) ? { restrictedRunGrant: hostedGrant } : {}) };
            // A conflicting request never retries the non-idempotent effect.
            // The winner should be visible after the unique-key conflict; if a
            // provider cannot expose it, fail closed as the same no-Run shape.
            return replayed ?? { run: null, accountCurrentness: null };
        }, { transactionClass: "automation-run-claim-rejoin" });
    }
}

export async function heartbeatAutomationRun(params: {
    accountId: string;
    runId: string;
    machineId: string;
    attempt?: number;
    leaseDurationMs: number;
    expectedTriggerKind?: AutomationTriggerKind;

}): Promise<{ ok: boolean; leaseExpiresAt: Date | null }> {
    const expectedAttempt = params.attempt;
    if (expectedAttempt === undefined) {
        return { ok: false, leaseExpiresAt: null };
    }
    return await inTx(async (tx) => {
        // Lease heartbeats publish zero AccountChanges and touch no encrypted content;
        // only the Account encryption transition fence is required to fail closed during migration.
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return { ok: false, leaseExpiresAt: null };

        const now = new Date();
        const leaseExpiresAt = resolveClaimLeaseExpiresAt({ now, leaseDurationMs: params.leaseDurationMs });

        const updated = await tx.automationRun.updateMany({
            where: {
                id: params.runId,
                accountId: params.accountId,
                claimedByMachineId: params.machineId,
                attempt: expectedAttempt,
                state: { in: ["claimed", "running", "pause_requested"] },
                leaseExpiresAt: workerLeaseActiveWhere(now),
                ...expectedRunTriggerCauseWhere(params.expectedTriggerKind),
            },
            data: {
                leaseExpiresAt,
                updatedAt: now,
            },
        });

        if (updated.count !== 1) {
            return { ok: false, leaseExpiresAt: null };
        }

        return { ok: true, leaseExpiresAt };
    }, { transactionClass: "automation-run-heartbeat" });
}
