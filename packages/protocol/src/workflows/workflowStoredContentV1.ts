import { projectSharedActionFailureCauseV1 } from '../actions/actionFailureCauseV1.js';
import type { WorkflowStarterOriginV1 } from './workflowStarterOriginV1.js';
import { lazyZodSchema  } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createDecodedJsonValidationParseContext, projectNativeJsonValueForTransport, sameStrictJsonValue, isJsonObject, StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { parseSerializedJsonValue } from '../crypto/serializedJsonValue.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { WorkflowRunRevisionAttributionV1Schema } from './workflowRunStepSettingsV1.js';
import { StoredContentEnvelopeV1Schema } from '../automations/automationStoredContentEnvelopeV1.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { ASSIGNED_ISSUE_INPUT_V1, WorkflowAcceptedSnapshotListingV1Schema, WorkflowRunAcceptedContentV1Schema, WorkflowRunDisplaySummaryV1Schema, workflowRunStepNameKeyV1, type WorkflowAcceptedSnapshotListingV1, type WorkflowAcceptedSnapshotV1, type WorkflowMaterializedLeafV1, type WorkflowRunAcceptedContentV1, type WorkflowRunDisplaySummaryV1 } from './workflowDefinitionV1.js';
import { readInputPath } from '../inputs/inputPredicates.js';
import { TriageEntryRefV1Schema } from '../tasks/entryRefV1.js';
import { readWorkflowRunDisplayMetadataV1 } from './workflowRunDisplayMetadataV1.js';
import { WorkflowRunRevisionV1Schema, type WorkflowRunRevisionV1 } from './workflowRunRevisionV1.js';
import { WorkflowRunRevisionRecordV1Schema, type WorkflowRunRevisionRangeV1 } from './workflowRunStorageV1.js';
import { deriveWorkflowDestinationsV1 } from './workflowDestinationsV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowBlock } from './workflowV1.js';
import {
  WorkflowCheckpointEnvelopeV1Schema,
  WorkflowDecimalV1Schema,
  WorkflowFinalResultV1Schema,
  WorkflowInvocationRecordIdSchema,
  WorkflowInvocationFilmV1Schema,
  WorkflowSuiteAnswerRecordingResultV1Schema,
  WorkflowProgressEnvelopeV1Schema,
  WorkflowRunIdV1Schema,
  WorkflowRunDestinationProgressV1Schema,
  type WorkflowRunDestinationProgressV1,
  type WorkflowRunDestinationWriteV1,
  type WorkflowProgressEnvelopeV1,
} from './workflowProgressV1.js';

const WorkflowAccountIdV1Schema = preservedBoundedNfcString(191, 'Account ids');
const WorkflowStoredBindingBaseV1Schema = lazyZodSchema(() => z.object({
  v: z.literal(1),
  accountId: WorkflowAccountIdV1Schema,
  runId: WorkflowRunIdV1Schema,
}));

export const WorkflowAcceptedSnapshotStoredBindingV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowStoredBindingBaseV1Schema, {
  purpose: z.literal('accepted_snapshot'),
})));
export const WorkflowInvocationProgressStoredBindingV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowStoredBindingBaseV1Schema, {
  purpose: z.literal('invocation_progress'),
  recordId: WorkflowInvocationRecordIdSchema,
  sequence: WorkflowDecimalV1Schema,
  parentRecordId: z.nullable(WorkflowInvocationRecordIdSchema),
  memberOrdinal: WorkflowDecimalV1Schema,
  attempt: WorkflowDecimalV1Schema,
})));
export const WorkflowCheckpointStoredBindingV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowStoredBindingBaseV1Schema, {
  purpose: z.literal('checkpoint'),
})));
export const WorkflowFinalResultStoredBindingV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowStoredBindingBaseV1Schema, {
  purpose: z.literal('final_result'),
})));

export const WorkflowDisplaySummaryStoredBindingV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowStoredBindingBaseV1Schema, {
  purpose: z.literal('display_summary'),
})));

const WorkflowDestinationStoredBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowStoredBindingBaseV1Schema.shape,
  purpose: z.literal('run_destination'),
  ordinal: z.number().check(z.int(), z.nonnegative()),
}));

const WorkflowInvocationFilmStoredBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowStoredBindingBaseV1Schema.shape,
  purpose: z.literal('invocation_film'),
  recordId: WorkflowInvocationRecordIdSchema,
}));
type WorkflowInvocationFilmStoredBindingV1 = z.infer<typeof WorkflowInvocationFilmStoredBindingV1Schema>;
const WorkflowRunRevisionStoredBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowStoredBindingBaseV1Schema.shape,
  purpose: z.literal('run_revision'),
  revision: z.number().check(z.int(), z.positive()),
  recordId: WorkflowInvocationRecordIdSchema,
}));
type WorkflowRunRevisionStoredBindingV1 = z.infer<typeof WorkflowRunRevisionStoredBindingV1Schema>;

const WorkflowResultRecipientStoredBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowStoredBindingBaseV1Schema.shape,
  purpose: z.literal('result_recipient'),
}));
type WorkflowResultRecipientStoredBindingV1 = z.infer<typeof WorkflowResultRecipientStoredBindingV1Schema>;

/** The private report bytes use a different custody address from invocation film envelopes. */
export const WorkflowInvocationReportStoredBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowStoredBindingBaseV1Schema.shape,
  purpose: z.literal('invocation_report'),
  recordId: WorkflowInvocationRecordIdSchema,
}));
export type WorkflowInvocationReportStoredBindingV1 = z.infer<typeof WorkflowInvocationReportStoredBindingV1Schema>;

export const WorkflowStoredContentBindingV1Schema = lazyZodSchema(() => z.discriminatedUnion('purpose', [
  WorkflowAcceptedSnapshotStoredBindingV1Schema,
  WorkflowDisplaySummaryStoredBindingV1Schema,
  WorkflowInvocationProgressStoredBindingV1Schema,
  WorkflowInvocationFilmStoredBindingV1Schema,
  WorkflowCheckpointStoredBindingV1Schema,
  WorkflowDestinationStoredBindingV1Schema,
  WorkflowRunRevisionStoredBindingV1Schema,
  WorkflowFinalResultStoredBindingV1Schema,
  WorkflowResultRecipientStoredBindingV1Schema,
]));
export type WorkflowStoredContentBindingV1 = z.infer<typeof WorkflowStoredContentBindingV1Schema>;
export type WorkflowAcceptedSnapshotStoredBindingV1 = z.infer<typeof WorkflowAcceptedSnapshotStoredBindingV1Schema>;
export type WorkflowDisplaySummaryStoredBindingV1 = z.infer<typeof WorkflowDisplaySummaryStoredBindingV1Schema>;
export type WorkflowInvocationProgressStoredBindingV1 = z.infer<typeof WorkflowInvocationProgressStoredBindingV1Schema>;
export type WorkflowCheckpointStoredBindingV1 = z.infer<typeof WorkflowCheckpointStoredBindingV1Schema>;
export type WorkflowFinalResultStoredBindingV1 = z.infer<typeof WorkflowFinalResultStoredBindingV1Schema>;

