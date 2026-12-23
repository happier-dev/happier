import assert from 'node:assert/strict';
import { expect, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { createReviewTeam } from '../../../src/testkit/uiE2e/reviewTeamFixture.mjs';

await replayReviewJourney('P02-F5', async owner => {
  const { action, open, home, cwd } = owner;
  const member = await owner.createAccount('member');
  const teamId = await createReviewTeam(owner, member);
  const named = { kind: 'account', accountId: member.accountId };
  const request = { principal: named, required: true };
  const { reviewRound, results } = await action('review.start', {
    target: { kind: 'detached' }, cwd, scope: 'repository',
    reviewers: [{ kind: 'person', ...request }],
    instructions: 'Request a named person’s review of the disposable repository.',
  }, { machine: true });
  assert.deepEqual(results, []);
  assert.equal(reviewRound.roundOrdinal, 1);
  const { reviewId } = reviewRound;
  assert.ok(reviewId);
  await action('review.verdict.submit', { reviewId, roundOrdinal: 1, verdict: 'comment' },
    { expectRefusal: 'review_reviewer_not_requested' });
  await action('artifact.access.grants.set', { artifactId: reviewId, principal: named, accessLevel: 'edit' });
  await action('review.reviewers.set', { reviewId, roundOrdinal: 1,
    reviewers: [request, { principal: { kind: 'team', teamId }, required: false }] });
  await action('review.verdict.submit', { reviewId, roundOrdinal: 1, verdict: 'comment', body: 'Optional Team verdict.' });
  const before = await member.action('review.human.get', { reviewId });
  assert.equal(before.needsYou.requestedVerdict, true);
  assert.ok(before.verdicts.some(row => row.roundOrdinal === 1 && row.accountId === owner.accountId
    && row.verdict === 'comment'));

  const inbox = () => member.action('inbox.get', {});
  const { accountNoticeIds } = await inbox();
  const headers = await member.action('artifact.list', { artifactIds: accountNoticeIds });
  const notices = headers.items.filter(row => row.header?.source?.pluginId === 'happier.triage'
    && row.header?.page?.subPath?.endsWith(`,${reviewId}`));
  assert.equal(notices.length, 1);
  const [{ artifactId: noticeId, header }] = notices;
  assert.equal(header.resolved, false);
  assert.equal(header.reviewAttention.requestedVerdict, true);
  // The mounted Inbox keys rows by its local Home profile. The signed artifact
  // ID identifies the same notice across Home profile aliases.
  const row = page => page.locator(`[data-testid^="inbox.item.notice:"][data-testid$=${JSON.stringify(`:${noticeId}`)}]`)
    .filter({ visible: true }).last();

  async function submit(page, ordinal) {
    await row(page).click();
    const summary = visible(page, 'review-summary:open');
    const detail = visible(page, 'review-detail:header');
    await summary.or(detail).first().waitFor();
    if (await summary.isVisible() && !await detail.isVisible()) await summary.click();
    const send = visible(page, 'review-submit:send');
    if (!await send.isVisible()) {
      await detail.getByRole('button', { name: 'Submit review', exact: true })
        .or(visible(page, 'submit-review')).first().click();
    }
    await visible(page, 'review-submit:verdict:approve').click();
    const [submitted] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        if (url.origin !== home || url.pathname !== `/v1/reviews/${reviewId}/verdicts`
          || response.request().method() !== 'POST') return false;
        const input = response.request().postDataJSON();
        return input.roundOrdinal === ordinal && input.verdict === 'approve';
      }),
      send.click(),
    ]);
    assert.ok(submitted.ok());
  }

  async function assertResolved(ordinal) {
    const signed = await member.action('review.human.get', { reviewId });
    assert.equal(signed.roundOrdinal, ordinal);
    assert.equal(signed.needsYou.requestedVerdict, false);
    assert.ok(signed.verdicts.some(row => row.accountId === member.accountId
      && row.roundOrdinal === ordinal && row.verdict === 'approve'));
    assert.equal((await member.action('artifact.get', { artifactId: noticeId })).artifact.header.resolved, true);
    assert.ok(!(await inbox()).accountNoticeIds.includes(noticeId));
  }

  await member.browser('open and approve the named Inbox request', async page => {
    await open(page, '/inbox');
    await expect(visible(page, 'inbox.screen')).toBeVisible();
    await submit(page, 1);
  });
  await assertResolved(1);
  await member.browser('cold Inbox receives a renewed request without navigating', async page => {
    const homeHost = new URL(home).host;
    const isHomeSocket = socket => new URL(socket.url()).host === homeHost && !socket.isClosed();
    let observedSocket;
    // Observe the connection throughout cold startup. Its readiness budget
    // starts once the Inbox has mounted.
    page.on('websocket', socket => {
      if (isHomeSocket(socket)) observedSocket = socket;
    });
    await open(page, '/inbox');
    await expect(visible(page, 'inbox.screen')).toBeVisible();
    await expect(visible(page, 'inbox.empty')).toBeVisible();
    const socket = observedSocket && !observedSocket.isClosed() ? observedSocket
      : await page.waitForEvent('websocket', { predicate: isHomeSocket });
    await expect(row(page)).toBeHidden();
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    const renewed = await action('review.new_round', { reviewId });
    assert.equal(renewed.reviewRound.reviewId, reviewId);
    assert.equal(renewed.reviewRound.roundOrdinal, 2);
    await expect(row(page)).toBeVisible();
    assert.equal(navigations, 0);
    assert.equal(socket.isClosed(), false);
    await member.action('review.verdict.submit', { reviewId, roundOrdinal: 1, verdict: 'comment' },
      { expectRefusal: 'review_round_not_admitted' });
    await submit(page, 2);
  });
  await assertResolved(2);
  await member.browser('approved request stays out of the cold Inbox', async page => {
    await open(page, '/inbox');
    await expect(visible(page, 'inbox.empty')).toBeVisible();
    await expect(row(page)).toBeHidden();
  });
});
