import * as React from 'react';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import {
  buildReviewCommentPublicationEntryV1,
  buildReviewPublicationSummaryV1,
  serializeReviewPublicationSummaryForForgeV1,
  type ReviewCommentPublicationPlanV1,
} from '@happier-dev/plugin-sdk/reviews';
import {
  Banner,
  Button,
  Divider,
  Form,
  Row,
  Stack,
  Text,
  Action,
  projectPluginActionControlExecutionV1,
  isPluginActionConfirmationDeclined,
  useHappierReviewPublicationPreview,
  useReviewCommentProposalsForEntry,
  usePluginTranslation,
  useReviewPublicationSelection,
  ReviewPublicationEntry,
  ReviewPublicationSheet,
  type ReviewPublicationBlockedCause,
  reviewPublicationFindingTitle,
  type PluginActionExecution,
  type PluginTranslate,
  type TextTone,
} from '@happier-dev/plugin-ui';
import {
  describeTriageSourceFailureV1 as failureDescription,
  isTriageSourceConnectedAccountInstanceV1,
  type TriageDetailSurfaceInputV1,
} from '@happier-dev/triage-protocol/v1';
import {
  completeTriagePostMutationIfNeeded,
  useTriagePostMutationCompletion,
  useTriageReviewPublicationDraftV1,
  useTriageDetailRequest,
  useTriageMergeMessageDraftV1,
} from '@happier-dev/triage-sources/ui';

import { BITBUCKET_PLUGIN_ID } from '../../bitbucketContracts.js';
import { projectBitbucketPullRequestAffordancesV1 } from '../../triage/capabilities.js';
import {
  BITBUCKET_TRIAGE_MUTATION_ACTION_IDS,
  BitbucketCommentResolutionResultV1Schema,
  BitbucketMutationResultV1Schema,
  BitbucketReviewPublicationResultV1Schema,
  bitbucketMergeControlsMessageV1,
  type BitbucketMergeStrategyV1,
} from '../../triage/source/mutationContracts.js';
import type { BitbucketProjectedCommentRowV1 } from '../../triage/detail/projection.js';
import type { BitbucketDetailOverviewV1 } from '../../triage/source/detail.js';

/**
 * The Bitbucket Cloud pull-request writes, as controls a user can actually press.
 *
 * Both Actions declare `placementBindings: ['detailsPanel']`, and that declaration surfaces
 * nothing here: the only host consumer of an Action placement named `detailsPanel` is the browser
 * shell, over the separate `browserAction` contribution family. A Triage source's detail renderer
 * is a plugin artifact the host mounts whole, so an Action it does not render is an Action nobody
 * can reach. These controls are that rendering, and nothing more — the confirmation in front of
 * each write is host-owned manifest metadata, raised by the canonical Action gate before the
 * handler runs, so nothing here asks "are you sure".
 *
 * Every value that decides what the forge does is chosen in the open, beside the button:
 *
 * - The merge strategy is **required and unselected on arrival**, because Bitbucket writes it
 *   permanently into the repository's history and none of its three is a safe guess.
 * - The source-branch decision is a visible switch rather than a wire default, so the value the
 *   request carries is one the user looked at. `close_source_branch` is never defaulted at the
 *   Action, and it is not defaulted invisibly here either.
 * - The head pin is the exact commit this mount was handed — `observation.nativeRevision`, which
 *   both sources publish as the source-branch commit their read observed. It is never re-read at
 *   press time: that would be the race the pin exists to close.
 *
 * A write that settles is reported where it happened. `applied`, `pending`, `refused` and
 * `rejected` are four different facts and are never collapsed: a queued merge is not a merge, a
 * refusal wrote nothing, and an outcome the transport could not settle must not invite a blind
 * retry.
 */

/** What one settled write is presented as. */
type SettledMutationV1 = Readonly<{
  tone: TextTone;
  title: string;
  detail?: string;
}>;

const MERGE_ACTION = Object.freeze({
  pluginId: BITBUCKET_PLUGIN_ID,
  localId: BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.merge,
});
const DECLINE_ACTION = Object.freeze({
  pluginId: BITBUCKET_PLUGIN_ID,
  localId: BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.decline,
});
const RESOLVE_COMMENT_ACTION = Object.freeze({
  pluginId: BITBUCKET_PLUGIN_ID,
  localId: BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.resolveComment,
});
const UNRESOLVE_COMMENT_ACTION = Object.freeze({
  pluginId: BITBUCKET_PLUGIN_ID,
  localId: BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.unresolveComment,
});
const SUBMIT_REVIEW_ACTION = Object.freeze({
  pluginId: BITBUCKET_PLUGIN_ID,
  localId: BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.submitReview,
});
const CREATE_REVIEW_COMMENT_ACTION = Object.freeze({
  pluginId: BITBUCKET_PLUGIN_ID,
  localId: BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.createReviewComment,
});
const REPLY_REVIEW_COMMENT_ACTION = Object.freeze({
  pluginId: BITBUCKET_PLUGIN_ID,
  localId: BITBUCKET_TRIAGE_MUTATION_ACTION_IDS.replyToReviewComment,
});

