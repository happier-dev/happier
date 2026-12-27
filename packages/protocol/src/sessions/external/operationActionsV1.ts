import { LegacyInlineContentDigestV1Schema } from '../messages/sessionToolOutputBindingV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { asProtocolZod } from "../../plugins/actions/internalProtocolZodAdapter.js";
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from '../../zodRuntimePolicy.js';
import { UsageTimingBoundsV1Schema } from '../../usage/usageTimingV1.js';

import { SessionIdSchema, SidechainIdSchema } from '../idsV1.js';
import {
  StrictSessionStoredMessageContentEnvelopeSchema,
} from '../messages/sessionStoredMessageContent.js';
import { SessionMessageRoleSchema } from '../messages/sessionMessageRole.js';
import { SessionTranscriptSourceTimestampMsSchema } from '../messages/transcriptSourceTimestampV1.js';
import {
  SessionMetadataOwnerPatchV1Schema,
  SessionMetadataPublisherPreconditionV1Schema,
} from '../metadata/sessionMetadataSchemasV1.js';
import {
  ExternalSessionOperationSocketResponseErrorCodeV1Schema,
  ExternalSessionMaterializationPublicationV1Schema,
  ExternalSessionPriorStableStorageV1Schema,
} from './operationV1.js';

export {
  ExternalSessionMaterializeActionInputV1Schema,
  ExternalSessionMaterializeActionResultV1Schema,
  ExternalSessionMaterializeStartInputV1Schema,
  ExternalSessionMaterializeStartResponseV1Schema,
  ExternalSessionOperationActionErrorCodeV1Schema,
  ExternalSessionOperationActionErrorV1Schema,
  ExternalSessionOperationActionResponseV1Schema,
  ExternalSessionOperationActionResultV1Schema,
  ExternalSessionOperationCancelInputV1Schema,
  ExternalSessionOperationDiscardInputV1Schema,
  ExternalSessionOperationReferenceV1Schema,
  ExternalSessionOperationResumeInputV1Schema,
  ExternalSessionOperationRetryInputV1Schema,
  ExternalSessionOperationStatusInputV1Schema,
  ExternalSessionOperationTransportReferenceV1Schema,
  ExternalSessionTakeoverStartInputV1Schema,
  projectExternalSessionMaterializeActionResultV1,
  projectExternalSessionOperationActionResultV1,
  type ExternalSessionMaterializeActionResultV1,
  type ExternalSessionMaterializeStartInputV1,
  type ExternalSessionMaterializeStartResponseV1,
  type ExternalSessionOperationActionErrorCodeV1,
  type ExternalSessionOperationActionErrorV1,
  type ExternalSessionOperationActionResponseV1,
  type ExternalSessionOperationActionResultV1,
  type ExternalSessionOperationCancelInputV1,
  type ExternalSessionOperationDiscardInputV1,
  type ExternalSessionOperationReferenceV1,
  type ExternalSessionOperationResumeInputV1,
  type ExternalSessionOperationRetryInputV1,
  type ExternalSessionOperationStatusInputV1,
  type ExternalSessionTakeoverStartInputV1,
} from './operationActionSchemasV1.js';

const OperationReferenceIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(512)));
const OperationIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const TranscriptItemIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000)));
const OperationRevisionSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const OperationSequenceSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const OperationTimestampSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const OperationCountSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const PositiveBoundSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.maximum(Number.MAX_SAFE_INTEGER)));
export const EXTERNAL_SESSION_OPERATION_SOCKET_MAX_BATCH_ITEMS_V1 = 200;
const EXTERNAL_SESSION_HISTORICAL_IMPORT_BATCH_ID_PREFIX_V1 =
  'historical-import-batch:v1:';
const EXTERNAL_SESSION_HISTORICAL_IMPORT_BATCH_ID_DOMAIN_V1 =
  'happier.external-session-historical-import.batch-id.v1:';

export const ExternalSessionHistoricalImportBatchIdV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^historical-import-batch:v1:[0-9a-f]{64}$/)));
export type ExternalSessionHistoricalImportBatchIdV1 = z.infer<
  typeof ExternalSessionHistoricalImportBatchIdV1Schema
>;

