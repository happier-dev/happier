import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AcpConfigOptionOverridesV1Schema } from './metadata/metadataOverridesV1.js';
import { isSessionAgentTransitionDividerLocalId } from './agentTransitionDivider.js';
import { PendingLocalIdSchema } from './pending/pendingLocalId.js';
import { SessionUserMessageSendRequestSchema } from './userMessageRpc.js';
import { AgentIdV1Schema } from '../agents/agentIdV1.js';
import { SessionSpawnLaunchErrorV1Schema } from './creation/sessionSpawnLaunchErrorV1.js';
import { SessionModelRefSchema } from '../providers/selection/v2.js';
import { ConnectedServiceBindingsV2Schema } from '../connect/connectedServiceBindings.js';

/**
 * Same-Session cross-Agent continuation — the current shared contract.
 *
 * The with-input request retains the predecessor shape; the 0.3 Account Action
 * also admits settings-only cutover. The outer request/result is closed and
 * versioned; any nested user input reuses the canonical user-message schema.
 *
 * Machine RPC:      session.agentTransition
 * Inspection RPC:   session.continuation.inspect
 */

/* ------------------------------------------------------------------------- *
 * Portable target selection
 * ------------------------------------------------------------------------- */

/**
 * The smallest portable intersection of the two trees' Session authoring field
 * catalogs. Every field below is present with the same shape in BOTH catalogs
 * (`agentId`, `modelId`, `acpSessionModeId`, `sessionConfigOptionOverrides`).
 *
 * Deliberately NOT used here:
 * - `kind:'builtInAgent'` target carriers with a hard-coded agent-id enum. The
 *   agent id is a free catalog identifier resolved and validated by each
 *   daemon's Agent catalog, so adding an Agent never requires a wire change.
 * - `AgentExecutionTargetV1` / `SessionModelSelectionV1`. Both are dev-only
 *   (zero occurrences in the predecessor tree) and cannot be a shared shape.
 *
 * Each daemon adapts this selection into its own internal target/model owners.
 * The adapters are fixed, so no downstream lane has to re-decide them:
 *
 * successor (`dev`)
 * - `agentId` -> Agent catalog resolution -> `AgentExecutionTargetV1`
 *   (`packages/protocol/src/agents/executionTargetV1.ts`).
 * - `modelId` + `providerConnectionId` -> `SessionModelSelectionV1`
 *   (`packages/protocol/src/providers/selection/v1.ts`).
 * - `acpSessionModeId` -> the existing agent/ACP session-mode owner.
 * - `sessionConfigOptionOverrides` -> carried through unchanged.
 *
 * predecessor (`remote-dev`)
 * - `agentId` -> validated against `CATALOG_AGENT_IDS`, then mapped onto the
 *   INTERNAL `{ kind: 'builtInAgent', agentId }` carrier in
 *   `apps/cli/src/rpc/handlers/spawnSessionOptionsContract.ts`. That carrier is
 *   an internal transport detail and never appears on this wire.
 * - `modelId` -> the flat `modelId` spawn field.
 * - `acpSessionModeId` -> the flat `agentModeId` spawn field.
 * - `sessionConfigOptionOverrides` -> the flat field of the same name.
 * - `providerConnectionId` -> NOT representable. Inspection reports it
 *   unavailable and the final mutation rejects with `target_unavailable`; it is
 *   never silently dropped.
 */
export const SessionAgentTransitionSelectionV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    agentId: AgentIdV1Schema,
    /** Canonical model source; flat fields remain readable for retained V1 intents. */
    modelSelection: z.optional(SessionModelRefSchema),
    modelId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
    /**
     * Model-provider connection. Accepted only where the receiving tree and the
     * exact target can honor it; a tree that cannot MUST reject the transition
     * with `target_unavailable` rather than silently dropping the field.
     * Carried as a plain bounded identifier — never a tree-local branded type.
     */
    providerConnectionId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(128)))),
    acpSessionModeId: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(128)))),
    sessionConfigOptionOverrides: z.optional(AcpConfigOptionOverridesV1Schema),
    connectedServices: z.optional(ConnectedServiceBindingsV2Schema),
    /** Explicitly select a leg from the protected pool pinned to this Session. */
    multiProviderPoolLegIndex: z.optional(z.number().check(z.int(), z.nonnegative())),
  }).check(z.superRefine((selection, ctx) => {
    if (selection.providerConnectionId == null) return;
    if (typeof selection.modelId === 'string' && selection.modelId.length > 0) return;
    ctx.addIssue({
      code: 'custom',
      path: ['modelId'],
      message: 'modelId is required when providerConnectionId is set.',
    });
  })));
