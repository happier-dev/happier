import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import type { ActionExecutorContext, ExternalActionExecutionAuthorizationV1, ExternalActionTargetV1 } from '@happier-dev/protocol';
import { readHostAdmittedReviewedChildHttpProofV1, readHostReviewedChildOriginalAuthorizationV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  EXTERNAL_ACTION_REVIEWED_CHILD_HEADER, EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1, type ReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  encodeDeploymentChildExecutionV1,
  encodeExternalActionResolvedTargetV1,
  encodeReviewedActionChildHttpProofV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { readDeploymentReferenceServiceListEnvironmentIdV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import type { WorkspaceSyncSourceExecutionV1 } from '@happier-dev/protocol/socketRpc';

import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAcceptedWorkflowRunId } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { requesterAccountEncryptionMode, type RequesterAccountAuthorizationHeaders } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { DeploymentArchiveOriginForHost, ExternalActionMachineRequestSigningKey } from './externalActionExecutionAuthorization';

// Session reads import this module, so it never imports one itself.

export function createExternalActionAuthorizedRequestHeaders(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  effectActionId: string;
  target: ExternalActionTargetV1;
  installationId: string;
  method: string;
  path: string;
  body?: unknown;
  idempotencyKey?: string;
  reviewedChild?: ReviewedActionChildHttpProofV1;
  deploymentChildExecution?: WorkspaceSyncSourceExecutionV1;
  deploymentArchiveOrigin?: DeploymentArchiveOriginForHost;
  deploymentNativeIncumbentSource?: import('@happier-dev/protocol/actions/externalActionExecutionAuthorization').DeploymentChildExecutionProofV1['nativeIncumbentSource'];
  privateKey: ExternalActionMachineRequestSigningKey;
}>): RequesterAccountAuthorizationHeaders {
  const binding = input.authorization.binding;
  const mode = input.authorization.requesterAccountProjection?.accountEncryptionMode
    ?? binding.accountEncryptionMode;
  // The Session source spends a root bound to another Machine with its own key.
  // As in its Machine RPC, the signed bytes name the bound installation.
  const installationId = 'authentication' in binding && binding.sessionActionOrigin
    && binding.sessionActionSource?.installationId === input.installationId ? binding.installationId : input.installationId;
  const workflowRunId = readAcceptedWorkflowRunId(input.authorization);
  return {
    ...(mode === undefined ? {} : { [requesterAccountEncryptionMode]: mode }),
    ...(workflowRunId === undefined ? {} : { [EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1]: workflowRunId }),
    ...(input.idempotencyKey === undefined ? {} : { 'Idempotency-Key': input.idempotencyKey }),
    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: input.authorization.token,
    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: input.effectActionId,
    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(input.target),
    ...(input.reviewedChild ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(input.reviewedChild) } : {}),
    ...(input.deploymentChildExecution ? { [EXTERNAL_ACTION_DEPLOYMENT_CHILD_EXECUTION_HEADER]:
      encodeDeploymentChildExecutionV1(input.deploymentChildExecution, input.deploymentArchiveOrigin, input.deploymentNativeIncumbentSource) } : {}),
    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
      authorizationToken: input.authorization.token,
      effectActionId: input.effectActionId,
      target: input.target,
      installationId,
      requestId: binding.requestId,
      method: input.method,
      path: input.path,
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
      ...(input.reviewedChild ? { reviewedChild: input.reviewedChild } : {}),
      ...(input.deploymentChildExecution ? { deploymentChildExecution: input.deploymentChildExecution } : {}),
      ...(input.deploymentArchiveOrigin ? { deploymentArchiveOrigin: input.deploymentArchiveOrigin } : {}),
      ...(input.deploymentNativeIncumbentSource ? { deploymentNativeIncumbentSource: input.deploymentNativeIncumbentSource } : {}),
      privateKey: input.privateKey,
    }, signCliMachineInstallationMessage),
  };
}

/** Build the request proof consumed by credentialAxios, which frames it and projects Home's refusal. */
export async function resolveExternalActionRequesterServerRequestHeaders(input: Readonly<{
  context: Pick<ActionExecutorContext, 'signal' | 'externalActionExecutionAuthorization'>;
  effectActionId: string;
  serverHttpBaseUrl: string;
  method: string;
  path: string;
  body?: unknown;
}>): Promise<RequesterAccountAuthorizationHeaders | null> {
  const child = readHostAdmittedReviewedChildHttpProofV1(input.context);
  const carried = input.context.externalActionExecutionAuthorization;
  const servicesRead = readDeploymentReferenceServiceListEnvironmentIdV1(carried?.binding, input.effectActionId, child);
  const authorization = servicesRead ? readHostReviewedChildOriginalAuthorizationV1(input.context) : carried;
  const projection = authorization?.requesterHttpProjection;
  if (!authorization || !projection || projection.accountId !== authorization.binding.accountId
    || normalizeServerHttpBaseUrl(projection.serverHttpBaseUrl) !== normalizeServerHttpBaseUrl(input.serverHttpBaseUrl)
    || input.context.signal?.aborted || !await projection.isCurrent()) return null;
  const headers = await projection.createRequestHeaders({ effectActionId: input.effectActionId, method: input.method, path: input.path,
    ...(input.body === undefined ? {} : { body: input.body }),
    ...(input.context.signal ? { signal: input.context.signal } : {}),
    ...(child && (child.actionId === input.effectActionId || servicesRead) ? { reviewedChild: child } : {}),
  });
  return headers ? { ...headers, ...(projection.accountEncryptionMode === undefined ? {}
    : { [requesterAccountEncryptionMode]: projection.accountEncryptionMode }) } : null;
}
