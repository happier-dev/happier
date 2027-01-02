import { PROJECT_DEFINITION_INSPECT_ACTION_ID } from '../actions/projectDefinitionActionIdsV1.js';
import { ProjectDefinitionInspectInputSchema, type ProjectDefinitionWorkspace } from '../actions/projectDefinitionActionFamily.js';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '../actions/projectActionIdsV1.js';
import { ProjectScriptRunInputV1Schema } from '../actions/projectScriptRunInputV1.js';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '../actions/externalActionApi.js';
import { EXECUTION_RUN_ACTION_ACTION_ID_V1, EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_ENGINES_LIST_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, isScopedDetachedRunActionIdV1 } from '../actions/actionIds.js';
import { readRecord } from '../inputs/inputRecords.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from '../actions/invokeActionIdV1.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/sessionSpawnNewActionIdV1.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/acquireActionIdV1.js';
import { isRequesterOperationActionIdV1 } from '../actions/operations/actionIdsV1.js';
import { isManagedEnrollmentRecoveryChildV1, isManagedStartV1 } from '../machines/managed/actionIdsV1.js';
import { MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS } from '../actions/specs/machineTerminal.js';
import { MACHINE_TERMINAL_READ_ACTION_ID_V1 } from '../actions/specs/machineTerminalActionIdsV1.js';
import { RESTRICTED_MACHINE_MESSAGE, RESTRICTED_MACHINE_REASON } from '../sessions/creation/requesterCustodyAccessV1.js';

/** Why a request about a Session was refused on a Machine that runs this person's Sessions without their sign-in. */
export const SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 = 'session_runs_without_requester_sign_in';
/** Which setting decides it. A Full Machine can lack the sign-in too, so this only says what to do if it is Restricted. */
const RESTRICTED_ACCOUNT_ACCESS_HINT_V1 =
  "If your Account access on that computer is Restricted, its owner can change it to Full.";
/** The same refusal for a CLI or SDK caller. The app words it in the person's language. */
export const SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 =
  `This Session runs on a computer without your Account sign-in. ${RESTRICTED_ACCOUNT_ACCESS_HINT_V1} For a Run started before your access changed, start a new Run to continue from the terminal. To continue a stopped Session with Restricted access, send the Session a message.`;
/** The same refusal for the Agent of such a Session, which passes it on to the person. */
const AGENT_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 =
  `This Session runs on a computer that can't open your Account, so its Agent can't do this for you. ${RESTRICTED_ACCOUNT_ACCESS_HINT_V1} You may be able to do it yourself in the app.`;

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

/** A cloud computer has the Team key of its own Session set in or removed at the provider: set in only as part of the
 * Session start the Home admitted, removed when that Session ends. */
function isSessionTeamKeyDelivery(binding: Readonly<{ managedAdmission?: Readonly<{ actionId: string; input?: unknown }>;
  nativeCredentialSpawnChild?: unknown }>): boolean {
  if (binding.managedAdmission?.actionId !== 'machines.managed.credentials.install') return false;
  const input = binding.managedAdmission.input;
  const release = typeof input === 'object' && input !== null && 'operation' in input && input.operation === 'release';
  return release || binding.nativeCredentialSpawnChild !== undefined;
}

/** A pressed Workflow start can carry authority for the Review it names. The Home reads that name itself, or takes it from the requester's client. */
export function readRestrictedWorkflowReviewStartBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined) {
    return binding && isRestrictedWorkflowStartBindingV1(binding)
        && binding.workflowStartRuns?.reviewId !== undefined ? binding : undefined;
}

export function isRestrictedWorkflowStartBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1):
  binding is ExternalActionExecutionAuthorizationBindingV1 & {
    restrictedWorkflowStart: true;
    accountEncryptionMode: 'plain' | 'e2ee';
    workflowRequesterConfirmation: NonNullable<ExternalActionExecutionAuthorizationBindingV1['workflowRequesterConfirmation']>;
  } {
  return binding.restrictedWorkflowStart === true;
}