export type SessionAgentTransitionSelectionV1 = z.infer<typeof SessionAgentTransitionSelectionV1Schema>;

/* ------------------------------------------------------------------------- *
 * Request
 * ------------------------------------------------------------------------- */

/**
 * The exact user input, when the transition carries a message. Its `localId`
 * remains required for dedupe, divider correlation and draft compare-clear.
 * Settings-only transitions omit the whole input and use the admitted Action
 * request identity for correlation instead.
 *
 * `safeExtend` (not `extend`) retains the canonical sanitizer and refinement.
 * The transition then closes its own mutation boundary; forward-compatible
 * message metadata remains inside the canonical opaque `meta` record.
 */
export const SessionAgentTransitionInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.safeExtend(SessionUserMessageSendRequestSchema, {
  localId: PendingLocalIdSchema,
})).check(z.superRefine((input, ctx) => {
    if (!isSessionAgentTransitionDividerLocalId(input.localId)) return;
    ctx.addIssue({
      code: 'custom',
      path: ['localId'],
      message: 'The agent-transition localId namespace is reserved for cutover dividers.',
    });
  })));
export type SessionAgentTransitionInputV1 = z.infer<typeof SessionAgentTransitionInputV1Schema>;

export const SessionAgentTransitionRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    /**
     * The Agent the client believes is current. The daemon compares it against
     * decrypted current metadata before stop and again before sealing cutover.
     * The server cannot compare it for an E2EE Session and relies on the
     * metadata tuple/version CAS instead.
     */
    expectedCurrentAgentId: AgentIdV1Schema,
    selection: SessionAgentTransitionSelectionV1Schema,
    input: z.optional(SessionAgentTransitionInputV1Schema),
  }));
export type SessionAgentTransitionRequestV1 = z.infer<typeof SessionAgentTransitionRequestV1Schema>;

/* ------------------------------------------------------------------------- *
 * Result — partitioned so every code is reachable from exactly one arm
 * ------------------------------------------------------------------------- */

/**
 * Definite rejections with the source PROVABLY untouched and still running.
 *
 * `source_stop_failed` belongs here and only here: it is the stop result that
 * PROVES the source is still running, which is the one stop outcome whose
 * `sourceEffect: 'none'` promise is truthful. An UNCONFIRMED stop
 * (`physical_stop_unconfirmed`, `stopped_projection_unconfirmed`) means the
 * source may already be gone, so it maps to `outcome_unknown` instead — never
 * to a rejection that claims an untouched source.
 */
export const SESSION_AGENT_TRANSITION_REJECTED_CODES_V1 = [
  'unsupported_operation',
  'forbidden',
  'same_target',
  'stale_selection',
  'target_unavailable',
  'source_not_idle',
  'source_stop_failed',
] as const;

/**
 * The source is CONFIRMED stopped and NOTHING was committed. This is a known
 * state, not an indeterminate one: the bounded context pass and the current-view
 * CAS both run after `requestSessionStop` succeeds and before any write.
 *
 * The Session remains owned by the source Agent. Presentation reconciles this
 * established effect with canonical Session and input-custody facts.
 */
export const SESSION_AGENT_TRANSITION_SOURCE_STOPPED_CODES_V1 = [
  'context_unavailable',
  'cutover_conflict',
] as const;

