import { projectSessionAllowedItems, sessionAllowedReceipt } from '../../executor/sessionAllowedOutcome.js';
import { projectSessionOrganizationHistory } from '../../sessionOrganizationHistory.js';
import { goalChangesAccount } from '../accountChangingInput.js';
import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { SessionModelTransitionResultV1Schema } from '../../../sessions/control/modelTransitionV1.js';
import { SessionIdRequiredInputSchema, SessionTargetRequiredInputSchema } from '../common.js';
import type { PreNormalizedActionSpec } from '../definition.js';
import { actionInputServerId } from '../definition.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { parseQualifiedPluginActionId } from '../../../plugins/actions/qualifiedActionId.js';
import { SessionTargetV1Schema, SessionTargetPreviewV1Schema, withSessionTargetFanoutResultV1, type SessionTargetV1 } from '../../sessionTargetV1.js';
import { SessionCoordinatorEnableInputV1Schema, SessionCoordinatorEnableResultV1Schema } from '../../../sessions/follow/sessionCoordinatorActionsV1.js';
import { SessionStatusActionResultV1Schema, SessionStatusPendingRequestSelectorV1Schema, SessionArchiveActionInputV1Schema, SessionArchiveActionResultV1Schema, SessionDeleteResultSchema, SessionSetTitleResultSchema } from '../../../sessions/control/contract.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../../connect/connectedAccountPurposeIdentity.js';
import { QualifiedConnectedAccountPurposeBindingV1Schema, QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema } from '../../../connect/connectedAccountPurposeBindings.js';
import { SessionModelMutationExpectedV1Schema, SessionModelSetResultV1Schema } from '../../../sessions/control/modelTransitionV1.js';
import { BotSetInputSchema, BotFaceSetInputSchema, BotFaceStyleSchema, BotFaceBodySchema, BotFacePaletteSchema } from '../../../sessions/identity/sessionBotV1.js';
import { SessionTitleSetInputSchema, SessionStatusReasonSetInputSchema, SessionStatusReasonSetResultSchema, SessionToolCallsSetInputSchema, SessionMemorySetInputV1Schema, SessionVoicePreferenceSetInputV1Schema, SessionContextUpdateInputV1Schema, SessionInstructionsSetInputV1Schema } from '../../sessionStateFieldActions.js';
import { SessionStatusClearInputSchema, SessionStatusProgressSetInputSchema, SessionStatusProgressSetResultSchema, SessionWorkCapacitySetInputV1Schema, SessionWorkCapacitySetResultV1Schema } from '../../sessionStateFieldActions.js';
import { SESSION_STATUS_CLEAR_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1, SESSION_WORK_STATE_GET_ACTION_ID_V1, SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1 } from '../../actionIds.js';
import { SESSION_TASKS_SET_ACTION_ID_V1, SESSION_WORK_CAPACITY_SET_ACTION_ID_V1 } from '../../actionIds.js';
import { resolveSessionDriveMachineRuntimeDemandV1 } from '../../executor/sessionScope.js';
import type { SessionStopIntent } from '../../../sessions/metadata/sessionExplicitStopV1.js';
import { z } from '../../../zodRuntimePolicy.js';
import { SessionSpaceMembershipSetInputV1Schema, SessionSpaceMembershipSetResultV1Schema } from '../../sessionSpaceMembership.js';
import { SetSessionTagAssignmentsRequestSchema, PatchSessionTagAssignmentsRequestSchema } from '../../../sessions/organization/mutations.js';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchResponseV1Schema, SessionOrganizationBatchSessionIdsV1Schema } from '../../../sessions/organization/batch.js';
import { ActionIdSchema } from '../../actionIds.js';
import { APPROVAL_INVOLVEMENT_SETTING_ID } from '../../approvalProfileIdV1.js';
import { type ActionInputOption } from '../../actionInputHints.js';
import { ProviderConnectionIdSchema, ProviderModelIdSchema } from '../../../providers/ids.js';
import { ConnectedAccountSessionModelRefV2Schema, TeamResourceSessionModelRefV2Schema } from '../../../providers/selection/schemas.js';
import { PERMISSION_INTENT_LIMITS_DESCRIPTION } from '../../executionRunActionPermissionMode.js';
import { SESSION_PERMISSION_INTENT_INPUTS, SessionPermissionModeInputSchema } from '../../../sessions/metadata/sessionPermissionModes.js';
import { SessionTasksSetInputV1Schema, SessionWorkStateStatusV1Schema, type SessionWorkStateStatusV1 } from '../../../sessions/work/state/sessionWorkStateV1.js';
import { SessionGoalSetRequestV1Schema, sessionGoalMutationHasNativeField, hasSessionGoalConditionMutationV1 } from '../../../sessions/work/state/sessionWorkStateRpc.js';
import { WorkflowTriggerRemoveRequestV1Schema } from '../../../workflows/triggers/workflowTriggerActionsV1.js';
import { SESSION_RPC_METHODS } from '../../../rpc/methods.js';
import { SessionSectionSetInputV1Schema, SessionSectionSetResultV1Schema } from '../../sessionFolders.js';
import { TeamCredentialProviderModelSelectionV1Schema } from '../../../teams/credentials/resourceV1.js';
import { SESSION_ARCHIVE_CLI_PROJECTION, SESSION_MODEL_SET_CLI_PROJECTION, SESSION_PERMISSION_MODE_SET_CLI_PROJECTION, SessionPermissionModeSetApplyTimingSchema, SESSION_STATUS_GET_CLI_PROJECTION, SESSION_TITLE_SET_CLI_PROJECTION, SESSION_UNARCHIVE_CLI_PROJECTION } from '../sessionCommandCli.js';
import { StrictJsonValueSchema } from '../../../json/strictJsonValue.js';
import { NonBlankOpaqueIdentifierSchema } from '../../../strings/opaqueIdentifier.js';
import { SessionApprovalProfileSetInputV1Schema, writesSessionBotPauseV1 } from '../../sessionStateFieldActions.js';
import { BOT_FACE_SHAPE_GEOMETRY_GUIDANCE } from '../../../sessions/identity/botFaceShapeValidation.js';
import { readRecord } from '../../../inputs/inputRecords.js';

