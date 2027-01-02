import { projectSessionOrganizationHistory } from '../../sessionOrganizationHistory.js';
import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { requirePluginBindingCaller } from '../pluginPermissions.js';
import type { ActionSurfaceBindingContext, PreNormalizedActionSpec } from '../definition.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { SessionTargetV1Schema, withSessionTargetFanoutResultV1 } from '../../sessionTargetV1.js';
import { PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1 } from '../../../messages/structured/planOutputV1.js';
import { SessionPlanOfferInputV1Schema, SessionPlanOfferOutputV1Schema, SessionPlanOfferToolInputV1Schema } from '../../../messages/structured/sessionPlanOfferV1.js';
import { SessionAnswerConsentOutcomeV1Schema, type SessionAnswerConsentOutcomeV1, SessionNeedsYouRaiseInputV1Schema, SessionNeedsYouRaiseOutputV1Schema, SessionQuestionHandoverMessageV1Schema } from '../../../sessions/permissions/questionV1.js';
import { PendingNativeAnswerLocalIdV1Schema } from '../../../sessions/pending/pendingRequestedActionV1.js';
import { z } from '../../../zodRuntimePolicy.js';
import { NativePermissionChoiceAnswerV1Schema, SessionPermissionRespondActionDecisionV1Schema, SessionPermissionRespondPayloadV1Schema, SessionQuestionHandoverChangeV1Schema, SessionQuestionRequestCreatedAtSchema, type SessionUserActionDispositionV1 } from '../../../sessions/permissions/respondRpcParamsV1.js';
import { SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID, SessionConnectedServiceAuthSwitchRoutingSchema, SessionConnectedServiceAuthSwitchSuccessSchema } from '../../../connect/sessionConnectedServiceAuthSwitch.js';
import { SESSION_PLAN_OFFER_ACTION_ID_V1, SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1 } from '../../actionIds.js';
import { SESSION_CONFIG_OPTION_IDS_SOURCE_ID, SESSION_CONFIG_OPTION_VALUES_SOURCE_ID, SessionConfigOptionRequestSchema, SessionConfigOptionWriteReceiptSchema } from '../../../sessions/control/sessionConfigOptionV1.js';
import { SessionPermissionRemoteGrantRevokeInputV1Schema, SessionPermissionRemoteGrantRevokeOutputV1Schema, SessionPermissionRemoteGrantsListInputV1Schema, SessionPermissionRemoteGrantsListOutputV1Schema, SessionPermissionRemotePendingListInputV1Schema, SessionPermissionRemotePendingListOutputV1Schema, SessionPermissionRemoteRespondInputV1Schema, SessionPermissionRemoteRespondOutputV1Schema, SessionUserActionRemoteAnswerInputV1Schema, SessionUserActionRemoteAnswerOutputV1Schema } from '../../../sessions/permissions/v1.js';
import { VoiceTrackedTargetsActionResultV1Schema } from '../../../sessions/follow/voiceTrackedTargetsCompatibilityV1.js';
import { VoiceTrackedSessionAddressV1Schema } from '../../../sessions/follow/voiceTrackedSessionAddressV1.js';
import { StructuredQuestionAnswerDetailsV1Schema, StructuredQuestionAnswersV1Schema } from '../../../tools/structuredQuestionAnswersV1.js';
import { SessionAttentionSetInputV1Schema, SessionAttentionSetResultV1Schema } from '../../../sessions/organization/attentionAction.js';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 } from '../../../sessions/organization/batch.js';
import { PluginJsonSchemaV2Schema, type PluginJsonSchemaV2 } from '../../../plugins/contributions/jsonSchema.js';
import { StrictJsonValueSchema } from '../../../json/strictJsonValue.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { workflowChangesAccount } from '../accountChangingInput.js';
import { NonBlankOpaqueIdentifierSchema } from '../../../strings/opaqueIdentifier.js';
import { resolveSessionDriveMachineRuntimeDemandV1 } from '../../executor/sessionScope.js';

function approvesSessionUserAction(input: unknown): boolean {
  return readRecord(input).decision === 'approve';
}


export const SessionPermissionRespondInputSchema = lazyZodSchema(() => z.looseObject({
  sessionId: z.optional(z.string().check(z.minLength(1))),
  decision: z.optional(SessionPermissionRespondActionDecisionV1Schema),
  requestId: z.optional(z.string().check(z.minLength(1))),
  // Optional only at the released action compatibility boundary. Current UI
  // producers stamp it and current host requests require an exact match.
  turnId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  requestCreatedAt: z.optional(SessionQuestionRequestCreatedAtSchema),
  reason: SessionPermissionRespondPayloadV1Schema.shape.reason,
  mode: SessionPermissionRespondPayloadV1Schema.shape.mode,
  allowedTools: SessionPermissionRespondPayloadV1Schema.shape.allowedTools,
  execPolicyAmendment: SessionPermissionRespondPayloadV1Schema.shape.execPolicyAmendment,
  updatedPermissions: SessionPermissionRespondPayloadV1Schema.shape.updatedPermissions,
  nativeChoice: z.optional(NativePermissionChoiceAnswerV1Schema),
}).check(z.refine((value) => value.decision !== undefined || value.nativeChoice !== undefined, 'A permission answer is required')));

