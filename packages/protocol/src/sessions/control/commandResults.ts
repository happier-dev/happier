import { ApprovalProfileSessionAttentionDecisionV1Schema } from '../../actions/approvalProfiles.js';
import { SessionObservedControlsV1Schema } from '../metadata/sessionMetadataSchemasV1.js';
import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { ConnectedServiceBindingsV2Schema } from '../../connect/connectedServiceBindings.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionSummarySchema } from './listResult.js';
import { SessionAwarenessProjectionV1Schema } from '../awareness/projectionV1.js';
import { SessionReadinessV1Schema } from './sessionReadinessSchemaV1.js';
import { QualifiedProjectKeyV1Schema, SessionAcceptedWorkspaceV2Schema } from '../../workspaces/workspaceRefV1.js';
import { ProjectContextSourceResolutionV1Schema } from '../../projects/projectListProjectionV1.js';
import { AgentExecutionTargetV1Schema } from '../../agents/executionTargetV1.js';
import { TurnIdSchema } from '../idsV1.js';
import { SessionPermissionRequestIdV1Schema } from '../permissions/v1.js';
import { AgentSessionCompactionAvailabilityV1Schema } from './sessionCompactionAvailabilityV1.js';
import { SessionRollbackModesSchema } from '../rollback.js';
import { NativePermissionChoicesV1Schema, NativePermissionChoiceAvailabilityV1Schema, SessionQuestionRequestCreatedAtSchema } from '../permissions/respondRpcParamsV1.js';
import { SessionModelSelectionSchema } from '../../providers/selection/schemas.js';
import { SessionStopProcessFailureSchema, StopSessionIncompleteReasonSchema, type StopSessionResult } from '../../sessionStop.js';
import { ActionFailureCauseV1Schema } from '../../actions/actionExecutionResult.js';
import { SessionMetadataMutationFailureCodeV1Schema } from '../metadata/sessionMetadataSchemasV1.js';

/** Optional, opened request details consumed by a presentation of this exact occurrence. */
const SessionPendingRequestPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  requestCreatedAt: z.optional(SessionQuestionRequestCreatedAtSchema),
  content: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('permission'),
      title: z.string(),
      detail: z.nullable(z.string()),
      // The request asks to approve a plan; `detail` is then its text. Older computers leave it out.
      plan: z.optional(z.literal(true)),
    }),
    z.strictObject({
      kind: z.literal('question'),
      questions: z.array(z.strictObject({
        text: z.string(),
        choices: z.array(z.strictObject({ title: z.string(), reason: z.nullable(z.string()) })),
      })),
      singleChoiceAnswer: z.optional(z.strictObject({ key: z.string(), values: z.array(z.string()) })),
    }),
  ]),
}));

const SessionPendingRequestProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: SessionPermissionRequestIdV1Schema,
  turnId: z.optional(TurnIdSchema),
  kind: z.enum(['permission', 'user_action']),
  tool: z.string(),
  // Opened Session content, already redacted by the publishing owner; absent in older projections.
  arguments: z.optional(z.unknown()),
  nativeChoices: z.optional(NativePermissionChoicesV1Schema),
  nativeChoiceAvailability: z.optional(z.array(NativePermissionChoiceAvailabilityV1Schema)),
  permissionOwnerLabel: z.optional(z.string()),
  presentation: z.optional(SessionPendingRequestPresentationV1Schema),
}));

/** Select a pending request while status still has access to its creation time. */
export const SessionStatusPendingRequestSelectorV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: SessionPermissionRequestIdV1Schema,
  turnId: TurnIdSchema,
  requestCreatedAt: z.optional(SessionQuestionRequestCreatedAtSchema),
}));
export type SessionStatusPendingRequestSelectorV1 = z.infer<typeof SessionStatusPendingRequestSelectorV1Schema>;

/** A host can look up a question from an older card and read its occurrence for approval. */
export type SessionStatusPendingRequestLookup = Readonly<Omit<SessionStatusPendingRequestSelectorV1, 'turnId'>
  & Partial<Pick<SessionStatusPendingRequestSelectorV1, 'turnId'>>
  & { readQuestionCreatedAt?: true }>;

