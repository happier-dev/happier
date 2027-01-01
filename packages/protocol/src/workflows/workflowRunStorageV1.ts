import { answerReader, createAnswerReadSchema } from '../json/storedReadSchema.js';
import { WorkflowTurnPurposeV1Schema } from './workflowTurnPurposeV1.js';
import { SerializedUsageCostUsdSchema } from '../usage/usageMoney.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { WorkflowRunSummariesRequestV1 } from './actionsV1.js';
import type { WorkflowRunReadingsRequestV1 } from './workflowRunReadingsV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { WORKFLOW_ACTION_APPROVAL_SIGNING_KIND_BYTE } from '../crypto/accountScopedCipherEnvelope.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { AgentPermissionIntentV1Schema } from '../runtime/permissionIntentV1.js';
import { SessionInputEnqueueResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { RepositoryWorkflowLookupKeyV1Schema, WorkflowInvocationRecordIdSchema, WorkflowRunIdV1Schema } from './workflowIdsV1.js';
import { BinaryBlobContentKindV1Schema } from '../storage/binaryBlobV1.js';
import { deriveAccountPrivateArtifactCreateIdentityV1 } from '../artifacts/idScope.js';
import type { WorkflowInvocationReportStoredBindingV1 } from './workflowStoredContentV1.js';
import { deriveWorkflowReplacementId } from './workflowInvocationIdentityV1.js';
import { WorkflowRunRevisionAttributionV1Schema } from './workflowRunStepSettingsV1.js';

export const WorkflowRunOnStopV1Schema = lazyZodSchema(() => z.strictObject({
  actionId: z.string().check(z.minLength(1)),
  input: z.record(z.string(), StrictJsonValueSchema),
}));
export type WorkflowRunOnStopV1 = z.infer<typeof WorkflowRunOnStopV1Schema>;

export const WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1 = 'application/vnd.happier.workflow-run-stop+json';

export function supportsWorkflowRunOnStopV1(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'workflowRunOnStop' in value && value.workflowRunOnStop === 1;
}

export function supportsScopedWorkflowOriginReportV1(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'scopedWorkflowOriginReport' in value
    && value.scopedWorkflowOriginReport === 1;
}

// This existing probe also carries additive Run storage wire capabilities.
export const WORKFLOW_RUN_FILM_CAPABILITY_HTTP_PATH = '/v3/workflow-runs/film-capability';
export function supportsWorkflowRunFilmV1(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'workflowRunFilm' in value && value.workflowRunFilm === 1;
}

export const WORKFLOW_RUN_FILM_HTTP_PATH = '/v3/workflow-runs/:runId/invocations/:invocationId/film';
export const WORKFLOW_RUN_FILM_CONTENT_TYPE_V1 = 'application/vnd.happier.workflow-run-film-v1';

export function bindWorkflowRunFilmHttpPathV1(runId: string, invocationId: string): string {
  return WORKFLOW_RUN_FILM_HTTP_PATH.replace(':runId', encodeURIComponent(runId))
    .replace(':invocationId', encodeURIComponent(invocationId));
}

export const WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH = '/v3/workflow-runs/:runId/files/:fileId';
export const WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH = '/v3/workflow-runs/:runId/files/:fileId/conversion';
export const WORKFLOW_RUN_FILE_CANCEL_CONVERSION_HTTP_PATH = '/v3/workflow-runs/file-conversions/:uploadId';

export function bindWorkflowRunFileHttpPathV1(path: typeof WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH | typeof WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH,
  runId: string, fileId: string): string {
  return path.replace(':runId', encodeURIComponent(runId)).replace(':fileId', encodeURIComponent(fileId));
}

export const WorkflowRunFileUploadSegmentV1Schema = lazyZodSchema(() => z.strictObject({
  t: BinaryBlobContentKindV1Schema,
  storedSizeBytes: z.number().check(z.int(), z.nonnegative()),
}));

const invocationFileClaimV1 = () => ({
  publisherMachineId: z.string().check(z.minLength(1)),
  parentAttempt: z.number().check(z.int(), z.nonnegative()),
});

export const WorkflowRunFilmUploadV1Schema = lazyZodSchema(() => z.strictObject({
  ...invocationFileClaimV1(),
  filmEnvelope: z.string().check(z.minLength(1)),
  previousEnvelope: z.optional(z.string()),
  file: z.optional(z.strictObject({
    id: z.uuid(),
    ...WorkflowRunFileUploadSegmentV1Schema.shape,
  })),
}));
export type WorkflowRunFilmUploadV1 = z.infer<typeof WorkflowRunFilmUploadV1Schema>;

export const WorkflowRunReportUploadV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: z.literal('invocation_report'),
  ...invocationFileClaimV1(),
  storedSizeBytes: WorkflowRunFileUploadSegmentV1Schema.shape.storedSizeBytes,
}));
export type WorkflowRunReportUploadV1 = z.infer<typeof WorkflowRunReportUploadV1Schema>;