export function makeExternalSessionHistoricalImportBatchIdV1(
  orderedLocalIds: readonly string[],
): ExternalSessionHistoricalImportBatchIdV1 {
  const parsedLocalIds = z.array(TranscriptItemIdSchema).check(z.minLength(1), z.maxLength(EXTERNAL_SESSION_OPERATION_SOCKET_MAX_BATCH_ITEMS_V1))
    .parse(orderedLocalIds);
  const digest = bytesToHex(sha256(utf8ToBytes(
    `${EXTERNAL_SESSION_HISTORICAL_IMPORT_BATCH_ID_DOMAIN_V1}${JSON.stringify(parsedLocalIds)}`,
  )));
  return ExternalSessionHistoricalImportBatchIdV1Schema.parse(
    `${EXTERNAL_SESSION_HISTORICAL_IMPORT_BATCH_ID_PREFIX_V1}${digest}`,
  );
}

/**
 * Explicit reference to the session-scoped canonical operation claim.
 *
 * It deliberately carries no account, machine, socket, or client identity.
 * Machine identity is authenticated by the transport and checked against the
 * durable claim binding by the socket handler.
 */
export const ExternalSessionOperationClaimV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: asProtocolZod(SessionIdSchema),
  operationId: OperationIdSchema,
  operationClaimId: OperationReferenceIdSchema,
}));
export type ExternalSessionOperationClaimV1 = z.infer<
  typeof ExternalSessionOperationClaimV1Schema
>;

export const EXTERNAL_SESSION_OPERATION_SOCKET_EVENT_V1 =
  'externalSessions.operation.v1' as const;

const ExternalSessionOperationSocketCommandBaseV1Schema = lazyZodSchema(() => z.object({
  v: z.literal(1),
  claim: ExternalSessionOperationClaimV1Schema,
  expectedRevision: OperationRevisionSchema,
}));

export const ExternalSessionOperationSocketBatchItemV1Schema = lazyZodSchema(() => z.strictObject({
  localId: TranscriptItemIdSchema,
  sidechainId: z.nullable(SidechainIdSchema),
  messageRole: z.nullable(SessionMessageRoleSchema),
  content: StrictSessionStoredMessageContentEnvelopeSchema,
  toolOutputPart: z.optional(StrictSessionStoredMessageContentEnvelopeSchema),
  legacyInlineContentDigest: z.optional(LegacyInlineContentDigestV1Schema),
  usageTimingV1: z.optional(z.nullable(UsageTimingBoundsV1Schema)),
  sourceCreatedAtMs: z.optional(SessionTranscriptSourceTimestampMsSchema),
  sourceUpdatedAtMs: z.optional(SessionTranscriptSourceTimestampMsSchema),
}).check(z.superRefine((item, context) => {
  if (item.legacyInlineContentDigest !== undefined && item.toolOutputPart === undefined) {
    context.addIssue({ code: 'custom', path: ['legacyInlineContentDigest'], message: 'Legacy comparison requires a detached part.' });
  }
  if (
    item.sourceCreatedAtMs !== undefined
    && item.sourceUpdatedAtMs !== undefined
    && item.sourceUpdatedAtMs < item.sourceCreatedAtMs
  ) {
    context.addIssue({
      code: 'custom',
      path: ['sourceUpdatedAtMs'],
      message: 'Source update time cannot precede source creation time.',
    });
  }
})));
export type ExternalSessionOperationSocketBatchItemV1 = z.infer<
  typeof ExternalSessionOperationSocketBatchItemV1Schema
>;

const ExternalSessionTakeoverAdmissionCommandV1Schema =
  lazyZodSchema(() => z.discriminatedUnion('mode', [
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('admit_persisted_takeover'),
      mode: z.literal('persisted'),
      attemptId: OperationReferenceIdSchema,
      publisherPrecondition: SessionMetadataPublisherPreconditionV1Schema,
      expectedSessionMetadataVersion: OperationRevisionSchema,
      metadataPatch: SessionMetadataOwnerPatchV1Schema,
      expectedSessionSeq: OperationSequenceSchema,
      expectedPublication: z.strictObject({
        materializationPublicationId: OperationReferenceIdSchema,
        materializedThroughSourceAt: OperationTimestampSchema,
        publishedThroughServerSeq: OperationSequenceSchema,
      }),
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('admit_persisted_takeover'),
      mode: z.literal('external_linked'),
      attemptId: OperationReferenceIdSchema,
      publisherPrecondition: SessionMetadataPublisherPreconditionV1Schema,
      expectedSessionMetadataVersion: OperationRevisionSchema,
      expectedSessionSeq: OperationSequenceSchema,
      expectedPriorStableStorage: ExternalSessionPriorStableStorageV1Schema,
    })),
  ]));