/**
 * The target current view IS committed: the source is stopped and the Session is
 * now the target Agent. Presentation reconciles this established effect with
 * canonical Session and input-custody facts.
 *
 * Missing, conflicting, or unreadable/unverifiable divider evidence produces
 * the one public `divider_unavailable` result. The storage-specific evidence
 * remains internal to the coordinator, but every such result knows the Session
 * is the target and must not degrade to `outcome_unknown`.
 *
 * `input_admission_failed` means admission did not happen; `input_rejected` is a
 * definite rejection by the canonical message owner. Both are only reachable
 * after cutover, so neither may ride `rejected`.
 */
export const SESSION_AGENT_TRANSITION_CURRENT_VIEW_COMMITTED_CODES_V1 = [
  'divider_unavailable',
  'target_start_failed',
  'input_admission_failed',
  'input_rejected',
] as const;

export const SessionAgentTransitionRejectedCodeV1Schema = lazyZodSchema(() => z.enum(
  SESSION_AGENT_TRANSITION_REJECTED_CODES_V1,
));
export type SessionAgentTransitionRejectedCodeV1 =
  z.infer<typeof SessionAgentTransitionRejectedCodeV1Schema>;

export const SessionAgentTransitionSourceStoppedCodeV1Schema = lazyZodSchema(() => z.enum(
  SESSION_AGENT_TRANSITION_SOURCE_STOPPED_CODES_V1,
));
export type SessionAgentTransitionSourceStoppedCodeV1 =
  z.infer<typeof SessionAgentTransitionSourceStoppedCodeV1Schema>;

export const SessionAgentTransitionCurrentViewCommittedCodeV1Schema = lazyZodSchema(() => z.enum(
  SESSION_AGENT_TRANSITION_CURRENT_VIEW_COMMITTED_CODES_V1,
));
export type SessionAgentTransitionCurrentViewCommittedCodeV1 =
  z.infer<typeof SessionAgentTransitionCurrentViewCommittedCodeV1Schema>;

/** Every code the `partially_applied` arm can carry, at either depth. */
export const SESSION_AGENT_TRANSITION_PARTIAL_CODES_V1 = [
  ...SESSION_AGENT_TRANSITION_SOURCE_STOPPED_CODES_V1,
  ...SESSION_AGENT_TRANSITION_CURRENT_VIEW_COMMITTED_CODES_V1,
] as const;

export const SessionAgentTransitionPartialCodeV1Schema = lazyZodSchema(() => z.enum(
  SESSION_AGENT_TRANSITION_PARTIAL_CODES_V1,
));
export type SessionAgentTransitionPartialCodeV1 =
  z.infer<typeof SessionAgentTransitionPartialCodeV1Schema>;

/**
 * Every transition code. Each one is reachable from exactly one result arm, and
 * each arm names a distinct established effect.
 *
 * `reconciliation_required` is deliberately absent. Once `partially_applied`
 * carries both known partial depths, the only remaining case is a genuinely
 * indeterminate one — which is exactly the meaning of the bare `outcome_unknown`
 * arm. Keeping a code for it would let a daemon name a state it cannot actually
 * establish.
 */
export const SESSION_AGENT_TRANSITION_ERROR_CODES_V1 = [
  ...SESSION_AGENT_TRANSITION_REJECTED_CODES_V1,
  ...SESSION_AGENT_TRANSITION_PARTIAL_CODES_V1,
] as const;

export const SessionAgentTransitionErrorCodeV1Schema = lazyZodSchema(() => z.enum(
  SESSION_AGENT_TRANSITION_ERROR_CODES_V1,
));
export type SessionAgentTransitionErrorCodeV1 =
  z.infer<typeof SessionAgentTransitionErrorCodeV1Schema>;

const SessionAgentTransitionAcceptedResultV1Schema = lazyZodSchema(() => z.strictObject({
    type: z.literal('accepted'),
    /** Input localId when present; admitted Action request id for settings-only cutover. */
    localId: PendingLocalIdSchema,
  }));

const SessionAgentTransitionRejectedResultV1Schema = lazyZodSchema(() => z.strictObject({
    type: z.literal('rejected'),
    code: SessionAgentTransitionRejectedCodeV1Schema,
    /**
     * Always `'none'`. `rejected` is the "nothing happened" arm by construction;
     * any code reachable with the source already stopped lives on
     * `partially_applied` or `outcome_unknown` instead.
     */
    sourceEffect: z.literal('none'),
    errorDetail: z.optional(SessionSpawnLaunchErrorV1Schema),
  }));

