import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { grantReviewView, readHuntReview, saveReviewHunt } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';

const { buildReviewTriageTransitionRequestV1 } = await fromRepo('packages/protocol/src/reviews/comments/triageTransition.ts');

await replayReviewJourney('P02-F8', async owner => {
  const { action, browser, open, cwd } = owner;
  const hunt = await saveReviewHunt({ action, cwd });
  const unrelated = await saveReviewHunt({ action, cwd });
  async function run(saved) {
    const runId = await saved.start();
    const { coldRun, review } = await readHuntReview(action, runId);
    assert.equal(coldRun.state, 'succeeded');
    assert.equal(review.state, 'completed');
    const { reviewId } = review;
    const { items } = await action('reviews.comments.list', { reviewId, limit: 20 });
    const findings = items.filter(item => item.findingIdentity);
    assert.equal(findings.length, 1);
    return { runId, reviewId, finding: findings[0] };
  }
  const earlier = await run(hunt);
  const control = await run(unrelated);
  const current = await run(hunt);
  assert.equal(earlier.finding.findingIdentity, current.finding.findingIdentity);
  assert.equal(control.finding.findingIdentity, current.finding.findingIdentity);
  const readFinding = async item => (await action('reviews.comments.get', {
    reviewId: item.reviewId, commentId: item.finding.id, includeHistory: true,
  })).comment;
  await action('reviews.comments.transition', { reviewId: earlier.reviewId,
    ...buildReviewTriageTransitionRequestV1({ comment: await readFinding(earlier),
      decision: 'accept', clientMutationId: randomUUID() }) });
  const history = await action('review.history.list', {
    workflowId: hunt.definitionId, reviewId: current.reviewId,
  });
  assert.equal(history.previousReviewId, earlier.reviewId);
  const occurrence = history.items.find(row => row.findingIdentity === current.finding.findingIdentity);
  assert.equal(occurrence?.priorReviewCount, 1);
  assert.equal(occurrence.priorRunCount, 1);
  assert.equal((await readFinding(earlier)).reviewTriageStatus, 'accept');
  assert.equal((await readFinding(current)).reviewTriageStatus ?? null, null);
  assert.equal((await readFinding(control)).reviewTriageStatus ?? null, null);

  const viewer = await owner.createAccount('current-review-viewer');
  await grantReviewView(owner, viewer, current.reviewId);
  await viewer.action('review.get', { reviewId: earlier.reviewId }, { expectRefusal: 'review_not_found' });
  const viewerHistory = await viewer.action('review.history.list', {
    workflowId: hunt.definitionId, reviewId: current.reviewId,
  });
  assert.ok(!viewerHistory.previousReviewId);
  const viewerOccurrence = viewerHistory.items.find(row => row.findingIdentity === current.finding.findingIdentity);
  assert.equal(viewerOccurrence?.priorReviewCount ?? 0, 0);
  assert.equal(viewerOccurrence?.priorRunCount ?? 0, 0);

  async function openFromHistory(page, item) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open(page, '/workflows/runs', { activeHome: true });
    const search = page.locator(
      'input[data-testid="workflows-runs-search"], input[data-testid="workflow-runs:search"], [data-testid="workflow-runs:search"] input',
    ).filter({ visible: true }).last();
    const row = visible(page, `workflow-runs:row:${item.runId}`);
    await row.or(search).first().waitFor();
    if (!await row.isVisible()) {
      await search.fill(hunt.title);
      const more = visible(page, 'workflow-runs:collection:continuation:more');
      await row.or(more).first().waitFor();
      if (!await row.isVisible()) await more.click();
    }
    await row.click();
    await page.waitForURL(url => url.pathname === `/workflows/runs/${item.runId}`);
    await expect(visible(page, 'workflow-run-screen')).toBeVisible();
    if (item === current) {
      await expect(visible(page, 'workflow-run-review').getByText(/Also in 1 earlier run/i)).toBeVisible();
    }
    await visible(page, 'workflow-run-open-result').or(visible(page, 'review-summary:open')).last().click();
    await page.waitForURL(url => url.pathname.includes(item.reviewId));
  }
  await browser('earlier appearance through ordinary Hunt History', async page => {
    await openFromHistory(page, current);
    await expect(visible(page, `review-finding-decision:${current.finding.id}`)).toHaveText(/Pending/i);
    await visible(page, `review-finding-toggle:${current.finding.id}`).click();
    await visible(page, `review-finding-seen-link:${current.finding.id}:${earlier.finding.id}`).click();
    await page.waitForURL(url => url.pathname.includes(earlier.reviewId)
      && url.searchParams.get('thread') === earlier.finding.id);
    await expect(visible(page, `review-finding:${earlier.finding.id}`)).toContainText('Implement fix');
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(url => url.pathname.includes(current.reviewId));
    await expect(visible(page, `review-finding-decision:${current.finding.id}`)).toHaveText(/Pending/i);
  });
  await browser('cold earlier Hunt reopen', async page => {
    await openFromHistory(page, earlier);
    await expect(visible(page, `review-finding-decision:${earlier.finding.id}`)).toHaveText(/Implement fix/i);
  });
});
