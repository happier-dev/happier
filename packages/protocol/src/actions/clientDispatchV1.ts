import { AccountErasureConsentV1Schema } from '../auth/accountErasureReviewBindingV1.js';
import { RoleWorkspaceWritesV1Schema } from '../prompts/roles/roleWorkspaceWritesV1.js';
import { ACCOUNT_DELETE_ACTION_ID_V1 } from './accountLifecycleActionIdsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1, ACTION_INVOKE_ACTION_ID_V1, ACTION_ID_FAMILIES_V1, ActionIdSchema, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, isCurrentUiContextActionId, isSupporterHomeActionIdV1, SESSION_PENDING_EDIT_ACTION_ID_V1, SESSION_PENDING_SEND_NOW_ACTION_ID_V1, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1, type ActionId } from './actionIds.js';
import { ActionSurfaceSchema, ActionRequiredAuthoritySchema, getActionSpec, requiresRequesterAppReview, resolveActionExecutionPlacementForInput } from './actionSpecs.js';
import { isFileEditorMutationActionId } from './scopeActionIdsV1.js';
import type { ActionExecuteResult, ActionExecutorContext } from './executor/types.js';
import { ActionApprovalRequestCreatedResultAnswerSchema } from './actionApprovalRequestCreatedResultV1.js';
import { ActionExecuteResultSchema, type ActionExecuteFailure } from './actionExecutionResult.js';
import { ApiTokenGrantReadV1Schema } from '../auth/apiTokenGrantSchemaV1.js';
import { ApprovalExecutionOriginCallerV1Schema, ApprovalExecutionOriginV1Schema } from '../approvals/approvalRequestV1.js';
import { ExternalActionApiTokenServerPrincipalV1Schema, ExternalActionTargetV1Schema } from './externalActionApi.js';
import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { isHomeDomainActionIdV1 } from './homeDomainActionFamily.js';
import { withClientActionInput } from './clientActionInput.js';
import { isSettingsDeclarationActionIdV1 } from './settingsDeclarationActionFamily.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { isWorkflowAuthoringActionId, WORKFLOW_AUTHORING_ACTION_ID } from './workflowAuthoringActionIds.js';
import { isAppShellActionId } from './appShellActionFamily.js';
import { isWorkspaceActionId } from './workspaceActionFamily.js';
import { isUpdatesActionId } from './updatesActionFamily.js';
import { isManagedUpdatesParentActionIdV1 } from './updatesActionIdsV1.js';
import { MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, MANAGED_GET_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { isAppUpdateActionId } from './appUpdateActionFamily.js';
import { isThemeActionId, type ThemeActionId } from './themeActionIdsV1.js';
import { isAccountLifecycleActionId } from './accountLifecycleActionFamily.js';
import { isVoiceConversationActionId } from './voiceConversationActionFamily.js';
import type { SocketRpcAnsweringClientCandidateV1 } from '../rpc/socket.js';
import { AdmittedHostReviewedChildrenV1Schema, type AdmittedHostReviewedChildrenV1 } from './executor/hostReviewedChildrenV1.js';
import { computeActionInputApprovalDigestV1 } from './decisionAuthority.js';
import { TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1 } from '../teams/credentials/actionIdsV1.js';
import { PERSONAL_HOME_CREATE_ACTION_ID_V1 } from './specs/machineConnectionActionIdsV1.js';
import { LOCAL_CLI_PATH_EXPOSURE_SET_ACTION_ID_V1 } from './specs/localDaemonServiceActionIdsV1.js';
import { SideChatCurrentUiRouteV1Schema } from '../plugins/ui/currentUiContextRoute.js';
export { SideChatCurrentUiRouteV1Schema, type SideChatCurrentUiRouteV1 } from '../plugins/ui/currentUiContextRoute.js';
export { withoutClientActionInput } from './clientActionInput.js';

/** One deterministic recovery contract for every client-placed Action family. */
export function clientActionAmbiguous(clients: readonly SocketRpcAnsweringClientCandidateV1[] = []): Readonly<{
  ok: false; errorCode: 'client_ambiguous'; error: string;
  details: { clients: SocketRpcAnsweringClientCandidateV1[];
    recovery: { kind: 'choose_client'; inputField: 'clientId' } };
}> {
  return { ok: false, errorCode: 'client_ambiguous',
    error: 'Pass clientId from details.clients to choose an exact answering client.',
    details: { clients: [...clients], recovery: { kind: 'choose_client', inputField: 'clientId' } } };
}

export const DESKTOP_UI_ACTION_CLIENT_RPC_METHOD = `${RPC_METHODS.UI_ACTION_EXECUTE}.desktop` as const;

const DESKTOP_ACTION_IDS: ReadonlySet<ActionId> = new Set([
  ...ACTION_ID_FAMILIES_V1.desktop_shell, ...ACTION_ID_FAMILIES_V1.desktop_windows, PERSONAL_HOME_CREATE_ACTION_ID_V1,
]);

/** Desktop effects use the Home's desktop responder, even for an Agent with a bound Session. */
export function resolveDesktopUiActionClientRpcMethod(actionId: ActionId, input: unknown): typeof DESKTOP_UI_ACTION_CLIENT_RPC_METHOD | undefined {
  if (actionId === LOCAL_CLI_PATH_EXPOSURE_SET_ACTION_ID_V1) {
    // An explicit addressing choice can also be an Electron client. Both
    // native shells serve System Tasks; only Tauri advertises the desktop room.
    if (input && typeof input === 'object' && 'clientId' in input && typeof input.clientId === 'string') return undefined;
    return DESKTOP_UI_ACTION_CLIENT_RPC_METHOD;
  }
  const presentation = actionId === 'session.open' && input && typeof input === 'object' && 'presentation' in input
    ? input.presentation : undefined;
  if (DESKTOP_ACTION_IDS.has(actionId) || presentation === 'overlay' || presentation === 'window') {
    return DESKTOP_UI_ACTION_CLIENT_RPC_METHOD;
  }
  return undefined;
}

/** Fixed Session room per Machine socket; the request carries the Session id. */
export function sessionUiActionClientRpcMethod(): string {
  return `${RPC_METHODS.UI_ACTION_EXECUTE}.session`;
}

export function isSessionUiActionClientRpcMethod(method: string): boolean {
  return method === sessionUiActionClientRpcMethod();
}

/** The existing reverse Action transport, addressed to the App hosting this Voice Run. */
export function voiceRunActionClientRpcMethod(runId: string): string {
  return `${RPC_METHODS.UI_ACTION_EXECUTE}.voice.${encodeURIComponent(JSON.stringify(runId))}`;
}

export function isVoiceRunActionClientRpcMethod(method: string): boolean {
  const prefix = `${RPC_METHODS.UI_ACTION_EXECUTE}.voice.`;
  if (!method.startsWith(prefix)) return false;
  try {
    const runId: unknown = JSON.parse(decodeURIComponent(method.slice(prefix.length)));
    return typeof runId === 'string' && runId.trim().length > 0;
  } catch { return false; }
}

/** A live Run's request for its owning App's Action front door; carries no authority claims. */
export const VoiceRunActionDispatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  actionId: ActionIdSchema,
  input: z.unknown(),
  voiceRun: z.strictObject({
    runId: z.string().check(z.trim(), z.minLength(1)),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    occurrenceId: z.string().check(z.trim(), z.minLength(1)),
    turnId: z.string().check(z.trim(), z.minLength(1)),
    actionRequestId: z.string().check(z.trim(), z.minLength(1)),
  }),
}));
export type VoiceRunActionDispatchRequestV1 = z.infer<typeof VoiceRunActionDispatchRequestV1Schema>;

