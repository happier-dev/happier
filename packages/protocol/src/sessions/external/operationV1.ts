import { ActionFailureCauseV1Schema } from '../../actions/actionExecutionResult.js';
import { SessionRuntimeIssueV1Schema } from '../control/runtimeIssueV1.js';
import { projectSessionRuntimeIssueMetadataV1 } from '../control/runtimeIssueMetadataV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { SessionIdSchema } from '../idsV1.js';
import { SpawnSessionTerminalSchema } from '../spawnSession.js';
import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { AbsoluteWorkspacePathSchema } from '../../workspaces/locationSchema.js';
import { LinkedExternalSessionQualifiedIdentityV1Schema } from './linkedSessionMetadata.js';
import {
  ExternalSessionAgentIdSchema,
  ExternalSessionRefSchema,
  ExternalSessionSourceIdSchema,
} from './sourceCatalog.js';
import { ExternalSessionDestructiveQuiescenceResultV1Schema, ExternalSessionTakeoverStorageModeV1Schema } from './takeoverV1.js';
import { asProtocolZod } from "../../plugins/actions/internalProtocolZodAdapter.js";
import {
  agentRoutingIdAddressesContributionIdentityV1,
} from '../../plugins/contributionIdentity.js';
import { PluginSourceCustodyV1Schema } from '../../plugins/runtime/sourceCustody.js';

const OperationIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const OperationReferenceIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(512)));
const OperationSourceCursorEvidenceSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(4_096)));
const OperationGenerationSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const OperationTimestampSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const OperationRevisionSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const OperationCountSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));
const OperationServerSequenceSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));

/**
 * The local working directory selected on the linked owner machine before a
 * takeover is admitted. It is retained in semantic operation state and the
 * owner-only operation progress, never in the shared recipient presentation.
 */
export const ExternalSessionTakeoverTargetDirectoryV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(10_000), z.refine((value) => AbsoluteWorkspacePathSchema.safeParse(value).success, 'takeover target directory must be an absolute workspace path')));

export const ExternalSessionOperationAuthorIntentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    v: z.literal(1),
    surface: z.literal('plugin'),
    kind: z.literal('takeover'),
    agentId: ExternalSessionAgentIdSchema,
    sourceId: ExternalSessionSourceIdSchema,
    remoteSessionId: ExternalSessionRefSchema.shape.remoteSessionId,
    targetStorageMode: ExternalSessionTakeoverStorageModeV1Schema,
  }),
  z.strictObject({
    v: z.literal(1),
    surface: z.literal('plugin'),
    kind: z.literal('materialize'),
    sessionId: asProtocolZod(SessionIdSchema),
    targetStorageMode: z.literal('external-linked'),
  }),
]));
export type ExternalSessionOperationAuthorIntentV1 = z.infer<
  typeof ExternalSessionOperationAuthorIntentV1Schema
>;

export const ExternalSessionOperationPlanV1Schema = lazyZodSchema(() => z.enum(['materialize', 'takeover']));
export type ExternalSessionOperationPlanV1 = z.infer<
  typeof ExternalSessionOperationPlanV1Schema
>;

export const ExternalSessionOperationPhaseV1Schema = lazyZodSchema(() => z.enum([
  'validating',
  'quiescing',
  'staging',
  'importing',
  'final_catch_up',
  'admitting',
  'spawning',
  'finalizing',
  'publishing',
]));
export type ExternalSessionOperationPhaseV1 = z.infer<
  typeof ExternalSessionOperationPhaseV1Schema
>;

export const ExternalSessionOperationStatusV1Schema = lazyZodSchema(() => z.enum([
  'running',
  'awaiting_user_resume',
  'cancel_requested',
  'cancelled',
  'failed',
  'reconciliation_required',
  'completed',
  'discarded',
]));
export type ExternalSessionOperationStatusV1 = z.infer<
  typeof ExternalSessionOperationStatusV1Schema
>;

export const ExternalSessionStorageStateV1Schema = lazyZodSchema(() => z.enum([
  'machine_only',
  'server_partial',
  'snapshot_complete',
  'hosted',
  'legacy_external_unknown',
]));
export type ExternalSessionStorageStateV1 = z.infer<
  typeof ExternalSessionStorageStateV1Schema
>;

/**
 * The conversation is kept only outside the Home, and the Session can still run: its messages and turns are
 * delivered and counted without new message rows. A bound linked takeover can also keep an older
 * published copy; that copy does not become the transcript authority for its subsequent turns.
 */
export function isSessionTranscriptKeptOutsideHomeV1(
  currentStorageState: string | undefined,
  externalLinkedRuntimeBound?: boolean,
): boolean {
  return currentStorageState === 'machine_only'
    || currentStorageState === 'snapshot_complete' && externalLinkedRuntimeBound === true;
}

const ExternalSessionOperationSourceBindingV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: OperationIdSchema,
  remoteSessionId: NonBlankOpaqueIdentifierSchema.check(z.maxLength(2_000)),
  qualifiedIdentity: LinkedExternalSessionQualifiedIdentityV1Schema,
  linkGeneration: OperationGenerationSchema,
  sourceGeneration: OperationGenerationSchema,
  sourceCustody: PluginSourceCustodyV1Schema,
}));

const ExternalSessionMaterializeRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  idempotencyKey: OperationIdSchema,
  sessionId: asProtocolZod(SessionIdSchema),
  source: ExternalSessionOperationSourceBindingV1Schema,
  plan: z.literal('materialize'),
  targetStorageMode: z.literal('external-linked'),
  targetRuntimeMode: z.null(),
}));

const ExternalSessionTakeoverRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  idempotencyKey: OperationIdSchema,
  sessionId: asProtocolZod(SessionIdSchema),
  source: ExternalSessionOperationSourceBindingV1Schema,
  plan: z.literal('takeover'),
  targetStorageMode: ExternalSessionTakeoverStorageModeV1Schema,
  targetDirectory: ExternalSessionTakeoverTargetDirectoryV1Schema,
  // Remote takeover is explicitly outside ES-EXTERNAL-SESSIONS-v1.
  targetRuntimeMode: z.literal('terminal'),
  terminal: z.optional(SpawnSessionTerminalSchema),
}));

/**
 * Immutable identity used by the narrow operation owner for idempotency.
 * The complete source/plan/target request is retained so equality never relies
 * on a content-derived digest or a caller-supplied semantic hash.
 */
export const ExternalSessionOperationSemanticRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('plan', [
  ExternalSessionMaterializeRequestV1Schema,
  ExternalSessionTakeoverRequestV1Schema,
]));
export type ExternalSessionOperationSemanticRequestV1 = z.infer<
  typeof ExternalSessionOperationSemanticRequestV1Schema
>;

export const EXTERNAL_SESSION_OPERATION_TIMELINES_V1 = Object.freeze({
  materialize: Object.freeze([
    'validating',
    'staging',
    'importing',
    'publishing',
  ]),
  takeover_external_linked: Object.freeze([
    'validating',
    'quiescing',
    'admitting',
    'spawning',
    'finalizing',
  ]),
  takeover_persisted: Object.freeze([
    'validating',
    'quiescing',
    'staging',
    'importing',
    'final_catch_up',
    'admitting',
    'spawning',
    'finalizing',
  ]),
} as const satisfies Readonly<Record<string, readonly ExternalSessionOperationPhaseV1[]>>);

export type ExternalSessionOperationTimelineKindV1 =
  keyof typeof EXTERNAL_SESSION_OPERATION_TIMELINES_V1;