/**
 * The facts that are true of every write before its own result is read.
 *
 * Every dispatch can end in the host's own refusal, an unknown outcome or a transport failure, and
 * those three sentences do not vary with the write that ran. The `published` arm carries the value
 * the handler returned, so each caller reads its own published result from one owner — a second
 * copy is how one control would start describing a declined confirmation as a provider failure.
 */
function projectExecutionEnvelope(
  execution: PluginActionExecution<unknown>,
  text: PluginTranslate,
): SettledMutationV1 | null | Readonly<{ published: unknown }> {
  if (execution.status === 'idle' || execution.status === 'pending') return null;
  if (execution.status === 'outcomeUnknown') {
    return {
      tone: 'warning',
      title: text(
        'plugins.bitbucket.ui.mutations.outcomeUnknown',
        'The outcome is unknown. Reload this pull request before trying again.',
      ),
    };
  }
  if (execution.status === 'error') {
    return isPluginActionConfirmationDeclined(execution)
      ? {
        tone: 'neutral',
        title: text(
          'plugins.bitbucket.ui.mutations.declined',
          'You declined the confirmation, so nothing was written.',
        ),
      }
      : {
        tone: 'danger',
        title: text(
          'plugins.bitbucket.ui.mutations.failed',
          'This did not complete. Reload this pull request to see where it stands.',
        ),
      };
  }
  return { published: execution.result };
}

/** Whether an envelope reached the handler's own published result. */
function isPublishedResult(
  envelope: SettledMutationV1 | null | Readonly<{ published: unknown }>,
): envelope is Readonly<{ published: unknown }> {
  return envelope !== null && 'published' in envelope;
}

/** What this build says when it cannot read the result its own Action published. */
function unreadableResult(text: PluginTranslate): SettledMutationV1 {
  return {
    tone: 'danger',
    title: text(
      'plugins.bitbucket.ui.mutations.unreadable',
      'This build could not read what Bitbucket answered.',
    ),
  };
}

/** Whether Bitbucket's pull-request result established that provider state may have changed. */
export function bitbucketEntryWriteMayHaveChangedProviderStateV1(
  execution: PluginActionExecution<unknown>,
): boolean {
  if (execution.status !== 'success') return false;
  const parsed = BitbucketMutationResultV1Schema.safeParse(execution.result);
  return parsed.success && (
    parsed.data.kind === 'applied'
    || parsed.data.kind === 'pending'
    || parsed.data.kind === 'uncertain'
  );
}

/** Whether Bitbucket's comment result established that provider state may have changed. */
export function bitbucketCommentWriteMayHaveChangedProviderStateV1(
  execution: PluginActionExecution<unknown>,
): boolean {
  if (execution.status !== 'success') return false;
  const parsed = BitbucketCommentResolutionResultV1Schema.safeParse(execution.result);
  return parsed.success && (
    parsed.data.kind === 'applied'
    || parsed.data.kind === 'rejected'
    || parsed.data.kind === 'uncertain'
  );
}

/** Whether canonical review publication dispatched at least one possibly visible provider effect. */
export function bitbucketReviewPublicationMayHaveChangedProviderStateV1(
  execution: PluginActionExecution<unknown>,
): boolean {
  if (execution.status !== 'success') return false;
  const parsed = BitbucketReviewPublicationResultV1Schema.safeParse(execution.result);
  if (!parsed.success || parsed.data.kind !== 'settled') return false;
  const verdict = parsed.data.publication.verdict;
  const effects = [
    ...parsed.data.publication.entries.map((entry) => entry.outcome),
    ...('kind' in verdict
      ? []
      : [verdict.outcome]),
  ];
  return effects.some((effect) => effect.kind === 'published' || effect.kind === 'uncertain');
}

function projectSettledMutation(
  operation: 'merge' | 'decline',
  execution: PluginActionExecution<unknown>,
  text: PluginTranslate,
): SettledMutationV1 | null {
  const envelope = projectExecutionEnvelope(execution, text);
  if (!isPublishedResult(envelope)) return envelope;

  const parsed = BitbucketMutationResultV1Schema.safeParse(envelope.published);
  if (!parsed.success) return unreadableResult(text);
  const result = parsed.data;
  switch (result.kind) {
    case 'applied':
      return {
        tone: 'secondary',
        title: operation === 'merge'
          ? text(
            'plugins.bitbucket.ui.mutations.merge.applied',
            'Merged. Bitbucket confirmed this pull request is merged.',
          )
          : text(
            'plugins.bitbucket.ui.mutations.decline.applied',
            'Declined. Bitbucket confirmed this pull request is declined.',
          ),
      };
    case 'pending':
      return {
        tone: 'neutral',
        title: operation === 'merge'
          ? text(
            'plugins.bitbucket.ui.mutations.merge.pending',
            'Bitbucket accepted the merge but has not reported it as merged yet.',
          )
          : text(
            'plugins.bitbucket.ui.mutations.decline.pending',
            'Bitbucket accepted the decline but has not reported it yet.',
          ),
      };
    case 'refused':
      return {
        tone: 'warning',
        title: result.reason === 'head-advanced'
          ? text(
            'plugins.bitbucket.ui.mutations.refused.headAdvanced',
            'Nothing was written: new commits arrived after the ones you looked at.',
          )
          : text(
            'plugins.bitbucket.ui.mutations.refused.notOpen',
            'Nothing was written: this pull request is no longer open.',
          ),
      };
    case 'rejected':
      return {
        tone: 'danger',
        title: result.reason === 'provider-rejected'
          ? text(
            'plugins.bitbucket.ui.mutations.rejected.provider',
            "Bitbucket refused this write in the pull request's current state.",
          )
          : text(
            'plugins.bitbucket.ui.mutations.rejected.oversized',
            'Bitbucket timed out on a response too large to return.',
          ),
      };
    case 'unchanged':
      return {
        tone: 'warning',
        title: text(
          'plugins.bitbucket.ui.mutations.unchanged',
          'Bitbucket did not apply this write.',
        ),
      };
    case 'uncertain':
      return {
        tone: 'warning',
        title: text(
          'plugins.bitbucket.ui.mutations.uncertain',
          'Bitbucket may have applied this write. Reload the pull request before trying again.',
        ),
        ...(result.failure === undefined ? {} : {
          detail: failureDescription(result.failure, '', text),
        }),
      };
    case 'unavailable': {
      const title = text(
        'plugins.bitbucket.ui.mutations.unavailable',
        'Bitbucket could not complete this write.',
      );
      return { tone: 'danger', title, detail: failureDescription(result.failure, title, text) };
    }
  }
}

