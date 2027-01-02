import { isSessionShellTargetV1 } from './specs/machineTerminalActionIdsV1.js';
import { readRetainedSessionActionRpcMethodV1 } from '../rpc/socketSessionAuthorization.js';
import { ACTION_INVOKE_ACTION_ID_V1, ACTION_SPEC_GET_ACTION_ID_V1, EXECUTION_RUN_ACTION_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID, REVIEW_ENGINES_LIST_ACTION_ID_V1, SESSION_INPUT_RESULT_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from './actionIds.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { isOwnSessionReviewCountActionV1 } from './contributedActionMachineAdmissionV1.js';
import { isApiTokenGrantTargetMemberV1, type ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import type { ExternalActionExecutionAuthorizationBindingV1 } from './externalActionApi.js';
import type { MachineAccessClassV1 } from '../machines/machineAccessV1.js';
import { readApiTokenKeylessSessionStatusTargetV1 } from '../auth/apiTokenGrant.js';

export function isRetainedSessionTranscriptActionIdV1(actionId: string): actionId is
    typeof EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID | typeof EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID {
  return actionId === EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID || actionId === EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID;
}

export function readForeignRetainedSessionTranscriptTargetV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  if (binding.target.kind === 'session' && binding.accountId !== binding.custodianAccountId
    && isRetainedSessionTranscriptActionIdV1(binding.actionId)
    && 'authentication' in binding && binding.authentication.kind === 'account'
    && binding.restrictedTarget !== true && !binding.handoffAdmission
    && isOriginalExternalActionCustody(binding) && !binding.nativeCredentialSpawnChild) return binding.target;
}

/** Home's signed proof that an OAuth call uses its own Account's computer. */
export function isOwnHomeMcpSessionBindingV1(
  binding: ExternalActionExecutionAuthorizationBindingV1 | undefined,
): boolean {
  return binding?.homeMcp === true && 'grant' in binding && binding.grant.oauth !== undefined
    && binding.accountId === binding.custodianAccountId;
}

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

/** The signed root was made from outside: no Session, Workflow or continuation caused it. */
export function isOriginalExternalActionCustody(binding: OriginalExternalActionCustody): boolean {
  return !binding.sessionActionOrigin && !binding.sessionActionSource && !hasExternalActionContinuation(binding);
}

/** A signed original request for the Restricted guest's exact Session Shell. */
export function readRestrictedSessionShellTargetV1(binding: ExternalActionExecutionAuthorizationBindingV1): Extract<ExternalActionExecutionAuthorizationBindingV1['target'], { kind: 'session' }> | undefined {
  if (binding.restrictedTarget === true && binding.accountId !== binding.custodianAccountId
    && 'authentication' in binding && binding.authentication.kind === 'account'
    && isOriginalExternalActionCustody(binding) && !binding.nativeCredentialSpawnChild
    && isSessionShellTargetV1(binding.actionId, binding.target)) return binding.target;
}

export function readForeignOwnSessionReviewCountTargetV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  if (binding.actionId !== ACTION_INVOKE_ACTION_ID_V1 || binding.target.kind !== 'session'
    || binding.accountId === binding.custodianAccountId || !binding.admittedMachineRole
    || !('authentication' in binding) || binding.authentication.kind !== 'account'
    || !isOriginalExternalActionCustody(binding) || binding.nativeCredentialSpawnChild) return undefined;
  const action = parseQualifiedPluginActionId(binding.contributedActionId);
  return action && isOwnSessionReviewCountActionV1(action) ? binding.target : undefined;
}