export type ExternalSessionOperationPlanTargetV1 = Readonly<
  | {
    plan: 'materialize';
    targetStorageMode: 'external-linked';
  }
  | {
    plan: 'takeover';
    targetStorageMode: 'external-linked' | 'persisted';
  }
>;

function resolveTimelineKind(
  request: ExternalSessionOperationPlanTargetV1,
): ExternalSessionOperationTimelineKindV1 {
  if (request.plan === 'materialize') return 'materialize';
  return request.targetStorageMode === 'persisted'
    ? 'takeover_persisted'
    : 'takeover_external_linked';
}

function resolveTimelineFromPlanTarget(
  request: ExternalSessionOperationPlanTargetV1,
): readonly ExternalSessionOperationPhaseV1[] {
  return EXTERNAL_SESSION_OPERATION_TIMELINES_V1[resolveTimelineKind(request)];
}

export function resolveExternalSessionOperationTimelineV1(
  requestInput: ExternalSessionOperationSemanticRequestV1,
): readonly ExternalSessionOperationPhaseV1[] {
  const request = ExternalSessionOperationSemanticRequestV1Schema.parse(requestInput);
  return resolveTimelineFromPlanTarget(request);
}

export const ExternalSessionMaterializationPublicationV1Schema = lazyZodSchema(() => z.strictObject({
  materializationPublicationId: OperationIdSchema,
  materializedThroughSourceAt: OperationTimestampSchema,
  publishedThroughServerSeq: OperationServerSequenceSchema,
}));
export type ExternalSessionMaterializationPublicationV1 = z.infer<
  typeof ExternalSessionMaterializationPublicationV1Schema
>;

export const ExternalSessionPriorStableStorageV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('machine_only'),
  }),
  z.strictObject({
    state: z.literal('snapshot_complete'),
    publication: ExternalSessionMaterializationPublicationV1Schema,
  }),
]));
export type ExternalSessionPriorStableStorageV1 = z.infer<
  typeof ExternalSessionPriorStableStorageV1Schema
>;

export const EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1 = 32;

export const ExternalSessionRequiredItemDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  category: z.enum(['record', 'media', 'conversion']),
  sourceGeneration: OperationGenerationSchema,
  sourcePageIndex: OperationCountSchema,
  sourceItemIndex: OperationCountSchema,
}));
export type ExternalSessionRequiredItemDiagnosticV1 = z.infer<
  typeof ExternalSessionRequiredItemDiagnosticV1Schema
>;

export const ExternalSessionRequiredItemFailuresV1Schema = lazyZodSchema(() => z.strictObject({
  total: OperationCountSchema,
  record: OperationCountSchema,
  media: OperationCountSchema,
  conversion: OperationCountSchema,
  diagnosticsTruncated: z.boolean(),
  diagnostics: z.optional(z.readonly(z
    .array(ExternalSessionRequiredItemDiagnosticV1Schema).check(z.maxLength(EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1)))),
}).check(z.superRefine((failures, context) => {
  if (failures.record + failures.media + failures.conversion !== failures.total) {
    context.addIssue({
      code: 'custom',
      path: ['total'],
      message: 'Required-item failure total must equal the categorized failure counts.',
    });
  }
  if (failures.diagnostics) {
    const expectedDiagnosticCount = Math.min(
      failures.total,
      EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1,
    );
    if (failures.diagnostics.length !== expectedDiagnosticCount) {
      context.addIssue({
        code: 'custom',
        path: ['diagnostics'],
        message: 'Required-item diagnostics must cover every failure up to the diagnostic cap.',
      });
    }
    if (
      failures.diagnosticsTruncated
      !== (failures.total > EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['diagnosticsTruncated'],
        message: 'Required-item diagnostic truncation must reflect the bounded diagnostic cap.',
      });
    }
  }
})));
export type ExternalSessionRequiredItemFailuresV1 = z.infer<
  typeof ExternalSessionRequiredItemFailuresV1Schema
>;

export const ExternalSessionOperationCheckpointV1Schema = lazyZodSchema(() => z.strictObject({
  sourcePagesRead: OperationCountSchema,
  stagedItemCount: OperationCountSchema,
  importedItemCount: OperationCountSchema,
  totalItemEstimate: z.optional(OperationCountSchema),
  requiredItemFailures: ExternalSessionRequiredItemFailuresV1Schema,
  /**
   * The current import job's acknowledged server ceiling. This is not a
   * session publication watermark and cannot outlive the operation binding.
   */
  acceptedThroughServerSeq: z.optional(OperationServerSequenceSchema),
  acknowledgedBatchId: z.optional(OperationReferenceIdSchema),
}).check(z.superRefine((checkpoint, context) => {
  if (
    checkpoint.totalItemEstimate !== undefined
    && checkpoint.importedItemCount > checkpoint.totalItemEstimate
  ) {
    context.addIssue({
      code: 'custom',
      path: ['totalItemEstimate'],
      message: 'Imported item count cannot exceed the current total estimate.',
    });
  }
  if (
    (checkpoint.acceptedThroughServerSeq === undefined)
    !== (checkpoint.acknowledgedBatchId === undefined)
  ) {
    context.addIssue({
      code: 'custom',
      path: ['acceptedThroughServerSeq'],
      message: 'An accepted server sequence and acknowledged batch id must be recorded together.',
    });
  }
})));
export type ExternalSessionOperationCheckpointV1 = z.infer<
  typeof ExternalSessionOperationCheckpointV1Schema
>;

/**
 * References to canonical owners. These ids let recovery reread their current
 * facts; their presence never grants, transfers, or rolls back authority.
 */
export const ExternalSessionOperationBindingsV1Schema = lazyZodSchema(() => z.strictObject({
  operationClaimId: OperationReferenceIdSchema,
  historicalImportJobId: z.optional(OperationReferenceIdSchema),
  privateStagingId: z.optional(OperationReferenceIdSchema),
  targetRuntimeAttemptId: z.optional(OperationReferenceIdSchema),
}));
export type ExternalSessionOperationBindingsV1 = z.infer<
  typeof ExternalSessionOperationBindingsV1Schema
>;

export const ExternalSessionCanonicalOwnerDisagreementV1Schema = lazyZodSchema(() => z.strictObject({
  owner: z.enum([
    'linked_session',
    'runtime_control',
    'transcript_authority',
    'publication',
  ]),
  expectedRevision: OperationRevisionSchema,
  observedRevision: OperationRevisionSchema,
}));
export type ExternalSessionCanonicalOwnerDisagreementV1 = z.infer<
  typeof ExternalSessionCanonicalOwnerDisagreementV1Schema
>;

/**
 * Only owner evidence a writer actually captures. `runtimeControlRevision` and
 * `publicationRevision` were declared but never written, so every reader saw
 * `undefined` and one of them substituted the linked-Session revision as
 * runtime-control proof. Reintroduce a field here only together with the
 * writer that captures the real owner revision.
 */
export const ExternalSessionCanonicalOwnerEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  linkedSessionRevision: OperationRevisionSchema,
  destructiveQuiescence: z.optional(ExternalSessionDestructiveQuiescenceResultV1Schema),
  sourceSnapshotEvidenceRef: z.optional(OperationSourceCursorEvidenceSchema),
  transcriptAuthorityRevision: z.optional(OperationRevisionSchema),
  disagreement: z.optional(ExternalSessionCanonicalOwnerDisagreementV1Schema),
}));
export type ExternalSessionCanonicalOwnerEvidenceV1 = z.infer<
  typeof ExternalSessionCanonicalOwnerEvidenceV1Schema
