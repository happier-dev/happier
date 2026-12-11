import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, isDeploymentBackupActionIdV1, isDeploymentBackupReadActionIdV1, isDeploymentReadActionIdV1, isDeploymentTransportActionIdV1, type DeploymentBackupActionIdV1, type DeploymentTransportActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import type { ActionSpec } from '@happier-dev/protocol/actions';
import { materializeActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecNormalization';
import { DEPLOYMENT_ACTION_SPECS_V1 } from '@happier-dev/protocol/actions/specs/deployments';
import { isDeploymentDataRoleBindingWriteV1, isDeploymentEnvironmentPlacementActionV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { createCliActionDeps } from './createCliActionDeps';

let cachedDeploymentSpecsById: ReadonlyMap<string, ActionSpec> | null = null;
function getDeploymentActionSpec(actionId: string): ActionSpec {
  if (cachedDeploymentSpecsById === null) {
    const byId = new Map<string, ActionSpec>();
    for (const declaration of DEPLOYMENT_ACTION_SPECS_V1) {
      byId.set(declaration.id, materializeActionSpec(declaration));
    }
    cachedDeploymentSpecsById = byId;
  }
  const spec = cachedDeploymentSpecsById.get(actionId);
  if (!spec) throw new Error(`Unknown deployment ActionSpec: ${actionId}`);
  return spec;
}

export function isControllerDeploymentMutationAction(actionId: string, input: unknown): boolean {
  if (actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1) {
    return isDeploymentDataRoleBindingWriteV1(input);
  }
  return actionId === 'deployments.deploy' || actionId === 'deployments.rollback'
    || actionId === 'deployments.promote' || actionId === 'deployments.teardown'
    || actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1
      && getDeploymentActionSpec(DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1).safetyForInput?.(input) !== 'safe';
}

/** The coordinator carries the accepted parent, while the receiver carries its own exact child proof. */
export function readControllerDeploymentWorkflowCaller(actionId: string, context: ActionExecutorContext) {
  const caller = context.actionCaller;
  if (caller?.kind !== 'workflowRun' || context.executionRunWorkflowRunId !== caller.runId
    || context.externalActionCredential || context.rpcSessionAuthorization) return null;
  const carried = context.externalActionExecutionAuthorization;
  return !carried || (actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
    || actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1
    || actionId === 'deployments.deploy')
    && carried === caller.authorization.externalActionExecutionAuthorization
    && carried.binding.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 ? caller : null;
}

/**
 * A Workflow's backup or restore without its own signed root spends the Workflow's
 * Home admission (the relay), including an approved replay on a daemon that also
 * hosts the installed owner. A received root stays with the installed owner.
 */
export function relaysWorkflowDeploymentBackup(actionId: string, context: ActionExecutorContext): boolean {
  return (isDeploymentBackupActionIdV1(actionId) || actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1)
    && readControllerDeploymentWorkflowCaller(actionId, context) !== null;
}

/** Selects the installed deployment dispatch path for original Actions. */
export function readControllerDeploymentDispatch(
  params: Pick<Parameters<typeof createCliActionDeps>[0],
    'credentials' | 'deploymentAction' | 'deploymentTemplateInstantiate' | 'deploymentMoveToRepository'
    | 'deploymentTelemetrySet'>
    & Readonly<{
      deploymentBackupAction?: ActionExecutorDeps['deploymentBackupAction'];
      deploymentRestore?: ActionExecutorDeps['deploymentRestore'];
      machineId?: string;
    }>,
  actionId: string, input: unknown, context: ActionExecutorContext,
): Readonly<{ actionId: DeploymentTransportActionIdV1 | DeploymentBackupActionIdV1
  | typeof DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1
  | typeof DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
  | typeof DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1; caller: 'host' | 'workflow' }> | null {
  const authored = actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1
    ? DeploymentEnvironmentCreateIntentInputV1Schema.safeParse(input) : null;
  const previewCreate = authored?.success === true && authored.data.preview !== undefined;
  const controllerCreate = previewCreate || (context.surface === 'mcp' && authored?.success === true && authored.data.controllerMachineId !== undefined);
  const backupDispatch = (isDeploymentBackupActionIdV1(actionId) && !isDeploymentBackupReadActionIdV1(actionId))
    || actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1;
  const semanticRoot = actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 || actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1
    || actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1 || controllerCreate;
  const dispatchActionId = actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
    || actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1
    || actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1
    || (actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 && controllerCreate)
    || backupDispatch
    || isDeploymentTransportActionIdV1(actionId) && !isDeploymentReadActionIdV1(actionId)
      && isDeploymentEnvironmentPlacementActionV1(actionId, input,
        resolveActionExecutionPlacementForInput(getDeploymentActionSpec(actionId), input, context.actionCaller, context.surface ?? 'cli'),
        { canPrepareAccountBindings: true })
    ? actionId : null;
  if (!dispatchActionId) return null;
  if ((actionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 ? params.deploymentTemplateInstantiate
    : actionId === DEPLOYMENT_ENVIRONMENT_MOVE_TO_REPOSITORY_ACTION_ID_V1 ? params.deploymentMoveToRepository
    : actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 ? params.deploymentTelemetrySet
    : actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 ? params.deploymentRestore
    : isDeploymentBackupActionIdV1(actionId) ? params.deploymentBackupAction
    : params.deploymentAction)) return null;
  if (!backupDispatch && readControllerDeploymentWorkflowCaller(actionId, context)) return { actionId: dispatchActionId, caller: 'workflow' };
  if (context.externalActionExecutionAuthorization || context.externalActionCredential || context.rpcSessionAuthorization) return null;
  if (params.credentials && params.credentials.credentialProvenance !== 'api_token'
    && (context.surface === undefined || context.surface === 'cli' || context.surface === 'mcp' || context.surface === 'agent')
    && (!context.actionCaller || context.actionCaller.kind === 'host')
    && (semanticRoot || !params.machineId)
    && (!context.externalActionTarget || controllerCreate) && !context.causalPermissionAuthority
    && !context.approvedActionReplay && !context.presentUserApproval
    && typeof input === 'object' && input !== null
    && (actionId === DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1 || !('contentArtifactId' in input))) return { actionId: dispatchActionId, caller: 'host' };
  return null;
}