export const WorkflowRunInvocationFileUploadV1Schema = lazyZodSchema(() => z.union([
  WorkflowRunFilmUploadV1Schema, WorkflowRunReportUploadV1Schema,
]));

const WORKFLOW_RUN_REPORT_FILE_ID_PREFIX = 'report-';

export function workflowRunReportFileIdV1(accountId: string, runId: string, invocationId: string): string {
  const binding: WorkflowInvocationReportStoredBindingV1 = { v: 1, purpose: 'invocation_report', accountId, runId, recordId: invocationId };
  return `${WORKFLOW_RUN_REPORT_FILE_ID_PREFIX}${deriveWorkflowReplacementId([binding.purpose, binding.accountId, binding.runId, binding.recordId])}`;
}

export function workflowRunReportArtifactIdentityV1(accountId: string, runId: string, invocationId: string) {
  return deriveAccountPrivateArtifactCreateIdentityV1(accountId, JSON.stringify(['invocation_report', runId, invocationId]), null);
}

export const WorkflowRunReportFileIdV1Schema = z.string().check(z.regex(/^report-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/));

export const WorkflowRunReportOutcomeV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('posted'), artifactId: z.uuid() }),
  z.strictObject({ status: z.literal('kept'), fileId: WorkflowRunReportFileIdV1Schema, reason: z.enum([
    'report_origin_unavailable', 'report_publication_unavailable',
  ]) }),
  z.strictObject({ status: z.literal('discarded'), reason: z.literal('report_account_encryption_changed') }),
]));
export type WorkflowRunReportOutcomeV1 = z.infer<typeof WorkflowRunReportOutcomeV1Schema>;
export const WorkflowRunReportOutcomeV1Reader = answerReader(WorkflowRunReportOutcomeV1Schema);

export const WorkflowObservationDigestSchema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)));

export const WorkflowRunObservationReservationResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  reserved: z.boolean(),
  runId: z.string().check(z.minLength(1)),
})));

export const WorkflowPaidWorkObservationV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  observedAt: z.number().check(z.int(), z.nonnegative()),
  reportedCostUsd: z.number().check(z.nonnegative()),
}));
export type WorkflowPaidWorkObservationV1 = z.infer<typeof WorkflowPaidWorkObservationV1Schema>;

export const WorkflowPaidWorkMonthV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  settledUsd: SerializedUsageCostUsdSchema,
})));

export const WORKFLOW_RUN_STORAGE_HTTP_PATH = '/v3/automations/runs/workflow-storage';

/** Exact requested lookup key for each Run in a repository membership page. */
export const WorkflowRunListRepositoryLookupKeyByRunIdV1Schema = lazyZodSchema(() =>
  z.record(WorkflowRunIdV1Schema, RepositoryWorkflowLookupKeyV1Schema));
/** A worker carrying a pressed Run names it before Home considers the held assignment. This is a routing hint. */
export const PRESSED_WORKFLOW_RUN_HEADER_V1 = 'x-happier-pressed-workflow-run';

/** A host-owned sibling of the execution root, outside the authored member slots. */
export const WORKFLOW_ADMISSION_REVIEW_SLOT_V1 = Object.freeze({
  parentRecordId: null,
  memberOrdinal: '1',
  attempt: '0',
  // Execution sequences grow from zero. The signed database maximum is reserved for this sibling.
  sequence: '9223372036854775807',
});

export const WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1 = 'approve-pull-request-head';

export function workflowAdmissionReviewIdV1(runId: string): string {
  return deriveWorkflowReplacementId(['workflow.admission-review', runId]);
}

export function isWorkflowAdmissionReviewInvocationV1(row: Readonly<{ id: string; runId: string; sequence: string | bigint }>): boolean {
  return String(row.sequence) === WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence && row.id === workflowAdmissionReviewIdV1(row.runId);
}

// The root uses zero, and the admission review uses one. Authored members always name their parent.
export const WORKFLOW_RUN_REVISION_MEMBER_ORDINAL_V1 = '2';

export function workflowRunRevisionRecordIdV1(runId: string, editorAccountId: string, requestId: string): string {
  return deriveWorkflowReplacementId(['workflow.run-revision', runId, editorAccountId, requestId]);
}

