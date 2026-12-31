import * as React from 'react';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { PluginUiActionFailureV1 } from '@happier-dev/plugin-sdk/ui';
import {
  presentReviewRoundQualityV1,
  readReviewFindingDecisionV1,
  readReviewFindingRevisedBodyV1,
  type ReviewCommentV1,
  type ReviewFinding,
} from '@happier-dev/plugin-sdk/reviews';
import { useHappierReviewPublicationEvidence, useLivePluginResourceProjection, type PluginUiResourceProjection, type PluginUiResourceProjectionSnapshot } from '../hostApi/index.js';
import { usePluginHostApi } from '../hostApi/context.js';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { reviewDetailProjection, reviewDetailResourceReference } from '../hostApi/reviewDetailProjection.js';
import { HappierReviewSummary, projectHappierReviewGlance } from '../presentation/work/ReviewSummary.js';
import { HappierPageSheet } from '../presentation/layout/PageSection.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { resolveHappierWorkTheme } from '../presentation/work/workTheme.js';
import { HappierReviewFinding, HappierReviewFindingBody, formatHappierReviewFindingLocation } from './ReviewFinding.js';
import { formatHappierReviewRange, HappierReviewNewCommits } from './ReviewNewCommits.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { Stack } from './Layout.js';
import { Button } from './Button.js';
import { ErrorState, LoadingState } from './State.js';
import { ActionFailureState } from './ActionFailure.js';
import { Markdown } from './Content.js';
import { Text } from './Text.js';
import { Timeline } from './Timeline.js';

/** The admitted host projects roots using the native finding owner, retaining its finite cursor. */
export type HappierReviewFindingWindow = Readonly<{
  status: 'idle' | 'loading' | 'loaded' | 'failed';
  comments: readonly ReviewCommentV1[];
  pending: Readonly<Record<string, NonNullable<ReviewCommentV1['reviewTriageStatus']>>>;
  cursor: string | null;
  rows: readonly Readonly<{ rowId: string; finding: ReviewFinding; comment: ReviewCommentV1 }>[];
  unavailableFindings: readonly ReviewCommentV1[];
  /**
   * The window owner's typed failure, unchanged. Beside retained rows it is a refresh that failed; with no rows the
   * owner withdrew them. A successful read clears it.
   */
  failure?: PluginUiActionFailureV1;
}>;
export type HappierReviewSummaryHandle = Readonly<{ refresh: () => Promise<void> }>;
export type HappierReviewSummaryHostProps = Readonly<{
  reviewId: string;
  task?: TaskResourceAddressV1;
  /**
   * The Review is the page's own subject (Triage's Review entry), not a section of another page (a pull request):
   * while the Review needs the reader (a requested verdict or a finding to decide), Open review is the page's one
   * primary (Reviews: implementing leads only once every finding is decided).
   */
  leadsPage?: boolean;
  pullRequest?: Readonly<{
    roundOrdinal: number;
    observedHead?: string;
    /** The page's way to publish this Review; shown once it finished and while it is about the observed head. */
    publish?: Readonly<{ title: string; onPress: () => void;
      /** Findings the page can still post, from its own read; `more` when that read has pages left. Left out until it is known. */
      unposted?: Readonly<{ count: number; more: boolean }> }>;
  }>;
}>;

const utf8Decoder = new TextDecoder();

function jsonProjection<T>(): PluginUiResourceProjection<T> {
  return { decode(content, previous) {
    // The host Resource is the admitted, typed producer; no provider-owned reader parses comments.
    const next = JSON.parse(utf8Decoder.decode(content.bytes)) as T;
    return previous && pluginJsonValuesEqual(previous, next) ? previous : next;
  } };
}
const findingsProjection = jsonProjection<HappierReviewFindingWindow>();
const select = <T,>(snapshot: PluginUiResourceProjectionSnapshot<T>) => snapshot;
const actorName = (actor: ReviewCommentV1['author']) => actor.kind === 'user' ? actor.userId
  : actor.kind === 'plugin' ? actor.pluginId : actor.kind === 'workflow' ? actor.runId : actor.agentId;