/**
 * `applied` names exactly how far the transition got:
 *
 * - `source_stopped` — source confirmed stopped, nothing committed. The Session
 *   is still the SOURCE Agent.
 * - `current_view_committed` — the Session IS the target Agent.
 *
 * `applied` and `code` are correlated at the type level, so a consumer that
 * narrows on `applied` sees only the codes truthfully reachable at that depth,
 * and a producer cannot pair a committed-view code with a stopped-only depth.
 */
const SessionAgentTransitionPartiallyAppliedResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('applied', [
  z.strictObject({
      type: z.literal('partially_applied'),
      localId: PendingLocalIdSchema,
      applied: z.literal('source_stopped'),
      code: SessionAgentTransitionSourceStoppedCodeV1Schema,
    }),
  z.strictObject({
      type: z.literal('partially_applied'),
      localId: PendingLocalIdSchema,
      applied: z.literal('current_view_committed'),
      code: SessionAgentTransitionCurrentViewCommittedCodeV1Schema,
      errorDetail: z.optional(SessionSpawnLaunchErrorV1Schema),
    }),
]));

/**
 * Genuinely indeterminate: the daemon cannot establish whether the source
 * stopped, whether cutover happened, or whether the input was admitted. It
 * carries NO code — naming a cause here would claim knowledge the daemon does
 * not have. Every state the daemon CAN name rides `rejected` or
 * `partially_applied`.
 *
 * The canonical reconciliation owner determines subsequent presentation from
 * refreshed Session and input-custody facts; this result prescribes no action.
 */
const SessionAgentTransitionOutcomeUnknownResultV1Schema = lazyZodSchema(() => z.strictObject({
    type: z.literal('outcome_unknown'),
    localId: PendingLocalIdSchema,
  }));

/**
 * `accepted` means the target current view and divider committed. When input
 * is supplied, its exact localId also received canonical message admission;
 * settings-only cutover admits no message. It does not claim provider acceptance.
 */
export const SessionAgentTransitionResultV1Schema = lazyZodSchema(() => z.union([
  SessionAgentTransitionAcceptedResultV1Schema,
  SessionAgentTransitionRejectedResultV1Schema,
  SessionAgentTransitionPartiallyAppliedResultV1Schema,
  SessionAgentTransitionOutcomeUnknownResultV1Schema,
]));
export type SessionAgentTransitionResultV1 = z.infer<typeof SessionAgentTransitionResultV1Schema>;

/* ------------------------------------------------------------------------- *
 * Live inspection
 * ------------------------------------------------------------------------- */

export const SessionContinuationInspectionRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    sourceSessionId: z.string().check(z.trim(), z.minLength(1)),
    selection: SessionAgentTransitionSelectionV1Schema,
    includeResumeEligibility: z.optional(z.literal(true)),
  }));
export type SessionContinuationInspectionRequestV1 =
  z.infer<typeof SessionContinuationInspectionRequestV1Schema>;

/**
 * `operation_unavailable` is the collapsed transport outcome: the machine RPC
 * returned METHOD_NOT_AVAILABLE, which a daemon that predates the operation and
 * an unreachable machine both produce. The daemon cannot distinguish them and
 * this contract does not pretend it can — see
 * {@link resolveSessionContinuationUnavailablePresentationV1}.
 */
export const SessionContinuationInspectionUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'operation_unavailable',
  'unsupported_session',
  'target_unavailable',
]));
export type SessionContinuationInspectionUnavailableReasonV1 =
  z.infer<typeof SessionContinuationInspectionUnavailableReasonV1Schema>;

