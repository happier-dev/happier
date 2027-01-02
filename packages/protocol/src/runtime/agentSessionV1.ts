import { AssistantMessagePhaseV1Schema, exactString, opaqueNonBlankString, HostIdSchema, InferenceSpeedV1Schema, ProviderIdSchema, SafeIntegerSchema } from './agentSessionScalarsV1.js';
import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { NonBlankOpaqueIdentifierSchema } from '../strings/opaqueIdentifier.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 as LIMITS } from './agentSessionLimitsV1.js';
import { SessionInputCausalPermissionAuthorityV1Schema } from '../sessions/messages/sessionInputCausalPermissionAuthorityV1.js';
import { AGENT_PERMISSION_INTENTS_V1, type AgentPermissionIntentV1 as CanonicalAgentPermissionIntentV1 } from './permissionIntentV1.js';
import { SESSION_RUNTIME_ACTIVITY_ACTIVE_COUNT_MAX, SessionRuntimeScheduledWakeSchema } from '../sessions/runtime/activity/sessionRuntimeActivity.js';
import { StrictJsonValueSchema, type JsonValue as StrictJsonValue } from '../json/strictJsonValue.js';
import { AGENT_SESSION_RUNTIME_EVENT_KINDS_V1 } from './eventKindsV1.js';
import { AgentRuntimeDiagnosticDataV1Schema } from './agentRuntimeDiagnosticV1.js';
import { AgentUsageObservedPayloadV1Schema } from './agentUsageObservedPayloadV1.js';
import { TranscriptPeerSenderV1Schema } from '../sessions/messages/transcriptPeerSenderV1.js';
import { ProbedCatalogOptionSchema } from '../capabilities/probedCatalogOption.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { PluginJsonSchemaV2Schema } from '../plugins/contributions/jsonSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { AgentSessionRuntimeRetryV1Schema } from './agentSessionRuntimeRetryV1.js';
import { SessionRollbackEffectsSchema, SessionRollbackModeSchema } from '../sessions/rollback.js';

export { AGENT_SESSION_RUNTIME_EVENT_KINDS_V1 } from './eventKindsV1.js';
export { AgentRuntimeDiagnosticDataV1Schema, type AgentRuntimeDiagnosticDataV1 } from './agentRuntimeDiagnosticV1.js';
export { AgentSessionRuntimeRetryV1Schema, type AgentSessionRuntimeRetryV1 } from './agentSessionRuntimeRetryV1.js';

/** Host-resolved controls supported by a native idle-compaction runtime. */
export const AgentSessionIdleCompactionPreferenceV1Schema = lazyZodSchema(() => z.strictObject({
  enabled: z.boolean(),
  minContextTokens: z.optional(SafeIntegerSchema),
}));
export type AgentSessionIdleCompactionPreferenceV1 = z.infer<typeof AgentSessionIdleCompactionPreferenceV1Schema>;

const HOST_ID_MAX = LIMITS.hostIndexedIdMaxCodeUnits;
const INPUT_IDS_MAX = LIMITS.inputIdsMaxItems;
const NAME_MAX = LIMITS.toolNameMaxCodeUnits;
const PATH_MAX = LIMITS.filePathMaxCodeUnits;
const DESCRIPTION_MAX = LIMITS.descriptionMaxCodeUnits;
const COMPACT_INSTRUCTIONS_MAX = LIMITS.compactInstructionsMaxCodeUnits;

const InputIdSchema = lazyZodSchema(() => opaqueNonBlankString(HOST_ID_MAX));
/**
 * The strict runtime JSON value used at admission boundaries. Aggregate byte
 * limits belong to a real transport, persistence, or external contract owner;
 * this shared vocabulary enforces JSON safety without inventing one.
 */
export const AgentRuntimeJsonValueV1Schema: z.ZodMiniType<StrictJsonValue, unknown> = StrictJsonValueSchema;

export const AgentRuntimeJsonValueSchema = AgentRuntimeJsonValueV1Schema;

