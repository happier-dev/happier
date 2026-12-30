import * as React from 'react';
import { resolveReviewSourceSessionIdV1, type ReviewRoundComparisonCaptureV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { scmReviewComparisonOfSource } from '@/sync/domains/scm/diffSummary/selection';
import { t } from '@/text';

import { ReviewWalkCardLink } from './ReviewWalkCardLink';

/** From the few lines a finding shows to the whole file they are in, as it was when the round read it. */
export function ReviewWholeFileLink(props: Readonly<{ path: string; capture: ReviewRoundComparisonCaptureV1; serverId: string; reviewId: string; roundOrdinal: number }>) {
    const { capture } = props;
    const { openCaptured } = useWorkspaceFileOpener();
    const comparison = scmReviewComparisonOfSource(capture.input.source, capture.input.comparisonId);
    if (!comparison) return null;
    const comparisonSessionId = resolveReviewSourceSessionIdV1(capture);
    return <ReviewWalkCardLink testID="review-one:whole-file" icon="file-text" label={t('reviewOneByOne.wholeFile')} onPress={() => {
        void openCaptured({ scope: { serverId: props.serverId, machineId: capture.target.machineId, rootPath: capture.input.cwd }, path: props.path, comparison,
            review: { reviewId: props.reviewId, roundOrdinal: props.roundOrdinal }, ...(comparisonSessionId ? { comparisonSessionId } : {}) });
    }} />;
}