/** Existing reverse-RPC rooms select a mounted read owner, rather than an arbitrary App. */
export function mountedWorkReadClientRpcMethod(actionId: 'session.work.get' | 'inbox.get', sessionId?: string): string {
  return actionId === 'inbox.get' ? `${RPC_METHODS.UI_ACTION_EXECUTE}.inbox`
    : `${RPC_METHODS.UI_ACTION_EXECUTE}.work.${encodeURIComponent(JSON.stringify(sessionId ?? ''))}`;
}

export function isMountedWorkReadClientRpcMethod(method: string): boolean {
  if (method === mountedWorkReadClientRpcMethod('inbox.get')) return true;
  const prefix = `${RPC_METHODS.UI_ACTION_EXECUTE}.work.`;
  if (!method.startsWith(prefix)) return false;
  try {
    const sessionId: unknown = JSON.parse(decodeURIComponent(method.slice(prefix.length)));
    return typeof sessionId === 'string' && sessionId.trim().length > 0;
  }
  catch { return false; }
}

/** Ordinary current-UI reads advertise only from a mounted App responder. */
export function currentUiContextReadClientRpcMethod(): string {
  return `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.read`;
}

/** The exact opener connection answers this room without native focus selection. */
export const SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD = `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.side-chat`;

/** Native Browser capture resolves its destination through an authenticated Machine's App socket. */
export const BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD = `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.browser-capture`;
export const BrowserCaptureTargetRequestV1Schema = lazyZodSchema(() => z.strictObject({ v: z.literal(1) }));
export const BrowserCaptureTargetResultV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  sessionId: z.nullable(z.string().check(z.trim(), z.minLength(1))),
}));

