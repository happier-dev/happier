import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import { readReviewWorkflowStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { BROWSER_RECORDING_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/recordingActionIds';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { WorkflowReviewCaptureResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startLedgerApp } from '../../src/testkit/ledgerApp';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';

const run = createRunDirs({ runLabel: 'review-try-it-ledger' });
let ledger: Awaited<ReturnType<typeof startLedgerApp>>;

beforeAll(async () => {
  ledger = await startLedgerApp();
});

afterAll(async () => { await ledger?.stop(); });

it.each(['plain', 'e2ee'] as const)('keeps Ledger checks, recording and finding in the %s Review', async encryptionMode => {
  const testDir = run.testDir(encryptionMode);
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(encryptionMode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: {
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      ...(encryptionMode === 'plain' ? {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      } : {}),
    },
  });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount(`ledger-${encryptionMode}`,
    encryptionMode === 'plain' ? { encryptionMode: 'plain' } : {});
  const machine = await home.enrollDaemon(owner, { workspaceDir: ledger.projectDir });
  await owner.withPersonActionClient(async execute => {
    const context = { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } as const };
    async function act(actionId: Parameters<typeof execute>[0], input: unknown) {
      const result = await execute(actionId, input, context);
      if (!result.ok) throw new Error(`${actionId}: ${result.errorCode}`);
      return result.result;
    }

    const captured = ScmComparisonCaptureOutputSchema.parse(await act('scm.diffSummary.capture', {
      cwd: ledger.projectDir, source: { kind: 'revisionRange', baseOid: ledger.baseCommit, headOid: ledger.headCommit },
    }));
    if (!captured.success) throw new Error(captured.errorCode);
    const tester = await startSessionMcpAgent({
      testDir, directory: ledger.projectDir, daemonState: machine.daemon.state,
      executeAsPerson: execute, ledgerTryIt: machine.target,
    });
    // The person grants Browser and recording Actions to this tester's Session through the normal owner.
    for (const actionId of [
      'browser.view.open', 'browser.automation.navigate', 'browser.automation.type', 'browser.automation.click',
      BROWSER_RECORDING_ACTION_IDS_V1.start, BROWSER_RECORDING_ACTION_IDS_V1.stop,
    ]) {
      expect(await act('actions.policy.set', {
        actionId, audience: 'agent', session: { sessionId: tester.sessionId }, mode: 'allowed',
      })).toMatchObject({ mode: 'allowed' });
    }
    const reviewer = { kind: 'session', session: { serverId: machine.target.serverId, sessionId: tester.sessionId } };
    const started = readReviewWorkflowStartActionResultV1(await act('review.start', {
      target: { kind: 'detached' }, cwd: ledger.projectDir, comparisonId: captured.comparison.id,
      instructions: 'Try the saved filter before and after reload.', reviewers: [reviewer], reviewCommentAuthorIntent: 'open',
      steps: [{ kind: 'try', instructions: 'Check the filter after saving and after reloading Ledger.',
        reviewers: [{ ...reviewer, targetIds: ['ledger'] }],
        tryIt: { app: { url: ledger.url }, targets: [{ targetId: 'ledger', kind: 'browser' }] },
      }],
    }));
    if (!started?.reviewRound) throw new Error('Try it start did not admit its Review round');
    const { reviewId, roundOrdinal } = started.reviewRound;
    const waited = await act('workflow.run.wait', { runId: started.workflow.runId, conditions: ['terminal'] });
    const fixtureFailure = (await readFile(join(testDir, 'fake-claude.jsonl'), 'utf8')).split('\n')
      .find(line => line.includes('"type":"ledger_try_it_failure"'));
    expect(waited, fixtureFailure ?? JSON.stringify(waited)).toMatchObject({
      observation: 'terminal', run: { state: 'succeeded' },
    });
    const get = ReviewGetResponseV1Schema.parse(await act('review.get', { reviewId, includeContentArtifact: true }));
    expect(get).toMatchObject({ review: { reviewId, state: 'completed' }, contentArtifact: { id: reviewId } });

    const { serversDir } = resolveCliHomeStoragePaths(machine.homeDir);
    const credentials = decodeStoredCredentials(JSON.parse(await readFile(join(serversDir, machine.cliServerId, 'access.key'), 'utf8')));
    if (!credentials) throw new Error('Ledger fixture Account credentials unavailable');
    const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
      createCredentialedAccountArtifactStore(credentials),
    ));
    const record = await runWithServerHttpBaseUrl(home.server.baseUrl, () => records.read(reviewId));
    const report = record?.rounds.find(round => round.ordinal === roundOrdinal)?.reviewerOutcomes?.[0]?.tryIt;
    expect(report).toMatchObject({
      targets: [{ targetId: 'ledger', machineId: machine.target.machineId }],
      steps: [
        { stepId: 'save', verdict: 'passed', actions: expect.arrayContaining([expect.objectContaining({ actionId: 'browser.automation.check' })]) },
        { stepId: 'reload', verdict: 'failed', observed: expect.stringContaining('All invoice statuses'),
          actions: expect.arrayContaining([expect.objectContaining({ actionId: 'browser.automation.check' })]),
          moments: expect.arrayContaining([expect.objectContaining({ chapterId: expect.any(String) })]) },
      ],
      recordings: [{ sessionId: tester.sessionId, coverage: 'complete', mediaRef: expect.any(Object) }],
    });
    const comments = ReviewCommentListResponseV1Schema.parse(await act('reviews.comments.list', { reviewId }));
    expect(comments.items).toEqual(expect.arrayContaining([expect.objectContaining({
      evidence: expect.arrayContaining([{ kind: 'tryIt', reviewId, roundOrdinal, reviewerId: 'step-1-reviewer-1',
        scenarioId: 'saved-filters', stepId: 'reload', targetId: 'ledger', occurrence: 1, attempt: 1 }],
      ),
    })]));
    const { drafts } = WorkflowReviewCaptureResultV1Schema.parse(await act('workflow.definition.capture', {
      kind: 'review', reviewId, roundOrdinal, reviewerId: 'step-1-reviewer-1',
      scenarios: [{ scenarioId: 'saved-filters', targetId: 'ledger', attempt: 1 }],
    }));
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    expect(draft.definition?.purpose).toBe('test');
    expect(draft.definition?.blocks.map(block => block.id)).toEqual(['open_app']);
    expect(draft.definition?.alwaysAtEnd?.[0]).toMatchObject({ actionId: 'browser.view.close' });
    expect([...new Set(draft.unresolved.map(step => step.stepId))]).toEqual(['save', 'reload']);
  });
});