export const AgentSessionProviderCheckpointMaxJsonBytesV1 = 4_096;
export const AgentSessionProviderCheckpointV1Schema = lazyZodSchema(() => AgentRuntimeJsonValueV1Schema.check(zMini.refine((value) => (
    new TextEncoder().encode(JSON.stringify(value)).byteLength
    <= AgentSessionProviderCheckpointMaxJsonBytesV1
  ), 'Provider checkpoint exceeds the Agent session byte bound')));
export type AgentSessionProviderCheckpointV1 = z.infer<
  typeof AgentSessionProviderCheckpointV1Schema
>;

const AgentLaunchEnvironmentCoreV1Schema = lazyZodSchema(() => z.strictObject({
  values: z.record(exactString(HOST_ID_MAX), z.string()),
  unset: z.array(exactString(HOST_ID_MAX)),
}).check(z.superRefine((value, context) => {
  const seenUnset = new Set<string>();
  for (const key of value.unset) {
    if (seenUnset.has(key)) {
      context.addIssue({ code: 'custom', message: `Duplicate launch-environment unset key '${key}'` });
    }
    seenUnset.add(key);
    if (Object.hasOwn(value.values, key)) {
      context.addIssue({ code: 'custom', message: `Launch-environment key '${key}' cannot be set and unset` });
    }
  }
})));

export const AgentLaunchEnvironmentV1Schema = lazyZodSchema(() => zMini.pipe(AgentRuntimeJsonValueV1Schema, AgentLaunchEnvironmentCoreV1Schema));

export {
  AGENT_PERMISSION_INTENTS_V1,
  AgentPermissionIntentV1Schema,
  parseAgentPermissionIntentV1Alias,
} from './permissionIntentV1.js';
export { AgentSessionToolPolicyShapeV1 } from './permissionIntentV1.js';
export {
  AgentSessionProviderResumeV1Schema,
  readAgentSessionCloudLaunchV1,
  type AgentSessionCloudLaunchV1,
  readRetainedProviderSessionIdV1,
  AgentSessionConfigurationSnapshotV1Schema,
  AgentSessionConfigurationUpdateV1Schema,
  AgentSessionSelectionV1Schema,
  type AgentSessionSelectionV1,
  type AgentSessionProviderResumeV1,
  type AgentSessionConfigurationSnapshotV1,
  type AgentSessionConfigurationUpdateV1,
  type AgentConfigurationScalarV1,
} from './agentSessionConfigurationV1.js';

const EventBaseSchema = lazyZodSchema(() => z.strictObject({
  sequence: SafeIntegerSchema,
  sessionId: HostIdSchema,
  emittedAtMs: SafeIntegerSchema,
}));

export const SESSION_RUNTIME_ACTIVITY_SLOT_ACTIVE_COUNT_MAX = Math.floor(
  SESSION_RUNTIME_ACTIVITY_ACTIVE_COUNT_MAX / 2,
);
const SessionRuntimeActivitySlotActiveCountSchema = lazyZodSchema(() => SafeIntegerSchema.check(z.maximum(SESSION_RUNTIME_ACTIVITY_SLOT_ACTIVE_COUNT_MAX)));
const RuntimeActivitySnapshotEventSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
  kind: z.literal('runtime-activity-snapshot'),
  state: z.enum(['active', 'idle', 'unknown']),
  activeCount: SessionRuntimeActivitySlotActiveCountSchema,
  scheduledWake: z.optional(SessionRuntimeScheduledWakeSchema),
})).check(z.superRefine((value, context) => {
  if (value.state === 'active') {
    if (value.activeCount <= 0) {
      context.addIssue({ code: 'custom', path: ['activeCount'], message: 'Active snapshots require a positive count' });
    }
    return;
  }
  if (value.activeCount !== 0) {
    context.addIssue({ code: 'custom', path: ['activeCount'], message: 'Idle and unknown snapshots require a zero count' });
  }
})));

const TurnEventBaseShape = {
  sequence: SafeIntegerSchema,
  sessionId: HostIdSchema,
  emittedAtMs: SafeIntegerSchema,
  turnId: HostIdSchema,
  agentTurnId: zMini.optional(ProviderIdSchema),
};