/** Opaque command ids bind follow-up execution to the App that produced the descriptor. */
export function currentUiContextCommandClientRpcMethod(commandId: string): string {
  return `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.command.${encodeURIComponent(JSON.stringify(commandId))}`;
}

export function isCurrentUiContextClientRpcMethod(method: string): boolean {
  if (method === currentUiContextReadClientRpcMethod() || method === SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD
    || method === BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD) return true;
  const prefix = `${RPC_METHODS.UI_ACTION_EXECUTE}.current-context.command.`;
  if (!method.startsWith(prefix)) return false;
  try {
    const commandId: unknown = JSON.parse(decodeURIComponent(method.slice(prefix.length)));
    return typeof commandId === 'string' && commandId.trim().length > 0;
  }
  catch { return false; }
}

/** Private continuation of an Action admitted by the authenticated Machine host. */
export const UiActionDispatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  // Routing only; admitted requester context remains unchanged.
  sessionId: z.optional(z.string().check(z.minLength(1))),
  actionId: ActionIdSchema,
  input: z.unknown(),
  context: z.strictObject({
    surface: z.keyof(ActionSurfaceSchema),
    authority: ActionRequiredAuthoritySchema,
    defaultSessionId: z.optional(z.string().check(z.minLength(1))),
    defaultSessionMachineId: z.optional(z.string().check(z.minLength(1))),
    agentStartWorkspaceWrites: z.optional(RoleWorkspaceWritesV1Schema),
    // Host provenance, never Action input. Nested owners recheck the grant and
    // keep their own approval policy; the root's bypass/signature is not delegated.
    actionCaller: z.optional(ApprovalExecutionOriginCallerV1Schema),
    // Preserve the host-admitted permission inputs; the receiving executor owns their decision.
    callerPermissionMode: ApprovalExecutionOriginV1Schema.shape.callerPermissionMode,
    causalPermissionAuthority: ApprovalExecutionOriginV1Schema.shape.causalPermissionAuthority,
    actionRequestId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    sideChatUiRouteV1: z.optional(SideChatCurrentUiRouteV1Schema),
    externalActionCredential: z.optional(z.strictObject({
      accountId: z.string().check(z.minLength(1)), principalId: z.string().check(z.minLength(1)), credentialId: z.string().check(z.minLength(1)),
      parentTokenId: ExternalActionApiTokenServerPrincipalV1Schema.shape.parentTokenId,
      grant: ApiTokenGrantReadV1Schema,
    })),
    externalActionTarget: z.optional(ExternalActionTargetV1Schema),
    admittedHostReviewedChildren: z.optional(AdmittedHostReviewedChildrenV1Schema),
    accountErasureConsent: z.optional(AccountErasureConsentV1Schema),
    approvalRequired: z.optional(z.literal(true)),
  }),
}).check(z.superRefine((request, ctx) => {
  const spec = getActionSpec(request.actionId);
  // An older CLI can still deliver these admitted Actions to its selected App.
  const legacySupporter = isSupporterHomeActionIdV1(request.actionId);
  const input = (legacySupporter ? withClientActionInput(spec.inputSchema) : spec.inputSchema).safeParse(request.input);
  if (!Object.hasOwn(request, 'input') || !input.success
    || (!legacySupporter && resolveActionExecutionPlacementForInput(spec, input.data, request.context.actionCaller, request.context.surface) !== 'client'
      && !requiresRequesterAppReview(spec, input.data, request.context.actionCaller, request.context.surface))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid client Action', path: ['input'] });
  }
  if (request.context.approvalRequired && !isFileEditorMutationActionId(request.actionId)) {
    ctx.addIssue({ code: 'custom', message: 'approvalRequired belongs to a file editor mutation', path: ['context', 'approvalRequired'] });
  }
  if (request.context.accountErasureConsent && request.actionId !== ACCOUNT_DELETE_ACTION_ID_V1) {
    ctx.addIssue({ code: 'custom', message: 'Account erasure consent belongs to Account deletion', path: ['context', 'accountErasureConsent'] });
  }
  const children = request.context.admittedHostReviewedChildren;
  if (request.context.sideChatUiRouteV1 && !isCurrentUiContextActionId(request.actionId)) {
    ctx.addIssue({ code: 'custom', message: 'Side Chat route belongs to a current-UI Action', path: ['context', 'sideChatUiRouteV1'] });
  }
  if (children && (children.parentActionId !== request.actionId
    || children.parentInputDigest !== computeActionInputApprovalDigestV1(request.actionId, request.input))) {
    ctx.addIssue({ code: 'custom', message: 'Reviewed children belong to another parent input', path: ['context', 'admittedHostReviewedChildren'] });
  }
})));
export type UiActionDispatchRequestV1 = z.infer<typeof UiActionDispatchRequestV1Schema>;

