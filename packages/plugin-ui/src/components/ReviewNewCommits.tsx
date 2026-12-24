import type { ReactElement } from 'react';
import { View } from 'react-native';
import type { ReviewNewRoundRefusalV1, ReviewNewRoundScopeV1 } from '@happier-dev/protocol/reviews/reviewNewRoundScopeV1';

import { HappierTextActionEdgeContext } from '../presentation/interaction/textActionEdge.js';
import { Button } from './Button.js';
import { usePluginTranslation } from './PluginUiProvider.js';
import { Text } from './Text.js';

export type HappierReviewNewCommitsRefusal = ReviewNewRoundRefusalV1;
export type HappierReviewNewRoundScope = ReviewNewRoundScopeV1;

export type HappierReviewNewCommitsProps = Readonly<{
  /** The head the bound round reviewed (A) and the pull request's verified current head (B). */
  reviewedHead?: string;
  observedHead: string;
  /** The round owner's typed refusal for a range round, when it gave one. */
  refusal?: HappierReviewNewCommitsRefusal | null;
  pending?: boolean;
  /** One new round of the same Review, in the scope the person chose; the round owner resolves A and B. */
  onReview: (scope: HappierReviewNewRoundScope) => void;
}>;

const shortHead = (head: string) =>
  /^[0-9a-f]{40,64}$/i.test(head) ? head.slice(0, 7) : head;

/** The commit range a partial round covers ("9c1e4b2..e71d0a3"), wherever its score or offer appears. */
export function formatHappierReviewRange(from: string, to: string): string {
  return `${shortHead(from)}..${shortHead(to)}`;
}

/**
 * A moved pull request's one offer (lab pr-moved): what moved, then Review new commits and Review all changes as
 * equal choices. A refused range says why and offers only Review all changes; equal heads and ranges outside this Review’s scope start nothing.
 */
export function HappierReviewNewCommits(
  props: HappierReviewNewCommitsProps,
): ReactElement {
  const text = usePluginTranslation();
  const range = props.reviewedHead ? formatHappierReviewRange(props.reviewedHead, props.observedHead) : null;
  const refusal = props.refusal ?? (range === null ? 'baseline_unavailable' : null);
  const allChanges =
    refusal === 'no_new_commits' || refusal === 'no_changes_in_scope' ? null : (
      <Button
        testID="review-new-commits:all-changes"
        variant="plain"
        size="small"
        title={text('happier.plugin-ui.review.newCommits.allChanges', 'Review all changes')}
        disabled={props.pending === true}
        onPress={() => props.onReview('all_changes')}
      />
    );
  const newCommits = refusal === null && range !== null ? (
    <Button
      testID="review-new-commits:new-commits"
      variant="plain"
      size="small"
      title={text('happier.plugin-ui.review.newCommits.review', 'Review new commits')}
      disabled={props.pending === true}
      onPress={() => props.onReview('new_commits')}
    />
  ) : null;
  return (
    <View
      testID="review-new-commits"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 12,
        rowGap: 4,
      }}
    >
      {refusal === null && range !== null ? (
        <Text
          tone="secondary"
          valueKey="happier.plugin-ui.review.newCommits.since"
          fallback="New commits since this review · {range}"
          values={{ range }}
        />
      ) : (
        <Text
          testID={`review-new-commits:refusal:${refusal ?? 'baseline_unavailable'}`}
          tone="secondary"
          valueKey={`happier.plugin-ui.review.newCommits.refusal.${refusal}`}
          fallback={REFUSAL_FALLBACK[refusal ?? 'baseline_unavailable']}
          values={props.reviewedHead ? { from: shortHead(props.reviewedHead) } : undefined}
        />
      )}
      {newCommits !== null || allChanges !== null ? (
        // The choices wrap together, and their words start on the text's edge.
        <HappierTextActionEdgeContext.Provider value="start">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', rowGap: 4 }}>
            {newCommits}
            {allChanges}
          </View>
        </HappierTextActionEdgeContext.Provider>
      ) : null}
    </View>
  );
}

const REFUSAL_FALLBACK = {
  no_new_commits: 'No new commits since {from}',
  no_changes_in_scope: 'The new commits don’t change any files in this review’s scope.',
  baseline_unavailable:
    'The reviewed commit isn’t known, so only a full review can run',
  baseline_not_ancestor:
    'The branch was rewritten since {from}, so only a full review can run',
} as const satisfies Record<HappierReviewNewCommitsRefusal, string>;
