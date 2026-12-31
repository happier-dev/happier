import type { ReviewAttentionV1 } from '@happier-dev/protocol/reviews/reviewAttentionV1';
import type { ReviewMetadataV1, ReviewSubjectKindV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ScmComparisonSource } from '@happier-dev/protocol/scm/comparison';

import { resolveSessionScmReviewComparisonLabel } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { formatCodeCommitShortOid } from '@/components/projects/files/code/codeEntryHistoryPresentation';
import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';

export function reviewSubjectLabel(kind: ReviewSubjectKindV1): string {
  if (kind === 'document') return t('documentReview.subject');
  return t(
    kind === 'pull_request'
      ? 'reviewWalkthrough.collection.subjectPullRequest'
      : kind === 'repository'
        ? 'reviewWalkthrough.collection.subjectRepository'
        : 'reviewWalkthrough.collection.subjectComparison',
  );
}

/** The notice's decision and subject are the same in every attention list. */
export function reviewAttentionByline(review: ReviewAttentionV1): string {
  const decision = t(review.requestedVerdict ? 'reviewWalkthrough.detail.requestedFromYou' : 'reviewWalkthrough.collection.needsYourDecision');
  return `${decision} · ${reviewSubjectLabel(review.subjectKind)}`;
}

/** The list knows the Review's metadata. An opened record can identify its exact comparison. */
export function reviewSubjectIcon(
  review: Pick<ReviewMetadataV1, 'subjectKind' | 'sourceSessionId'>,
  sourceKind?: ScmComparisonSource['kind'],
): IconName {
  if (review.subjectKind === 'pull_request') return 'git-pull-request';
  if (review.subjectKind === 'repository') return 'folder';
  if (review.subjectKind === 'document') return 'file-text';
  if (sourceKind === 'branch') return 'git-branch';
  if (sourceKind === 'commit') return 'git-commit';
  if (sourceKind === 'session' || sourceKind === 'turnCheckpoint' || (!sourceKind && review.sourceSessionId)) return 'chat-circle';
  return 'git-diff';
}

const FULL_OID = /^[0-9a-f]{40,64}$/i;

/**
 * What a Review read, as its page's facts line says it: a branch, commit or revision-range comparison by its refs
 * ("04996b5 vs main", in the code face, a full sha shortened on either side; "vs main" when the title already names the branch),
 * through the comparison label owner; the whole repository and a pull request by their subject word. A comparison with no
 * refs (a working tree, a Session) says nothing: its mark and title already say the kind, and the generic word would
 * lead the line with "Changes" (J5 N7).
 */
export function reviewSubjectFact(kind: ReviewSubjectKindV1, source: ScmComparisonSource | undefined,
  readVersion?: number): Readonly<{ text: string; mono: boolean }> | null {
  // A Document's rounds read its versions: the one this round read says more than the kind its mark shows.
  if (kind === 'document' && readVersion !== undefined) return { text: t('artifacts.browser.facts.version', { n: readVersion }), mono: false };
  if (kind === 'comparison' && source && (source.kind === 'branch' || source.kind === 'commit' || source.kind === 'revisionRange')) {
    // A named head ("billing/fix", "HEAD") is the Review's title already, and the record keeps no resolved head id:
    // the fact says only the base it was compared with. A head that is a commit id reads short ("04996b5 vs main").
    if (source.kind === 'branch') {
      const base = FULL_OID.test(source.base) ? formatCodeCommitShortOid(source.base) : source.base;
      return { text: FULL_OID.test(source.head)
        ? resolveSessionScmReviewComparisonLabel({ ...source, head: formatCodeCommitShortOid(source.head), base })
        : t('scmComparison.scope.againstBase', { base }), mono: true };
    }
    return { text: resolveSessionScmReviewComparisonLabel(source), mono: true };
  }
  return kind === 'comparison' ? null : { text: reviewSubjectLabel(kind), mono: false };
}