>;

export const ExternalSessionOperationFenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('none'),
  }),
  z.strictObject({
    kind: z.literal('initial_server_partial'),
    acceptedThroughServerSeq: OperationServerSequenceSchema,
  }),
  z.strictObject({
    kind: z.literal('incomplete_update'),
    publication: ExternalSessionMaterializationPublicationV1Schema,
  }),
]));
export type ExternalSessionOperationFenceV1 = z.infer<
  typeof ExternalSessionOperationFenceV1Schema
>;

export const ExternalSessionOperationErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  'source_unavailable',
  'source_changed',
  'read_failed',
  'JSONL_RECORD_TOO_LARGE',
  'staging_capacity_exceeded',
  'required_items_failed',
  'historical_import_failed',
  'publication_failed',
  'admission_failed',
  'spawn_failed',
  'external_writer_conflict',
  'reconciliation_required',
  'internal_error',
]));
export type ExternalSessionOperationErrorCodeV1 = z.infer<
  typeof ExternalSessionOperationErrorCodeV1Schema
>;

export const ExternalSessionOperationSocketResponseErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  'upgrade_required',
  'wrong_machine_socket',
  'wrong_session',
  'wrong_operation',
  'wrong_operation_claim',
  'stale_revision',
  'invalid_state',
  'socket_capacity_insufficient',
  'too_many_items',
  'serialized_bytes_exceeded',
  'batch_conflict',
  'source_changed',
  'storage_mode_conflict',
  'session_active',
  'internal_error',
]));
export type ExternalSessionOperationSocketResponseErrorCodeV1 = z.infer<
  typeof ExternalSessionOperationSocketResponseErrorCodeV1Schema
>;

export const ExternalSessionOperationErrorV1Schema = lazyZodSchema(() => z.strictObject({
  code: ExternalSessionOperationErrorCodeV1Schema,
  failureCause: z.optional(ActionFailureCauseV1Schema),
  publicationErrorCode: z.optional(ExternalSessionOperationSocketResponseErrorCodeV1Schema),
  runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
  message: z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000)),
  retryable: z.boolean(),
  occurredAtMs: OperationTimestampSchema,
}));
export type ExternalSessionOperationErrorV1 = z.infer<
  typeof ExternalSessionOperationErrorV1Schema
>;

const ExternalSessionOperationCancellationV1Schema = lazyZodSchema(() => z.strictObject({
  requestedAtMs: OperationTimestampSchema,
  requestedAtRevision: OperationRevisionSchema,
}));

const ExternalSessionOperationTerminalResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('completed') }),
  z.strictObject({ kind: z.literal('cancelled') }),
  z.strictObject({ kind: z.literal('discarded') }),
]));

const ExternalSessionOperationTimelineV1Schema = lazyZodSchema(() => z.readonly(z
  .array(ExternalSessionOperationPhaseV1Schema).check(z.minLength(1), z.maxLength(9))));

const SOURCE_READ_PHASES = [
  'validating', 'quiescing', 'staging', 'importing', 'final_catch_up', 'admitting', 'spawning', 'publishing',
] as const;

const OPERATION_ERROR_PHASES: Readonly<
  Partial<Record<ExternalSessionOperationErrorCodeV1, readonly ExternalSessionOperationPhaseV1[]>>
> = Object.freeze({
  source_unavailable: SOURCE_READ_PHASES,
  source_changed: SOURCE_READ_PHASES,
  read_failed: SOURCE_READ_PHASES,
  JSONL_RECORD_TOO_LARGE: SOURCE_READ_PHASES,
  staging_capacity_exceeded: ['staging'],
  required_items_failed: ['quiescing', 'importing', 'final_catch_up', 'admitting', 'spawning', 'publishing'],
  historical_import_failed: ['importing', 'final_catch_up', 'publishing'],
  publication_failed: ['publishing'],
  admission_failed: ['admitting'],
  spawn_failed: ['spawning', 'finalizing'],
  external_writer_conflict: ['admitting', 'spawning', 'finalizing'],
});

function publicationsEqual(
  left: ExternalSessionMaterializationPublicationV1,
  right: ExternalSessionMaterializationPublicationV1,
): boolean {
  return left.materializationPublicationId === right.materializationPublicationId
    && left.materializedThroughSourceAt === right.materializedThroughSourceAt
    && left.publishedThroughServerSeq === right.publishedThroughServerSeq;
}

function addOperationIssue(
  context: z.core.$RefinementCtx,
  path: PropertyKey[],
  message: string,
): void {
  context.addIssue({ code: 'custom', path, message });
}

type ExternalSessionOperationValidationError = Readonly<
  Pick<ExternalSessionOperationErrorV1, 'code'>
>;

function validateTimelineAndRecovery(
  value: Readonly<{
    request: ExternalSessionOperationPlanTargetV1;
    timeline: readonly ExternalSessionOperationPhaseV1[];
    phase: ExternalSessionOperationPhaseV1;
    status: ExternalSessionOperationStatusV1;
    retryTargetPhase?: ExternalSessionOperationPhaseV1;
    error?: ExternalSessionOperationValidationError;
  }>,
  context: z.core.$RefinementCtx,
): void {
  const expectedTimeline = resolveTimelineFromPlanTarget(value.request);
  if (
    value.timeline.length !== expectedTimeline.length
    || value.timeline.some((phase, index) => phase !== expectedTimeline[index])
  ) {
    addOperationIssue(context, ['timeline'], 'Operation timeline must match the semantic request.');
  }

  const currentPhaseIndex = expectedTimeline.indexOf(value.phase);
  if (currentPhaseIndex < 0) {
    addOperationIssue(context, ['phase'], 'Operation phase is invalid for the semantic request.');
  }

  const recoveryStatuses: readonly ExternalSessionOperationStatusV1[] = [
    'awaiting_user_resume',
    'failed',
    'reconciliation_required',
  ];
  if (recoveryStatuses.includes(value.status)) {
    if (!value.retryTargetPhase) {
      addOperationIssue(context, ['retryTargetPhase'], 'Recovery status requires an explicit retry target phase.');
    }
  } else if (value.retryTargetPhase) {
    addOperationIssue(context, ['retryTargetPhase'], 'Retry target phase is only valid for a recovery status.');
  }

  if (value.retryTargetPhase) {
    const retryIndex = expectedTimeline.indexOf(value.retryTargetPhase);
    if (retryIndex < 0 || (currentPhaseIndex >= 0 && retryIndex > currentPhaseIndex)) {
      addOperationIssue(
        context,
        ['retryTargetPhase'],
        'Retry target phase must be a reached phase in the selected operation timeline.',
      );
    }
  }

  if (value.status === 'failed' && !value.error) {
    addOperationIssue(context, ['error'], 'Failed operation requires a typed error.');
  }
  if (value.status === 'reconciliation_required') {
    if (value.error?.code !== 'reconciliation_required') {
      addOperationIssue(
        context,
        ['error', 'code'],
        'Canonical-owner disagreement requires reconciliation_required.',
      );
    }
  } else if (value.error?.code === 'reconciliation_required') {
    addOperationIssue(
      context,
      ['status'],
      'reconciliation_required errors require reconciliation_required status.',
    );
  }

  if (value.error) {
    const admittedPhases = OPERATION_ERROR_PHASES[value.error.code];
    if (admittedPhases && !admittedPhases.includes(value.phase)) {
      addOperationIssue(context, ['error', 'code'], 'Operation error is invalid for the current phase.');
    }
    if (
      value.request.plan === 'materialize'
      && ['admission_failed', 'spawn_failed', 'external_writer_conflict'].includes(value.error.code)
    ) {
      addOperationIssue(context, ['error', 'code'], 'Materialization cannot report runtime takeover errors.');
    }
    if (
      value.request.plan === 'takeover'
      && value.request.targetStorageMode === 'external-linked'
      && [
        'staging_capacity_exceeded',
        'historical_import_failed',
        'publication_failed',
      ].includes(value.error.code)
    ) {
      addOperationIssue(context, ['error', 'code'], 'External-linked takeover cannot report import errors.');
    }
  }
}