export function isWorkflowRunRevisionRecordV1(row: Readonly<{ parentRecordId: string | null; memberOrdinal: string | bigint }>): boolean {
  return row.parentRecordId === null && String(row.memberOrdinal) === WORKFLOW_RUN_REVISION_MEMBER_ORDINAL_V1;
}

export const WorkflowRunRevisionRecordV1Schema = lazyZodSchema(() => z.strictObject({
  id: WorkflowInvocationRecordIdSchema,
  revision: z.number().check(z.int(), z.positive()),
  contentEnvelope: z.string().check(z.minLength(1)),
}));
export type WorkflowRunRevisionRecordV1 = z.infer<typeof WorkflowRunRevisionRecordV1Schema>;

export const WorkflowRunRevisionRangeV1Schema = lazyZodSchema(() => z.strictObject({
  afterRevision: z.number().check(z.int(), z.nonnegative()),
  throughRevision: WorkflowRunRevisionRecordV1Schema.shape.revision,
}).check(z.refine(range => range.afterRevision < range.throughRevision)));
export type WorkflowRunRevisionRangeV1 = z.infer<typeof WorkflowRunRevisionRangeV1Schema>;

export const WorkflowRunRevisionOperandV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: WorkflowInvocationRecordIdSchema,
  revisionRecord: WorkflowRunRevisionRecordV1Schema,
}));
export const WorkflowRunRevisionSubmissionV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  ...WorkflowRunRevisionOperandV1Schema.shape,
}));
export type WorkflowRunRevisionSubmissionV1 = z.infer<typeof WorkflowRunRevisionSubmissionV1Schema>;

export const WORKFLOW_RUN_REVISION_DAEMON_RPC_METHOD_V1 = 'workflow.runRevision.submit.v1';

const WorkflowRunRevisionAdmittedSubmissionV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowRunRevisionSubmissionV1Schema.shape,
  ...WorkflowRunRevisionAttributionV1Schema.shape,
}));
export type WorkflowRunRevisionAdmittedSubmissionV1 = z.infer<typeof WorkflowRunRevisionAdmittedSubmissionV1Schema>;

export const WorkflowRunRevisionDispatchV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowRunRevisionAdmittedSubmissionV1Schema.shape,
  attempt: z.number().check(z.int(), z.nonnegative()),
  target: z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    installationId: z.string().check(z.minLength(1)),
  }),
}));
export type WorkflowRunRevisionDispatchV1 = z.infer<typeof WorkflowRunRevisionDispatchV1Schema>;

export function workflowActionApprovalIdV1(actionRecordId: string): string {
  return `approval-${deriveWorkflowReplacementId(['workflow.action-approval', actionRecordId])}`;
}

export function isWorkflowActionApprovalInvocationV1(row: Readonly<{ id: string; parentRecordId: string | null }>): boolean {
  return row.parentRecordId !== null && row.id === workflowActionApprovalIdV1(row.parentRecordId);
}

export const WorkflowActionApprovalDecisionV1Schema = lazyZodSchema(() => z.enum(['allow', 'deny']));
export const WorkflowActionApprovalFactsV1Schema = lazyZodSchema(() => z.strictObject({
  actionId: z.string().check(z.minLength(1)),
  input: StrictJsonValueSchema,
  actionRecordId: z.string().check(z.minLength(1)),
  answer: z.optional(z.strictObject({
    decision: WorkflowActionApprovalDecisionV1Schema,
    revision: z.string().check(z.regex(/^(?:0|[1-9][0-9]*)$/)),
    signature: z.optional(z.string()),
  })),
}));
export type WorkflowActionApprovalFactsV1 = z.infer<typeof WorkflowActionApprovalFactsV1Schema>;

export function digestWorkflowActionApprovalInputV1(input: WorkflowActionApprovalFactsV1['input']): string {
  return computeCanonicalDomainSeparatedDigest('workflow.action-approval.input.v1', [createCanonicalJsonSigningInput(input)]);
}

export function createWorkflowActionApprovalSigningInputV1(facts: Readonly<{
  runId: string;
  recordId: string;
  actionId: string;
  inputDigest: string;
  revision: string;
  decision: z.infer<typeof WorkflowActionApprovalDecisionV1Schema>;
}>): Uint8Array {
  const payload = new TextEncoder().encode(createCanonicalJsonSigningInput(facts));
  const message = new Uint8Array(payload.length + 1);
  message[0] = WORKFLOW_ACTION_APPROVAL_SIGNING_KIND_BYTE;
  message.set(payload, 1);
  return message;
}