/** An admitted Review's shared summary and disclosure. Writes stay in the existing native Review. */
export const HappierReviewSummaryHost = React.forwardRef<HappierReviewSummaryHandle, HappierReviewSummaryHostProps>(
function HappierReviewSummaryHost({ reviewId, leadsPage, pullRequest, task }, ref) {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const presentationHost = useOptionalPluginUiPresentationHost();
  const { palette } = resolveHappierWorkTheme(usePluginTheme());
  const roundOrdinal = pullRequest?.roundOrdinal;
  const detailResource = useLivePluginResourceProjection(
    reviewDetailResourceReference(reviewId, roundOrdinal, false), reviewDetailProjection, select,
  );
  const publication = useHappierReviewPublicationEvidence(
    reviewId, roundOrdinal, pullRequest?.observedHead, { includeWalkthrough: false },
  );
  const reviewedAt = publication.reviewedHead;
  // Where the host draws the Review page's own findings (decide, answer, page: FINALISE B3), that owner reads them; the
  // summary keeps only its verdict and skips its own read-only rows and their read.
  const hostDrawsFindings = presentationHost?.renderReviewRoundFindings !== undefined;
  const findingResource = useLivePluginResourceProjection({ hostRead: 'reviews.comments.list', input: { reviewId } }, findingsProjection, select,
    { enabled: !hostDrawsFindings });
  const detail = detailResource.value;
  const findings = findingResource.value;
  const visibleDetail = detail.freshness === 'fresh' ? detail.value : undefined;
  const window = findings.freshness === 'fresh' ? findings.value : undefined;
  const [opened, setOpened] = React.useState<string | null>(null);
  // One refresh for both reads: the page's refresh and this card's own Retry.
  const refresh = React.useCallback(async () => {
    await Promise.all([detailResource.refresh(), findingResource.refresh()]);
  }, [detailResource.refresh, findingResource.refresh]);
  React.useImperativeHandle(ref, () => ({ refresh }), [refresh]);
  const reviewGlance = projectHappierReviewGlance(undefined, visibleDetail ? { ...visibleDetail.review, needsYou: visibleDetail.human.needsYou } : null, {
    requestedFromYou: text('happier.plugin-ui.review.glance.requestedFromYou', 'Review requested from you'),
    waitingForRequiredPerson: text('happier.plugin-ui.review.glance.waitingForRequiredPerson', 'Waiting for a required reviewer'),
    running: text('happier.plugin-ui.review.glance.running', 'Reviewing…'),
    failed: text('happier.plugin-ui.review.glance.failed', 'The review couldn’t finish'),
    stopped: text('happier.plugin-ui.review.glance.stopped', 'Stopped before it finished'),
    noFindings: text('happier.plugin-ui.review.glance.noFindings', 'Nothing to fix'),
    partialNoFindings: text('happier.plugin-ui.review.glance.partialNoFindings', 'Didn’t finish · no findings yet'),
    allDecided: text('happier.plugin-ui.review.glance.allDecided', 'Every finding is decided'),
    toDecide: count => text(`happier.plugin-ui.review.glance.toDecide.${count === 1 ? 'one' : 'other'}`,
      count === 1 ? '1 finding to decide' : '{count} findings to decide', { count }),
    findingsCount: count => text(`happier.plugin-ui.review.glance.findingsCount.${count === 1 ? 'one' : 'other'}`,
      count === 1 ? '1 finding' : '{count} findings', { count }),
  });
  // The verdict stays the Review's own (lab pr-moved: "3 pending · 1 blocker"); whether it still describes the pull
  // request is the head's quiet word on the right, from the one current/moved/unknown decision (PRHEAD).
  const range = roundOrdinal === undefined ? visibleDetail?.roundRange : publication.range;
  const displayedRange = range ? formatHappierReviewRange(range.baseOid, range.headOid) : null;
  const roundStatus = roundOrdinal === undefined || !visibleDetail ? null
    : publication.status === 'moved' ? text('happier.plugin-ui.review.status.moved', 'For an older commit')
      : publication.status === 'unknown' ? text('happier.plugin-ui.review.status.headUnknown', 'Reviewed commit unknown')
        : publication.roundOrdinal !== visibleDetail.review.currentRoundOrdinal
          ? text('happier.plugin-ui.review.glance.round', 'Review round {round}', { round: publication.roundOrdinal })
          : displayedRange && text('happier.plugin-ui.review.status.range', 'New commits · {range}', { range: displayedRange });
  const glance = reviewGlance;
  const quality = presentReviewRoundQualityV1(roundOrdinal === undefined
    ? (detail.freshness === 'fresh' ? detail.value?.roundQuality ?? null : null)
    : publication.quality ?? null);
  // One quality line per card: where the host draws the findings, its quality line (with each reviewer's reason, for
  // the decider's round) is the card's; the glance then carries no quality facts.
  const qualityGlance = glance && quality && !hostDrawsFindings ? { ...glance, facts: [...glance.facts,
    displayedRange
      ? text('happier.plugin-ui.review.glance.rangeQuality', 'Range quality {score}/5 · {range}', { score: quality.displayScore, range: displayedRange })
      : text('happier.plugin-ui.review.glance.quality', 'Quality {score}/5', { score: quality.displayScore }),
    text('happier.plugin-ui.review.glance.reviewerScores', 'Reviewer scores: {scores}',
      { scores: quality.reviewers.map(({ displayName, score }) => displayName ? `${displayName} ${score}` : `${score}`).join(', ') }),
  ] } : glance;
  const reviewState = visibleDetail?.review.state;
  const publish = publication.status === 'current' && (reviewState === 'completed' || reviewState === 'partial')
    ? pullRequest?.publish : undefined;
  const unposted = publish?.unposted;
  const cardGlance = qualityGlance && unposted && unposted.count > 0 ? { ...qualityGlance, facts: [...qualityGlance.facts,
    text('happier.plugin-ui.review.glance.notPosted', '{count} not posted', { count: unposted.more ? `${unposted.count}+` : unposted.count }),
  ] } : qualityGlance;
  const decisionWord = (decision: ReturnType<typeof readReviewFindingDecisionV1>) => {
    switch (decision) {
      case 'accept': return text('happier.plugin-ui.review.decision.accept', 'Fix it');
      case 'reject': return text('happier.plugin-ui.review.decision.reject', 'Leave it');
      case 'defer': return text('happier.plugin-ui.review.decision.defer', 'Later');
      default: return text('happier.plugin-ui.review.decision.undecided', 'Undecided');
    }
  };
  const severityWord = (severity: ReviewFinding['severity']) => text(`happier.plugin-ui.review.severity.${severity}`,
    severity.charAt(0).toUpperCase() + severity.slice(1));
  const unavailable = text('happier.plugin-ui.review.unavailable', 'This review didn’t open');
  const openReview = async () => {
    try { await host.openResource({ kind: 'artifact', artifactId: reviewId, ...(task === undefined ? {} : { task }) }); }
    catch { await host.notify(text('happier.plugin-ui.action.error.failed', 'The action failed.'), { severity: 'error' }); }
  };
  const retry = () => { void refresh(); };
  // The findings owner's settled failure and Retry survive while the current verdict and rows are being read.
  const failure = findings.value?.failure;
  const findingsFailed = Boolean(findings.error || findings.value?.status === 'failed');
  const showSummary = cardGlance !== null && (!findingsFailed || Boolean(window?.rows.length));
  const showFailure = Boolean(detail.error || findingsFailed || window?.unavailableFindings.length);
  const row = window?.rows.find(value => value.rowId === opened);
  const findingsOrdinal = publication.roundOrdinal;
  const observedHead = pullRequest?.observedHead;
  const showNewRoundOffer = detail.freshness === 'fresh' && publication.status !== 'current';
  // The card's buttons stand under the findings, so they wait for them: a button drawn first slides away from a press.
  const [settledReviewId, setSettledReviewId] = React.useState<string | null>(null);
  const onSettled = React.useCallback(() => setSettledReviewId(reviewId), [reviewId]);
  // Stable across the card's own renders, so the summary's memo holds while nothing the findings depend on changed.
  const hostFindings = React.useMemo(() => presentationHost?.renderReviewRoundFindings?.({ reviewId, onSettled,
    ...(findingsOrdinal === undefined ? {} : { roundOrdinal: findingsOrdinal }),
    ...(observedHead && showNewRoundOffer ? { observedHead, renderNewRoundOffer: offer => (
      <HappierReviewNewCommits key={`${reviewId}:${observedHead}`} {...offer} observedHead={observedHead} />
    ) } : {}),
  }),
    [presentationHost, reviewId, findingsOrdinal, showNewRoundOffer, observedHead, onSettled]);
  const decision = row ? readReviewFindingDecisionV1(row.comment.reviewTriageStatus, row.comment.state, window?.pending[row.rowId]) : null;
  return <HappierPageSheet colors={palette} rowDividers={false}>
    <Stack gap="small" style={{ paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
      paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx }}>
      {showSummary ? <>
        <HappierReviewSummary heading={text('happier.plugin-ui.review.heading', 'Review')} subject={null}
          revision={reviewedAt ? { label: text('happier.plugin-ui.review.at', 'at'),
            value: /^[0-9a-f]{40,64}$/i.test(reviewedAt) ? reviewedAt.slice(0, 7) : reviewedAt } : null}
          status={roundStatus === null ? null : { label: roundStatus, tone: 'quiet' }}
          glance={cardGlance} findings={hostFindings} rows={hostFindings ? [] : (window?.rows ?? []).map(value => {
            // Where it is, as the Review page's rows say it. The author here is only an id, never shown as a name.
            const location = formatHappierReviewFindingLocation(value.finding);
            return { rowId: value.rowId, severity: value.finding.severity, severityLabel: severityWord(value.finding.severity),
              ...(location === null ? {} : { location }), title: value.finding.title, reviewer: null, accessibilityLabel: value.finding.title };
          })}
          onOpenRow={id => setOpened(current => current === id ? null : id)} reviewers=""
          more={!hostFindings && window?.cursor ? <Button title={text('happier.plugin-ui.review.more', 'More findings · Open review')}
            variant="plain" size="small" onPress={openReview} /> : undefined}
          actions={hostFindings && settledReviewId !== reviewId ? null : <>
            {publish ? <Button title={publish.title} size="small" variant="plain" onPress={publish.onPress} /> : null}
            <Button title={text('happier.plugin-ui.review.open', 'Open review')} size="small" onPress={openReview}
            // The Review owner's needsYou: a requested verdict or a finding still to decide (Triage's header reads the same).
            variant={leadsPage === true && visibleDetail?.human.needsYou.needsYou === true ? 'primary' : 'secondary'} />
          </>} />
        {!hostFindings && row && decision ? <HappierReviewFinding rowId={row.rowId} finding={row.finding}
          accessibilityLabel={row.finding.title}
          severityLabel={severityWord(row.finding.severity)} location={formatHappierReviewFindingLocation(row.finding)}
          decision={{ value: decision, label: decisionWord(decision) }} decisionEditable={false}
          expanded onToggleExpanded={() => setOpened(null)}>
          <HappierReviewFindingBody rowId={row.rowId} finding={row.finding}
            extensions={row.finding.extensions ? presentationHost?.renderReviewFindingExtensions?.({
              reviewId, commentId: row.rowId, extensions: row.finding.extensions,
            }) : undefined}
            currentBodyMarkdown={readReviewFindingRevisedBodyV1(row.comment)}
            labels={{ where: text('happier.plugin-ui.review.where', 'Where'),
              suggestedFix: text('happier.plugin-ui.review.suggestedFix', 'Suggested fix'),
              verification: text('happier.plugin-ui.review.verification', 'How it was verified'),
              conversation: text('happier.plugin-ui.review.conversation', 'Conversation') }}
            conversation={<Stack gap="small">
              <Timeline inline items={row.comment.transitions} keyForItem={event => event.transitionId}
                renderItem={event => ({ glyph: null, heading: actorName(event.transitionedBy),
                  body: <Text value={event.reason ?? decisionWord(readReviewFindingDecisionV1(event.reviewTriageStatus, event.toState))} /> })} />
              <Timeline inline items={row.comment.edits} keyForItem={event => event.editId}
                renderItem={event => ({ glyph: null, heading: actorName(event.editedBy),
                  body: <Text value={text('happier.plugin-ui.review.edited', 'Edited the finding')} /> })} />
              {window?.comments.filter(comment => comment.parentCommentId && comment.threadId === row.comment.threadId).map(comment =>
                <Stack key={comment.id} gap="small"><Text value={actorName(comment.author)} tone="secondary" />
                  {typeof comment.body === 'string' ? <Markdown value={comment.body} /> : null}</Stack>)}
            </Stack>} />
        </HappierReviewFinding> : null}
        {!hostDrawsFindings && !window && !findingsFailed ? <LoadingState /> : null}
      </> : showFailure ? null : <LoadingState />}
      {showFailure && (failure
        ? <ActionFailureState failure={failure} layout="centered" onRetry={retry} />
        : <ErrorState title={unavailable} onRetry={retry} />)}
    </Stack>
  </HappierPageSheet>;
});