export const SessionTargetsResolveInputV1Schema: z.ZodMiniType<
  { target: SessionTargetV1; actionId: string },
  { target: SessionTargetV1; actionId: string }
> = lazyZodSchema(() => z.strictObject({
  target: SessionTargetV1Schema,
  actionId: z.string().check(z.refine(id => ActionIdSchema.safeParse(id).success || parseQualifiedPluginActionId(id) !== null)),
}));

const SessionMemoryActionInputSchema = lazyZodSchema(() => z.extend(SessionMemorySetInputV1Schema, { sessionId: SessionTargetV1Schema }));
const SessionContextActionInputSchema = lazyZodSchema(() => z.extend(SessionContextUpdateInputV1Schema, { sessionId: SessionTargetV1Schema }));
const SessionDeleteInputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ sessionId: z.string().check(z.trim(), z.minLength(1)), skipCleanup: z.optional(z.boolean()) }),
  z.strictObject({ machineId: z.string().check(z.trim(), z.minLength(1)), runId: z.string().check(z.trim(), z.minLength(1)) }),
]));

export function sessionDeleteStopChild(sessionId: string, stopIntent: SessionStopIntent) {
  // Keep the existing local operand valid for retained Delete reviews.
  return { action: 'session.stop', role: 'stop', input: {
    sessionId, ...(stopIntent === 'lifecycle_control' ? { stopIntent } : {}),
  } } as const;
}

const BOT_FACE_SHAPE_AUTHORING_GUIDANCE = `For "Surprise me", set shape: {generate:"surprise", seed:17}, choosing an integer seed for a fresh generated outline; this is distinct from the roster-identity face.seed. The Action saves the concrete outline from the shared seeded generator. For requests such as "make me a cat", set shape: {v:1, fill:[closed path], mouth:[x,y,scale], stroke?:[[path,width]], cut?:[path or [path,width]], origin:"custom"}. Paths use M L C Q A Z (either case), finite numbers and the 0–100 source-coordinate convention; the Action centres the outline at x=45 without rescaling. Mouth only: no eyes. Mouth scale is 0.5–1.2 and stroke width is greater than 0 through 24. ${BOT_FACE_SHAPE_GEOMETRY_GUIDANCE} Shape wins over body, which remains the fallback.`;

export const SessionPermissionModeSetInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.minLength(1)),
  permissionMode: SessionPermissionModeInputSchema,
  applyTiming: z.optional(SessionPermissionModeSetApplyTimingSchema),
}));

const SessionModelSetActionInputSchema = lazyZodSchema(() => z.looseObject({
  applyTiming: z.optional(z.enum(['immediate', 'next_prompt'])),
  sessionId: SessionTargetV1Schema,
  modelId: z.optional(NonBlankOpaqueIdentifierSchema),
  providerConnectionId: z.optional(z.nullable(ProviderConnectionIdSchema)),
  modelSelection: z.optional(z.discriminatedUnion('source', [
    ConnectedAccountSessionModelRefV2Schema,
    TeamResourceSessionModelRefV2Schema,
  ])),
  connectedAccountBinding: z.optional(QualifiedConnectedAccountPurposeBindingV1Schema),
  teamCredentialModel: z.optional(TeamCredentialProviderModelSelectionV1Schema),
  teamVisibilityGrantConsent: z.optional(z.strictObject({ teamId: z.string().check(z.minLength(1)) })),
  captureBefore: z.optional(z.boolean()),
  expected: z.optional(SessionModelMutationExpectedV1Schema),
}).check(z.superRefine((value, context) => {
  const hasLegacySelection = value.modelId !== undefined || value.providerConnectionId !== undefined;
  const sources = [value.teamCredentialModel !== undefined, value.modelSelection !== undefined, hasLegacySelection];
  if (sources.filter(Boolean).length !== 1) {
    context.addIssue({
      code: "custom",
      path: ['teamCredentialModel'],
      message: 'Select exactly one model source',
    });
  }
  if (hasLegacySelection && value.modelId === undefined) {
    context.addIssue({ code: "custom", path: ['modelId'], message: 'modelId is required' });
  }
  if (value.providerConnectionId != null && value.modelId !== undefined && !ProviderModelIdSchema.safeParse(value.modelId).success) {
    context.addIssue({ code: 'custom', path: ['modelId'], message: 'Invalid Provider model id' });
  }
  if (value.connectedAccountBinding && value.modelSelection?.source !== 'connected_account') {
    context.addIssue({ code: "custom", path: ['connectedAccountBinding'], message: 'An exact binding requires a Connected Account model' });
  }
  if (value.modelSelection && (value.captureBefore || value.expected)) {
    context.addIssue({ code: 'custom', path: ['modelSelection'], message: 'Conditional mutations require a flat model selection' });
  }
  const teamId = value.teamCredentialModel?.teamId
    ?? (value.modelSelection?.source === 'team_resource' ? value.modelSelection.teamId : undefined);
  if (value.teamVisibilityGrantConsent && value.teamVisibilityGrantConsent.teamId !== teamId) {
    context.addIssue({ code: "custom", path: ['teamVisibilityGrantConsent'], message: 'Consent must match the selected Team' });
  }
})));

export const SessionModelSetInputSchema = lazyZodSchema(() => z.safeExtend(SessionModelSetActionInputSchema, {
  sessionId: z.string().check(z.minLength(1)),
}));

