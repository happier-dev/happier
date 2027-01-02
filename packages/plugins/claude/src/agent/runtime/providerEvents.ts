import { array as zArray, boolean as zBoolean, clone as zClone, discriminatedUnion as zDiscriminatedUnion, enum as zEnum, extend as zExtend, int as zInt, literal as zLiteral, looseObject as zLooseObject, maxLength as zMaxLength, minLength as zMinLength, never as zNever, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, object as zObject, optional as zOptional, positive as zPositive, record as zRecord, refine as zRefine, strictObject as zStrictObject, string as zString, trim as zTrim, union as zUnion, unknown as zUnknown, uuid as zUuid, type ZodMiniObject, type ZodMiniString, type core as ZodCore, type infer as ZodInfer } from 'zod/mini';

import type { AgentSourceTranscriptObservation } from '@happier-dev/plugin-sdk/agents/runtime';
import { hasClaudeProviderIdentityValue } from '../../protocol/providerIdentity.js';
import { ClaudeSessionRuntimeIssueSchema } from './issues/runtimeIssues.js';

/**
 * Identity Claude minted. `.trim()` is a zod TRANSFORM, so using it on these
 * fields would hand every downstream reader a rewritten id — `--resume`, the
 * transcript file name and the statusline/hook arbitration all compare these
 * bytes. Presence is refined instead, leaving the provider's value untouched.
 * Happier-owned fields (`sessionId`, `turnId`, `localId`, labels) keep their
 * canonicalization.
 */
const providerIdentity = (): ZodMiniString<string> => zString().check(zRefine(hasClaudeProviderIdentityValue));

const ProviderEventBaseSchema = zLooseObject({
  sessionId: zString().check(zTrim(), zMinLength(1)),
  emittedAtMs: zNumber().check(zInt(), zNonnegative()),
});

const ProviderTurnEventBaseSchema = zExtend(ProviderEventBaseSchema, {
  turnId: zString().check(zTrim(), zMinLength(1)),
  agentTurnId: zOptional(providerIdentity()),
});

export const ClaudeSdkUuidSchema = zUuid();

// The original user-message checkpoint remains the file rewind witness.
// A completed turn can also attest its inclusive assistant-message cutoff.
export const ClaudeSdkTurnCheckpointSchema = zUnion([
  zObject({
    kind: zLiteral('claude_sdk_user_message_id'),
    userMessageId: providerIdentity(),
    assistantMessageId: zOptional(ClaudeSdkUuidSchema),
  }),
  ClaudeSdkUuidSchema,
]);

export const ClaudeNativeCommandSchema = zObject({
  name: zString(), description: zOptional(zString()), canonicalName: zOptional(zString()),
});

