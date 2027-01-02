import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import type { WorkflowDefinitionV1 } from './workflowV1.js';
import type { WorkflowRunStateV1 } from './workflowRunStateV1.js';
import { isTerminalAutomationRunStateV3 } from '../automations/automationRunStateV3.js';
import type { ActionId } from '../actions/actionIds.js';
import { REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '../actions/workflowTriggerActionIds.js';
import { isDeploymentBackupConfigureNativeAdmissionV1 } from '../deployments/deploymentCandidatePublicationV1.js';
import type { ExternalActionExecutionAuthorizationBindingV1, ReviewedActionChildHttpProofV1 } from '../actions/externalActionApi.js';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1, MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1, isMachineSetupCombinedActionIdV1 } from '../machines/managed/actionIdsV1.js';

/** A whole Review round has one continuation address in its source Run's Home. */
export function deriveReviewContinuationRunIdV1(sourceRunId: string, documentVersion?: unknown): string {
  return deriveWorkflowReplacementId([REVIEW_NEW_ROUND_ACTION_ID_V1, sourceRunId, ...(documentVersion === undefined ? [] : [documentVersion])]);
}

/** A selective retry keeps the source round and the exact selection the person pressed. */
export function deriveReviewWorkflowNewRoundRunIdV1(sourceRunId: string, input: Readonly<Record<string, unknown>>): string {
  const { reviewerIds, reviewers, scope, subject, tryItScope, continuedReviewId } = input;
  if (reviewerIds === undefined && tryItScope !== 'failed_only') {
    return deriveReviewContinuationRunIdV1(sourceRunId,
      subject && typeof subject === 'object' && 'bodyVersion' in subject ? subject.bodyVersion : undefined);
  }
  return deriveWorkflowReplacementId([REVIEW_NEW_ROUND_ACTION_ID_V1, sourceRunId,
    projectNativeJsonValueForTransport({ reviewerIds, reviewers, scope, subject, tryItScope, continuedReviewId })]);
}

export function hasReviewWorkflowRunEndedV1(state: WorkflowRunStateV1): boolean {
  return state === 'interrupted' || isTerminalAutomationRunStateV3(state);
}

/** Advance through ended attempts that never recorded a round. A missing Run names the next admission. */
export async function followReviewWorkflowContinuationV1<T>(
  sourceRunId: string,
  choices: Readonly<Record<string, unknown>>,
  read: (runId: string) => Promise<{ state: WorkflowRunStateV1; value: T } | null>,
  hasRound?: (runId: string, value: T) => Promise<boolean>,
): Promise<{ sourceRunId: string; nextRunId: string; incumbent: T | null; previous: T | null }> {
  let previous: T | null = null;
  for (;;) {
    const nextRunId = deriveReviewWorkflowNewRoundRunIdV1(sourceRunId, choices);
    const found = await read(nextRunId);
    if (!found || !hasReviewWorkflowRunEndedV1(found.state) || await hasRound?.(nextRunId, found.value)) {
      return { sourceRunId, nextRunId, incumbent: found?.value ?? null, previous };
    }
    sourceRunId = nextRunId;
    previous = found.value;
  }
}

/** Home and the combined Setup producer bind storage to the same original invocation. */
export function deriveMachineSetupCombinedRunIdV1(input: Readonly<{
  actionId?: typeof MACHINE_SETUP_APPLY_ACTION_ID_V1 | typeof MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1;
  homeId: string;
  accountId: string;
  requestId: string;
  reviewedChild?: Pick<ReviewedActionChildHttpProofV1, 'role' | 'inputDigest'>;
}>): string {
  return deriveWorkflowReplacementId([input.actionId ?? MACHINE_SETUP_APPLY_ACTION_ID_V1, input.homeId, input.accountId, input.requestId,
    ...(input.reviewedChild ? ['reviewed-action-child', input.reviewedChild.role, input.reviewedChild.inputDigest] : [])]);
}

/** A direct Workflow start declares its Run. Setup, rollout and Before/After derive theirs from the signed request. */
export function readWorkflowStartRunIdV1(
  binding: Readonly<{ actionId: string; serverIdentityId: string; accountId: string; requestId: string }>,
  declaredRunId?: string,
): string | undefined {
  const { actionId, serverIdentityId: homeId, accountId, requestId } = binding;
  if (isMachineSetupCombinedActionIdV1(actionId)) {
    return deriveMachineSetupCombinedRunIdV1({ actionId, homeId, accountId, requestId });
  }
  if (actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1) {
    return deriveWorkflowReplacementId([actionId, homeId, accountId, requestId]);
  }
  return actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? declaredRunId : undefined;
}