/** Serialize only the wire owner's context fields; local callbacks and runtime facts stay in their realm. */
export function buildUiActionDispatchRequestV1(request: Readonly<{
  actionId: ActionId; input: unknown; context: ActionExecutorContext;
  admittedHostReviewedChildren?: AdmittedHostReviewedChildrenV1;
  sessionId?: string;
}>): UiActionDispatchRequestV1 {
  const shape = UiActionDispatchRequestV1Schema.shape.context.shape;
  const { callerPermissionMode, causalPermissionAuthority, defaultSessionId, defaultSessionMachineId, sideChatUiRouteV1, ...hostContext } = request.context;
  // Only the executor's closed admission supplies these facts, never a caller's context projection.
  const context = { ...Object.fromEntries(Object.entries(hostContext)
    .filter(([key]) => key !== 'admittedHostReviewedChildren' && Object.hasOwn(shape, key)
      && (key !== 'approvalRequired' || isFileEditorMutationActionId(request.actionId)))),
    ...(defaultSessionId == null ? {} : { defaultSessionId }),
    ...(defaultSessionMachineId == null ? {} : { defaultSessionMachineId }),
    ...(sideChatUiRouteV1 && isCurrentUiContextActionId(request.actionId) ? { sideChatUiRouteV1 } : {}),
    // The staged permission Action is new to this wire. Keep existing Actions readable by older clients.
    ...(request.actionId === SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 ? {
      ...(callerPermissionMode === undefined ? {} : { callerPermissionMode }),
      ...(causalPermissionAuthority === undefined ? {} : { causalPermissionAuthority }),
    } : {}),
    ...(request.admittedHostReviewedChildren ? { admittedHostReviewedChildren: request.admittedHostReviewedChildren } : {}) };
  return UiActionDispatchRequestV1Schema.parse({ v: 1, actionId: request.actionId, input: request.input, context,
    ...(request.sessionId ? { sessionId: request.sessionId } : {}) });
}