export const SessionContinuationInspectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('type', [
  z.strictObject({
      type: z.literal('available'),
      protocolVersion: z.literal(1),
      /** In-place transition on the source machine. */
      sameSessionTransition: z.boolean(),
      /** Whether the exact configured ACP definition supports restoring its conversation. Returned on request. */
      canResumeConfiguredSession: z.optional(z.boolean()),
    }),
  z.strictObject({
      type: z.literal('unavailable'),
      reason: SessionContinuationInspectionUnavailableReasonV1Schema,
    }),
]));
export type SessionContinuationInspectionV1 = z.infer<typeof SessionContinuationInspectionV1Schema>;

/**
 * One picker projection asks about every target against the same source Session.
 * The result array is positional: inspections[i] answers selections[i].
 */
export const SessionContinuationInspectionBatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    sourceSessionId: z.string().check(z.trim(), z.minLength(1)),
    selections: z.array(SessionAgentTransitionSelectionV1Schema).check(z.minLength(1)),
  }));
export type SessionContinuationInspectionBatchRequestV1 =
  z.infer<typeof SessionContinuationInspectionBatchRequestV1Schema>;

export const SessionContinuationInspectionBatchResultV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    inspections: z.array(SessionContinuationInspectionV1Schema),
  }));
export type SessionContinuationInspectionBatchResultV1 =
  z.infer<typeof SessionContinuationInspectionBatchResultV1Schema>;

/**
 * Machine reachability as the client already knows it, independent of this RPC.
 * Both trees expose `isMachineOnline(machine)` at
 * `apps/ui/sources/utils/sessions/machineUtils.ts`; `'unknown'` covers the case
 * where no machine record has hydrated yet.
 */
export type SessionContinuationMachinePresenceV1 = 'online' | 'offline' | 'unknown';

export const SessionContinuationUnavailablePresentationV1Schema = lazyZodSchema(() => z.enum([
  /** Reserved for positively established version incompatibility. */
  'update_cli',
  /** The machine is not reachable at all. */
  'machine_offline',
  /** Inspection failed without establishing a target refusal or version mismatch. */
  'update_or_reconnect',
  'unsupported_session',
  'target_unavailable',
]));
export type SessionContinuationUnavailablePresentationV1 =
  z.infer<typeof SessionContinuationUnavailablePresentationV1Schema>;

/**
 * The transport collapses "old daemon" and "machine unreachable" into one
 * METHOD_NOT_AVAILABLE. Online presence does not prove that RPC discovery reached
 * the daemon, so neither input establishes an obsolete CLI version. This owner
 * reports only the offline fact or the inconclusive read; consumers do not infer
 * a version requirement from transport failure.
 */
export function resolveSessionContinuationUnavailablePresentationV1(
  params: Readonly<{
    reason: SessionContinuationInspectionUnavailableReasonV1;
    machinePresence: SessionContinuationMachinePresenceV1;
  }>,
): SessionContinuationUnavailablePresentationV1 {
  if (params.reason === 'unsupported_session') return 'unsupported_session';
  if (params.reason === 'target_unavailable') return 'target_unavailable';
  if (params.machinePresence === 'offline') return 'machine_offline';
  return 'update_or_reconnect';
}

/* ------------------------------------------------------------------------- *
 * Handed-over context preview
 * ------------------------------------------------------------------------- */

/**
 * Rebuilds the activation brief one transition divider stands for.
 *
 * Nothing is stored to show: `replaySeedV1.seedText` is blanked the instant the
 * target Agent accepts it, and the metadata record keeps one seed per Session,
 * so a twice-switched Session has already lost the first. The divider's own
 * BOUNDS are the surviving inputs, and running the SAME bounded context pass
 * between them reproduces what the target was handed without persisting a
 * second copy of the conversation.
 *
 * It runs on the machine because that is where the pass runs: the retrieval
 * walks the fork chain, opens the Session's stored content and decodes every
 * provider dialect through the daemon's transcript decoder. A client that
 * re-derived the dialog from its own rendered transcript would be a SECOND
 * decision-maker about what the Agent was sent, free to disagree with the first
 * — which is the one thing a surface claiming to show the handoff must not be.
 *
 * Read-only and effect-free: it reserves nothing, writes nothing, and grants no
 * authority. A stale answer can only mislead a label.
 */
