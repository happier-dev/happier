import assert from 'node:assert/strict';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';

import { finishDetachedReview, reviewRow } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';
const { ReviewGetResponseV1Schema } = await fromRepo('packages/protocol/src/reviews/reviewListV1.ts');
const { ExecutionRunGetResponseSchema } = await fromRepo('packages/protocol/src/execution/runs/responseSchemas.ts');

await replayReviewJourney('P02-F2', async ({ action, browser, open, cwd }) => {
  const { reviewId, runId } = await finishDetachedReview({ action, cwd });
  const runLocator = { sessionId: null, runId };
  const detail = ReviewGetResponseV1Schema.parse(await action('review.get', { reviewId }));
  assert.equal(detail.review.reviewId, reviewId);
  assert.ok(detail.review.counts.total > 0);
  const run = ExecutionRunGetResponseSchema.parse(await action('execution.run.get', {
    ...runLocator, includeStructured: false, includeLatestToolResult: false,
  }, { machine: true })).run;
  assert.equal(run.runId, runId);
  assert.equal(run.display?.groupId, reviewId);

  const reviewPath = await browser('select Review and detached Run', async page => {
    await open(page, '/reviews');
    const review = reviewRow(page, reviewId);
    await review.click();
    await expect(visible(page, 'review-detail:glance')).toBeVisible({ timeout: 120_000 });
    await visible(page, 'review-detail:tab:runs').click();
    const path = new URL(page.url()).pathname;
    await visible(page, `review-detail:run:${runId}`).click();
    await expect(visible(page, 'session-run-header')).toBeVisible({ timeout: 120_000 });
    const back = page.getByRole('button', { name: /^(close|go back|back)$/i }).filter({ visible: true }).last();
    await expect(back).toBeVisible();
    await back.click();
    await expect(visible(page, `review-detail:run:${runId}`)).toBeVisible();
    return path;
  });
  await browser('cold Reviews reopen', async page => {
    await open(page, reviewPath);
    if (reviewPath === '/reviews') {
      await reviewRow(page, reviewId).click();
    }
    await expect(visible(page, 'review-detail:glance')).toBeVisible({ timeout: 120_000 });
    await visible(page, 'review-detail:tab:runs').click();
    await expect(visible(page, `review-detail:run:${runId}`)).toBeVisible({ timeout: 120_000 });
  });
});
