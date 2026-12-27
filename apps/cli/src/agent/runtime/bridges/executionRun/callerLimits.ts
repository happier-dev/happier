import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseExecutionRunStartOutsideCallerGrantV1 } from '@happier-dev/protocol/actions/executor/executionRuns';
import type { ExecutionRunAdmittedPendingInputV1 } from '@/api/session/client/transport/sessionClientInteractionApi';
import type { ExecutionRunState } from './executionRunTypes';

export type ExecutionRunCallerLimits = Parameters<typeof refuseExecutionRunStartOutsideCallerGrantV1>[1];
type LimitedRun = Pick<ExecutionRunState, 'backendTarget' | 'intent' | 'intentInput' | 'launch' | 'permissionMode'>;

/** A caller may continue an existing Run only when its limits would also let it start that Run. */
export function refuseExecutionRunOutsideCallerLimits(
  run: LimitedRun,
  caller: ExecutionRunCallerLimits | undefined,
): Pick<ActionExecuteFailure, 'ok' | 'errorCode' | 'error'> | null {
  const { modelId, modelSelection, teamCredentialModel, runnerAgentTarget } = run.launch ?? {};
  const refusal = refuseExecutionRunStartOutsideCallerGrantV1({ intent: run.intent, intentInput: run.intentInput,
    backendTarget: run.backendTarget, runnerAgentTarget, modelId, modelSelection, teamCredentialModel,
    permissionMode: run.permissionMode }, caller ?? {});
  // The refusal names a Start, and its details say that no Run was created. This Run exists.
  return refusal && { ok: false, errorCode: refusal.errorCode, error: refusal.error };
}

/**
 * A message takes its sender's API token limits with it in Home's receipt. A collaborator's permission
 * modes there may be what sharing allows, which says nothing about this Run; only a token limits models.
 */
export function refuseExecutionRunInputOutsideTokenLimits(
  run: LimitedRun,
  receipt: ExecutionRunAdmittedPendingInputV1['inputAdmissionReceipt'],
): 'model_not_granted' | 'permission_mode_not_granted' | null {
  if (!receipt?.callerInputConstraints) return null;
  const { models, permissionModes } = receipt.callerInputConstraints;
  const shared = receipt.sessionRelationship === 'sharedEditor' || receipt.sessionRelationship === 'sharedAdmin';
  const refusal = refuseExecutionRunOutsideCallerLimits(run, {
    callerInputConstraints: { models, permissionModes: shared ? null : permissionModes } });
  if (!refusal) return null;
  return refusal.errorCode === 'model_not_granted' ? 'model_not_granted' : 'permission_mode_not_granted';
}