const InputIdsSchema = lazyZodSchema(() => z.tuple([InputIdSchema], InputIdSchema).check(z.refine((ids) => ids.length <= INPUT_IDS_MAX, 'Input id tuple limit exceeded'), z.refine((ids) => new Set(ids).size === ids.length, 'Input ids must be duplicate-free')));

const InputCustodySchemas = [
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('input-accepted'),
    inputIds: InputIdsSchema,
    delivery: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('newTurn'), turnId: HostIdSchema }),
      z.strictObject({ kind: z.literal('followUp'), turnId: HostIdSchema }),
      z.strictObject({ kind: z.literal('steer'), turnId: HostIdSchema }),
    ]),
  }))),
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('input-rejected'),
    inputIds: InputIdsSchema,
    diagnostic: AgentRuntimeDiagnosticDataV1Schema,
    retryable: z.boolean(),
  }))),
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('input-custody-unknown'),
    inputIds: InputIdsSchema,
    issue: AgentRuntimeDiagnosticDataV1Schema,
  }))),
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('input-delivery-failed'),
    inputIds: InputIdsSchema,
    delivery: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('newTurn'), turnId: HostIdSchema }),
      z.strictObject({ kind: z.literal('followUp'), turnId: HostIdSchema }),
    ]),
    issue: AgentRuntimeDiagnosticDataV1Schema,
    duplicateRisk: z.enum(['possible', 'likely', 'unknown']),
  }))),
] as const;

export const AgentSessionConnectedAccountIdentityObservedEventV1Schema = lazyZodSchema(() => z.strictObject({
  ...EventBaseSchema.shape,
  kind: z.literal('connected-account-identity-observed'),
  service: asProtocolZod(PluginContributionIdentityV1Schema),
  nativeSessionId: ProviderIdSchema,
  providerOrganizationId: z.nullable(ProviderIdSchema),
  observedAtMs: SafeIntegerSchema,
}));

export const AgentSessionCatalogChangedEventV1Schema = lazyZodSchema(() => z.strictObject({
  ...EventBaseSchema.shape,
  kind: z.literal('catalog-changed'),
  catalog: z.literal('skills'),
}));
export type AgentSessionCatalogChangedEventV1 = z.infer<typeof AgentSessionCatalogChangedEventV1Schema>;

