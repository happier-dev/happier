import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { BrowserHttpUrlV1Schema } from '../../browser/url.js';
import { EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH, ExecutionRunCompletionV1Schema } from '../../execution/runs/completionInputV1.js';
import { decodeExecutionRunJsonText } from '../../execution/runs/resultContract.js';
import { ExecutionRunResumeHandleSchema } from '../../execution/runs/startRequest.js';
import { ExecutionRunTerminalStatusSchema } from '../../execution/runs/waitForTerminal.js';
import { PluginUiOpenSurfaceRequestV1Schema } from '../../plugins/ui/hostApiRequests.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { defineProtocolNumber, defineProtocolObject, defineProtocolString } from '../../plugins/actions/protocolComposableSchema.js';
import {
  WorkflowInvocationRecordIdSchema,
  WorkflowRunIdV1Schema,
} from '../../workflows/workflowIdsV1.js';
import { WorkflowRunStateV1Schema } from '../../workflows/workflowRunStateV1.js';
import { AppFeaturePageV1Schema } from '../../qa/appFeaturePageV1.js';
import { ReturnedCheckV1Schema } from '../../artifacts/artifactReturnedV1.js';
import { ScmCommitOidSchema } from '../../scm/commitPublication.js';
import { ExecutionRunIdSchema, SessionIdSchema } from '../idsV1.js';
import { SessionRuntimeIssueV1Schema } from '../control/runtimeIssueV1.js';
import type { FollowEventV1 } from '../follow/sessionFollowPolicyV1.js';
import { SessionSourceRequestIdentityFieldsV1 } from '../follow/sessionFollowSourceOccurrenceV1.js';
import { ImageRectV1Schema } from '../media/imageMarksV1.js';
import { PendingLocalIdSchema } from '../pending/pendingLocalId.js';
import { classifyWorkerUpdateEventV1 } from './classifyWorkerUpdateEventV1.js';
import { StartedByV1Schema, type StartedByV1 } from './startedByV1.js';

export { classifyWorkerUpdateEventV1, WORKFLOW_RUN_WORKER_REPORT_STATES_V1 } from './classifyWorkerUpdateEventV1.js';

const WorkerUpdateSessionIdV1Schema = asProtocolZod<string, string>(SessionIdSchema);
const ArtifactReferenceId = defineProtocolString({ minLength: 1 });
const ArtifactBodyVersion = defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const WorkerKeptArtifactAddressV1ProtocolSchema = defineProtocolObject({
  artifactId: ArtifactReferenceId,
  bodyVersion: ArtifactBodyVersion,
}, { policy: 'closed' });
export const WorkerKeptArtifactAddressV1Schema = asProtocolZod(WorkerKeptArtifactAddressV1ProtocolSchema);
export type WorkerKeptArtifactAddressV1 = z.infer<typeof WorkerKeptArtifactAddressV1Schema>;
/** What the host adds when it keeps a listed file. `title` is the worker's own name for the thing. */
const DeliverableTitle = z.string().check(z.trim(), z.minLength(1));
const KeptDeliverableFields = {
  bodyVersion: z.optional(asProtocolZod(ArtifactBodyVersion)),
  title: z.optional(DeliverableTitle),
  mime: z.optional(z.string().check(z.minLength(1))),
  sourcePath: z.optional(z.string().check(z.minLength(1))),
};
/** What the worker checked on this one thing. */
const DeliverableChecks = z.optional(z.array(ReturnedCheckV1Schema));
/** A refusal from the host that tried to keep or record this result. */
const DeliverableNotKept = z.optional(z.strictObject({ code: z.string().check(z.minLength(1)) }));
const WorkerReportNote = z.optional(z.string().check(z.maxLength(EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH)));

