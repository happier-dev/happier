import assert from 'node:assert/strict';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { createSourceSession, followReviewRoundWorkflow, openNewRound, readReviewArtifact, workflowTerminal } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';
import { enrollOpenCode, reviewReply, setupOpenCode } from '../../../src/testkit/uiE2e/reviewProviderFixture.mjs';
import { createReviewTeam } from '../../../src/testkit/uiE2e/reviewTeamFixture.mjs';

await replayReviewJourney('P03-F3', async owner => {
  const { action, browser, cwd, homeId, open, testDir } = owner;
  const { readReviewWorkflowStartActionResultV1 } = await fromRepo('packages/protocol/src/actions/specs/executionRunCompletion.ts');
  const { startSessionMcpAgent } = await fromRepo('packages/tests/src/testkit/sessionMcpAgent.ts');
  const named = await owner.createAccount('named-reviewer');
  await createReviewTeam(owner, named);
  const reviewTurns = [];
  const selected = await enrollOpenCode(owner, ({ model, prompt }) => {
    if (prompt === 'Confirm the retained reviewer is ready.') return 'Retained reviewer is ready.';
    const second = prompt.includes('second comparison evidence');
    reviewTurns.push({ model, second });
    return reviewReply([{ title: second ? 'Second comparison needs validation' : 'First comparison needs validation',
      filePath: 'src/file-00.txt', startLine: second ? 4 : 3 }]);
  });
  const retained = await createSourceSession(owner, { ...selected,
    prompt: 'Confirm the retained reviewer is ready.' });
  const created = readReviewWorkflowStartActionResultV1(await action('review.start', {
    target: { kind: 'detached' }, sourceSession: { serverId: homeId, sessionId: retained },
    cwd, scope: 'changes', changeType: 'uncommitted', base: { kind: 'none' },
    reviewers: [
      { kind: 'session', session: { serverId: homeId, sessionId: retained } },
      { kind: 'engine', engineId: selected.engineId, modelSelection: selected.ref },
      { kind: 'person', principal: { kind: 'account', accountId: named.accountId }, required: true },
    ],
    instructions: 'Review the disposable working tree without changing it.',
  }, { machine: true }));
  assert.ok(created?.reviewRound);
  const { reviewId } = created.reviewRound;
  const first = created.workflow.runId;
  const firstRun = await workflowTerminal(action, first, 'succeeded');
  const completedDestinations = run => run.stepProgress?.destinations.filter(destination =>
    destination.observation?.lifecycle === 'completed') ?? [];
  assert.ok(completedDestinations(firstRun).some(destination => destination.sessionIds.includes(retained)));
  await action('artifact.access.grants.set', { artifactId: reviewId,
    principal: { kind: 'account', accountId: named.accountId }, accessLevel: 'view' });

  async function submit(ordinal) {
    const pending = await named.action('review.human.get', { reviewId });
    assert.equal(pending.roundOrdinal, ordinal);
    assert.equal(pending.needsYou.requestedVerdict, true);
    assert.ok(pending.requests.some(request => request.roundOrdinal === ordinal
      && request.principal.accountId === named.accountId && !request.needsAccess));
    await named.action('review.verdict.submit', { reviewId, roundOrdinal: ordinal,
      verdict: 'approve', body: `Named reviewer approves comparison ${ordinal}.` });
  }
  await submit(1);
  const before = (await readReviewArtifact(action, reviewId)).rounds[0];
  assert.ok(before.comparisonId);
  assert.ok(before.runs.some(run => run.kind === 'workflow' && run.runId === first));
  async function nativeSessionOpenCount() {
    const nativeSessions = await readFile(join(testDir, 'opencode-bin/native-opencode-sessions.log'), 'utf8');
    return nativeSessions.trim().split('\n').map(line => JSON.parse(line))
      .filter(row => row.modelId === selected.modelId && row.baseUrl).length;
  }
  assert.equal(await nativeSessionOpenCount(), 2);

  await appendFile(join(cwd, 'src/file-00.txt'), 'second comparison evidence\n');
  const path = `/artifacts/${reviewId}?reviewServerId=${encodeURIComponent(homeId)}`;
  const second = await browser('start a new comparison with retained and fresh reviewers', async page => {
    await open(page, path);
    await openNewRound(page);
    await visible(page, 'review-new-round:start').click();
    await expect(visible(page, 'review-detail:rounds')).toContainText('Round 2');
    const runId = await followReviewRoundWorkflow(page);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(url => url.pathname === `/artifacts/${reviewId}`);
    await expect(visible(page, 'review-detail:rounds')).toContainText('Round 2');
    return runId;
  });
  const secondRead = (await action('review.get', { reviewId })).review;
  assert.equal(secondRead.currentRoundOrdinal, 2);
  assert.notEqual(second, first);
  const secondRun = await workflowTerminal(action, second, 'succeeded');
  assert.ok(completedDestinations(secondRun).some(destination => destination.sessionIds.includes(retained)));
  const [coldFirst, coldSecond] = (await readReviewArtifact(action, reviewId)).rounds;
  assert.equal(coldFirst.comparisonId, before.comparisonId);
  assert.ok(coldSecond.comparisonId);
  assert.notEqual(coldSecond.comparisonId, coldFirst.comparisonId);
  assert.ok(coldSecond.runs.some(run => run.kind === 'workflow' && run.runId === second));
  assert.equal(coldSecond.state, 'completed');
  assert.equal(reviewTurns.filter(turn => turn.model === selected.modelId && turn.second).length, 2);
  assert.equal(reviewTurns.filter(turn => turn.model === selected.modelId && !turn.second).length, 2);
  // One retained native Session and one ephemeral open for each comparison.
  assert.equal(await nativeSessionOpenCount(), 3);

  const asNamed = async (id, input) => ({ ok: true, result: await named.action(id, input, { machine: true }) });
  const agent = await startSessionMcpAgent({ testDir, directory: cwd, daemonState: named.daemonState, executeAsPerson: asNamed });
  owner.dispose(() => agent.stop());
  const refused = await agent.execute('review.verdict.submit', { reviewId, roundOrdinal: 2, verdict: 'approve', body: 'Agent verdict.' });
  assert.equal(refused.ok, false);
  assert.equal(refused.errorCode, 'action_disabled');
  assert.ok(!(await named.action('review.human.get', { reviewId })).verdicts.some(row => row.roundOrdinal === 2));
  await submit(2);
  for (const reader of [owner, named]) {
    const { verdicts } = await reader.action('review.human.get', { reviewId });
    assert.deepEqual(verdicts.filter(row => row.accountId === named.accountId && row.verdict === 'approve')
      .map(row => row.roundOrdinal).sort(), [1, 2]);
  }
  await named.browser('the named person cold opens the same second round', async page => {
    await open(page, path);
    await expect(visible(page, 'review-detail:rounds')).toContainText('Round 2');
    await expect(page.getByText('Second comparison needs validation', { exact: true }).last()).toBeVisible();
  });
  const outsider = await owner.createAccount('ungranted-reader');
  await outsider.action('review.get', { reviewId }, { expectRefusal: 'review_not_found' });
}, { setupAgent: setupOpenCode });
