import type { ActionRequiredAuthority, ActionSurfaces } from './metadata.js';
import { ACTION_INVOKE_ACTION_ID_V1, SESSION_INPUT_HANDOFF_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1,
  type ActionId } from './actionIds.js';
import type { ActionExecutorContext } from './executor/types.js';
import type { ActionSessionAddressV1 } from './sessionTargetV1.js';
import type { ApprovalExecutionOriginV1 } from '../approvals/approvalRequestV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { AUTH_TOKEN_KIND_AUTHORITIES, type AuthTokenAuthority, type AuthTokenKind, type OtherComputerSignInV1 } from '../auth/authToken.js';

function isSessionInputAction(actionId: string): boolean {
  return actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 || actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
}

/** An App decision authorizes the Action. Its Session origin still owns the words. */
export function readSessionActionInputAuthorSurfaceV1(
  actionId: string,
  context: ActionExecutorContext,
): ActionExecutorContext['surface'] {
  if (!isSessionInputAction(actionId) || context.surface !== 'ui'
    || context.authority !== 'present_user' || context.actionCaller?.kind !== 'host') return context.surface;
  const origin = context.approvedActionReplay?.origin;
  const authorSurface = context.callerSurface ?? origin?.surface;
  return context.agentAuthoredContent || origin?.caller.kind === 'session'
    && (authorSurface === 'agent' || authorSurface === 'mcp' || authorSurface === 'foreign_session_html')
    ? 'agent' : context.surface;
}

/** An approved start keeps the asking Session for return delivery. */
export function readApprovalReplayAskingSessionV1(context: ActionExecutorContext, sessionId: string | undefined) {
  const origin = context.approvedActionReplay?.origin;
  return origin?.surface === 'agent' && origin.authority !== 'present_user'
    && origin.caller.kind === 'session' && origin.caller.sessionId === sessionId ? origin.caller : undefined;
}

/** Read the author's surface carried by an App host in its existing private Machine invocation. */
export function isAppApprovedAgentSessionInputInvocationV1(
  actionId: string,
  invocation?: Readonly<{ surface?: string; authority?: string; caller: Readonly<{ kind: string }> }>,
): boolean {
  return isSessionInputAction(actionId) && invocation?.surface === 'agent'
    && invocation.authority === 'present_user' && invocation.caller.kind === 'host';
}

export const AUTHORITY_CEILING_HEADER_V1 =
  'x-happier-authority-ceiling' as const;

/** Missing host authority retains the incumbent automation ceiling. */
export function resolveHostStampedAuthority(ctx: ActionExecutorContext): ActionRequiredAuthority {
  return ctx.authority ?? 'account_automation';
}

/** An approval permits the write without attributing its content to the person who approved it. */
export function shouldSendBoardWriteAutomationCeiling(
  context: Pick<ActionExecutorContext, 'authority' | 'agentAuthoredContent' | 'approvedActionReplay'>,
): boolean {
  return context.authority === undefined || context.authority === 'account_automation' || context.agentAuthoredContent === true
    || context.approvedActionReplay?.origin !== undefined;
}

export function isSignedSessionSpawnWithoutRequesterTeam(ctx: Pick<ActionExecutorContext, 'externalActionExecutionAuthorization'>): boolean {
  const binding = ctx.externalActionExecutionAuthorization?.binding;
  return binding?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && binding.projectSessionDefaultsAdmission?.primaryTeamId == null;
}

/** A private Account Workflow without a Session origin, started by a person or a scheduled or manually run Automation. */
export function isOriginlessPrivateAccountWorkflowInvocationV1(ctx: ActionExecutorContext): boolean {
  const caller = ctx.actionCaller;
  if (ctx.surface !== 'agent' || ctx.authority !== 'account_automation' || ctx.defaultSessionId != null
    || caller?.kind !== 'workflowRun' || caller.visibleTeamId !== null || caller.authorization.principal.kind !== 'host') return false;
  const binding = ctx.externalActionExecutionAuthorization?.binding;
  if (binding?.sessionActionOrigin || binding?.sessionActionSource) return false;
  const cause = caller.automation?.cause;
  if (cause) return cause.kind === 'manual' || cause.kind === 'trigger' && cause.triggerKind === 'schedule';
  return caller.authenticatedStarterPolicySurface === 'ui' || caller.authenticatedStarterPolicySurface === 'cli';
}

