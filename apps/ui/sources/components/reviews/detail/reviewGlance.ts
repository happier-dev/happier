import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewNeedsYouV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { projectHappierReviewGlance } from '@happier-dev/plugin-ui/components';
import { presentSessionStartupFailureCause } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { t } from '@/text';
import { reviewStateLabel } from '../list/reviewStateLabel';
import { REVIEW_CREW_WORDS, reviewRoundCrew, type ReviewRoundCrew } from '../reviewRoundReviewers';
import { countBlockedTryIt } from '../tryIt/tryItReport';
import type { ReviewDetailGlance } from './ReviewDetailView';
import type { RequiredPeopleWaiting } from './reviewRequiredPeople';

/**
 * The Review page's one facts line (lab 10-4 "Verified 3 of 3 by the double-check"): what the checks found, each said
 * only when its owner recorded it. Nothing known leaves the line to the round's own summary.
 */
export function reviewHeadFacts(known: Readonly<{ doubleCheck: Readonly<{ verified: number; total: number }> | null;
  /** `reviewFindingChecksFact` of the opened round. */
  checks?: string | null;
  /** `tryItFact` of the opened round. */
  appCheck: string | null }>): readonly string[] {
  const { doubleCheck, appCheck, checks } = known;
  return [
    ...(doubleCheck ? [t('reviewWalkthrough.detail.doubleCheckVerified', doubleCheck)] : []),
    ...(checks ? [checks] : []),
    ...(appCheck ? [appCheck] : []),
  ];
}

export type ReviewRoundCounts = Readonly<{ total: number; needsDecision: number; blockersToDecide: number }>;

/**
 * The verdict sentence from the Review owner's counts; running, failed and stopped rounds say so instead. On the Review page
 * (`countsOnChips`) the finding counts live on the filter chips, so the facts line carries only the round's own summary.
 * Fixed findings close the sentence ("2 findings to decide · 1 fixed", lab `detail-fixed`).
 */
