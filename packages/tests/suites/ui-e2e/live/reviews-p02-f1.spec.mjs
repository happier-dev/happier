import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { createSourceSession, openNewRound, readReviewArtifact, workflowTerminal } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';

const { readReviewStartActionResultV1 } = await fromRepo('packages/protocol/src/actions/specs/executionRunCompletion.ts');

await replayReviewJourney('P02-F1', async fixture => {
  const { action, browser, open, cwd, home, homeId, testDir } = fixture;
  const sessionId = await createSourceSession(fixture);
  const reviewer = { kind: 'engine', engineId: 'claude', modelId: 'claude-sonnet-4-5', connectedServices: null };
  const input = {
    target: { kind: 'detached' }, sourceSession: { serverId: homeId, sessionId },
    scope: 'repository', cwd, reviewers: [reviewer, reviewer], instructions: 'Review the disposable repository.',
  };
  const start = readReviewStartActionResultV1(await action('review.start', input, { machine: true }), input);
  assert.equal(start.kind, 'workflow');
  const { reviewId } = start.reviewRound;
  const initialRunId = start.workflow.runId;
  await workflowTerminal(action, initialRunId, 'succeeded');
  const path = `/artifacts/${reviewId}`;

  async function followWorkflow(page, ordinal, runId, selectRound = true) {
    await open(page, path);
    if (selectRound) {
      await visible(page, 'review-detail:rounds').click();
      await visible(page, `review-detail:round:${ordinal}`).click();
    }
    await visible(page, 'review-detail:tab:runs').click();
    await visible(page, 'review-detail:runs:workflow').click();
    await page.waitForURL(url => url.pathname === `/workflows/runs/${runId}`);
    await expect(visible(page, 'workflow-run-screen')).toBeVisible();
  }
  await writeFile(join(testDir, 'hold-review'), '');
  const runId = await browser('start and stop the next prepared round from Review Detail', async page => {
    await followWorkflow(page, 1, initialRunId, false);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(url => url.pathname === path);
    await openNewRound(page);
    await visible(page, 'review-new-round:start').click();
    await expect(visible(page, 'review-detail:rounds')).toContainText('Round 2');
    const [cancel] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        const req = response.request();
        return url.origin === home && url.pathname === '/v3/automations/runs/workflow-storage'
          && req.method() === 'POST' && req.postDataJSON().operation === 'cancel';
      }),
      visible(page, 'review-detail:stop').click(),
    ]);
    assert.ok(cancel.ok());
    const body = await cancel.json();
    const result = body.data?.result ?? body.result ?? body.data ?? body;
    const cancelled = result.run?.id ?? cancel.request().postDataJSON().runId;
    assert.ok(cancelled);
    assert.notEqual(cancelled, initialRunId);
    assert.ok(['cancel_requested', 'cancelled'].includes(result.intent?.type ?? result.intent)
      || ['cancelled', 'cancelling'].includes(result.run?.state));
    return cancelled;
  });
  const settled = await workflowTerminal(action, runId, 'cancelled');
  assert.equal(settled.workflowCustodyState, 'settled');
  assert.ok(settled.stepProgress?.destinations?.some(item =>
    item.blockId === 'prepare' && item.observation?.lifecycle === 'completed'));
  const detail = (await action('review.get', { reviewId })).review;
  assert.equal(detail.state, 'cancelled');
  assert.equal(detail.currentRoundOrdinal, 2);
  const body = await readReviewArtifact(action, reviewId);
  assert.equal(body.rounds.find(round => round.ordinal === 2)?.state, 'cancelled');
  assert.ok(body.rounds.find(round => round.ordinal === 1)?.runs.some(run => run.runId === initialRunId));
  assert.ok(body.rounds.find(round => round.ordinal === 2)?.runs.some(run => run.runId === runId));
  await browser('cold reopen follows both persisted Workflow links', async page => {
    await followWorkflow(page, 2, runId);
    await followWorkflow(page, 1, initialRunId);
  });
}, { setupAgent: ({ testDir, fakeClaudePath }) => ({
  HAPPIER_CLAUDE_PATH: fakeClaudePath,
  HAPPIER_E2E_FAKE_CLAUDE_REVIEW_HOLD_FILE: join(testDir, 'hold-review'),
  HAPPIER_E2E_FAKE_CLAUDE_RUNTIME_CONTINUITY_RELEASE_FILE: join(testDir, 'release-review'),
}) });