/** Nested Plugin Actions retain the original host-stamped initiating caller. */
export function readInitiatingActionCallerV1(caller: ActionExecutorContext['actionCaller']): ActionExecutorContext['actionCaller'];
export function readInitiatingActionCallerV1(caller: ActionExecutorContext['actionCaller'] | ApprovalExecutionOriginV1['caller']):
  ActionExecutorContext['actionCaller'] | ApprovalExecutionOriginV1['caller'];
export function readInitiatingActionCallerV1(caller: ActionExecutorContext['actionCaller'] | ApprovalExecutionOriginV1['caller']):
  ActionExecutorContext['actionCaller'] | ApprovalExecutionOriginV1['caller'] {
  while (caller?.kind === 'plugin' && 'initiatingCaller' in caller && caller.initiatingCaller) caller = caller.initiatingCaller;
  return caller;
}

/** The owner started this Run themselves, also through a plugin's Action, or said yes when their Agent asked to start it. */
export function isOwnWorkflowStartV1(run: Readonly<{ kind: 'workflowRun'; authenticatedStarterPolicySurface?: unknown; startApprovedByOwner?: true }>): boolean {
  return run.authenticatedStarterPolicySurface !== undefined || run.startApprovedByOwner === true;
}

/**
 * A step in a Workflow version that the Run's owner or their Agent saved, in a Run they started, a start they approved or a
 * trigger they switched on or ran themselves: the owner's yes for what the step does. A Run an Agent started itself isn't one.
 */
export function isOwnWorkflowStepV1(caller: ActionExecutorContext['actionCaller'] | ApprovalExecutionOriginV1['caller']): boolean {
  const run = readInitiatingActionCallerV1(caller);
  return run?.kind === 'workflowRun' && 'stepSavedByOwner' in run && run.stepSavedByOwner === true
    && (isOwnWorkflowStartV1(run) || run.automation !== undefined && (run.automation.cause.kind !== 'manual' || run.invokedByOwner === true));
}

/** The same call without standing answers from the person, the Session, an approval profile or a named API token. */
export function withoutStandingAnswersV1(ctx: ActionExecutorContext): ActionExecutorContext {
  return { ...ctx, bypassApprovals: undefined, approvalProfileId: undefined, approvalProfile: undefined, sessionApprovalConsents: undefined,
    externalActionCredential: undefined,
    ...(ctx.actionCaller?.kind === 'workflowRun' ? { actionCaller: { ...ctx.actionCaller, stepSavedByOwner: undefined } } : {}) };
}

/** A trusted present-person host invocation, never external or Session-supplied authority. */
export function isPresentUserHostInvocation(
  ctx: Pick<ActionExecutorContext, 'surface' | 'authority' | 'externalActionCredential' | 'externalActionExecutionAuthorization' | 'rpcSessionAuthorization'>
    & Readonly<{ actionCaller?: ActionExecutorContext['actionCaller'] | ApprovalExecutionOriginV1['caller'] }>,
): boolean {
  return (
    (ctx.surface === 'ui' ||
      ctx.surface === 'cli' ||
      ctx.surface === 'voice') &&
    (ctx.authority ?? 'account_automation') === 'present_user' &&
    (!ctx.actionCaller || ctx.actionCaller.kind === 'host') &&
    !ctx.externalActionCredential &&
    !ctx.externalActionExecutionAuthorization &&
    !ctx.rpcSessionAuthorization
  );
}

/**
 * Home delivered this Action to the Session its signed authorization names. The Session's receipt for that
 * delivery is a carrier, not a Session caller, so who asked is read without it. Any other receipt stays.
 */
export function readHomeDeliveredContextV1(ctx: ActionExecutorContext): ActionExecutorContext {
  const { rpcSessionAuthorization: delivery, ...delivered } = ctx;
  const target = ctx.externalActionExecutionAuthorization?.binding.target;
  return delivery?.authority === 'sessionOwner' && target?.kind === 'session' && target.sessionId === delivery.sessionId
    ? delivered : ctx;
}

/**
 * The present person's own Account app press for exactly this Action, admitted
 * once by Home and relayed to its executor, which can be the Session it names.
 * Session, Workflow, terminal and public-API origins never qualify; the binding
 * is read, not re-decided.
 */