/** Paths are portable workspace-relative wire paths, not arbitrary machine paths. */
export const WorkerDeliverableReferenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('workspace_file'),
    sessionId: WorkerUpdateSessionIdV1Schema,
    path: z.string().check(z.minLength(1), z.refine(path => !path.includes('\0') && !path.includes('\\')
      && !path.startsWith('~') && !/^[a-zA-Z]:/.test(path)
      && path.split('/').every(part => part !== '' && part !== '.' && part !== '..'))),
    title: KeptDeliverableFields.title,
    checks: DeliverableChecks,
    notKept: DeliverableNotKept,
  }),
  // The containing report supplies the Home. A ref cannot select a foreign Account.
  z.strictObject({ kind: z.literal('artifact'), artifactId: asProtocolZod(ArtifactReferenceId), ...KeptDeliverableFields,
    checks: DeliverableChecks, notKept: DeliverableNotKept }),
  z.strictObject({ kind: z.literal('screenshot'), artifactId: asProtocolZod(ArtifactReferenceId), ...KeptDeliverableFields }),
  z.strictObject({ kind: z.literal('check_outcome'), ...ReturnedCheckV1Schema.shape }),
  z.strictObject({
    kind: z.literal('pull_request'),
    url: BrowserHttpUrlV1Schema,
    headSha: z.optional(ScmCommitOidSchema),
    notKept: DeliverableNotKept,
  }),
  z.strictObject({ kind: z.literal('preview_url'), url: BrowserHttpUrlV1Schema }),
  z.strictObject({
    kind: z.literal('source_item'),
    title: DeliverableTitle,
    address: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('url'), url: BrowserHttpUrlV1Schema }),
      z.strictObject({ kind: z.literal('plugin'), open: PluginUiOpenSurfaceRequestV1Schema }),
    ]),
    checks: DeliverableChecks,
    notKept: DeliverableNotKept,
  }),
]));
export type WorkerDeliverableReferenceV1 = z.infer<typeof WorkerDeliverableReferenceV1Schema>;
/** The item's address as text in a copied or stored Workflow answer. */
export function formatWorkerSourceItemV1(reference: Extract<WorkerDeliverableReferenceV1, { kind: 'source_item' }>): string {
  const { address, title } = reference;
  if (address.kind === 'url') return `${title} (${address.url})`;
  const { destination, subPath, input } = address.open;
  const path = subPath ? `/${subPath}` : '';
  const inputText = input === undefined ? '' : ` ${JSON.stringify(input)}`;
  return `${title} (${destination.pluginId}/${destination.localId}${path}${inputText})`;
}
export function workerDeliverablesBelongToSessionV1(deliverables: readonly WorkerDeliverableReferenceV1[] | undefined, sessionId: string | null | undefined): boolean {
  return !deliverables?.some(ref => ref.kind === 'workspace_file' && ref.sessionId !== sessionId);
}
/** What the worker wrote. The address the host adds must never push an admitted report over its bound. */
const measureWorkerDeliverablesV1 = (refs: readonly WorkerDeliverableReferenceV1[]): number => JSON.stringify(refs.map(ref => {
  if (ref.kind === 'artifact' || ref.kind === 'screenshot') {
    const { bodyVersion, mime, sourcePath, ...kept } = ref;
    if ('notKept' in kept) {
      const { notKept, ...authored } = kept;
      return authored;
    }
    return kept;
  }
  if (ref.kind === 'workspace_file' || ref.kind === 'pull_request' || ref.kind === 'source_item') {
    const { notKept, ...authored } = ref;
    return authored;
  }
  return ref;
})).length;
export const WorkerDeliverablesV1Schema = lazyZodSchema(() => z.array(WorkerDeliverableReferenceV1Schema).check(z.refine(refs => measureWorkerDeliverablesV1(refs) <= EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH)));