export const ClaudeProviderEventSchema = zDiscriminatedUnion('kind', [
  (<T extends ZodMiniObject>(schema: T) => zClone(schema, { ...schema._zod.def, catchall: zNever() }) as ZodMiniObject<T['shape'], ZodCore.$strict>)(zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('skill-usage'),
    skills: zArray(zStrictObject({ name: zString().check(zMinLength(1)) })),
  })),
  (<T extends ZodMiniObject>(schema: T) => zClone(schema, { ...schema._zod.def, catchall: zNever() }) as ZodMiniObject<T['shape'], ZodCore.$strict>)(zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('mcp-tool-usage'),
    queuedTurnCount: zOptional(zNullable(zNumber().check(zInt(), zNonnegative()))),
    window: zStrictObject({ startMs: zNumber().check(zInt(), zNonnegative()), endMs: zNumber().check(zInt(), zNonnegative()) }),
    coverage: zEnum(['complete', 'partial']),
    servers: zArray(zStrictObject({ serverName: zString().check(zMinLength(1)), toolCallCount: zNumber().check(zInt(), zNonnegative()),
      schemaBytes: zNullable(zNumber().check(zInt(), zNonnegative())) })),
  })),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('available-commands'),
    commands: zArray(ClaudeNativeCommandSchema),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('context-compaction'),
    compactionId: zString().check(zTrim(), zMinLength(1)),
    phase: zLiteral('completed'),
    trigger: zEnum(['manual', 'automatic', 'idle', 'unknown']),
    tokenCountBefore: zOptional(zNumber().check(zInt(), zNonnegative())),
    tokenCountAfter: zOptional(zNumber().check(zInt(), zNonnegative())),
    tokenCountSource: zOptional(zLiteral('providerReported')),
    turnId: zOptional(zString().check(zTrim(), zMinLength(1))),
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('transcript-message-retracted'),
    messageIds: zArray(providerIdentity()),
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('sdk-turn-checkpoint'),
    inputId: zOptional(providerIdentity()),
    providerCheckpoint: ClaudeSdkTurnCheckpointSchema,
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('turn-start'),
    startedBy: zOptional(zString()),
    providerWake: zOptional(zLiteral(true)),
    causedByTurnId: zOptional(zString().check(zTrim(), zMinLength(1))),
    continuationId: zOptional(providerIdentity()),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('provider-continuation-registered'),
    continuationId: providerIdentity(),
    parentTurnId: zString().check(zTrim(), zMinLength(1)),
    parentToolCallId: providerIdentity(),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('provider-continuation-released'),
    continuationId: providerIdentity(),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('provider-tool-contexts-released'),
    parentTurnId: zString().check(zTrim(), zMinLength(1)),
    toolCallIds: zArray(providerIdentity()),
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('turn-progress'),
    retry: zOptional(zStrictObject({
      attempt: zNumber().check(zInt(), zPositive()),
      nextRetryAtMs: zOptional(zNumber().check(zInt(), zNonnegative())),
      reason: zEnum(['connection_failed', 'rate_limited', 'server_error', 'unknown']),
    })),
    typedInTerminal: zOptional(zLiteral(true)),
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('turn-agent-id-observed'),
    agentTurnId: providerIdentity(),
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('turn-complete'),
    outputLimitReached: zOptional(zLiteral(true)),
    effectiveSpeed: zOptional(zEnum(['standard', 'fast'])),
    summary: zOptional(zUnknown()),
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('turn-failed'),
    effectiveSpeed: zOptional(zEnum(['standard', 'fast'])),
    issue: ClaudeSessionRuntimeIssueSchema,
  }),
  zExtend(ProviderTurnEventBaseSchema, {
    kind: zLiteral('turn-cancelled'),
    reason: zOptional(zString()),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('message-delta'),
    streamMessageId: zOptional(providerIdentity()),
    sidechainId: zOptional(providerIdentity()),
    turnId: zOptional(zString().check(zTrim(), zMinLength(1))),
    delta: zUnknown(),
    phase: zOptional(zLiteral('commentary')),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('tool-call'),
    sidechainId: zOptional(providerIdentity()),
    turnId: zOptional(zString().check(zTrim(), zMinLength(1))),
    toolCallId: providerIdentity(),
    toolName: zString().check(zTrim(), zMinLength(1)),
    toolInput: zUnknown(),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('tool-progress'),
    sidechainId: zOptional(providerIdentity()),
    turnId: zString().check(zTrim(), zMinLength(1)),
    toolCallId: providerIdentity(),
    progress: zUnknown(),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('tool-result'),
    sidechainId: zOptional(providerIdentity()),
    turnId: zOptional(zString().check(zTrim(), zMinLength(1))),
    toolCallId: providerIdentity(),
    output: zUnknown(),
    isError: zOptional(zBoolean()),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('transcript-user-text'),
    text: zString(),
    localId: zString().check(zTrim(), zMinLength(1)),
    meta: zOptional(zRecord(zString(), zUnknown())),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('transcript-agent-message-committed'),
    streamMessageId: zOptional(providerIdentity()),
    sidechainId: zOptional(providerIdentity()),
    turnId: zOptional(zString().check(zTrim(), zMinLength(1))),
    agentId: zString().check(zTrim(), zMinLength(1)),
    phase: zOptional(zLiteral('commentary')),
    localId: zString().check(zTrim(), zMinLength(1)),
    body: zUnknown(),
    meta: zOptional(zRecord(zString(), zUnknown())),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('session-id-publish'),
    publishedSessionId: providerIdentity(),
    source: zString().check(zTrim(), zMinLength(1)),
    /**
     * Where Claude materialized this resume id's transcript. The path rides
     * this event so it is published in the SAME generation as the id whose
     * conversation it names; published separately it could be matched to a
     * different id and would point a reader at the wrong log.
     *
     * The value is a MACHINE-LOCAL path, and it is a POINTER rather than a
     * resume gate (`AM-24`): the host offers it to a successor Agent on the same
     * machine and never writes it to a server record.
     */
    nativeSessionLogPath: zOptional(zString().check(zMaxLength(4_096), zTrim(), zMinLength(1))),
  }),
  zExtend(ProviderEventBaseSchema, {
    kind: zLiteral('backend-error'),
    error: zLooseObject({
      message: zString(),
      code: zOptional(zString()),
      cause: zOptional(zUnknown()),
    }),
  }),
]);

export type ClaudeProviderEvent = ZodInfer<typeof ClaudeProviderEventSchema>;

export type ClaudeHistoricalSourceEvent = Extract<ClaudeProviderEvent,
  { kind: 'tool-result' | 'transcript-user-text' | 'transcript-agent-message-committed' | 'context-compaction' }>;

export type ClaudeSourceTranscriptObservation = Omit<AgentSourceTranscriptObservation, 'publishHistorical'> & Readonly<{
  publishHistorical?: (event: ClaudeHistoricalSourceEvent) => Promise<void>;
}>;

export function readClaudeProviderEvent(value: unknown): ClaudeProviderEvent | null {
  const parsed = ClaudeProviderEventSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
