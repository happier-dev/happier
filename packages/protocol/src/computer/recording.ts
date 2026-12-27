import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ComputerTargetRequestV1Schema, ComputerTargetV1Schema, ComputerSourceIdentityV1Schema } from './v1.js';
import { RecordingSessionFieldsV1Schema, validateRecordingSessionV1, BrowserRecordingSessionMediaTargetV1Schema,
  BrowserRecordingRetentionClassV1Schema } from '../browser/recording/v1.js';
import { FilesystemPreparedExportSchema } from '../actions/filesystemActionFamily.js';

const ComputerRecordingDestinationV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('capture') }));

const ComputerRecordingSessionFieldsV1Schema = lazyZodSchema(() => z.strictObject({
  ...RecordingSessionFieldsV1Schema.shape,
  machineId: ComputerTargetRequestV1Schema.shape.machineId,
  sourceId: ComputerTargetRequestV1Schema.shape.machineId,
  sourceIdentity: ComputerSourceIdentityV1Schema,
  desktopKey: z.optional(ComputerTargetRequestV1Schema.shape.machineId),
  target: ComputerTargetV1Schema,
}));

export const ComputerRecordingSessionV1Schema = lazyZodSchema(() => z.union([
  z.extend(ComputerRecordingSessionFieldsV1Schema, { mediaTarget: BrowserRecordingSessionMediaTargetV1Schema })
    .check(z.superRefine(validateRecordingSessionV1)),
  z.extend(ComputerRecordingSessionFieldsV1Schema, { destination: ComputerRecordingDestinationV1Schema })
    .check(z.superRefine((recording, context) => validateRecordingSessionV1(recording, context, 'capture'))),
]));
export type ComputerRecordingSessionV1 = z.infer<typeof ComputerRecordingSessionV1Schema>;

const ComputerRecordingStartFieldsV1Schema = lazyZodSchema(() => z.extend(ComputerTargetRequestV1Schema, {
  durationMs: z.optional(z.int().check(z.positive())),
  retentionClass: z._default(z.optional(BrowserRecordingRetentionClassV1Schema), 'preSend'),
}));
export const ComputerRecordingVoiceStartOperandsV1Schema = lazyZodSchema(() =>
  z.strictObject({ durationMs: ComputerRecordingStartFieldsV1Schema.shape.durationMs }));
export const ComputerRecordingStartInputV1Schema = lazyZodSchema(() => z.union([
  z.extend(ComputerRecordingStartFieldsV1Schema, { mediaTarget: BrowserRecordingSessionMediaTargetV1Schema }),
  z.extend(ComputerRecordingStartFieldsV1Schema, { destination: ComputerRecordingDestinationV1Schema }),
]));
export const ComputerRecordingListInputV1Schema = ComputerTargetRequestV1Schema;
export const ComputerRecordingTargetInputV1Schema = lazyZodSchema(() => z.extend(ComputerTargetRequestV1Schema, {
  sourceId: ComputerTargetRequestV1Schema.shape.machineId,
}));
export const ComputerRecordingDiscardInputV1Schema = lazyZodSchema(() => z.extend(ComputerTargetRequestV1Schema, {
  recordingId: RecordingSessionFieldsV1Schema.shape.recordingId,
}));
export const ComputerRecordingIdInputV1Schema = lazyZodSchema(() => z.extend(ComputerRecordingDiscardInputV1Schema, {
  sourceId: ComputerRecordingTargetInputV1Schema.shape.sourceId,
}));
export const ComputerRecordingStopInputV1Schema = lazyZodSchema(() => z.extend(ComputerRecordingIdInputV1Schema, {
  expiresAtMs: RecordingSessionFieldsV1Schema.shape.expiresAtMs,
}));
export const ComputerRecordingSessionAttachInputV1Schema = lazyZodSchema(() => z.extend(ComputerRecordingIdInputV1Schema, {
  sessionId: z.optional(BrowserRecordingSessionMediaTargetV1Schema.shape.sessionId),
}));
export const ComputerRecordingDraftAttachInputV1Schema = lazyZodSchema(() => z.extend(ComputerRecordingDiscardInputV1Schema, {
  destination: z.strictObject({ kind: z.literal('draft') }),
}));
export const ComputerRecordingAttachInputV1Schema = lazyZodSchema(() => z.union([
  ComputerRecordingSessionAttachInputV1Schema, ComputerRecordingDraftAttachInputV1Schema,
]));
export const ComputerRecordingCapturePreparedV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true), status: z.literal('capturePrepared'), mimeType: RecordingSessionFieldsV1Schema.shape.mimeType,
  prepared: FilesystemPreparedExportSchema,
}));
export type ComputerRecordingCapturePreparedV1 = z.infer<typeof ComputerRecordingCapturePreparedV1Schema>;