// Only the protected representation uses schema indices. Runtime readers still
// see the exact Action contracts this Run admitted, regardless of host catalog.
function storeActionSchemas(leaves: readonly WorkflowMaterializedLeafV1[]) {
  const actionSchemas: JsonValue[] = [];
  const indicesByValue = new Map<JsonValue, number>();
  const indicesByEncoding = new Map<string, number>();
  const intern = (value: JsonValue): number => {
    const known = indicesByValue.get(value);
    if (known !== undefined) return known;
    const schema = StrictJsonValueSchema.parse(value);
    // Keep property order: it carries presentation in stored Workflow content.
    const encoded = JSON.stringify(schema);
    let index = indicesByEncoding.get(encoded);
    if (index === undefined) {
      index = actionSchemas.length;
      actionSchemas.push(schema);
      indicesByEncoding.set(encoded, index);
    }
    indicesByValue.set(value, index);
    return index;
  };
  return {
    actionSchemas,
    leaves: leaves.map(leaf => {
      if (!leaf.actionContract) return leaf;
      const { inputSchema, outputSchema, completion } = leaf.actionContract;
      return { ...leaf, actionContract: {
        ...leaf.actionContract,
        inputSchema: intern(inputSchema),
        outputSchema: intern(outputSchema),
        ...(isJsonObject(completion) && completion.terminalOutputSchema !== undefined
          ? { completion: { ...completion, terminalOutputSchema: intern(completion.terminalOutputSchema) } }
          : {}),
      } };
    }),
  };
}

function readStoredActionSchema(table: readonly JsonValue[], index: JsonValue): JsonValue | undefined {
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? table[index] : undefined;
}

function hasStoredActionSchemaReferences(leaves: readonly WorkflowMaterializedLeafV1[], table: readonly JsonValue[]): boolean {
  return leaves.every(({ actionContract }) => {
    if (!actionContract) return true;
    const completion = actionContract.completion;
    return readStoredActionSchema(table, actionContract.inputSchema) !== undefined
      && readStoredActionSchema(table, actionContract.outputSchema) !== undefined
      && (!isJsonObject(completion) || completion.terminalOutputSchema === undefined
        || readStoredActionSchema(table, completion.terminalOutputSchema) !== undefined);
  });
}

function restoreStoredActionLeaves(leaves: readonly WorkflowMaterializedLeafV1[], table: readonly JsonValue[]): WorkflowMaterializedLeafV1[] {
  return leaves.map(leaf => {
    if (!leaf.actionContract) return leaf;
    const { inputSchema, outputSchema, completion } = leaf.actionContract;
    return { ...leaf, actionContract: {
      ...leaf.actionContract,
      // The payload validator checked the references before opening.
      inputSchema: readStoredActionSchema(table, inputSchema)!,
      outputSchema: readStoredActionSchema(table, outputSchema)!,
      ...(isJsonObject(completion) && completion.terminalOutputSchema !== undefined
        ? { completion: { ...completion, terminalOutputSchema: readStoredActionSchema(table, completion.terminalOutputSchema)! } }
        : {}),
    } };
  });
}

function workflowAcceptedSnapshotStoredPayloadSchema<T extends z.core.$ZodType, S extends z.core.$ZodType>(content: T, actionSchemas: S) {
  return z.strictObject({ v: z.literal(2), binding: WorkflowAcceptedSnapshotStoredBindingV1Schema, content, actionSchemas });
}

const WorkflowAcceptedSnapshotStoredPayloadV1Schema = lazyZodSchema(() =>
  workflowAcceptedSnapshotStoredPayloadSchema(WorkflowRunAcceptedContentV1Schema, z.array(StrictJsonValueSchema)));
const WorkflowAcceptedSnapshotStoredHeaderV1Schema = lazyZodSchema(() =>
  createStoredReadSchema(workflowAcceptedSnapshotStoredPayloadSchema(z.unknown(), z.unknown())));

type LastAcceptedContentV1 = {
  checked?: Readonly<{
    rawContent: unknown;
    rawActionSchemas: unknown;
    content: WorkflowRunAcceptedContentV1;
    actionSchemas: JsonValue[];
  }>;
};

function parsePlainAcceptedSnapshotForBatch(
  value: unknown,
  parseContext: z.core.ParseContext<z.core.$ZodIssue>,
  last: LastAcceptedContentV1,
): ParsedWorkflowStoredPayloadV1 | null {
  const header = WorkflowAcceptedSnapshotStoredHeaderV1Schema.safeParse(value, parseContext);
  if (!header.success) return null;
  const { content: rawContent, actionSchemas: rawActionSchemas } = header.data;
  let checked = last.checked;
  if (!checked || !sameStrictJsonValue(rawContent, checked.rawContent) || !sameStrictJsonValue(rawActionSchemas, checked.rawActionSchemas, { compareObjectKeyOrder: true })) {
    const parsed = createStoredReadSchema(WorkflowAcceptedSnapshotStoredPayloadV1Schema).safeParse(value, parseContext);
    if (!parsed.success || !hasStoredActionSchemaReferences(parsed.data.content.materializedLeaves, parsed.data.actionSchemas)) return null;
    last.checked = checked = { rawContent, rawActionSchemas, content: parsed.data.content, actionSchemas: parsed.data.actionSchemas };
  }
  return { purpose: 'accepted_snapshot', payload: { ...header.data, content: checked.content, actionSchemas: checked.actionSchemas } };
}

// Run lists read the same authenticated payload through the listed facts only.
const WorkflowAcceptedSnapshotListingStoredPayloadV1Schema = lazyZodSchema(() =>
  workflowAcceptedSnapshotStoredPayloadSchema(WorkflowAcceptedSnapshotListingV1Schema, z.array(z.unknown())));
const WorkflowDisplaySummaryStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), binding: WorkflowDisplaySummaryStoredBindingV1Schema,
  content: WorkflowRunDisplaySummaryV1Schema,
}));
const WorkflowInvocationProgressStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), binding: WorkflowInvocationProgressStoredBindingV1Schema,
  content: WorkflowProgressEnvelopeV1Schema,
}));
// Answer recording requires a Suite Run. Its root can hold answers, while a Test film uses its own invocation.
const WorkflowInvocationAttachmentV1Schema = lazyZodSchema(() => z.union([
  WorkflowInvocationFilmV1Schema,
  z.strictObject({ status: z.literal('suite_answers'), recording: WorkflowSuiteAnswerRecordingResultV1Schema }),
]));
type WorkflowInvocationAttachmentV1 = z.infer<typeof WorkflowInvocationAttachmentV1Schema>;

const WorkflowInvocationFilmStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), binding: WorkflowInvocationFilmStoredBindingV1Schema,
  content: WorkflowInvocationAttachmentV1Schema,
}));
const WorkflowDestinationStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), binding: WorkflowDestinationStoredBindingV1Schema,
  content: WorkflowRunDestinationProgressV1Schema,
}));
const WorkflowCheckpointStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), binding: WorkflowCheckpointStoredBindingV1Schema,
  content: WorkflowCheckpointEnvelopeV1Schema,
}));
const WorkflowRunRevisionStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), binding: WorkflowRunRevisionStoredBindingV1Schema,
  content: WorkflowRunRevisionV1Schema,
  actionSchemas: z.array(StrictJsonValueSchema),
}));
const WorkflowFinalResultStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), binding: WorkflowFinalResultStoredBindingV1Schema,
  content: WorkflowFinalResultV1Schema,
}));

const WorkflowResultRecipientStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  binding: WorkflowResultRecipientStoredBindingV1Schema,
  content: z.strictObject({ runId: WorkflowRunIdV1Schema, recipientSessionId: z.string().check(z.minLength(1)) }),
}));

// Accepted Runs freeze complete Action contracts and can exceed Automation's
// per-field budget. Their complete requests use the HTTP transport's body limit.
export const WorkflowStoredContentEnvelopeV1Schema = lazyZodSchema(() => StoredContentEnvelopeV1Schema);
export type WorkflowStoredContentEnvelopeV1 = z.infer<typeof WorkflowStoredContentEnvelopeV1Schema>;

export type WorkflowStoredContentOpenFailureV1 =
  | Readonly<{ kind: 'materialUnavailable' }>
  | Readonly<{ kind: 'payloadInvalid' }>
  | Readonly<{ kind: 'contentInvalid' }>
  | Readonly<{ kind: 'modeMismatch' }>
  | Readonly<{ kind: 'bindingMismatch' }>;

/** Content that opened but no longer satisfies its schema is development history,
 * not missing device key material. All stored Workflow readers share this decision. */
export function workflowStoredContentReadErrorCodeV1(failure: WorkflowStoredContentOpenFailureV1): 'history_not_readable' | 'content_unavailable' {
  return failure.kind === 'payloadInvalid' ? 'history_not_readable' : 'content_unavailable';
}
export type WorkflowStoredContentOuterValidationV1 =
  | Readonly<{ kind: 'available'; envelope: WorkflowStoredContentEnvelopeV1 }>
  | Exclude<WorkflowStoredContentOpenFailureV1, Readonly<{ kind: 'materialUnavailable' }>>;

type WorkflowStoredEnvelopeSealModeV1 =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{
      mode: 'e2ee'; runDataKey: Uint8Array;
      randomBytes: (length: number) => Uint8Array;
    }>;

// Development direct cut: Account-derived ciphertext is intentionally not readable.
export const WORKFLOW_RUN_CIPHERTEXT_PREFIX = 'wfr1:';
function readWorkflowRunCiphertextEncoding(ciphertext: string): string | null {
  if (!ciphertext.startsWith(WORKFLOW_RUN_CIPHERTEXT_PREFIX)) return null;
  const encoded = ciphertext.slice(WORKFLOW_RUN_CIPHERTEXT_PREFIX.length);
  const length = readCanonicalPaddedBase64DecodedLength(encoded);
  if (length === null || length < tweetnacl.secretbox.nonceLength + tweetnacl.secretbox.overheadLength) return null;
  return encoded;
}

function isWorkflowRunDataKey(key: unknown): key is Uint8Array {
  return key instanceof Uint8Array && key.byteLength === tweetnacl.secretbox.keyLength;
}

// Carry the purpose together with its admitted payload; public openers can
// narrow this union without admitting the content a second time.
type ParsedWorkflowStoredPayloadV1 =
  | Readonly<{ purpose: 'accepted_snapshot'; payload: z.infer<typeof WorkflowAcceptedSnapshotStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'accepted_snapshot_listing'; payload: z.infer<typeof WorkflowAcceptedSnapshotListingStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'display_summary'; payload: z.infer<typeof WorkflowDisplaySummaryStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'invocation_progress'; payload: z.infer<typeof WorkflowInvocationProgressStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'invocation_film'; payload: z.infer<typeof WorkflowInvocationFilmStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'run_destination'; payload: z.infer<typeof WorkflowDestinationStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'checkpoint'; payload: z.infer<typeof WorkflowCheckpointStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'run_revision'; payload: z.infer<typeof WorkflowRunRevisionStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'final_result'; payload: z.infer<typeof WorkflowFinalResultStoredPayloadV1Schema> }>
  | Readonly<{ purpose: 'result_recipient'; payload: z.infer<typeof WorkflowResultRecipientStoredPayloadV1Schema> }>;

