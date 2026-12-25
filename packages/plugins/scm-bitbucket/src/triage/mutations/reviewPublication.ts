import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { parseScmPatchPaths, splitUnifiedDiffByFile } from '@happier-dev/plugin-sdk/scm';
import {
  buildTriageReviewPublicationUnplacedBodyV1,
  isTriageReviewPublicationHeadAnchorCoveredV1,
  projectTriageReviewPublicationHeadLineSpansV1,
  projectTriageSourceInvocationFailureV1,
  readTriageReviewPublicationPlacementV1,
  readTriageReviewPublicationThreadsV1,
  type TriageReviewPublicationHeadLineSpanV1,
} from '@happier-dev/triage-sources/runtime';
import type {
  ReviewCommentClaimPublicationDispatchResponseV1,
  ReviewCommentPublicationEntryV1,
  ReviewCommentPublicationPlanV1,
  ReviewCommentPublicationResultV1,
} from '@happier-dev/plugin-sdk/reviews';
import {
  formatReviewCommentPublicationMarkerV1,
  indexReviewCommentPublicationMarkersV1,
  preflightReviewCommentPublicationRoutingV1,
  validateReviewCommentPublicationResultAgainstPlanV1,
} from '@happier-dev/plugin-sdk/reviews';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

import type { BitbucketTriageApiClient } from '../apiClient.js';
import { walkBitbucketCollection } from '../collection.js';
import { buildBitbucketRepositoryTopicDiffUrl } from '../detail/routes.js';
import {
  isBitbucketPossiblyAppliedFailure,
  type BitbucketTriageFailure,
} from '../failures.js';
import { buildBitbucketPullRequestUrl } from '../pullRequests.js';
import type { BitbucketEntryRouteV1 } from '../source/invocationAdmission.js';
import type { BitbucketEntryObservationV1 } from '../source/observeEntry.js';

type ProviderEffect = ReviewCommentPublicationResultV1['entries'][number]['outcome'];
type BitbucketVerdict = 'approved' | 'changes_requested';
type RequestedVerdict = BitbucketVerdict | 'comment';

type PublicationDependencies = Readonly<{
  client: BitbucketTriageApiClient;
  route: BitbucketEntryRouteV1;
  signal: AbortSignal;
  observe: () => Promise<BitbucketEntryObservationV1>;
  toTriageFailure: (failure: BitbucketTriageFailure) => TriageSourceFailureV1;
}>;

type SingleCommentMode = Readonly<
  | { kind: 'create' }
  | { kind: 'reply'; parentCommentId: string }
>;

export type BitbucketReviewPublicationOutcomeV1 =
  | Readonly<{
    kind: 'settled';
    publication: ReviewCommentPublicationResultV1;
    /**
     * Present only when the canonical Reviews settlement could not be recorded.
     *
     * External publication truth and Happier-side persistence are separate facts. The entries
     * below are still exactly what Bitbucket did; this says the canonical claim was not closed,
     * so nothing may read the result as a durably settled publication.
     */
    settlement?: 'unrecorded';
    observation?: Extract<BitbucketEntryObservationV1['observation'], { kind: 'present' }>;
    failure?: TriageSourceFailureV1;
  }>
  | Readonly<{
    kind: 'rejected';
    reason: 'base_advanced' | 'head_advanced' | 'state_changed' | 'unsupported_verdict'
      | 'unsupported_anchor' | 'dispatch_claim_failed';
    observation?: Extract<BitbucketEntryObservationV1['observation'], { kind: 'present' }>;
    failure?: TriageSourceFailureV1;
  }>;

function commentsUrl(route: BitbucketEntryRouteV1): string {
  return `${buildBitbucketPullRequestUrl(route)}/comments`;
}

function verdictUrl(route: BitbucketEntryRouteV1, verdict: BitbucketVerdict): string {
  return `${buildBitbucketPullRequestUrl(route)}/${verdict === 'approved' ? 'approve' : 'request-changes'}`;
}

function externalId(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = (raw as Readonly<Record<string, unknown>>).id;
  return typeof id === 'string' && id.length > 0
    ? id
    : typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : null;
}