function validateStorageFence(
  value: Readonly<{
    priorStableStorage: ExternalSessionPriorStableStorageV1;
    currentStorageState: ExternalSessionStorageStateV1;
    checkpoint: ExternalSessionOperationCheckpointV1;
    fence: ExternalSessionOperationFenceV1;
    publication?: ExternalSessionMaterializationPublicationV1;
  }>,
  context: z.core.$RefinementCtx,
): void {
  if (value.currentStorageState === 'snapshot_complete' && !value.publication) {
    addOperationIssue(context, ['publication'], 'Complete snapshot state requires publication metadata.');
  }
  if (value.currentStorageState !== 'snapshot_complete' && value.publication) {
    addOperationIssue(context, ['publication'], 'Publication metadata is valid only for complete snapshots.');
  }

  if (value.fence.kind === 'initial_server_partial') {
    if (
      value.priorStableStorage.state !== 'machine_only'
      || value.currentStorageState !== 'server_partial'
      || value.checkpoint.acceptedThroughServerSeq !== value.fence.acceptedThroughServerSeq
    ) {
      addOperationIssue(
        context,
        ['fence'],
        'Initial partial fence must use this operation job’s accepted server sequence.',
      );
    }
  } else if (value.currentStorageState === 'server_partial') {
    addOperationIssue(context, ['fence'], 'Server partial state requires an initial partial fence.');
  }

  if (value.fence.kind === 'incomplete_update') {
    if (
      value.priorStableStorage.state !== 'snapshot_complete'
      || value.currentStorageState !== 'snapshot_complete'
      || !value.publication
      || !publicationsEqual(value.fence.publication, value.priorStableStorage.publication)
      || !publicationsEqual(value.publication, value.priorStableStorage.publication)
    ) {
      addOperationIssue(
        context,
        ['fence'],
        'Incomplete update must retain the exact prior complete publication.',
      );
    }
  }
}

function validateOperationOutcome(
  value: Readonly<{
    request: ExternalSessionOperationPlanTargetV1;
    status: ExternalSessionOperationStatusV1;
    priorStableStorage: ExternalSessionPriorStableStorageV1;
    currentStorageState: ExternalSessionStorageStateV1;
    checkpoint: ExternalSessionOperationCheckpointV1;
    fence: ExternalSessionOperationFenceV1;
    publication?: ExternalSessionMaterializationPublicationV1;
    retryTargetPhase?: ExternalSessionOperationPhaseV1;
    error?: ExternalSessionOperationValidationError;
  }>,
  context: z.core.$RefinementCtx,
): void {
  const isExternalLinkedTakeover = value.request.plan === 'takeover'
    && value.request.targetStorageMode === 'external-linked';
  const isPublishedPersistedTakeoverAdmissionCheckpoint =
    value.request.plan === 'takeover'
    && value.request.targetStorageMode === 'persisted'
    && value.status === 'awaiting_user_resume'
    && value.retryTargetPhase === 'admitting'
    && value.currentStorageState === 'snapshot_complete'
    && value.publication !== undefined
    && value.fence.kind === 'none';

  if (value.checkpoint.requiredItemFailures.total > 0 && value.status === 'completed') {
    addOperationIssue(context, ['status'], 'Required-item failures block operation completion.');
  }

  const interruptedStatuses: readonly ExternalSessionOperationStatusV1[] = [
    'awaiting_user_resume',
    'cancelled',
    'failed',
  ];
  if (
    interruptedStatuses.includes(value.status)
    && value.checkpoint.acceptedThroughServerSeq !== undefined
    && !isPublishedPersistedTakeoverAdmissionCheckpoint
  ) {
    if (
      value.priorStableStorage.state === 'machine_only'
      && value.fence.kind !== 'initial_server_partial'
    ) {
      addOperationIssue(
        context,
        ['fence'],
        'Interrupted initial import with acknowledged rows requires the server_partial fence.',
      );
    }
    if (
      value.priorStableStorage.state === 'snapshot_complete'
      && value.fence.kind !== 'incomplete_update'
    ) {
      addOperationIssue(
        context,
        ['fence'],
        'Interrupted snapshot catch-up must retain an explicit incomplete-update fence.',
      );
    }
  }

  if (value.status !== 'completed') return;

  if (value.error || value.retryTargetPhase || value.fence.kind !== 'none') {
    addOperationIssue(context, ['status'], 'Completed operation cannot retain recovery state.');
  }
  if (
    value.request.plan === 'materialize'
    && (value.currentStorageState !== 'snapshot_complete' || !value.publication)
  ) {
    addOperationIssue(context, ['currentStorageState'], 'Materialization completes at a published snapshot.');
  }
  if (
    value.request.plan === 'materialize'
    && value.publication
    && value.checkpoint.acceptedThroughServerSeq !== value.publication.publishedThroughServerSeq
    && !(
      value.checkpoint.acceptedThroughServerSeq === undefined
      && value.publication.publishedThroughServerSeq === 0
    )
  ) {
    addOperationIssue(
      context,
      ['publication', 'publishedThroughServerSeq'],
      'Published materialization sequence must equal the operation job’s acknowledged ceiling.',
    );
  }
  if (
    isExternalLinkedTakeover
    && value.currentStorageState !== value.priorStableStorage.state
  ) {
    addOperationIssue(
      context,
      ['currentStorageState'],
      'External-linked takeover must retain the prior stable storage state.',
    );
  }
  if (
    isExternalLinkedTakeover
    && value.priorStableStorage.state === 'snapshot_complete'
    && (
      !value.publication
      || !publicationsEqual(value.publication, value.priorStableStorage.publication)
    )
  ) {
    addOperationIssue(
      context,
      ['publication'],
      'External-linked takeover cannot advance the prior snapshot publication.',
    );
  }
  if (
    value.request.plan === 'takeover'
    && value.request.targetStorageMode === 'persisted'
    && value.currentStorageState !== 'hosted'
  ) {
    addOperationIssue(context, ['currentStorageState'], 'Persisted takeover completes at hosted storage.');
  }
}

type ExternalSessionTakeoverFailureV1 = Readonly<{
  request: ExternalSessionOperationPlanTargetV1;
  status: ExternalSessionOperationStatusV1;
  phase: ExternalSessionOperationPhaseV1;
  retryTargetPhase?: ExternalSessionOperationPhaseV1;
  error?: Pick<ExternalSessionOperationErrorV1, 'code' | 'retryable'>;
}>;

