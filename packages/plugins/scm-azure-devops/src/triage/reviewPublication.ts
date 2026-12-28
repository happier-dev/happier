import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import {
  buildTriageReviewPublicationUnplacedBodyV1,
  isTriageReviewPublicationHeadAnchorCoveredV1,
  projectTriageSourceInvocationFailureV1,
  readTriageReviewPublicationHeadAnchorV1,
  readTriageReviewPublicationThreadsV1,
  type TriageReviewPublicationHeadAnchorV1,
  type TriageReviewPublicationHeadLineSpanV1,
} from '@happier-dev/triage-sources/runtime';
import {
  createReviewCommentPublicationSettlementRequestV1,
  formatReviewCommentPublicationMarkerV1,
  indexReviewCommentPublicationMarkersV1,
  parseReviewCommentPublicationPlanV1,
  preflightReviewCommentPublicationRoutingV1,
  reviewCommentPublicationEntryIsDiffLessV1,
  reviewCommentPublicationTargetMatchesV1,
  validateReviewCommentPublicationClaimAgainstPlanV1,
  validateReviewCommentPublicationResultAgainstPlanV1,
  type ReviewCommentClaimPublicationDispatchResponseV1,
  type ReviewCommentPublicationEntryResultV1,
  type ReviewCommentPublicationEntryV1,
  type ReviewCommentPublicationPlanV1,
  type ReviewCommentPublicationResultV1,
} from '@happier-dev/plugin-sdk/reviews';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

import { AZURE_DEVOPS_PLUGIN_ID } from '../azureDevopsContracts.js';
import { isDeletedAzureThreadEntry } from './detail/projection.js';
import { AZURE_CHANGES_PAGE_SIZE_V1 } from './detail/reads.js';
import { readAzureChangeEntryRows, readAzureCollectionRows, readCommitId } from './decode.js';
import { AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID } from './descriptor.js';
import { createAzureSourceFailure, projectAzureSourceFailure } from './failureProjection.js';
import { isAzureDevOpsAmbiguousWriteFailure } from './failures.js';
import { readAzureIterationObservation, selectAzureComparisonIteration } from './iterationRead.js';
import {
  admitAzureMutation,
  observeAzureMutation,
  type AzureMutationContext,
} from './mutationActions.js';
import {
  AzureSubmitReviewInputV1Schema,
  AzureThreadCommentCreateInputV1Schema,
  AzureThreadReplyInputV1Schema,
  type AzureReviewPublicationResultV1,
} from './mutations/contracts.js';
import {
  createAzurePullRequestThread,
  createAzurePullRequestThreadReply,
  setAzurePullRequestReviewerVote,
  type AzureCreatedCommentOutcomeV1,
  type AzureWriteOutcomeV1,
} from './mutations/pullRequestWrites.js';
import type { AzureDevOpsFailure } from './types.js';

const SOURCE_ID = `${AZURE_DEVOPS_PLUGIN_ID}/${AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID}`;

/**
 * Happier's own settlement of a publication this provider already performed did not land.
 *
 * It is `transient` because the outward effects are real and the canonical claim is still open:
 * the next rejoin reconciles it. It is deliberately not a provider failure class — Azure answered
 * everything it was asked.
 */
const SETTLEMENT_UNCONFIRMED_FAILURE = createAzureSourceFailure({
  class: 'transient',
  code: 'azure-devops/publication-settlement-unconfirmed',
  detail: 'This review reached Azure DevOps, but Happier could not record its publication.',
});

type ThreadInventory = Readonly<{
  replyParentIds: ReadonlySet<number>;
  matchMarker: ReturnType<typeof indexReviewCommentPublicationMarkersV1>;
}>;
type PublicationMode =
  | Readonly<{ kind: 'submit' }>
  | Readonly<{ kind: 'comment' }>
  | Readonly<{ kind: 'reply'; threadId: number; parentCommentId: number }>;
type PublicationContext = Readonly<Record<string, unknown>>;
type PublicationWrite =
  | Readonly<{ kind: 'accepted'; externalRef?: string }>
  | Readonly<{ kind: 'failed'; failure: AzureDevOpsFailure }>
  | Readonly<{ kind: 'ambiguous'; failure: AzureDevOpsFailure }>;

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function malformed(detail: string): AzureDevOpsFailure {
  return {
    class: 'malformedResponse', status: null, detail, typeKey: null,
    retryNotBeforeMs: null, rateLimit: null,
  };
}

async function readThreadInventory(
  mutation: AzureMutationContext,
  replyThreadId?: number,
): Promise<Readonly<{ ok: true; value: ThreadInventory }> | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>> {
  const response = await mutation.client.request({
    route: { resource: 'threads', ...mutation.address },
    signal: mutation.signal,
  });
  if (!response.ok) return { ok: false, failure: projectAzureSourceFailure(response.failure) };
  const rows = readAzureCollectionRows(response.body);
  if (rows === null) {
    return { ok: false, failure: projectAzureSourceFailure(malformed('Azure DevOps returned an unusable thread collection.')) };
  }
  const comments: Array<Readonly<{ externalRef: string; body: string }>> = [];
  const replyParentIds = new Set<number>();
  for (const rawThread of rows) {
    const thread = record(rawThread);
    if (isDeletedAzureThreadEntry(thread)) continue;
    const threadId = positiveInteger(thread?.id);
    if (threadId === null || !Array.isArray(thread?.comments)) {
      return { ok: false, failure: projectAzureSourceFailure(malformed('Azure DevOps returned an incomplete thread while reconciling publication markers.')) };
    }
    for (const rawComment of thread.comments) {
      const comment = record(rawComment);
      if (isDeletedAzureThreadEntry(comment)) continue;
      const id = positiveInteger(comment?.id);
      const content = typeof comment?.content === 'string' ? comment.content : null;
      if (id === null || content === null) {
        return { ok: false, failure: projectAzureSourceFailure(malformed('Azure DevOps returned an incomplete comment while reconciling publication markers.')) };
      }
      if (threadId === replyThreadId) replyParentIds.add(id);
      if (replyThreadId === undefined || threadId === replyThreadId) {
        comments.push({ externalRef: `${threadId}:${id}`, body: content });
      }
    }
  }
  return {
    ok: true,
    value: Object.freeze({
      replyParentIds,
      matchMarker: indexReviewCommentPublicationMarkersV1(comments, comment => comment.externalRef),
    }),
  };
}