function rawComment(raw: unknown, scopedReply: boolean): Readonly<{ externalRef: string; body: string; parentId: string | null }> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Readonly<Record<string, unknown>>;
  const ref = externalId(record);
  if (ref === null) return null;
  const parentId = externalId(record.parent);
  if (scopedReply && record.parent != null && parentId === null && record.deleted !== true) return null;
  // A deleted tombstone is still enumerated by the provider and cannot carry a
  // marker, so it reads as an empty body — the same fact the Comments
  // projection publishes for the same row. Any OTHER unreadable body fails the
  // collection closed: treating malformed live content as empty could hide an
  // existing marker and duplicate an outward write.
  const content = record.content;
  const body = content !== null && typeof content === 'object' && !Array.isArray(content)
    ? (content as Readonly<Record<string, unknown>>).raw
    : undefined;
  return typeof body === 'string'
    ? { externalRef: ref, body, parentId }
    : record.deleted === true ? { externalRef: ref, body: '', parentId } : null;
}

type CommentCollectionRead =
  | Readonly<{ ok: true; matchMarker: ReturnType<typeof indexReviewCommentPublicationMarkersV1> }>
  | Readonly<{ ok: false; failure: BitbucketTriageFailure }>;
const duplicateMarkerFailure = { class: 'unsupportedContract', code: 'review-comment-marker-duplicate' } as const;

async function readCommentCollection(
  dependencies: PublicationDependencies,
  parentCommentId?: string,
): Promise<CommentCollectionRead> {
  const walked = await walkBitbucketCollection({
    client: dependencies.client,
    url: commentsUrl(dependencies.route),
    decode: raw => rawComment(raw, parentCommentId !== undefined),
    signal: dependencies.signal,
  });
  if (!walked.ok) return walked;
  if (!walked.complete || walked.failure !== undefined) {
    return {
      ok: false,
      failure: walked.failure ?? {
        class: 'unsupportedContract',
        code: 'review-comment-reconciliation-incomplete',
      },
    };
  }
  const comments = parentCommentId === undefined ? walked.items : walked.items.filter(row => row.parentId === parentCommentId);
  return { ok: true, matchMarker: indexReviewCommentPublicationMarkersV1(comments, row => row.externalRef) };
}

type HeadDiffEvidence = Readonly<{ spans: ReadonlyMap<string, readonly TriageReviewPublicationHeadLineSpanV1[]> }>
  | Readonly<{ failure: BitbucketTriageFailure }>;
type ComparisonRevisions = Readonly<{ headRevision: string; baseRevision: string }>;

async function readHeadDiffEvidence(
  dependencies: PublicationDependencies,
  revisions: ComparisonRevisions,
): Promise<HeadDiffEvidence> {
  const spans = new Map<string, readonly TriageReviewPublicationHeadLineSpanV1[]>();
  const url = buildBitbucketRepositoryTopicDiffUrl(dependencies.route, revisions);
  if (url === null) return { spans };
  const diff = await dependencies.client.requestRawDiff({ url, redirect: 'error', signal: dependencies.signal });
  if (!diff.ok) return { failure: diff.failure };
  if (diff.kind === 'tooLarge') return { spans };
  for (const patch of splitUnifiedDiffByFile(diff.text, { preserveText: true })) {
    const firstHunk = patch.indexOf('\n@@ ');
    if (firstHunk < 0) continue;
    const destination = /^\+\+\+ .*$/mu.exec(patch.slice(0, firstHunk))?.[0];
    const path = destination === undefined ? undefined : parseScmPatchPaths(destination)[0];
    if (!path) continue;
    spans.set(path, spans.has(path) ? [] : projectTriageReviewPublicationHeadLineSpansV1(patch));
  }
  return { spans };
}

async function inlineForEntry(
  entry: ReviewCommentPublicationEntryV1,
  plan: ReviewCommentPublicationPlanV1,
  readEvidence: (revisions: ComparisonRevisions) => Promise<HeadDiffEvidence>,
): Promise<Readonly<{ path: string; from: number } | { path: string; to: number }> | Readonly<{ failure: BitbucketTriageFailure }> | null> {
  // Bitbucket's from/to identify one old/new diff line. It cannot publish a range.
  const placement = readTriageReviewPublicationPlacementV1(entry, plan, true);
  if (placement.kind === 'none' || entry.anchor.kind !== 'line' || plan.baseRevision === null || plan.headRevision === null) return null;
  const { filePath: path, line } = entry.anchor;
  if (placement.kind === 'exact') {
    const side = entry.anchor.side ?? (entry.snapshot.kind === 'text' ? entry.snapshot.diffContext?.side : undefined);
    return side === 'before' ? { path, from: line } : { path, to: line };
  }
  const { anchor } = placement;
  const evidence = await readEvidence({ headRevision: plan.headRevision, baseRevision: plan.baseRevision });
  if ('failure' in evidence) return evidence;
  const spans = evidence.spans.get(anchor.path);
  return spans && isTriageReviewPublicationHeadAnchorCoveredV1(anchor, spans) ? { path, to: line } : null;
}