type ScopedRunBindingFactsV1 = Parameters<typeof isDelegatedPresetStartV1>[0]
  & Partial<Pick<ExternalActionExecutionAuthorizationBindingV1, 'target' | 'machineId' | 'fullRequesterStart'
    | 'sessionActionOrigin' | 'sessionActionSource' | 'workflowActionOrigin' | 'enrolledWorkflowRunStep' | 'reviewNewRound'
    | 'managedContinuation' | 'handoffAdmission' | 'handoffContinuation' | 'handoffPreflight'>>
  & Readonly<{ authentication?: Readonly<{ kind: string }>; managedAdmission?: unknown; nativeCredentialSpawnChild?: unknown }>;

function isBoundMachineTargetV1(binding: Pick<ScopedRunBindingFactsV1, 'target' | 'machineId'>): boolean {
  return binding.target?.kind === 'machine' && binding.target.machineId === binding.machineId;
}

function isDirectRunRequesterV1(binding: ScopedRunBindingFactsV1): boolean {
  return 'authentication' in binding && !binding.fullRequesterStart
    && (binding.accountEncryptionMode === 'plain' || binding.accountEncryptionMode === 'e2ee')
    && !binding.sessionActionOrigin && !binding.sessionActionSource && !binding.workflowActionOrigin && !binding.enrolledWorkflowRunStep
    && !binding.managedAdmission && !binding.managedContinuation && !binding.sessionPresetAcquisition
    && !binding.nativeCredentialSpawnChild && !binding.handoffAdmission && !binding.handoffContinuation && !binding.handoffPreflight;
}

/** Keep the checkout path in the invocation, outside the Home's target. */
export const RESTRICTED_PROJECT_SCRIPT_TARGET_DIRECTORY_V1 = '.';

/** A person's own named Project on a Restricted installation, opened with an invocation key. */
export function isRestrictedProjectScriptBindingV1(binding: ScopedRunBindingFactsV1): boolean {
  const target = binding.target;
  return binding.restrictedTarget === true && binding.authentication?.kind === 'account'
    && binding.accountId !== binding.custodianAccountId && isDirectRunRequesterV1(binding)
    && target?.kind === 'machine' && isBoundMachineTargetV1(binding)
    && target.project?.machineId === target.machineId && target.project.directory === RESTRICTED_PROJECT_SCRIPT_TARGET_DIRECTORY_V1
    && Boolean(target.project.workspaceRefId) && !target.project.sessionPlacement
    && (binding.actionId === PROJECT_DEFINITION_INSPECT_ACTION_ID || binding.actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1
      || binding.actionId === MACHINE_TERMINAL_READ_ACTION_ID_V1);
}

/** The Scripts views and placement lookup read from the same checkout that runs the selected script. */
export function readRestrictedProjectScriptWorkspaceV1(actionId: string, input: unknown):
  Pick<ProjectDefinitionWorkspace, 'workspaceId' | 'machineId'> | undefined {
  if (actionId === PROJECT_DEFINITION_INSPECT_ACTION_ID) {
    const { data } = ProjectDefinitionInspectInputSchema.safeParse(input);
    if (!data || data.reviewSetupConsent || data.reviewSharedSetup) return;
    const read = data.read;
    if (read?.kind === 'scripts' || read?.kind === 'placement' || read?.kind === 'overview' || read?.kind === 'rail'
        || read?.kind === 'detail' && read.sources.length > 0 && read.sources.every(source => source.usage === 'script')
        || read?.kind === 'execution' && read.command?.usage === 'script') return data.workspace;
  }
  if (actionId === MACHINE_TERMINAL_READ_ACTION_ID_V1) {
    const { data } = MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS[MACHINE_TERMINAL_READ_ACTION_ID_V1].safeParse(input);
    if (data?.workspaceRefId) return { workspaceId: data.workspaceRefId, machineId: data.machineId };
  }
  if (actionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1) {
    const { data } = ProjectScriptRunInputV1Schema.safeParse(input);
    if (data && (data.selection.kind === 'named' || data.selection.source.kind === 'native') && (!data.choice || data.choice.kind === 'primary')
        && !data.environmentBindings && !data.scriptInput && !data.report && !data.expectedReading
        && !data.memoryDemand && !data.successExitCodes) return data.workspace;
  }
}

