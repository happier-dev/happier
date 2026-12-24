import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');

beforeEach(async () => { standardCleanup(); await harness.reset(); });
afterEach(() => { standardCleanup(); });

const commentId = 'd4f1c7a2-comment';
const actionArgs = { workspace: { machineId: 'machine-1', path: '/repo' }, commentId, expectedServerRevision: 1,
    expectedState: 'open', toState: 'resolved', reason: 'The regression test passes.', clientMutationId: 'change-1' };

async function review(answer: Parameters<typeof harness.answer>[2]) {
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://review-comments.test', accountId: 'person', accountEncryptionMode: 'plain' });
    harness.answer(serverId, `/v1/reviews/comments/${commentId}`, answer);
    return renderScreen(<ApprovalReviewFacts actionId="reviews.comments.transition" actionArgs={actionArgs} preview={null}
        status="open" serverId={serverId} testID="comment-review" />);
}

it('names the comment by the first line it says', async () => {
    const comment = buildReviewCommentFixture({ id: commentId, accountId: 'person',
        body: 'Cancelled copy leaves a partial file.\nThe destination stays behind.' });
    const screen = await review({ body: { comment: storePlainReviewCommentFixture(comment) } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Cancelled copy leaves a partial file.'));
    expect(screen.getTextContent()).not.toContain('The destination stays behind.');
    expect(screen.getTextContent()).not.toContain(commentId);
    expect(screen.getTextContent()).not.toContain('change-1');
});

it('keeps the id within reach when the comment can’t be read', async () => {
    const screen = await review({ status: 404, body: { error: 'review_comment_not_found' } });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Its name can’t be shown.'));
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    expect(screen.getTextContent()).toContain(commentId);
});