/** On an E2EE Account the signed Full Workflow start needs that Run's key; a Plain Account has none to send. */
export function requiresWorkflowRunBirthV1(binding: Pick<ExternalActionExecutionAuthorizationBindingV1,
  'actionId' | 'fullRequesterStart' | 'accountEncryptionMode' | 'workflowRequesterConfirmation'>): boolean {
  return binding.fullRequesterStart === true && binding.accountEncryptionMode === 'e2ee'
    && (binding.workflowRequesterConfirmation !== undefined
      || binding.actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1);
}

/** The Backup Setup Run belongs to the exact reviewed root and installed receiver. */
export function deriveBackupReceiverSetupRunIdV1(
  binding: ExternalActionExecutionAuthorizationBindingV1,
  child: ReviewedActionChildHttpProofV1,
): string | null {
  const native = binding.deploymentNativeAdmission;
  const apply = BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply;
  if (child.actionId !== apply.action || child.role !== apply.role || !binding.requestEnvelopeDigest
    || !isDeploymentBackupConfigureNativeAdmissionV1(native) || !native.receiverMachineId || !native.receiverInstallationId) return null;
  return deriveWorkflowReplacementId([apply.action, binding.serverIdentityId, binding.accountId,
    binding.requestId, child.role, child.inputDigest, native.environmentId, native.receiverMachineId,
    native.receiverInstallationId, binding.requestEnvelopeDigest]);
}

const WORKFLOW_QUESTION_PREFIX = 'workflow-run:';

/** Start and reconciliation share one ordinary-post mutation identity. */
export function buildDiscussionWorkflowQuestionLocalId(runId: string): string {
    return `${WORKFLOW_QUESTION_PREFIX}${runId}`;
}

export function isDiscussionWorkflowQuestionLocalId(localId: string): boolean {
  return localId.startsWith(WORKFLOW_QUESTION_PREFIX) && localId.length > WORKFLOW_QUESTION_PREFIX.length;
}

/** One Discussion mutation identity for one accepted leaf attempt, shared by all transports and recovery. */
export function deriveWorkflowDiscussionReplyLocalIdV1(input: Readonly<{ runId: string; invocationRecordId: string; invocationAttempt: string }>): string {
  return deriveWorkflowReplacementId(['workflow.discussion.reply', input.runId, input.invocationRecordId, input.invocationAttempt]);
}

/** A note ordinal has one retry identity within its exact accepted result attempt. */
export function deriveWorkflowCanvasDiscussionLocalIdV1(input: Readonly<{
  result: Readonly<{ runId: string; invocationRecordId: string; invocationAttempt: string }>;
  ordinal: readonly number[];
}>): string {
  return deriveWorkflowReplacementId(['workflow.discussion.canvas', input.result.runId,
    input.result.invocationRecordId, input.result.invocationAttempt, input.ordinal]);
}

/** The first proposal keeps the hold identity; a changed proposal has its own semantic identity. */
export function deriveWorkflowPlanRunIdV1(runId: string, invocationId: string, normalizedProposal?: WorkflowDefinitionV1): string {
  return deriveWorkflowReplacementId(['workflow.review.plan_run', runId, invocationId,
    ...(normalizedProposal === undefined ? [] : [createCanonicalJsonSigningInput(normalizedProposal)])]);
}

/** Stable request identity shared by admission, recovery and review rejoin. */
export function deriveWorkflowReplacementId(parts: readonly unknown[]): string {
  const hex = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(parts)))).slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`;
}

/** A new observation's Automation and trigger share the Action's stable request identity. */
export function deriveWorkflowObservationTriggerIdentityV1(
  accountId: string,
  requestId: string,
  eventRef?: Readonly<{ pluginId: string; localId: string }>,
) {
  const identity = [
    WORKFLOW_TRIGGER_ADD_ACTION_ID,
    accountId,
    requestId,
    ...(eventRef ? [eventRef.pluginId, eventRef.localId] : []),
  ];
  return {
    automationId: deriveWorkflowReplacementId([...identity, 'automation']),
    triggerId: deriveWorkflowReplacementId([...identity, 'trigger']),
  };
}

/** Stable identity for one child position within its parent Action invocation. */
export function deriveActionChildRequestIdV1(input: Readonly<{
  parentRequestId: string;
  parentActionId: ActionId;
  childActionId: ActionId;
  position: number;
}>): string {
  return deriveWorkflowReplacementId(['action.child', input.parentRequestId,
    input.parentActionId, input.childActionId, input.position]);
}
