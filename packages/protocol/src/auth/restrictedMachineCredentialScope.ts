import type { ActionExecuteFailure, ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/acquireActionIdV1.js';
import { z } from '../zodRuntimePolicy.js';

const scopeIdentifier = z.string().check(z.trim(), z.minLength(1), z.maxLength(512));

export const RestrictedMachineCredentialScopeV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeId: scopeIdentifier,
  machineId: scopeIdentifier,
  installationId: scopeIdentifier,
  managedEnrollment: z.optional(z.strictObject({ managedId: scopeIdentifier, requestId: scopeIdentifier })),
}));
export type RestrictedMachineCredentialScopeV1 = z.infer<typeof RestrictedMachineCredentialScopeV1Schema>;

/** Why a request about a Session was refused on a Machine that runs this person's Sessions without their sign-in. */
export const SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 = 'session_runs_without_requester_sign_in';
/** The same refusal for a CLI or SDK caller. The app words it in the person's language. */
export const SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 =
  "This Session runs on someone else's computer without your Account sign-in. If it has stopped, start a new Session to continue.";
/** The same refusal for the Agent of such a Session, which passes it on to the person. */
const AGENT_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 =
  "This Session runs on someone else's computer without your Account sign-in, so its Agent can't do this for you. You can do it yourself in the app.";

function refuseSessionWithoutRequesterSignInV1<Code extends string>(errorCode: Code) {
  return { ok: false, errorCode, error: errorCode, effectAttempted: false, failureCause: {
    phase: 'execution_authorization', errorClass: 'Error', errorCode, httpStatus: null,
    nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1,
  } } as const satisfies ActionExecuteFailure;
}

/** Nothing was sent: the request would have carried the person's sign-in to that Machine. */
export function refuseActionOnSessionWithoutRequesterSignInV1() {
  return refuseSessionWithoutRequesterSignInV1('requester_account_material_unavailable');
}

/** The Agent of such a Session asked: the Machine holds no sign-in to act as its person, and its owner's never stands in. */
export function refuseAgentActionWithoutRequesterSignInV1() {
  return { ...refuseActionOnSessionWithoutRequesterSignInV1(), error: AGENT_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 };
}

/** A stopped scoped Session has no admitted requester custody for reopening it. */
export function refuseScopedSessionReopenV1() {
  return refuseSessionWithoutRequesterSignInV1('requester_session_custody_unavailable');
}

export function isActionRefusedWithoutRequesterSignInV1(result: ActionExecuteResult): boolean {
  return !result.ok && isSessionWithoutRequesterSignInCauseV1(result.failureCause);
}

export function isSessionWithoutRequesterSignInCauseV1(cause: ActionExecuteFailure['failureCause']): boolean {
  return Boolean(cause && 'nativeErrorReason' in cause
    && cause.nativeErrorReason === SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1);
}

/** Signed scoped codecs carry only installation-specific Action material. */
export function readRestrictedRequesterAccountRefusalV1(
  binding: Readonly<{
    restrictedTarget?: true;
    restrictedSessionSpawnCodec?: true;
    restrictedReviewStartCodec?: true;
    telemetryCollectorCodec?: true;
    managedAcquireDelegation?: true;
    requesterOperationRead?: true;
    actionId?: string;
    accountId?: string;
    custodianAccountId?: string;
  }>,
  carrier: 'account_credentials' | 'forwarded_context',
) {
  // Home derives delegation from the preset. An Account or terminal root sent
  // to its foreign controller carries the acquisition codec for that receiver.
  const delegatedAcquire = binding.actionId === MANAGED_ACQUIRE_ACTION_ID_V1 && binding.managedAcquireDelegation === true
    && 'authentication' in binding && binding.accountId !== binding.custodianAccountId;
  // A requester's read of its own operations travels with a one-use transport codec, never the person's sign-in.
  const scopedCodec = binding.restrictedSessionSpawnCodec || binding.restrictedReviewStartCodec || binding.telemetryCollectorCodec || binding.requesterOperationRead
    || delegatedAcquire;
  if (scopedCodec ? carrier === 'forwarded_context' : !binding.restrictedTarget) return null;
  return refuseActionOnSessionWithoutRequesterSignInV1();
}