function verdictState(plan: ReviewCommentPublicationPlanV1): RequestedVerdict | null | undefined {
  if (plan.verdict === null) return null;
  if (plan.verdict.kind === 'approve') return 'approved';
  if (plan.verdict.kind === 'requestChanges') return 'changes_requested';
  if (plan.verdict.kind === 'comment') return 'comment';
  return undefined;
}

function failedOutcome(failure: BitbucketTriageFailure): ProviderEffect {
  return {
    kind: 'failed',
    code: failure.code,
  };
}

/**
 * The canonical Reviews settlement, recorded without letting its transport decide what Bitbucket
 * did.
 *
 * By the time this runs the provider effects are established and, where they are `published`, the
 * exact external reference is already in hand. A rejected settlement leaves the canonical claim
 * open — the conservative side, which is why nothing is retried or re-dispatched here — but
 * throwing would discard those references and skip the mandatory post-mutation observation, losing
 * facts no later invocation can reconstruct. So the failure is reported as itself, beside the
 * result it could not record.
 */
const SETTLEMENT_UNRECORDED: BitbucketTriageFailure = {
  class: 'transient',
  code: 'review-publication-settlement-unrecorded',
};

async function recordSettlement(
  settle: ((
    claim: ReviewCommentClaimPublicationDispatchResponseV1,
    result: ReviewCommentPublicationResultV1,
  ) => Promise<void>) | undefined,
  claim: ReviewCommentClaimPublicationDispatchResponseV1,
  publication: ReviewCommentPublicationResultV1,
): Promise<BitbucketTriageFailure | null> {
  if (settle === undefined) return null;
  try {
    await settle(claim, publication);
    return null;
  } catch (error) {
    return isPluginError(error)
      ? projectTriageSourceInvocationFailureV1(error, SETTLEMENT_UNRECORDED.code)
      : SETTLEMENT_UNRECORDED;
  }
}

async function writeComment(
  dependencies: PublicationDependencies,
  body: string,
  inline?: Readonly<Record<string, unknown>>,
  parentCommentId?: string,
): Promise<Readonly<{ ok: true; externalRef: string }> | Readonly<{ ok: false; failure: BitbucketTriageFailure }>> {
  const response = await dependencies.client.requestJson({
    url: commentsUrl(dependencies.route),
    method: 'POST',
    body: {
      content: { raw: body },
      ...(inline === undefined ? {} : { inline }),
      ...(parentCommentId === undefined ? {} : { parent: { id: parentCommentId } }),
    },
    signal: dependencies.signal,
  });
  if (!response.ok) return response;
  const ref = externalId(response.body);
  return ref === null
    // A successful status with an unreadable body still may have published the
    // comment. Treat it as answer-loss so the exact marker is reconciled and
    // the outward write is never repeated blindly.
    ? { ok: false, failure: { class: 'transient', code: 'review-comment-response-undecodable' } }
    : { ok: true, externalRef: ref };
}

async function reconcileOne(
  dependencies: PublicationDependencies,
  marker: string,
  prefetched?: CommentCollectionRead,
  parentCommentId?: string,
): Promise<Readonly<{ kind: 'found'; externalRef: string }> | Readonly<{ kind: 'missing' }> | Readonly<{
  kind: 'failed'; failure: BitbucketTriageFailure;
}>> {
  const read = prefetched ?? await readCommentCollection(dependencies, parentCommentId);
  if (!read.ok) return { kind: 'failed', failure: read.failure };
  const match = read.matchMarker(marker);
  if (match.kind === 'duplicate') {
    return { kind: 'failed', failure: duplicateMarkerFailure };
  }
  return match.kind === 'unique' ? { kind: 'found', externalRef: match.externalRef } : { kind: 'missing' };
}