export function isHomeAdmittedPresentUserHostInvocation(
  invocation: ActionExecutorContext,
  actionId: ActionId,
): boolean {
  const ctx = readHomeDeliveredContextV1(invocation);
  const binding = ctx.externalActionExecutionAuthorization?.binding;
  return (
    !!binding &&
    'authentication' in binding &&
    binding.authentication.kind === 'account' &&
    binding.actionId === actionId &&
    !binding.sessionActionOrigin &&
    !binding.sessionActionSource &&
    !binding.workflowActionOrigin &&
    isPresentUserHostInvocation({
      ...ctx,
      externalActionExecutionAuthorization: undefined,
    })
  );
}

/** A terminal sign-in's own CLI call: no Session, Workflow or started Agent stands behind it. */
export function isStandaloneTerminalCliInvocation(
  ctx: Pick<ActionExecutorContext, 'surface' | 'externalActionExecutionAuthorization'>,
): boolean {
  const binding = ctx.externalActionExecutionAuthorization?.binding;
  return ctx.surface === 'cli' && !!binding && 'authentication' in binding
    && binding.authentication.kind === 'terminal' && !binding.sessionActionOrigin
    && !binding.workflowActionOrigin && !binding.nativeCredentialSpawnChild;
}

/** The person typed exactly this Action. It answers the default question; the call keeps the terminal's authority. */
export function isTypedTerminalCommand(
  ctx: Pick<ActionExecutorContext, 'surface' | 'externalActionExecutionAuthorization' | 'typedTerminalCommand' | 'externalActionCredential' | 'rpcSessionAuthorization'>
    & Readonly<{ actionCaller?: ActionExecutorContext['actionCaller'] | ApprovalExecutionOriginV1['caller'] }>,
  actionId: string,
): boolean {
  return ctx.typedTerminalCommand === true && isStandaloneTerminalCliInvocation(ctx)
    && ctx.externalActionExecutionAuthorization?.binding.actionId === actionId
    && ctx.actionCaller?.kind === 'host' && !ctx.externalActionCredential && !ctx.rpcSessionAuthorization;
}

/** The sole producer of invocation authority from verified credential provenance. */
export function resolveInvocationAuthority(
  input: Readonly<{
    credential:
      | 'account'
      | 'terminal'
      | 'api_token'
      | 'plugin'
      | 'agent'
      | 'none';
    surface: keyof ActionSurfaces;
    /** Trusted host proof of a current built-in device-local UI mutation, never caller input. */
    localUiInteraction?: boolean;
    /** The Account host's current Voice preference, never Action input or a caller claim. */
    voiceCanApproveRequests?: boolean;
    actionId?: ActionId;
  }>,
): ActionRequiredAuthority {
  if (
    input.credential === 'account' &&
    (input.surface === 'ui' || input.surface === 'rpc')
  )
    return 'present_user';
  // The enabled Account Voice host represents the person's live request.
  // Confirmation and read-back still belong to the host's designed in-flow adapter.
  if (
    input.credential === 'account' &&
    input.surface === 'voice' &&
    input.voiceCanApproveRequests === true
  )
    return 'present_user';
  if (
    input.credential === 'none' &&
    input.surface === 'ui' &&
    input.localUiInteraction === true
  )
    return 'present_user';
  // A terminal (CLI login credential) is the person's own tool. Agent- or
  // plugin-originated calls carry an explicit per-invocation ceiling instead.
  if (
    input.credential === 'terminal' &&
    (input.surface === 'cli' || input.surface === 'rpc')
  )
    return 'present_user';
  return 'account_automation';
}

/** The one existing Session that a Send, or a handoff naming it, writes to. Its own Action validates the input. */
function readSessionWriteDestination(actionId: ActionId, input: unknown): Partial<ActionSessionAddressV1> | undefined {
  const fields = readRecord(input);
  if (actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    return typeof fields.sessionId === 'string' ? { sessionId: fields.sessionId } : undefined;
  }
  if (actionId !== SESSION_INPUT_HANDOFF_ACTION_ID_V1) return undefined;
  const choice = readRecord(fields.sessionChoice);
  if (choice.kind !== 'existing') return undefined;
  if (typeof choice.session === 'string') return { sessionId: choice.session };
  const addresses = readRecord(choice.session).addresses;
  const address = Array.isArray(addresses) && addresses.length === 1 ? readRecord(addresses[0]) : {};
  return typeof address.sessionId === 'string' && typeof address.serverId === 'string'
    ? { sessionId: address.sessionId, serverId: address.serverId } : undefined;
}