/**
 * Workflow definition writes and trigger operations whose non-person caller is
 * admitted by the Machine host's agent-start policy and materializer.
 */
const WORKFLOW_HOST_ADMITTED_CHILD_ACTION_IDS_V1: ReadonlySet<ActionId> = new Set<ActionId>([
  'workflow.definition.create', 'workflow.definition.update', 'workflow.definition.edit', 'workflow.definition.delete',
  'workflow.trigger.list', 'workflow.trigger.add', 'workflow.trigger.update', 'workflow.trigger.remove', 'workflow.trigger.test',
]);

/** Exact list: a new trigger Action joins deliberately; `workflow.trigger.run_now` is not a child here. */
export function isWorkflowHostAdmittedChildActionIdV1(actionId: ActionId): boolean {
  return WORKFLOW_HOST_ADMITTED_CHILD_ACTION_IDS_V1.has(actionId);
}

/** Observation setup returns from the mounted Save only. The daemon admits the exact read under its retained caller. */
export function isWorkflowObservationSetupChildActionV1(parentId: ActionId, childId: ActionId): boolean {
  return parentId === WORKFLOW_AUTHORING_ACTION_ID.draftSave && childId === ACTION_INVOKE_ACTION_ID_V1;
}

/** The mounted Usage control carries the original command's Session through the Home query. */
export function isMountedTeamCredentialUsageChildActionV1(parentId: ActionId | undefined, childId: ActionId): boolean {
  return parentId === CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID && childId === TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1;
}

/** A rendered record command can return its contributed Action to the admitted Session. */
export function isPinnedCurrentUiContributedChildActionV1(
  parentId: ActionId,
  childId: ActionId,
  route: ActionExecutorContext['sideChatUiRouteV1'],
): boolean {
  return parentId === CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID && childId === ACTION_INVOKE_ACTION_ID_V1
    && Boolean(route?.rendererId && route.recordPin);
}

export function isManagedUpdatesChildActionIdV1(actionId: ActionId): boolean {
  return actionId === MANAGED_GET_ACTION_ID_V1 || actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1;
}

export function isManagedUpdatesChildActionV1(parentId: ActionId | undefined, childId: ActionId): boolean {
  return isManagedUpdatesParentActionIdV1(parentId) && isManagedUpdatesChildActionIdV1(childId);
}

/**
 * A child of a client Action the dispatching daemon admitted and is still awaiting.
 * It names that parent; caller, Session, Run and Account facts stay with the daemon.
 */
export const UiActionChildExecuteRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  parentRequestId: z.string().check(z.trim(), z.minLength(1)),
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  targetMachineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  actionId: ActionIdSchema,
  input: z.unknown(),
}).check(z.refine(request => (isWorkflowHostAdmittedChildActionIdV1(request.actionId)
  || request.actionId === ACTION_INVOKE_ACTION_ID_V1
  || !request.targetMachineId && isManagedUpdatesChildActionIdV1(request.actionId)
  || request.actionId === TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1) && Object.hasOwn(request, 'input'), { message: 'Invalid admitted client Action child', path: ['actionId'] })));
export type UiActionChildExecuteRequestV1 = z.infer<typeof UiActionChildExecuteRequestV1Schema>;

export const UiActionDispatchResultV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  execution: ActionExecuteResultSchema,
}));
export type UiActionDispatchResultV1 = Readonly<{ v: 1; execution: ActionExecuteResult }>;