export const ExternalSessionOperationSocketCommandV1Schema =
  lazyZodSchema(() => z.union([
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('inspect'),
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('begin'),
      expectedPriorStableStorage: ExternalSessionPriorStableStorageV1Schema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('resume'),
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('batch'),
      batchId: ExternalSessionHistoricalImportBatchIdV1Schema,
      items: z.readonly(z.array(ExternalSessionOperationSocketBatchItemV1Schema).check(z.minLength(1), z.maxLength(EXTERNAL_SESSION_OPERATION_SOCKET_MAX_BATCH_ITEMS_V1))),
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('finalize'),
      expectedAcceptedThroughServerSeq: OperationSequenceSchema,
    })),
    ExternalSessionTakeoverAdmissionCommandV1Schema,
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('bind_external_linked_takeover'),
      attemptId: OperationReferenceIdSchema,
      publisherPrecondition: SessionMetadataPublisherPreconditionV1Schema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketCommandBaseV1Schema, {
      kind: z.literal('discard'),
    })),
  ]));
export type ExternalSessionOperationSocketCommandV1 = z.infer<
  typeof ExternalSessionOperationSocketCommandV1Schema
>;

export const ExternalSessionOperationSocketBatchLimitsV1Schema = lazyZodSchema(() => z.strictObject({
  maxItems: PositiveBoundSchema,
  maxSerializedBytes: PositiveBoundSchema,
}));
export type ExternalSessionOperationSocketBatchLimitsV1 = z.infer<
  typeof ExternalSessionOperationSocketBatchLimitsV1Schema
>;

export { ExternalSessionOperationSocketResponseErrorCodeV1Schema } from './operationV1.js';
export type { ExternalSessionOperationSocketResponseErrorCodeV1 } from './operationV1.js';

const ExternalSessionOperationSocketResponseBaseV1Schema = lazyZodSchema(() => z.object({
  v: z.literal(1),
  claim: ExternalSessionOperationClaimV1Schema,
  revision: OperationRevisionSchema,
}));

/**
 * Begin and Resume share the ready response, so both always return the
 * effective per-connection limits chosen below the live Socket.IO ceiling.
 */
export const ExternalSessionOperationSocketResponseV1Schema =
  lazyZodSchema(() => z.discriminatedUnion('kind', [
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketResponseBaseV1Schema, {
      kind: z.literal('authority'),
      priorStableStorage: ExternalSessionPriorStableStorageV1Schema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketResponseBaseV1Schema, {
      kind: z.literal('ready'),
      historicalImportJobId: OperationReferenceIdSchema,
      limits: ExternalSessionOperationSocketBatchLimitsV1Schema,
      acceptedThroughServerSeq: z.optional(OperationSequenceSchema),
      priorStableStorage: ExternalSessionPriorStableStorageV1Schema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketResponseBaseV1Schema, {
      kind: z.literal('batch_accepted'),
      batchId: ExternalSessionHistoricalImportBatchIdV1Schema,
      acceptedThroughServerSeq: OperationSequenceSchema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketResponseBaseV1Schema, {
      kind: z.literal('finalized'),
      acceptedThroughServerSeq: OperationSequenceSchema,
      publication: ExternalSessionMaterializationPublicationV1Schema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketResponseBaseV1Schema, {
      kind: z.literal('takeover_admitted'),
      mode: z.enum(['persisted', 'external_linked']),
      attemptId: OperationReferenceIdSchema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketResponseBaseV1Schema, {
      kind: z.literal('takeover_bound'),
      attemptId: OperationReferenceIdSchema,
    })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(ExternalSessionOperationSocketResponseBaseV1Schema, {
      kind: z.literal('discarded'),
    })),
    z.strictObject({
      v: z.literal(1),
      kind: z.literal('error'),
      errorCode: ExternalSessionOperationSocketResponseErrorCodeV1Schema,
      message: z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000)),
    }),
  ]));
export type ExternalSessionOperationSocketResponseV1 = z.infer<
  typeof ExternalSessionOperationSocketResponseV1Schema
>;

export type ExternalSessionOperationSocketBoundClaimV1 = Readonly<
  ExternalSessionOperationClaimV1 & {
    machineId: string;
    revision: number;
  }
>;

export type ExternalSessionOperationSocketAuthorizationV1 =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      errorCode:
        | 'wrong_machine_socket'
        | 'wrong_session'
        | 'wrong_operation'
        | 'wrong_operation_claim'
        | 'stale_revision';
    }>;