async function reconcileSummary(
  dependencies: PublicationDependencies,
  markers: readonly string[],
  prefetched?: CommentCollectionRead,
): Promise<Readonly<{ kind: 'found'; externalRef: string }> | Readonly<{ kind: 'missing' }> | Readonly<{
  kind: 'failed'; failure: BitbucketTriageFailure;
}>> {
  const read = prefetched ?? await readCommentCollection(dependencies);
  if (!read.ok) return { kind: 'failed', failure: read.failure };
  const refs: (string | undefined)[] = [];
  for (const marker of markers) {
    const match = read.matchMarker(marker);
    if (match.kind === 'duplicate') return { kind: 'failed', failure: duplicateMarkerFailure };
    refs.push(match.kind === 'unique' ? match.externalRef : undefined);
  }
  if (refs.every((ref) => ref === undefined)) return { kind: 'missing' };
  const first = refs[0];
  if (first !== undefined && refs.every((ref) => ref === first)) {
    return { kind: 'found', externalRef: first };
  }
  return {
    kind: 'failed',
    failure: { class: 'unsupportedContract', code: 'review-summary-marker-cardinality-mismatch' },
  };
}

/**
 * Publishes one standalone canonical proposal. A new inline comment is pinned
 * to the exact comparison; a reply is deliberately unversioned but preflights
 * the exact provider comment before the generic dispatch claim.
 */