/** References share the existing result budget; no second retained payload. */
export function workerDeliverableResultMaxLengthV1(
  deliverables?: readonly WorkerDeliverableReferenceV1[],
  notes?: Readonly<{ deviations?: string; nextStep?: string }>,
): number {
  const deliverableLength = deliverables?.length ? measureWorkerDeliverablesV1(deliverables) : 0;
  return EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH - deliverableLength
    - (notes?.deviations?.length ?? 0) - (notes?.nextStep?.length ?? 0);
}
export function refineWorkerDeliverableResultV1(report: Readonly<{ summary?: string;
  deliverables?: readonly WorkerDeliverableReferenceV1[]; deviations?: string; nextStep?: string }>, context: z.core.$RefinementCtx): void {
  if ((report.summary?.length ?? 0) > workerDeliverableResultMaxLengthV1(report.deliverables, report)) {
    context.addIssue({ code: "custom", path: ['summary'], message: 'Worker report exceeds the completion result bound' });
  }
}
export const WorkerDirectionOccurrenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('question_answer'), ...SessionSourceRequestIdentityFieldsV1 }),
  z.strictObject({ kind: z.literal('steer'), localId: PendingLocalIdSchema }),
]));
export type WorkerDirectionOccurrenceV1 = z.infer<typeof WorkerDirectionOccurrenceV1Schema>;

/** An occurrence addressed to the lead of the reporting Session when the host admitted its update. */
const WorkerDirectionReportV1Schema = lazyZodSchema(() => z.strictObject({
  leadSessionId: WorkerUpdateSessionIdV1Schema,
  occurrence: WorkerDirectionOccurrenceV1Schema,
}));

const AppFeatureText = z.string().check(z.trim(), z.minLength(1));

const Evidence = lazyZodSchema(() => z.strictObject({ requestId: AppFeatureText, targetId: AppFeatureText }));

export const AppFeaturePictureChoiceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('request'), requestId: AppFeatureText, crop: ImageRectV1Schema }),
    z.strictObject({ kind: z.literal('moment'), recordingId: AppFeatureText, chapterId: AppFeatureText, atMs: z.number().check(z.int(), z.nonnegative()), crop: ImageRectV1Schema }),
]));

// Posting never takes a media, Session or Review address from the tester. The joined report supplies it.
export const AppFeatureDiscoveryV1Schema = lazyZodSchema(() => z.strictObject({
  page: z.omit(AppFeaturePageV1Schema, { picture: true, recording: true }),
  evidence: z.optional(Evidence),
  picture: z.optional(AppFeaturePictureChoiceV1Schema),
}).check(z.refine(({ page, evidence, picture }) => page.notReached === undefined
  ? evidence !== undefined
  : page.worksWhen === undefined && picture === undefined,
  'A reached feature needs step evidence. An unreached feature has no result or picture.')));
export type AppFeatureDiscoveryV1 = z.infer<typeof AppFeatureDiscoveryV1Schema>;

const WorkerReportContentFields = () => ({
  summary: ExecutionRunCompletionV1Schema.shape.summary._zod.def.innerType,
  deliverables: z.optional(WorkerDeliverablesV1Schema),
  deviations: WorkerReportNote,
  nextStep: WorkerReportNote,
  appFeature: z.optional(AppFeatureDiscoveryV1Schema),
});
export type VersionedWorkerArtifactV1 = Extract<WorkerDeliverableReferenceV1, { kind: 'artifact' }> & Readonly<{ bodyVersion: number }>;

export function isVersionedArtifact(item: WorkerDeliverableReferenceV1): item is VersionedWorkerArtifactV1 {
  return item.kind === 'artifact' && item.bodyVersion !== undefined;
}

export const SessionUpdatePostInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkerReportContentFields(),
  reportsOccurrence: z.optional(WorkerDirectionOccurrenceV1Schema),
}).check(z.superRefine(refineWorkerDeliverableResultV1)));
/** Host-stamped report fields stored under the worker's existing transcript event. */
export const SessionWorkerReportV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkerReportContentFields(),
  directionReport: z.optional(WorkerDirectionReportV1Schema),
}));
export type SessionWorkerReportV1 = z.infer<typeof SessionWorkerReportV1Schema>;
export type SessionUpdatePostInputV1 = z.infer<typeof SessionUpdatePostInputV1Schema>;