function expectedSubtarget(mode: PublicationMode): ReviewCommentPublicationPlanV1['target']['subtarget'] {
  return mode.kind === 'reply'
    ? Object.freeze({ kindId: 'review-thread', targetId: String(mode.threadId) })
    : null;
}

function targetMatches(
  plan: ReviewCommentPublicationPlanV1,
  request: Readonly<{
    instance: { binding: { account: { accountId: string } } };
    localRef: { kindId: string; collisionScope: string; entryId: string };
  }>,
  mode: PublicationMode,
): boolean {
  const subtarget = expectedSubtarget(mode);
  return reviewCommentPublicationTargetMatchesV1(plan.target, {
    providerId: 'azure-devops',
    configuredAccountId: request.instance.binding.account.accountId,
    sourceId: SOURCE_ID,
    localRef: request.localRef,
    subtarget,
  });
}

function snapshotMatchesPlan(entry: ReviewCommentPublicationEntryV1, plan: ReviewCommentPublicationPlanV1): boolean {
  if (entry.snapshot.kind !== 'text') return false;
  const diff = entry.snapshot.diffContext;
  return diff !== undefined
    && diff.baseSha === plan.baseRevision
    && diff.headSha === plan.headRevision
    && (diff.startSha === undefined || diff.startSha === plan.baseRevision)
    && (entry.snapshot.commitSha === undefined || entry.snapshot.commitSha === plan.headRevision);
}

function canonicalAzurePath(value: string): string {
  return value.startsWith('/') ? value.slice(1) : value;
}

type RawChangedFile = Readonly<{ path: string; originalPath: string | null; changeTrackingId: number }>;

function readOriginalDiffPath(change: Readonly<Record<string, unknown>> | null, path: string): string | null {
  const original = change?.originalPath;
  if (typeof original === 'string' && original.length > 0) return original;
  // Same-path edits and additions do not have a different original path. For a rename,
  // guessing here could make unchanged lines look new if the path did not exist in the base.
  const kind = change?.changeType;
  return kind === 'edit' || kind === 'add' || kind === 2 || kind === 1 ? path : null;
}

type IterationComparison = Readonly<{ base: string | null; head: string | null }>;
type CurrentChangedFiles = Readonly<{
  iterationId: number;
  comparison: IterationComparison;
  rows: readonly RawChangedFile[];
}>;

async function readPublicationChangedFiles(
  mutation: AzureMutationContext,
  revision?: Readonly<{ baseOid: string; headOid: string }>,
): Promise<Readonly<{ ok: true } & CurrentChangedFiles> | Readonly<{ ok: false; failure: AzureDevOpsFailure }> | null> {
  const observation = await readAzureIterationObservation(mutation.address, mutation);
  if (!observation.ok) return observation;
  if (observation.value.omittedRowCount > 0) {
    return { ok: false, failure: malformed('Azure DevOps returned an incomplete iteration row.') };
  }
  const pinned = revision === undefined ? undefined : selectAzureComparisonIteration(observation.value.rows, revision);
  if (revision !== undefined && pinned === undefined) return null;
  const iteration = pinned === undefined ? observation.value.current : {
    id: pinned.id,
    comparison: { base: readCommitId(pinned.raw.commonRefCommit), head: readCommitId(pinned.raw.sourceRefCommit) },
  };
  if (iteration === null) return { ok: false, failure: malformed('Azure DevOps returned no current pull-request iteration.') };
  const iterationId = iteration.id;

  const rows: RawChangedFile[] = [];
  let skip = 0;
  let top = AZURE_CHANGES_PAGE_SIZE_V1;
  const seen = new Set<string>();
  while (true) {
    const key = `${skip}:${top}`;
    if (seen.has(key)) return { ok: false, failure: malformed('Azure DevOps repeated an iteration-changes continuation position.') };
    seen.add(key);
    const response = await mutation.client.request({
      route: { resource: 'iterationChanges', ...mutation.address, iterationId },
      query: { $compareTo: 0, $skip: skip, $top: top },
      signal: mutation.signal,
    });
    if (!response.ok) return response;
    const body = record(response.body);
    const changes = readAzureChangeEntryRows(response.body);
    if (body === null || changes === null) return { ok: false, failure: malformed('Azure DevOps returned an unusable iteration-changes collection.') };
    for (const raw of changes) {
      const change = record(raw);
      const item = record(change?.item);
      const path = typeof item?.path === 'string' && item.path.length > 0 ? item.path : null;
      const changeTrackingId = positiveInteger(change?.changeTrackingId);
      if (path === null || changeTrackingId === null) {
        return { ok: false, failure: malformed('Azure DevOps returned an incomplete iteration change required for an inline comment.') };
      }
      rows.push(Object.freeze({ path, originalPath: readOriginalDiffPath(change, path), changeTrackingId }));
    }
    const hasSkip = Object.prototype.hasOwnProperty.call(body, 'nextSkip');
    const hasTop = Object.prototype.hasOwnProperty.call(body, 'nextTop');
    if (hasSkip !== hasTop) return { ok: false, failure: malformed('Azure DevOps returned an incomplete iteration-changes continuation.') };
    if (!hasSkip) break;
    const nextSkip = nonNegativeInteger(body.nextSkip);
    const nextTop = nonNegativeInteger(body.nextTop);
    if (nextSkip === null || nextTop === null) return { ok: false, failure: malformed('Azure DevOps returned an invalid iteration-changes continuation.') };
    if (nextSkip === 0 && nextTop === 0) break;
    skip = nextSkip;
    top = nextTop;
  }
  return { ok: true, iterationId, comparison: iteration.comparison, rows: Object.freeze(rows) };
}

type ChangedFileIndex = Readonly<{
  iterationId: number;
  byCanonicalPath: ReadonlyMap<string, RawChangedFile | 'ambiguous'>;
}>;