export const SessionAgentTransitionBriefPreviewRequestV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    /** The divider's recorded cutoff — the pass's UPPER bound, exactly as the transition set it. */
    sourceCutoffSeqInclusive: z.number().check(z.int(), z.nonnegative()),
    /**
     * The divider's recorded native-return bound — the pass's exclusive LOWER
     * bound — carried through unchanged, and ABSENT for a fresh target because
     * that boundary had none.
     *
     * Without it the rebuild reruns an unbounded-below pass and shows the full
     * transcript prefix for a boundary that only ever sent the away-delta. A
     * card that shows MORE than was handed over fails at exactly the claim it
     * exists to make, so the bound travels with the cutoff rather than being
     * re-derived: the record it came from is device-local and the next
     * departure overwrites it.
     */
    returningAgentLastSeenSeqInclusive: z.optional(z.number().check(z.int(), z.nonnegative())),
    /**
     * The boundary's two Agents, exactly as the divider records them.
     *
     * They are part of the boundary's identity, not decoration: the brief the
     * transition built is composed for a specific reader, so the retrieval
     * pointer it carries depends on which Agent is arriving, and the departing
     * Agent's own recorded native transcript path depends on which Agent left.
     * Rebuilding against today's current Agent would compose a brief for the
     * wrong reader.
     */
    sourceAgentId: AgentIdV1Schema,
    targetAgentId: AgentIdV1Schema,
  }));
export type SessionAgentTransitionBriefPreviewRequestV1 =
  z.infer<typeof SessionAgentTransitionBriefPreviewRequestV1Schema>;

/**
 * `operation_unavailable` is the collapsed transport outcome, exactly as in
 * {@link SessionContinuationInspectionUnavailableReasonV1Schema}: METHOD_NOT_AVAILABLE
 * is produced both by a daemon predating the operation and by an unreachable
 * machine, and the same client-side presentation owner splits them.
 *
 * `source_unreadable` is the daemon's own answer: the bounded retrieval failed
 * or the Session's content could not be opened, so what it holds is unknown.
 * That is NOT `empty`, and collapsing the two would show "nothing was carried
 * over" for a conversation that was.
 */
export const SessionAgentTransitionBriefPreviewUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'operation_unavailable',
  'unsupported_session',
  'source_unreadable',
]));
export type SessionAgentTransitionBriefPreviewUnavailableReasonV1 =
  z.infer<typeof SessionAgentTransitionBriefPreviewUnavailableReasonV1Schema>;

export const SessionAgentTransitionBriefPreviewV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('type', [
  z.strictObject({
      type: z.literal('rebuilt'),
      protocolVersion: z.literal(1),
      /**
       * The rebuilt brief, byte-for-byte as the builder composes it for a real
       * transition. Bounded by the same configured seed cap, so it cannot be
       * larger than what the transition itself would have sent.
       */
      briefText: z.string().check(z.minLength(1)),
    }),
  /** The pass ran and the source carried nothing replayable. */
  z.strictObject({
      type: z.literal('empty'),
      protocolVersion: z.literal(1),
    }),
  z.strictObject({
      type: z.literal('unavailable'),
      reason: SessionAgentTransitionBriefPreviewUnavailableReasonV1Schema,
    }),
])));
export type SessionAgentTransitionBriefPreviewV1 =
  z.infer<typeof SessionAgentTransitionBriefPreviewV1Schema>;

/* ------------------------------------------------------------------------- *
 * Armed composer intent
 * ------------------------------------------------------------------------- */

/**
 * The persisted draft intent. Selecting another Agent is effect-free; this value
 * only arms the next true submission.
 *
 * It carries no acknowledgment flag, timer, TTL, operation id, or progress
 * phase: the existing draft envelope owns timestamps, revisions, and cleanup.
 */
export const ComposerAgentContinuationIntentV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    mode: z.literal('same_session'),
    sourceAgentId: AgentIdV1Schema,
    selection: SessionAgentTransitionSelectionV1Schema,
  }));
export type ComposerAgentContinuationIntentV1 =
  z.infer<typeof ComposerAgentContinuationIntentV1Schema>;