function parsePayloadForBinding(
  binding: WorkflowStoredContentBindingV1,
  value: unknown,
  storedRead = false,
  listing = false,
  parseContext?: z.core.ParseContext<z.core.$ZodIssue>,
  lastAcceptedContent?: LastAcceptedContentV1,
): ParsedWorkflowStoredPayloadV1 | null {
  switch (binding.purpose) {
    case 'accepted_snapshot': {
      if (listing) {
        const parsed = createStoredReadSchema(WorkflowAcceptedSnapshotListingStoredPayloadV1Schema).safeParse(value, parseContext);
        return parsed.success ? { purpose: 'accepted_snapshot_listing', payload: parsed.data } : null;
      }
      if (lastAcceptedContent && parseContext) {
        return parsePlainAcceptedSnapshotForBatch(value, parseContext, lastAcceptedContent);
      }
      const parsed = (storedRead ? createStoredReadSchema(WorkflowAcceptedSnapshotStoredPayloadV1Schema) : WorkflowAcceptedSnapshotStoredPayloadV1Schema).safeParse(value, parseContext);
      return parsed.success && hasStoredActionSchemaReferences(parsed.data.content.materializedLeaves, parsed.data.actionSchemas)
        ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
    case 'display_summary': {
      const parsed = (storedRead ? createStoredReadSchema(WorkflowDisplaySummaryStoredPayloadV1Schema) : WorkflowDisplaySummaryStoredPayloadV1Schema).safeParse(value, parseContext);
      return parsed.success ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
    case 'invocation_progress': {
      const parsed = (storedRead ? createStoredReadSchema(WorkflowInvocationProgressStoredPayloadV1Schema) : WorkflowInvocationProgressStoredPayloadV1Schema).safeParse(value, parseContext);
      if (!parsed.success || parsed.data.content.attempt !== parsed.data.binding.attempt) return null;
      if (parsed.data.binding.attempt === '0'
        && parsed.data.content.logicalInvocationRecordId !== parsed.data.binding.recordId) return null;
      return { purpose: binding.purpose, payload: parsed.data };
    }
    case 'invocation_film': {
      const parsed = (storedRead ? createStoredReadSchema(WorkflowInvocationFilmStoredPayloadV1Schema) : WorkflowInvocationFilmStoredPayloadV1Schema).safeParse(value, parseContext);
      return parsed.success ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
    case 'run_destination': {
      const parsed = (storedRead ? createStoredReadSchema(WorkflowDestinationStoredPayloadV1Schema) : WorkflowDestinationStoredPayloadV1Schema).safeParse(value, parseContext);
      return parsed.success ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
    case 'checkpoint': {
      const parsed = (storedRead ? createStoredReadSchema(WorkflowCheckpointStoredPayloadV1Schema) : WorkflowCheckpointStoredPayloadV1Schema).safeParse(value, parseContext);
      return parsed.success ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
    case 'run_revision': {
      const parsed = (storedRead ? createStoredReadSchema(WorkflowRunRevisionStoredPayloadV1Schema) : WorkflowRunRevisionStoredPayloadV1Schema).safeParse(value, parseContext);
      return parsed.success && hasStoredActionSchemaReferences(parsed.data.content.insertedLeaves ?? [], parsed.data.actionSchemas)
        ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
    case 'result_recipient': {
      const parsed = WorkflowResultRecipientStoredPayloadV1Schema.safeParse(value, parseContext);
      return parsed.success && parsed.data.content.runId === parsed.data.binding.runId
        ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
    case 'final_result': {
      const parsed = (storedRead ? createStoredReadSchema(WorkflowFinalResultStoredPayloadV1Schema) : WorkflowFinalResultStoredPayloadV1Schema).safeParse(value, parseContext);
      return parsed.success ? { purpose: binding.purpose, payload: parsed.data } : null;
    }
  }
}

function sameBinding(left: WorkflowStoredContentBindingV1, right: WorkflowStoredContentBindingV1): boolean {
  return sameStrictJsonValue(left, right);
}

type WorkflowStoredEnvelopeInputV1 = Readonly<{ envelope: unknown }> | Readonly<{ serializedEnvelope: string }>;

type WorkflowStoredEnvelopeValidationScopeV1 = Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowStoredContentBindingV1; allowReviewUpdateAttribution?: boolean;
}>;

export function validateWorkflowStoredEnvelopeOuterForModeV1(
  params: WorkflowStoredEnvelopeValidationScopeV1 & WorkflowStoredEnvelopeInputV1,
): WorkflowStoredContentOuterValidationV1 {
  return validateWorkflowStoredEnvelopeOuterForMode(params);
}

/** Consecutive Runs of one Workflow can share their complete accepted content.
 * Reuse only that plain payload check. Each Run still admits its own binding. */
export function createWorkflowStoredEnvelopeBatchValidatorV1() {
  const lastAcceptedContent: LastAcceptedContentV1 = {};
  return (params: WorkflowStoredEnvelopeValidationScopeV1 & Readonly<{ serializedEnvelope: string }>) =>
    validateWorkflowStoredEnvelopeOuterForMode(params, lastAcceptedContent);
}

function validateWorkflowStoredEnvelopeOuterForMode(
  params: WorkflowStoredEnvelopeValidationScopeV1 & WorkflowStoredEnvelopeInputV1,
  lastAcceptedContent?: LastAcceptedContentV1,
): WorkflowStoredContentOuterValidationV1 {
  const validated = readWorkflowStoredEnvelopeOuterForModeV1(
    {
      ...params, rejectReviewUpdateAttribution: params.allowReviewUpdateAttribution !== true,
      ...('serializedEnvelope' in params ? { decodedJsonValidationOnly: true, lastAcceptedContent } : {}),
    },
  );
  return validated.kind === 'available'
    ? { kind: 'available', envelope: validated.envelope }
    : validated;
}

type ReadWorkflowStoredEnvelopeOuterV1 =
  | Readonly<{ kind: 'available'; envelope: Extract<WorkflowStoredContentEnvelopeV1, { t: 'plain' }>; encoded: null; payload: ParsedWorkflowStoredPayloadV1 }>
  | Readonly<{ kind: 'available'; envelope: Extract<WorkflowStoredContentEnvelopeV1, { t: 'encrypted' }>; encoded: string; binding: WorkflowStoredContentBindingV1 }>
  | Exclude<WorkflowStoredContentOuterValidationV1, { kind: 'available' }>;

// The outer check needs only canonical spelling and length. Decode at open.
function readWorkflowStoredEnvelopeOuterForModeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowStoredContentBindingV1; listing?: boolean;
  decodedJsonValidationOnly?: boolean;
  rejectReviewUpdateAttribution?: boolean;
  lastAcceptedContent?: LastAcceptedContentV1;
}> & WorkflowStoredEnvelopeInputV1): ReadWorkflowStoredEnvelopeOuterV1 {
  const binding = WorkflowStoredContentBindingV1Schema.safeParse(params.binding);
  const parseContext = params.decodedJsonValidationOnly && 'serializedEnvelope' in params
    ? createDecodedJsonValidationParseContext()
    : undefined;
  const envelope = 'serializedEnvelope' in params
    ? parseSerializedWorkflowStoredEnvelopeV1(params.serializedEnvelope, parseContext, params.rejectReviewUpdateAttribution)
    : parseWorkflowStoredEnvelopeValueV1(params.envelope, undefined, params.rejectReviewUpdateAttribution);
  if (!binding.success || !envelope) return { kind: 'contentInvalid' };
  if ((params.mode === 'plain' && envelope.t !== 'plain')
    || (params.mode === 'e2ee' && envelope.t !== 'encrypted')) {
    return { kind: 'modeMismatch' };
  }
  if (envelope.t === 'encrypted') {
    const encoded = readWorkflowRunCiphertextEncoding(envelope.c);
    return encoded !== null
      ? { kind: 'available', envelope, encoded, binding: binding.data } : { kind: 'contentInvalid' };
  }
  const payload = parsePayloadForBinding(binding.data, envelope.v, true, params.listing, parseContext, params.lastAcceptedContent);
  if (!payload) return { kind: 'payloadInvalid' };
  return sameBinding(payload.payload.binding, binding.data)
    ? { kind: 'available', envelope, encoded: null, payload }
    : { kind: 'bindingMismatch' };
}

function sealWorkflowStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowStoredContentBindingV1; payload: unknown;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  const binding = WorkflowStoredContentBindingV1Schema.parse(params.binding);
  const payload = parsePayloadForBinding(binding, params.payload);
  if (!payload) throw new TypeError('Invalid Workflow stored content payload');
  if (params.mode === 'plain') {
    return WorkflowStoredContentEnvelopeV1Schema.parse({ t: 'plain', v: payload.payload });
  }
  if (!isWorkflowRunDataKey(params.runDataKey)) throw new TypeError('Workflow run data key must be 32 bytes');
  const nonce = params.randomBytes(tweetnacl.secretbox.nonceLength);
  if (nonce.length !== tweetnacl.secretbox.nonceLength) throw new TypeError('Invalid Workflow encryption nonce');
  // Content is not an identity digest: schema property order carries the author's presentation.
  const boxed = tweetnacl.secretbox(new TextEncoder().encode(JSON.stringify(payload.payload)), nonce, params.runDataKey);
  const bytes = new Uint8Array(nonce.length + boxed.length);
  bytes.set(nonce); bytes.set(boxed, nonce.length);
  return WorkflowStoredContentEnvelopeV1Schema.parse({
    t: 'encrypted',
    c: WORKFLOW_RUN_CIPHERTEXT_PREFIX + encodeBase64(bytes),
  });
}

function openWorkflowStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowStoredContentBindingV1;
  envelope: unknown; runDataKey?: Uint8Array; listing?: boolean;
}>): Readonly<{ kind: 'available'; payload: ParsedWorkflowStoredPayloadV1 }> | WorkflowStoredContentOpenFailureV1 {
  const outer = readWorkflowStoredEnvelopeOuterForModeV1(params);
  if (outer.kind !== 'available') return outer;
  let rawPayload: unknown;
  if (outer.encoded === null) {
    return { kind: 'available', payload: outer.payload };
  } else {
    if (params.runDataKey === undefined) return { kind: 'materialUnavailable' };
    if (!isWorkflowRunDataKey(params.runDataKey)) return { kind: 'contentInvalid' };
    const bytes = decodeBase64(outer.encoded);
    const opened = tweetnacl.secretbox.open(bytes.subarray(tweetnacl.secretbox.nonceLength),
      bytes.subarray(0, tweetnacl.secretbox.nonceLength), params.runDataKey);
    if (!opened) return { kind: 'contentInvalid' };
    try { rawPayload = parseSerializedJsonValue(new TextDecoder().decode(opened)); }
    catch { return { kind: 'contentInvalid' }; }
  }
  const payload = parsePayloadForBinding(outer.binding, rawPayload, true, params.listing);
  if (!payload) return { kind: 'payloadInvalid' };
  if (!sameBinding(payload.payload.binding, outer.binding)) return { kind: 'bindingMismatch' };
  return { kind: 'available', payload };
}

export function sealWorkflowAcceptedSnapshotStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowAcceptedSnapshotStoredBindingV1;
  acceptedSnapshot: WorkflowRunAcceptedContentV1;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  const { leaves, actionSchemas } = storeActionSchemas(params.acceptedSnapshot.materializedLeaves);
  return sealWorkflowStoredEnvelopeV1({
    ...params, payload: {
      v: 2, binding: params.binding, content: { ...params.acceptedSnapshot, materializedLeaves: leaves }, actionSchemas,
    },
  });
}
export function openWorkflowRunAcceptedContentStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowAcceptedSnapshotStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: WorkflowRunAcceptedContentV1 }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  if (opened.payload.purpose !== 'accepted_snapshot') return { kind: 'contentInvalid' };
  const { content, actionSchemas } = opened.payload.payload;
  return { kind: 'available', content: { ...content, materializedLeaves: restoreStoredActionLeaves(content.materializedLeaves, actionSchemas) } };
}