const LifecycleSchemas = [
  AgentSessionCatalogChangedEventV1Schema,
  AgentSessionConnectedAccountIdentityObservedEventV1Schema,
  lazyZodSchema(() => z.strictObject({
    ...EventBaseSchema.shape,
    kind: z.literal('config-options'),
    configOptions: z.readonly(z.array(ProbedCatalogOptionSchema)),
    modelConfigOptionId: z.optional(NonBlankOpaqueIdentifierSchema),
  })),
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('provider-session-id'),
    providerSessionId: ProviderIdSchema,
    /** The resumed conversation that went on under the new id when this Session opened. */
    replacesProviderSessionId: z.optional(ProviderIdSchema),
    /**
     * Where this Agent keeps its OWN session log for the id in this event, when
     * the runtime knows the path. MACHINE-LOCAL: it is only meaningful on the
     * machine that produced it.
     *
     * It rides the same event as the id because the path names one specific
     * conversation — published on its own it could be matched to a later,
     * different id and would then point a reader at the wrong log. Omitted
     * means "no log path", never "unchanged".
     *
     * This is a POINTER, not a resume gate (`AM-24`): its only consumer is the
     * handoff brief, which offers the successor Agent the predecessor's log.
     */
    nativeSessionLogPath: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096))),
  }))),
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('available-commands'),
    commands: z.array(z.strictObject({
      name: z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000)),
      description: z.optional(z.string().check(z.maxLength(20_000))),
    })).check(z.maxLength(4_096)),
  }))),
  lazyZodSchema(() => z.strictObject({
    ...EventBaseSchema.shape,
    kind: z.literal('provider-continuation-registered'),
    continuationId: ProviderIdSchema,
    parentTurnId: HostIdSchema,
    parentToolCallId: ProviderIdSchema,
  })),
  lazyZodSchema(() => z.strictObject({
    ...EventBaseSchema.shape,
    kind: z.literal('provider-continuation-released'),
    continuationId: ProviderIdSchema,
  })),
  lazyZodSchema(() => z.strictObject({
    ...EventBaseSchema.shape,
    kind: z.literal('provider-tool-contexts-released'),
    parentTurnId: HostIdSchema,
    toolCallIds: z.array(ProviderIdSchema),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    kind: z.literal('turn-start'),
    startedBy: z.enum(['host', 'provider']),
    providerWake: z.optional(z.literal(true)),
    causedByTurnId: z.optional(HostIdSchema),
    /** Host-correlated Queue localId that caused this exact native new-turn start. */
    startingInputId: z.optional(InputIdSchema),
    continuationId: z.optional(ProviderIdSchema),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    kind: z.literal('turn-progress'),
    retry: z.optional(AgentSessionRuntimeRetryV1Schema),
    /** The Agent has proof that text a person typed in its own terminal started this turn. Never set for text the host put there. */
    typedInTerminal: z.optional(z.literal(true)),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    kind: z.literal('turn-permission-observed'),
    runningPermissionMode: z.enum(AGENT_PERMISSION_INTENTS_V1),
    selectedPermissionMode: z.enum(AGENT_PERMISSION_INTENTS_V1),
  })),
  lazyZodSchema(() => z.strictObject({ ...TurnEventBaseShape, kind: z.literal('turn-agent-id-observed'), agentTurnId: ProviderIdSchema })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    kind: z.literal('turn-complete'),
    interruptedAnswerMessageIds: z.optional(z.array(ProviderIdSchema)),
    effectiveSpeed: z.optional(InferenceSpeedV1Schema),
  })),
  lazyZodSchema(() => z.strictObject({ ...TurnEventBaseShape, kind: z.literal('turn-failed'),
    diagnostic: AgentRuntimeDiagnosticDataV1Schema, effectiveSpeed: z.optional(InferenceSpeedV1Schema) })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    kind: z.literal('turn-cancelled'),
    cause: z.enum([
      'user',
      'hostShutdown',
      'sessionDispose',
      'runtimeRecovery',
      'providerCancelled',
      'providerInterrupted',
      'unknown',
    ]),
    diagnostic: zMini.optional(AgentRuntimeDiagnosticDataV1Schema),
  })),
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('runtime-ended'),
    cause: z.enum(['providerEnded', 'connectionLost', 'processExited', 'protocolError', 'unknown']),
    retryable: z.boolean(),
    diagnostic: zMini.optional(AgentRuntimeDiagnosticDataV1Schema),
  }))),
] as const;