export const SessionStatusResultSchema = lazyZodSchema(() => z.looseObject({
  session: SessionSummarySchema,
  observedControls: z.optional(SessionObservedControlsV1Schema),
  compaction: z.optional(AgentSessionCompactionAvailabilityV1Schema),
  // What session.rollback can take back, as the opened Agent published it; omitted until it has.
  rollbackModes: z.optional(SessionRollbackModesSchema),
  acceptedWorkspace: z.optional(SessionAcceptedWorkspaceV2Schema),
  // The Project that checkout belongs to; omitted by older readers and whenever the checkout is.
  acceptedProject: z.optional(QualifiedProjectKeyV1Schema),
  projectContextSource: z.optional(ProjectContextSourceResolutionV1Schema),
  agentTarget: z.optional(AgentExecutionTargetV1Schema),
  // The model and connection its owner chose for that Agent, for reuse in the work it starts.
  modelSelection: z.optional(SessionModelSelectionSchema),
  // Content-free Session selection; omitted when its owner metadata cannot be opened.
  connectedServices: z.optional(ConnectedServiceBindingsV2Schema),
  readiness: z.optional(SessionReadinessV1Schema),
  awareness: z.optional(SessionAwarenessProjectionV1Schema),
  // Omitted by older readers; null means request content could not be opened.
  pendingRequests: z.nullish(z.array(SessionPendingRequestProjectionV1Schema)),
  // A content-capable reader inspected a Session that has never published AgentState.
  requestPresentationEmpty: z.optional(z.literal(true)),
  // The receiving Action host can run the presented choices directly for this caller.
  requestAnswerActionAvailable: z.optional(z.boolean()),
  agentState: z.nullish(z.looseObject({
    controlledByUser: z.optional(z.boolean()),
    pendingRequestsCount: z.number().check(z.int(), z.nonnegative()),
  })),
}));
export type SessionStatusResult = z.infer<typeof SessionStatusResultSchema>;

/** The existing status envelope, now with a typed optional diagnostic projection. */
export const SessionStatusActionResultV1Schema = lazyZodSchema(() => z.union([
  z.looseObject({
    ...SessionStatusResultSchema.shape,
    ok: z.optional(z.literal(true)),
    triggeringPendingRequest: z.optional(SessionPendingRequestProjectionV1Schema),
    triggeringQuestionDecision: z.optional(ApprovalProfileSessionAttentionDecisionV1Schema),
  }),
  z.strictObject({ ok: z.literal(false), code: z.string(), candidates: z.optional(z.array(z.string())) }),
]));
export type SessionStatusActionResultV1 = z.infer<typeof SessionStatusActionResultV1Schema>;
export const SessionStatusActionResultV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(SessionStatusActionResultV1Schema));

export const SessionWaitResultSchema = lazyZodSchema(() => z.looseObject({
  sessionId: z.string().check(z.minLength(1)),
  idle: z.literal(true),
  observedAt: z.number().check(z.int(), z.nonnegative()),
}));
export type SessionWaitResult = z.infer<typeof SessionWaitResultSchema>;

export const SessionStopCleanupIncompleteReasonSchema = lazyZodSchema(() => z.enum(([
  'terminal_control_serviceability_retirement_failed',
  'terminal_attachment_descriptor_retirement_failed',
] as const).map((value) => { if (!StopSessionIncompleteReasonSchema.options.includes(value)) throw new Error(`Key ${value} not found in enum`); return value; })));
export type SessionStopCleanupIncompleteReason = z.infer<typeof SessionStopCleanupIncompleteReasonSchema>;

const SessionStopPhysicalUnconfirmedReasonSchema = lazyZodSchema(() => z.union([
  z.enum(StopSessionIncompleteReasonSchema.options.filter((value): value is Exclude<(typeof StopSessionIncompleteReasonSchema.options)[number], 'terminal_control_serviceability_retirement_failed' | 'terminal_attachment_descriptor_retirement_failed'> => !([
    'terminal_control_serviceability_retirement_failed',
    'terminal_attachment_descriptor_retirement_failed',
  ] as readonly string[]).includes(value))),
  z.enum([
    'transport_ambiguous',
    'marker_fallback_failed',
    'local_session_not_found',
    'target_daemon_unavailable',
    'target_session_not_found',
    'daemon_stop_requested',
    'unexpected_error',
  ]),
]));