function indexChangedFiles(
  changed: CurrentChangedFiles,
): ChangedFileIndex {
  const byCanonicalPath = new Map<string, RawChangedFile | 'ambiguous'>();
  for (const row of changed.rows) {
    const key = canonicalAzurePath(row.path);
    const existing = byCanonicalPath.get(key);
    if (existing === undefined) byCanonicalPath.set(key, row);
    else if (existing !== 'ambiguous') byCanonicalPath.set(key, 'ambiguous');
  }
  return { iterationId: changed.iterationId, byCanonicalPath };
}

type FileDiffPath = Readonly<{ path: string; originalPath: string }>;
type HeadAnchorCandidate = Readonly<{ anchor: TriageReviewPublicationHeadAnchorV1; file: FileDiffPath }>;

function readHeadAnchorCandidates(
  plan: ReviewCommentPublicationPlanV1,
  changed: ChangedFileIndex,
  summaryEntryIndexes: ReadonlySet<number>,
): ReadonlyMap<number, HeadAnchorCandidate> {
  const anchors = new Map<number, HeadAnchorCandidate>();
  plan.entries.forEach((entry, index) => {
    if (summaryEntryIndexes.has(index) || snapshotMatchesPlan(entry, plan)) return;
    const anchor = readTriageReviewPublicationHeadAnchorV1(entry, plan.headRevision);
    if (anchor === null) return;
    const file = changed.byCanonicalPath.get(canonicalAzurePath(anchor.path));
    if (file === undefined || file === 'ambiguous' || file.originalPath === null) return;
    anchors.set(index, { anchor, file: { path: file.path, originalPath: file.originalPath } });
  });
  return anchors;
}

function readAzureFileDiffHeadSpans(raw: unknown): readonly TriageReviewPublicationHeadLineSpanV1[] | null {
  if (!Array.isArray(raw)) return null;
  const spans: TriageReviewPublicationHeadLineSpanV1[] = [];
  for (const row of raw) {
    const block = record(row);
    const change = block?.changeType;
    if (change === 'none' || change === 'delete' || change === 0 || change === 2) continue;
    if (change !== 'add' && change !== 'edit' && change !== 1 && change !== 3) return null;
    const startLine = positiveInteger(block?.modifiedLineNumberStart);
    const lineCount = positiveInteger(block?.modifiedLinesCount);
    if (startLine === null || lineCount === null || !Number.isSafeInteger(startLine + lineCount)) return null;
    spans.push({ startLine, lineCount });
  }
  return spans.sort((a, b) => a.startLine - b.startLine);
}

async function readAzurePublicationHeadEvidence(
  mutation: AzureMutationContext,
  base: string,
  head: string,
  files: ReadonlyMap<string, FileDiffPath>,
): Promise<Readonly<{
  ok: true;
  spansByPath: ReadonlyMap<string, readonly TriageReviewPublicationHeadLineSpanV1[] | null>;
}> | Readonly<{ ok: false; failure: AzureDevOpsFailure }>> {
  const response = await mutation.client.request({
    route: { resource: 'fileDiffs', project: mutation.address.project, repositoryId: mutation.address.repositoryId },
    method: 'POST',
    body: { baseVersionCommit: base, targetVersionCommit: head, fileDiffParams: [...files.values()] },
    signal: mutation.signal,
  });
  if (!response.ok) return response;
  const rows = readAzureCollectionRows(response.body);
  if (rows === null) return { ok: false, failure: malformed('Azure DevOps returned an unusable file-diffs collection.') };
  const spansByPath = new Map<string, readonly TriageReviewPublicationHeadLineSpanV1[] | null>();
  for (const row of rows) {
    const file = record(row);
    const path = file?.path;
    if (typeof path !== 'string') continue;
    const requested = files.get(path);
    if (requested === undefined) continue;
    spansByPath.set(path, spansByPath.has(path) || file?.originalPath !== requested.originalPath
      ? null : readAzureFileDiffHeadSpans(file.lineDiffBlocks));
  }
  return { ok: true, spansByPath };
}

function inlineContext(
  entry: ReviewCommentPublicationEntryV1,
  plan: ReviewCommentPublicationPlanV1,
  changed: ChangedFileIndex,
  headAnchorProven: boolean,
): PublicationContext | null {
  if ((entry.anchor.kind !== 'file' && entry.anchor.kind !== 'line' && entry.anchor.kind !== 'range')
    || (!headAnchorProven && !snapshotMatchesPlan(entry, plan))) return null;
  const anchor = entry.anchor;
  const matched = changed.byCanonicalPath.get(canonicalAzurePath(anchor.filePath));
  if (matched === undefined || matched === 'ambiguous') return null;
  const threadContext: Record<string, unknown> = { filePath: matched.path };
  if (anchor.kind === 'line' || anchor.kind === 'range') {
    const diff = entry.snapshot.kind === 'text' ? entry.snapshot.diffContext : undefined;
    if (diff === undefined) return null;
    const side = anchor.side ?? diff.side;
    const startLine = anchor.kind === 'line' ? anchor.line : anchor.startLine;
    const endLine = anchor.kind === 'line' ? anchor.line : anchor.endLine;
    const start = { line: startLine, offset: 1 };
    const end = { line: endLine, offset: 1 };
    Object.assign(threadContext, side === 'before'
      ? { leftFileStart: start, leftFileEnd: end }
      : { rightFileStart: start, rightFileEnd: end });
  }
  return Object.freeze({
    threadContext: Object.freeze(threadContext),
    pullRequestThreadContext: Object.freeze({
      changeTrackingId: matched.changeTrackingId,
      // Equal iteration ids select the common-commit left file, matching changes `$compareTo: 0`.
      iterationContext: Object.freeze({ firstComparingIteration: changed.iterationId, secondComparingIteration: changed.iterationId }),
    }),
  });
}