export function isRetryablePersistedTakeoverAdmissionFailureV1(operation: ExternalSessionTakeoverFailureV1): boolean {
  return operation.request.plan === 'takeover'
    && operation.request.targetStorageMode === 'persisted'
    && operation.status === 'failed'
    && operation.phase === 'admitting'
    && operation.retryTargetPhase === 'admitting'
    && operation.error?.retryable === true
    && (operation.error.code === 'admission_failed'
      || operation.error.code === 'source_changed'
      || operation.error.code === 'source_unavailable'
      || operation.error.code === 'read_failed'
      || operation.error.code === 'required_items_failed');
}

export function isRetryableExternalLinkedTakeoverFailureV1(operation: ExternalSessionTakeoverFailureV1): boolean {
  if (
    operation.request.plan !== 'takeover'
    || operation.request.targetStorageMode !== 'external-linked'
    || operation.status !== 'failed'
    || operation.retryTargetPhase !== operation.phase
    || operation.error?.retryable !== true
  ) return false;
  const { phase, error: { code } } = operation;
  switch (code) {
    case 'source_changed':
    case 'source_unavailable':
    case 'read_failed':
    case 'required_items_failed':
    case 'internal_error':
      return phase === 'quiescing' || phase === 'admitting' || phase === 'spawning';
    case 'admission_failed':
      return phase === 'admitting';
    case 'spawn_failed':
      return phase === 'spawning';
    default:
      return false;
  }
}

/**
 * The one rule for "this external-linked takeover retains an exact admission
 * attempt whose acknowledgement is unresolved, so explicit user Retry may
 * replay it idempotently". Record validation, the record projection, the local
 * repair owner and the takeover phase runner all read this single predicate so
 * a record can never be written into a shape one of them would refuse.
 */
export function isRetryableExternalLinkedAdmissionAcknowledgementReconciliationV1(
  operation: Readonly<{
    request: ExternalSessionOperationPlanTargetV1;
    status: ExternalSessionOperationStatusV1;
    phase: ExternalSessionOperationPhaseV1;
    retryTargetPhase?: ExternalSessionOperationPhaseV1;
    error?: ExternalSessionOperationErrorV1;
    priorStableStorage: ExternalSessionPriorStableStorageV1;
    currentStorageState: ExternalSessionStorageStateV1;
    checkpoint: ExternalSessionOperationCheckpointV1;
    bindings: ExternalSessionOperationBindingsV1;
    canonicalOwnerEvidence: ExternalSessionCanonicalOwnerEvidenceV1;
    fence: ExternalSessionOperationFenceV1;
  }>,
): boolean {
  return operation.request.plan === 'takeover'
    && operation.request.targetStorageMode === 'external-linked'
    && operation.status === 'reconciliation_required'
    && operation.phase === 'admitting'
    && operation.retryTargetPhase === 'admitting'
    && operation.error?.code === 'reconciliation_required'
    && operation.error.retryable
    && operation.currentStorageState === operation.priorStableStorage.state
    && operation.checkpoint.acceptedThroughServerSeq === undefined
    && operation.checkpoint.acknowledgedBatchId === undefined
    && operation.checkpoint.requiredItemFailures.total === 0
    && operation.bindings.historicalImportJobId === undefined
    && operation.bindings.targetRuntimeAttemptId !== undefined
    && operation.fence.kind === 'none'
    && operation.canonicalOwnerEvidence.disagreement === undefined;
}

export const ExternalSessionOperationRecordV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  operationId: OperationIdSchema,
  revision: OperationRevisionSchema,
  request: ExternalSessionOperationSemanticRequestV1Schema,
  authorIntent: z.optional(ExternalSessionOperationAuthorIntentV1Schema),
  status: ExternalSessionOperationStatusV1Schema,
  phase: ExternalSessionOperationPhaseV1Schema,
  timeline: ExternalSessionOperationTimelineV1Schema,
  createdAtMs: OperationTimestampSchema,
  updatedAtMs: OperationTimestampSchema,
  priorStableStorage: ExternalSessionPriorStableStorageV1Schema,
  currentStorageState: ExternalSessionStorageStateV1Schema,
  checkpoint: ExternalSessionOperationCheckpointV1Schema,
  bindings: ExternalSessionOperationBindingsV1Schema,
  progressProjection: z.strictObject({
    acknowledgedRevision: z.nullable(OperationRevisionSchema),
  }),
  canonicalOwnerEvidence: ExternalSessionCanonicalOwnerEvidenceV1Schema,
  fence: ExternalSessionOperationFenceV1Schema,
  publication: z.optional(ExternalSessionMaterializationPublicationV1Schema),
  retryTargetPhase: z.optional(ExternalSessionOperationPhaseV1Schema),
  error: z.optional(ExternalSessionOperationErrorV1Schema),
  cancellation: z.optional(ExternalSessionOperationCancellationV1Schema),
  terminalResult: z.optional(ExternalSessionOperationTerminalResultV1Schema),
}).check(z.superRefine((operation, context) => {
  validateTimelineAndRecovery(operation, context);
  validateStorageFence(operation, context);
  validateOperationOutcome(operation, context);

  if (operation.updatedAtMs < operation.createdAtMs) {
    addOperationIssue(context, ['updatedAtMs'], 'Operation update time cannot precede creation.');
  }
  if (
    operation.cancellation
    && operation.cancellation.requestedAtRevision > operation.revision
  ) {
    addOperationIssue(
      context,
      ['cancellation', 'requestedAtRevision'],
      'Cancellation cannot refer to a future operation revision.',
    );
  }
  if (
    operation.progressProjection.acknowledgedRevision !== null
    && operation.progressProjection.acknowledgedRevision > operation.revision
  ) {
    addOperationIssue(
      context,
      ['progressProjection', 'acknowledgedRevision'],
      'Progress projection cannot acknowledge a future operation revision.',
    );
  }

  if (operation.authorIntent?.kind === 'takeover') {
    // `authorIntent.agentId` is the host routing id the author called with,
    // while the semantic request carries the Agent's durable
    // `{pluginId, localId}` identity. Comparing the routing id against a bare
    // `localId` here accepted only bundled Agents and made every installed
    // Agent's takeover record unparseable.
    if (
      operation.request.plan !== 'takeover'
      || !agentRoutingIdAddressesContributionIdentityV1(
        operation.authorIntent.agentId,
        operation.request.source.qualifiedIdentity.agent,
      )
      || operation.authorIntent.remoteSessionId
        !== operation.request.source.remoteSessionId
      || operation.authorIntent.targetStorageMode
        !== operation.request.targetStorageMode
    ) {
      addOperationIssue(
        context,
        ['authorIntent'],
        'Plugin takeover author intent must match the retained semantic request.',
      );
    }
  }
  if (
    operation.authorIntent?.kind === 'materialize'
    && (
      operation.request.plan !== 'materialize'
      || operation.authorIntent.sessionId !== operation.request.sessionId
      || operation.authorIntent.targetStorageMode
        !== operation.request.targetStorageMode
    )
  ) {
    addOperationIssue(
      context,
      ['authorIntent'],
      'Plugin materialize author intent must match the retained semantic request.',
    );
  }

  const terminalResultByStatus = {
    completed: 'completed',
    cancelled: 'cancelled',
    discarded: 'discarded',
  } as const;
  const expectedTerminalResult = terminalResultByStatus[
    operation.status as keyof typeof terminalResultByStatus
  ];
  if (expectedTerminalResult) {
    if (operation.terminalResult?.kind !== expectedTerminalResult) {
      addOperationIssue(context, ['terminalResult'], 'Terminal status requires its matching result.');
    }
  } else if (operation.terminalResult) {
    addOperationIssue(context, ['terminalResult'], 'Nonterminal status cannot carry a terminal result.');
  }
  if (
    (operation.status === 'cancel_requested' || operation.status === 'cancelled')
    && !operation.cancellation
  ) {
    addOperationIssue(context, ['cancellation'], 'Cancellation status requires cancellation intent.');
  }
  if (
    operation.status !== 'cancel_requested'
    && operation.status !== 'cancelled'
    && operation.cancellation
  ) {
    addOperationIssue(context, ['cancellation'], 'Cancellation intent is invalid for this status.');
  }

  if (
    operation.status === 'reconciliation_required'
    && !operation.canonicalOwnerEvidence.disagreement
    && !isRetryableExternalLinkedAdmissionAcknowledgementReconciliationV1(operation)
  ) {
    addOperationIssue(
      context,
      ['canonicalOwnerEvidence', 'disagreement'],
      'Reconciliation requires typed canonical-owner disagreement evidence or an exact retryable external-linked admission acknowledgement.',
    );
  }
  if (
    operation.status !== 'reconciliation_required'
    && operation.canonicalOwnerEvidence.disagreement
  ) {
    addOperationIssue(
      context,
      ['canonicalOwnerEvidence', 'disagreement'],
      'Canonical-owner disagreement must surface as reconciliation_required.',
    );
  }

  const isExternalLinkedTakeover = operation.request.plan === 'takeover'
    && operation.request.targetStorageMode === 'external-linked';
  if (operation.request.plan === 'materialize') {
    if (operation.bindings.targetRuntimeAttemptId) {
      addOperationIssue(context, ['bindings'], 'Materialization cannot bind runtime admission or spawn.');
    }
  }
  if (isExternalLinkedTakeover) {
    if (operation.bindings.historicalImportJobId || operation.bindings.privateStagingId) {
      addOperationIssue(context, ['bindings'], 'External-linked takeover cannot bind import or staging.');
    }
    if (
      operation.checkpoint.sourcePagesRead !== 0
      || operation.checkpoint.stagedItemCount !== 0
      || operation.checkpoint.importedItemCount !== 0
      || operation.checkpoint.acceptedThroughServerSeq !== undefined
      || operation.checkpoint.requiredItemFailures.total !== 0
      || operation.fence.kind !== 'none'
    ) {
      addOperationIssue(context, ['checkpoint'], 'External-linked takeover cannot import transcript history.');
    }
  }

  if (operation.status === 'discarded') {
    if (
      operation.priorStableStorage.state !== 'machine_only'
      || operation.currentStorageState !== 'machine_only'
      || operation.fence.kind !== 'none'
      || operation.checkpoint.sourcePagesRead !== 0
      || operation.checkpoint.stagedItemCount !== 0
      || operation.checkpoint.importedItemCount !== 0
      || operation.checkpoint.acceptedThroughServerSeq !== undefined
      || operation.checkpoint.acknowledgedBatchId !== undefined
      || operation.checkpoint.requiredItemFailures.total !== 0
      || operation.bindings.historicalImportJobId !== undefined
      || operation.bindings.privateStagingId !== undefined
    ) {
      addOperationIssue(
        context,
        ['status'],
        'Discard requires confirmed machine-only storage with no partial checkpoint, fence, or import binding.',
      );
    }
  }

  if (
    operation.priorStableStorage.state === 'snapshot_complete'
    && operation.currentStorageState === 'snapshot_complete'
    && operation.publication
    && operation.status !== 'completed'
    && !publicationsEqual(operation.priorStableStorage.publication, operation.publication)
  ) {
    addOperationIssue(
      context,
      ['publication'],
      'A nonterminal update cannot advance the prior complete publication.',
    );
  }
})));
export type ExternalSessionOperationRecordV1 = z.infer<
  typeof ExternalSessionOperationRecordV1Schema
