import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewNeedsYouV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { projectHappierReviewGlance } from '@happier-dev/plugin-ui/components';
import { presentSessionStartupFailureCause } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { t } from '@/text';
import { REVIEW_CREW_WORDS, reviewRoundCrew, type ReviewRoundCrew } from '../reviewRoundReviewers';
import { countBlockedTryIt } from '../tryIt/tryItReport';
import type { ReviewDetailGlance } from './ReviewDetailView';

/**
 * The verdict sentence from the Review owner's counts; running and failed rounds say so instead. On the Review page
 * (`countsOnChips`) the finding counts live on the filter chips, so the facts line carries only the round's own summary.
 * Fixed findings close the sentence ("2 findings to decide · 1 fixed", lab `detail-fixed`).
 */
export function projectReviewGlance(round: ReviewArtifactV1['rounds'][number] | undefined, review: ReviewListItemV1 | null,
  options?: Readonly<{ /** Who works on the round, for a host that names the Review without its round. */ crew?: ReviewRoundCrew; countsOnChips?: boolean; fixedCount?: number; needsYou?: ReviewNeedsYouV1; workflowFailureCode?: string | null;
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
  const blocked = countBlockedTryIt(round?.reviewerOutcomes ?? []);
  const glance = projectHappierReviewGlance(round, review ? { ...review, needsYou: options?.needsYou } : null, {
    running: progress ? t(REVIEW_CREW_WORDS.runningProgress[crew], progress) : t(REVIEW_CREW_WORDS.running[crew]),
    // The sentence says what happened to the review; its one cause follows on the facts line (J5 N2, lab detail-failed).
    // The run's bare code can't say whose sign-in or model it was, so a reviewer's own recorded cause leads it.
    failed: options?.failureReason ? t('reviewWalkthrough.detail.glanceFailed') : presentSessionStartupFailureCause(options?.workflowFailureCode) ?? (
      options?.workflowTranscript && review
        ? t('reviewWalkthrough.detail.findingsCount', { count: review.counts.total })
        : t('reviewWalkthrough.detail.glanceFailed')
    ),
    failedCause: options?.failureReason ?? null,
    requestedFromYou: t('reviewWalkthrough.detail.requestedFromYou'),
    waitingForRequiredPerson: t('reviewWalkthrough.detail.glanceWaitingForRequired'),
    // A check nobody could do found nothing because it never ran: that is not "Nothing to fix".
    noFindings: blocked > 0 ? t('reviewWalkthrough.detail.glanceChecksBlocked', { count: blocked }) : t('reviewWalkthrough.detail.glanceNoFindings'),
    partialNoFindings: blocked > 0 ? t('reviewWalkthrough.detail.glanceChecksBlocked', { count: blocked })
      : t('reviewWalkthrough.detail.glancePartialNoFindings'), allDecided: t('reviewWalkthrough.detail.glanceAllDecided'),
    toDecide: count => t('reviewWalkthrough.detail.glanceToDecide', { count }),
    ...(options?.countsOnChips ? {} : { findingsCount: (count: number) => t('reviewWalkthrough.detail.findingsCount', { count }) }),
  });
  if (glance?.live && options?.progress?.length) return { ...glance, facts: options.progress };
  const fixed = options?.fixedCount ?? 0;
  return glance && fixed > 0
    ? { ...glance, sentence: joinHappierFacts(glance.sentence, t('reviewWalkthrough.detail.fixedCount', { count: fixed })) }
    : glance;
}
