import type { ActionExecuteFailure, ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/sessionSpawnNewActionIdV1.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/acquireActionIdV1.js';
import { isRequesterOperationActionIdV1 } from '../actions/operations/actionIdsV1.js';
import { isManagedEnrollmentRecoveryChildV1, isManagedStartV1 } from '../machines/managed/actionIdsV1.js';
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
  "This Session runs on a computer without your Account sign-in. If it has stopped, send it a message to continue.";
/** The same refusal for the Agent of such a Session, which passes it on to the person. */
const AGENT_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 =
  "This Session runs on a computer without your Account sign-in, so its Agent can't do this for you. You can do it yourself in the app.";

/** Nothing was sent: the request would have carried the person's sign-in to that Machine. */
export function refuseActionOnSessionWithoutRequesterSignInV1() {
  const errorCode = 'requester_account_material_unavailable';
  return { ok: false, errorCode, error: errorCode, effectAttempted: false, failureCause: {
    phase: 'execution_authorization', errorClass: 'Error', errorCode, httpStatus: null,
    nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1,
  } } as const satisfies ActionExecuteFailure;
}

/** The Agent of such a Session asked: the Machine holds no sign-in to act as its person, and its owner's never stands in. */
export function refuseAgentActionWithoutRequesterSignInV1() {
  return { ...refuseActionOnSessionWithoutRequesterSignInV1(), error: AGENT_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 };
}

export function isActionRefusedWithoutRequesterSignInV1(result: ActionExecuteResult): boolean {
  return !result.ok && isSessionWithoutRequesterSignInCauseV1(result.failureCause);
}

export function isSessionWithoutRequesterSignInCauseV1(cause: ActionExecuteFailure['failureCause']): boolean {
  return Boolean(cause && 'nativeErrorReason' in cause
    && cause.nativeErrorReason === SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1);
}

/**
 * A plain Account starts from a Team's Preset on a controller that runs without its sign-in. The Preset
 * admission decides the start, so that Machine gets no sign-in: only the invocation with the person's Action
 * settings, captured Session defaults and references to secrets.
 */
export function isDelegatedPresetStartV1(binding: Readonly<{
  actionId?: string; accountId?: string; custodianAccountId?: string; accountEncryptionMode?: string; restrictedTarget?: true;
  sessionPresetAcquisition?: Readonly<{ admission?: Readonly<{ delegated: boolean }> }>;
}>): boolean {
  return binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && binding.accountEncryptionMode === 'plain' && binding.restrictedTarget === true
    && 'authentication' in binding && binding.accountId !== binding.custodianAccountId
    && binding.sessionPresetAcquisition?.admission?.delegated === true;
}

/** Why a Team Preset that runs on the Team's own Machine can't be started without a share of that Machine. */
export const TEAM_PRESET_WITHOUT_OWN_COMPUTER_REASON_V1 = 'team_preset_without_own_computer';
const TEAM_PRESET_WITHOUT_OWN_COMPUTER_MESSAGE_V1 =
  "This Preset runs on a computer that isn't shared with you. Choose a Preset with its own cloud computer, or ask for access to that computer.";

/** Decided before anything is created: only a Preset with its own computer takes a start that brings no sign-in. */
export function refuseTeamPresetWithoutOwnComputerV1() {
  const errorCode = 'requester_account_material_unavailable';
  return { ok: false, errorCode, error: TEAM_PRESET_WITHOUT_OWN_COMPUTER_MESSAGE_V1, effectAttempted: false, failureCause: {
    phase: 'execution_authorization', errorClass: 'Error', errorCode, httpStatus: null,
    nativeErrorReason: TEAM_PRESET_WITHOUT_OWN_COMPUTER_REASON_V1,
  } } as const satisfies ActionExecuteFailure;
}

/** Signed scoped codecs carry only installation-specific Action material. */
export function readRestrictedRequesterAccountRefusalV1(
  binding: Readonly<{
    restrictedTarget?: true;
    restrictedSessionSpawnCodec?: true;
    restrictedReviewStartCodec?: true;
    telemetryCollectorCodec?: true;
    managedAcquireDelegation?: true;
    managedAdmission?: Readonly<{ actionId: string; authority?: 'creator_recovery'; input?: unknown }>;
    requesterOperationRead?: true;
    actionId?: string;
    accountId?: string;
    custodianAccountId?: string;
  }> & Parameters<typeof isDelegatedPresetStartV1>[0],
  carrier: 'account_credentials' | 'forwarded_context',
) {
  // Home derives delegation from the preset. An Account or terminal root sent
  // to its foreign controller carries the acquisition codec for that receiver.
  const delegatedAcquire = binding.actionId === MANAGED_ACQUIRE_ACTION_ID_V1 && binding.managedAcquireDelegation === true
    && 'authentication' in binding && binding.accountId !== binding.custodianAccountId;
  // A person's own cloud computer on someone else's controller: Home signs creator recovery for Cancel and Delete, and
  // names the exact computer for Inspect, Retry and its operations. A Start it signed is for whoever may use the computer.
  // Other managed Actions stay refused.
  const managedAdmission = binding.managedAdmission;
  const managedCodec = managedAdmission !== undefined && managedAdmission.actionId === binding.actionId
    && 'authentication' in binding && binding.accountId !== binding.custodianAccountId
    && (managedAdmission.authority === 'creator_recovery' || isManagedStartV1(managedAdmission) || isRequesterOperationActionIdV1(managedAdmission.actionId)
      || isManagedEnrollmentRecoveryChildV1(managedAdmission.actionId, 'machines.agentIsolation.preview'));
  // A requester's read of its own operations travels with a one-use transport codec, never the person's sign-in.
  const scopedCodec = binding.restrictedSessionSpawnCodec || binding.restrictedReviewStartCodec || binding.telemetryCollectorCodec || binding.requesterOperationRead
    || delegatedAcquire || managedCodec || isDelegatedPresetStartV1(binding);
  if (scopedCodec ? carrier === 'forwarded_context' : !binding.restrictedTarget) return null;
  return refuseActionOnSessionWithoutRequesterSignInV1();
}