/** The observed access class selects framing. Home authorizes the exact Session, or the Machine of a start without one. */
export function projectRestrictedReviewEngineDiscoveryV1(params: Readonly<{
  actionId: string;
  input: unknown;
  target: ExternalActionExecutionAuthorizationBindingV1['target'];
  sessionId?: string;
  foreign: boolean;
  accessClass?: MachineAccessClassV1;
}>) {
  if (params.actionId !== REVIEW_ENGINES_LIST_ACTION_ID_V1 || !params.foreign
    || params.accessClass !== 'restricted' || !params.input || typeof params.input !== 'object'
    || Array.isArray(params.input)) return undefined;
  if (!params.sessionId) return params.target.kind === 'machine' ? { target: params.target, input: params.input } : undefined;
  const { machineId: _machineId, ...query } = params.input as Readonly<Record<string, unknown>>;
  return { target: { kind: 'session' as const, sessionId: params.sessionId }, input: { ...query, sessionId: params.sessionId } };
}

export function isSessionReviewEngineDiscoveryTargetV1(
  actionId: string,
  target: ExternalActionExecutionAuthorizationBindingV1['target'],
): target is Extract<ExternalActionExecutionAuthorizationBindingV1['target'], { kind: 'session' }> {
  return actionId === REVIEW_ENGINES_LIST_ACTION_ID_V1 && target.kind === 'session';
}

export function readForeignOwnSessionReviewEngineDiscoveryTargetV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  if (binding.restrictedTarget === true && isSessionReviewEngineDiscoveryTargetV1(binding.actionId, binding.target)
    && binding.accountId !== binding.custodianAccountId && binding.admittedMachineRole
    && 'authentication' in binding && isOriginalExternalActionCustody(binding)
    && !binding.nativeCredentialSpawnChild && !binding.handoffAdmission) return binding.target;
  return undefined;
}

/** The containing Review and Session are signed; the nested turn is checked against the opened request and retained Run. */
export function readRestrictedReviewTurnBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  const round = binding.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1;
  if ((!round && binding.actionId !== EXECUTION_RUN_ACTION_ACTION_ID_V1) || binding.restrictedReviewStartCodec !== true
    || binding.restrictedTarget !== true || binding.accountEncryptionMode !== 'e2ee' || binding.target.kind !== 'session'
    || binding.accountId === binding.custodianAccountId || !binding.discussionId
    || !('authentication' in binding) || binding.authentication.kind !== 'account'
    || !isOriginalExternalActionCustody(binding) || binding.discussionTask || binding.nativeCredentialSpawnChild
    || (round ? binding.reviewNewRound?.reviewId !== binding.discussionId : binding.reviewNewRound !== undefined)) return undefined;
  return { target: binding.target, reviewId: binding.discussionId,
    kind: round ? 'new_round' as const : 'follow_up' as const };
}

export function readSessionTargetForInstalledControllerCodecV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  return readRestrictedSessionShellTargetV1(binding) ?? readForeignOwnSessionReviewCountTargetV1(binding)
    ?? readForeignOwnSessionReviewEngineDiscoveryTargetV1(binding) ?? readRestrictedReviewTurnBindingV1(binding)?.target;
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

const API_TOKEN_SESSION_INPUT_ACTION_IDS_V1: readonly string[] = [
  SESSION_MESSAGE_SEND_ACTION_ID_V1,
  SESSION_INPUT_RESULT_GET_ACTION_ID_V1,
  SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
];

/**
 * The Actions a foreign token's exact-Session custody covers: Send, its result read,
 * Answer a question, Status, and discovery for the SDK's mixed-version `reply` support check.
 */
export function isApiTokenSessionInputTargetV1(actionId: string, target: Readonly<{ kind: string }>): boolean {
  return target.kind === 'session' && (API_TOKEN_SESSION_INPUT_ACTION_IDS_V1.includes(actionId)
    || actionId === SESSION_STATUS_GET_ACTION_ID_V1 || actionId === ACTION_SPEC_GET_ACTION_ID_V1);
}

/**
 * The signed root names only `action.spec.get`; its opened input names the described
 * Action. Under token Session custody that Action must itself be covered.
 */
