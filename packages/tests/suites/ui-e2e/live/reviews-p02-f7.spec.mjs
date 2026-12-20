import assert from 'node:assert/strict';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { finishDetachedReview, reviewRow } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';

const { getDefaultCollectionSpaceIdV1 } = await fromRepo('packages/protocol/src/collections/spaces/collectionSpacesV1.ts');
const allReviews = getDefaultCollectionSpaceIdV1('review');
const name = 'Release Reviews';

await replayReviewJourney('P02-F7', async ({ action, browser, open, cwd, home }) => {
  const { reviewId } = await finishDetachedReview({ action, cwd });
  const control = await finishDetachedReview({ action, cwd });
  async function chooseRowAction(page, label) {
    const row = reviewRow(page, reviewId);
    await row.hover();
    await row.getByRole('button', { name: /more actions/i }).click();
    await page.getByText(label, { exact: true }).filter({ visible: true }).last().click();
  }
  async function changeMembership(page, operation) {
    const response = page.waitForResponse(response => {
      const url = new URL(response.url());
      const request = response.request();
      return url.origin === home && url.pathname === '/v2/session-organization/resource-space-memberships'
        && request.method() === 'POST' && request.postDataJSON().resourceId === reviewId
        && request.postDataJSON().operation === operation;
    });
    try {
      await chooseRowAction(page, operation === 'add' ? `Add to ${name}` : 'Remove from space');
      const committed = await response;
      assert.equal(committed.status(), 200);
      assert.equal((await committed.json()).changed, true);
      return committed.request().postDataJSON().spaceId;
    } catch (error) {
      void response.catch(() => {});
      throw error;
    }
  }
  const spaceId = await browser('add Review through its row menu', async page => {
    await open(page, '/reviews');
    await visible(page, 'reviews-space-title').click();
    await visible(page, 'reviews-space-menu-new').click();
    await visible(page, 'reviews-space-name').fill(name);
    await visible(page, 'reviews-space-membership:manual_only').click();
    await visible(page, 'reviews-space-submit').click();
    await visible(page, `reviews-space-strip:${allReviews}`).click();
    const id = await changeMembership(page, 'add');
    await visible(page, `reviews-space-strip:${id}`).click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
    await expect(reviewRow(page, control.reviewId)).toHaveCount(0);
    return id;
  });
  const readSpace = async () => (await action('reviews.list', { spaceId, spaceMembershipMode: 'manual_only', limit: 10 })).items
    .map(item => item.reviewId);
  assert.deepEqual(await readSpace(), [reviewId]);
  await browser('cold saved space, remove, and return to All', async page => {
    await open(page, '/reviews');
    await visible(page, `reviews-space-strip:${spaceId}`).click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
    assert.equal(await changeMembership(page, 'remove'), spaceId);
    await expect(reviewRow(page, reviewId)).toHaveCount(0);
    await visible(page, `reviews-space-strip:${allReviews}`).click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
    await expect(reviewRow(page, control.reviewId)).toBeVisible();
  });
  assert.deepEqual(await readSpace(), []);
  await browser('cold empty saved space', async page => {
    await open(page, '/reviews');
    await visible(page, `reviews-space-strip:${spaceId}`).click();
    await expect(reviewRow(page, reviewId)).toHaveCount(0);
    const all = visible(page, `reviews-space-strip:${allReviews}`);
    await expect(all).toBeVisible();
    await all.click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
  });
});