/** An exact machine-targeted Run invocation admitted without Account custody. */
export function isScopedDetachedRunBindingV1(binding: ScopedRunBindingFactsV1): boolean {
  return isPlainRestrictedReviewNewRoundBindingV1(binding) || (
    binding.restrictedTarget === true && binding.actionId !== undefined && isScopedDetachedRunActionIdV1(binding.actionId)
    && isBoundMachineTargetV1(binding) && isDirectRunRequesterV1(binding));
}

/** The review and ordinal Home admitted for a plain guest's detached New round. */
export function isPlainRestrictedReviewNewRoundBindingV1(binding: ScopedRunBindingFactsV1):
  binding is ScopedRunBindingFactsV1 & { reviewNewRound: NonNullable<ScopedRunBindingFactsV1['reviewNewRound']> } {
  return binding.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && binding.accountEncryptionMode === 'plain'
    && binding.restrictedTarget === true && binding.accountId !== binding.custodianAccountId
    && binding.reviewNewRound !== undefined && isBoundMachineTargetV1(binding) && isDirectRunRequesterV1(binding);
}

/** Which reviewers another person's Restricted computer offers, read before a Review without a Session starts there. */
export function isScopedReviewEngineDiscoveryBindingV1(binding: ScopedRunBindingFactsV1): boolean {
  return binding.restrictedTarget === true && binding.actionId === REVIEW_ENGINES_LIST_ACTION_ID_V1
    && binding.accountId !== binding.custodianAccountId && isBoundMachineTargetV1(binding) && isDirectRunRequesterV1(binding);
}

/** A machine-targeted Review scoped to the Review it starts. */
export function isScopedReviewStartTargetV1(binding: Pick<ExternalActionExecutionAuthorizationBindingV1,
  'actionId' | 'target' | 'machineId' | 'restrictedTarget' | 'restrictedReviewStartCodec'>): boolean {
  return binding.actionId === REVIEW_START_ACTION_ID_V1 && isBoundMachineTargetV1(binding)
    && (binding.restrictedTarget === true || binding.restrictedReviewStartCodec === true);
}

/** Restricted work on another person's computer reads the Session, Discussion, Runs, Reviews and Project its signed start names, and no other. */
export function readsOnlyNamedContentV1(binding: Readonly<{
  restrictedTarget?: true; accountId: string; custodianAccountId: string }>): boolean {
  return binding.restrictedTarget === true && binding.accountId !== binding.custodianAccountId;
}

/** A direct Review start whose children inherit the requester's scoped admission. */
export function isScopedReviewStartBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  return isScopedReviewStartTargetV1(binding) && isDirectRunRequesterV1(binding)
    && (binding.accountEncryptionMode === 'plain' ? binding.restrictedTarget === true : binding.restrictedReviewStartCodec === true);
}

/** A direct plain Review on a shared computer signs its finding writes with its admission. */
export function isPlainSharedReviewStartBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  return binding.actionId === REVIEW_START_ACTION_ID_V1 && binding.accountEncryptionMode === 'plain'
    && binding.custodianAccountId !== undefined && binding.accountId !== binding.custodianAccountId
    && !binding.restrictedTarget && isBoundMachineTargetV1(binding) && isDirectRunRequesterV1(binding);
}

export function isAdmittedReviewStartBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  return isScopedReviewStartBindingV1(binding) || isPlainSharedReviewStartBindingV1(binding);
}