export async function publishBitbucketReviewComment(
  input: Readonly<{
    plan: ReviewCommentPublicationPlanV1;
    mode: SingleCommentMode;
    claim: () => Promise<ReviewCommentClaimPublicationDispatchResponseV1>;
    settle?: (
      claim: ReviewCommentClaimPublicationDispatchResponseV1,
      result: ReviewCommentPublicationResultV1,
    ) => Promise<void>;
  }>,
  dependencies: PublicationDependencies,
): Promise<BitbucketReviewPublicationOutcomeV1> {
  const initial = await dependencies.observe();
  if (initial.observation.kind !== 'present') {
    return {
      kind: 'rejected',
      reason: 'state_changed',
      ...(initial.observation.kind === 'unresolved'
        ? { failure: initial.observation.failure }
        : {}),
    };
  }
  if (initial.state !== 'OPEN') {
    return { kind: 'rejected', reason: 'state_changed', observation: initial.observation };
  }
  const entry = input.plan.entries[0];
  if (input.plan.entries.length !== 1 || entry === undefined || input.plan.verdict !== null) {
    return { kind: 'rejected', reason: 'unsupported_anchor', observation: initial.observation };
  }

  if (input.mode.kind === 'create') {
    if (input.plan.baseRevision === null
      || initial.observation.snapshot.reviewRevision?.baseSha !== input.plan.baseRevision
    ) {
      return { kind: 'rejected', reason: 'base_advanced', observation: initial.observation };
    }
    if (input.plan.headRevision === null || initial.headCommit !== input.plan.headRevision) {
      return { kind: 'rejected', reason: 'head_advanced', observation: initial.observation };
    }
  } else {
    if (input.plan.baseRevision !== null || input.plan.headRevision !== null) {
      return { kind: 'rejected', reason: 'unsupported_anchor', observation: initial.observation };
    }
    const parent = await dependencies.client.requestJson({
      url: `${commentsUrl(dependencies.route)}/${encodeURIComponent(input.mode.parentCommentId)}`,
      method: 'GET',
      signal: dependencies.signal,
    });
    if (!parent.ok || externalId(parent.body) !== input.mode.parentCommentId) {
      return {
        kind: 'rejected',
        reason: 'state_changed',
        observation: initial.observation,
        ...(!parent.ok ? { failure: dependencies.toTriageFailure(parent.failure) } : {}),
      };
    }
  }

  let claim: ReviewCommentClaimPublicationDispatchResponseV1;
  try {
    claim = await input.claim();
  } catch (error) {
    if (isPluginError(error)) throw error;
    return { kind: 'rejected', reason: 'dispatch_claim_failed', observation: initial.observation };
  }
  const correlation = claim.entries[0];
  if (correlation === undefined) {
    return { kind: 'rejected', reason: 'dispatch_claim_failed', observation: initial.observation };
  }
  const marker = formatReviewCommentPublicationMarkerV1('entry', correlation.publicationCorrelationId);
  let outcome: ProviderEffect;
  let failure: TriageSourceFailureV1 | undefined;
  const instruction = claim.instructions.entries[0];
  const prior = claim.priorResult?.entries[0]?.outcome;
  const parentCommentId = input.mode.kind === 'reply' ? input.mode.parentCommentId : undefined;
  if ((instruction === 'confirmed' || instruction === 'held') && prior !== undefined) {
    outcome = prior;
  } else {
    const before = await reconcileOne(dependencies, marker, undefined, parentCommentId);
    if (before.kind === 'found') {
      outcome = { kind: 'published', externalRef: before.externalRef };
    } else if (before.kind === 'failed' || instruction === 'reconcile') {
      outcome = { kind: 'uncertain' };
      if (before.kind === 'failed') failure = dependencies.toTriageFailure(before.failure);
    } else {
      const inline = input.mode.kind === 'create'
        ? await inlineForEntry(entry, input.plan, revisions => readHeadDiffEvidence(dependencies, revisions))
        : undefined;
      if (inline === null) {
        outcome = { kind: 'failed', code: 'anchor_unresolvable' };
      } else if (inline !== undefined && 'failure' in inline) {
        outcome = failedOutcome(inline.failure);
        failure = dependencies.toTriageFailure(inline.failure);
      } else {
        const written = await writeComment(
          dependencies,
          `${entry.body}\n\n${marker}`,
          inline,
          parentCommentId,
        );
        if (written.ok) {
          outcome = { kind: 'published', externalRef: written.externalRef };
        } else if (isBitbucketPossiblyAppliedFailure(written.failure)) {
          const after = await reconcileOne(dependencies, marker, undefined, parentCommentId);
          outcome = after.kind === 'found'
            ? { kind: 'published', externalRef: after.externalRef }
            : { kind: 'uncertain' };
          if (after.kind !== 'found') failure = dependencies.toTriageFailure(written.failure);
        } else {
          outcome = failedOutcome(written.failure);
          failure = dependencies.toTriageFailure(written.failure);
        }
      }
    }
  }

  const publication = validateReviewCommentPublicationResultAgainstPlanV1(input.plan, claim, {
    publicationPlanId: claim.publicationPlanId,
    entries: [{
      happierCommentId: entry.happierCommentId,
      publicationCorrelationId: correlation.publicationCorrelationId,
      outcome,
    }],
    verdict: { kind: 'notRequested' },
  });
  // The final observation is owed after every potentially effective outcome, and it runs under
  // this invocation's existing signal: an already-cancelled lifetime simply answers unresolved.
  const [unrecorded, latest] = await Promise.all([
    recordSettlement(input.settle, claim, publication),
    dependencies.observe(),
  ]);
  const reported = failure
    ?? (unrecorded === null ? undefined : dependencies.toTriageFailure(unrecorded))
    ?? (latest.observation.kind === 'unresolved' ? latest.observation.failure : undefined);
  return {
    kind: 'settled',
    publication,
    ...(unrecorded === null ? {} : { settlement: 'unrecorded' as const }),
    ...(latest.observation.kind === 'present' ? { observation: latest.observation } : {}),
    ...(reported === undefined ? {} : { failure: reported }),
  };
}