function legacyInlineContext(
  entry: ReviewCommentPublicationEntryV1,
  plan: ReviewCommentPublicationPlanV1,
): PublicationContext | null {
  if ((entry.anchor.kind !== 'file' && entry.anchor.kind !== 'line' && entry.anchor.kind !== 'range')
    || !snapshotMatchesPlan(entry, plan)) return null;
  const anchor = entry.anchor;
  const threadContext: Record<string, unknown> = { filePath: anchor.filePath };
  if (anchor.kind === 'line' || anchor.kind === 'range') {
    const diff = entry.snapshot.kind === 'text' ? entry.snapshot.diffContext : undefined;
    if (diff === undefined) return null;
    const side = anchor.side ?? diff.side;
    const startLine = anchor.kind === 'line' ? anchor.line : anchor.startLine;
    const endLine = anchor.kind === 'line' ? anchor.line : anchor.endLine;
    const start = { line: startLine, offset: 1 };
    const end = { line: endLine, offset: 1 };
    Object.assign(threadContext, side === 'before'
      ? { leftFileStart: start, leftFileEnd: end }
      : { rightFileStart: start, rightFileEnd: end });
  }
  return Object.freeze({ threadContext: Object.freeze(threadContext) });
}

function threadBody(content: string, context: PublicationContext): Readonly<Record<string, unknown>> {
  return Object.freeze({ comments: [{ parentCommentId: 0, content, commentType: 1 }], status: 1, ...context });
}

function normalizeCommentWrite(written: AzureCreatedCommentOutcomeV1): PublicationWrite {
  if (written.ok) return { kind: 'accepted', externalRef: written.externalRef };
  return isAzureDevOpsAmbiguousWriteFailure(written.failure)
    ? { kind: 'ambiguous', failure: written.failure }
    : { kind: 'failed', failure: written.failure };
}

function normalizeWrite(written: AzureWriteOutcomeV1): PublicationWrite {
  if (written.ok) return { kind: 'accepted' };
  return isAzureDevOpsAmbiguousWriteFailure(written.failure)
    ? { kind: 'ambiguous', failure: written.failure }
    : { kind: 'failed', failure: written.failure };
}

function failureOutcome(failure: TriageSourceFailureV1) {
  return Object.freeze({
    kind: 'failed' as const,
    code: failure.code,
    ...(failure.detail === undefined ? {} : { message: failure.detail }),
  });
}

async function finalObservation(mutation: AzureMutationContext) {
  const observed = await observeAzureMutation(mutation);
  return observed.row === null
    ? observed.observation.kind === 'unresolved'
      ? { failure: observed.observation.failure }
      : {}
    : { observation: observed.observation };
}

async function claimPlan(
  context: PluginAccountActionContext,
  mutation: AzureMutationContext,
  plan: ReviewCommentPublicationPlanV1,
): Promise<ReviewCommentClaimPublicationDispatchResponseV1> {
  return validateReviewCommentPublicationClaimAgainstPlanV1(
    plan,
    await context.services.actions.execute(
      'reviews.comments.claimPublicationDispatch', plan, { signal: mutation.signal },
    ),
  );
}

function reconcileEntry(
  entry: ReviewCommentPublicationEntryV1,
  correlationId: string,
  inventory: ThreadInventory | null,
): ReviewCommentPublicationEntryResultV1 {
  const found = inventory?.matchMarker(formatReviewCommentPublicationMarkerV1('entry', correlationId));
  return Object.freeze({
    happierCommentId: entry.happierCommentId,
    publicationCorrelationId: correlationId,
    outcome: found?.kind === 'unique'
      ? Object.freeze({ kind: 'published' as const, externalRef: found.externalRef })
      : Object.freeze({ kind: 'uncertain' as const }),
  });
}

function rejectPublicationRead(
  observation: Awaited<ReturnType<typeof observeAzureMutation>>['observation'],
): AzureReviewPublicationResultV1 {
  return Object.freeze({
    kind: 'rejected', reason: 'admission-failed',
    ...(observation.kind === 'unresolved' ? { failure: observation.failure } : {}),
  });
}

function changedRevision(
  plan: ReviewCommentPublicationPlanV1,
  row: NonNullable<Awaited<ReturnType<typeof observeAzureMutation>>['row']>,
): 'base-advanced' | 'head-advanced' | null {
  if (plan.baseRevision !== null && row.lastMergeTargetCommitId !== plan.baseRevision) return 'base-advanced';
  if (plan.headRevision !== null && row.lastMergeSourceCommitId !== plan.headRevision) return 'head-advanced';
  return null;
}

/**
 * The provider-owned markerless verdict seam. It deliberately does not reread the vote: an
 * identical current vote cannot prove which actor or frozen publication produced it. Only the
 * synchronous accepted response can settle published; answer loss remains uncertain forever.
 */
export async function publishAzureMarkerlessVote(input: Readonly<{
  mutation: AzureMutationContext;
  verdict: 'approve' | 'requestChanges';
}>): Promise<PublicationWrite> {
  const desiredVote = input.verdict === 'approve' ? 10 : -10;
  return normalizeWrite(await setAzurePullRequestReviewerVote({
    client: input.mutation.client,
    address: input.mutation.address,
    reviewerId: input.mutation.viewerId,
    vote: desiredVote,
    signal: input.mutation.signal,
  }));
}