const currentAnswerFields = ['values', 'freeText', 'note'] as const;
const nonblank = /\S/u;
const userActionAnswerReason = z.string().check(z.regex(nonblank), z.trim());
const userActionAnswerItemShape = () => ({
  question: z.string().check(z.regex(nonblank, { message: 'question must not be blank' })),
  values: z.optional(z.array(z.string())),
  freeText: z.optional(z.string()),
  note: z.optional(z.string()),
  // Compatibility for clients through the released 0.2.2 preview. Remove `answer`
  // after that preview leaves the supported mixed-version window.
  answer: z.optional(z.string().check(z.minLength(1))),
});
function validateUserActionAnswerItem(
  value: { answer?: string; values?: readonly string[]; freeText?: string; note?: string },
  ctx: z.core.$RefinementCtx,
): void {
  if (value.answer !== undefined && value.values !== undefined) {
    ctx.addIssue({ code: "custom", message: 'answer and values cannot both be provided' });
  }
  if (value.answer === undefined && currentAnswerFields.every((field) => value[field] === undefined)) {
    ctx.addIssue({ code: "custom", message: 'answer or values is required' });
  }
}
export const SessionUserActionAnswerItemSchema = lazyZodSchema(() =>
  z.strictObject(userActionAnswerItemShape()).check(z.superRefine(validateUserActionAnswerItem)));

export function validateSessionUserActionAnswer(
  value: Readonly<{
    decision?: 'approve' | 'reject' | 'request_changes';
    disposition?: SessionUserActionDispositionV1;
    answerConsentOutcome?: SessionAnswerConsentOutcomeV1;
    requestId?: string;
    handover?: unknown;
    handoverLocalId?: string;
    requestCreatedAt?: number;
    updatedPermissions?: unknown;
    reason?: string;
    answers?: readonly Readonly<{
      question: string;
      values?: readonly string[];
      answer?: string;
      freeText?: string;
      note?: string;
    }>[];
  }>,
  ctx: z.core.$RefinementCtx,
): void {
  if (value.answerConsentOutcome !== undefined) {
    if (value.requestId === undefined || value.requestCreatedAt === undefined) {
      ctx.addIssue({ code: 'custom', message: 'A consent outcome requires the exact question occurrence' });
    }
    if (value.decision !== undefined || value.answers !== undefined || value.updatedPermissions !== undefined
      || value.disposition !== undefined || value.handover !== undefined || value.handoverLocalId !== undefined || value.reason !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'A consent outcome is a complete answer' });
    }
    return;
  }
  if ((value.disposition === 'hand_over') !== (value.handover !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['handover'], message: 'handover belongs to hand_over' });
  }
  if (value.disposition !== undefined) {
    const given = value.disposition !== 'pass_up';
    if (value.disposition === 'later' && (value.requestId === undefined || value.handoverLocalId !== undefined || value.reason !== undefined)) {
      ctx.addIssue({ code: 'custom', message: 'Later requires the original question occurrence' });
    }
    if (given && value.requestCreatedAt === undefined) {
      ctx.addIssue({ code: 'custom', path: ['requestCreatedAt'], message: 'Name the question by its creation time' });
    }
    if (value.disposition === 'take_back' && value.handoverLocalId === undefined) {
      ctx.addIssue({ code: 'custom', path: ['handoverLocalId'], message: 'Name the message that gave the question away' });
    }
    if (value.decision !== undefined || value.answers !== undefined || value.updatedPermissions !== undefined || (!given && value.requestCreatedAt !== undefined)
      || ['allowedTools', 'execPolicyAmendment', 'mode', 'approved'].some(key => Object.prototype.hasOwnProperty.call(value, key))) {
      ctx.addIssue({ code: 'custom', message: `${value.disposition} cannot include an answer or permission decision` });
    }
    return;
  }
  const hasAnswers = Array.isArray(value.answers) && value.answers.length > 0;
  const structuredAnswers = Object.create(null) as Record<string, readonly string[]>;
  for (const [index, entry] of (value.answers ?? []).entries()) {
    if (Object.prototype.hasOwnProperty.call(structuredAnswers, entry.question)) {
      ctx.addIssue({
        code: "custom",
        message: 'duplicate question',
        path: ['answers', index, 'question'],
      });
      continue;
    }
    structuredAnswers[entry.question] = entry.values ?? (entry.answer === undefined ? [] : [entry.answer]);
  }
  if (hasAnswers && !StructuredQuestionAnswersV1Schema.safeParse(structuredAnswers).success) {
    ctx.addIssue({
      code: "custom",
      message: 'invalid structured answers',
      path: ['answers'],
    });
  }
  const details = Object.fromEntries((value.answers ?? []).flatMap(entry => (
    entry.freeText === undefined && entry.note === undefined ? [] : [[entry.question, {
      ...(entry.freeText === undefined ? {} : { freeText: entry.freeText }),
      ...(entry.note === undefined ? {} : { note: entry.note }),
    }]]
  )));
  if (!StructuredQuestionAnswerDetailsV1Schema.safeParse(details).success) {
    ctx.addIssue({ code: 'custom', message: 'invalid structured answer details', path: ['answers'] });
  }
  if (!hasAnswers && value.decision === undefined) {
    ctx.addIssue({
      code: "custom",
      message: 'decision or answers is required',
      path: ['decision'],
    });
  }
  if (value.decision === 'request_changes'
    && !(typeof value.reason === 'string' && value.reason.trim().length > 0)) {
    ctx.addIssue({
      code: "custom",
      message: 'reason is required when decision=request_changes',
      path: ['reason'],
    });
  }
}