/** Machine execution and replay consume only Machine-admitted snapshots. */
export function openWorkflowAcceptedSnapshotStoredEnvelopeV1(
  params: Parameters<typeof openWorkflowRunAcceptedContentStoredEnvelopeV1>[0],
): Readonly<{ kind: 'available'; content: WorkflowAcceptedSnapshotV1 }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowRunAcceptedContentStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  return opened.content.machineId === null ? { kind: 'contentInvalid' } : { kind: 'available', content: opened.content };
}

/** Run lists: the authenticated accepted facts a row shows, without admitting the frozen program. */
export function openWorkflowAcceptedSnapshotListingStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowAcceptedSnapshotStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: WorkflowAcceptedSnapshotListingV1 }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1({ ...params, listing: true });
  if (opened.kind !== 'available') return opened;
  return opened.payload.purpose === 'accepted_snapshot_listing'
    ? { kind: 'available' as const, content: opened.payload.payload.content }
    : { kind: 'contentInvalid' as const };
}

/** The Team a Run's own content names, opened with the key that would go to its members. Undefined when it names none or this key doesn't open it. */
export function openWorkflowRunSealedTeamIdV1(params: Readonly<{
  runCrypto: Readonly<{ mode: 'plain' | 'e2ee'; runDataKey?: Uint8Array }>; accountId: string; runId: string; acceptedEnvelope: unknown;
}>): string | undefined {
  const { accountId, runId, acceptedEnvelope } = params;
  const opened = typeof acceptedEnvelope === 'string' ? openWorkflowAcceptedSnapshotListingStoredEnvelopeV1({
    mode: params.runCrypto.mode, runDataKey: params.runCrypto.runDataKey,
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
  }) : null;
  return opened?.kind === 'available' ? opened.content.visibleTeamId : undefined;
}