function SettledMutationBanner({
  settled,
}: Readonly<{ settled: SettledMutationV1 | null }>): React.ReactElement | null {
  if (settled === null) return null;
  return (
    <Banner
      tone={settled.tone}
      title={settled.title}
      {...(settled.detail === undefined ? {} : { description: settled.detail })}
    />
  );
}

function reviewPublicationBanner(
  execution: PluginActionExecution<unknown>,
  text: PluginTranslate,
): SettledMutationV1 | null {
  const envelope = projectExecutionEnvelope(execution, text);
  if (!isPublishedResult(envelope)) return envelope;
  const parsed = BitbucketReviewPublicationResultV1Schema.safeParse(envelope.published);
  if (!parsed.success) return unreadableResult(text);
  if (parsed.data.kind === 'rejected') return {
    tone: 'warning',
    title: text('plugins.bitbucket.ui.mutations.review.rejected', 'Nothing was published.'),
    detail: text(
      'plugins.bitbucket.ui.mutations.review.rejectionDetail',
      'Bitbucket refused this review before publishing.',
    ),
  };
  const verdict = parsed.data.publication.verdict;
  const effects = [
    ...parsed.data.publication.entries.map((entry) => entry.outcome),
    ...('kind' in verdict
      ? []
      : [verdict.outcome]),
  ];
  const published = effects.filter((effect) => effect.kind === 'published').length;
  const uncertain = effects.filter((effect) => effect.kind === 'uncertain').length;
  const failed = effects.length - published - uncertain;
  // Bitbucket already did this; Happier could not record it. Saying so is the honest partial
  // outcome — the reader must reload rather than assume this review is filed.
  if (parsed.data.settlement === 'unrecorded') {
    return {
      tone: 'warning',
      title: text(
        'plugins.bitbucket.ui.mutations.review.settlementUnrecorded',
        'Published on Bitbucket, but Happier could not record it.',
      ),
      detail: text(
        'plugins.bitbucket.ui.mutations.review.settlementUnrecordedDetail',
        'Reload before publishing again so this review is reconciled instead of repeated.',
      ),
    };
  }
  const summaryLanded = !('kind' in verdict)
    && verdict.outcome.kind !== 'published'
    && verdict.outcome.kind !== 'skippedPriorFailure'
    && verdict.outcome.externalRef !== undefined;
  const outcomeCounts = text(
    'plugins.bitbucket.ui.mutations.review.outcomeCounts',
    '{published} published · {uncertain} uncertain · {failed} not published',
    { published, uncertain, failed },
  );
  const partialDetail = summaryLanded
    ? `${outcomeCounts} · ${text(
      'plugins.bitbucket.ui.mutations.review.summaryVisible',
      'Review summary visible on Bitbucket',
    )}`
    : outcomeCounts;
  return uncertain > 0
    ? { tone: 'warning', title: text('plugins.bitbucket.ui.mutations.review.uncertain', 'Some review effects are uncertain. Reload before trying again.'), detail: partialDetail }
    : failed > 0
      ? { tone: 'warning', title: text('plugins.bitbucket.ui.mutations.review.partial', 'The review was only partly published.'), detail: partialDetail }
      : { tone: 'secondary', title: text('plugins.bitbucket.ui.mutations.review.published', 'Bitbucket confirmed every review effect.'), detail: outcomeCounts };
}

function bitbucketReviewPublicationTarget(
  input: TriageDetailSurfaceInputV1,
  subtarget: ReviewCommentPublicationPlanV1['target']['subtarget'],
): ReviewCommentPublicationPlanV1['target'] | null {
  if (!isTriageSourceConnectedAccountInstanceV1(input.instance)) return null;
  return {
    providerId: 'bitbucket',
    configuredAccountId: input.instance.binding.account.accountId,
    subtarget,
    entryRef: {
      sourceId: `${BITBUCKET_PLUGIN_ID}/bitbucket-forge`,
      kindId: input.observation.entryRef.kindId,
      collisionScope: input.observation.entryRef.collisionScope,
      entryId: input.observation.entryRef.entryId,
    },
  };
}