export const SessionStatusGetInputSchema = lazyZodSchema(() => z.looseObject({
  sessionId: SessionTargetV1Schema,
  pendingRequest: z.optional(SessionStatusPendingRequestSelectorV1Schema),
  includePendingRequestPresentation: z.optional(z.boolean()),
  includeAcceptedWorkspace: z.optional(z.boolean()),
  evaluateTriggeringQuestion: z.optional(z.boolean()),
  live: z.optional(z.boolean()),
  readiness: z.optional(z.boolean()),
  operation: z.optional(z.enum(['conversation', 'credential'])),
  credentialPurpose: z.optional(QualifiedConnectedAccountPurposeV1Schema),
  credentialTeamSelection: z.optional(QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema),
}));

export const SessionGoalSetInputSchema = lazyZodSchema(() => z.looseObject({
  sessionId: SessionTargetV1Schema,
  ...SessionGoalSetRequestV1Schema.shape,
  expectedContinuation: z.optional(z.strictObject({
    automationId: WorkflowTriggerRemoveRequestV1Schema.shape.automationId,
    triggerId: WorkflowTriggerRemoveRequestV1Schema.shape.triggerId._zod.def.innerType,
    expectedRevision: WorkflowTriggerRemoveRequestV1Schema.shape.expectedRevision._zod.def.innerType,
  })),
  resumeInactiveWithInitialGoal: z.optional(z.boolean()),
}).check(z.refine(value => sessionGoalMutationHasNativeField(value) || hasSessionGoalConditionMutationV1(value),
  { message: 'At least one goal mutation field is required' })));

const SessionGoalClearInputSchema = lazyZodSchema(() => z.looseObject({
  ...SessionTargetRequiredInputSchema.shape,
  expectedRevision: SessionGoalSetRequestV1Schema.shape.expectedRevision,
}));

const GOAL_PERSON_APPROVAL_GUIDANCE =
  'For a change that drops a condition still waiting for the person, carry it out directly if the person clearly instructed you to make that exact change. '
  + 'Otherwise call approval.request.create once with this actionId, the full actionArgs, a summary, and createdBy { surface: "agent" }. '
  + 'Keep its artifactId and use approval.request.get for the outcome. Approval runs the change, so do not issue it again.';

/** A goal's status in words, keyed by the work-state owner's statuses so a new status cannot go unnamed. */
const SESSION_GOAL_STATUS_OPTION_LABELS: Readonly<Record<SessionWorkStateStatusV1, string>> = {
  pending: 'Pending',
  active: 'Active',
  paused: 'Paused',
  blocked: 'Blocked',
  complete: 'Complete',
  cancelled: 'Cancelled',
  unknown: 'Unknown',
};

/** The statuses a goal can be set to, read by their names (a reported "unknown" is not one a writer chooses). */
const SESSION_GOAL_STATUS_INPUT_OPTIONS: ActionInputOption[] = lazyActionSpecArray(() => SessionWorkStateStatusV1Schema.options
  .filter((status) => status !== 'unknown')
  .map((status) => ({ value: status, label: SESSION_GOAL_STATUS_OPTION_LABELS[status] })));