/** The structured fields an affirmative question classifier hands to the answer Action. */
export function projectSessionQuestionAnswerResultFields(): Readonly<{ answers: PluginJsonSchemaV2; reason: PluginJsonSchemaV2 }> {
  const shape = userActionAnswerItemShape();
  const item = z.strictObject({ question: shape.question, values: shape.values, freeText: shape.freeText, note: shape.note });
  const { $schema: _itemDialect, ...itemSchema } = z.toJSONSchema(item, { target: 'draft-7', io: 'input' });
  const { $schema: _reasonDialect, ...reasonSchema } = z.toJSONSchema(userActionAnswerReason, { target: 'draft-7', io: 'input' });
  return {
    answers: PluginJsonSchemaV2Schema.parse({
      type: 'array',
      items: {
        ...itemSchema,
        anyOf: currentAnswerFields.map(field => ({ type: 'object', required: [field] })),
      },
    }),
    reason: PluginJsonSchemaV2Schema.parse(reasonSchema),
  };
}

export const SessionUserActionAnswerInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.optional(z.string().check(z.minLength(1))),
  requestId: z.optional(z.string().check(z.minLength(1))),
  decision: z.optional(z.enum(['approve', 'reject', 'request_changes'])),
  disposition: z.optional(z.enum(['pass_up', 'hand_over', 'take_back', 'later'] satisfies SessionUserActionDispositionV1[])),
  /** Only a present person gives a question away; the message itself is posted by the giver's client afterwards. */
  handover: z.optional(SessionQuestionHandoverChangeV1Schema),
  handoverLocalId: z.optional(SessionQuestionHandoverMessageV1Schema.shape.localId),
  reason: z.optional(userActionAnswerReason),
  answers: z.optional(z.array(SessionUserActionAnswerItemSchema).check(z.minLength(1))),
  answerConsentOutcome: z.optional(SessionAnswerConsentOutcomeV1Schema),
  updatedPermissions: z.optional(StrictJsonValueSchema),
  // Activity question taps stamp their notification turn, as for permission answers.
  turnId: SessionPermissionRespondInputSchema.shape.turnId,
  requestCreatedAt: z.optional(SessionQuestionRequestCreatedAtSchema),
}).check(z.superRefine(validateSessionUserActionAnswer)));

const SessionUserActionAnswerVoiceInputSchema = lazyZodSchema(() => {
  const shape = userActionAnswerItemShape();
  const item = z.strictObject({ ...shape, question: z.optional(shape.question) })
    .check(z.superRefine(validateUserActionAnswerItem));
  const { handover: _handover, answerConsentOutcome: _answerConsentOutcome, ...answerShape } = SessionUserActionAnswerInputSchema.shape;
  return z.strictObject({
    ...answerShape,
    disposition: z.optional(z.literal('pass_up')),
    answers: z.optional(z.array(item).check(z.minLength(1))),
  }).check(z.superRefine((value, ctx) => {
    if (value.answers && value.answers.length > 1 && value.answers.some(answer => answer.question === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'question is required with multiple answers', path: ['answers'] });
      return;
    }
    // The host binds an omitted label to the sole question of the selected request.
    // The placeholder lets the shared validator check the remaining answer fields before lookup.
    validateSessionUserActionAnswer({
      ...value,
      answers: value.answers?.map(answer => ({ ...answer, question: answer.question ?? '1' })),
    }, ctx);
  }));
});

const SessionUserActionAnswerVoiceToolInputSchema = lazyZodSchema(() => {
  const { answer: _legacy, ...shape } = userActionAnswerItemShape();
  const { requestCreatedAt: _createdAt, turnId: _turnId, handoverLocalId: _handoverLocalId, ...voiceShape } = SessionUserActionAnswerVoiceInputSchema.shape;
  const item = z.strictObject({ ...shape, question: z.optional(shape.question) });
  return z.strictObject({
    ...voiceShape,
    answers: z.optional(z.array(item).check(z.minLength(1))),
  });
});

export const SessionUserActionAnswerPluginInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.optional(SessionTargetV1Schema),
  requestId: z.string().check(z.minLength(1)),
  decision: z.optional(z.enum(['approve', 'reject', 'request_changes'])),
  disposition: z.optional(z.literal('pass_up')),
  reason: z.optional(userActionAnswerReason),
  answers: z.optional(z.array(SessionUserActionAnswerItemSchema).check(z.minLength(1))),
  requestCreatedAt: SessionUserActionAnswerInputSchema.shape.requestCreatedAt,
}).check(z.superRefine(validateSessionUserActionAnswer)));

export const SessionInteractionResponseSuccessSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  pendingAnswerLocalId: z.optional(PendingNativeAnswerLocalIdV1Schema),
}));

export const SessionModeSetInputSchema = lazyZodSchema(() => z.looseObject({
  sessionId: z.optional(z.string().check(z.minLength(1))),
  modeId: z.string(),
}));

const SessionModeSetActionInputSchema = lazyZodSchema(() => z.extend(
  SessionModeSetInputSchema, { sessionId: z.optional(SessionTargetV1Schema) },
));

export const SessionControlSwitchInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  to: z.enum(['remote', 'local']),
}));
export const SessionControlSwitchOutputSchema = lazyZodSchema(() => z.strictObject({ switched: z.literal(true) }));

export const SessionConfigOptionSetInputSchema = lazyZodSchema(() =>
  z.extend(SessionConfigOptionRequestSchema, { sessionId: z.optional(SessionConfigOptionRequestSchema.shape.sessionId) }));

export const SessionConnectedServicesAuthSetInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.string().check(z.trim(), z.minLength(1)),
  serverId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
  routing: SessionConnectedServiceAuthSwitchRoutingSchema,
}));

