import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readHostAdmittedReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { isApiTokenGrantRestrictedV1, type ApiTokenGrantDenialReasonV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { readAccountEncryptionModeFromCurrentness } from '@/api/client/accountEncryptionMode';
import { verifyExternalActionExecutionAuthorizationCurrent, type ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { hasAdmittedRequesterApiTokenContentCustody, readProvenLimitedApiToken } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readAcceptedSealedReviewWorkflow } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import type { StoredCredentials } from '@/persistence';

export type TokenStartHost = Readonly<{
  machineId: string;
  installation: Readonly<{ installationId: string; privateKey: ExternalActionMachineRequestSigningKey }> | undefined;
  serverHttpBaseUrl: string;
  /** This computer's own sign-in, which carries the start. */
  credentials: StoredCredentials;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
  /** The caller rejoins what it already started: that finishes normally, so Home isn't asked again. */
  started?: boolean;
  /** An Action asked for this background Run, so the token's rules were checked for exactly this call. */
  directBackgroundRun?: boolean;
  /** An Agent step of an accepted Workflow Run. Its start already decided whether a limited token may run the step. */
  workflowStep?: boolean;
  /** An Action or Code step of such a Run that opens a Session. The Run stands for the same proof, but a limited token keeps its rules. */
  workflowSessionAction?: boolean;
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
 * Who watches a Run this computer accepted for an API token of its own Account. The accepted Run finishes its own way
 * when the token is withdrawn, so this computer waits for its state with its own sign-in. Nothing is started, and the
 * token gets no answer from it. Work for somebody else and a reviewed child keep the request they came with.
 */
export function watchAcceptedRunContext(context: ActionExecutorContext, ownToken: string): ActionExecutorContext {
  const binding = context.externalActionExecutionAuthorization?.binding;
  return binding && !('authentication' in binding) && binding.accountId === binding.custodianAccountId
    && binding.accountId === readAccountIdFromToken(ownToken) && !readHostAdmittedReviewedChildV1(context)
    ? withoutToken(context) : context;
}

/** Asks Home whether the token behind this signed request is still valid. Throws when Home can't answer. */
export async function readEndedTokenRefusal(input: Readonly<{
  authorization: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;
  installation: NonNullable<TokenStartHost['installation']>;
  serverHttpBaseUrl: string;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
}>): Promise<ActionExecuteFailure | null> {
  const { authorization, installation, serverHttpBaseUrl, signal } = input;
  const current = await verifyExternalActionExecutionAuthorizationCurrent({
    authorization, effectActionId: authorization.binding.actionId, target: authorization.binding.target,
    ...installation, serverHttpBaseUrl, homeReadConnection: input.homeReadConnection, ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    if (error instanceof SignedHomeAuthorizationHttpError && error.code === 'invalid_token') return false;
    throw error;
  });
  return current ? null : { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
    error: 'This API token is no longer valid.', details: { reason: 'credential_not_current' satisfies ApiTokenGrantDenialReasonV1 } };
}

/**
 * Who carries a Session or background Run started with an API token, by a Workflow step or directly. A token with
 * full rights stands for the person, so on that person's own computer the computer's own sign-in carries the start,
 * as it does for a start in their CLI. Home is asked once, right before each start, whether the token is still valid.
 * An encrypted Account is refused: this computer holds its keys, and a valid token doesn't prove that its owner asks.
 * A token's own call for a background Run can bring that proof, sealed in the call. A Workflow step needs none: this
 * computer opens only accepted Runs that were made with the Account's keys.
 * A limited token keeps its signed request, because the computer's own sign-in would let the new Agent do more than
 * the token may. Its own call for a background Run is the exception: its rules were checked for that call, and its model
 * and permission limits go to the Run. Rules that tie new Sessions to one Agent can't say that for a Run, so they stay out.
 * The Agent steps of a saved Workflow are the person's own work, so they need no such limits.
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
    || isApiTokenGrantRestrictedV1(binding.grant) && !(binding.grant.oauth === undefined
      && (host.workflowStep || host.directBackgroundRun && binding.grant.create === null))) return { ok: true, context };
  if (host.started || host.directBackgroundRun && readAcceptedSealedReviewWorkflow(context)) {
    return { ok: true, context: withoutToken(context) };
  }
  const { signal, serverHttpBaseUrl, credentials } = host;
  const proven = host.workflowStep || host.workflowSessionAction || host.directBackgroundRun && binding.accountEncryptionMode === 'e2ee'
    && (readProvenLimitedApiToken(root) !== undefined || hasAdmittedRequesterApiTokenContentCustody(root));
  if (!proven && await exchangeAfterHomeReconnect(host.homeReadConnection, signal, () => readAccountEncryptionModeFromCurrentness({ token: credentials.token, credentials, serverBaseUrl: serverHttpBaseUrl,
    ...(signal ? { signal } : {}) })) !== 'plain') {
    return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
      error: "API tokens can't work on an encrypted Account yet. Use Happier while signed in.",
      details: { reason: 'encrypted_account_not_supported' satisfies ApiTokenGrantDenialReasonV1 } };
  }
  const ended = await readEndedTokenRefusal({ authorization: root, installation: host.installation, serverHttpBaseUrl,
    homeReadConnection: host.homeReadConnection, ...(signal ? { signal } : {}) });
  if (ended) return ended;
  return { ok: true, context: withoutToken(context) };
}