/** Absence is a declared domain result where the Action has one, otherwise a typed failure. */
export function clientActionUnavailable(actionId: ThemeActionId): ActionExecuteFailure;
export function clientActionUnavailable(actionId: ActionId): ActionExecuteResult;
export function clientActionUnavailable(actionId: ActionId): ActionExecuteResult {
  if (isThemeActionId(actionId)) return { ok: false, errorCode: 'client_not_connected', error: 'client_not_connected' };
  if (actionId === SESSION_PENDING_SEND_NOW_ACTION_ID_V1) return {
    ok: false, errorCode: 'client_not_connected', error: 'client_not_connected', effectAttempted: false,
    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client', rpcMethod: RPC_METHODS.UI_ACTION_EXECUTE,
      instruction: 'Open the target Session in a signed-in Happier app, then request Send now again.' } },
  };
  if (actionId === 'session.pending.retry') return { ok: false, errorCode: 'unavailable', error: 'noClient',
    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client', rpcMethod: RPC_METHODS.UI_ACTION_EXECUTE,
      instruction: 'Use `happier session pending send-now` for a queued message or `happier session pending requeue` for a message under Not sent.' } } };
  if (actionId === SESSION_PENDING_EDIT_ACTION_ID_V1) return { ok: false, errorCode: 'unavailable', error: 'noClient',
    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client', rpcMethod: RPC_METHODS.UI_ACTION_EXECUTE,
      instruction: 'Open this Session in a signed-in Happier app, then request the edit again.' } } };
  if (actionId === 'session.draft.delete') return { ok: false, errorCode: 'unavailable', error: 'noClient',
    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client', rpcMethod: RPC_METHODS.UI_ACTION_EXECUTE,
      instruction: 'Open a signed-in Happier client connected to the target Machine, then request draft deletion again.' } } };
  if (actionId === ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1 || actionId === ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1) return { ok: false, errorCode: 'unavailable', error: 'noClient',
    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client', rpcMethod: RPC_METHODS.UI_ACTION_EXECUTE,
      instruction: 'Only the person can finish this on their own device. Ask them to open Happier signed in to this Account, then request it again: the page opens there.' } } };
  if (isWorkspaceActionId(actionId) || isUpdatesActionId(actionId) || isAppUpdateActionId(actionId)
    || isAccountLifecycleActionId(actionId) || actionId === 'bugreport.submit' || actionId === 'desktop.windows.open') {
    return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
  }
  if (isAppShellActionId(actionId) && actionId !== 'inbox.mark_all_read') return { ok: true, result: { status: 'unavailable' } };
  if (isWorkflowAuthoringActionId(actionId)) return { ok: true, result: { status: 'unavailable' } };
  if (actionId === 'session.authoring.open') {
    return { ok: true, result: { kind: 'unavailable', reason: 'client_unavailable' } };
  }
  if (actionId === 'ui.find' || actionId === 'ui.prompts.picker.open' || actionId === 'ui.prompts.picker.select'
    || actionId === 'ui.prompts.picker.apply' || actionId === 'ui.prompts.history' || actionId === 'session.messages.pins') {
    return { ok: true, result: { status: 'unavailable', reason: 'noClient' } };
  }
  if (actionId === 'session.pending.next') return { ok: true, result: { status: 'unavailable', reason: 'noClient' } };
  if (isSettingsDeclarationActionIdV1(actionId) || isVoiceConversationActionId(actionId) || actionId === 'projects.sources.moveToTeam') return { ok: false, errorCode: 'unavailable', error: 'noClient',
    details: { reason: 'client_unavailable', recovery: { kind: 'connect_client', rpcMethod: RPC_METHODS.UI_ACTION_EXECUTE,
      instruction: 'Open a signed-in Happier client connected to the target Machine, then retry this Action.' } } };
  return { ok: false, errorCode: 'unavailable', error: 'noClient' };
}

/** Dynamic result validation belongs to the same Action spec on both sides of delivery. */
export function parseClientActionDispatchResult(actionId: ActionId, raw: unknown): ActionExecuteResult | null {
  const parsed = UiActionDispatchResultV1Schema.safeParse(raw);
  if (!parsed.success) return null;
  const execution = parsed.data.execution;
  if (!execution.ok) return execution;
  const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(execution.result);
  if (approval.success) return { ...execution, result: approval.data };
  const schema = getActionSpec(actionId).outputSchema;
  const output = schema && (isHomeDomainActionIdV1(actionId) ? createAnswerReadSchema(schema) : schema).safeParse(execution.result);
  return output?.success ? { ...execution, result: output.data } : null;
}
