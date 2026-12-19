import { readRetainedSessionActionRpcMethodV1 } from '../rpc/socketSessionAuthorization.js';
import { SESSION_INPUT_RESULT_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from './actionIds.js';
import type { ExternalActionExecutionAuthorizationBindingV1 } from './externalActionApi.js';

export type ExternalActionBindingAuthorityV1 = 'account_automation' | 'present_user';

export type ExternalActionBindingAuthorityProjectionV1 = Readonly<{
  authentication?: Readonly<{ kind: 'account' | 'terminal' }>;
  terminalDatabasePerson?: true;
  sessionActionOrigin?: unknown;
  sessionActionSource?: unknown;
  workflowActionOrigin?: unknown;
  nativeCredentialSpawnChild?: unknown;
}>;

type OriginalExternalActionCustody = Readonly<{
  actionId: string;
  target: Readonly<{ kind: string }>;
  sessionActionOrigin?: unknown;
  sessionActionSource?: unknown;
  workflowActionOrigin?: unknown;
  managedContinuation?: unknown;
  handoffContinuation?: unknown;
  handoffPreflight?: unknown;
}>;

function hasExternalActionContinuation(binding: OriginalExternalActionCustody): boolean {
  return Boolean(binding.workflowActionOrigin || binding.managedContinuation
    || binding.handoffContinuation || binding.handoffPreflight);
}

function isOriginalExternalActionCustody(binding: OriginalExternalActionCustody): boolean {
  return !binding.sessionActionOrigin && !binding.sessionActionSource && !hasExternalActionContinuation(binding);
}

/** An original input may reuse only the custody admitted for its exact Session. */
export function isOriginalSessionInputExternalActionCustody(binding: OriginalExternalActionCustody): boolean {
  return isOriginalExternalActionCustody(binding)
    && binding.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && binding.target.kind === 'session';
}

/** An original person or authenticated Session agent spends custody at the exact signed effect target. */
export function readRetainedSessionActionCustodyIdV1(binding: OriginalExternalActionCustody & Readonly<{
  authentication?: ExternalActionBindingAuthorityProjectionV1['authentication'];
  target: Readonly<{ kind: string; sessionId?: string }>;
  sessionActionOrigin?: Readonly<{ caller: Readonly<{ kind: string }> }>;
}>): string | null {
  if (!binding.authentication || !readRetainedSessionActionRpcMethodV1(binding.actionId)
    || binding.target.kind !== 'session') return null;
  const sessionAgent = binding.sessionActionOrigin?.caller.kind === 'session' && binding.sessionActionSource !== undefined
    && !hasExternalActionContinuation(binding);
  return isOriginalExternalActionCustody(binding) || sessionAgent ? binding.target.sessionId ?? null : null;
}

/** Only an original Start signed with the person's own login (app or CLI) can name their exact first Pending input. */
export function isOriginalAccountSessionSpawnCustodyV1(binding: OriginalExternalActionCustody & Readonly<{
  authentication?: ExternalActionBindingAuthorityProjectionV1['authentication'];
  homeMcp?: unknown;
  approvalDecisionAdmission?: unknown;
  nativeCredentialSpawnChild?: unknown;
  handoffAdmission?: unknown;
  managedAdmission?: unknown;
  sessionPresetAcquisition?: unknown;
}>): boolean {
  return binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && binding.target.kind === 'machine'
    && binding.authentication !== undefined && isOriginalExternalActionCustody(binding)
    && !binding.homeMcp && !binding.approvalDecisionAdmission && !binding.nativeCredentialSpawnChild
    && !binding.handoffAdmission && !binding.managedAdmission && !binding.sessionPresetAcquisition;
}

export function isApiTokenSessionInputTargetV1(actionId: string, target: Readonly<{ kind: string }>): boolean {
  return target.kind === 'session'
    && (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 || actionId === SESSION_INPUT_RESULT_GET_ACTION_ID_V1);
}

/** Original foreign token Send and its result read can reuse the exact Session's requester custody. */
export function isOriginalSessionInputAccountActionCustody(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  if ('credentialId' in binding) {
    return !!binding.custodianAccountId && binding.accountId !== binding.custodianAccountId
      && (binding.accountEncryptionMode === 'plain' || (binding.accountEncryptionMode === 'e2ee' && !binding.homeMcp))
      && isApiTokenSessionInputTargetV1(binding.actionId, binding.target) && isOriginalExternalActionCustody(binding);
  }
  return 'authentication' in binding
    && (binding.authentication.kind === 'account' || binding.authentication.kind === 'terminal')
    && isOriginalSessionInputExternalActionCustody(binding);
}

export function isProtectedForeignApiTokenSessionSendV1(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  return 'credentialId' in binding && binding.accountEncryptionMode === 'e2ee'
    && binding.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && isOriginalSessionInputAccountActionCustody(binding);
}

/** Project the signed root's authority floor without importing runtime owners. */
export function readExternalActionBindingAuthority(
  binding: ExternalActionBindingAuthorityProjectionV1,
  accountAuthority: ExternalActionBindingAuthorityV1 = 'present_user',
): ExternalActionBindingAuthorityV1 {
  return !binding.authentication || binding.sessionActionOrigin || binding.workflowActionOrigin
    || binding.nativeCredentialSpawnChild
    || binding.authentication.kind === 'terminal' && (!binding.terminalDatabasePerson || binding.sessionActionSource)
    ? 'account_automation' : accountAuthority;
}

/**
 * The one reviewer rule for a fresh `approval.request.decide` root: a present
 * person, or an explicit scoped API credential. Terminal and automation
 * provenance never approve; Home's route policy and hosts that must not record
 * consent they cannot spend both consume this rule.
 */
export function isApprovalDecisionReviewerBindingV1(binding: ExternalActionBindingAuthorityProjectionV1 & Readonly<{
  principalId?: string; credentialId?: string; grant?: unknown;
}>): boolean {
  return binding.authentication?.kind !== 'terminal' && (readExternalActionBindingAuthority(binding) === 'present_user'
    || Boolean(binding.principalId && binding.credentialId && binding.grant));
}