/** The row facts a Run list shows, derived once from the admitted snapshot. */
/** Every named step and lane the frozen program can hold, keyed as `authoredContext` resolves an invocation path. */
function projectWorkflowRunStepNamesV1(snapshot: WorkflowRunAcceptedContentV1): NonNullable<WorkflowRunDisplaySummaryV1['stepNames']> {
  const steps: Record<string, { kind: string; name: string }> = {};
  const lanes: Record<string, string> = {};
  const visit = (blocks: readonly WorkflowBlock[], chain: readonly string[], refs: ReadonlySet<string>) => {
    for (const block of walkWorkflowBlocks(blocks)) {
      const name = block.name?.trim();
      if (name) steps[workflowRunStepNameKeyV1(chain, block.id)] = { kind: block.kind, name };
      if (block.kind === 'parallel') for (const branch of block.branches) {
        const lane = branch.name?.trim();
        if (lane) lanes[workflowRunStepNameKeyV1(chain, block.id, branch.id)] = lane;
      }
      if (block.kind === 'workflow' && !refs.has(block.workflowRef)) {
        const child = snapshot.frozenChildren[block.workflowRef];
        if (child) visit(workflowDefinitionInvocationBlocksV1(child), [...chain, block.id], new Set([...refs, block.workflowRef]));
      }
    }
  };
  visit(workflowDefinitionInvocationBlocksV1(snapshot.definition), [], new Set());
  return { steps, lanes };
}

export function projectWorkflowRunDisplaySummaryV1(snapshot: WorkflowRunAcceptedContentV1): WorkflowRunDisplaySummaryV1 {
  const listed = WorkflowAcceptedSnapshotListingV1Schema.parse(snapshot);
  const assignedIssue = snapshot.inputs[ASSIGNED_ISSUE_INPUT_V1];
  const entry = TriageEntryRefV1Schema.safeParse(readInputPath(assignedIssue, 'entryRef'));
  const entryIdentifier = readInputPath(assignedIssue, 'issueIdentifier');
  return WorkflowRunDisplaySummaryV1Schema.parse({
    ...(entry.success ? { entryRef: entry.data,
      ...(typeof entryIdentifier === 'string' && entryIdentifier.length > 0 ? { entryIdentifier } : {}) } : {}),
    stepNames: projectWorkflowRunStepNamesV1(snapshot),
    targetSessionIds: listed.targetSessionIds ?? deriveWorkflowDestinationsV1({ definition: snapshot.definition,
      materializedLeaves: snapshot.materializedLeaves, originSessionId: 'origin' in snapshot ? snapshot.origin?.originSessionId : undefined }).targetSessionIds,
    startedBy: listed.startedBy, authoredDefinition: listed.authoredDefinition,
    metadata: readWorkflowRunDisplayMetadataV1({ ...listed, accepted: snapshot }, undefined, { fallback: false }),
    source: listed.source, machineId: listed.machineId, workspaceTarget: listed.workspaceTarget,
    ...(listed.origin ? { origin: listed.origin } : {}),
    ...(listed.visibleTeamId ? { visibleTeamId: listed.visibleTeamId } : {}),
  });
}

export function sealWorkflowRunDisplaySummaryStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowDisplaySummaryStoredBindingV1;
  displaySummary: WorkflowRunDisplaySummaryV1;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  return sealWorkflowStoredEnvelopeV1({
    ...params, payload: { v: 2, binding: params.binding, content: params.displaySummary },
  });
}
export function openWorkflowRunDisplaySummaryStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowDisplaySummaryStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: WorkflowRunDisplaySummaryV1 }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  return opened.payload.purpose === 'display_summary'
    ? { kind: 'available' as const, content: opened.payload.payload.content }
    : { kind: 'contentInvalid' as const };
}

/**
 * The one admission writer shape: the accepted snapshot and its row display
 * summary, sealed under the same Run data key (cf. Session metadata beside
 * `displayProjectionV1`).
 */
export function sealWorkflowRunAcceptedEnvelopesV1(params: Readonly<{
  accountId: string; runId: string; acceptedSnapshot: WorkflowRunAcceptedContentV1;
}> & WorkflowStoredEnvelopeSealModeV1): Readonly<{ acceptedEnvelope: string; displayEnvelope: string; hasCleanup: boolean; starterOrigin?: WorkflowStarterOriginV1 }> {
  const { accountId, runId, acceptedSnapshot } = params;
  const hasCleanup = [acceptedSnapshot.authoredDefinition, ...Object.values(acceptedSnapshot.frozenChildren)]
    .some(definition => Boolean(definition.alwaysAtEnd?.length)
      || walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
        .some(block => block.kind === 'group' && Boolean(block.always?.length)));
  return {
    hasCleanup,
    ...(acceptedSnapshot.authoredDefinition.starterOrigin === undefined ? {}
      : { starterOrigin: acceptedSnapshot.authoredDefinition.starterOrigin }),
    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...params, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    })),
    displayEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunDisplaySummaryStoredEnvelopeV1({
      ...params, binding: { v: 1, purpose: 'display_summary', accountId, runId },
      displaySummary: projectWorkflowRunDisplaySummaryV1(params.acceptedSnapshot),
    })),
  };
}

export function sealWorkflowProgressStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowInvocationProgressStoredBindingV1;
  progress: z.infer<typeof WorkflowProgressEnvelopeV1Schema>;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  // Invocation progress and its data key can be shared. The requester can resolve
  // the exact private failure again through the retained child Run.
  const reason = params.progress.reason;
  const cause = reason?.failureCause;
  if (reason && cause && 'connectedAccountTarget' in cause) {
    const failureCause = projectSharedActionFailureCauseV1(cause);
    return sealWorkflowStoredEnvelopeV1({
      ...params, payload: { v: 2, binding: params.binding,
        content: { ...params.progress, reason: { ...reason, failureCause } } },
    });
  }
  return sealWorkflowStoredEnvelopeV1({
    ...params, payload: { v: 2, binding: params.binding, content: params.progress },
  });
}
export function openWorkflowProgressStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowInvocationProgressStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: z.infer<typeof WorkflowProgressEnvelopeV1Schema> }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  return opened.payload.purpose === 'invocation_progress'
    ? { kind: 'available' as const, content: opened.payload.payload.content }
    : { kind: 'contentInvalid' as const };
}

export function sealWorkflowInvocationFilmStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowInvocationFilmStoredBindingV1;
  film: WorkflowInvocationAttachmentV1;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  return sealWorkflowStoredEnvelopeV1({
    ...params, payload: { v: 2, binding: params.binding, content: params.film },
  });
}

export function openWorkflowInvocationFilmStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowInvocationFilmStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: WorkflowInvocationAttachmentV1 }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  return opened.payload.purpose === 'invocation_film'
    ? { kind: 'available', content: opened.payload.payload.content }
    : { kind: 'contentInvalid' };
}

function digestWorkflowDestinations(destinations: readonly WorkflowRunDestinationProgressV1[]): string {
  return bytesToHex(sha256(new TextEncoder().encode(createCanonicalJsonSigningInput(destinations))));
}

export function sealWorkflowDestinationProgressV1(params: Readonly<{
  accountId: string;
  runId: string;
  ordinal: number;
  content: WorkflowRunDestinationProgressV1;
}> & WorkflowStoredEnvelopeSealModeV1): string {
  const { accountId, runId, ordinal, content } = params;
  const binding = { v: 1 as const, purpose: 'run_destination' as const, accountId, runId, ordinal };
  return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowStoredEnvelopeV1({
    ...params, binding, payload: { v: 2, binding, content },
  }));
}

export function prepareWorkflowDestinationPublicationV1(params: Readonly<{
  accountId: string;
  runId: string;
  progress: WorkflowProgressEnvelopeV1;
  previous?: WorkflowProgressEnvelopeV1;
  changedDestinationOrdinals?: readonly number[];
}> & WorkflowStoredEnvelopeSealModeV1): Readonly<{
  progress: WorkflowProgressEnvelopeV1;
  destinationWrites: readonly WorkflowRunDestinationWriteV1[];
}> {
  const { progress, previous, changedDestinationOrdinals } = params;
  const stepProgress = progress.stepProgress;
  if (!stepProgress?.destinations) return { progress, destinationWrites: [] };
  const { destinations, ...counts } = stepProgress;
  const old = previous?.destinationSnapshotDigest ? previous.stepProgress?.destinations : undefined;
  if (old && old.length !== destinations.length) throw new Error('workflow_destination_catalog_changed');
  const sealOrdinal = (ordinal: number): WorkflowRunDestinationWriteV1 => ({
    ordinal, contentEnvelope: sealWorkflowDestinationProgressV1({ ...params, ordinal, content: destinations[ordinal]! }),
  });
  const destinationWrites = old && changedDestinationOrdinals !== undefined
    ? [...new Set(changedDestinationOrdinals)]
      .filter((ordinal) => Number.isInteger(ordinal) && ordinal >= 0 && ordinal < destinations.length)
      .sort((left, right) => left - right)
      .flatMap((ordinal) => sameStrictJsonValue(old[ordinal], destinations[ordinal]) ? [] : [sealOrdinal(ordinal)])
    : destinations.flatMap((content, ordinal) => sameStrictJsonValue(old?.[ordinal], content) ? [] : [sealOrdinal(ordinal)]);
  return {
    progress: { ...progress, stepProgress: counts, destinationSnapshotDigest: old && destinationWrites.length === 0
      ? previous?.destinationSnapshotDigest : digestWorkflowDestinations(destinations) },
    destinationWrites,
  };
}

/** Open a root and its same-snapshot rows together. The sealed digest detects mixed revisions and omissions. */
export function openWorkflowProgressSnapshotV1(params: Parameters<typeof openWorkflowProgressStoredEnvelopeV1>[0]
  & Readonly<{ destinationEnvelopes?: unknown }>): ReturnType<typeof openWorkflowProgressStoredEnvelopeV1> {
  const opened = openWorkflowProgressStoredEnvelopeV1(params);
  if (opened.kind !== 'available' || opened.content.destinationSnapshotDigest === undefined) return opened;
  const { destinationSnapshotDigest, stepProgress, ...root } = opened.content;
  if (root.blockKind !== 'root' || !stepProgress || stepProgress.destinations !== undefined) return { kind: 'payloadInvalid' };
  const { accountId, runId } = params.binding;
  const envelopes = params.destinationEnvelopes;
  if (envelopes !== undefined && !Array.isArray(envelopes)) return { kind: 'contentInvalid' };
  const destinations: WorkflowRunDestinationProgressV1[] = [];
  for (const [ordinal, raw] of (envelopes ?? []).entries()) {
    const row = openWorkflowStoredEnvelopeV1({ ...params, envelope: parseWorkflowStoredContentEnvelopeV1(raw),
      binding: { v: 1, purpose: 'run_destination', accountId, runId, ordinal } });
    if (row.kind !== 'available') return row;
    if (row.payload.purpose !== 'run_destination') return { kind: 'contentInvalid' };
    destinations.push(row.payload.payload.content);
  }
  if (digestWorkflowDestinations(destinations) !== destinationSnapshotDigest) return { kind: 'contentInvalid' };
  return { kind: 'available', content: { ...root, destinationSnapshotDigest, stepProgress: { ...stepProgress, destinations } } };
}

export function sealWorkflowCheckpointStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowCheckpointStoredBindingV1;
  checkpoint: z.infer<typeof WorkflowCheckpointEnvelopeV1Schema>;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  return sealWorkflowStoredEnvelopeV1({
    ...params, payload: { v: 2, binding: params.binding, content: params.checkpoint },
  });
}
export function openWorkflowCheckpointStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowCheckpointStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: z.infer<typeof WorkflowCheckpointEnvelopeV1Schema> }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  return opened.payload.purpose === 'checkpoint'
    ? { kind: 'available' as const, content: opened.payload.payload.content }
    : { kind: 'contentInvalid' as const };
}

export function sealWorkflowRunRevisionStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowRunRevisionStoredBindingV1;
  revision: WorkflowRunRevisionV1;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  const { leaves, actionSchemas } = storeActionSchemas(params.revision.insertedLeaves ?? []);
  const content = params.revision.insertedLeaves ? { ...params.revision, insertedLeaves: leaves } : params.revision;
  return sealWorkflowStoredEnvelopeV1({
    ...params, payload: { v: 2, binding: params.binding, content: projectNativeJsonValueForTransport(content), actionSchemas },
  });
}
export function openWorkflowRunRevisionStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowRunRevisionStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: WorkflowRunRevisionV1 }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  if (opened.payload.purpose !== 'run_revision') return { kind: 'contentInvalid' };
  const { content, actionSchemas } = opened.payload.payload;
  return { kind: 'available', content: content.insertedLeaves
    ? { ...content, insertedLeaves: restoreStoredActionLeaves(content.insertedLeaves, actionSchemas) }
    : content };
}