/**
 * The one decision that a person's press reaches a Session: spend it on one exact Send, or one handoff that
 * makes that Send. A pressed Action holds its admitted Session; a press that calls the host Action itself
 * names the Session there and is held to its Home.
 */
export function createConfirmedSessionSendClaimV1(
  target: Readonly<{ serverId: string; sessionId?: string }>,
  sameHome: (admitted: string, destination: string) => boolean,
): (actionId: ActionId, input: unknown, serverId: string | undefined) => string | undefined {
  let pending = true;
  return (actionId, input, serverId) => {
    const destination = pending ? readSessionWriteDestination(actionId, input) : undefined;
    const home = destination?.serverId ?? serverId;
    if (!destination?.sessionId || home === undefined || !sameHome(target.serverId, home)
      || target.sessionId !== undefined && destination.sessionId !== target.sessionId) return undefined;
    pending = false;
    return destination.sessionId;
  };
}

/** Private consent for one Plugin Account relay never raises the caller's authority. */
export function isPluginActionInvokeConfirmationV1(context: Pick<ActionExecutorContext,
  'surface' | 'authority' | 'actionCaller' | 'presentUserConfirmation'>): boolean {
  return pluginActionInvokeConfirmationMismatchV1(context) === null;
}

/** Same origin decision, with a value-free comparison category for admission diagnostics. */
export function pluginActionInvokeConfirmationMismatchV1(context: Pick<ActionExecutorContext,
  'surface' | 'authority' | 'actionCaller' | 'presentUserConfirmation'>): 'child_proof' | 'binding' | 'surface' | null {
  if (context.actionCaller?.kind !== 'plugin'
    || context.presentUserConfirmation?.actionId !== ACTION_INVOKE_ACTION_ID_V1) return 'child_proof';
  if (context.authority !== 'account_automation') return 'binding';
  return context.surface === 'ui' || context.surface === 'voice' || context.surface === 'plugin' ? null : 'surface';
}

/**
 * The signed floor stays unchanged. A terminal (CLI login) is the person's own tool,
 * so its RPC invocations are person-class; every other kind keeps its minted authority. So does
 * a terminal sign-in made for another person's computer: the person is not the one at it.
 */
export function resolveEffectiveCredentialAuthority(input: Readonly<{
  credentialKind: AuthTokenKind;
  mintedAuthority: AuthTokenAuthority;
  otherComputer?: OtherComputerSignInV1 | null;
}>): AuthTokenAuthority {
  if (input.credentialKind !== 'terminal' || input.otherComputer) return input.mintedAuthority;
  return resolveInvocationAuthority({ credential: 'terminal', surface: 'rpc' });
}

/** A caller can lower verified authority; no caller-supplied value can raise it. */
export function narrowCredentialAuthority(authority: ActionRequiredAuthority, ceiling: unknown): ActionRequiredAuthority;
export function narrowCredentialAuthority(authority: AuthTokenAuthority, ceiling: unknown): AuthTokenAuthority;
export function narrowCredentialAuthority(authority: AuthTokenAuthority, ceiling: unknown): AuthTokenAuthority {
  return authority === 'present_user' && ceiling === 'account_automation' ? 'account_automation' : authority;
}

/**
 * The Session RPC caller authority a relay stamps for one credential kind and caller ceiling:
 * person-class only for a present-user credential that was not lowered, otherwise automation.
 * An unknown or unreadable credential is automation.
 */
export function resolveSocketRpcCallerAuthority(input: Readonly<{
  credentialKind: AuthTokenKind | null;
  otherComputer?: OtherComputerSignInV1 | null;
  authorityCeiling?: unknown;
}>): 'present_user' | 'account_automation' {
  if (!input.credentialKind) return 'account_automation';
  const effective = resolveEffectiveCredentialAuthority({ credentialKind: input.credentialKind,
    otherComputer: input.otherComputer, mintedAuthority: AUTH_TOKEN_KIND_AUTHORITIES[input.credentialKind] });
  return narrowCredentialAuthority(effective, input.authorityCeiling) === 'present_user' ? 'present_user' : 'account_automation';
}