export function readVersionedArtifactReportV1(value: unknown): SessionUpdatePostInputV1 | undefined {
  const parsed = SessionUpdatePostInputV1Schema.safeParse(value);
  return parsed.success && parsed.data.deliverables?.some(isVersionedArtifact) ? parsed.data : undefined;
}

/**
 * A worker's answer that is only text can be its report, written as one JSON object. `rejected` is an object that does
 * not hold up as a report. Every other answer is ordinary text, also JSON without the report's list: null.
 */
export function readWorkerReportTextV1(text: string): Readonly<{ report: SessionUpdatePostInputV1 } | { rejected: unknown }> | null {
  const decoded = decodeExecutionRunJsonText(text);
  if (!decoded.ok) return null;
  const parsed = SessionUpdatePostInputV1Schema.safeParse(decoded.value);
  if (!parsed.success) return { rejected: decoded.value };
  return parsed.data.deliverables ? { report: parsed.data } : null;
}

/** What a person reads or hears of an answer in a line or a notification: a report's summary, any other text as it is. */
export function readWorkerAnswerPreviewTextV1(text: string): string {
  // Only a text that can be one is parsed: previews are made for every message.
  const answer = /^\s*[{`]/u.test(text) && text.includes('"deliverables"') ? readWorkerReportTextV1(text) : null;
  return answer && 'report' in answer ? answer.report.summary : text;
}
export const SessionUpdatePostOutputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: WorkerUpdateSessionIdV1Schema,
  localId: z.string().check(z.minLength(1)),
  persisted: z.literal(true),
  deliverables: z.optional(z.array(z.strictObject({
    kind: z.literal('artifact'),
    artifactId: asProtocolZod(ArtifactReferenceId),
    bodyVersion: asProtocolZod(ArtifactBodyVersion),
    title: KeptDeliverableFields.title,
    sourcePath: KeptDeliverableFields.sourcePath,
    /** The document is there as before. Only its return couldn't be recorded on it. */
    notKept: DeliverableNotKept,
  }))),
  /** Immediate agent feedback. The transcript's kept-file reference still carries only the code. */
  filesNotKept: z.optional(z.array(z.strictObject({
    path: z.string().check(z.minLength(1)),
    code: z.string().check(z.minLength(1)),
    message: z.optional(z.string()),
  }))),
}));
export type SessionUpdatePostOutputV1 = z.infer<typeof SessionUpdatePostOutputV1Schema>;

/** Epoch 1: the envelope and every nested identity/engine object are closed. */
export const WorkerUpdateTranscriptPointerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('session'),
    sessionId: WorkerUpdateSessionIdV1Schema,
    seq: z.optional(z.number().check(z.int(), z.nonnegative())),
  }),
  z.strictObject({
    kind: z.literal('execution_run'),
    sessionId: WorkerUpdateSessionIdV1Schema,
    runId: ExecutionRunIdSchema,
  }),
  z.strictObject({
    kind: z.literal('workflow_run'),
    runId: WorkflowRunIdV1Schema,
    invocationRecordId: z.optional(WorkflowInvocationRecordIdSchema),
  }),
]));
export type WorkerUpdateTranscriptPointerV1 = z.infer<typeof WorkerUpdateTranscriptPointerV1Schema>;

/** Authored command content and elapsed times observed by the active helper's host. */
export const WorkerQuietFactsV1Schema = lazyZodSchema(() => z.strictObject({
  elapsedMs: z.number().check(z.int(), z.nonnegative()),
  command: z.optional(z.strictObject({
    name: z.string().check(z.minLength(1)),
    elapsedMs: z.number().check(z.int(), z.nonnegative()),
  })),
}));
export type WorkerQuietFactsV1 = z.infer<typeof WorkerQuietFactsV1Schema>;

const WorkerUpdateFieldsV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  wake: z.enum(['finished', 'needs_you', 'stalled', 'published', 'quiet']),
  engine: z.optional(z.strictObject({
    agentId: z.string().check(z.minLength(1)),
    modelId: z.optional(z.string().check(z.minLength(1))),
  })),
  headline: z.string().check(z.minLength(1)),
  // Native final messages remain complete until the receiving host fits its
  // optional context against the active Provider's actual allowance.
  result: z.optional(z.string()),
  quietV1: z.optional(WorkerQuietFactsV1Schema),
  deliverables: z.optional(WorkerDeliverablesV1Schema),
  deviations: WorkerReportNote,
  nextStep: WorkerReportNote,
  truncated: z.optional(z.boolean()),
  transcriptPointer: z.optional(WorkerUpdateTranscriptPointerV1Schema),
  meantFor: z.optional<z.ZodMiniType<StartedByV1>>(StartedByV1Schema),
  canInspect: z.boolean(),
  runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
}));

export const WorkerUpdateV1Schema = lazyZodSchema(() => z.discriminatedUnion('workerKind', [
  z.extend(WorkerUpdateFieldsV1Schema, {
    workerKind: z.literal('session'),
    workerId: WorkerUpdateSessionIdV1Schema,
    ownerState: z.enum(['settled', 'failed', 'cancelled', 'needs_input', 'stalled', 'published', 'running']),
    directionReport: z.optional(WorkerDirectionReportV1Schema),
  }),
  z.extend(WorkerUpdateFieldsV1Schema, {
    workerKind: z.literal('execution_run'),
    workerId: ExecutionRunIdSchema,
    ownerState: z.union([ExecutionRunTerminalStatusSchema, z.literal('running')]),
    executionRunOutcome: z.optional(z.strictObject({
      error: z.optional(z.strictObject({
        code: z.string().check(z.minLength(1)),
        message: z.string().check(z.minLength(1)),
      })),
      resumeHandle: z.optional(ExecutionRunResumeHandleSchema),
    })),
  }),
  z.extend(WorkerUpdateFieldsV1Schema, {
    workerKind: z.literal('workflow_run'),
    workerId: WorkflowRunIdV1Schema,
    ownerState: WorkflowRunStateV1Schema,
  }),
]).check(z.superRefine((update, context) => {
  const isQuiet = update.workerKind !== 'workflow_run' && update.ownerState === 'running';
  if ((update.wake === 'quiet') !== isQuiet || (isQuiet && update.workerKind === 'execution_run'
    && update.executionRunOutcome !== undefined)) {
    context.addIssue({ code: 'custom', path: ['wake'], message: 'A quiet update describes an active helper' });
  }
  if (update.quietV1 && !isQuiet) {
    context.addIssue({ code: 'custom', path: ['quietV1'], message: 'Quiet facts belong to an active helper' });
  }
  if (update.workerKind === 'session' && update.directionReport && update.ownerState !== 'published') {
    context.addIssue({ code: 'custom', path: ['directionReport'], message: 'A direction report belongs to an explicit worker update' });
  }
  const sourceSessionId = update.workerKind === 'session' ? update.workerId
    : update.transcriptPointer?.kind === 'execution_run' ? update.transcriptPointer.sessionId : null;
  if (!workerDeliverablesBelongToSessionV1(update.deliverables, sourceSessionId)) {
    context.addIssue({ code: "custom", path: ['deliverables'], message: 'Workspace deliverables must belong to the worker source Session' });
  }
  if (update.truncated === true && update.transcriptPointer === undefined) {
    context.addIssue({
      code: "custom",
      path: ['transcriptPointer'],
      message: 'A truncated worker update requires a transcript pointer',
    });
  }
})));
export type WorkerUpdateV1 = z.infer<typeof WorkerUpdateV1Schema>;

/** A saved Task carries the authored answer and exact versions of the evidence it can open. */
export function projectWorkerTaskReturnV1(
  update: Pick<WorkerUpdateV1, 'result' | 'deliverables'>,
): { report?: string; results?: WorkerKeptArtifactAddressV1[] } {
  const results = update.deliverables?.flatMap(deliverable =>
    (deliverable.kind === 'artifact' || deliverable.kind === 'screenshot') && deliverable.bodyVersion !== undefined
      ? [{ artifactId: deliverable.artifactId, bodyVersion: deliverable.bodyVersion }] : []);
  return {
    ...(update.result?.trim() ? { report: update.result } : {}),
    ...(results?.length ? { results } : {}),
  };
}

/** A Run report's content-free headline; clients compare against it to say the outcome in their own words. */
export function composeExecutionRunWorkerUpdateHeadlineV1(
  status: Extract<WorkerUpdateV1, { workerKind: 'execution_run' }>['ownerState'],
): string {
  return status === 'running' ? 'Background run is quiet' : `Background run ${status}`;
}

/** One terminal Run projection for retained parent reports and content-free Follow outcomes. */
export function composeExecutionRunWorkerUpdateV1(input: Readonly<{
  runId: string;
  sessionId: string;
  status: z.infer<typeof ExecutionRunTerminalStatusSchema>;
  canInspect: boolean;
}> & Partial<Pick<Extract<WorkerUpdateV1, { workerKind: 'execution_run' }>,
  'result' | 'deliverables' | 'deviations' | 'nextStep' | 'truncated' | 'engine' | 'runtimeIssueV1' | 'executionRunOutcome'>>): WorkerUpdateV1 {
  const { runId, sessionId, status, ...content } = input;
  return WorkerUpdateV1Schema.parse({ v: 1, workerKind: 'execution_run', workerId: runId,
    ownerState: status, wake: resolveWorkerUpdateWakeV1(classifyWorkerUpdateEventV1({ workerKind: 'execution_run', ownerState: status })!),
    headline: composeExecutionRunWorkerUpdateHeadlineV1(status),
    transcriptPointer: { kind: 'execution_run', sessionId, runId }, ...content,
  });
}

/** Compact presentation facts; result bodies and references stay with their transcript row. */
export type WorkerUpdateHeadlineFactsV1 = {
  [Kind in WorkerUpdateV1['workerKind']]: Pick<Extract<WorkerUpdateV1, { workerKind: Kind }>,
    'workerKind' | 'workerId' | 'ownerState' | 'wake' | 'headline'>;
}[WorkerUpdateV1['workerKind']];

/** Plain-language fallback for native Session reports; clients localize the same outcome facts. */
/** A workflow Run's content-free headline: its outcome when settled, otherwise that it needs the person. */
export function composeWorkflowRunWorkerUpdateHeadlineV1(update: Readonly<
  Pick<Extract<WorkerUpdateV1, { workerKind: 'workflow_run' }>, 'ownerState'> & Partial<Pick<WorkerUpdateV1, 'wake'>>
>): string {
  const event = classifyWorkerUpdateEventV1({ ...update, workerKind: 'workflow_run' });
  return event === 'finished' || event === 'failed_or_stopped' ? `Workflow ${update.ownerState}` : 'Workflow needs your attention';
}

export function composeSessionWorkerUpdateHeadlineV1(update: Readonly<
  Pick<Extract<WorkerUpdateV1, { workerKind: 'session' }>, 'ownerState' | 'wake'>
>): string {
  const event = classifyWorkerUpdateEventV1({ ...update, workerKind: 'session' });
  if (event === 'needs_you') return 'Needs you';
  switch (update.ownerState) {
    case 'failed': return 'Failed';
    case 'cancelled': return 'Stopped';
    case 'stalled': return 'Stalled';
    case 'running': return 'Helper is quiet';
    case 'published': return 'Published an update';
    case 'needs_input': return 'Needs you';
    case 'settled': return 'Finished its turn';
  }
}

/** Transitional scheduling projection. Outcome and policy readers use the classifier above. */
export function resolveWorkerUpdateWakeV1(event: FollowEventV1['kind']): WorkerUpdateV1['wake'] {
  if (event === 'needs_you' || event === 'failed_or_stopped') return 'needs_you';
  if (event === 'stalled') return 'stalled';
  if (event === 'helper_quiet') return 'quiet';
  return event === 'update_posted' ? 'published' : 'finished';
}