export const SessionPrimaryTargetInputSchema = lazyZodSchema(() => z.union([
  VoiceTrackedSessionAddressV1Schema,
  z.strictObject({ sessionId: z.null() }),
]));

// Uncapped like the canonical Account Voice replace API it forwards to: a
// complete exact-Home replacement must reach the Follow owner and settle.
export const SessionTrackedTargetsInputSchema = lazyZodSchema(() => z.union([
  z.strictObject({
    sessionAddresses: z.array(VoiceTrackedSessionAddressV1Schema),
  }),
  // Released 0.2 clients sent Home-local ids. Keep this as an input-only
  // compatibility arm; the executing client must qualify them before mutation.
  z.strictObject({
    sessionIds: z.array(z.string().check(z.trim(), z.minLength(1))),
  }),
]));

export function bindPluginSessionInteractionInput(
  value: unknown,
  context: ActionSurfaceBindingContext,
): unknown {
  requirePluginBindingCaller(context);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('plugin_session_interaction_input_invalid');
  }
  if ('sessionId' in value && value.sessionId !== undefined) return value;
  const sessionId = typeof context.defaultSessionId === 'string'
    ? context.defaultSessionId.trim()
    : '';
  if (!sessionId) throw new Error('plugin_current_session_required');
  return { ...value, sessionId };
}

export function projectPluginSessionInteractionResponse(value: unknown): unknown {
  if (value === undefined || value === null) return { ok: true };
  const parsed = SessionInteractionResponseSuccessSchema.safeParse(value);
  if (!parsed.success) throw new Error('plugin_session_interaction_result_invalid');
  return parsed.data;
}

