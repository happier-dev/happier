import type { ExternalActionExecutionAuthorizationV1 } from './externalActionApi.js';
import { readScmRefineRootActionIdV1, readScmRefineSavedSessionStatementV1 } from './executor/scmRefineInputPurpose.js';
import {
  encodeExternalActionApprovalInputV1, encodeExternalActionMachineRequestV1, encodeExternalActionMachineRpcRequestV1,
  type ExternalActionApprovalInputV1, type ExternalActionMachineRequestV1, type ExternalActionMachineRpcRequestV1,
} from './externalActionExecutionAuthorization.js';
import { DeploymentChildExecutionProofV1Schema, type DeploymentChildExecutionProofV1 } from '../deployments/deploymentChildExecutionProofV1.js';
import {
  signMachineInstallationMessage, signMachineInstallationStatement, verifyMachineInstallationStatement,
} from '../machines/identity/installationSignature.js';
import type { WorkspaceSyncSourceExecutionV1 } from '../rpc/socket.js';

type Signer = Readonly<{ privateKey: string | Uint8Array }>;
type Signed = Readonly<{ publicKey: string | Uint8Array; signature: string }>;
type ChildExecution = Readonly<{ deploymentChildExecution?: WorkspaceSyncSourceExecutionV1 | DeploymentChildExecutionProofV1 }>;

function readChildExecution(child: ChildExecution['deploymentChildExecution']) {
  return child && 'paramsDigest' in child
    ? { proof: DeploymentChildExecutionProofV1Schema.parse(child) } : { execution: child };
}

export function signExternalActionMachineRpcRequestV1(input: ExternalActionMachineRpcRequestV1 & Signer,
  signMessage = signMachineInstallationMessage): string {
  return signMachineInstallationStatement(encodeExternalActionMachineRpcRequestV1(input), input.privateKey, signMessage);
}

export function verifyExternalActionMachineRpcRequestV1(input: Omit<ExternalActionMachineRpcRequestV1, 'deploymentChildExecution'>
  & ChildExecution & Signed & Readonly<{
    /** Verification-only projection from an existing signed source packet. */
    paramsPresent?: boolean; paramsDigest?: string;
  }>): boolean {
  try {
    const { paramsPresent, paramsDigest } = input;
    if ((paramsDigest === undefined) !== (paramsPresent === undefined)
      || paramsDigest !== undefined && input.params !== undefined) return false;
    const { proof, execution } = readChildExecution(input.deploymentChildExecution);
    return verifyMachineInstallationStatement(encodeExternalActionMachineRpcRequestV1({ ...input, deploymentChildExecution: execution },
      paramsDigest !== undefined && paramsPresent !== undefined ? { paramsDigest, paramsPresent } : undefined, proof),
    input.signature, input.publicKey);
  } catch { return false; }
}

export function signExternalActionApprovalInputV1(input: ExternalActionApprovalInputV1 & Signer,
  signMessage = signMachineInstallationMessage): string {
  return signMachineInstallationStatement(encodeExternalActionApprovalInputV1(input), input.privateKey, signMessage);
}

export function verifyExternalActionApprovalInputV1(input: ExternalActionApprovalInputV1 & Signed): boolean {
  try {
    return verifyMachineInstallationStatement(encodeExternalActionApprovalInputV1(input), input.signature, input.publicKey);
  } catch { return false; }
}

/** The Home's authorization is never enough alone. */
export function signExternalActionMachineRequestV1(input: ExternalActionMachineRequestV1 & Signer,
  signMessage = signMachineInstallationMessage): string {
  return signMachineInstallationStatement(encodeExternalActionMachineRequestV1(input), input.privateKey, signMessage);
}

export function verifyExternalActionMachineRequestV1(input: Omit<ExternalActionMachineRequestV1, 'deploymentChildExecution'>
  & ChildExecution & Signed): boolean {
  try {
    const { proof, execution } = readChildExecution(input.deploymentChildExecution);
    return verifyMachineInstallationStatement(encodeExternalActionMachineRequestV1({ ...input, deploymentChildExecution: execution }, proof),
      input.signature, input.publicKey);
  } catch { return false; }
}

/** The host's original saved-scope signature is independent of later packet signatures. */
export function verifyScmRefineSavedSessionV1(authorization: ExternalActionExecutionAuthorizationV1, publicKey: string | Uint8Array): boolean {
  const saved = authorization.scmRefineSession;
  const actionId = readScmRefineRootActionIdV1(authorization.binding.actionId);
  if (!actionId || !saved) return false;
  const signed = readScmRefineSavedSessionStatementV1(authorization, saved.sessionId, actionId);
  return verifyExternalActionApprovalInputV1({ authorizationToken: authorization.token,
    actionId: signed.actionId, target: signed.target, input: signed.input, publicKey, signature: saved.signature });
}
