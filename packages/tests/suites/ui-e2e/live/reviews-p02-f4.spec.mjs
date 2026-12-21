import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { readHuntReview, saveReviewHunt } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';
import { createReviewTeam } from '../../../src/testkit/uiE2e/reviewTeamFixture.mjs';

async function optOutOfEncryption(page, open) {
  await open(page, '/settings/account');
  await visible(page, 'settings-account-more-security').click();
  await visible(page, 'settings-catalog-page-item.accountSecurity').click();
  const mode = visible(page, 'settings-account-encryption-mode').and(page.getByRole('switch'));
  await expect(mode).toBeChecked();
  await mode.click();
  const consent = visible(page, 'actions.confirmation-review.decision-approve')
    .and(page.getByRole('button', { name: 'Turn off end-to-end encryption', exact: true }));
  await consent.click();
  await expect(mode).not.toBeChecked();
}

const requestedMode = process.env.HAPPIER_REVIEW_JOURNEY_SHARING_MODE;
assert.ok(requestedMode === undefined || requestedMode === 'e2ee' || requestedMode === 'plain',
  'HAPPIER_REVIEW_JOURNEY_SHARING_MODE must be e2ee or plain when set');
const modes = requestedMode === undefined ? ['e2ee', 'plain'] : [requestedMode];

await replayReviewJourney('P02-F4', async initialOwner => {
  const { open, homeId, createAccount, issuerAction, dispose, cwd, home } = initialOwner;
  const outsider = await createAccount('outsider');
  for (const mode of modes) {
    const preparation = mode === 'plain' ? optOutOfEncryption : undefined;
    const owner = mode === 'plain' && requestedMode === undefined
      ? await createAccount('plain-owner', preparation)
      : initialOwner;
    const member = await createAccount(`member-${mode}`, preparation);
    const teamId = await createReviewTeam({ ...owner, dispose, issuerAction }, member);
    const group = await owner.action('teams.groups.create', { v: 1, teamId, groupId: randomUUID(),
      name: `Disposable ${mode} Review readers`, requestKey: randomUUID() });
    const groupId = group.groupId ?? group.id;
    assert.ok(groupId);
    await owner.action('teams.groups.members.add', { v: 1, teamId, groupId,
      accountId: member.accountId, historyAccess: 'all_existing' });

    const hunt = await saveReviewHunt({ action: owner.action, cwd });
    const { coldRun, review: { reviewId } } = await readHuntReview(owner.action, await hunt.start());
    assert.equal(coldRun.state, 'succeeded');
    const review = await owner.action('review.get', { reviewId, includeContentArtifact: true });
    assert.equal(review.review.reviewId, reviewId);
    assert.equal(review.contentArtifact?.encryptionMode, mode);
    const body = `Owner discussion for the ${mode} Review`;
    const comment = await owner.action('reviews.comments.create', { reviewId, roundOrdinal: 1,
      anchor: { kind: 'line', filePath: 'README.md', line: 1 }, snapshot: { kind: 'none', capturedAt: Date.now() },
      body, clientMutationId: randomUUID(), authorIntent: 'open' });
    const commentId = comment.comment?.id;
    assert.ok(commentId);
    for (const audience of [
      { kind: 'account', accountId: member.accountId },
      { kind: 'team', teamId },
    ]) {
      await member.action('review.get', { reviewId }, { expectRefusal: 'review_not_found' });
      await owner.action('artifact.access.grants.set', { artifactId: reviewId, principal: audience, accessLevel: 'view' });
      assert.equal((await member.action('review.get', { reviewId })).review.reviewId, reviewId);
      await outsider.action('review.get', { reviewId }, { expectRefusal: 'review_not_found' });
      await owner.action('artifact.access.grants.remove', { artifactId: reviewId, principal: audience });
    }
    const principal = { kind: 'group', teamId, groupId };
    await outsider.action('review.get', { reviewId }, { expectRefusal: 'review_not_found' });
    await member.action('review.get', { reviewId }, { expectRefusal: 'review_not_found' });
    await owner.action('artifact.access.grants.set', { artifactId: reviewId, principal, accessLevel: 'view' });
    assert.equal((await member.action('review.get', { reviewId })).review.reviewId, reviewId);
    const discussion = await member.action('reviews.comments.list', { reviewId, limit: 20 });
    const root = discussion.items.find(row => row.id === commentId);
    assert.equal(root?.body, body);
    const replyBody = `Member reply for the ${mode} Review`;
    const reply = await member.action('reviews.comments.reply', { reviewId, parentCommentId: root.id,
      expectedParentServerRevision: root.serverRevision, body: replyBody, clientMutationId: randomUUID() });
    assert.ok(reply.comment?.id);
    for (const account of [owner, member]) {
      const { items } = await account.action('reviews.comments.list', { reviewId, limit: 20 });
      assert.equal(items.find(row => row.id === root.id)?.body, body);
      const reopened = items.find(row => row.id === reply.comment.id);
      assert.equal(reopened?.parentCommentId, root.id);
      assert.equal(reopened?.body, replyBody);
    }

    const path = `/artifacts/${reviewId}?reviewServerId=${encodeURIComponent(homeId)}`;
    const error = page => visible(page, 'artifact:notFound').or(visible(page, 'review-detail:missing'))
      .or(visible(page, 'review-detail:failed'));
    await member.browser(`observe withdrawal on the mounted ${mode} Review`, async page => {
      const connected = page.waitForEvent('websocket', {
        predicate: socket => new URL(socket.url()).host === new URL(home).host,
      });
      void connected.catch(() => {});
      await open(page, path);
      const socket = await connected;
      const round = visible(page, 'review-detail:round');
      await expect(round).toBeVisible();
      const mounted = page.url();
      await owner.action('artifact.access.grants.remove', { artifactId: reviewId, principal });
      await expect(error(page).first()).toBeVisible();
      await expect(round).toBeHidden();
      assert.equal(page.url(), mounted);
      assert.equal(socket.isClosed(), false);
    });
    await member.action('review.get', { reviewId }, { expectRefusal: 'review_not_found' });
    await outsider.action('review.get', { reviewId }, { expectRefusal: 'review_not_found' });
    await member.browser(`cold refused ${mode} link has a visible way back`, async page => {
      await open(page, '/reviews');
      await expect(visible(page, 'reviews:list').or(visible(page, 'reviews:column-list')).first()).toBeVisible();
      await open(page, path);
      await expect(error(page).first()).toBeVisible();
      await page.goBack({ waitUntil: 'commit' });
      await expect(visible(page, 'reviews:list').or(visible(page, 'reviews:column-list')).first()).toBeVisible();
    });
    await owner.browser(`cold reopen as the ${mode} Review Owner`, async page => {
      await open(page, path);
      await expect(visible(page, 'review-detail:round')).toBeVisible();
    });
    assert.equal((await owner.action('review.get', { reviewId })).review.reviewId, reviewId);
  }
}, { prepareAccount: requestedMode === 'plain' ? optOutOfEncryption : undefined });