>;

const ExternalSessionOperationProgressRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('plan', [
  z.strictObject({
    plan: z.literal('materialize'),
    targetStorageMode: z.literal('external-linked'),
    targetRuntimeMode: z.null(),
  }),
  z.strictObject({
    plan: z.literal('takeover'),
    targetStorageMode: ExternalSessionTakeoverStorageModeV1Schema,
    // Read old owner-only progress emitted before this projection carried the
    // already-required semantic target. Canonical projection always writes it.
    targetDirectory: z.optional(ExternalSessionTakeoverTargetDirectoryV1Schema),
    targetRuntimeMode: z.literal('terminal'),
  }),
]));

const ExternalSessionOperationPublicRequiredItemFailuresV1Schema = lazyZodSchema(() => z.strictObject({
  total: OperationCountSchema,
  record: OperationCountSchema,
  media: OperationCountSchema,
  conversion: OperationCountSchema,
  diagnosticsTruncated: z.boolean(),
}).check(z.superRefine((failures, context) => {
  if (failures.record + failures.media + failures.conversion !== failures.total) {
    context.addIssue({
      code: 'custom',
      path: ['total'],
      message: 'Required-item failure total must equal the categorized failure counts.',
    });
  }
})));

const ExternalSessionOperationPublicCheckpointV1Schema = lazyZodSchema(() => z.strictObject({
  sourcePagesRead: OperationCountSchema,
  stagedItemCount: OperationCountSchema,
  importedItemCount: OperationCountSchema,
  totalItemEstimate: z.optional(OperationCountSchema),
  requiredItemFailures: ExternalSessionOperationPublicRequiredItemFailuresV1Schema,
  acceptedThroughServerSeq: z.optional(OperationServerSequenceSchema),
}).check(z.superRefine((checkpoint, context) => {
  if (
    checkpoint.totalItemEstimate !== undefined
    && checkpoint.importedItemCount > checkpoint.totalItemEstimate
  ) {
    context.addIssue({
      code: 'custom',
      path: ['totalItemEstimate'],
      message: 'Imported item count cannot exceed the current total estimate.',
    });
  }
})));

const ExternalSessionOperationPublicErrorV1Schema = lazyZodSchema(() => z.strictObject({
  code: ExternalSessionOperationErrorCodeV1Schema,
  failureCause: z.optional(ActionFailureCauseV1Schema),
  publicationErrorCode: z.optional(ExternalSessionOperationSocketResponseErrorCodeV1Schema),
  runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
  retryable: z.boolean(),
  occurredAtMs: OperationTimestampSchema,
}));

/**
 * Owner-only operation progress. Private source evidence, staging ids, owner
 * references, transcript items, native cursors, and watermarks are
 * intentionally absent and rejected by strict parsing. Takeover's bounded
 * host-selected target directory remains visible here; the separate shared
 * presentation intentionally omits it.
 */
export const ExternalSessionOperationProgressV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  operationId: OperationIdSchema,
  revision: OperationRevisionSchema,
  request: ExternalSessionOperationProgressRequestV1Schema,
  status: ExternalSessionOperationStatusV1Schema,
  phase: ExternalSessionOperationPhaseV1Schema,
  timeline: ExternalSessionOperationTimelineV1Schema,
  updatedAtMs: OperationTimestampSchema,
  priorStableStorage: ExternalSessionPriorStableStorageV1Schema,
  currentStorageState: ExternalSessionStorageStateV1Schema,
  checkpoint: ExternalSessionOperationPublicCheckpointV1Schema,
  fence: ExternalSessionOperationFenceV1Schema,
  publication: z.optional(ExternalSessionMaterializationPublicationV1Schema),
  retryTargetPhase: z.optional(ExternalSessionOperationPhaseV1Schema),
  error: z.optional(ExternalSessionOperationPublicErrorV1Schema),
}).check(z.superRefine((progress, context) => {
  validateTimelineAndRecovery({
    ...progress,
    request: progress.request,
  }, context);
  validateStorageFence(progress, context);
  validateOperationOutcome({
    ...progress,
    request: progress.request,
  }, context);
})));
export type ExternalSessionOperationProgressV1 = z.infer<
  typeof ExternalSessionOperationProgressV1Schema