function BitbucketReviewPublicationControls({
  input, open, onOpenChange,
}: Readonly<{ input: TriageDetailSurfaceInputV1; open: boolean; onOpenChange: (open: boolean) => void }>): React.ReactElement {
  const text = usePluginTranslation();
  const completeMutation = useTriagePostMutationCompletion();
  const { instance, localRef } = useTriageDetailRequest(input);
  const [submitExecution, setSubmitExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const [createExecution, setCreateExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const { proposals, status, loadMore } = useReviewCommentProposalsForEntry({
    reviewId: input.admittedReview?.reviewId,
    linkedSessionIds: input.linkedSessions.map((linked) => linked.sessionId),
    entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
  });
  // The shared publication owner decides the default selection and keeps the person's choices across pages.
  const [selectedIds, setSelectedIds] = useReviewPublicationSelection(proposals);
  const [requestedVerdict, setVerdict] = React.useState<'comment' | 'approve' | 'requestChanges'>('comment');
  const [summary, setSummary] = React.useState('');
  const summaryBody = summary.trim();
  const [includeWalkthrough, setIncludeWalkthrough] = React.useState(true);
  const revision = input.observation.snapshot.reviewRevision;
  const { quality, range, walkthrough, findings, blockedReason, supportedVerdicts } = useHappierReviewPublicationPreview(
    open ? input.admittedReview?.reviewId : undefined, input.admittedReview?.roundOrdinal, revision?.headSha,
    input.observation.locator.webUrl, selectedIds,
  );
  const verdict = supportedVerdicts.includes(requestedVerdict) ? requestedVerdict : 'comment';
  const summaryMissing = summaryBody === '';
  const verdictOptions = React.useMemo(() => ([
    { value: 'comment', label: text('plugins.bitbucket.ui.mutations.review.comment', 'Comment') },
    { value: 'approve', label: text('plugins.bitbucket.ui.mutations.review.approve', 'Approve') },
    { value: 'requestChanges', label: text('plugins.bitbucket.ui.mutations.review.requestChanges', 'Request changes') },
  ] as const).filter(option => supportedVerdicts.includes(option.value)), [supportedVerdicts, text]);
  const draftFindings = React.useMemo(
    () => proposals.map((proposal) => ({ id: proposal.id, title: reviewPublicationFindingTitle(proposal) })),
    [proposals],
  );
  const draftSelection = React.useMemo(
    () => ({ findings: draftFindings, selectedIds, setSelectedIds }),
    [draftFindings, selectedIds, setSelectedIds],
  );
  const walkthroughOffered = (walkthrough?.length ?? 0) > 0;
  const draftWalkthrough = React.useMemo(
    () => walkthroughOffered ? { included: includeWalkthrough, setIncluded: setIncludeWalkthrough } : null,
    [includeWalkthrough, walkthroughOffered],
  );
  const draft = useTriageReviewPublicationDraftV1({
    open,
    continuation: { title: text('plugins.triage.detailStory.showMore', 'Read more'),
      pending: status === 'loading', loadMore }, selection: draftSelection, walkthrough: draftWalkthrough, verdictOptions, setVerdict, setSummary,
  });

  const selected = React.useMemo(() => {
    if (selectedIds.length === 0) return [];
    const idSet = new Set(selectedIds);
    return proposals.filter((proposal) => idSet.has(proposal.id));
  }, [proposals, selectedIds]);
  const entries = React.useMemo(() => selected.map(buildReviewCommentPublicationEntryV1), [selected]);
  const selectedFindings = React.useMemo(
    () => input.admittedReview ? findings ?? [] : selected.flatMap(proposal =>
      proposal.finding ? [{ ...proposal.finding, happierCommentId: proposal.id }] : []),
    [findings, input.admittedReview, selected],
  );
  const target = React.useMemo(() => bitbucketReviewPublicationTarget(input, null), [input]);
  const blocked: ReviewPublicationBlockedCause | null = blockedReason ?? (revision === undefined ? 'revisionUnknown'
    : summaryMissing ? 'summaryMissing'
      : target === null ? 'planRejected' : null);
  const summaryPreview = React.useMemo(() => open && blocked === null && revision
    ? buildReviewPublicationSummaryV1({
      verdict: { kind: verdict, body: summaryBody }, headRevision: revision.headSha, findings: selectedFindings,
      reviewId: input.admittedReview?.reviewId, quality, range, walkthrough: includeWalkthrough ? walkthrough : undefined,
    }) : null, [open, blocked, revision, verdict, summaryBody, selectedFindings, input.admittedReview?.reviewId,
      quality, range, includeWalkthrough, walkthrough]);
  const single = React.useMemo(() => (target === null || revision === undefined || entries.length !== 1 ? null : {
    target,
    baseRevision: revision.baseSha,
    headRevision: revision.headSha,
    entries,
    verdict: null,
  } satisfies ReviewCommentPublicationPlanV1), [entries, revision, target]);
  const complete = (execution: PluginActionExecution<unknown>) => completeTriagePostMutationIfNeeded(
    completeMutation, execution, bitbucketReviewPublicationMayHaveChangedProviderStateV1,
  );

  if (!open) return <ReviewPublicationEntry forgeName="Bitbucket" proposalCount={proposals.length}
    selectedCount={selected.length} onPress={() => onOpenChange(true)} />;
  return (
    <ReviewPublicationSheet
      forgeName="Bitbucket"
      verdict={{ options: verdictOptions, value: verdict, onChange: draft.setVerdict }}
      summary={<Form.TextField label={text('plugins.bitbucket.ui.mutations.review.summary', 'Review summary')}
        value={summary} onChange={setSummary} />}
      proposals={proposals}
      selectedIds={selectedIds}
      onSelectedIdsChange={draft.setSelectedIds}
      walkthrough={walkthroughOffered && walkthrough ? {
        included: includeWalkthrough, onChange: draft.setWalkthroughIncluded, stopCount: walkthrough.length,
      } : null}
      preview={summaryPreview}
      inlineCommentCount={entries.length}
      blocked={blocked}
      onCancel={() => onOpenChange(false)}
      notices={<>
        {status === 'loading' ? <Text variant="micro" tone="neutral" valueKey="plugins.bitbucket.ui.mutations.review.loadingProposals" fallback="Reading linked review proposals…" /> : null}
        {status === 'failed' ? <Banner tone="danger" title="Review proposals are unavailable" titleKey="plugins.bitbucket.ui.mutations.review.proposalsUnavailable" /> : null}
        {loadMore === undefined || draft.loadMore === undefined ? null : (
          <Button title={text('plugins.triage.detailStory.showMore', 'Read more')}
            variant="secondary" busy={status === 'loading'} onPress={draft.loadMore} />
        )}
      </>}
      actions={<Stack gap="small">
        <Row gap="small">
          <Action.Control title={text('plugins.bitbucket.ui.mutations.review.submit', 'Submit review')}
            disabled={summaryPreview === null} action={SUBMIT_REVIEW_ACTION} controller={{
              prepare() {
                if (summaryPreview === null || target === null || revision === undefined) return null;
                const publicationPlan: ReviewCommentPublicationPlanV1 = {
                  target, baseRevision: revision.baseSha, headRevision: revision.headSha, entries,
                  verdict: { kind: verdict, body: serializeReviewPublicationSummaryForForgeV1(summaryPreview) },
                };
                setSubmitExecution({ status: 'pending' });
                return { input: { v: 1, instance, localRef, lastKnownLocator: input.observation.locator, publicationPlan } };
              },
              onSettled(execution) {
                const settled = projectPluginActionControlExecutionV1(execution, text);
                setSubmitExecution(settled);
                void complete(settled);
              },
            }} />
          <Action.Control title={text('plugins.bitbucket.ui.mutations.reviewComment.publish', 'Publish comment')}
            variant="secondary" disabled={single === null} action={CREATE_REVIEW_COMMENT_ACTION} controller={{
              prepare() {
                if (single === null) return null;
                setCreateExecution({ status: 'pending' });
                return { input: { v: 1, instance, localRef, lastKnownLocator: input.observation.locator, publicationPlan: single } };
              },
              onSettled(execution) {
                const settled = projectPluginActionControlExecutionV1(execution, text);
                setCreateExecution(settled);
                void complete(settled);
              },
            }} />
        </Row>
        <SettledMutationBanner settled={reviewPublicationBanner(submitExecution, text)} />
        <SettledMutationBanner settled={reviewPublicationBanner(createExecution, text)} />
      </Stack>}
    />
  );
}

/** Reply publication belongs to the Comments plane and selects only provider ids rendered there. */
export function BitbucketReviewCommentReplyControls({
  input,
  comments,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  comments: readonly BitbucketProjectedCommentRowV1[];
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const completeMutation = useTriagePostMutationCompletion();
  const { instance, localRef } = useTriageDetailRequest(input);
  const [replyExecution, setReplyExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const { proposals, status } = useReviewCommentProposalsForEntry({
    reviewId: input.admittedReview?.reviewId,
    linkedSessionIds: input.linkedSessions.map((linked) => linked.sessionId),
    entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
  });
  const eligibleComments = React.useMemo(
    () => comments.filter((comment) => !comment.deleted),
    [comments],
  );
  const [proposalId, setProposalId] = React.useState<string | null>(null);
  const [parentCommentId, setParentCommentId] = React.useState<string | null>(null);
  React.useEffect(() => {
    setProposalId((current) => proposals.some((proposal) => proposal.id === current)
      ? current
      : proposals[0]?.id ?? null);
  }, [proposals]);
  React.useEffect(() => {
    setParentCommentId((current) => eligibleComments.some((comment) => comment.id === current)
      ? current
      : eligibleComments[0]?.id ?? null);
  }, [eligibleComments]);
  const proposal = proposals.find((candidate) => candidate.id === proposalId);
  const entry = proposal === undefined ? null : buildReviewCommentPublicationEntryV1(proposal);
  const target = parentCommentId === null ? null : bitbucketReviewPublicationTarget(input, {
    kindId: 'review-comment',
    targetId: parentCommentId,
  });
  const plan: ReviewCommentPublicationPlanV1 | null = target === null || entry === null || parentCommentId === null
    ? null
    : {
      target,
      baseRevision: null,
      headRevision: null,
      entries: [entry],
      verdict: null,
    };
  if (eligibleComments.length === 0) return null;
  return (
    <Stack gap="small">
      <Text variant="label" valueKey="plugins.bitbucket.ui.mutations.review.replyTitle" fallback="Reply with a review proposal" />
      {status === 'failed' ? <Banner tone="danger" title="Review proposals are unavailable" titleKey="plugins.bitbucket.ui.mutations.review.proposalsUnavailable" /> : null}
      {proposals.length > 0 ? (
        <Form.Select
          label={text('plugins.bitbucket.ui.mutations.review.replyProposal', 'Reply proposal')}
          options={proposals.map((candidate) => ({ value: candidate.id, label: candidate.body }))}
          {...(proposalId === null ? {} : { value: proposalId })}
          onChange={(value) => { if (typeof value === 'string') setProposalId(value); }}
        />
      ) : null}
      <Form.Select
        label={text('plugins.bitbucket.ui.mutations.review.replyComment', 'Comment to reply to')}
        options={eligibleComments.map((comment) => ({
          value: comment.id,
          label: `${comment.author ?? text('plugins.bitbucket.ui.someone', 'Someone')}: ${comment.body}`,
        }))}
        {...(parentCommentId === null ? {} : { value: parentCommentId })}
        onChange={(value) => { if (typeof value === 'string') setParentCommentId(value); }}
      />
      <Action.Control
        title={text('plugins.bitbucket.ui.mutations.reviewReply.publish', 'Post reply')}
        variant="secondary"
        disabled={plan === null}
        action={REPLY_REVIEW_COMMENT_ACTION}
        controller={{
          prepare() {
            if (plan === null || parentCommentId === null) return null;
            setReplyExecution({ status: 'pending' });
            return { input: { v: 1, instance, localRef, lastKnownLocator: input.observation.locator, parentCommentId, publicationPlan: plan } };
          },
          onSettled(execution) {
            const settled = projectPluginActionControlExecutionV1(execution, text);
            setReplyExecution(settled);
            void completeTriagePostMutationIfNeeded(completeMutation, settled, bitbucketReviewPublicationMayHaveChangedProviderStateV1);
          },
        }}
      />
      <SettledMutationBanner settled={reviewPublicationBanner(replyExecution, text)} />
    </Stack>
  );
}

/**
 * The Bitbucket write controls for one mounted pull request.
 *
 * They exist only while the entry is open, because merge and decline are the transitions of an
 * open pull request and Bitbucket refuses both on any other state. An entry that is already
 * merged, declined or superseded is not offered a control that could only be refused.
 */
export function BitbucketMutationControls({
  input,
  overview,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  overview: BitbucketDetailOverviewV1;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const completeMutation = useTriagePostMutationCompletion();
  const { instance, localRef } = useTriageDetailRequest(input);
  const [mergeExecution, setMergeExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const [declineExecution, setDeclineExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const [publishing, setPublishing] = React.useState(false);
  const [strategy, setStrategy] = React.useState<BitbucketMergeStrategyV1 | null>(null);
  const [closeSourceBranch, setCloseSourceBranch] = React.useState(false);
  const [message, setMessage] = React.useState('');

  const observedHeadCommit = input.observation.nativeRevision;
  const trimmedMessage = message.trim();
  const mergeable = strategy !== null && observedHeadCommit !== undefined;
  const mergeMessage = useTriageMergeMessageDraftV1(observedHeadCommit);
  const canStrip = strategy !== null && bitbucketMergeControlsMessageV1(strategy, trimmedMessage);

  const runMerge: PluginUiActionControlController = {
    prepare() {
      if (strategy === null || observedHeadCommit === undefined) return null;
      setMergeExecution({ status: 'pending' });
      return { input: { v: 1, instance, localRef, lastKnownLocator: input.observation.locator, observedHeadCommit,
        closeSourceBranch, mergeStrategy: strategy, ...(trimmedMessage === '' ? {} : { message: trimmedMessage }),
        ...(canStrip ? { stripAgentCoAuthorTrailers: mergeMessage.strip } : {}) } };
    },
    onSettled(execution) {
      const settled = projectPluginActionControlExecutionV1(execution, text);
      setMergeExecution(settled);
      void completeTriagePostMutationIfNeeded(completeMutation, settled, bitbucketEntryWriteMayHaveChangedProviderStateV1);
    },
  };
  const runDecline: PluginUiActionControlController = {
    prepare() {
      setDeclineExecution({ status: 'pending' });
      return { input: { v: 1, instance, localRef, lastKnownLocator: input.observation.locator } };
    },
    onSettled(execution) {
      const settled = projectPluginActionControlExecutionV1(execution, text);
      setDeclineExecution(settled);
      void completeTriagePostMutationIfNeeded(completeMutation, settled, bitbucketEntryWriteMayHaveChangedProviderStateV1);
    },
  };

  const affordances = projectBitbucketPullRequestAffordancesV1(
    overview.state.presentation === 'active' ? 'OPEN' : null,
  );
  if (!affordances.merge && !affordances.decline) return null;

  const mergeSettled = projectSettledMutation('merge', mergeExecution, text);
  const declineSettled = projectSettledMutation('decline', declineExecution, text);

  return (
    <Stack gap="large">
      {publishing ? null : <>
        <Divider />
        <Text variant="label" valueKey="plugins.bitbucket.ui.mutations.title" fallback="Pull request actions" />
      </>}
      <BitbucketReviewPublicationControls input={input} open={publishing} onOpenChange={setPublishing} />
      {publishing ? null : <Divider />}
      {publishing || !affordances.merge ? null : <Stack gap="small">
        <Form.Select
          label={text('plugins.bitbucket.ui.mutations.merge.strategy', 'Merge strategy')}
          options={[
            {
              value: 'merge_commit',
              label: text('plugins.bitbucket.ui.mutations.merge.strategy.mergeCommit', 'Merge commit'),
            },
            {
              value: 'squash',
              label: text('plugins.bitbucket.ui.mutations.merge.strategy.squash', 'Squash'),
            },
            {
              value: 'fast_forward',
              label: text('plugins.bitbucket.ui.mutations.merge.strategy.fastForward', 'Fast-forward'),
            },
          ]}
          {...(strategy === null ? {} : { value: strategy })}
          onChange={(next) => {
            // Only Bitbucket's own three strategies are selectable, so anything else selects
            // nothing rather than becoming a strategy by assertion.
            if (next === 'merge_commit' || next === 'squash' || next === 'fast_forward') {
              setStrategy(next);
            }
          }}
        />
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.bitbucket.ui.mutations.merge.strategyRequired"
          fallback="Choose a merge strategy. Bitbucket writes it into this repository's history permanently."
        />
        <Form.Toggle
          label={text(
            'plugins.bitbucket.ui.mutations.merge.closeSourceBranch',
            'Delete the source branch after merging',
          )}
          value={closeSourceBranch}
          onChange={setCloseSourceBranch}
        />
        <Form.TextField
          label={text('plugins.bitbucket.ui.mutations.merge.message', 'Merge commit message')}
          labelKey="plugins.bitbucket.ui.mutations.merge.message"
          placeholder={text(
            'plugins.bitbucket.ui.mutations.merge.messagePlaceholder',
            "Leave empty to keep Bitbucket's own message",
          )}
          placeholderKey="plugins.bitbucket.ui.mutations.merge.messagePlaceholder"
          multiline
          value={message}
          onChange={setMessage}
        />
        {canStrip ? <Form.Toggle {...mergeMessage.choice(mergeExecution.status === 'pending')} /> : null}
        {observedHeadCommit !== undefined ? null : (
          <Text
            variant="micro"
            tone="warning"
            valueKey="plugins.bitbucket.ui.mutations.merge.headUnavailable"
            fallback="Bitbucket did not report the source commit of this pull request, so it cannot be merged from here."
          />
        )}
        <Row gap="small">
          <Action.Control
            title={text('plugins.bitbucket.ui.mutations.merge.button', 'Merge')}
            titleKey="plugins.bitbucket.ui.mutations.merge.button"
            variant="primary"
            disabled={!mergeable}
            action={MERGE_ACTION}
            controller={runMerge}
          />
        </Row>
        <SettledMutationBanner settled={mergeSettled} />
      </Stack>}
      {publishing || !affordances.decline ? null : <Stack gap="small">
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.bitbucket.ui.mutations.decline.description"
          fallback="Bitbucket cannot reopen a declined pull request."
        />
        <Row gap="small">
          <Action.Control
            title={text('plugins.bitbucket.ui.mutations.decline.button', 'Decline')}
            titleKey="plugins.bitbucket.ui.mutations.decline.button"
            variant="secondary"
            action={DECLINE_ACTION}
            controller={runDecline}
          />
        </Row>
        <SettledMutationBanner settled={declineSettled} />
      </Stack>}
    </Stack>
  );
}

/* --------------------------------------------------------- comment resolution */

/**
 * What one resolve or reopen settled into.
 *
 * It reads a different published vocabulary from merge and decline, because what changed is the
 * comment rather than the entry — but the execution envelope in front of it is the same one, read
 * from the same owner.
 */
function projectSettledCommentResolution(
  operation: 'resolve' | 'reopen',
  execution: PluginActionExecution<unknown>,
  text: PluginTranslate,
): SettledMutationV1 | null {
  const envelope = projectExecutionEnvelope(execution, text);
  if (!isPublishedResult(envelope)) return envelope;

  const parsed = BitbucketCommentResolutionResultV1Schema.safeParse(envelope.published);
  if (!parsed.success) return unreadableResult(text);
  const result = parsed.data;
  switch (result.kind) {
    case 'applied':
      return {
        tone: 'secondary',
        title: operation === 'resolve'
          ? text(
            'plugins.bitbucket.ui.mutations.comment.resolved',
            'Resolved. Bitbucket confirmed this thread is resolved.',
          )
          : text(
            'plugins.bitbucket.ui.mutations.comment.reopened',
            'Reopened. Bitbucket confirmed this thread is open again.',
          ),
      };
    case 'refused':
      return {
        tone: 'neutral',
        title: text(
          'plugins.bitbucket.ui.mutations.comment.alreadyInResolution',
          'Nothing was written: this thread already reads that way.',
        ),
      };
    case 'rejected':
      // Bitbucket accepted the write and the comment does not show it — including a deployment
      // that reports no resolution at all, which cannot prove the effect either way.
      return {
        tone: 'danger',
        title: text(
          'plugins.bitbucket.ui.mutations.comment.unconfirmed',
          'Bitbucket accepted this but the comment does not show it. Re-read the comments.',
        ),
      };
    case 'unchanged':
      return {
        tone: 'warning',
        title: text(
          'plugins.bitbucket.ui.mutations.comment.unchanged',
          'Bitbucket did not apply this thread change.',
        ),
      };
    case 'uncertain':
      return {
        tone: 'warning',
        title: text(
          'plugins.bitbucket.ui.mutations.comment.uncertain',
          'Bitbucket may have changed this thread. Reload it before trying again.',
        ),
        ...(result.failure === undefined ? {} : {
          detail: failureDescription(result.failure, '', text),
        }),
      };
    case 'unavailable': {
      const title = text(
        'plugins.bitbucket.ui.mutations.unavailable',
        'Bitbucket could not complete this write.',
      );
      return { tone: 'danger', title, detail: failureDescription(result.failure, title, text) };
    }
  }
}

/**
 * The resolve and reopen controls for exactly one comment.
 *
 * Which control exists follows what the comment currently reads, and the tri-state is honoured
 * rather than collapsed: a `resolved` thread is offered Reopen, an `unresolved` one Resolve, and a
 * thread whose deployment reported NO resolution is offered both — because this build does not
 * know which one applies, and guessing on the reader's behalf is the failure the tri-state exists
 * to prevent.
 *
 * There is no pull-request state condition. Merge and decline are transitions of an open pull
 * request; resolving a review thread is not, and people resolve stale threads on merged and
 * declined pull requests all the time.
 */
export function BitbucketCommentResolutionControls({
  input,
  comment,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  comment: BitbucketProjectedCommentRowV1;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const completeMutation = useTriagePostMutationCompletion();
  const { instance, localRef } = useTriageDetailRequest(input);
  const [resolveExecution, setResolveExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const [reopenExecution, setReopenExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });

  const runResolve: PluginUiActionControlController = {
    prepare() {
      setResolveExecution({ status: 'pending' });
      return { input: { v: 1, instance, localRef, lastKnownLocator: input.observation.locator, commentId: comment.id } };
    },
    onSettled(execution) {
      const settled = projectPluginActionControlExecutionV1(execution, text);
      setResolveExecution(settled);
      void completeTriagePostMutationIfNeeded(completeMutation, settled, bitbucketCommentWriteMayHaveChangedProviderStateV1);
    },
  };
  const runReopen: PluginUiActionControlController = {
    prepare() {
      setReopenExecution({ status: 'pending' });
      return { input: { v: 1, instance, localRef, lastKnownLocator: input.observation.locator, commentId: comment.id } };
    },
    onSettled(execution) {
      const settled = projectPluginActionControlExecutionV1(execution, text);
      setReopenExecution(settled);
      void completeTriagePostMutationIfNeeded(completeMutation, settled, bitbucketCommentWriteMayHaveChangedProviderStateV1);
    },
  };

  // A deleted comment has no thread left to resolve, and Bitbucket keeps the row only as a
  // tombstone. Offering a write against it would be offering something that can only fail.
  if (comment.deleted) return null;

  const offersResolve = comment.resolution !== 'resolved';
  const offersReopen = comment.resolution !== 'unresolved';

  return (
    <Stack gap="small">
      {comment.resolution !== 'unknown' ? null : (
        <Text
          variant="micro"
          tone="neutral"
          valueKey="plugins.bitbucket.ui.mutations.comment.resolutionUnknown"
          fallback="Bitbucket did not report whether this thread is resolved."
        />
      )}
      <Row gap="small">
        {!offersResolve ? null : (
          <Action.Control
            title={text('plugins.bitbucket.ui.mutations.comment.resolve', 'Resolve')}
            variant="secondary"
            action={RESOLVE_COMMENT_ACTION}
            controller={runResolve}
          />
        )}
        {!offersReopen ? null : (
          <Action.Control
            title={text('plugins.bitbucket.ui.mutations.comment.reopen', 'Reopen')}
            variant="secondary"
            action={UNRESOLVE_COMMENT_ACTION}
            controller={runReopen}
          />
        )}
      </Row>
      <SettledMutationBanner settled={projectSettledCommentResolution('resolve', resolveExecution, text)} />
      <SettledMutationBanner settled={projectSettledCommentResolution('reopen', reopenExecution, text)} />
    </Stack>
  );
}
