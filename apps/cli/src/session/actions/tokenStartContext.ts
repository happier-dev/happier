import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { isApiTokenGrantRestrictedV1, type ApiTokenGrantDenialReasonV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { readAccountEncryptionModeFromCurrentness } from '@/api/client/accountEncryptionMode';
import { verifyExternalActionExecutionAuthorizationCurrent, type ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';

export type TokenStartHost = Readonly<{
  machineId: string;
  installation: Readonly<{ installationId: string; privateKey: ExternalActionMachineRequestSigningKey }> | undefined;
  serverHttpBaseUrl: string;
  /** This computer's own sign-in, which carries the start. */
  credentials: StoredCredentials;
  signal?: AbortSignal;
  /** The caller rejoins what it already started: that finishes normally, so Home isn't asked again. */
  started?: boolean;
}>;

/** The start without the token: neither its signed request nor the copy the Run's caller identity holds. */
function withoutToken(context: ActionExecutorContext): ActionExecutorContext {
  const { externalActionExecutionAuthorization: _root, externalActionCredential: _token, externalActionTarget: _target,
    actionCaller, ...own } = context;
  if (actionCaller?.kind !== 'workflowRun') return { ...own, ...(actionCaller ? { actionCaller } : {}) };
  // The Run itself still names the token as its starter; `principal` keeps that here.
  const { externalActionExecutionAuthorization: _runRoot, reviewedChild: _reviewed, ...authorization } = actionCaller.authorization;
  return { ...own, actionCaller: { ...actionCaller, authorization } };
}

/**
 * Who carries a Session or background Run started with an API token, by a Workflow step or directly. A token with
 * full rights stands for the person, so on that person's own computer the computer's own sign-in carries the start,
 * as it does for a start in their CLI. Home is asked once, right before each start, whether the token is still valid.
 * An encrypted Account is refused: this computer holds its keys, and a valid token doesn't prove that its owner asks.
 * A limited token keeps its signed request, because the computer's own sign-in would let the new Agent do more than
 * the token may.
 *
 * Throws when Home can't answer: nothing starts without the answer.
 */
export async function resolveTokenStartContext(
  context: ActionExecutorContext,
  host: TokenStartHost,
): Promise<Readonly<{ ok: true; context: ActionExecutorContext }> | ActionExecuteFailure> {
  const root = context.externalActionExecutionAuthorization;
  const binding = root?.binding;
  if (!root || !binding || 'authentication' in binding || binding.accountId !== binding.custodianAccountId
    // The computer may have been signed in as somebody else since the token's request was made.
    || binding.accountId !== readAccountIdFromToken(host.credentials.token)
    || binding.machineId !== host.machineId || !host.installation || binding.installationId !== host.installation.installationId
    || isApiTokenGrantRestrictedV1(binding.grant)) return { ok: true, context };
  if (host.started) return { ok: true, context: withoutToken(context) };
  const { signal, serverHttpBaseUrl, credentials } = host;
  if (await readAccountEncryptionModeFromCurrentness({ token: credentials.token, credentials, serverBaseUrl: serverHttpBaseUrl,
    ...(signal ? { signal } : {}) }) !== 'plain') {
    return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
      error: "API tokens can't work on an encrypted Account yet. Use Happier while signed in.",
      details: { reason: 'encrypted_account_not_supported' satisfies ApiTokenGrantDenialReasonV1 } };
  }
  const current = await verifyExternalActionExecutionAuthorizationCurrent({
    authorization: root, effectActionId: binding.actionId, target: binding.target,
    privateKey: host.installation.privateKey, installationId: host.installation.installationId,
    serverHttpBaseUrl, ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    if (error instanceof SignedHomeAuthorizationHttpError && error.code === 'invalid_token') return false;
    throw error;
  });
  if (!current) {
    return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
      error: 'This API token is no longer valid.', details: { reason: 'credential_not_current' satisfies ApiTokenGrantDenialReasonV1 } };
  }
  return { ok: true, context: withoutToken(context) };
}
