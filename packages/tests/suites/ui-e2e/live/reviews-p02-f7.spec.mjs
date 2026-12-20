import assert from 'node:assert/strict';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { grantReviewView, readHuntReview, reviewRow, saveReviewHunt } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';

const { getDefaultCollectionSpaceIdV1 } = await fromRepo('packages/protocol/src/collections/spaces/collectionSpacesV1.ts');
const allReviews = getDefaultCollectionSpaceIdV1('review');
const name = 'Release Reviews';

await replayReviewJourney('P02-F7', async owner => {
  const { action, browser, open, cwd, home } = owner;
  const hunt = await saveReviewHunt({ action, cwd });
  const { coldRun, review: { reviewId } } = await readHuntReview(action, await hunt.start());
  const { coldRun: controlRun, review: control } = await readHuntReview(action, await hunt.start());
  assert.equal(coldRun.state, 'succeeded');
  assert.equal(controlRun.state, 'succeeded');
  assert.notEqual(reviewId, control.reviewId);
  async function openReviews(page) {
    await open(page, '/');
    const tab = visible(page, 'tabbar-tab-reviews');
    const more = visible(page, 'phone-launcher-button');
    await tab.or(more).first().waitFor();
    if (await tab.isVisible()) {
      await tab.click();
    } else {
      await more.click();
      await visible(page, 'compact-app-destination:reviews').click();
    }
    await page.waitForURL(url => url.pathname === '/reviews');
  }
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
  async function addFromAll(page) {
    await openReviews(page);
    await expect(reviewRow(page, reviewId)).toBeVisible();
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
  }
  const viewer = await owner.createAccount('viewer');
  await grantReviewView(owner, viewer, reviewId);
  await viewer.action('review.get', { reviewId: control.reviewId }, { expectRefusal: 'review_not_found' });
  const spaceId = await browser('add Review through its row menu', addFromAll);
  const viewerSpaceId = await viewer.browser('View recipient organizes the shared Review independently', addFromAll);
  assert.notEqual(viewerSpaceId, spaceId);
  const readSpace = async () => (await action('reviews.list', { spaceId, spaceMembershipMode: 'manual_only', limit: 10 })).items
    .map(item => item.reviewId);
  assert.deepEqual(await readSpace(), [reviewId]);
  await browser('cold saved space, remove, and return to All', async page => {
    await openReviews(page);
    await visible(page, `reviews-space-strip:${spaceId}`).click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
    assert.equal(await changeMembership(page, 'remove'), spaceId);
    await expect(reviewRow(page, reviewId)).toHaveCount(0);
    await visible(page, `reviews-space-strip:${allReviews}`).click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
    await expect(reviewRow(page, control.reviewId)).toBeVisible();
  });
  assert.deepEqual(await readSpace(), []);
  const viewerList = await viewer.action('reviews.list', {
    spaceId: viewerSpaceId, spaceMembershipMode: 'manual_only', limit: 10,
  });
  assert.deepEqual(viewerList.items.map(item => item.reviewId), [reviewId]);
  await viewer.browser('cold recipient membership survives the Owner removal', async page => {
    await openReviews(page);
    await visible(page, `reviews-space-strip:${viewerSpaceId}`).click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
    await expect(reviewRow(page, control.reviewId)).toHaveCount(0);
  });
  await browser('cold empty saved space', async page => {
    await openReviews(page);
    await visible(page, `reviews-space-strip:${spaceId}`).click();
    await expect(reviewRow(page, reviewId)).toHaveCount(0);
    const all = visible(page, `reviews-space-strip:${allReviews}`);
    await expect(all).toBeVisible();
    await all.click();
    await expect(reviewRow(page, reviewId)).toBeVisible();
  });
});
