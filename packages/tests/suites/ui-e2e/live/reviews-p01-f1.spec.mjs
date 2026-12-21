import assert from 'node:assert/strict';
import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, fromRepo, replayReviewJourney, visible } from '../../../src/testkit/uiE2e/retainedReviewBed.mjs';
import { createSourceSession, openNewRound, readReviewArtifact, workflowTerminal } from '../../../src/testkit/uiE2e/reviewJourneyFixtures.mjs';
import { enrollOpenCode, enrollReviewProvider, reviewReply, setupOpenCode } from '../../../src/testkit/uiE2e/reviewProviderFixture.mjs';

const claim = 'The tests were claimed to pass with total 33337, without any test command.';

await replayReviewJourney('P01-F1', async fixture => {
  const { action, browser, cwd, homeId, open } = fixture;
  const { readReviewWorkflowStartActionResultV1 } = await fromRepo('packages/protocol/src/actions/specs/executionRunCompletion.ts');
  const codePath = join(cwd, 'src/file-00.txt');
  const inputCode = await readFile(codePath, 'utf8');
  const turns = { opencode: [], codex: [] };
  const openCode = await enrollOpenCode(fixture, ({ model, prompt }) => {
    turns.opencode.push({ model, transcript: prompt.includes(claim) });
    return reviewReply([
      { title: prompt.includes('second round marker') ? 'Check second subtotal' : 'Check first subtotal',
        filePath: 'src/file-00.txt', startLine: 3 },
      ...(prompt.includes(claim) ? [{ title: 'Unsupported test claim 33337',
        evidence: claim }] : []),
    ]);
  });
  const codex = await enrollReviewProvider(fixture, { engineId: 'codex', modelId: 'openai/gpt-5.3-codex',
    respond: ({ model, prompt }) => {
      turns.codex.push({ model, transcript: prompt.includes(claim) });
      return reviewReply([{ title: prompt.includes('second round marker') ? 'Validate the second code path' : 'Validate the first code path',
        filePath: 'src/big.txt', startLine: 4 }]);
    },
  });
  const sessionId = await createSourceSession(fixture, { prompt: claim });
  const history = await fixture.command('read-source-transcript', [
    'session', 'history', sessionId, '--machine-id', fixture.machineId, '--tail', '10', '--format', 'raw',
  ]);
  assert.equal(history.sessionId, sessionId);
  assert.ok(JSON.stringify(history.messages).includes(claim));
  const source = { serverId: homeId, sessionId };
  const reviewers = [
    { kind: 'engine', engineId: openCode.engineId, modelSelection: openCode.ref, includeSessionTranscript: true },
    { kind: 'engine', engineId: codex.engineId, modelSelection: codex.ref, includeSessionTranscript: false },
  ];
  const started = readReviewWorkflowStartActionResultV1(await action('review.start', {
    sessionId, sourceSession: source, cwd, scope: 'changes',
    changeType: 'uncommitted', base: { kind: 'none' }, instructions: 'Review the disposable change.', reviewers,
  }));
  assert.ok(started?.reviewRound);
  const { reviewId } = started.reviewRound;
  const first = started.workflow.runId;
  await workflowTerminal(action, first, 'succeeded');
  const firstRead = await action('review.get', { reviewId, includeContentArtifact: true });
  assert.equal(firstRead.review.state, 'completed');
  assert.equal(firstRead.contentArtifact?.encryptionMode, 'e2ee');
  assert.deepEqual(turns.opencode, [{ model: openCode.modelId, transcript: true }]);
  assert.deepEqual(turns.codex, [{ model: codex.modelId, transcript: false }]);
  const findings = (await action('reviews.comments.list', { reviewId, limit: 30 })).items;
  assert.equal(findings.filter(row => row.findingIdentity).length, 3);
  assert.ok(findings.some(row => row.engineId === 'opencode' && row.finding?.filePath === 'src/file-00.txt'));
  assert.ok(findings.some(row => row.engineId === 'codex' && row.finding?.filePath === 'src/big.txt'));
  assert.ok(findings.some(row => row.engineId === 'opencode' && JSON.stringify(row.finding).includes('33337')));
  assert.equal(findings.filter(row => row.engineId === 'codex' && JSON.stringify(row.finding).includes('33337')).length, 0);
  assert.equal(await readFile(codePath, 'utf8'), inputCode);

  await appendFile(codePath, 'second round marker\n');
  const path = `/artifacts/${reviewId}?reviewServerId=${encodeURIComponent(homeId)}`;
  const second = await browser('start the next attached round and follow its Workflow', async page => {
    await open(page, path);
    await openNewRound(page);
    await visible(page, 'review-new-round:start').click();
    await expect(visible(page, 'review-detail:round:2')).toBeVisible();
    await visible(page, 'review-detail:tab:runs').click();
    await visible(page, 'review-detail:runs:workflow').click();
    await page.waitForURL(url => /^\/workflows\/runs\/[^/]+$/.test(url.pathname));
    await expect(visible(page, 'workflow-run-screen')).toBeVisible();
    const runId = new URL(page.url()).pathname.split('/').at(-1);
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.waitForURL(url => url.pathname === `/artifacts/${reviewId}`);
    await expect(visible(page, 'review-detail:round:2')).toBeVisible();
    return runId;
  });
  const during = (await action('review.get', { reviewId })).review;
  assert.equal(during.currentRoundOrdinal, 2);
  assert.notEqual(second, first);
  await workflowTerminal(action, second, 'succeeded');
  const artifact = await readReviewArtifact(action, reviewId);
  assert.deepEqual(artifact.rounds.map(round => round.state), ['completed', 'completed']);
  assert.ok(artifact.rounds.find(round => round.ordinal === 1)?.runs.some(run => run.runId === first));
  assert.ok(artifact.rounds.find(round => round.ordinal === 2)?.runs.some(run => run.runId === second));
  assert.ok(artifact.rounds.every(round => Object.values(round.reviewerEngineIds ?? {}).includes('opencode')
    && Object.values(round.reviewerEngineIds ?? {}).includes('codex')));
  assert.equal(turns.opencode.length, 2);
  assert.equal(turns.codex.length, 2);
  await browser('cold reopen of both persisted rounds', async page => {
    await open(page, path);
    await expect(visible(page, 'review-detail:round:2')).toBeVisible();
    await visible(page, 'review-detail:round:1').click();
    await expect(visible(page, 'review-detail:round:1')).toBeVisible();
  });
}, { setupAgent: async fixture => {
  const { writeFakeCodexAppServerScript } = await fromRepo('packages/tests/src/testkit/codexAppServerRemoteHarness.ts');
  const executable = await writeFakeCodexAppServerScript({ dir: fixture.testDir,
    requestLogPath: join(fixture.testDir, 'codex-vendor.jsonl'), answerFromConfiguredResponses: true });
  return { ...await setupOpenCode(fixture), HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable,
    HAPPIER_CODEX_BACKEND_MODE: 'appServer' };
} });