async function executePublication(input: Readonly<{
  plan: ReviewCommentPublicationPlanV1;
  mode: PublicationMode;
  mutation: AzureMutationContext;
  context: PluginAccountActionContext;
}>): Promise<AzureReviewPublicationResultV1> {
  const current = await observeAzureMutation(input.mutation);
  if (current.row === null) return rejectPublicationRead(current.observation);
  if (current.row.status !== 'active') {
    return Object.freeze({ kind: 'rejected', reason: 'state-changed', observation: current.observation });
  }
  const changedAtAdmission = changedRevision(input.plan, current.row);
  // Only an inline comment with a native iteration can address an older comparison.
  const historicalRevision = changedAtAdmission !== null && input.plan.verdict === null
    && input.mode.kind !== 'reply' && current.row.supportsIterations === true
    && input.plan.baseRevision !== null && input.plan.headRevision !== null
    ? { baseOid: input.plan.baseRevision, headOid: input.plan.headRevision }
    : undefined;
  if (changedAtAdmission !== null && historicalRevision === undefined) {
    return Object.freeze({ kind: 'rejected', reason: changedAtAdmission, observation: current.observation });
  }
  const routing = input.mode.kind === 'submit'
    ? preflightReviewCommentPublicationRoutingV1(input.plan)
    : null;
  if (routing?.kind === 'rejected') {
    return Object.freeze({ kind: 'rejected', reason: 'unsupported-anchor', observation: current.observation });
  }
  const summaryEntryIndexSet = new Set(routing?.kind === 'ready' ? routing.verdictSummaryEntryIndexes : []);

  let contexts: readonly (PublicationContext | null)[] = [];
  let projectionFailure: AzureDevOpsFailure | undefined;
  let headEvidenceFailure: AzureDevOpsFailure | undefined;
  let headCandidates: ReadonlyMap<number, HeadAnchorCandidate> = new Map();
  let headSpans: ReadonlyMap<string, readonly TriageReviewPublicationHeadLineSpanV1[] | null> = new Map();
  let ranMultiPageReads = false;
  if (input.mode.kind !== 'reply') {
    const needsInline = routing?.kind === 'ready' ? routing.inlineEntryIndexes.length > 0 : input.plan.entries.some((entry) => (
      entry.anchor.kind === 'file' || entry.anchor.kind === 'line' || entry.anchor.kind === 'range'
    ));
    let changedIndex: ChangedFileIndex | null = null;
    if (needsInline && current.row.supportsIterations === true) {
      ranMultiPageReads = true;
      const changed = await readPublicationChangedFiles(input.mutation, historicalRevision);
      if (changed === null) {
        return Object.freeze({ kind: 'rejected', reason: changedAtAdmission!, observation: current.observation });
      }
      if (!changed.ok) {
        projectionFailure = changed.failure;
      } else {
        changedIndex = indexChangedFiles(changed);
        const { base, head } = changed.comparison;
        // The equal-iteration thread context selects this exact common-commit to source-commit diff.
        if (base !== null && head !== null && head === input.plan.headRevision) {
          headCandidates = readHeadAnchorCandidates(input.plan, changedIndex, summaryEntryIndexSet);
          if (headCandidates.size > 0) {
            const files = new Map(Array.from(headCandidates.values(), ({ file }) => [file.path, file] as const));
            const evidence = await readAzurePublicationHeadEvidence(input.mutation, base, head, files);
            if (evidence.ok) headSpans = evidence.spansByPath;
            else headEvidenceFailure = evidence.failure;
          }
        }
      }
    }
    const resolved = input.plan.entries.map((entry, index): PublicationContext | null => {
      if (summaryEntryIndexSet.has(index)) return Object.freeze({});
      if (entry.anchor.kind === 'file' || entry.anchor.kind === 'line' || entry.anchor.kind === 'range') {
        if (current.row!.supportsIterations === false) return legacyInlineContext(entry, input.plan);
        if (changedIndex === null) return null;
        const candidate = headCandidates.get(index);
        const proven = candidate !== undefined
          && isTriageReviewPublicationHeadAnchorCoveredV1(candidate.anchor, headSpans.get(candidate.file.path) ?? []);
        return inlineContext(entry, input.plan, changedIndex, proven);
      }
      if (input.mode.kind !== 'submit' && reviewCommentPublicationEntryIsDiffLessV1(entry)) {
        return Object.freeze({});
      }
      return null;
    });
    contexts = resolved;
    if (historicalRevision !== undefined) {
      const failure = projectionFailure ?? headEvidenceFailure;
      if (failure !== undefined) {
        return Object.freeze({
          kind: 'rejected', reason: 'admission-failed', observation: current.observation,
          failure: projectAzureSourceFailure(failure),
        });
      }
      if (contexts.length === 0 || contexts.some(context => context?.pullRequestThreadContext === undefined)) {
        return Object.freeze({ kind: 'rejected', reason: 'unsupported-anchor', observation: current.observation });
      }
    }
  }

  type InventoryRead = Awaited<ReturnType<typeof readThreadInventory>>;
  const replyThreadId = input.mode.kind === 'reply' ? input.mode.threadId : undefined;
  let replyInitialInventory: InventoryRead | undefined;
  if (input.mode.kind === 'reply') {
    ranMultiPageReads = true;
    const preflightInventory = await readThreadInventory(input.mutation, replyThreadId);
    if (!preflightInventory.ok) {
      return Object.freeze({
        kind: 'rejected', reason: 'admission-failed', observation: current.observation,
        failure: preflightInventory.failure,
      });
    }
    if (!preflightInventory.value.replyParentIds.has(input.mode.parentCommentId)) {
      return Object.freeze({ kind: 'rejected', reason: 'thread-not-found', observation: current.observation });
    }
    replyInitialInventory = preflightInventory;
  }

  // Anchor/inventory reads may span several native pages. Recheck the exact target after those
  // reads and before consuming the durable claim.
  const preclaim = ranMultiPageReads ? await observeAzureMutation(input.mutation) : current;
  if (preclaim.row === null) return rejectPublicationRead(preclaim.observation);
  const preclaimRefusal = preclaim.row.status !== 'active' ? 'state-changed'
    : historicalRevision === undefined ? changedRevision(input.plan, preclaim.row) : null;
  if (preclaimRefusal !== null) {
    return Object.freeze({ kind: 'rejected', reason: preclaimRefusal, observation: preclaim.observation });
  }

  let claim: ReviewCommentClaimPublicationDispatchResponseV1;
  try {
    claim = await claimPlan(input.context, input.mutation, input.plan);
  } catch (error) {
    if (isPluginError(error)) throw error;
    return Object.freeze({ kind: 'rejected', reason: 'dispatch-claim-failed', observation: preclaim.observation });
  }

  let cachedInventoryPromise: Promise<InventoryRead> | undefined = replyInitialInventory !== undefined
    ? Promise.resolve(replyInitialInventory)
    : undefined;
  const getInitialInventory = (): Promise<InventoryRead> => {
    cachedInventoryPromise ??= readThreadInventory(input.mutation, replyThreadId);
    return cachedInventoryPromise;
  };

  // A comment without a line on this comparison is still published, naming its file and line: in the summary when one
  // is posted, else as a comment on the pull request. A read Azure did not answer says nothing about where it goes.
  const readFailureFor = (index: number) => projectionFailure ?? (headCandidates.has(index) ? headEvidenceFailure : undefined);
  const unplacedBodies = new Map<number, string>();
  /** The comment each answer goes under, as `thread:comment`. */
  let threads: ReadonlyMap<number, string> = new Map();
  if (input.mode.kind === 'submit') {
    // An unread inventory places nothing: the dispatch below reads the same one and stops before it sends.
    const found = await readTriageReviewPublicationThreadsV1(claim, input.plan.entries.flatMap((_entry, index) =>
      claim.instructions.entries[index] === 'dispatch' && !summaryEntryIndexSet.has(index) ? [index] : []), async () => {
      const inventory = await getInitialInventory();
      return inventory.ok ? { match: inventory.value.matchMarker } : { failure: inventory.failure };
    });
    if (found.failure === undefined) threads = found.threads;
    contexts = contexts.map((context, index) => {
      if (threads.has(index)) return Object.freeze({});
      if (context !== null || readFailureFor(index) !== undefined) return context;
      unplacedBodies.set(index, buildTriageReviewPublicationUnplacedBodyV1(input.plan.entries[index]!, input.plan.headRevision));
      if (claim.instructions.verdict === 'dispatch') summaryEntryIndexSet.add(index);
      return Object.freeze({});
    });
  }
  const summaryEntryIndexes = [...summaryEntryIndexSet].sort((left, right) => left - right);
  const bodyOf = (index: number) => unplacedBodies.get(index) ?? input.plan.entries[index]!.body;

  const settle = async (
    entries: readonly ReviewCommentPublicationEntryResultV1[],
    verdict: ReviewCommentPublicationResultV1['verdict'],
    failure?: TriageSourceFailureV1,
  ): Promise<AzureReviewPublicationResultV1> => {
    const publication = validateReviewCommentPublicationResultAgainstPlanV1(input.plan, claim, {
      publicationPlanId: claim.publicationPlanId,
      entries,
      verdict,
    });
    // What Azure did and what Happier recorded are separate facts. The provider effects above are
    // already observed, so a settlement call that cannot reach the canonical Reviews owner must
    // not delete them or skip the mandatory post-mutation reread (§3.9.3). The claim stays
    // outstanding server-side and a later rejoin reconciles it; nothing is replayed here.
    const [settlementFailure, exact] = await Promise.all([
      (async (): Promise<TriageSourceFailureV1 | undefined> => {
        try {
          await input.context.services.actions.execute(
            'reviews.comments.claimPublicationDispatch',
            createReviewCommentPublicationSettlementRequestV1(input.plan, claim, publication),
            { signal: input.mutation.signal },
          );
          return undefined;
        } catch (error) {
          return isPluginError(error)
            ? projectTriageSourceInvocationFailureV1(error, SETTLEMENT_UNCONFIRMED_FAILURE.code)
            : SETTLEMENT_UNCONFIRMED_FAILURE;
        }
      })(),
      finalObservation(input.mutation),
    ]);
    // The settlement failure outranks a provider failure the entry outcomes already state: it is
    // the reason this otherwise complete publication may still be reported as outstanding.
    const reported = settlementFailure ?? failure;
    return Object.freeze({
      kind: 'settled', publication, ...exact,
      ...(settlementFailure === undefined ? {} : { settlement: 'unrecorded' as const }),
      ...(reported === undefined ? {} : { failure: reported }),
    });
  };

  if (claim.disposition === 'reconcile') {
    const inventory = await getInitialInventory();
    const complete = inventory.ok ? inventory.value : null;
    const entries = input.plan.entries.map((entry, index) => {
      const instruction = claim.instructions.entries[index];
      const prior = claim.priorResult?.entries[index];
      return (instruction === 'confirmed' || instruction === 'held') && prior !== undefined
        ? prior
        : reconcileEntry(entry, claim.entries[index]!.publicationCorrelationId, complete);
    });
    let verdict: ReviewCommentPublicationResultV1['verdict'];
    if (input.plan.verdict === null || claim.verdict === null) {
      verdict = Object.freeze({ kind: 'notRequested' as const });
    } else if ((claim.instructions.verdict === 'confirmed' || claim.instructions.verdict === 'held')
      && claim.priorResult !== null && !('kind' in claim.priorResult.verdict)) {
      verdict = claim.priorResult.verdict;
    } else {
      const found = complete?.matchMarker(formatReviewCommentPublicationMarkerV1('verdict', claim.verdict.publicationCorrelationId));
      verdict = Object.freeze({
        publicationCorrelationId: claim.verdict.publicationCorrelationId,
        outcome: found?.kind !== 'unique' || input.plan.verdict.kind !== 'comment'
          ? { kind: 'uncertain' as const }
          : { kind: 'published' as const, externalRef: found.externalRef },
      });
      if (found?.kind === 'unique' && input.plan.verdict.kind !== 'comment') {
        verdict = Object.freeze({
          publicationCorrelationId: claim.verdict.publicationCorrelationId,
          outcome: { kind: 'uncertain' as const, externalRef: found.externalRef },
        });
      }
    }
    return await settle(entries, verdict, inventory.ok ? undefined : inventory.failure);
  }

  const entryResults: Array<ReviewCommentPublicationEntryResultV1 | undefined> =
    new Array(input.plan.entries.length);
  let stopped = false;
  let firstFailure: TriageSourceFailureV1 | undefined;
  for (let index = 0; index < input.plan.entries.length; index += 1) {
    const entry = input.plan.entries[index]!;
    const correlation = claim.entries[index]!;
    const instruction = claim.instructions.entries[index]!;
    const prior = claim.priorResult?.entries[index];
    if ((instruction === 'confirmed' || instruction === 'held') && prior !== undefined) {
      entryResults[index] = prior;
      continue;
    }
    if (instruction === 'reconcile') {
      const reconciledInventory = await getInitialInventory();
      if (!reconciledInventory.ok) firstFailure ??= reconciledInventory.failure;
      entryResults[index] = reconcileEntry(
        entry, correlation.publicationCorrelationId,
        reconciledInventory.ok ? reconciledInventory.value : null,
      );
      continue;
    }
    if (stopped) {
      entryResults[index] = Object.freeze({
        happierCommentId: entry.happierCommentId,
        publicationCorrelationId: correlation.publicationCorrelationId,
        outcome: { kind: 'skippedPriorFailure' as const },
      });
      continue;
    }
    if (summaryEntryIndexSet.has(index)) continue;
    if (contexts[index] === null) {
      const failure = readFailureFor(index);
      const projected = failure === undefined ? undefined : projectAzureSourceFailure(failure);
      entryResults[index] = Object.freeze({
        happierCommentId: entry.happierCommentId,
        publicationCorrelationId: correlation.publicationCorrelationId,
        outcome: projected === undefined
          ? { kind: 'failed' as const, code: 'anchor_unresolvable' }
          : failureOutcome(projected),
      });
      firstFailure ??= projected;
      stopped = true;
      continue;
    }
    const exactMarker = formatReviewCommentPublicationMarkerV1('entry', correlation.publicationCorrelationId);
    const before = await getInitialInventory();
    if (!before.ok) {
      entryResults[index] = Object.freeze({
        happierCommentId: entry.happierCommentId,
        publicationCorrelationId: correlation.publicationCorrelationId,
        outcome: failureOutcome(before.failure),
      });
      stopped = true;
      firstFailure ??= before.failure;
      continue;
    }
    const markerState = before.value.matchMarker(exactMarker);
    if (markerState.kind === 'duplicate') {
      entryResults[index] = Object.freeze({
        happierCommentId: entry.happierCommentId,
        publicationCorrelationId: correlation.publicationCorrelationId,
        outcome: { kind: 'uncertain' as const },
      });
      stopped = true;
      continue;
    }
    if (markerState.kind === 'unique') {
      entryResults[index] = Object.freeze({
        happierCommentId: entry.happierCommentId,
        publicationCorrelationId: correlation.publicationCorrelationId,
        outcome: { kind: 'published' as const, externalRef: markerState.externalRef },
      });
      continue;
    }
    const content = `${bodyOf(index)}\n\n${exactMarker}`;
    const answered = threads.get(index)?.split(':').map(Number);
    const parent = input.mode.kind === 'reply' ? input.mode
      : answered === undefined ? null : { threadId: answered[0]!, parentCommentId: answered[1]! };
    const written = parent !== null
      ? normalizeCommentWrite(await createAzurePullRequestThreadReply({
        client: input.mutation.client, address: input.mutation.address,
        threadId: parent.threadId, parentCommentId: parent.parentCommentId,
        content, signal: input.mutation.signal,
      }))
      : normalizeCommentWrite(await createAzurePullRequestThread({
        client: input.mutation.client, address: input.mutation.address,
        body: threadBody(content, contexts[index]!), signal: input.mutation.signal,
      }));
    let outcome: ReviewCommentPublicationEntryResultV1['outcome'];
    if (written.kind === 'accepted' && written.externalRef !== undefined) {
      outcome = { kind: 'published' as const, externalRef: written.externalRef };
    } else {
      const after = await readThreadInventory(input.mutation, replyThreadId);
      if (!after.ok) firstFailure ??= after.failure;
      const confirmation = after.ok
        ? after.value.matchMarker(exactMarker)
        : null;
      outcome = confirmation?.kind === 'unique'
        ? { kind: 'published' as const, externalRef: confirmation.externalRef }
        : confirmation?.kind === 'duplicate'
          ? { kind: 'uncertain' as const }
          : written.kind === 'failed'
            ? failureOutcome(projectAzureSourceFailure(written.failure))
            : { kind: 'uncertain' as const };
      if (written.kind !== 'accepted') firstFailure ??= projectAzureSourceFailure(written.failure);
    }
    entryResults[index] = Object.freeze({
      happierCommentId: entry.happierCommentId,
      publicationCorrelationId: correlation.publicationCorrelationId,
      outcome,
    });
    if (outcome.kind !== 'published') stopped = true;
  }

  if (stopped) {
    for (const index of summaryEntryIndexes) {
      if (entryResults[index] !== undefined) continue;
      const entry = input.plan.entries[index]!;
      entryResults[index] = Object.freeze({
        happierCommentId: entry.happierCommentId,
        publicationCorrelationId: claim.entries[index]!.publicationCorrelationId,
        outcome: { kind: 'skippedPriorFailure' as const },
      });
    }
  }

  let verdict: ReviewCommentPublicationResultV1['verdict'];
  if (input.plan.verdict === null || claim.verdict === null) {
    verdict = Object.freeze({ kind: 'notRequested' as const });
  } else if ((claim.instructions.verdict === 'confirmed' || claim.instructions.verdict === 'held')
    && claim.priorResult !== null && !('kind' in claim.priorResult.verdict)) {
    verdict = claim.priorResult.verdict;
  } else if (stopped) {
    verdict = Object.freeze({
      publicationCorrelationId: claim.verdict.publicationCorrelationId,
      outcome: { kind: 'skippedPriorFailure' as const },
    });
  } else {
    // This is user-authored summary content, not a synthetic receipt. Azure's vote endpoint cannot
    // carry it, so it is a normal unanchored marked thread after the ordered entry prefix. For
    // approve/requestChanges the markerless vote follows only after the summary is confirmed.
    const exactMarker = formatReviewCommentPublicationMarkerV1('verdict', claim.verdict.publicationCorrelationId);
    const before = await getInitialInventory();
    const markerState = before.ok ? before.value.matchMarker(exactMarker) : null;
    const existing = markerState?.kind === 'unique' ? markerState : undefined;
    let summaryOutcome: Exclude<ReviewCommentPublicationResultV1['verdict'], { kind: 'notRequested' }>['outcome'];
    if (!before.ok) {
      summaryOutcome = failureOutcome(before.failure);
      firstFailure ??= before.failure;
    } else if (markerState?.kind === 'duplicate') {
      summaryOutcome = { kind: 'uncertain' };
    } else if (existing !== undefined) {
      summaryOutcome = { kind: 'published', externalRef: existing.externalRef };
    } else {
      const summaryParts = [
        ...summaryEntryIndexes.flatMap((index) => {
          if (claim.instructions.entries[index] !== 'dispatch') return [];
          return [bodyOf(index), formatReviewCommentPublicationMarkerV1('entry', claim.entries[index]!.publicationCorrelationId)];
        }),
        input.plan.verdict.body,
        exactMarker,
      ];
      const written = normalizeCommentWrite(await createAzurePullRequestThread({
        client: input.mutation.client,
        address: input.mutation.address,
        body: threadBody(summaryParts.join('\n\n'), Object.freeze({})),
        signal: input.mutation.signal,
      }));
      if (written.kind === 'accepted' && written.externalRef !== undefined) {
        summaryOutcome = { kind: 'published', externalRef: written.externalRef };
      } else {
        const after = await readThreadInventory(input.mutation, replyThreadId);
        if (!after.ok) firstFailure ??= after.failure;
        const confirmation = after.ok ? after.value.matchMarker(exactMarker) : null;
        summaryOutcome = confirmation?.kind === 'unique'
          ? { kind: 'published', externalRef: confirmation.externalRef }
          : confirmation?.kind === 'duplicate'
            ? { kind: 'uncertain' }
            : written.kind === 'failed'
              ? failureOutcome(projectAzureSourceFailure(written.failure))
              : { kind: 'uncertain' };
        if (written.kind !== 'accepted') firstFailure ??= projectAzureSourceFailure(written.failure);
      }
    }
    for (const index of summaryEntryIndexes) {
      if (claim.instructions.entries[index] !== 'dispatch') continue;
      const entry = input.plan.entries[index]!;
      const entryOutcome: ReviewCommentPublicationEntryResultV1['outcome'] =
        summaryOutcome.kind === 'published' && summaryOutcome.externalRef !== undefined
          ? { kind: 'published', externalRef: summaryOutcome.externalRef }
          : summaryOutcome.kind === 'failed'
            ? { kind: 'failed', code: summaryOutcome.code, ...(summaryOutcome.message === undefined ? {} : { message: summaryOutcome.message }) }
            : { kind: 'uncertain' };
      entryResults[index] = Object.freeze({
        happierCommentId: entry.happierCommentId,
        publicationCorrelationId: claim.entries[index]!.publicationCorrelationId,
        outcome: entryOutcome,
      });
    }
    let outcome = summaryOutcome;
    if (summaryOutcome.kind === 'published' && input.plan.verdict.kind !== 'comment') {
      const written = await publishAzureMarkerlessVote({
        mutation: input.mutation,
        verdict: input.plan.verdict.kind,
      });
      outcome = written.kind === 'accepted'
        ? summaryOutcome
        : written.kind === 'failed'
          ? { ...failureOutcome(projectAzureSourceFailure(written.failure)), ...(summaryOutcome.externalRef === undefined ? {} : { externalRef: summaryOutcome.externalRef }) }
          : { kind: 'uncertain', ...(summaryOutcome.externalRef === undefined ? {} : { externalRef: summaryOutcome.externalRef }) };
      if (written.kind !== 'accepted') firstFailure ??= projectAzureSourceFailure(written.failure);
    }
    verdict = Object.freeze({
      publicationCorrelationId: claim.verdict.publicationCorrelationId,
      outcome,
    });
  }
  const entries = entryResults.map((result) => {
    if (result === undefined) throw new Error('Azure publication did not settle every planned entry.');
    return result;
  });
  return await settle(entries, verdict, firstFailure);
}

