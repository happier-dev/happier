import { RpcError, RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ActionOperationRpcContext } from './actionOperationRpcHandlers';
import type { ActionOperationScope, DeploymentTokenOperationOrigin } from './actionOperationTypes';

type DeploymentTokenWorkActionId = typeof API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1[number];

/** Work a token can start in an Environment and then follow by its operation. */
export function isDeploymentTokenWorkActionId(actionId: string): actionId is DeploymentTokenWorkActionId {
  return API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1.some(id => id === actionId);
}

/** Read only the transport-verified root; public Action input never supplies token custody. */
export function readDeploymentTokenOperationOrigin(input: Readonly<{
  actionId: DeploymentTokenWorkActionId | 'action.operations.get';
  scope: ActionOperationScope;
  context?: ActionOperationRpcContext;
  /** The work's own input must agree with its admitted root. */
  environmentId?: string;
}>): DeploymentTokenOperationOrigin | undefined {
  const binding = input.context?.callerInputAuthorization?.binding;
  if (!binding || !('credentialId' in binding)) return undefined;
  const targets = binding.grant.targets;
  const environments = targets?.environments;
  const environmentOnlyRead = input.actionId === 'action.operations.get'
    && targets !== null && targets.machines.length === 0
    && environments !== undefined && environments.length > 0;
  // Ordinary Machine-grant observations retain their existing authority. The
  // fixed CI grant has no Machine target and must use its Home-bound Env scope.
  if (input.actionId === 'action.operations.get' && !binding.environmentId && !environmentOnlyRead) return undefined;
  // Only a deploy is always decided by its Environment. A token for a computer starts and reads other work as that
  // computer's, and a rollback or backup inside a deploy belongs to the deploy.
  if (input.actionId !== 'deployments.deploy' && (targets !== null && !environments?.length
    || input.actionId !== 'action.operations.get' && binding.actionId !== input.actionId)) return undefined;
  const machine = input.context?.machineAdmission;
  if (!machine || binding.actionId !== input.actionId || binding.accountId !== input.scope.accountId
    || binding.machineId !== input.scope.machineId || binding.installationId !== machine.installationId
    || binding.custodianAccountId !== machine.custodianAccountId
    || binding.target.kind !== 'machine' || binding.target.machineId !== input.scope.machineId
    || !binding.environmentId || targets !== null && !environments?.includes(binding.environmentId)
    || input.actionId !== 'action.operations.get' && binding.environmentId !== input.environmentId) {
    throw new RpcError(RPC_ERROR_MESSAGES.FORBIDDEN, RPC_ERROR_CODES.FORBIDDEN);
  }
  return { serverIdentityId: binding.serverIdentityId, credentialId: binding.credentialId,
    environmentId: binding.environmentId };
}