/** The page or terminal can bring fresh sign-ins for this exact retained Run. */
export function readDetachedExecutionRunResumeIdV1(actionId: string, input: unknown): string | undefined {
  const request = readRecord(input);
  return actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 && request.sessionId === null && request.resume === true
    && typeof request.runId === 'string' && request.runId.length > 0 ? request.runId : undefined;
}

/** The exact plain guest operations that can seal scoped launch content. */
export function isPlainRestrictedBackgroundStartBindingV1(binding: ScopedRunBindingFactsV1 & Readonly<{
  restrictedWorkflowStart?: true;
  plainRestrictedReviewFollowUp?: true;
  restrictedRunResume?: true;
}>): boolean {
  return binding.accountEncryptionMode === 'plain' && binding.restrictedTarget === true
    && binding.accountId !== undefined && binding.custodianAccountId !== undefined
    && binding.accountId !== binding.custodianAccountId
    && isBoundMachineTargetV1(binding) && isDirectRunRequesterV1(binding)
    && (binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1 || binding.actionId === REVIEW_START_ACTION_ID_V1
      || binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && binding.restrictedWorkflowStart === true
      || binding.actionId === EXECUTION_RUN_ACTION_ACTION_ID_V1 && binding.plainRestrictedReviewFollowUp === true
      || isPlainRestrictedReviewNewRoundBindingV1(binding)
      || binding.actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 && binding.restrictedRunResume === true);
}

/** Signed scoped codecs carry only installation-specific Action material. */
export function readRestrictedRequesterAccountRefusalV1(
  binding: Readonly<{
    restrictedTarget?: true;
    restrictedSessionSpawnCodec?: true;
    restrictedReviewStartCodec?: true;
    plainRestrictedReviewFollowUp?: true;
    restrictedRunResume?: true;
    restrictedWorkflowStart?: true;
    telemetryCollectorCodec?: true;
    managedAcquireDelegation?: true;
    managedAdmission?: Readonly<{ actionId: string; authority?: 'creator_recovery'; input?: unknown }>;
    requesterOperationRead?: true;
    nativeCredentialSpawnChild?: unknown;
    actionId?: string;
    accountId?: string;
    custodianAccountId?: string;
  }> & ScopedRunBindingFactsV1 & Partial<Pick<ExternalActionExecutionAuthorizationBindingV1, 'contributedActionId'>>,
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
      || isSessionTeamKeyDelivery(binding)
      || isManagedEnrollmentRecoveryChildV1(managedAdmission.actionId, 'machines.agentIsolation.preview'));
  // A requester's read of its own operations travels with a one-use transport codec, never the person's sign-in.
  const scopedCodec = binding.restrictedSessionSpawnCodec || binding.restrictedReviewStartCodec || binding.telemetryCollectorCodec || binding.requesterOperationRead
    || delegatedAcquire || managedCodec || isRestrictedProjectScriptBindingV1(binding) || isScopedReviewEngineDiscoveryBindingV1(binding) || isDelegatedPresetStartV1(binding) || isPlainRestrictedBackgroundStartBindingV1(binding)
    || (binding.accountEncryptionMode === 'e2ee' && (binding.restrictedWorkflowStart || isScopedDetachedRunBindingV1(binding)));
  if (scopedCodec ? carrier === 'forwarded_context' : !binding.restrictedTarget) return null;
  const refusal = refuseActionOnSessionWithoutRequesterSignInV1();
  if (binding.restrictedTarget === true && binding.actionId === ACTION_INVOKE_ACTION_ID_V1 && binding.contributedActionId !== undefined
    && isBoundMachineTargetV1(binding) && !binding.sessionActionOrigin && !binding.sessionActionSource) {
    return { ...refusal, error: RESTRICTED_MACHINE_MESSAGE,
      failureCause: { ...refusal.failureCause, nativeErrorReason: RESTRICTED_MACHINE_REASON } };
  }
  return refusal;
}
