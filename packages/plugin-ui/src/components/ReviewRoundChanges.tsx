import type { ReactElement } from 'react';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { Text } from './Text.js';

export type HappierReviewRoundChangesProps = Readonly<{
  reviewId: string;
  /** The round the subject is bound to; left out, the Review's current round opens. */
  roundOrdinal?: number;
  /** A pull request's current head: the head decider then opens the newest round that reviewed it, as the Review card does. */
  observedHead?: string;
  testID?: string;
}>;

/**
 * One admitted Review round's changes through the host's one Review changes owner (the Review page's Changes tab),
 * opening on the round's saved walkthrough. A host that cannot read Reviews says so in one quiet line.
 */
export function HappierReviewRoundChanges(props: HappierReviewRoundChangesProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  if (!host?.renderReviewRoundChanges) {
    return <Text testID={props.testID === undefined ? undefined : `${props.testID}-unavailable`}
      tone="secondary" valueKey="happier.plugin-ui.review.unavailable"
      fallback="Review unavailable" />;
  }
  return <>{host.renderReviewRoundChanges({ reviewId: props.reviewId, ...(props.roundOrdinal === undefined ? {} : { roundOrdinal: props.roundOrdinal }), observedHead: props.observedHead })}</>;
}
