import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from './actionIds.js';

export type ExternalActionBindingAuthorityV1 = 'account_automation' | 'present_user';

export type ExternalActionBindingAuthorityProjectionV1 = Readonly<{
  authentication?: Readonly<{ kind: 'account' | 'terminal' }>;
  terminalDatabasePerson?: true;
  sessionActionOrigin?: unknown;
  sessionActionSource?: unknown;
  workflowActionOrigin?: unknown;
  nativeCredentialSpawnChild?: unknown;
}>;

/** An original input may reuse only the custody admitted for its exact Session. */
export function isOriginalSessionInputExternalActionCustody(binding: Readonly<{
  actionId: string;
  target: Readonly<{ kind: string }>;
  sessionActionOrigin?: unknown;
  sessionActionSource?: unknown;
  workflowActionOrigin?: unknown;
  managedContinuation?: unknown;
  handoffContinuation?: unknown;
  handoffPreflight?: unknown;
}>): boolean {
  return !binding.sessionActionOrigin && !binding.sessionActionSource && !binding.workflowActionOrigin
    && !binding.managedContinuation && !binding.handoffContinuation && !binding.handoffPreflight
    && binding.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && binding.target.kind === 'session';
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