const OutputSchemas = [
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape, kind: z.literal('skill-usage'),
    skills: z.array(z.strictObject({ name: exactString(NAME_MAX), path: z.optional(exactString(PATH_MAX)) })),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape, kind: z.literal('mcp-tool-usage'),
    queuedTurnCount: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
    window: z.strictObject({ startMs: z.number().check(z.int(), z.nonnegative(), z.int()), endMs: z.number().check(z.int(), z.nonnegative(), z.int()) }),
    coverage: z.enum(['complete', 'partial']),
    servers: z.array(z.strictObject({ serverName: exactString(NAME_MAX), toolCallCount: z.number().check(z.int(), z.nonnegative(), z.int()),
      schemaBytes: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())) })),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    turnId: z.optional(HostIdSchema),
    kind: z.literal('message-delta'),
    messageId: zMini.optional(ProviderIdSchema),
    /** Provider reply identity when distinct from the committed message ID. */
    streamMessageId: z.optional(ProviderIdSchema),
    channel: z.enum(['assistant', 'reasoning']),
    text: z.string(),
    phase: z.optional(AssistantMessagePhaseV1Schema),
    sidechainId: z.optional(HostIdSchema),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    kind: z.literal('transcript-message-retracted'),
    messageIds: z.array(ProviderIdSchema),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    turnId: z.optional(HostIdSchema),
    kind: z.literal('tool-call'),
    toolCallId: ProviderIdSchema,
    toolName: exactString(NAME_MAX),
    input: AgentRuntimeJsonValueV1Schema,
    sidechainId: z.optional(HostIdSchema),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    turnId: z.optional(HostIdSchema),
    kind: z.literal('tool-progress'),
    toolCallId: ProviderIdSchema,
    progress: AgentRuntimeJsonValueV1Schema,
    sidechainId: z.optional(HostIdSchema),
  })),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    turnId: z.optional(HostIdSchema),
    kind: z.literal('tool-result'),
    toolCallId: ProviderIdSchema,
    output: AgentRuntimeJsonValueV1Schema,
    isError: z.optional(z.boolean()),
    sidechainId: z.optional(HostIdSchema),
  })),
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(EventBaseSchema, {
    kind: z.literal('transcript-message-committed'),
    messageId: ProviderIdSchema,
    /** Provider reply identity used on the earlier assistant deltas. */
    streamMessageId: z.optional(ProviderIdSchema),
    role: z.enum(['user', 'assistant', 'reasoning']),
    text: z.string(),
    phase: z.optional(AssistantMessagePhaseV1Schema),
    turnId: z.optional(HostIdSchema),
    sidechainId: z.optional(HostIdSchema),
    /** Model observed in a native child assistant record. */
    sidechainAssistantModelId: z.optional(ProviderIdSchema),
    /** Opaque native user content retained for round trips; never host authority or rendered markup. */
    nativeContent: z.optional(z.array(AgentRuntimeJsonValueV1Schema)),
    /** Assistant-channel text delivered by another agent (teammate or subagent hand-back), not the Agent's reply. */
    peer: z.optional(TranscriptPeerSenderV1Schema),
  }).check(z.refine((value) => value.peer === undefined || (value.role === 'assistant' && value.turnId === undefined),
    'Peer-delivered text is Session-scoped assistant-channel text'),
    z.refine((value) => value.nativeContent === undefined || value.role === 'user',
      'Opaque native content belongs to committed user messages'),
    z.refine((value) => value.sidechainAssistantModelId === undefined
      || (value.role === 'assistant' && !!value.sidechainId && !value.turnId && value.text === '' && !value.peer),
    'Child model evidence is a sidechain assistant record')))),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    turnId: z.optional(HostIdSchema),
    kind: z.literal('file-edit'),
    editId: ProviderIdSchema,
    path: z.string().check(maxCodeUnits(PATH_MAX)),
    description: z.optional(z.string().check(maxCodeUnits(DESCRIPTION_MAX))),
    diff: z.optional(z.string()),
    oldContent: z.optional(z.string()),
    newContent: z.optional(z.string()),
    sidechainId: z.optional(HostIdSchema),
  })),
  lazyZodSchema(() => z.safeExtend(AgentUsageObservedPayloadV1Schema, EventBaseSchema.shape)),
  lazyZodSchema(() => z.strictObject({
    ...TurnEventBaseShape,
    kind: z.literal('turn-rollback-boundary'),
    agentRollbackOrdinal: z.optional(SafeIntegerSchema),
    /** Host input that produced an input-scoped checkpoint. Omit for a provider-turn boundary. */
    inputId: z.optional(InputIdSchema),
    providerCheckpoint: zMini.optional(AgentSessionProviderCheckpointV1Schema),
  })),
] as const;

const CompactionCommonShape = {
  sequence: SafeIntegerSchema,
  sessionId: HostIdSchema,
  emittedAtMs: SafeIntegerSchema,
  kind: lazyZodSchema(() => z.literal('context-compaction')),
  compactionId: HostIdSchema,
  turnId: z.optional(HostIdSchema),
  trigger: lazyZodSchema(() => z.enum(['manual', 'idle', 'automatic', 'threshold', 'overflow', 'unknown'])),
  retryAttempt: z.optional(SafeIntegerSchema),
};

