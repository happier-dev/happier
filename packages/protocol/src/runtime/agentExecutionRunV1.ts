import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { NonBlankOpaqueIdentifierSchema } from '../strings/opaqueIdentifier.js';
import { AgentUsageObservedPayloadV1Schema, type AgentUsageObservedPayloadV1 } from './agentUsageObservedPayloadV1.js';
import { AssistantMessagePhaseV1Schema, type AssistantMessagePhaseV1 } from './agentSessionScalarsV1.js';

import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 as LIMITS } from './agentSessionLimitsV1.js';
import {
  AgentRuntimeDiagnosticDataV1Schema,
  type AgentRuntimeDiagnosticDataV1,
} from './agentRuntimeDiagnosticV1.js';

const SafeIntegerSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(LIMITS.safeIntegerMax)));
const MessageIdSchema = lazyZodSchema(() => NonBlankOpaqueIdentifierSchema.check(maxCodeUnits(LIMITS.providerIdMaxCodeUnits)));
const RunIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1), z.refine((value) => value === value.trim(), 'Identifiers must not contain leading or trailing whitespace')));
const CheckpointIdSchema = lazyZodSchema(() => NonBlankOpaqueIdentifierSchema.check(maxCodeUnits(LIMITS.providerIdMaxCodeUnits)));
const BaseShape = {
  sequence: SafeIntegerSchema,
  runId: RunIdSchema,
  emittedAtMs: SafeIntegerSchema,
};

const ReviewProgressPosition = { index: SafeIntegerSchema, total: SafeIntegerSchema };

export const ExecutionRunReviewProgressV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ ...ReviewProgressPosition, kind: z.literal('slice'), phase: z.enum(['start', 'done']) }),
  z.strictObject({ ...ReviewProgressPosition, kind: z.literal('scan') }),
]));
export type ExecutionRunReviewProgressV1 = z.infer<typeof ExecutionRunReviewProgressV1Schema>;

export type AgentExecutionRunEventV1 =
  | Readonly<AgentUsageObservedPayloadV1 & {
      sequence: number;
      runId: string;
      emittedAtMs: number;
    }>
  | Readonly<{
      sequence: number;
      runId: string;
      emittedAtMs: number;
      kind: 'run-start';
    }>
  | Readonly<{
      sequence: number;
      runId: string;
      emittedAtMs: number;
      kind: 'run-progress';
      reviewProgress?: ExecutionRunReviewProgressV1;
    }>
  | Readonly<{
      sequence: number;
      runId: string;
      emittedAtMs: number;
      kind: 'output-delta';
      channel: 'assistant' | 'reasoning';
      text: string;
      messageId?: string;
      phase?: AssistantMessagePhaseV1;
    }>
  | Readonly<{
      sequence: number;
      runId: string;
      emittedAtMs: number;
      kind: 'output-message-committed';
      channel: 'assistant';
      messageId: string;
      text: string;
      phase?: AssistantMessagePhaseV1;
    }>
  | Readonly<{
      sequence: number;
      runId: string;
      emittedAtMs: number;
      kind: 'checkpoint';
      checkpointId: string;
    }>
  | Readonly<{
      sequence: number;
      runId: string;
      emittedAtMs: number;
      kind: 'run-complete';
      diagnostic?: AgentRuntimeDiagnosticDataV1;
    }>
  | Readonly<{
      sequence: number;
      runId: string;
      emittedAtMs: number;
      kind: 'run-failed' | 'run-cancelled';
      diagnostic?: AgentRuntimeDiagnosticDataV1;
    }>;

/** Strict closed runtime boundary for finite Agent execution events. */
export const AgentExecutionRunEventV1Schema: z.ZodMiniType<AgentExecutionRunEventV1> = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.safeExtend(AgentUsageObservedPayloadV1Schema, BaseShape),
  z.strictObject({ ...BaseShape, kind: z.literal('run-start') }),
  z.strictObject({ ...BaseShape, kind: z.literal('run-progress'), reviewProgress: z.optional(ExecutionRunReviewProgressV1Schema) }),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.strictObject({
    ...BaseShape,
    kind: z.literal('output-delta'),
    channel: z.enum(['assistant', 'reasoning']),
    text: z.string(),
    messageId: z.optional(MessageIdSchema),
    phase: z.optional(AssistantMessagePhaseV1Schema),
  })),
  z.strictObject({
    ...BaseShape,
    kind: z.literal('output-message-committed'),
    channel: z.literal('assistant'),
    messageId: MessageIdSchema,
    text: z.string(),
    phase: z.optional(AssistantMessagePhaseV1Schema),
  }),
  z.object({
    ...BaseShape,
    kind: z.literal('checkpoint'),
    checkpointId: CheckpointIdSchema,
  }),
  z.strictObject({
    ...BaseShape,
    kind: z.literal('run-complete'),
    diagnostic: z.optional(AgentRuntimeDiagnosticDataV1Schema),
  }),
  z.strictObject({
    ...BaseShape,
    kind: z.literal('run-failed'),
    diagnostic: z.optional(AgentRuntimeDiagnosticDataV1Schema),
  }),
  z.strictObject({
    ...BaseShape,
    kind: z.literal('run-cancelled'),
    diagnostic: z.optional(AgentRuntimeDiagnosticDataV1Schema),
  }),
]));

export const AgentExecutionRunEventSchema = AgentExecutionRunEventV1Schema;
