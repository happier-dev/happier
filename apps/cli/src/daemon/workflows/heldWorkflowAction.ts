import { randomBytes } from 'node:crypto';

import type { ActionExecuteFailure, ActionExecutorContext, ActionPrepareResult } from '@happier-dev/protocol';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveArmedActionKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';

import { mintExternalActionExecutionAuthorization } from '@/api/externalActionAuthorizationHttp';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

import { signAsThisComputer } from './heldWorkflowSessionStart';

const failed = (errorCode: string, failureCause?: ActionExecuteFailure['failureCause']): ActionExecuteFailure => (
  { ok: false, errorCode, error: errorCode, effectAttempted: false, ...(failureCause ? { failureCause } : {}) });

/**
 * Another built-in Action of the one Run this cold computer was enrolled for. Its own sign-in does nothing for the
 * person, so the Home signs each such step: only for this Run, and only for an Action the person's saved start holds.
 * It asks once the step is recorded. Null for every other computer, where the Run's own sign-in does its Actions.
 */
export async function prepareEnrolledRunAction(deps: Readonly<{
  credentials: StoredCredentials;
  runId: string;
  serverId: string;
  serverIdentityId?: string;
  serverHttpBaseUrl: string;
  machineId: string;
  /** Whether the definition this computer opened for the Run has this Action as the step with this name. */
  isAcceptedStep: (creationKey: string, actionId: ActionId) => boolean;
  /** The ordinary Action host, with the choices from the saved start. */
  prepare: (context: ActionExecutorContext) => Promise<ActionPrepareResult>;
}>, rawActionId: string, input: unknown, context: ActionExecutorContext): Promise<ActionPrepareResult | null> {
  const scope = readRestrictedMachineCredentialScope(deps.credentials.token);
  const actionId = ActionIdSchema.safeParse(rawActionId).data;
  if (!scope || !actionId) return null;
  const { actionKeySeed, actionChoices } = deps.credentials.heldWorkflowRun?.birth.launchFacts ?? {};
  if (!actionKeySeed || !actionChoices) return { kind: 'settled', result: failed('automation_rearm_required') };
  // Off and Ask end the step before it is recorded as started, as in every other Run.
  const chosen = await deps.prepare(context);
  if (chosen.kind === 'settled') return chosen;
  return { kind: 'ready', invocation: { run: async () => {
    const signed = await signEnrolledRunAction(deps, scope, actionId, actionKeySeed, input, context);
    if ('ok' in signed) return signed;
    const prepared = await deps.prepare(signed);
    return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
  } } };
}

async function signEnrolledRunAction(deps: Parameters<typeof prepareEnrolledRunAction>[0],
  scope: NonNullable<ReturnType<typeof readRestrictedMachineCredentialScope>>, actionId: ActionId, actionKeySeed: string, input: unknown,
  context: ActionExecutorContext): Promise<ActionExecutorContext | ActionExecuteFailure> {
  const { credentials: { token, heldWorkflowRun }, runId, serverIdentityId, serverHttpBaseUrl, machineId } = deps;
  const accountId = readAccountIdFromToken(token);
  const recordId = context.workflowSessionInput?.purpose === 'invocation' ? context.workflowSessionInput.invocationRecordId : undefined;
  const requestId = `workflow:${runId}:${recordId}`;
  if (!accountId || scope.managedEnrollment?.requestId !== runId || heldWorkflowRun?.runId !== runId || !serverIdentityId || !recordId
    || !deps.isAcceptedStep(requestId, actionId)) return failed('credential_scope_denied');
  const target = { kind: 'machine' as const, machineId };
  const seed = decodeBase64(actionKeySeed);
  const armedActionKey = deriveArmedActionKeyV1(seed, actionId);
  try {
    const envelope = sealExternalActionRequestV2({
      binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId, target },
      // Only this computer runs it, from the input it holds. The Home signs these exact bytes and opens nothing.
      material: { type: 'dataKey', machineKey: randomBytes(32) }, writePolicy: 'invocation', input,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: length => new Uint8Array(randomBytes(length)),
    });
    const { signal } = context;
    const minted = await mintExternalActionExecutionAuthorization({ actionId, envelope, machineId, serverHttpBaseUrl,
      enrolledWorkflowRunStep: { runId, creationKey: requestId }, armedActionKey: encodeBase64(armedActionKey, 'base64url'),
      signRequest: signAsThisComputer(token), ...(signal ? { signal } : {}) });
    if (!minted.ok) return failed(minted.failureCause?.errorCode === 'automation_rearm_required' ? 'automation_rearm_required' : minted.code, minted.failureCause);
    const { binding } = minted.authorization;
    const installation = await readOrCreateInstallationIdentity();
    if (binding.actionId !== actionId || binding.requestId !== requestId || binding.accountId !== accountId
      || binding.enrolledWorkflowRunStep?.runId !== runId || binding.machineId !== machineId) return failed('credential_scope_denied');
    const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: minted.authorization, serverId: deps.serverId,
      serverIdentityId, serverHttpBaseUrl, target, installationId: installation.installationId, privateKey: installation.privateKey,
      rootAdmitted: true, ...(signal ? { signal } : {}) });
    return authorization ? { ...context, externalActionExecutionAuthorization: authorization, externalActionTarget: target }
      : failed('credential_scope_denied');
  } finally {
    seed.fill(0);
    armedActionKey.fill(0);
  }
}