export const WorkflowPrAdmissionReviewFactsV1Schema = lazyZodSchema(() => z.strictObject({
  occurrenceKey: z.string().check(z.minLength(1)),
  headSha: z.string().check(z.regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i)),
  repository: z.string().check(z.minLength(1)),
  number: z.number().check(z.int(), z.positive()),
  author: z.optional(z.string().check(z.minLength(1))),
  automaticLocatorRepair: z.optional(z.boolean()),
}));

/**
 * The storage owner admits these reads and durable intents through ordinary
 * Account credentials. All other operations require the exact worker publisher;
 * unknown operations fail closed rather than acquiring Account authority.
 */
export function isWorkflowRunExecutorStorageOperationV1(operation: unknown): boolean {
  switch (operation) {
    case 'get':
    case 'read_state.set':
    case 'wait':
    case 'list':
    case 'summaries':
    case 'readings':
    case 'delivery.pull':
    case 'delivery.ack':
    case 'delivery.handover':
    case 'origin-input.withdrawn':
    case 'invocations.list':
    case 'invocations.get':
    case 'invocations.current':
    case 'invocations.publish_draft':
    case 'invocations.complete_review':
    case 'invocations.recover':
    case 'run-revisions.read':
    case 'run-revisions.submit':
    case 'run-key.census':
    case 'run-key.commit':
    case 'pause':
    case 'resume':
    case 'cancel':
    case 'delete':
      return false;
    default:
      return true;
  }
}
export const WorkflowRunHomeOriginInputV1Schema = lazyZodSchema(() => z.strictObject({
  invocationRecordId: WorkflowInvocationRecordIdSchema,
  text: z.string().check(z.minLength(1)),
  permissionMode: z.optional(asProtocolZod(AgentPermissionIntentV1Schema)),
  turnPurpose: z.optional(WorkflowTurnPurposeV1Schema),
}));
export type WorkflowRunHomeOriginInputV1 = z.infer<typeof WorkflowRunHomeOriginInputV1Schema>;

export const WorkflowRunHomeOriginCancelV1Schema = lazyZodSchema(() => z.strictObject({
  invocationRecordId: WorkflowInvocationRecordIdSchema,
  sessionId: z.string().check(z.minLength(1)),
}));
export type WorkflowRunHomeOriginCancelV1 = z.infer<typeof WorkflowRunHomeOriginCancelV1Schema>;

export const WorkflowRunHomeOriginResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('machine') }),
  z.strictObject({ kind: z.literal('home'), sessionId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('cancel'), sessionId: z.string().check(z.minLength(1)),
    result: z.enum(['withdrawn', 'unconfirmed']) }),
  z.strictObject({ kind: z.literal('refused'), code: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('input'), sessionId: z.string().check(z.minLength(1)), result: SessionInputEnqueueResultV1Schema }),
])));
export type WorkflowRunHomeOriginResponseV1 = z.infer<typeof WorkflowRunHomeOriginResponseV1Schema>;

/** Storage operations sent by workflow owners and workers. */
export type WorkflowRunStorageOperation = Readonly<Record<string, unknown> & {
  operation:
    | 'discussion.canvas.create'
    | 'admit' | 'accepted-snapshot.resolve' | 'initialize' | 'get' | 'wait' | 'pause' | 'resume' | 'cancel' | 'delete' | 'read_state.set' | 'list' | 'recovery.list'
    | 'observation.reserve' | 'invocations.list' | 'invocations.admit' | 'invocations.record_admission' | 'invocations.read_admission' | 'invocations.get' | 'invocations.current' | 'invocations.fact'
    | 'invocations.publish_draft' | 'invocations.complete_review' | 'transition' | 'invocations.recover'
    | 'run-revisions.read' | 'run-revisions.submit' | 'delivery.pull' | 'delivery.ack' | 'delivery.handover' | 'origin-input.withdrawn' | 'origin-input.home' | 'run-key.census' | 'run-key.commit';
}> | Readonly<Record<string, unknown> & {
  operation: 'summaries';
  request: WorkflowRunSummariesRequestV1;
  pageByteLimit: number;
}> | Readonly<Record<string, unknown> & WorkflowRunReadingsRequestV1> | Readonly<Record<string, unknown> & {
  runId: string;
  parentAttempt: number;
} & (
  | { operation: 'usage.month' }
  | { operation: 'usage.spending'; dateRange: import('../usage/workSpendingLimitV1.js').WorkSpendingLimitDateRange }
  | { operation: 'usage.settle'; observation: WorkflowPaidWorkObservationV1 }
)>;