>;

export const ExternalSessionOperationSharedPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  operationId: OperationIdSchema,
  revision: OperationRevisionSchema,
  kind: z.enum([
    'materialize',
    'takeover_external_linked',
    'takeover_persisted',
  ]),
  status: ExternalSessionOperationStatusV1Schema,
  phase: ExternalSessionOperationPhaseV1Schema,
}));
export type ExternalSessionOperationSharedPresentationV1 = z.infer<
  typeof ExternalSessionOperationSharedPresentationV1Schema
>;

export const EXTERNAL_SESSION_OPERATION_METADATA_KEY =
  'externalSessionOperationV1' as const;
export const EXTERNAL_SESSION_OPERATION_PRESENTATION_METADATA_KEY =
  'externalSessionOperationPresentationV1' as const;

export const ExternalSessionOperationStateV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  progress: ExternalSessionOperationProgressV1Schema,
}));
export type ExternalSessionOperationStateV1 = z.infer<
  typeof ExternalSessionOperationStateV1Schema
>;

export function projectExternalSessionOperationProgressV1(
  operationInput: ExternalSessionOperationRecordV1,
): ExternalSessionOperationProgressV1 {
  const operation = ExternalSessionOperationRecordV1Schema.parse(operationInput);
  const retryableAdmissionAcknowledgement =
    isRetryableExternalLinkedAdmissionAcknowledgementReconciliationV1(operation);
  return ExternalSessionOperationProgressV1Schema.parse({
    v: 1,
    operationId: operation.operationId,
    revision: operation.revision,
    request: {
      plan: operation.request.plan,
      targetStorageMode: operation.request.targetStorageMode,
      ...(operation.request.plan === 'takeover'
        ? { targetDirectory: operation.request.targetDirectory }
        : {}),
      targetRuntimeMode: operation.request.targetRuntimeMode,
    },
    status: operation.status,
    phase: operation.phase,
    timeline: operation.timeline,
    updatedAtMs: operation.updatedAtMs,
    priorStableStorage: operation.priorStableStorage,
    currentStorageState: operation.currentStorageState,
    checkpoint: {
      sourcePagesRead: operation.checkpoint.sourcePagesRead,
      stagedItemCount: operation.checkpoint.stagedItemCount,
      importedItemCount: operation.checkpoint.importedItemCount,
      ...(operation.checkpoint.totalItemEstimate === undefined
        ? {}
        : { totalItemEstimate: operation.checkpoint.totalItemEstimate }),
      requiredItemFailures: {
        total: operation.checkpoint.requiredItemFailures.total,
        record: operation.checkpoint.requiredItemFailures.record,
        media: operation.checkpoint.requiredItemFailures.media,
        conversion: operation.checkpoint.requiredItemFailures.conversion,
        diagnosticsTruncated:
          operation.checkpoint.requiredItemFailures.diagnosticsTruncated,
      },
      ...(operation.checkpoint.acceptedThroughServerSeq === undefined
        ? {}
        : {
            acceptedThroughServerSeq:
              operation.checkpoint.acceptedThroughServerSeq,
          }),
    },
    fence: operation.fence,
    ...(operation.publication ? { publication: operation.publication } : {}),
    ...(operation.retryTargetPhase ? { retryTargetPhase: operation.retryTargetPhase } : {}),
    ...(operation.error
      ? {
          error: {
            code: operation.error.code,
            ...(operation.error.failureCause ? { failureCause: operation.error.failureCause } : {}),
            ...(operation.error.runtimeIssueV1 ? { runtimeIssueV1: projectSessionRuntimeIssueMetadataV1(operation.error.runtimeIssueV1) } : {}),
            ...(operation.error.publicationErrorCode ? { publicationErrorCode: operation.error.publicationErrorCode } : {}),
            retryable:
              operation.error.code === 'reconciliation_required'
                && operation.request.plan === 'takeover'
                && operation.request.targetStorageMode === 'external-linked'
                ? retryableAdmissionAcknowledgement
                : operation.error.retryable,
            occurredAtMs: operation.error.occurredAtMs,
          },
        }
      : {}),
  });
}

export function projectExternalSessionOperationSharedPresentationV1(
  progress: ExternalSessionOperationProgressV1,
): ExternalSessionOperationSharedPresentationV1 {
  return ExternalSessionOperationSharedPresentationV1Schema.parse({
    v: 1,
    operationId: progress.operationId,
    revision: progress.revision,
    kind: resolveTimelineKind(progress.request),
    status: progress.status,
    phase: progress.phase,
  });
}

export type ExternalSessionOperationIdempotencyDecisionV1 =
  | Readonly<{ kind: 'same_operation' }>
  | Readonly<{ kind: 'different_idempotency_key' }>
  | Readonly<{ kind: 'semantic_mismatch' }>;

function semanticRequestJson(request: ExternalSessionOperationSemanticRequestV1): string {
  return JSON.stringify(ExternalSessionOperationSemanticRequestV1Schema.parse(request));
}

export function classifyExternalSessionOperationIdempotencyV1(
  existingInput: ExternalSessionOperationSemanticRequestV1,
  incomingInput: ExternalSessionOperationSemanticRequestV1,
): ExternalSessionOperationIdempotencyDecisionV1 {
  const existing = ExternalSessionOperationSemanticRequestV1Schema.parse(existingInput);
  const incoming = ExternalSessionOperationSemanticRequestV1Schema.parse(incomingInput);
  if (existing.idempotencyKey !== incoming.idempotencyKey) {
    return Object.freeze({ kind: 'different_idempotency_key' });
  }
  return semanticRequestJson(existing) === semanticRequestJson(incoming)
    ? Object.freeze({ kind: 'same_operation' })
    : Object.freeze({ kind: 'semantic_mismatch' });
}

export type ExternalSessionOperationUpdateDecisionV1 =
  | Readonly<{ kind: 'accept' }>
  | Readonly<{ kind: 'duplicate' }>
  | Readonly<{ kind: 'operation_mismatch' }>
  | Readonly<{ kind: 'semantic_mismatch' }>
  | Readonly<{ kind: 'stale_revision' }>
  | Readonly<{ kind: 'revision_gap' }>
  | Readonly<{ kind: 'phase_regression' }>
  | Readonly<{ kind: 'updated_at_regression' }>
  | Readonly<{ kind: 'terminal_operation' }>;

/**
 * Terminal (settled) membership for every operation status. The record is
 * exhaustive by type, so a new status cannot compile until it is classified
 * here — which is what previously let admission, projection, dismissal and
 * new-operation blocking drift apart with independent literal sets.
 *
 * Narrower owner policies such as completion-receipt compaction eligibility
 * are deliberately *not* this concept and stay with their own owner.
 */
const EXTERNAL_SESSION_OPERATION_TERMINAL_STATUS_V1: Readonly<
  Record<ExternalSessionOperationStatusV1, boolean>
