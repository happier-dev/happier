import { ExecutionRunStartAdmissionRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { defaultExecutionRunPermissionMode, executionRunPermissionIntentV1, executionRunPermissionModeFromSessionModeV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { assertNonEscalatingPermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { areExecutionRunBackendTargetsEqual } from '@/agent/runtime/bridges/executionRun/backendTargets';
import type { ExecutionRunAppliedParentSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { logger } from '@/ui/logger';

const sharedStartFields = new Set([
  'sessionId', 'intent', 'instructions', 'retentionPolicy', 'runClass', 'ioMode', 'localInputId', 'display', 'launchOrigin',
  'structuredInput', 'notifyParentOnCompletion', 'backendTarget', 'modelId', 'modelSelection', 'teamCredentialModel',
  'connectedServices', 'permissionMode',
]);

/** The Session runtime owns the concrete selection. A shared start uses it as applied. */
export function admitSharedSessionRunSelection(
  input: Record<string, unknown>, selection: ExecutionRunAppliedParentSelection | undefined,
  permission: 'inherit' | 'owner_choice' = 'inherit',
) {
  const mismatch = (field: string | number | symbol | undefined) => {
    const fieldName = typeof field === 'string' && Object.hasOwn(ExecutionRunStartAdmissionRequestSchema.shape, field)
      ? field : 'start';
    logger.debug('[ExecutionRun] Session selection mismatch', { field: fieldName });
    return {
      ok: false as const, errorCode: 'execution_run_selection_mismatch',
      error: 'Start this Agent Run with the Session’s Agent, model, sign-in and permission mode.',
      details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
    };
  };
  if (!selection || selection.status !== 'applied' || !selection.permissionMode) {
    const failureCause = selection?.status === 'unavailable' ? selection.failureCause : undefined;
    return {
      ok: false as const, errorCode: 'execution_run_parent_selection_unavailable',
      error: 'The Session’s current Agent, model and sign-in are unavailable.',
      ...(failureCause ? { failureCause } : {}),
      details: withExecutionRunStartFailureDetails(failureCause, 'noRunCreated'),
    };
  }
  const sessionPermission = executionRunPermissionModeFromSessionModeV1(selection.permissionMode);
  const request = ExecutionRunStartAdmissionRequestSchema.safeParse({
    ...input,
    backendTarget: input.backendTarget === undefined ? selection.backendTarget : input.backendTarget,
    permissionMode: input.permissionMode === undefined ? sessionPermission : input.permissionMode,
  });
  if (!request.success) return mismatch(request.error.issues[0]?.path[0]);
  if (request.data.intent !== 'delegate' && request.data.intent !== 'agent') return mismatch('intent');
  const unsupportedField = Object.keys(input).find(field => !sharedStartFields.has(field));
  if (unsupportedField !== undefined) return mismatch(unsupportedField);
  const { backendTarget, modelId, modelSelection, teamCredentialModel, connectedServices, permissionMode } = request.data;
  // A narrower mode is honoured. The delegate default stands for "no choice", so the Session's own mode bounds it.
  const isWider = !assertNonEscalatingPermissionMode({ requestedMode: permissionMode, callerMode: sessionPermission }).ok;
  const isUntouchedDefault = request.data.intent === 'delegate' && permissionMode === defaultExecutionRunPermissionMode('delegate');
  if (isWider && !isUntouchedDefault && permission === 'inherit') {
    return mismatch('permissionMode');
  }
  if (backendTarget && !areExecutionRunBackendTargetsEqual(backendTarget, selection.backendTarget)) return mismatch('backendTarget');
  if (modelId !== undefined && modelId !== selection.modelId) return mismatch('modelId');
  if (modelSelection !== undefined && !sameStrictJsonValue(modelSelection, selection.modelSelection ?? null)) {
    return mismatch('modelSelection');
  }
  if (teamCredentialModel !== undefined && !sameStrictJsonValue(teamCredentialModel, selection.teamCredentialModel)) {
    return mismatch('teamCredentialModel');
  }
  if (connectedServices !== undefined && !sameStrictJsonValue(connectedServices, selection.connectedServices)) {
    return mismatch('connectedServices');
  }
  const ceiling = executionRunPermissionIntentV1(sessionPermission);
  const { modelId: _modelId, modelSelection: _modelSelection, teamCredentialModel: _teamCredentialModel,
    connectedServices: _connectedServices, ...start } = input;
  return { ok: true as const, ceiling, selection, launchOrigin: request.data.launchOrigin,
    input: { ...start, backendTarget: selection.backendTarget, permissionMode: isWider && isUntouchedDefault ? sessionPermission : permissionMode },
  };
}