async function runAction(
  input: unknown,
  context: PluginAccountActionContext,
  mode: PublicationMode,
): Promise<AzureReviewPublicationResultV1> {
  const parsed = mode.kind === 'submit'
    ? AzureSubmitReviewInputV1Schema.safeParse(input)
    : mode.kind === 'comment'
      ? AzureThreadCommentCreateInputV1Schema.safeParse(input)
      : AzureThreadReplyInputV1Schema.safeParse(input);
  if (!parsed.success) return Object.freeze({ kind: 'rejected', reason: 'invalid-input' });
  const request = parsed.data;
  let plan: ReviewCommentPublicationPlanV1;
  try {
    plan = parseReviewCommentPublicationPlanV1(request.publicationPlan);
  } catch {
    return Object.freeze({ kind: 'rejected', reason: 'invalid-input' });
  }
  if (!targetMatches(plan, request, mode)) {
    return Object.freeze({ kind: 'rejected', reason: 'invalid-input' });
  }
  const admitted = await admitAzureMutation(request, context);
  if (!admitted.ok) {
    return Object.freeze({
      kind: 'rejected',
      reason: 'admission-failed',
      ...(admitted.result.kind === 'unavailable' ? { failure: admitted.result.failure } : {}),
    });
  }
  try {
    return await executePublication({ plan, mode, mutation: admitted.mutation, context });
  } finally {
    admitted.dispose();
  }
}

export async function submitAzureDevOpsPullRequestReview(
  input: unknown,
  context: PluginAccountActionContext,
) {
  return await runAction(input, context, { kind: 'submit' });
}

export async function createAzureDevOpsPullRequestThreadComment(
  input: unknown,
  context: PluginAccountActionContext,
) {
  return await runAction(input, context, { kind: 'comment' });
}

export async function replyAzureDevOpsPullRequestThread(
  input: unknown,
  context: PluginAccountActionContext,
) {
  const parsed = AzureThreadReplyInputV1Schema.safeParse(input);
  if (!parsed.success) {
    return Object.freeze({ kind: 'rejected' as const, reason: 'invalid-input' as const });
  }
  return await runAction(input, context, {
    kind: 'reply',
    threadId: parsed.data.threadId,
    parentCommentId: parsed.data.parentCommentId,
  });
}