export function isApiTokenSessionInputInvocationCoveredV1(
  binding: ExternalActionExecutionAuthorizationBindingV1, input: unknown,
): boolean {
  if (binding.actionId !== ACTION_SPEC_GET_ACTION_ID_V1 || !('credentialId' in binding)
    || !isOriginalSessionInputAccountActionCustody(binding)) return true;
  const describedId = typeof input === 'object' && input !== null && 'id' in input ? input.id : undefined;
  return typeof describedId === 'string' && API_TOKEN_SESSION_INPUT_ACTION_IDS_V1.includes(describedId);
}

/** Original foreign token Actions can reuse the exact Session's requester custody. */
export function isOriginalSessionInputAccountActionCustody(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  if ('credentialId' in binding) {
    return !!binding.custodianAccountId && binding.accountId !== binding.custodianAccountId
      && (binding.accountEncryptionMode === 'plain' ? binding.actionId !== SESSION_STATUS_GET_ACTION_ID_V1
        : binding.accountEncryptionMode === 'e2ee' && !binding.homeMcp)
      && isApiTokenSessionInputTargetV1(binding.actionId, binding.target) && isOriginalExternalActionCustody(binding);
  }
  return 'authentication' in binding
    && (binding.authentication.kind === 'account' || binding.authentication.kind === 'terminal')
    && isOriginalSessionInputExternalActionCustody(binding);
}

/** A foreign encrypted Status root spends only its addressed Session's read purpose. */
export function readProtectedForeignApiTokenSessionStatusTargetV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  if (binding.actionId === SESSION_STATUS_GET_ACTION_ID_V1 && binding.target.kind === 'session'
    && 'credentialId' in binding
    && isOriginalSessionInputAccountActionCustody(binding)) return binding.target;
}

/** Only this caller's own installation can answer the original sealed Status root without a Session key. */
export function readOwnApiTokenKeylessSessionStatusTargetV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  if ('credentialId' in binding && binding.accountEncryptionMode === 'e2ee' && binding.accountId === binding.custodianAccountId
    && !binding.homeMcp && isOriginalExternalActionCustody(binding)) return readApiTokenKeylessSessionStatusTargetV1(binding);
}

/** Select stored reads on a Session named in the token's grant. */
export function isExactApiTokenSessionSnapshotV1(actionId: string,
  target: ExternalActionExecutionAuthorizationBindingV1['target'], grant: ApiTokenGrantV1): boolean {
  return target.kind === 'session' && grant.targets !== null && isApiTokenGrantTargetMemberV1(grant, target)
    && (actionId === SESSION_STATUS_GET_ACTION_ID_V1 || actionId === SESSION_TRANSCRIPT_GET_ACTION_ID_V1);
}

export function readPlainForeignApiTokenSessionSnapshotTargetV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  if ('credentialId' in binding && binding.target.kind === 'session' && binding.accountEncryptionMode === 'plain'
    && binding.accountId !== binding.custodianAccountId && binding.restrictedTarget !== true && !binding.homeMcp
    && isOriginalExternalActionCustody(binding)
    && isExactApiTokenSessionSnapshotV1(binding.actionId, binding.target, binding.grant)) return binding.target;
}

/** Somebody else's computer cannot read this person's Automation index, so the Home answers for the one signed Session. */
export function isProtectedForeignApiTokenSessionSendV1(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  return 'credentialId' in binding
    && binding.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && isOriginalSessionInputAccountActionCustody(binding);
}

/**
 * A person pressed for this Run in their App, and their Home kept it until its cloud computer was there. The Home signs
 * this start only to that computer and only when it is exactly the kept one, so it carries that press. Never for an
 * encrypted Account: there the Home's word alone is no press.
 */
export function isHomeKeptRunStartV1(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined): boolean {
  return binding?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && 'authentication' in binding && binding.accountEncryptionMode === 'plain'
    && binding.accountId === binding.custodianAccountId && binding.managedContinuation !== undefined && !binding.managedContinuation.controller;
}

/** A root the Account signed for one of its own Sessions, as a Runner of that Session receives it. */
export function isOwnSessionTargetRootV1(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  return binding.accountId === binding.custodianAccountId && binding.target?.kind === 'session';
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