/** Ordered Bitbucket publication beneath the generic Reviews dispatch claim. */
export async function publishBitbucketReview(
  input: Readonly<{
    plan: ReviewCommentPublicationPlanV1;
    claim: () => Promise<ReviewCommentClaimPublicationDispatchResponseV1>;
    settle?: (
      claim: ReviewCommentClaimPublicationDispatchResponseV1,
      result: ReviewCommentPublicationResultV1,
    ) => Promise<void>;
  }>,
  dependencies: PublicationDependencies,
): Promise<BitbucketReviewPublicationOutcomeV1> {
  const initial = await dependencies.observe();
  if (initial.observation.kind !== 'present') {
    return {
      kind: 'rejected',
      reason: 'state_changed',
      ...(initial.observation.kind === 'unresolved'
        ? { failure: initial.observation.failure }
        : {}),
    };
  }
  if (initial.state !== 'OPEN') {
    return { kind: 'rejected', reason: 'state_changed', observation: initial.observation };
  }
  if (input.plan.baseRevision === null || initial.observation.snapshot.reviewRevision?.baseSha !== input.plan.baseRevision) {
    return { kind: 'rejected', reason: 'base_advanced', observation: initial.observation };
  }
  if (input.plan.headRevision === null || initial.headCommit !== input.plan.headRevision) {
    return { kind: 'rejected', reason: 'head_advanced', observation: initial.observation };
  }
  const requestedVerdict = verdictState(input.plan);
  if (requestedVerdict === undefined) {
    return { kind: 'rejected', reason: 'unsupported_verdict', observation: initial.observation };
  }
  const routing = preflightReviewCommentPublicationRoutingV1(input.plan);
  if (routing.kind === 'rejected') {
    return { kind: 'rejected', reason: 'unsupported_anchor', observation: initial.observation };
  }
  const summaryIndexes = [...routing.verdictSummaryEntryIndexes];
  const summaryIndexSet = new Set(summaryIndexes);
  const unplacedBodies = new Map<number, string>();

  let claim: ReviewCommentClaimPublicationDispatchResponseV1;
  try {
    claim = await input.claim();
  } catch (error) {
    if (isPluginError(error)) throw error;
    return { kind: 'rejected', reason: 'dispatch_claim_failed', observation: initial.observation };
  }

  const entries: Array<ReviewCommentPublicationResultV1['entries'][number] | undefined> =
    new Array(input.plan.entries.length);
  const settleEntry = (index: number, outcome: ProviderEffect): void => {
    const entry = input.plan.entries[index]!;
    const correlation = claim.entries[index]!;
    entries[index] = {
      happierCommentId: entry.happierCommentId,
      publicationCorrelationId: correlation.publicationCorrelationId,
      outcome,
    };
  };
  let initialCommentsPromise: Promise<CommentCollectionRead> | undefined;
  const readInitialComments = (): Promise<CommentCollectionRead> => {
    initialCommentsPromise ??= readCommentCollection(dependencies);
    return initialCommentsPromise;
  };
  let headDiffEvidence: Promise<HeadDiffEvidence> | undefined;
  const readEvidence = (revisions: ComparisonRevisions) => headDiffEvidence ??= readHeadDiffEvidence(dependencies, revisions);
  let stopped = false;
  let firstFailure: TriageSourceFailureV1 | undefined;
  for (let index = 0; index < input.plan.entries.length; index += 1) {
    const entry = input.plan.entries[index]!;
    const correlation = claim.entries[index]!;
    const instruction = claim.instructions.entries[index]!;
    const prior = claim.priorResult?.entries[index]?.outcome;
    if ((instruction === 'confirmed' || instruction === 'held') && prior !== undefined) {
      settleEntry(index, prior);
      continue;
    }
    if (instruction === 'reconcile') {
      const marker = formatReviewCommentPublicationMarkerV1('entry', correlation.publicationCorrelationId);
      const reconciled = await reconcileOne(dependencies, marker, await readInitialComments());
      settleEntry(index, reconciled.kind === 'found'
        ? { kind: 'published', externalRef: reconciled.externalRef }
        : { kind: 'uncertain' });
      if (reconciled.kind === 'failed') firstFailure ??= dependencies.toTriageFailure(reconciled.failure);
      continue;
    }
    if (stopped) {
      settleEntry(index, { kind: 'skippedPriorFailure' });
      continue;
    }
    if (summaryIndexSet.has(index)) continue;
    const found = await readTriageReviewPublicationThreadsV1(claim, [index], async () => {
      const read = await readInitialComments();
      return read.ok ? { match: read.matchMarker } : { failure: read.failure };
    });
    const parentCommentId = found.failure === undefined ? found.threads.get(index) : undefined;
    // An answer under a comment that is already there needs no line.
    const projection = found.failure !== undefined ? found
      : parentCommentId !== undefined ? undefined : await inlineForEntry(entry, input.plan, readEvidence);
    if (projection && 'failure' in projection) {
      settleEntry(index, failedOutcome(projection.failure));
      firstFailure ??= dependencies.toTriageFailure(projection.failure);
      stopped = true;
      continue;
    }
    const body = projection === null
      ? buildTriageReviewPublicationUnplacedBodyV1(entry, input.plan.headRevision) : entry.body;
    // Without a line it belongs to the summary this dispatch still writes, or else to the whole pull request.
    if (projection === null && claim.instructions.verdict === 'dispatch') {
      unplacedBodies.set(index, body);
      summaryIndexes.push(index);
      continue;
    }
    const marker = formatReviewCommentPublicationMarkerV1('entry', correlation.publicationCorrelationId);
    const before = await reconcileOne(dependencies, marker, await readInitialComments());
    if (before.kind === 'failed') {
      firstFailure ??= dependencies.toTriageFailure(before.failure);
      settleEntry(index, { kind: 'uncertain' });
      stopped = true;
      continue;
    }
    let outcome: ProviderEffect;
    if (before.kind === 'found') {
      outcome = { kind: 'published', externalRef: before.externalRef };
    } else {
      const written = await writeComment(
        dependencies,
        `${body}\n\n${marker}`,
        projection ?? undefined,
        parentCommentId,
      );
      if (written.ok) {
        outcome = { kind: 'published', externalRef: written.externalRef };
      } else if (isBitbucketPossiblyAppliedFailure(written.failure)) {
        const after = await reconcileOne(dependencies, marker);
        if (after.kind === 'found') outcome = { kind: 'published', externalRef: after.externalRef };
        else {
          outcome = { kind: 'uncertain' };
          firstFailure ??= dependencies.toTriageFailure(written.failure);
          stopped = true;
        }
      } else {
        outcome = failedOutcome(written.failure);
        firstFailure ??= dependencies.toTriageFailure(written.failure);
        stopped = true;
      }
    }
    settleEntry(index, outcome);
  }

  if (stopped) {
    for (const index of summaryIndexes) {
      if (entries[index] === undefined) settleEntry(index, { kind: 'skippedPriorFailure' });
    }
  }

  let confirmedObservation: BitbucketEntryObservationV1 | undefined;
  let verdict: ReviewCommentPublicationResultV1['verdict'];
  if (requestedVerdict === null || input.plan.verdict === null || claim.verdict === null) {
    verdict = { kind: 'notRequested' };
  } else if ((claim.instructions.verdict === 'confirmed' || claim.instructions.verdict === 'held')
    && claim.priorResult !== null && !('kind' in claim.priorResult.verdict)) {
    verdict = claim.priorResult.verdict;
  } else if (stopped) {
    verdict = {
      publicationCorrelationId: claim.verdict.publicationCorrelationId,
      outcome: { kind: 'skippedPriorFailure' },
    };
  } else {
    const marker = formatReviewCommentPublicationMarkerV1('verdict', claim.verdict.publicationCorrelationId);
    const foldedEntries = summaryIndexes.flatMap((index) => (
      claim.instructions.entries[index] !== 'dispatch'
        ? []
        : [{
          index,
          entry: input.plan.entries[index]!,
          marker: formatReviewCommentPublicationMarkerV1('entry', claim.entries[index]!.publicationCorrelationId),
        }]
    ));
    const summaryMarkers = [...foldedEntries.map((folded) => folded.marker), marker];
    const before = await reconcileSummary(dependencies, summaryMarkers, await readInitialComments());
    let summaryRef = before.kind === 'found' ? before.externalRef : null;
    const summaryReconciliationFailed = before.kind === 'failed';
    let summaryFailure: BitbucketTriageFailure | undefined = before.kind === 'failed'
      ? before.failure
      : undefined;
    if (summaryRef === null
      && summaryFailure === undefined
      && claim.instructions.verdict === 'dispatch') {
      const summary = await writeComment(dependencies, [
        ...foldedEntries.map((folded) => `${unplacedBodies.get(folded.index) ?? folded.entry.body}\n\n${folded.marker}`),
        `${input.plan.verdict.body}\n\n${marker}`,
      ].join('\n\n'));
      if (summary.ok) summaryRef = summary.externalRef;
      else if (isBitbucketPossiblyAppliedFailure(summary.failure)) {
        const after = await reconcileSummary(dependencies, summaryMarkers);
        if (after.kind === 'found') summaryRef = after.externalRef;
        else summaryFailure = summary.failure;
      } else summaryFailure = summary.failure;
    }
    const summaryEffect: ProviderEffect = summaryFailure !== undefined
      ? summaryReconciliationFailed
        || claim.instructions.verdict === 'reconcile'
        || isBitbucketPossiblyAppliedFailure(summaryFailure)
        ? { kind: 'uncertain' }
        : failedOutcome(summaryFailure)
      : summaryRef === null
        ? { kind: 'uncertain' }
        : { kind: 'published', externalRef: summaryRef };
    for (const folded of foldedEntries) settleEntry(folded.index, summaryEffect);
    if (summaryFailure !== undefined) {
      firstFailure ??= dependencies.toTriageFailure(summaryFailure);
      verdict = {
        publicationCorrelationId: claim.verdict.publicationCorrelationId,
        outcome: summaryReconciliationFailed
          || claim.instructions.verdict === 'reconcile'
          || isBitbucketPossiblyAppliedFailure(summaryFailure)
          ? { kind: 'uncertain' }
          : failedOutcome(summaryFailure),
      };
    } else if (summaryRef === null) {
      verdict = {
        publicationCorrelationId: claim.verdict.publicationCorrelationId,
        outcome: { kind: 'uncertain' },
      };
    } else if (requestedVerdict === 'comment') {
      verdict = {
        publicationCorrelationId: claim.verdict.publicationCorrelationId,
        outcome: { kind: 'published', externalRef: summaryRef },
      };
    } else if (claim.instructions.verdict === 'reconcile') {
      // The summary marker is correlated; Bitbucket's verdict endpoint is not.
      // Never attribute a matching participant state to this invocation.
      verdict = {
        publicationCorrelationId: claim.verdict.publicationCorrelationId,
        outcome: { kind: 'uncertain', externalRef: summaryRef },
      };
    } else {
      const current = await dependencies.observe();
      if (current.observation.kind !== 'present'
        || current.state !== 'OPEN'
        || current.observation.snapshot.reviewRevision?.baseSha !== input.plan.baseRevision
        || current.headCommit !== input.plan.headRevision
      ) {
        verdict = {
          publicationCorrelationId: claim.verdict.publicationCorrelationId,
          outcome: {
            kind: 'failed',
            code: 'review-currentness-changed',
            externalRef: summaryRef,
          },
        };
      } else {
        const written = await dependencies.client.requestJson({
          url: verdictUrl(dependencies.route, requestedVerdict),
          method: 'POST',
          signal: dependencies.signal,
        });
        if (!written.ok) {
          firstFailure ??= dependencies.toTriageFailure(written.failure);
          verdict = {
            publicationCorrelationId: claim.verdict.publicationCorrelationId,
            outcome: isBitbucketPossiblyAppliedFailure(written.failure)
              ? { kind: 'uncertain', externalRef: summaryRef }
              : { kind: 'failed', code: written.failure.code, externalRef: summaryRef },
          };
        } else {
          const confirmed = await dependencies.observe();
          confirmedObservation = confirmed;
          verdict = {
            publicationCorrelationId: claim.verdict.publicationCorrelationId,
            outcome: confirmed.observation.kind === 'present'
              && confirmed.viewerReviewVerdict === requestedVerdict
              ? { kind: 'published', externalRef: summaryRef }
              : { kind: 'uncertain', externalRef: summaryRef },
          };
        }
      }
    }
  }

  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index] === undefined) settleEntry(index, { kind: 'skippedPriorFailure' });
  }

  const publication = validateReviewCommentPublicationResultAgainstPlanV1(input.plan, claim, {
    publicationPlanId: claim.publicationPlanId,
    entries: entries as ReviewCommentPublicationResultV1['entries'],
    verdict,
  });
  // The final observation is owed after every potentially effective outcome, and it runs under
  // this invocation's existing signal: an already-cancelled lifetime simply answers unresolved.
  // When the verdict write already ran the post-mutation observe immediately above, reuse it.
  const [unrecorded, latest] = await Promise.all([
    recordSettlement(input.settle, claim, publication),
    confirmedObservation !== undefined
      ? Promise.resolve(confirmedObservation)
      : dependencies.observe(),
  ]);
  const reported = firstFailure
    ?? (unrecorded === null ? undefined : dependencies.toTriageFailure(unrecorded))
    ?? (latest.observation.kind === 'unresolved' ? latest.observation.failure : undefined);
  return {
    kind: 'settled',
    publication,
    ...(unrecorded === null ? {} : { settlement: 'unrecorded' as const }),
    ...(latest.observation.kind === 'present' ? { observation: latest.observation } : {}),
    ...(reported === undefined ? {} : { failure: reported }),
  };
}