function createSessionStateActionSpecs() {
  return Object.freeze([
  {
    id: 'session.approval_profile.set', approval: { result: 'none' }, permissionChanging: true, approvalPolicy: { agentDefault: 'authority', requiredSurfaces: ['mcp', 'voice'] },
    title: 'Set Session approval profile',
    description: 'Attach or detach a reusable Action approval profile against the reviewed Session metadata revision.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: true, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_approval_profile_set', voiceClientToolName: 'session_approval_profile_set' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Choose the approval profile for the selected Session.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'expectedMetadataRevision', title: 'Reviewed metadata revision', widget: 'number', required: true },
      { path: 'approvalProfileId', title: 'Approval profile id, or null to detach', widget: 'json' },
      { path: APPROVAL_INVOLVEMENT_SETTING_ID, title: 'Approval involvement', widget: 'text' },
    ] },
    // The reviewer reads the profile by name; a detach returns the Session to the person's Account settings.
    approvalPresentation: { referenceForField: (path, value) => path === 'approvalProfileId' && (value === null || typeof value === 'string' && value.trim())
      ? { kind: 'approvalProfile', id: value, unset: 'accountSettings' } : undefined },
    inputSchema: SessionApprovalProfileSetInputV1Schema, outputSchema: StrictJsonValueSchema,
    invocationServerIdForInput: actionInputServerId(SessionApprovalProfileSetInputV1Schema, input => input.serverId),
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'approval-profile', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.coordinator.enable', approvalPolicy: { uiConfirmation: 'direct' }, approval: { result: 'optional', flow: 'deferred' },
    title: 'Make lead',
    description: 'Configure this session through existing role, list pin, manager and Important Follow rule Actions; returns each effect separately.',
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_coordinator_enable', voiceClientToolName: 'makeSessionCoordinator' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    examples: { voice: { argsExample: '{"sessionId":"session_123","roleId":"orchestrator","keep":"none","ruleSuggestions":[]}' } },
    inputHints: { description: 'Configure this session through existing role, list pin, manager and Important Follow rule Actions; returns each effect separately.', fields: [
      { path: 'sessionId', title: 'Session', widget: 'text', required: true },
      { path: 'roleId', title: 'Role', widget: 'text', required: true },
      { path: 'keep', title: 'Where to keep it', widget: 'select', required: true, options: [
        { value: 'list_pin', label: 'Top of your list' }, { value: 'none', label: 'Just in the list' },
      ] },
      { path: 'answersWorkerQuestions', title: 'Answers its workers’ questions', widget: 'boolean' },
      { path: 'managedBy', title: 'Manager and reviewed current manager', widget: 'json' },
      { path: 'ruleSuggestions', title: 'Selected rule intents', widget: 'json', required: true },
    ] },
    inputSchema: lazyZodSchema(() => z.extend(SessionCoordinatorEnableInputV1Schema, { sessionId: SessionTargetV1Schema })),
    outputSchema: SessionCoordinatorEnableResultV1Schema,
    sessionAllowedOutcome: sessionAllowedReceipt(SessionCoordinatorEnableResultV1Schema, receipt =>
      projectSessionAllowedItems(receipt.effects, item => item.status === 'accepted' ? 'done' : undefined)),
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'coordinator', 'enable'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.status.set_reason', approval: { result: 'none' },
    title: 'Explain Session status',
    description: 'Set or clear an explanation for the current session without changing its runtime status.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_status_set_reason', voiceClientToolName: 'setSessionStatusReason' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    examples: { voice: { argsExample: '{"reason":"Waiting for the local build"}' } },
    inputHints: { description: 'Save a reason for the selected Session’s status.', fields: [{ path: 'reason', title: 'Explanation, or null to clear', widget: 'json', required: true }] },
    inputSchema: SessionStatusReasonSetInputSchema,
    outputSchema: SessionStatusReasonSetResultSchema,
    cli: { commands: [{ path: ['session', 'set-status-reason'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1, approval: { result: 'none' },
    title: 'Set Session progress',
    description: 'Publish completed and total work units for a session, or clear the explicit count with null.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_status_set_progress', voiceClientToolName: 'setSessionStatusProgress' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Publish completed and total work units for a session, or clear the explicit count with null.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text' },
      { path: 'progress', title: 'Completed and total units, or null', widget: 'json', required: true },
    ] },
    inputSchema: SessionStatusProgressSetInputSchema,
    outputSchema: SessionStatusProgressSetResultSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'set-status-progress'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_STATUS_CLEAR_ACTION_ID_V1, approval: { result: 'none' },
    title: 'Clear status',
    description: 'Clear the session status note and explicit progress.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_status_clear', voiceClientToolName: 'clearSessionStatus' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Clear the session status note and explicit progress.', fields: [{ path: 'sessionId', title: 'Session id', widget: 'text' }] },
    inputSchema: SessionStatusClearInputSchema,
    outputSchema: SessionStatusProgressSetResultSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'clear-status'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.title.set', approval: {result: 'none'},
    sessionAllowedOutcome: sessionAllowedReceipt(SessionSetTitleResultSchema, receipt => receipt.ok === false ? undefined : 'done'),
    sideEffectClass: 'write', changesAccount: false,
    title: 'Set Session title',
    description: 'Set the title (summary text) shown for a session.',
    safety: 'safe',
    executionPlacement: 'account',
    placements: [],
    bindings: { mcpToolName: 'session_title_set' },
    examples: {
      voice: { argsExample: '{"sessionId":"{{sessionId}}","title":"Fix flaky tests"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'Rename a session.',
      title: 'Set title',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        { path: 'title', title: 'Title', widget: 'text', required: true },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionTitleSetInputSchema,
    invocationServerIdForInput: actionInputServerId(SessionTitleSetInputSchema, input =>
      typeof input.serverId === 'string' ? input.serverId : undefined),
    cli: SESSION_TITLE_SET_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.bot.set', approval: { result: 'optional', flow: 'deferred' },
    approvalPolicy: { agentDefaultForInput: writesSessionBotPauseV1 },
    approvalPresentation: { summary: input => {
      const { bot, pausedAt } = readRecord(input);
      if (bot === null) return 'Make this Bot a regular Session and clear its pause';
      if (pausedAt === undefined) return null;
      return pausedAt === null ? 'Resume new work for this Bot' : 'Pause new work for this Bot';
    } },
    title: 'Make a Session a bot or a regular Session',
    description: 'Set the reversible Bot marker, or pause or resume new work for an existing Bot. To change only the pause, send both bot and expectedBot as {kind:"bot"}. Use the current Unix timestamp in milliseconds to pause and null to resume. Making a Bot a regular Session also clears its pause. Agent and MCP requests that change the pause ask for approval by default.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_bot_set', voiceClientToolName: 'setSessionBot' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Change a Session’s Bot marker or pause or resume an existing Bot.', title: 'Set Bot marker', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'bot', title: 'Bot marker, or null for a regular session', widget: 'json', required: true },
      { path: 'expectedBot', title: 'Expected Bot marker', widget: 'json', description: 'Use {kind:"bot"} for Pause or Resume so a demoted Session stays a regular Session.' },
      { path: 'pausedAt', title: 'Pause time', widget: 'json', description: 'Unix timestamp in milliseconds to pause new work, null to resume, or omit when only editing the Bot marker.' },
    ] },
    inputSchema: BotSetInputSchema, outputSchema: StrictJsonValueSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'bot', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.bot.face.set', approval: { result: 'none' },
    title: 'Set a Bot face',
    description: `Save shared cosmetic face overrides without changing the Bot marker or waking its execution host; null inherits the default face. ${BOT_FACE_SHAPE_AUTHORING_GUIDANCE}`,
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_bot_face_set', voiceClientToolName: 'setSessionBotFace' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Choose cosmetic Bot face overrides, or reset them.', title: 'Bot face', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'face', title: 'Face overrides, or null to inherit', widget: 'json', required: true,
        description: `Optional style (${BotFaceStyleSchema.options.join(', ')}), body (${BotFaceBodySchema.options.join(', ')}), palette colour (${BotFacePaletteSchema.options.join(', ')}), seed and shape. ${BOT_FACE_SHAPE_AUTHORING_GUIDANCE} Solid is matte. Use null to inherit all choices.` },
    ] },
    inputSchema: BotFaceSetInputSchema, outputSchema: StrictJsonValueSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'bot', 'face', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.memory.set', approval: {result: 'none'}, titleKey: "memoryContext.session.useMemory", title: 'Use memory in this Session',
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    description: 'Save the Session memory choice without creating or editing documents.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_memory_set', voiceClientToolName: 'setSessionMemory' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Choose whether a session uses your memory.', title: 'Use memory', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'expectedMetadataRevision', title: 'Reviewed metadata revision', widget: 'number', required: true },
      { path: 'enabled', title: 'Use memory', widget: 'json', required: true },
    ] },
    inputSchema: SessionMemoryActionInputSchema, outputSchema: StrictJsonValueSchema,
    invocationServerIdForInput: actionInputServerId(SessionMemoryActionInputSchema, input => input.serverId),
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'memory', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.voice.preference.set', approval: {result: 'none'}, title: 'Set Session voice preference',
    description: 'Select one declared voice setting without changing provider or Account settings; null inherits Account settings.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_voice_preference_set', voiceClientToolName: 'setSessionVoicePreference' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Choose how Voice behaves in one session without changing your other sessions.', title: 'Session voice', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'expectedMetadataRevision', title: 'Reviewed metadata revision', widget: 'number', required: true },
      { path: 'preference', title: 'Voice preference, or null to inherit', widget: 'json', required: true },
    ] },
    inputSchema: SessionVoicePreferenceSetInputV1Schema, outputSchema: StrictJsonValueSchema,
    invocationServerIdForInput: actionInputServerId(SessionVoicePreferenceSetInputV1Schema, input => input.serverId),
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'voice', 'preference', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.context.update', approval: {result: 'none'}, title: 'Update Session context',
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    description: 'Apply one context-entry, inherited-entry switch or Plan Doc selection intent against its reviewed metadata revision.',
    // A new entry puts a document from the owner's library into the prompt.
    safety: 'safe', sideEffectClass: 'write', changesAccount: (input: unknown) => readRecord(readRecord(input).intent).entry !== undefined, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_context_update', voiceClientToolName: 'updateSessionContext' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Edit session context or select an existing Doc as its Plan with set_plan; a null entryId clears the selection.', title: 'Update context', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'expectedMetadataRevision', title: 'Reviewed metadata revision', widget: 'number', required: true },
      { path: 'intent', title: 'Context intent', widget: 'json', required: true },
    ] },
    inputSchema: SessionContextActionInputSchema, outputSchema: StrictJsonValueSchema,
    invocationServerIdForInput: actionInputServerId(SessionContextActionInputSchema, input => input.serverId),
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'context', 'update'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.instructions.set', approval: {result: 'none'}, title: 'Set Session instructions',
    description: 'Select or detach the reserved Session instruction entry; the document remains in the library.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: (input: unknown) => readRecord(readRecord(input).ref).artifactId !== undefined, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_instructions_set', voiceClientToolName: 'setSessionInstructions' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Choose the instructions a session follows, or remove them.', title: 'Set instructions', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'serverId', title: 'Home id', widget: 'text', required: true },
      { path: 'expectedMetadataRevision', title: 'Reviewed metadata revision', widget: 'number', required: true },
      { path: 'ref', title: 'Document reference', description: 'Set it to null to detach the document.', widget: 'json', required: true },
    ] },
    inputSchema: SessionInstructionsSetInputV1Schema, outputSchema: StrictJsonValueSchema,
    invocationServerIdForInput: actionInputServerId(SessionInstructionsSetInputV1Schema, input => input.serverId),
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'instructions', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_WORK_CAPACITY_SET_ACTION_ID_V1,
    title: 'Set Session work capacity',
    description: 'Change how many workers can start or work at once in this Session’s job. Null restores unlimited capacity.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: true, executionPlacement: 'account', placements: [],
    approval: { result: 'none' },
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    bindings: { mcpToolName: 'session_work_capacity_set' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: SessionWorkCapacitySetInputV1Schema,
    outputSchema: SessionWorkCapacitySetResultV1Schema,
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'work-capacity', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.view.toolCalls.set', approval: {result: 'none'}, title: 'Set Session tool-call visibility',
    approvalPolicy: { deciderRequirementForInput: () => 'person' },
    description: 'Set the Session transcript view. Null restores the default. Agent requests require a person’s approval each time.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account', placements: [],
    requiredAuthority: 'present_user',
    bindings: { voiceClientToolName: 'setSessionToolCalls', mcpToolName: 'session_view_tool_calls_set' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Show, group, or hide tool calls in a session\'s conversation.', title: 'Tool calls', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'toolCalls', title: 'Shown, grouped, hidden, or null to use the default', widget: 'json', required: true },
    ] },
    inputSchema: SessionToolCallsSetInputSchema, outputSchema: StrictJsonValueSchema,
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'view', 'tools', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.permission_mode.set', executionPlacement: 'session', approval: {result: 'none'},
    // Changes what the target Session's Agent may do on its Machine.
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    sideEffectClass: 'write', changesAccount: true,
    executionPlacements: ['session', 'client'],
    executionPlacementForInput: (input: unknown) => readRecord(input).applyTiming === 'next_prompt' ? 'client' : 'session',
    title: 'Set Session permission mode',
    description: `Update the permission intent (${SESSION_PERMISSION_INTENT_INPUTS.join('/')}) for the specified session immediately, or use applyTiming next_prompt to stage it in the Session draft without sending input. Staging requires a connected Happier client. Compatible aliases are accepted. ${PERMISSION_INTENT_LIMITS_DESCRIPTION}`,
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_permission_mode_set', rpcMethod: 'session.permission_mode.set' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}","permissionMode":"read_only"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
      },
    inputHints: {
      description: 'Choose how much a session\'s agent may do without asking you.',
      title: 'Set permission mode',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'permissionMode', title: 'Permission mode', widget: 'text', required: true },
        { path: 'applyTiming', title: 'Apply timing', widget: 'select', options: [
          { value: 'immediate', label: 'Immediately' },
          { value: 'next_prompt', label: 'From the next prompt' },
        ] },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: lazyZodSchema(() => z.extend(SessionPermissionModeSetInputSchema, { sessionId: SessionTargetV1Schema })),
    cli: SESSION_PERMISSION_MODE_SET_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.model.set', executionPlacement: 'session', approval: {result: 'none'},
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    sideEffectClass: 'write', changesAccount: (input: unknown) => readRecord(input).teamVisibilityGrantConsent !== undefined,
    title: 'Set Session model',
    description: 'Set the model override for the specified Session. Use modelSelection for an exact Connected Account or Team resource model.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_model_set' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}","modelId":"default"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'Choose the model a session uses.',
      title: 'Set session model',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'modelId', title: 'Model id', widget: 'text', required: true },
        { path: 'providerConnectionId', title: 'Provider connection id', widget: 'text' },
      ],
    },
    outputSchema: lazyZodSchema(() => withSessionTargetFanoutResultV1(SessionModelSetResultV1Schema)),
    inputSchema: SessionModelSetActionInputSchema,
    cli: SESSION_MODEL_SET_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    // Home's own record of the Session; nothing runs on its Machine.
    id: 'session.archive', sessionAllowedOutcome: false, executionPlacement: 'session', agentMachineReach: 'outside', approval: {result: 'none'},
    sideEffectClass: 'write', changesAccount: false,
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    titleKey: "sessionInfo.archiveSession",
    title: 'Archive Session',
    description: 'Archive the specified session, optionally also archiving its unarchived direct reports. Each report retains its own rights and approval requirements; results include partial outcomes.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_archive' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'Move a session out of your list without deleting it.',
      title: 'Archive a session',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'alsoArchiveReports', title: 'Also archive direct sub-sessions', widget: 'boolean' },
      ],
    },
    outputSchema: lazyZodSchema(() => SessionArchiveActionResultV1Schema),
    inputSchema: lazyZodSchema(() => z.extend(SessionArchiveActionInputV1Schema, { sessionId: SessionTargetV1Schema })),
    cli: SESSION_ARCHIVE_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.delete', approval: {result: 'none'},
    originalExecution: { accountEncryptionCurrentness: true },
    operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } },
    hostReviewedChildren: (input: unknown) => {
      const target = input as z.output<typeof SessionDeleteInputSchema>;
      return 'sessionId' in target ? [
        sessionDeleteStopChild(target.sessionId, 'explicit_stop'),
        sessionDeleteStopChild(target.sessionId, 'lifecycle_control'),
      ] : [];
    },
    confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true,
    titleKey: "sessionInfo.deleteSession",
    title: 'Delete Session',
    description: 'Permanently delete a session or stopped detached conversation history. Session deletion removes managed folders through the durable lifecycle; detached deletion removes Happier history and leaves provider history untouched.',
    safety: 'danger', sideEffectClass: 'danger', executionPlacement: 'account', placements: [],
    // A Session belongs to its Account. A detached run is deleted only by whoever it ran for; its Machine host checks that.
    changesAccount: (input: unknown) => !('runId' in readRecord(input)),
    executionPlacements: ['account', 'machine'],
    // The app delivers detached deletes as a native RPC after its own admission.
    // External invocations must enter the exact Machine before creating the Ask.
    executionPlacementForInput: (input, _caller, surface) =>
      'runId' in readRecord(input) && surface !== 'ui' && surface !== 'voice' ? 'machine' : 'account',
    bindings: { mcpToolName: 'session_delete', rpcMethod: SESSION_RPC_METHODS.SESSION_DELETE },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true },
    serverTransport: { method: 'DELETE', path: '/v1/sessions/:sessionId' },
    inputSchema: SessionDeleteInputSchema,
    outputSchema: SessionDeleteResultSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(SessionDeleteResultSchema, receipt => receipt.filesNotRemoved ? 'partly' : 'done'),
    inputHints: { description: 'Use sessionId for a session, or machineId and runId for stopped detached conversation history.', title: 'Delete a session', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
      { path: 'skipCleanup', title: 'Remove without cleanup', widget: 'boolean' },
      { path: 'machineId', title: 'Machine id', widget: 'text' },
      { path: 'runId', title: 'Detached conversation id', widget: 'text' },
    ] },
    cli: { commands: [{ path: ['session', 'delete'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.folder.set', approval: {result: 'none'},
    title: 'Assign Session folder',
    description: 'File sessions or a workflow in a folder. Use null to clear the assignment. Project folders accept sessions from their own Project.',
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_folder_set', voiceClientToolName: 'session_folder_set' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    serverTransport: { method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, sessionBatchOp: 'folder' },
    requesterAccountContentDemandForInput: input => {
      const request = readRecord(input);
      return 'sessionIds' in request && typeof request.folderId === 'string' ? 'own-account' : false;
    },
    inputSchema: lazyZodSchema(() => SessionSectionSetInputV1Schema),
    outputSchema: lazyZodSchema(() => SessionSectionSetResultV1Schema),
    sessionAllowedOutcome: sessionAllowedReceipt(SessionSectionSetResultV1Schema, receipt => 'results' in receipt
      ? projectSessionAllowedItems(receipt.results, item => item.ok && item.folderId !== item.previousFolderId ? 'done' : undefined)
      : receipt.folderId !== receipt.previousFolderId ? 'done' : undefined),
    inputHints: { description: 'Move sessions to a folder, or clear their folder assignment.', title: 'Assign session folder', fields: [
      { path: 'sessionIds', title: 'Session ids', prompt: 'Which sessions?', widget: 'text_list', listSeparator: 'comma', required: true },
      { path: 'folderId', title: 'Folder id, or null to clear', widget: 'text', required: true },
    ] },
    cli: { commands: [{ path: ['session', 'folder', 'set'], positionals: ['folderId'], variadicPositional: 'sessionIds', visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.tags.set', executionPlacement: 'account', approval: {result: 'none'},
    title: 'Assign Session tags',
    description: 'For each listed session, replace assignments with tagIds (an empty list clears them), or change only addTagIds and removeTagIds while preserving other assignments. Each session reports its own result.',
    safety: 'safe', sideEffectClass: 'external', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'session_tags_set', voiceClientToolName: 'session_tags_set' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    serverTransport: { method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, sessionBatchOp: 'tags' },
    inputSchema: lazyZodSchema(() => z.union([
      z.extend(SetSessionTagAssignmentsRequestSchema, { sessionIds: SessionOrganizationBatchSessionIdsV1Schema }),
      z.extend(PatchSessionTagAssignmentsRequestSchema, {
        sessionIds: SessionOrganizationBatchSessionIdsV1Schema,
        removeTagIds: z._default(PatchSessionTagAssignmentsRequestSchema.shape.removeTagIds, []),
      }),
      z.extend(PatchSessionTagAssignmentsRequestSchema, {
        sessionIds: SessionOrganizationBatchSessionIdsV1Schema,
        addTagIds: z._default(PatchSessionTagAssignmentsRequestSchema.shape.addTagIds, []),
      }),
    ])),
    outputSchema: SessionOrganizationBatchResponseV1Schema,
    sessionAllowedOutcome: projectSessionOrganizationHistory,
    inputHints: { description: 'Choose the tags on sessions.', title: 'Assign session tags', fields: [
      { path: 'sessionIds', title: 'Session ids', prompt: 'Which sessions?', widget: 'text_list', listSeparator: 'comma', required: true },
      { path: 'tagIds', title: 'Replacement tag ids', widget: 'textarea' },
      { path: 'addTagIds', title: 'Tag ids to add', widget: 'textarea' },
      { path: 'removeTagIds', title: 'Tag ids to remove', widget: 'textarea' },
    ] },
    cli: { commands: [{ path: ['session', 'tags', 'set'], variadicPositional: 'sessionIds', visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.space_membership.set', executionPlacement: 'client', approval: { result: 'none' },
    title: 'Change Space membership', description: 'Add, move, or remove explicit Space membership in the Session’s own Home and Account. Removing explicit membership may leave a saved-filter match.',
    safety: 'safe', sideEffectClass: 'external', placements: [],
    bindings: { mcpToolName: 'session_space_membership_set' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: SessionSpaceMembershipSetInputV1Schema, outputSchema: SessionSpaceMembershipSetResultV1Schema,
    inputHints: { title: 'Space membership', description: 'Choose the Space and its catalog Account.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'operation', title: 'Operation', widget: 'text', required: true },
      { path: 'spaceId', title: 'Space id', widget: 'text', required: true },
      { path: 'sourceSpaceId', title: 'Source Space id', widget: 'text' },
      { path: 'spaceSettingsTarget', title: 'Space catalog Home and Account', widget: 'textarea', required: true },
    ] },
    cli: { commands: [{ path: ['session', 'space-membership', 'set'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.unarchive', sessionAllowedOutcome: false, executionPlacement: 'session', agentMachineReach: 'outside', approval: {result: 'none'},
    sideEffectClass: 'write', changesAccount: false,
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    title: 'Unarchive Session',
    description: 'Unarchive the specified session.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_unarchive' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'Bring an archived session back to your list.',
      title: 'Unarchive a session',
      fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true }],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionTargetRequiredInputSchema,
    cli: SESSION_UNARCHIVE_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.targets.resolve', sideEffectClass: 'read', approval: { result: 'none' },
    title: 'Preview Session targets',
    description: 'Inspect the complete authorized target selection for a host or installed contributed Action without executing it. Final invocation prepares its own current selection.',
    safety: 'safe', executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'session_targets_resolve', voiceClientToolName: 'session_targets_resolve', rpcMethod: 'session.targets.resolve' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    inputSchema: SessionTargetsResolveInputV1Schema,
    outputSchema: SessionTargetPreviewV1Schema,
    examples: { voice: { argsExample: '{"target":{"selector":"workers"},"actionId":"session.message.send"}' } },
    inputHints: { description: 'Preview the authorized targets for a built-in or installed Action without running it.', title: 'Preview session targets', fields: [
      { path: 'target', title: 'Session target', widget: 'json', required: true },
      { path: 'actionId', title: 'Action', description: 'Host Action id or canonical contributed Action id (<pluginId>/actions/<localId>) from discovery.', widget: 'text', required: true },
    ] },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'targets', 'resolve'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_STATUS_GET_ACTION_ID_V1, toolExposure: { mcp: 'direct' }, returnsContent: 'none', executionPlacement: 'session', sideEffectClass: 'read', approval: {result: 'required'},
    originalExecution: { daemonIngressSurfaces: [] },
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    title: 'Get Session status',
    description: 'Get Session status and its content-free Connected selection. In Voice, omit sessionId to inspect the bound coding Session. For a child you just created, read session.latestTurnStatus and lastRuntimeIssue for its observed work outcome. Use sessionId:"self" to read your own selection for reuse in child starts. Set includeAcceptedWorkspace:true to obtain result.acceptedWorkspace.checkout, the exact accepted Machine or managed checkout address. Project Actions such as projects.inspect accept Machine addresses. If absent, the accepted checkout identity is unavailable. Optionally refresh live agent state or inspect current execution prerequisites.',
    prompting: { voiceHotPath: true },
    safety: 'safe',
    placements: [],
    bindings: { voiceClientToolName: 'session_status_get', mcpToolName: 'session_status_get' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}","live":true}' },
      voice: { argsExample: '{"sessionId":"session_123","readiness":true}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See whether a session is working, waiting or stopped.',
      title: 'Get session status',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'live', title: 'Live', widget: 'boolean' },
        { path: 'readiness', title: 'Inspect execution readiness', widget: 'boolean' },
      ],
    },
    outputSchema: lazyZodSchema(() => withSessionTargetFanoutResultV1(SessionStatusActionResultV1Schema)),
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }],
    inputSchema: SessionStatusGetInputSchema,
    surfaceBindings: { voice: {
      inputSchema: lazyZodSchema(() => z.partial(SessionStatusGetInputSchema, { sessionId: true })),
      toolDescription: 'Read Session status (what it is doing). Pass its exact sessionId or omit it for the bound Session. "self" gives Voice’s selection. Set live to refresh and readiness for prerequisites. Set includeAcceptedWorkspace:true for the exact accepted checkout address.',
    } },
    cli: SESSION_STATUS_GET_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_WORK_STATE_GET_ACTION_ID_V1, returnsContent: 'none', executionPlacement: 'session', sideEffectClass: 'read', approval: {result: 'required'},
    title: 'Get Session work state',
    description: 'Get the normalized current goal, task, and todo snapshot for a session.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_work_state_get' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See a session\'s goal, current task and to-dos.',
      title: 'Get session work state',
      fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true }],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionIdRequiredInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.goal.get', returnsContent: 'none', executionPlacement: 'session', sideEffectClass: 'read', approval: {result: 'required'},
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    title: 'Get Session goal',
    description: 'Get the current Session Goal, including its revision and pendingPersonConditionIds. '
      + 'Those IDs identify open conditions that still need the person’s yes for this revision.',
    safety: 'safe',
        placements: [],
    bindings: { mcpToolName: 'session_goal_get' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See the goal a session is working towards.',
      title: 'Get session goal',
      fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true }],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionTargetRequiredInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.goal.set', executionPlacement: 'session', approval: {result: 'none'},
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    sideEffectClass: 'write', changesAccount: goalChangesAccount,
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    title: 'Set Session goal',
    description: 'Save or update a Session Goal. Saving leaves an idle Session idle. Set resumeInactiveWithInitialGoal to true only when explicitly asked to start. '
      + 'For a qualitative condition answered by a Review, use proof "independent" and conditions[].source { kind: "review", round: { reviewId, roundOrdinal } }. '
      + 'Before changing a Goal’s conditions, read session.goal.get and use the Goal’s revision as expectedRevision (null for a Goal without a revision). '
      + 'Removing or replacing any pendingPersonConditionIds is a scope change. This includes emptying the list, replacing a condition under the same ID, '
      + 'or changing its proof away from "person". Keep the current conditions while awaiting approval, including if you intend to finish the Goal. '
      + GOAL_PERSON_APPROVAL_GUIDANCE,
    safety: 'safe',
        placements: [],
    bindings: { mcpToolName: 'session_goal_set', rpcMethod: SESSION_RPC_METHODS.SESSION_GOAL_SET },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}","objective":"Ship goal controls"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    inputHints: {
      description: 'Set the goal a session works towards.',
      title: 'Set session goal',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'objective', title: 'Objective', widget: 'textarea' },
        { path: 'status', title: 'Status', widget: 'select', options: SESSION_GOAL_STATUS_INPUT_OPTIONS },
        { path: 'tokenBudget', title: 'Token budget', widget: 'text' },
        { path: 'resumeInactiveWithInitialGoal', title: 'Resume inactive session with goal', widget: 'boolean' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionGoalSetInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_TASKS_SET_ACTION_ID_V1,
    toolExposure: { agent: 'direct', mcp: 'direct' },
    executionPlacement: 'session', approval: { result: 'none' },
    title: 'Set Session tasks',
    description: 'Replace the current Session’s Happier checklist with the complete ordered list. Pass an empty list to clear it.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, placements: [],
    bindings: { mcpToolName: 'session_tasks_set' },
    surfaces: { ui: false, voice: false, agent: true, mcp: true, cli: false, rpc: false },
    inputHints: { description: 'Replace the Session’s checklist with the supplied list, or clear it.', fields: [{ path: 'items', title: 'Tasks', widget: 'json', required: true }] },
    inputSchema: SessionTasksSetInputV1Schema,
    outputSchema: StrictJsonValueSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.goal.clear', executionPlacement: 'session', approval: {result: 'required'},
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    sideEffectClass: 'write', changesAccount: false,
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    title: 'Clear Session goal',
    description: 'Clear the Session Goal. First read session.goal.get. If pendingPersonConditionIds is nonempty, use the Goal’s revision as expectedRevision '
      + '(use null if the Goal has no revision). ' + GOAL_PERSON_APPROVAL_GUIDANCE,
    safety: 'safe',
        placements: [],
    bindings: { mcpToolName: 'session_goal_clear' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Remove a session\'s goal.',
      title: 'Clear session goal',
      fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true }],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionGoalClearInputSchema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SESSION_STATE_ACTION_SPECS: ReturnType<typeof createSessionStateActionSpecs> = lazyActionSpecArray(createSessionStateActionSpecs);



function createSessionModelUnarmActionSpecs() {
  return Object.freeze([
  {
    id: 'session.model.unarm', approval: {result: 'none'}, title: 'Cancel armed model switch',
    description: 'Restore the running Session’s applied route and model for the next message.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, requiredAuthority: 'account_automation', executionPlacement: 'session', placements: [],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'session_model_unarm' },
    inputSchema: lazyZodSchema(() => z.strictObject({ sessionId: z.string().check(z.minLength(1)) })),
    outputSchema: SessionModelTransitionResultV1Schema,
    inputHints: { description: 'Return to the Agent and model already applied to the running Session for the next message.', fields: [{ path: 'sessionId', title: 'Session id', widget: 'text', required: true }] },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'model', 'unarm'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SESSION_MODEL_UNARM_ACTION_SPECS: ReturnType<typeof createSessionModelUnarmActionSpecs> = lazyActionSpecArray(createSessionModelUnarmActionSpecs);