> = Object.freeze({
  running: false,
  awaiting_user_resume: false,
  cancel_requested: false,
  cancelled: true,
  failed: false,
  reconciliation_required: false,
  completed: true,
  discarded: true,
});

export function isExternalSessionOperationTerminalStatusV1(
  status: ExternalSessionOperationStatusV1,
): boolean {
  return EXTERNAL_SESSION_OPERATION_TERMINAL_STATUS_V1[status];
}

function resolveCancelledDiscardSubjectV1(
  previous: ExternalSessionOperationRecordV1,
): 'local_private_capture' | 'initial_server_partial' | null {
  const isDiscardingPrivateMaterialization = previous.request.plan === 'materialize'
    || previous.request.targetStorageMode === 'persisted';
  if (previous.status !== 'cancelled' || !isDiscardingPrivateMaterialization) {
    return null;
  }
  const isCancelledLocalPrivateCapture = previous.priorStableStorage.state === 'machine_only'
    && previous.currentStorageState === 'machine_only'
    && previous.fence.kind === 'none'
    && previous.checkpoint.acceptedThroughServerSeq === undefined
    && previous.checkpoint.acknowledgedBatchId === undefined
    && previous.bindings.historicalImportJobId === undefined;
  if (isCancelledLocalPrivateCapture) return 'local_private_capture';
  const isCancelledInitialPartial = previous.priorStableStorage.state === 'machine_only'
    && previous.currentStorageState === 'server_partial'
    && previous.fence.kind === 'initial_server_partial'
    && previous.checkpoint.acceptedThroughServerSeq
      === previous.fence.acceptedThroughServerSeq
    && previous.bindings.historicalImportJobId !== undefined;
  return isCancelledInitialPartial ? 'initial_server_partial' : null;
}

/**
 * A cancelled private materialization remains actionable while its exact
 * same-claim Discard transition is still admitted. That includes a local
 * private capture (which has no server work) and the initial server-partial
 * form (which still names the remote import job). Retention must not turn
 * either into a receipt before that recovery choice is discharged.
 */
export function externalSessionOperationRetainsDiscardRecoveryV1(
  record: ExternalSessionOperationRecordV1,
): boolean {
  return resolveCancelledDiscardSubjectV1(record) !== null;
}

/**
 * A cancelled operation whose explicit Discard still has durable server-side
 * partial history to release. Its full record is the only pointer to that
 * state and to the historical import job that owns it, so the record is never
 * replaced by a minimal settled receipt while this holds.
 */
export function externalSessionOperationRetainsPartialDiscardRecoveryV1(
  record: ExternalSessionOperationRecordV1,
): boolean {
  return resolveCancelledDiscardSubjectV1(record) === 'initial_server_partial';
}

function isCancelledDiscardTransition(
  previous: ExternalSessionOperationRecordV1,
  next: ExternalSessionOperationRecordV1,
): boolean {
  const isPrivateMachineOnlyDiscard = next.status === 'discarded'
    && next.priorStableStorage.state === 'machine_only'
    && next.currentStorageState === 'machine_only'
    && next.checkpoint.sourcePagesRead === 0
    && next.checkpoint.stagedItemCount === 0
    && next.checkpoint.importedItemCount === 0
    && next.checkpoint.acceptedThroughServerSeq === undefined
    && next.checkpoint.acknowledgedBatchId === undefined
    && next.bindings.operationClaimId === previous.bindings.operationClaimId
    && next.bindings.historicalImportJobId === undefined
    && next.fence.kind === 'none'
    && next.cancellation === undefined
    && next.terminalResult?.kind === 'discarded';
  return isPrivateMachineOnlyDiscard
    && resolveCancelledDiscardSubjectV1(previous) !== null;
}

export function decideExternalSessionOperationUpdateV1(
  previousInput: ExternalSessionOperationRecordV1,
  nextInput: ExternalSessionOperationRecordV1,
): ExternalSessionOperationUpdateDecisionV1 {
  const previous = ExternalSessionOperationRecordV1Schema.parse(previousInput);
  const next = ExternalSessionOperationRecordV1Schema.parse(nextInput);

  if (previous.operationId !== next.operationId) {
    return Object.freeze({ kind: 'operation_mismatch' });
  }
  if (
    classifyExternalSessionOperationIdempotencyV1(previous.request, next.request).kind
    !== 'same_operation'
    || JSON.stringify(previous.authorIntent)
      !== JSON.stringify(next.authorIntent)
  ) {
    return Object.freeze({ kind: 'semantic_mismatch' });
  }
  if (next.revision === previous.revision) {
    return JSON.stringify(previous) === JSON.stringify(next)
      ? Object.freeze({ kind: 'duplicate' })
      : Object.freeze({ kind: 'stale_revision' });
  }
  if (next.revision < previous.revision) {
    return Object.freeze({ kind: 'stale_revision' });
  }
  if (next.revision !== previous.revision + 1) {
    return Object.freeze({ kind: 'revision_gap' });
  }
  if (
    isExternalSessionOperationTerminalStatusV1(previous.status)
    && !isCancelledDiscardTransition(previous, next)
  ) {
    return Object.freeze({ kind: 'terminal_operation' });
  }
  if (next.updatedAtMs < previous.updatedAtMs) {
    return Object.freeze({ kind: 'updated_at_regression' });
  }

  const timeline = resolveExternalSessionOperationTimelineV1(previous.request);
  const returnsToPersistedCatchUp = previous.request.plan === 'takeover'
    && previous.request.targetStorageMode === 'persisted'
    && previous.status === 'running'
    && previous.phase === 'admitting'
    && previous.fence.kind === 'none'
    && previous.publication !== undefined
    && next.status === 'awaiting_user_resume'
    && next.phase === 'final_catch_up'
    && next.retryTargetPhase === 'final_catch_up'
    && next.fence.kind === 'incomplete_update'
    && publicationsEqual(previous.publication, next.fence.publication);
  if (timeline.indexOf(next.phase) < timeline.indexOf(previous.phase) && !returnsToPersistedCatchUp) {
    return Object.freeze({ kind: 'phase_regression' });
  }
  return Object.freeze({ kind: 'accept' });
}

/** Phase safety shared by the durable executor and its public control projections. */
export function canCancelExternalSessionOperationV1(operation: ExternalSessionOperationRecordV1 | ExternalSessionOperationProgressV1): boolean {
  if (operation.status === 'cancel_requested') return true;
  if (isExternalSessionOperationTerminalStatusV1(operation.status) || operation.status === 'reconciliation_required') return false;
  if (operation.request.plan === 'takeover' && operation.request.targetStorageMode === 'external-linked') {
    return (operation.status === 'awaiting_user_resume' && ['validating', 'quiescing', 'admitting'].includes(operation.phase))
      || (operation.status === 'failed' && ['quiescing', 'admitting'].includes(operation.phase));
  }
  if (operation.request.plan === 'takeover' && (
    ['admitting', 'spawning', 'finalizing'].includes(operation.phase)
    || operation.currentStorageState === 'snapshot_complete'
  )) return false;
  if (operation.request.plan === 'materialize'
    && operation.priorStableStorage.state === 'snapshot_complete'
    && operation.phase === 'staging' && operation.checkpoint.stagedItemCount === 0) {
    // Public progress cannot prove that the first private staging checkpoint is settled.
    return 'bindings' in operation && operation.bindings.privateStagingId === undefined;
  }
  return true;
}