function createSessionInteractionActionSpecs() {
  return Object.freeze([
  {
    id: 'session.permission.respond', executionPlacement: 'session', approvalPolicy: { agentDefault: 'authority', requiredSurfaces: ['mcp', 'plugin'] }, approval: {result: 'optional',flow: 'deferred'},
    approvalPresentation: { technicalInputPaths: ['requestId', 'requestCreatedAt', 'turnId'] },
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    prompting: { voiceHotPath: true, voiceToolSchema: 'inline' },
    title: 'Answer the permission request',
    sideEffectClass: 'write', changesAccount: false,
    description: 'Approve or deny an active permission request in a session.',
    safety: 'safe',
    safetyForInput: (input: unknown) => {
      const answer = input as { decision?: unknown; nativeChoice?: unknown } | null;
      // Opaque native choices are resolved by the Session, not by the caller.
      if (answer?.nativeChoice) return 'danger';
      return answer?.decision === 'deny' || answer?.decision === 'denied' || answer?.decision === 'abort' ? 'safe' : 'danger';
    },
    placements: [],
    bindings: { voiceClientToolName: 'session_permission_respond', rpcMethod: 'session.permission.respond' },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    inputHints: {
      description: 'Allow or deny something a session\'s agent asked to do.',
      title: 'Answer the permission request',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        {
          path: 'decision',
          title: 'Decision',
          widget: 'select',
          options: [
            { value: 'allow', label: 'Allow' },
            { value: 'deny', label: 'Deny' },
          ],
        },
        { path: 'requestId', title: 'Request id', prompt: 'Which request?', widget: 'text' },
        { path: 'turnId', title: 'Turn id', prompt: 'Which turn?', widget: 'text' },
        { path: 'nativeChoice', title: 'Offered native choice (JSON)', prompt: 'One of the agent’s own answers', widget: 'json' },
      ],
    },
    outputSchema: SessionInteractionResponseSuccessSchema,
    inputSchema: SessionPermissionRespondInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.approval_reviewer.set', executionPlacement: 'session', approval: {result: 'none'},
    title: 'Set Session approval reviewer',
    description: 'Enable or disable request-only background approval review for this session, or use null to follow the Account default.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: true,
    // On, or following an Account default that may be on, lets a reviewer answer instead of the person. Off only tightens.
    permissionChangingForInput: (input: unknown) => {
      const { enabled } = readRecord(input);
      return enabled === true || enabled === null;
    },
    requiredAuthority: 'present_user',
    placements: [],
    surfaces: { ui: true, cli: true, agent: false, mcp: false, voice: false, rpc: false },
    inputHints: { description: 'Let a reviewer agent look at a session\'s requests before they reach you.', title: 'Set session approval reviewer', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'enabled', title: 'Enabled, or null to follow the Account default', widget: 'json', required: true },
    ] },
    inputSchema: lazyZodSchema(() => z.strictObject({ sessionId: z.string().check(z.trim(), z.minLength(1)), enabled: z.nullable(z.boolean()) })),
    outputSchema: lazyZodSchema(() => z.strictObject({ updated: z.literal(true) })),
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.attention.set', approval: {result: 'none'},
    title: 'Settle or snooze a Session',
    description: 'Write the caller\u2019s own Inbox attention standing for one or more sessions: settle them (standing false), keep them standing, or snooze them until a time (remindAt). Each session reports its own result. Settle pairs with session.read_state.set. Agent calls use the normal Action approval policy.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: true,
    requiredAuthority: 'account_automation',
    executionPlacement: 'account',
    placements: [],
    surfaces: { ui: true, cli: true, voice: true, agent: true, mcp: true, rpc: false },
    bindings: { mcpToolName: 'session_attention_set', voiceClientToolName: 'session_attention_set' },
    examples: {
      voice: { argsExample: '{"sessionIds":["{{sessionId}}"],"standing":false}' },
    },
    inputHints: {
      description: 'Mark this Session’s attention item as settled or snooze it.',
      title: 'Settle or snooze a session',
      fields: [
        { path: 'sessionIds', title: 'Session ids', prompt: 'Which sessions?', widget: 'text_list', listSeparator: 'comma', required: true },
        { path: 'standing', title: 'Keep in Needs you', widget: 'boolean' },
        { path: 'remindAt', title: 'Snooze until (epoch ms)', widget: 'integer' },
      ],
    },
    inputSchema: SessionAttentionSetInputV1Schema,
    outputSchema: SessionAttentionSetResultV1Schema,
    sessionAllowedOutcome: projectSessionOrganizationHistory,
    serverTransport: { method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, sessionBatchOp: 'attentionStanding' },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.permission.remote.pending.list', returnsContent: 'none', executionPlacement: 'session', approval: {result: 'none'},
    title: 'List remotely mediated permission requests',
    sideEffectClass: 'read',
    description: 'List the caller mediator’s current permission requests for one exact source authority.',
    safety: 'safe',
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    bindings: { rpcMethod: 'session.permission.remote.pending.list' },
    placements: [],
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: true,
    },
    inputHints: {
      description: 'See requests from a session that are waiting for someone else\'s answer.',
      title: 'List remotely mediated permission requests',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'sourceRef', title: 'Source reference', widget: 'text', required: true },
        { path: 'sourceRevisionOrEpoch', title: 'Source revision', widget: 'text', required: true },
        { path: 'cursor', title: 'Continuation cursor', widget: 'text' },
      ],
    },
    outputSchema: SessionPermissionRemotePendingListOutputV1Schema,
    inputSchema: SessionPermissionRemotePendingListInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.permission.remote.respond', executionPlacement: 'session', approval: {result: 'none'},
    title: 'Respond to a remotely mediated permission request',
    sideEffectClass: 'write', changesAccount: false,
    description: 'Submit an attributed external-human decision for one current permission request.',
    safety: 'safe',
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    bindings: { rpcMethod: 'session.permission.remote.respond' },
    placements: [],
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: true,
    },
    inputHints: {
      description: 'Answer a session\'s request on someone else\'s behalf.',
      title: 'Respond to a remotely mediated permission request',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'turnId', title: 'Turn id', widget: 'text', required: true },
        { path: 'requestId', title: 'Request id', widget: 'text', required: true },
        { path: 'sourceRef', title: 'Source reference', widget: 'text', required: true },
        { path: 'sourceRevisionOrEpoch', title: 'Source revision', widget: 'text', required: true },
        { path: 'idempotencyKey', title: 'Idempotency key', widget: 'text', required: true },
        { path: 'actor.namespace', title: 'External principal namespace', widget: 'text', required: true },
        { path: 'actor.principalId', title: 'External principal id', widget: 'text', required: true },
        {
          path: 'decision',
          title: 'Decision',
          widget: 'select',
          required: true,
          options: [
            { value: 'allow', label: 'Allow' },
            { value: 'deny', label: 'Deny' },
          ],
        },
        {
          path: 'scope',
          title: 'Scope',
          widget: 'select',
          required: true,
          options: [
            { value: 'request', label: 'This request' },
            { value: 'session', label: 'This session' },
          ],
        },
      ],
    },
    outputSchema: SessionPermissionRemoteRespondOutputV1Schema,
    inputSchema: SessionPermissionRemoteRespondInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.user_action.remote.answer', executionPlacement: 'session', approval: {result: 'none'},
    title: 'Answer a remotely mediated user-action request',
    sideEffectClass: 'write', changesAccount: false,
    description: 'Submit bounded indexed answers for one current source-bound AskUserQuestion request.',
    safety: 'safe',
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    bindings: { rpcMethod: 'session.user_action.remote.answer' },
    placements: [],
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: true,
    },
    inputHints: {
      description: 'Answer a session\'s question on someone else\'s behalf.',
      title: 'Answer a remotely mediated user-action request',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'turnId', title: 'Turn id', widget: 'text', required: true },
        { path: 'requestId', title: 'Request id', widget: 'text', required: true },
        { path: 'sourceRef', title: 'Source reference', widget: 'text', required: true },
        { path: 'sourceRevisionOrEpoch', title: 'Source revision', widget: 'text', required: true },
        { path: 'answers', title: 'Indexed answers', widget: 'json', required: true },
      ],
    },
    outputSchema: SessionUserActionRemoteAnswerOutputV1Schema,
    inputSchema: SessionUserActionRemoteAnswerInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.permission.remote.grants.list', executionPlacement: 'session', approval: {result: 'none'},
    title: 'List remotely mediated permission grants',
    sideEffectClass: 'read',
    description: 'List source-scoped remote permission grants visible to the authenticated caller.',
    safety: 'safe',
    placements: [],
    bindings: { rpcMethod: 'session.permission.remote.grants.list', mcpToolName: 'session_permission_remote_grants_list' },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    inputHints: {
      description: 'See what has been allowed for a session on someone else\'s behalf.',
      title: 'List remotely mediated permission grants',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'limit', title: 'Maximum grants', widget: 'text' },
        { path: 'cursor', title: 'Continuation cursor', widget: 'text' },
      ],
    },
    outputSchema: SessionPermissionRemoteGrantsListOutputV1Schema,
    inputSchema: SessionPermissionRemoteGrantsListInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.permission.remote.grants.revoke', executionPlacement: 'session', approval: {result: 'none'},
    title: 'Revoke a remotely mediated permission grant',
    sideEffectClass: 'write', changesAccount: false,
    description: 'Revoke one source-scoped remote permission grant.',
    safety: 'safe',
    placements: [],
    bindings: { rpcMethod: 'session.permission.remote.grants.revoke', mcpToolName: 'session_permission_remote_grants_revoke' },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    inputHints: {
      description: 'Take back something allowed for a session on someone else\'s behalf.',
      title: 'Revoke a remotely mediated permission grant',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'turnId', title: 'Turn id', widget: 'text', required: true },
        { path: 'requestId', title: 'Request id', widget: 'text', required: true },
        { path: 'grantId', title: 'Grant id', widget: 'text', required: true },
      ],
    },
    outputSchema: SessionPermissionRemoteGrantRevokeOutputV1Schema,
    inputSchema: SessionPermissionRemoteGrantRevokeInputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_PLAN_OFFER_ACTION_ID_V1, approval: { result: 'none' },
    title: 'Offer a plan',
    description: 'Show or update the plan in your own Session. Use wait when the person or setting asks you to wait. Use continue for very large work when you can go ahead with parts that are right either way. For a step with smaller planned parts, list their names in plan.tasks[].parts. List parts already begun separately, with their titles and the plan Task IDs where applicable. Set plan.trackerDestination to the configured tracker address only if the person asked to track the job there. Publishing creates no Tasks.' +
      ` If pieces share steps, include one complete unsaved Workflow in plan.sharedWorkflow. Leave it out otherwise. For steps shared by the remaining pieces, put those steps in a top-level items loop over the ${PLAN_SHARED_WORKFLOW_PIECES_INPUT_V1} JSON input. Default it to objects with each piece's plan Task id and title, for example { "id": "repair", "title": "Repair" }. Use onlyWhen on the shared block to compare the current item's id for a subset. When the plan saves Tasks, the run's pieces can also carry task.taskId for the saved Task. Start on the card runs this Workflow, so describe the remaining work it performs there.`,
    sideEffectClass: 'write', changesAccount: (input: unknown) => workflowChangesAccount(readRecord(readRecord(input).plan).sharedWorkflow),
    executionPlacement: 'session', agentMachineReach: 'outside',
    safety: 'safe', placements: [],
    toolExposure: { agent: 'direct', mcp: 'direct' },
    bindings: { mcpToolName: 'session_plan_offer', rpcMethod: SESSION_PLAN_OFFER_ACTION_ID_V1 },
    surfaces: { ui: false, voice: false, agent: true, mcp: false, cli: false, rpc: false },
    inputHints: { fields: [
      { path: 'mode', title: 'Mode', widget: 'select', options: [{ value: 'wait', label: 'Wait' }, { value: 'continue', label: 'Continue' }] },
      { path: 'plan', title: 'Plan', widget: 'json' },
      { path: 'begunParts', title: 'Begun parts', widget: 'json' },
    ] },
    inputSchema: SessionPlanOfferInputV1Schema,
    surfaceBindings: { agent: {
      inputSchema: SessionPlanOfferInputV1Schema,
      toolInputSchema: SessionPlanOfferToolInputV1Schema,
      toolDescription: `Offer or update this Session's plan. Use wait when asked to wait and continue for independent work on large plans. blockedBy lists prerequisite step IDs. When pieces share steps, parts have already begun, a step has smaller parts, the person asked to track the job, or you name a specific Agent, first read those fields with action_spec_get, id ${SESSION_PLAN_OFFER_ACTION_ID_V1}.`,
    } },
    outputSchema: SessionPlanOfferOutputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.needs_you.raise', approval: { result: 'optional', flow: 'deferred' },
    title: 'Ask the user',
    description: 'Ask one structured question request in the current session, or withdraw a request you raised. For continue mode, give a few words that finish “Continuing with …”, for example “server totals”. Publish visual evidence first and include its saved body version. Keep text for every option. A page may propose an answer for the person to send. To ask for a key, token or password, set projectSecret and ask from a Session in the Project where the work will run; never ask anybody to write a value into the chat or an answer.',
    sideEffectClass: 'write', changesAccount: false,
    executionPlacement: 'session', agentMachineReach: 'outside',
    safety: 'safe',
    placements: [],
    toolExposure: { agent: 'direct', mcp: 'direct' },
    bindings: { voiceClientToolName: 'raiseNeedsYou', mcpToolName: 'session_needs_you_raise', rpcMethod: 'session.needs_you.raise' },
    surfaces: { ui: false, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    inputHints: { description: 'Raise a question in the current Session or withdraw a question you raised. For continue mode, give a few words that finish “Continuing with …”, for example “server totals”.', fields: [
      { path: 'sessionId', title: 'Session', widget: 'text' },
      { path: 'mode', title: 'Wait or continue', widget: 'select', options: [
        { value: 'wait', label: 'Wait' }, { value: 'continue', label: 'Continue' },
      ] },
      { path: 'type', title: 'Question type', widget: 'select', options: [
        { value: 'decision', label: 'Decision' }, { value: 'blocked', label: 'Blocked' },
      ] },
      { path: 'title', title: 'Title', widget: 'text' },
      { path: 'questions', title: 'Questions', widget: 'json', description: 'A question needs an answer unless you set required: false. Set picture on a choice or question, or page on a question. Use { artifactId, bodyVersion, description } with the revision.bodyVersion returned by artifact.publish_from_file. Keep the one-line description, prompt and choice labels.' },
      { path: 'assumption', title: 'Continue-mode assumption', widget: 'text', prompt: 'A few words that finish “Continuing with …”, for example “server totals”.' },
      { path: 'task', title: 'Task', widget: 'json', description: 'The Task the question is about: { taskId, ownerAccountId }. Leave ownerAccountId out for a Task of the Account this Session works for.' },
      { path: 'projectSecret', title: 'Key for the Project', widget: 'json', description: 'One choice where the person adds the secret this Project asks for by name: { name, choiceId }. Use exactly one singleChoice question with at least two choices, without allowCustom, allowNote, isSecret or questionKind. Name what the key is for in that choice’s label and what needs it in its description. Declare the name first with projects.setup.set and intent {"kind":"addVariableNames","names":[name]}, which the person confirms and which reports names that are already there; a key for an undeclared name reaches nobody. Sessions started later get the key, this one doesn’t. An answer is no proof that the key was added or works.' },
      { path: 'recommendation', title: 'Recommendation', widget: 'text' },
      { path: 'reason', title: 'Reason', widget: 'text' },
      { path: 'lasting', title: 'Lasting decision', widget: 'boolean' },
      { path: 'requestId', title: 'Request to withdraw', widget: 'text' },
      { path: 'withdraw', title: 'Withdrawal reason', widget: 'text' },
    ] },
    inputSchema: SessionNeedsYouRaiseInputV1Schema,
    outputSchema: SessionNeedsYouRaiseOutputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.user_action.answer', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    approvalPresentation: { technicalInputPaths: ['requestId', 'requestCreatedAt', 'turnId'] },
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    title: 'Answer the question',
    sideEffectClass: 'write', changesAccount: false,
    description: 'Approve, reject, request changes, or provide structured answers for an active user-action request. Target the Session that owns the request; a forwarded or passed-up question stays on its original asking Session, not the current handler Session.',
    safety: 'safe',
    safetyForInput: (input) => approvesSessionUserAction(input) ? 'danger' : 'safe',
    approvalPolicy: { ownWorkflowStepDirect: (input) => !approvesSessionUserAction(input) },
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true, voiceToolSchema: 'inline' },
    bindings: { voiceClientToolName: 'answerUserActionRequest', mcpToolName: 'session_user_action_answer', rpcMethod: 'session.user_action.answer' },
    examples: {
      voice: {
        argsExample:
          '{"sessionId":"{{sessionId}}","answers":[{"question":"Continue?","values":["Yes"]}]}',
      },
    },
    surfaceBindings: {
      voice: {
        inputSchema: SessionUserActionAnswerVoiceInputSchema,
        toolInputSchema: SessionUserActionAnswerVoiceToolInputSchema,
        toolDescription: 'Respond on the original asking Session. For a question, use answers with values for choices or freeText for written input and omit decision. For a review, use decision.',
      },
      plugin: {
        inputSchema: SessionUserActionAnswerPluginInputSchema,
        bindInput: bindPluginSessionInteractionInput,
        projectOutput: projectPluginSessionInteractionResponse,
      },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
      },
    inputHints: {
      description: 'Answer a question or review a request from the request-owning Session\'s agent. For a forwarded or passed-up question, use the original asking Session id supplied with the form.',
      title: 'Answer the question',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        { path: 'requestId', title: 'Request id', prompt: 'Which question?', widget: 'text' },
        { path: 'requestCreatedAt', title: 'Asked at', prompt: 'When was it asked?', widget: 'number',
          description: 'Use the displayed pending question’s creation time in milliseconds to answer or dismiss that occurrence.' },
        {
          path: 'decision',
          title: 'Decision',
          description: 'Use approve or reject for general user actions, or request_changes when you need the coding assistant to revise something first.',
          widget: 'select',
          options: [
            { value: 'approve', label: 'Approve' },
            { value: 'reject', label: 'Reject' },
            { value: 'request_changes', label: 'Request changes' },
          ],
        },
        {
          path: 'reason',
          title: 'Reason',
          description: 'Required when requesting changes. Optional extra context for a rejection.',
          widget: 'textarea',
        },
        {
          path: 'answers',
          title: 'Answers',
          description: 'Structured answers for question-style user-action requests such as AskUserQuestion.',
          widget: 'json',
        },
        { path: 'turnId', title: 'Turn id', prompt: 'Which turn?', widget: 'text' },
        { path: 'disposition', title: 'Instead of answering', prompt: 'Instead of answering', widget: 'select', options: [{ value: 'pass_up', label: 'Pass the question on' }] },
      ],
    },
    outputSchema: SessionInteractionResponseSuccessSchema,
    inputSchema: SessionUserActionAnswerInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.control.switch', approval: { result: 'optional', flow: 'deferred' },
    sessionAllowedOutcome: false,
    title: 'Switch Session control',
    description: 'Switch between local terminal and remote control through the active Session terminal owner.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: false,
    executionPlacement: 'session',
    placements: [],
    bindings: { mcpToolName: 'session_control_switch', rpcMethod: 'switch' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true },
    inputHints: { description: 'Hand control of the selected Session to the chosen controller.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text' },
      { path: 'to', title: 'Control', widget: 'select', required: true, options: [
        { value: 'remote', label: 'Remote' }, { value: 'local', label: 'Local terminal' },
      ] },
    ] },
    inputSchema: SessionControlSwitchInputSchema,
    outputSchema: SessionControlSwitchOutputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.mode.set', sessionAllowedOutcome: false, executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    title: 'Set Session mode',
    sideEffectClass: 'write', changesAccount: true,
    description: 'Request a new ACP session mode for the current session when the active provider supports session modes.',
    safety: 'safe',
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true },
    surfaceBindings: { voice: {
      inputSchema: SessionModeSetActionInputSchema,
      toolDescription: 'Switch the Session’s mode. Pass modeId and the exact sessionId as a string for a named Session; omit sessionId for the bound one.',
    } },
    bindings: { voiceClientToolName: 'setSessionMode', mcpToolName: 'session_mode_set' },
    examples: {
      voice: { argsExample: '{"sessionId":"{{sessionId}}","modeId":"plan"}' },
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
      description: 'Switch a session\'s agent to another mode, such as planning.',
      title: 'Set session mode',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', description: 'Optional when the active target session is already correct.', widget: 'text' },
        {
          path: 'modeId',
          title: 'Mode id',
          description: 'Use an empty string to clear the override. Use "default" to select a mode with that id when the Agent offers it.',
          widget: 'select',
          required: true,
          optionsSourceId: 'session.modes.available',
        },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionModeSetActionInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, approval: {result: 'optional',flow: 'deferred'},
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    executionPlacement: 'session',
    title: 'Set Session configuration option',
    sideEffectClass: 'write', changesAccount: false,
    description: 'Set one provider-owned configuration option for the current session. Pass null as valueId to withdraw its override, including when the option is no longer available.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_config_option_set' },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Change a provider setting for this Session or clear its current override.',
      title: 'Set session configuration option',
      fields: [
        { path: 'sessionId', title: 'Session id', widget: 'text' },
        { path: 'configId', title: 'Configuration id', widget: 'text', required: true, optionsSourceId: SESSION_CONFIG_OPTION_IDS_SOURCE_ID },
        { path: 'valueId', title: 'Value id', widget: 'text', required: true, optionsSourceId: SESSION_CONFIG_OPTION_VALUES_SOURCE_ID },
      ],
    },
    outputSchema: lazyZodSchema(() => withSessionTargetFanoutResultV1(SessionConfigOptionWriteReceiptSchema)),
    inputSchema: lazyZodSchema(() => z.extend(SessionConfigOptionSetInputSchema, { sessionId: z.optional(SessionTargetV1Schema) })),
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, approval: {result: 'optional',flow: 'deferred'},
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    executionPlacement: 'session',
    approvalPolicy: { uiConfirmation: 'direct' },
    title: 'Set Session connected-account routing',
    sideEffectClass: 'write', changesAccount: true,
    description: 'Apply a confirmed connected-account routing selection to the current session.',
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'session_connected_services_auth_set' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Apply the reviewed connected account for this Session’s requests.', title: 'Set session connected-account routing', fields: [
      { path: 'routing', title: 'Connected-account routing', widget: 'json', optionsSourceId: SESSION_CONNECTED_SERVICE_AUTH_OPTIONS_SOURCE_ID },
    ] },
    outputSchema: lazyZodSchema(() => withSessionTargetFanoutResultV1(SessionConnectedServiceAuthSwitchSuccessSchema)),
    inputSchema: lazyZodSchema(() => z.extend(SessionConnectedServicesAuthSetInputSchema, { sessionId: SessionTargetV1Schema })),
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1, executionPlacement: 'client', approval: {result: 'optional',flow: 'deferred'},
    title: 'Set primary action Session',
    sideEffectClass: 'write',
    description: 'Set which session the voice assistant should target by default.',
    safety: 'safe',
    placements: ['voice_panel'],
    prompting: { voiceHotPath: true },
    bindings: { voiceClientToolName: 'setPrimaryActionSession', mcpToolName: 'session_target_primary_set' },
    examples: {
      voice: { argsExample: '{"serverId":"{{serverId}}","sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: false,
      mcp: true,
      cli: false,
      rpc: false,
      },
    inputHints: {
      description: 'Choose the session Voice talks to by default.',
      title: 'Set primary action session',
      fields: [
        { path: 'serverId', title: 'Home id', widget: 'text' },
        { path: 'sessionId', title: 'Session id (or null)', prompt: 'Which session?', widget: 'text' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionPrimaryTargetInputSchema,
    surfaceBindings: {
      voice: {
        inputSchema: SessionPrimaryTargetInputSchema,
        toolInputSchema: lazyZodSchema(() => z.strictObject({
          sessionId: z.nullable(VoiceTrackedSessionAddressV1Schema.shape.sessionId),
          serverId: z.optional(VoiceTrackedSessionAddressV1Schema.shape.serverId),
        })),
        toolDescription: 'Set the default Session with sessionId and serverId. Clear it with {"sessionId":null} alone.',
      },
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.target.tracked.set', executionPlacement: 'client', approval: {result: 'optional',flow: 'deferred'},
    title: 'Set Include in Voice Sessions',
    sideEffectClass: 'write',
    description: 'Set which sessions are included in Voice through Account Follow.',
    safety: 'safe',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'setTrackedSessions', mcpToolName: 'session_target_tracked_set' },
    examples: {
      voice: { argsExample: '{"sessionAddresses":[{"serverId":"{{serverId}}","sessionId":"{{sessionId}}"}]}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: false,
      mcp: true,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'Choose which sessions Voice keeps you up to date on.',
      title: 'Set Include in Voice sessions',
      fields: [{ path: 'sessionIds', title: 'Session ids', widget: 'text_list', required: true, listSeparator: 'comma' }],
    },
    outputSchema: VoiceTrackedTargetsActionResultV1Schema,
    inputSchema: SessionTrackedTargetsInputSchema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SESSION_INTERACTION_ACTION_SPECS: ReturnType<typeof createSessionInteractionActionSpecs> = lazyActionSpecArray(createSessionInteractionActionSpecs);