const TokenCountSourceSchema = lazyZodSchema(() => z.enum(['providerReported', 'providerEstimated', 'derivedEstimate']));
const CompactionSchemas = [
  lazyZodSchema(() => z.strictObject({
    ...CompactionCommonShape,
    phase: z.literal('started'),
    tokenCountBefore: z.optional(SafeIntegerSchema),
    tokenCountSource: z.optional(TokenCountSourceSchema),
  }).check(z.superRefine((value, context) => {
    if ((value.tokenCountBefore === undefined) !== (value.tokenCountSource === undefined)) {
      context.addIssue({ code: 'custom', message: 'Token count and source must be supplied together' });
    }
  }))),
  lazyZodSchema(() => z.strictObject({ ...CompactionCommonShape, phase: z.literal('progress') })),
  lazyZodSchema(() => z.strictObject({
    ...CompactionCommonShape,
    phase: z.literal('completed'),
    tokenCountBefore: z.optional(SafeIntegerSchema),
    tokenCountAfter: z.optional(SafeIntegerSchema),
    tokenCountSource: z.optional(TokenCountSourceSchema),
    continuation: z.optional(z.literal('paused')),
    pauseReason: z.optional(z.literal('agentIdleAfterCompaction')),
  }).check(z.superRefine((value, context) => {
    const hasCount = value.tokenCountBefore !== undefined || value.tokenCountAfter !== undefined;
    if (hasCount !== (value.tokenCountSource !== undefined)) {
      context.addIssue({ code: 'custom', message: 'Token counts require their source' });
    }
    if (value.pauseReason !== undefined && value.continuation !== 'paused') {
      context.addIssue({ code: 'custom', message: 'Pause reason requires paused continuation' });
    }
  }))),
  lazyZodSchema(() => z.strictObject({ ...CompactionCommonShape, phase: z.literal('failed'), diagnostic: AgentRuntimeDiagnosticDataV1Schema })),
  lazyZodSchema(() => z.strictObject({ ...CompactionCommonShape, phase: z.literal('cancelled'), diagnostic: zMini.optional(AgentRuntimeDiagnosticDataV1Schema) })),
  lazyZodSchema(() => z.strictObject({ ...CompactionCommonShape, phase: z.literal('outcomeUnknown'), diagnostic: AgentRuntimeDiagnosticDataV1Schema })),
] as const;

const AgentSessionRuntimeNonCompactionEventV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ...InputCustodySchemas,
  ...LifecycleSchemas,
  ...OutputSchemas,
  RuntimeActivitySnapshotEventSchema,
]));
const AgentSessionCompactionEventV1Schema = lazyZodSchema(() => z.discriminatedUnion('phase', CompactionSchemas));
const AgentSessionRuntimeEventCoreV1Schema = lazyZodSchema(() => z.union([
  AgentSessionRuntimeNonCompactionEventV1Schema,
  AgentSessionCompactionEventV1Schema,
]));

export const AgentSessionRuntimeEventV1Schema = lazyZodSchema(() => AgentSessionRuntimeEventCoreV1Schema.check(z.superRefine((value, context) => {
  if (value.kind === 'turn-start' && value.continuationId !== undefined
    && (value.startedBy !== 'provider' || value.causedByTurnId === undefined)) {
    context.addIssue({ code: 'custom', message: 'Provider continuations require their originating turn' });
  }
})));

export const AgentSessionRuntimeEventSchema = AgentSessionRuntimeEventV1Schema;

const AgentSessionInputV1Schema = lazyZodSchema(() => z.strictObject({
  text: z.string(),
  outputSchema: z.optional(PluginJsonSchemaV2Schema),
  structuredInput: zMini.optional(AgentRuntimeJsonValueV1Schema),
}));

const AgentSessionDeliveryV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('newTurn'), turnId: HostIdSchema }),
  z.strictObject({ kind: z.literal('steer'), turnId: HostIdSchema }),
  z.strictObject({ kind: z.literal('followUp'), turnId: HostIdSchema, afterTurnId: HostIdSchema }),
]));

export const AgentSessionSendRequestV1Schema = lazyZodSchema(() => z.strictObject({
  inputIds: InputIdsSchema,
  input: AgentSessionInputV1Schema,
  delivery: AgentSessionDeliveryV1Schema,
  /** Immutable authority for the exact admitted input; absent for legacy/host sends. */
  causalPermissionAuthority: zMini.optional(SessionInputCausalPermissionAuthorityV1Schema),
}));

export const AgentSessionCompactRequestV1Schema = lazyZodSchema(() => z.strictObject({
  compactionId: HostIdSchema,
  trigger: z.enum(['manual', 'idle']),
  instructions: z.optional(z.string().check(maxCodeUnits(COMPACT_INSTRUCTIONS_MAX))),
}));

