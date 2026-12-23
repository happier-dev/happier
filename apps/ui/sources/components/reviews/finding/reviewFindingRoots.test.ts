import { expect, it } from 'vitest';

import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';

import { buildReviewFindingTaskDraft, projectReviewFindingRoots } from './reviewFindingRoots';

it('sorts durable finding roots by severity and keeps report order within a severity', () => {
    const reviewId = 'review-with-findings';
    const makeRoot = (id: string, severity: 'low' | 'high', identityDigit: string) =>
        buildReviewCommentFixture({
            id,
            reviewId,
            findingIdentity: identityDigit.repeat(64),
            finding: { id, title: id, summary: 'Finding summary', severity, category: 'correctness' },
        });
    const low = makeRoot('low-root', 'low', '1');
    const firstHigh = makeRoot('first-high-root', 'high', '2');
    const secondHigh = makeRoot('second-high-root', 'high', '3');

    const { rows } = projectReviewFindingRoots(reviewId, [low, firstHigh, secondHigh]);

    expect(rows.map(row => row.rowId)).toEqual([firstHigh.id, secondHigh.id, low.id]);
});
it('seeds an editable Task title from the selected finding and keeps canonical Review references', () => {
    const rows = [
        { rowId: 'finding-a', finding: { title: 'Handle an empty order' },
            taskOrigin: { reviewId: 'review', findingIds: ['root-a', 'root-a-merged'] } },
        { rowId: 'finding-b', finding: { title: 'An unrelated finding' },
            taskOrigin: { reviewId: 'review', findingIds: ['root-b'] } },
    ];
    expect(buildReviewFindingTaskDraft(rows, ['finding-a'])).toEqual({
        title: 'Handle an empty order',
        originReview: { reviewId: 'review', findingIds: ['root-a', 'root-a-merged'] },
    });
    expect(buildReviewFindingTaskDraft(rows, ['finding-a', 'finding-b'])).toEqual({
        originReview: { reviewId: 'review', findingIds: ['root-a', 'root-a-merged', 'root-b'] },
    });
});