export function projectReviewGlance(round: ReviewArtifactV1['rounds'][number] | undefined, review: ReviewListItemV1 | null,
  options?: Readonly<{ /** Who works on the round, for a host that names the Review without its round. */ crew?: ReviewRoundCrew; countsOnChips?: boolean;
    /** The Review page speaks about its opened round alone, and gives that round's own counts; null while it can't know
     *  them all, when the sentence says no number. Undecided blockers come first (lab 10-4 "2 blockers found"). */
    roundCounts?: ReviewRoundCounts | null;
    /** The opened QA tab shares its count with this headline. */
    checksBlocked?: number;
    /** `reviewHeadFacts`: when there are any, they stand in the place of the round's own summary. */
    headFacts?: readonly string[];
    /** `countOpenReviewFindings`: findings marked fixed that the round found again. */
    foundAgainCount?: number;
    fixedCount?: number; needsYou?: ReviewNeedsYouV1;
    /** `presentRequiredPeopleWaiting`: whose answer is still missing. */
    waitingFor?: RequiredPeopleWaiting | null; workflowFailureCode?: string | null;
    /** The failed round's one recorded cause in words, from its reviewers' settled reasons: the verdict's one fact. */
    failureReason?: string | null; workflowTranscript?: boolean;
    /** A running round's reviewers so far, from the opened round's runs ("1 of 2 reviewers done"). */
    reviewersDone?: Readonly<{ done: number; total: number }>;
    /** Where the running reviewers' own tools are (`reviewerProgressFacts`), where no reviewer row beside the verdict says it. */
    progress?: readonly string[];
    /** What a running round's reviewer waits for a person to do; it leads, because nothing else moves until then. */
    waiting?: string | null }>): ReviewDetailGlance | null {
  const progress = options?.reviewersDone && options.reviewersDone.total > 1 ? options.reviewersDone : null;
  if (round?.state === 'running' && options?.waiting) return { sentence: options.waiting, tone: 'attention', facts: [] };
  const crew = options?.crew ?? (round ? reviewRoundCrew(round) : 'reviewers');
  const roundCounts = options?.roundCounts;
  const counts = roundCounts ?? review?.counts;
  const toDecide = (count: number) => roundCounts === null ? t('reviewWalkthrough.detail.glanceSomeToDecide')
    : roundCounts?.blockersToDecide ? t('reviewWalkthrough.detail.glanceBlockersFound', { count: roundCounts.blockersToDecide })
      : t('reviewWalkthrough.detail.glanceToDecide', { count });
  // A check nobody could do found nothing because it never ran: that is not "Nothing to fix".
  const blocked = options?.checksBlocked ?? countBlockedTryIt(round?.reviewerOutcomes ?? []);
  const checksBlocked = blocked > 0 ? t('reviewWalkthrough.detail.glanceChecksBlocked', { count: blocked }) : null;
  const noFindings = checksBlocked ?? t('reviewWalkthrough.detail.glanceNoFindings');
  const partialNoFindings = checksBlocked ?? t('reviewWalkthrough.detail.glancePartialNoFindings');
  // The Review's findings may all be decided in other rounds, so an unread round only says how it ended.
  const allDecided = roundCounts === null && round ? reviewStateLabel(round.state) : t('reviewWalkthrough.detail.glanceAllDecided');
  // The page's People row says whose answer is missing, and Submit review asks its reader; its sentence says where the
  // findings stand (lab story 10). Elsewhere, and in a round only people review, the sentence says it.
  const standing = roundCounts === undefined || !counts || !round || round.state === 'running' || round.reviewerIds.length === 0
    ? null
    : counts.needsDecision > 0 ? toDecide(counts.needsDecision)
      : counts.total > 0 ? allDecided : round.state === 'partial' ? partialNoFindings : noFindings;
  const waitingLabel = options?.waitingFor?.label ?? t('reviewWalkthrough.detail.glanceWaitingForRequired');
  const said = projectHappierReviewGlance(round, review ? { ...review, needsYou: options?.needsYou,
    ...(roundCounts === undefined || !round || !counts ? {} : { state: round.state, counts }) } : null, {
    running: progress ? t(REVIEW_CREW_WORDS.runningProgress[crew], progress) : t(REVIEW_CREW_WORDS.running[crew]),
    // The sentence says what happened to the review; its one cause follows on the facts line (J5 N2, lab detail-failed).
    // The run's bare code can't say whose sign-in or model it was, so a reviewer's own recorded cause leads it.
    failed: options?.failureReason ? t('reviewWalkthrough.detail.glanceFailed') : presentSessionStartupFailureCause(options?.workflowFailureCode) ?? (
      options?.workflowTranscript && review
        ? t('reviewWalkthrough.detail.findingsCount', { count: review.counts.total })
        : t('reviewWalkthrough.detail.glanceFailed')
    ),
    failedCause: options?.failureReason ?? null,
    stopped: t('reviewWalkthrough.detail.glanceStopped'),
    requestedFromYou: standing ?? t('reviewWalkthrough.detail.requestedFromYou'),
    waitingForRequiredPerson: standing ?? waitingLabel,
    noFindings, partialNoFindings, allDecided, toDecide,
    ...(options?.countsOnChips ? {} : { findingsCount: (count: number) => t('reviewWalkthrough.detail.findingsCount', { count }) }),
  });
  // Without the page's People row, a sentence that only counts them is followed by who they are.
  const awaitedNames = roundCounts === undefined ? options?.waitingFor?.names : undefined;
  const projected = said && awaitedNames?.length && said.sentence === waitingLabel ? { ...said, facts: [...awaitedNames, ...said.facts] } : said;
  const settled = round?.state === 'completed' || round?.state === 'partial';
  const factual = projected && options?.headFacts?.length && settled ? { ...projected, facts: options.headFacts } : projected;
  // What was marked fixed and found again isn't decided for good; other findings to decide still come first.
  const glance = factual && options?.foundAgainCount && settled && counts?.needsDecision === options.foundAgainCount
    ? { ...factual, sentence: t('reviewImprove.fixedFoundAgain', { count: options.foundAgainCount }), tone: 'attention' as const } : factual;
  if (glance?.live && options?.progress?.length) return { ...glance, facts: options.progress };
  const fixed = options?.fixedCount ?? 0;
  return glance && fixed > 0
    ? { ...glance, sentence: joinHappierFacts(glance.sentence, t('reviewWalkthrough.detail.fixedCount', { count: fixed })) }
    : glance;
}
