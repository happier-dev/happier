import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { readReviewArtifact, waitForReviewRun } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';
import { enrollOpenCode, reviewReply, setupOpenCode } from '../../../src/testkit/uiE2e/reviewProviderFixture.mjs';

await replayReviewJourney('P03-F1', async fixture => {
  const { action, browser, cwd, daemonState, homeId, open, testDir } = fixture;
  const { startSessionMcpAgent, settleSessionMcpActionOperation } = await fromRepo('packages/tests/src/testkit/sessionMcpAgent.ts');
  const { readReviewStartActionResultV1 } = await fromRepo('packages/protocol/src/actions/specs/executionRunCompletion.ts');
  const vendorCalls = [];
  const selected = await enrollOpenCode(fixture, ({ model }) => {
    vendorCalls.push(model);
    return reviewReply([{ title: 'Validate the total before rendering', filePath: 'README.md', startLine: 1,
      summary: 'The total is accepted without validation.' }]);
  });
  const { roleInstructionsFromTextV1 } = await fromRepo('packages/protocol/src/prompts/roles/roleInstructionsV1.ts');
  const roleId = randomUUID();
  await action('roles.create', { roleId, role: { name: 'Disposable OpenCode reviewer',
    instructions: roleInstructionsFromTextV1('Review the disposable repository without writing to it.'),
    engine: { ...selected.ref, effort: 'low' }, runsAs: { kind: 'background_run', intent: 'review' },
    workspaceWrites: 'deny', secondOpinion: 'off', enabled: true } });
  assert.equal((await action('roles.get', { roleId })).role.engine.providerConnectionId, selected.providerConnectionId);

  const asPerson = async (id, input) => ({ ok: true, result: await action(id, input, { machine: true }) });
  const agent = await startSessionMcpAgent({ testDir, directory: cwd, daemonState, executeAsPerson: asPerson });
  fixture.dispose(() => agent.stop());
  const ids = [];
  async function review(reviewers, savedRoleId) {
    const input = {
      cwd, scope: 'repository', instructions: 'Review the disposable repository.', reviewers,
      ...(savedRoleId ? { roleId: savedRoleId } : {}),
    };
    const start = await settleSessionMcpActionOperation(await agent.execute('review.start', input), {
      serverId: homeId, execute: asPerson,
    });
    assert.equal(start.ok, true, start.errorCode);
    const started = readReviewStartActionResultV1(start.result, input);
    assert.equal(started.kind, 'native');
    assert.equal(started.runs.length, 1);
    const { reviewId } = started.reviewRound;
    const [{ runId }] = started.runs;
    assert.ok(!ids.includes(reviewId));
    await waitForReviewRun(action, runId, agent.sessionId);
    const read = await action('review.get', { reviewId });
    assert.equal(read.review.state, 'completed');
    assert.equal(read.review.counts.total, 1);
    const body = await readReviewArtifact(action, reviewId);
    assert.ok(body.rounds[0].runs.some(run => run.runId === runId));
    const { run } = await action('execution.run.get', { sessionId: agent.sessionId, runId }, { machine: true });
    assert.equal(run.requestedConfiguration?.modelSelection?.providerConnectionId, selected.providerConnectionId);
    ids.push(reviewId);
  }
  await review([{ kind: 'engine', engineId: selected.engineId, roleId, modelSelection: selected.ref }], roleId);

  const { agentTargetKey } = selected.ref;
  assert.equal((await action('providers.defaults.set', { agentTargetKey,
    selection: { v: 1, ref: selected.ref, updatedAt: Date.now() } })).status, 'updated');
  await review([{ kind: 'engine', engineId: selected.engineId, childSelection: 'agentDefault' }]);
  assert.equal((await action('providers.defaults.set', { agentTargetKey, selection: null })).status, 'updated');
  assert.deepEqual(vendorCalls, [selected.modelId, selected.modelId]);

  await browser('cold reopen of both native MCP Reviews', async page => {
    for (const reviewId of ids) {
      await open(page, `/artifacts/${reviewId}?reviewServerId=${encodeURIComponent(homeId)}`);
      await expect(visible(page, 'review-detail:round')).toBeVisible();
      await expect(page.getByText('Validate the total before rendering', { exact: true }).last()).toBeVisible();
    }
  });
}, { setupAgent: setupOpenCode });
