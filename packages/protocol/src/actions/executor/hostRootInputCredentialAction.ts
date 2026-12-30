import { isReviewRecordStepActionIdV1, isReviewScmPreparationEffectV1, REVIEW_GET_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '../actionIds.js';
import { isSealedLimitedTokenReviewBindingV1, readLimitedTokenReviewWorkflowV1 } from '../../reviews/reviewStart.js';
import type { ActionExecutorContext } from './types.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readDeploymentRoleRootInputV1 } from './deploymentRoleChild.js';
import { PROJECT_SETUP_SET_ACTION_ID_V1 } from '../projectActionIdsV1.js';
import { isProjectSetupSetChildInputV1 } from '../../projects/projectSetupSetV1.js';
import { isScmRefineInputPurposeV1, readScmRefineRootActionIdV1 } from './scmRefineInputPurpose.js';

export function readAdmittedLimitedTokenReviewWorkflowV1(context: ActionExecutorContext) {
  const caller = context.actionCaller;
  const authorization = context.externalActionExecutionAuthorization;
  if (caller?.kind !== 'workflowRun'
    || caller.authorization.externalActionExecutionAuthorization !== authorization) return;
  const workflow = readLimitedTokenReviewWorkflowV1(authorization?.binding);
  if (workflow?.runId === caller.runId) return workflow;
}

/** Host children and the receiver continuing verified native work retain the parent's scope. */
export function readHostRootInputCredentialActionV1(actionId: string, input: unknown,
  context: ActionExecutorContext, hostInternal: boolean, discovery = false): NonNullable<ReturnType<typeof readScmRefineRootActionIdV1>> | typeof PROJECT_SETUP_SET_ACTION_ID_V1 | typeof REVIEW_START_ACTION_ID_V1
    | NonNullable<ReturnType<typeof readDeploymentRoleRootInputV1>>['actionId'] | null {
  if (hostInternal && context.projectSetupSetRootInput
    && context.externalActionExecutionAuthorization?.binding.actionId === PROJECT_SETUP_SET_ACTION_ID_V1
    && isProjectSetupSetChildInputV1(context.projectSetupSetRootInput, actionId, input,
      context.externalActionExecutionAuthorization.binding.serverIdentityId)) return PROJECT_SETUP_SET_ACTION_ID_V1;
  const deployment = readDeploymentRoleRootInputV1(context, actionId, input, hostInternal);
  if (deployment) return deployment.actionId;
  const authorization = context.externalActionExecutionAuthorization;
  if ((hostInternal || context.externalActionContinuation === true)
    && authorization?.binding.actionId === REVIEW_START_ACTION_ID_V1
    && isSealedLimitedTokenReviewBindingV1(authorization.binding)
    && isReviewScmPreparationEffectV1(authorization.binding.actionId, actionId)) return REVIEW_START_ACTION_ID_V1;
  const data = readRecord(input);
  const review = isReviewRecordStepActionIdV1(actionId) && readAdmittedLimitedTokenReviewWorkflowV1(context);
  const round = readRecord(data.reviewRound);
  if (review && (discovery || (round.roundOrdinal === 1 && round.reviewId === review.reviewId)
    || (actionId === REVIEW_GET_ACTION_ID_V1 && data.reviewId === review.reviewId))) {
    return REVIEW_START_ACTION_ID_V1;
  }
  return hostInternal && authorization && isScmRefineInputPurposeV1({ authorization, effectActionId: actionId,
    sessionId: data.sessionId, machineId: context.defaultSessionMachineId
      ?? (context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : undefined),
    localId: data.localId, requestedAction: data.requestedAction, recipient: data.recipient })
    ? readScmRefineRootActionIdV1(authorization.binding.actionId) ?? null : null;
}