export const SessionStopOutcomeSchema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('status', [
  /**
   * No runtime existed to stop, and the canonical Session row was observed
   * INACTIVE. This is a confirmed stop, not an unknown one: "nothing is
   * running" is the postcondition a stop exists to establish, and the daemon
   * reporting `not_found` for a Session the server also reports inactive has
   * proved it rather than failed to determine it.
   *
   * It is deliberately its own status rather than a `physical_stop_unconfirmed`
   * reason, because every reason on that arm means "could not determine" and
   * consumers read the STATUS to decide whether liveness is settled.
   */
  z.strictObject({
    status: z.literal('already_stopped'),
    reason: z.literal('no_runtime_session_inactive'),
  }),
  z.strictObject({
    status: z.literal('stopped_projection_unconfirmed'),
    reason: z.literal('relay_inactive_not_observed'),
  }),
  z.strictObject({
    status: z.literal('stopped_cleanup_incomplete'),
    reason: SessionStopCleanupIncompleteReasonSchema,
  }),
  z.strictObject({
    status: z.literal('physical_stop_unconfirmed'),
    reason: SessionStopPhysicalUnconfirmedReasonSchema,
    processFailure: z.optional(SessionStopProcessFailureSchema),
  }),
])));
export type SessionStopOutcome = z.infer<typeof SessionStopOutcomeSchema>;

/** What a computer's answer to Stop means when it isn't `stopped`. `sessionInactive` is the Home's own record of the Session. */
export function projectSessionStopOutcomeV1(input: Readonly<{
  result: Exclude<StopSessionResult, { status: 'stopped' }>
    | Readonly<{ status: 'incomplete'; reason: 'transport_ambiguous' | 'marker_fallback_failed' | 'target_daemon_unavailable' }>;
  sessionInactive: boolean;
  notFoundReason: 'target_session_not_found' | 'local_session_not_found';
}>): SessionStopOutcome {
  const { result } = input;
  if (result.status === 'incomplete') {
    const cleanupReason = SessionStopCleanupIncompleteReasonSchema.safeParse(result.reason);
    return SessionStopOutcomeSchema.parse(cleanupReason.success
      ? { status: 'stopped_cleanup_incomplete', reason: cleanupReason.data }
      : { status: 'physical_stop_unconfirmed', reason: result.reason,
        ...('processFailure' in result && result.processFailure ? { processFailure: result.processFailure } : {}) });
  }
  // Nothing was found to stop. A Session the Home also records as inactive is stopped: there is nothing left to signal.
  if (result.status === 'not_found') return input.sessionInactive
    ? { status: 'already_stopped', reason: 'no_runtime_session_inactive' }
    : { status: 'physical_stop_unconfirmed', reason: input.notFoundReason };
  return { status: 'physical_stop_unconfirmed', reason: 'daemon_stop_requested' };
}

const SessionStopResultBaseSchema = lazyZodSchema(() => z.object({
  sessionId: z.string().check(z.minLength(1)),
  // Omitted on the unchanged successful-hold and resource-Stop paths.
  holdRecorded: z.optional(z.literal(false)),
  holdFailure: z.optional(SessionMetadataMutationFailureCodeV1Schema),
}));

export const SessionStopResultSchema = lazyZodSchema(() => z.discriminatedUnion('stopped', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(SessionStopResultBaseSchema, {
    stopped: z.literal(true),
  })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(z.extend(SessionStopResultBaseSchema, {
    stopped: z.literal(false),
    // cli-v0.2.0 and cli-v0.2.1 emitted `{ stopped: false }`; keep reading that
    // released shape while current writers add the structured reason.
    stopOutcome: z.optional(SessionStopOutcomeSchema),
    processFailure: z.optional(SessionStopProcessFailureSchema),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    effectAttempted: z.optional(z.boolean()),
  })),
]));
export type SessionStopResult = z.infer<typeof SessionStopResultSchema>;

/**
 * Does this stop result PROVE the Session has no running runtime?
 *
 * One question, one answer, one owner. Two results prove it and they prove it
 * the same way — the canonical Session row was observed inactive: `stopped:
 * true` observed it after signalling a runtime, `already_stopped` observed it
 * after finding none to signal. Every other outcome leaves liveness
 * undetermined, including `stopped_cleanup_incomplete`, which proves the host
 * was destroyed but never reads the row back.
 *
 * Consumers must not re-derive this from statuses or reason strings: the
 * reasons are a lossy diagnostic channel and the same string is emitted at
 * opposite depths.
 */
export function isSessionStopConfirmed(result: Readonly<{ stopped?: boolean; stopOutcome?: SessionStopOutcome }>): boolean {
  return result.stopped ? true : result.stopOutcome?.status === 'already_stopped';
}