export function openWorkflowRunRevisionRecordV1(params: Readonly<{
  accountId: string;
  runId: string;
  selector: { recordId: string } | { revision: number };
  revisionRecord: unknown;
  mode: 'plain' | 'e2ee';
  runDataKey?: Uint8Array;
}>) {
  if (params.revisionRecord === null) return { kind: 'missing' as const };
  const parsed = WorkflowRunRevisionRecordV1Schema.safeParse(params.revisionRecord);
  if (!parsed.success) return { kind: 'contentInvalid' as const };
  const row = parsed.data;
  if ('recordId' in params.selector ? row.id !== params.selector.recordId : row.revision !== params.selector.revision) {
    return { kind: 'bindingMismatch' as const };
  }
  const opened = openWorkflowRunRevisionStoredEnvelopeV1({
    ...params,
    binding: { v: 1, purpose: 'run_revision', accountId: params.accountId, runId: params.runId,
      revision: row.revision, recordId: row.id },
    envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
  });
  return opened.kind === 'available' ? { ...opened, row } : opened;
}

/** Open the contiguous revision range selected by an accepted checkpoint. */
export function openWorkflowRunRevisionRangeV1(params: Readonly<{
  accountId: string;
  runId: string;
  range: WorkflowRunRevisionRangeV1;
  revisionRecords: unknown;
  mode: 'plain' | 'e2ee';
  runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; contents: readonly WorkflowRunRevisionV1[] }> | WorkflowStoredContentOpenFailureV1 {
  const { range, revisionRecords } = params;
  if (!Array.isArray(revisionRecords) || revisionRecords.length !== range.throughRevision - range.afterRevision) {
    return { kind: 'contentInvalid' };
  }
  const contents: WorkflowRunRevisionV1[] = [];
  for (const [offset, revisionRecord] of revisionRecords.entries()) {
    const opened = openWorkflowRunRevisionRecordV1({ ...params,
      selector: { revision: range.afterRevision + offset + 1 }, revisionRecord });
    if (opened.kind === 'missing') return { kind: 'contentInvalid' };
    if (opened.kind !== 'available') return opened;
    contents.push(opened.content);
  }
  return { kind: 'available', contents };
}

export function sealWorkflowResultRecipientStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowResultRecipientStoredBindingV1; recipientSessionId: string;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  return sealWorkflowStoredEnvelopeV1({ ...params, payload: { v: 2, binding: params.binding,
    content: { runId: params.binding.runId, recipientSessionId: params.recipientSessionId } } });
}

export function openWorkflowResultRecipientStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowResultRecipientStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; recipientSessionId: string }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  return opened.payload.purpose === 'result_recipient'
    ? { kind: 'available', recipientSessionId: opened.payload.payload.content.recipientSessionId }
    : { kind: 'contentInvalid' };
}

export function sealWorkflowFinalResultStoredEnvelopeV1(params: Readonly<{
  binding: WorkflowFinalResultStoredBindingV1;
  finalResult: z.infer<typeof WorkflowFinalResultV1Schema>;
}> & WorkflowStoredEnvelopeSealModeV1): WorkflowStoredContentEnvelopeV1 {
  return sealWorkflowStoredEnvelopeV1({
    ...params, payload: { v: 2, binding: params.binding, content: params.finalResult },
  });
}
export function openWorkflowFinalResultStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee'; binding: WorkflowFinalResultStoredBindingV1;
  envelope: unknown; runDataKey?: Uint8Array;
}>): Readonly<{ kind: 'available'; content: z.infer<typeof WorkflowFinalResultV1Schema> }> | WorkflowStoredContentOpenFailureV1 {
  const opened = openWorkflowStoredEnvelopeV1(params);
  if (opened.kind !== 'available') return opened;
  return opened.payload.purpose === 'final_result'
    ? { kind: 'available' as const, content: opened.payload.payload.content }
    : { kind: 'contentInvalid' as const };
}

export function serializeWorkflowStoredContentEnvelopeV1(envelope: unknown): string {
  return JSON.stringify(WorkflowStoredContentEnvelopeV1Schema.parse(envelope));
}

const REVIEW_UPDATE_ATTRIBUTION = 'reviewUpdateAttribution';

const WorkflowReviewUpdateAttributionV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: WorkflowInvocationRecordIdSchema,
  ...WorkflowRunRevisionAttributionV1Schema.shape,
}));

type WorkflowReviewUpdateAttributionV1 = z.infer<typeof WorkflowReviewUpdateAttributionV1Schema>;

/** Home stamps the answer it has authorized. The sealed payload stays intact. */
export function attributeWorkflowReviewUpdateV1(
  serialized: string, attribution: WorkflowReviewUpdateAttributionV1,
): string {
  return JSON.stringify({ ...parseWorkflowStoredContentEnvelopeV1(serialized),
    [REVIEW_UPDATE_ATTRIBUTION]: attribution });
}

export function readWorkflowReviewUpdateAttributionV1(serialized: string): WorkflowReviewUpdateAttributionV1 | undefined {
  try {
    const envelope: unknown = JSON.parse(serialized);
    if (!envelope || typeof envelope !== 'object' || !(REVIEW_UPDATE_ATTRIBUTION in envelope)) return undefined;
    return WorkflowReviewUpdateAttributionV1Schema.safeParse(envelope[REVIEW_UPDATE_ATTRIBUTION]).data;
  } catch {
    return undefined;
  }
}

function parseWorkflowStoredEnvelopeValueV1(
  value: unknown,
  parseContext?: z.core.ParseContext<z.core.$ZodIssue>,
  rejectReviewUpdateAttribution?: boolean,
): WorkflowStoredContentEnvelopeV1 | null {
  if (rejectReviewUpdateAttribution && value && typeof value === 'object' && REVIEW_UPDATE_ATTRIBUTION in value) return null;
  const parsed = createStoredReadSchema(WorkflowStoredContentEnvelopeV1Schema).safeParse(value, parseContext);
  return parsed.success ? parsed.data : null;
}

function parseSerializedWorkflowStoredEnvelopeV1(
  serialized: unknown,
  parseContext?: z.core.ParseContext<z.core.$ZodIssue>,
  rejectReviewUpdateAttribution?: boolean,
): WorkflowStoredContentEnvelopeV1 | null {
  if (typeof serialized !== 'string') return null;
  try {
    return parseWorkflowStoredEnvelopeValueV1(JSON.parse(serialized), parseContext, rejectReviewUpdateAttribution);
  } catch {
    return null;
  }
}

export function parseWorkflowStoredContentEnvelopeV1(serialized: unknown): WorkflowStoredContentEnvelopeV1 | null {
  return parseSerializedWorkflowStoredEnvelopeV1(serialized);
}