export function authorizeExternalSessionOperationSocketCommandV1(params: Readonly<{
  transportMachineId: string;
  boundClaim: ExternalSessionOperationSocketBoundClaimV1;
  command: ExternalSessionOperationSocketCommandV1;
}>): ExternalSessionOperationSocketAuthorizationV1 {
  if (params.transportMachineId !== params.boundClaim.machineId) {
    return { ok: false, errorCode: 'wrong_machine_socket' };
  }
  if (params.command.claim.sessionId !== params.boundClaim.sessionId) {
    return { ok: false, errorCode: 'wrong_session' };
  }
  if (params.command.claim.operationId !== params.boundClaim.operationId) {
    return { ok: false, errorCode: 'wrong_operation' };
  }
  if (
    params.command.claim.operationClaimId
    !== params.boundClaim.operationClaimId
  ) {
    return { ok: false, errorCode: 'wrong_operation_claim' };
  }
  if (params.command.expectedRevision !== params.boundClaim.revision) {
    return { ok: false, errorCode: 'stale_revision' };
  }
  return { ok: true };
}

export type ExternalSessionOperationSocketBatchLimitResolutionV1 =
  | Readonly<{
      ok: true;
      limits: ExternalSessionOperationSocketBatchLimitsV1;
    }>
  | Readonly<{
      ok: false;
      errorCode: 'socket_capacity_insufficient';
    }>;

/**
 * Resolves the per-connection payload budget from the server's actual live
 * socket ceiling. Reserving the full envelope allowance guarantees the
 * returned serialized-byte ceiling is strictly smaller than that socket max.
 */
export function resolveExternalSessionOperationSocketBatchLimitsV1(
  paramsInput: Readonly<{
    socketMaxSerializedBytes: number;
    envelopeOverheadBytes: number;
    configuredMaxSerializedBytes: number;
    configuredMaxItems: number;
  }>,
): ExternalSessionOperationSocketBatchLimitResolutionV1 {
  const params = z.strictObject({
    socketMaxSerializedBytes: PositiveBoundSchema,
    envelopeOverheadBytes: PositiveBoundSchema,
    configuredMaxSerializedBytes: PositiveBoundSchema,
    configuredMaxItems: PositiveBoundSchema,
  }).parse(paramsInput);

  const socketPayloadCapacity =
    params.socketMaxSerializedBytes - params.envelopeOverheadBytes;
  if (socketPayloadCapacity < 1) {
    return { ok: false, errorCode: 'socket_capacity_insufficient' };
  }

  return {
    ok: true,
    limits: {
      maxItems: Math.min(
        params.configuredMaxItems,
        EXTERNAL_SESSION_OPERATION_SOCKET_MAX_BATCH_ITEMS_V1,
      ),
      maxSerializedBytes: Math.min(
        params.configuredMaxSerializedBytes,
        socketPayloadCapacity,
      ),
    },
  };
}

export type ExternalSessionOperationSocketBatchValidationV1 =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      errorCode: 'too_many_items' | 'serialized_bytes_exceeded';
    }>;

export function validateExternalSessionOperationSocketBatchV1(
  command: ExternalSessionOperationSocketCommandV1,
  limits: Readonly<{ maxItems: number; maxSerializedBytes: number }>,
): ExternalSessionOperationSocketBatchValidationV1 {
  if (command.kind !== 'batch') return { ok: true };
  if (command.items.length > limits.maxItems) {
    return { ok: false, errorCode: 'too_many_items' };
  }
  const serializedBytes = new TextEncoder().encode(JSON.stringify(command)).byteLength;
  if (serializedBytes > limits.maxSerializedBytes) {
    return { ok: false, errorCode: 'serialized_bytes_exceeded' };
  }
  return { ok: true };
}