const AgentSessionConversationRollbackAffectedTurnV1Schema = lazyZodSchema(() => z.strictObject({
  turnId: HostIdSchema,
  providerCheckpoint: zMini.optional(AgentSessionProviderCheckpointV1Schema),
}));

export const AgentSessionConversationRollbackRequestV1Schema = lazyZodSchema(() => z.strictObject({
  operationId: HostIdSchema,
  target: z.strictObject({ kind: z.literal('beforeTurn'), turnId: HostIdSchema }),
  mode: z.optional(SessionRollbackModeSchema),
  affectedTurns: z.tuple(
    [AgentSessionConversationRollbackAffectedTurnV1Schema],
    AgentSessionConversationRollbackAffectedTurnV1Schema,
  ).check(z.refine((turns) => turns.length <= LIMITS.p0MeasuredCandidates.conversationRollbackMaxAffectedTurns, 'Conversation rollback affected-turn limit exceeded'), z.refine((turns) => new Set(turns.map((turn) => turn.turnId)).size === turns.length, 'Affected turns must be duplicate-free')),
  providerSessionId: ProviderIdSchema,
  runtimeIncarnationId: HostIdSchema,
  managedServerInstanceId: z.optional(HostIdSchema),
}));

const AgentSessionControlFailureV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    status: z.enum(['rejected', 'unavailable']),
    diagnostic: AgentRuntimeDiagnosticDataV1Schema,
    retryable: z.boolean(),
  }),
  z.strictObject({ status: z.literal('unsupported'), diagnostic: AgentRuntimeDiagnosticDataV1Schema }),
]));

export const AgentSessionConversationRollbackResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.literal('applied'), effects: z.optional(SessionRollbackEffectsSchema) }),
  z.strictObject({ status: z.literal('outcomeUnknown'), diagnostic: AgentRuntimeDiagnosticDataV1Schema }),
  AgentSessionControlFailureV1Schema,
]));

export const AgentSessionConversationRollbackReconciliationResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.literal('applied'), effects: z.optional(SessionRollbackEffectsSchema) }),
  z.strictObject({ status: z.literal('notApplied') }),
  z.strictObject({ status: z.literal('outcomeUnknown'), diagnostic: AgentRuntimeDiagnosticDataV1Schema }),
  z.strictObject({
    status: z.literal('unavailable'),
    diagnostic: AgentRuntimeDiagnosticDataV1Schema,
    retryable: z.boolean(),
  }),
]));

export type AgentSessionRuntimeEvent = z.infer<typeof AgentSessionRuntimeEventV1Schema>;
export type AgentSessionRuntimeEventV1 = AgentSessionRuntimeEvent;
AGENT_SESSION_RUNTIME_EVENT_KINDS_V1 satisfies readonly AgentSessionRuntimeEventV1['kind'][];
export type AgentLaunchEnvironmentV1 = z.infer<typeof AgentLaunchEnvironmentV1Schema>;
export type AgentPermissionIntentV1 = CanonicalAgentPermissionIntentV1;
export type AgentSessionSendRequest = z.infer<typeof AgentSessionSendRequestV1Schema>;
export type AgentSessionSendRequestV1 = AgentSessionSendRequest;
export type AgentSessionCompactRequest = z.infer<typeof AgentSessionCompactRequestV1Schema>;
export type AgentSessionCompactRequestV1 = AgentSessionCompactRequest;
export type AgentSessionConversationRollbackRequest = z.infer<
  typeof AgentSessionConversationRollbackRequestV1Schema
>;
export type AgentSessionConversationRollbackRequestV1 = AgentSessionConversationRollbackRequest;
export type AgentSessionConversationRollbackResult = z.infer<
  typeof AgentSessionConversationRollbackResultV1Schema
>;
export type AgentSessionConversationRollbackResultV1 = AgentSessionConversationRollbackResult;
export type AgentSessionConversationRollbackReconciliationResult = z.infer<
  typeof AgentSessionConversationRollbackReconciliationResultV1Schema
>;
export type AgentSessionConversationRollbackReconciliationResultV1 =
  AgentSessionConversationRollbackReconciliationResult;
