import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import { REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1 as compareStart, REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1 as compareGet, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readReviewWorkflowStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import type { ReviewBeforeAfterReadV1 } from '@happier-dev/protocol';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowReviewCaptureResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunStartRequestV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';

import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { serveLedger } from '../../fixtures/ledger-app/ledger';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startLedgerApp } from '../../src/testkit/ledgerApp';
import { createRunDirs } from '../../src/testkit/runDir';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitForApi } from '../../src/testkit/timing';

function requireResult(result: ActionExecuteResult, action: string) {
  if (!result.ok) throw new Error(`${action} refused: ${result.errorCode}`);
  return result.result;
}

function requireComparison(result: ActionExecuteResult, action: string) {
  if (!result.ok) throw new Error(`${action} refused: ${JSON.stringify(result)}`);
  return result.result;
}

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
  const { guest, guestId, ownerId, tester, capture, expectOpen } = await owner.withPersonActionClient(async execute => {
    const context = { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } as const };
    async function act(actionId: Parameters<typeof execute>[0], input: unknown, target = context.externalActionTarget) {
      const result = await execute(actionId, input, { externalActionTarget: target });
      if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
      return result.result;
    }

    const captured = ScmComparisonCaptureOutputSchema.parse(await act('scm.diffSummary.capture', {
      cwd: ledger.projectDir, source: { kind: 'revisionRange', baseOid: ledger.baseCommit, headOid: ledger.headCommit },
    }));
    if (!captured.success) throw new Error(captured.errorCode);
    const startTester = (operand?: string) => startSessionMcpAgent({
      testDir, directory: ledger.projectDir, daemonState: machine.daemon.state,
      executeAsPerson: execute, ledgerTryIt: { ...machine.target, operand, omitFinding: operand !== undefined },
    });
    const tester = await startTester();
    const otherTester = encryptionMode === 'plain' ? await startTester('Second tester?') : undefined;
    const testers = otherTester ? [tester, otherTester] : [tester];
    const reviewers = testers.map(({ sessionId }) => ({
      kind: 'session', session: { serverId: machine.target.serverId, sessionId },
    }));
    const started = readReviewWorkflowStartActionResultV1(await act('review.start', {
      target: { kind: 'detached' }, cwd: ledger.projectDir, comparisonId: captured.comparison.id,
      instructions: 'Try the saved filter before and after reload.', reviewers, reviewCommentAuthorIntent: 'open',
      steps: [{ kind: 'try', instructions: 'Check the filter after saving and after reloading Ledger.',
        reviewers: reviewers.map(reviewer => ({ ...reviewer, targetIds: ['ledger'] })),
        tryIt: { app: { url: ledger.url }, targets: [
          { targetId: 'ledger', kind: 'browser', viewport: { width: 1280, height: 799 } },
        ] },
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

    const { serversDir } = resolveCliHomeStoragePaths(machine.homeDir);
    const credentials = decodeStoredCredentials(JSON.parse(await readFile(join(serversDir, machine.cliServerId, 'access.key'), 'utf8')));
    if (!credentials) throw new Error('Ledger fixture Account credentials unavailable');
    const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
      createCredentialedAccountArtifactStore(credentials),
    ));
    const record = await runWithServerHttpBaseUrl(home.server.baseUrl, () => records.read(reviewId));
    const outcomes = record?.rounds.find(round => round.ordinal === roundOrdinal)?.reviewerOutcomes;
    expect(get, JSON.stringify(outcomes?.map(({ reviewerId, outcome, reason }) => ({ reviewerId, outcome, reason: reason?.errorCode }))))
      .toMatchObject({ review: { reviewId, state: 'completed' }, contentArtifact: { id: reviewId } });
    const report = outcomes?.find(item => item.reviewerId === 'step-1-reviewer-1')?.tryIt;
    expect(report).toMatchObject({
      appOrigin: new URL(ledger.url).origin,
      targets: [{ targetId: 'ledger', machineId: machine.target.machineId, viewport: { width: 1280, height: 799 } }],
      steps: [
        { stepId: 'save', verdict: 'passed', actions: expect.arrayContaining([expect.objectContaining({ actionId: 'browser.automation.check' })]) },
        { stepId: 'reload', verdict: 'failed', observed: expect.stringContaining('All invoice statuses'),
          actions: expect.arrayContaining([
            expect.objectContaining({ actionId: 'browser.automation.reload' }),
            expect.objectContaining({ actionId: 'browser.automation.check' }),
          ]),
          moments: expect.arrayContaining([expect.objectContaining({ chapterId: expect.any(String) })]) },
        { stepId: 'compare-reload', verdict: 'passed' },
        { stepId: 'invoices', verdict: 'passed' },
        { stepId: 'protected-pin', verdict: 'passed' },
        { stepId: 'after-protected-pin', verdict: 'passed' },
        { stepId: 'viewport-width', verdict: 'passed' },
        { stepId: 'private-pin', verdict: 'passed' },
        { stepId: 'private-input', verdict: 'passed' },
      ],
      recordings: [{ sessionId: tester.sessionId, coverage: 'complete', mediaRef: expect.any(Object) }],
    });
    expect(report?.sourceTurn).toMatchObject({ sessionId: tester.sessionId });
    const pinActions = report?.steps.find(step => step.stepId === 'private-pin')?.actions ?? [];
    const keyActions = pinActions.filter(action => action.actionId === 'browser.automation.press');
    expect(keyActions).toHaveLength(4);
    for (const action of keyActions) {
      expect(action.withheldOperand).toEqual({ protection: 'unobserved' });
      expect(action.input).toBeUndefined();
    }
    const protectedActions = report?.steps.find(step => step.stepId === 'protected-pin')?.actions ?? [];
    expect(protectedActions).toEqual(expect.arrayContaining([expect.objectContaining({
      actionId: 'browser.automation.type', withheldOperand: { protection: 'protected', locator: '#private-pin' },
    })]));
    for (const action of protectedActions) expect(action.input).toBeUndefined();
    const privateActions = report?.steps.find(step => step.stepId === 'private-input')?.actions;
    expect.soft(privateActions).toMatchObject([
      { actionId: 'browser.automation.type', withheldOperand: { protection: 'unobserved' } },
      { actionId: 'browser.automation.check', withheldOperand: { protection: 'unobserved' } },
      { actionId: 'browser.automation.navigate', withheldOperand: { protection: 'unobserved' }, input: { url: new URL(ledger.url).origin } },
    ]);

    const originalHistory = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId: started.workflow.runId, includeContent: true,
    }));
    expect(originalHistory.invocationDetails?.some(({ progress }) => JSON.stringify(progress).includes('private-input')))
      .toBe(true);

    const guest = await home.createAccount('ledger-review-guest', encryptionMode === 'plain' ? { encryptionMode: 'plain' } : {});
    const guestRecords = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(
      createCredentialedAccountArtifactStore(guest.credentials, { serverIdentityId: home.serverId,
        getAccountEncryptionMode: async () => encryptionMode }),
    ));
    const ownerId = readAccountIdFromToken(owner.auth.token);
    const guestId = readAccountIdFromToken(guest.auth.token);
    if (!ownerId || !guestId) throw new Error('Review sharing fixture identity unavailable');
    await setUsername(home.server.baseUrl, owner.auth.token, 'ledger_review_owner');
    await setUsername(home.server.baseUrl, guest.auth.token, 'ledger_review_guest');
    await addFriend(home.server.baseUrl, owner.auth.token, guestId);
    await addFriend(home.server.baseUrl, guest.auth.token, ownerId);
    const sharing = await execute('artifact.access.grants.set', {
      artifactId: reviewId, principal: { kind: 'account', accountId: guestId }, accessLevel: 'view',
    });
    expect(sharing.ok).toBe(true);
    const shared = await runWithServerHttpBaseUrl(home.server.baseUrl, () => guestRecords.read(reviewId));
    expect(shared?.rounds.find(round => round.ordinal === roundOrdinal)
      ?.reviewerOutcomes?.find(item => item.reviewerId === 'step-1-reviewer-1')?.tryIt?.steps)
      .toEqual(expect.arrayContaining([expect.objectContaining({ stepId: 'private-input', verdict: 'passed' })]));
    for (const [source, payload] of [['owner Review', record], ['original Run', originalHistory], ['shared Review', shared]] as const) {
      const body = JSON.stringify(payload);
      for (const operand of ['AC/DC?', 'bluebird', 'redkite', JSON.stringify('4729')]) {
        expect(body.includes(operand), source).toBe(false);
      }
    }

    const comments = ReviewCommentListResponseV1Schema.parse(await act('reviews.comments.list', { reviewId }));
    expect(comments.items).toEqual(expect.arrayContaining([expect.objectContaining({
      evidence: expect.arrayContaining([{ kind: 'tryIt', reviewId, roundOrdinal, reviewerId: 'step-1-reviewer-1',
        scenarioId: 'saved-filters', stepId: 'reload', targetId: 'ledger', occurrence: 1, attempt: 1 }],
      ),
    })]));
    const capture = {
      kind: 'review', reviewId, roundOrdinal, reviewerId: 'step-1-reviewer-1',
      scenarios: [{ scenarioId: 'exact-input', targetId: 'ledger', attempt: 1 }],
    };
    const savedFilters = WorkflowReviewCaptureResultV1Schema.parse(await act('workflow.definition.capture', {
      ...capture, scenarios: [{ scenarioId: 'saved-filters', targetId: 'ledger', attempt: 1 }],
    })).drafts[0];
    expect(savedFilters?.definition?.blocks[0]?.id).toBe('open_app');
    expect(savedFilters?.definition?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'action', actionId: 'browser.automation.check', name: 'Save the Open filter' }),
      expect.objectContaining({ kind: 'action', actionId: 'browser.automation.check', name: 'Reload Ledger' }),
    ]));
    const { drafts } = WorkflowReviewCaptureResultV1Schema.parse(await act('workflow.definition.capture', capture));
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    expect(draft.definition?.purpose).toBe('test');
    expect(draft.definition?.blocks[0]?.id).toBe('open_app');
    expect(draft.unresolved).toEqual([]);
    const { definition, proposedOperands } = draft;
    if (!definition || !proposedOperands) throw new Error('Ledger capture did not propose a Test with operands');
    expect(proposedOperands.filter(proposal => proposal.value === 'AC/DC?')).toHaveLength(2);
    expect(proposedOperands.filter(proposal => proposal.requestId.startsWith('ledger-pin-key-'))
      .map(proposal => proposal.value)).toEqual(['4', '7', '2', '9']);
    expect(JSON.stringify(definition)).not.toContain('AC/DC?');

    const expectOpen = (result: unknown) => {
      const [opened] = WorkflowReviewCaptureResultV1Schema.parse(result).drafts;
      expect(opened?.unresolved).toContainEqual(expect.objectContaining({
        stepId: 'private-input', reason: 'session_operand_unavailable',
      }));
      expect(opened?.proposedOperands ?? []).toEqual([]);
      expect(JSON.stringify(opened)).not.toContain('AC/DC?');
    };
    const guestCli = await guest.actionsFromAccountCli();
    const guestCapture = await guestCli.execute('workflow.definition.capture', capture);
    expect(guestCapture.ok).toBe(true);
    if (guestCapture.ok) expectOpen(guestCapture.result);

    if (otherTester) {
      expect(outcomes?.find(item => item.reviewerId === 'step-1-reviewer-2')?.tryIt?.sourceTurn)
        .toMatchObject({ sessionId: otherTester.sessionId });
      const other = WorkflowReviewCaptureResultV1Schema.parse(await act('workflow.definition.capture', {
        ...capture, reviewerId: 'step-1-reviewer-2',
      })).drafts[0];
      expect(other?.proposedOperands).toContainEqual(expect.objectContaining({
        requestId: 'ledger-exact-input', value: 'Second tester?',
      }));
    }

    const replayActions = new Set(walkWorkflowBlocks(definition.blocks)
      .flatMap(block => block.kind === 'action' ? [block.actionId] : []));
    for (const actionId of replayActions) {
      expect(await act('actions.policy.set', { actionId, audience: 'agent', mode: 'allowed' })).toMatchObject({ mode: 'allowed' });
    }
    const proposedDefaults = new Map(proposedOperands.map(({ inputName, value, inputValue }) => [inputName, inputValue ?? value]));
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(await act('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: draft.name },
      definition: { ...definition, inputs: definition.inputs.map(field => proposedDefaults.has(field.name)
        ? { ...field, required: false, default: proposedDefaults.get(field.name) } : field) },
    }));
    expect(saved.definition.inputs.map(field => field.default)).toEqual(expect.arrayContaining([
      'AC/DC?', expect.objectContaining({ kind: 'value', value: 'AC/DC?' }),
      expect.objectContaining({ kind: 'value', value: '4729' }),
    ]));
    await home.claimHomeOwner(owner);
    const opened = OpenProjectResultV1Schema.parse(await act('projects.open', {
      ...machine.target, source: { kind: 'folder', path: ledger.projectDir }, materialization: { kind: 'attach' },
    }));
    if (opened.kind !== 'opened') throw new Error(`Ledger Project did not open: ${opened.kind}`);
    const projectTarget = { ...context.externalActionTarget, project: { machineId: machine.target.machineId,
      directory: opened.directory, workspaceRefId: opened.workspace.workspaceId } };
    const replay = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', WorkflowRunStartRequestV1Schema.parse({
      runId: randomUUID(), source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
      executionTarget: { kind: 'detached_run' },
      inputs: { app_url: ledger.url },
    }), projectTarget));
    const replayed = await act('workflow.run.wait', { runId: replay.run.id, conditions: ['terminal'] });
    const replayHistory = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
      runId: replay.run.id, includeContent: true,
    }));
    expect(replayed, JSON.stringify(replayHistory.invocationDetails?.map(({ progress }) => ({
      block: progress.invocationPath.blockId, reason: progress.reason?.code,
    })))).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
    const replayChecks = definition.blocks.filter(block => block.kind === 'action' && block.actionId === 'browser.automation.check');
    expect(replayChecks.map(block => block.name)).toEqual(['Check the page width', 'Enter the PIN', 'Enter form values']);
    for (const block of replayChecks) {
      expect(replayHistory.invocationDetails?.find(({ progress }) =>
        progress.invocationPath.blockId === block.id)?.progress.result).toMatchObject({ check: { met: true } });
    }

    if (otherTester) {
      const retry = readReviewWorkflowStartActionResultV1(await act('review.new_round', {
        runId: started.workflow.runId, reviewerIds: [capture.reviewerId],
      }));
      if (!retry) throw new Error('Ledger reviewer retry did not start');
      expect(await act('workflow.run.wait', { runId: retry.workflow.runId, conditions: ['terminal'] }))
        .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
      const later = WorkflowReviewCaptureResultV1Schema.parse(await act('workflow.definition.capture', {
        ...capture, roundOrdinal: roundOrdinal + 1,
      })).drafts[0];
      expect(later?.proposedOperands).toContainEqual(expect.objectContaining({
        requestId: 'ledger-exact-input', value: 'AC/DC? (retry)',
      }));
      await otherTester.stop();
    }
    return { guest, guestId, ownerId, tester, capture, expectOpen };
  });
  expect(guestId).not.toBe(ownerId);
  const address = { reviewId: capture.reviewId, roundOrdinal: capture.roundOrdinal, reviewerId: capture.reviewerId };
  const baseFile = join(testDir, 'ledger-base.json');
  await writeFile(baseFile, ledger.baseData);
  const closedBase = await serveLedger(baseFile);
  await closedBase.stop();
  const base = await serveLedger(baseFile);
  onTestFinished(() => base.stop());
  expect(new URL(base.url).origin).not.toBe(new URL(ledger.url).origin);
  const start = (baseUrl: string) => ({ ...address, baseUrl, machineId: machine.target.machineId, cwd: ledger.projectDir });

  async function readComparison(execute: Parameters<Parameters<typeof guest.withPersonActionClient>[0]>[0]) {
    return requireComparison(await execute(compareGet, address), 'open Before/After comparison') as ReviewBeforeAfterReadV1;
  }
  const reload = { scenarioId: 'saved-filters', stepId: 'reload', targetId: 'ledger', occurrence: 1, attempt: 1 };
  const compareReload = { ...reload, stepId: 'compare-reload' };
  const invoices = { scenarioId: 'invoice-list', stepId: 'invoices', targetId: 'ledger', occurrence: 1, attempt: 1 };
  const protectedPin = { scenarioId: 'protected-input', stepId: 'protected-pin', targetId: 'ledger', occurrence: 1, attempt: 1 };
  const afterProtectedPin = { ...protectedPin, stepId: 'after-protected-pin' };
  const failedRunId = await owner.withPersonActionClient(async execute => {
    const failed = requireComparison(await execute(compareStart, start(closedBase.url)), 'start comparison against an unreachable base');
    expect(failed).toMatchObject({ runId: expect.any(String), baseUrl: closedBase.url });
    const { runId } = failed as { runId: string };
    expect(requireResult(await execute('workflow.run.wait', { runId, conditions: ['terminal'] }),
      'wait for unreachable base')).toMatchObject({ observation: 'terminal' });
    expect(WorkflowRunGetResultV1Schema.parse(requireResult(
      await execute('workflow.run.get', { runId }), 'open the owner’s unreachable-base Run')).run)
      .toMatchObject({ id: runId, ownerAccountId: ownerId });
    const opened = await readComparison(execute);
    expect(opened.base).toMatchObject({ url: closedBase.url, revision: null, run: { id: runId } });
    expect.soft(opened.steps.find(step => step.address.scenarioId === invoices.scenarioId && step.address.stepId === invoices.stepId))
      .toMatchObject({ address: invoices, before: { kind: 'unavailable', reason: 'workflow_not_set_up' },
        after: { kind: 'session_recording' } });
    return runId;
  });

  const replay = await owner.withPersonActionClient(async execute => requireComparison(
    await execute(compareStart, start(base.url)), 'start the comparison as the source Session owner'));
  expect(replay).toMatchObject({ runId: expect.any(String), baseUrl: base.url });
  const { runId } = replay as { runId: string };
  expect(runId).not.toBe(failedRunId);

  const settled = await owner.withPersonActionClient(async execute => {
    const run = WorkflowRunGetResultV1Schema.parse(requireResult(await execute('workflow.run.get', { runId }), 'open the ordinary Run'));
    expect(run.run).toMatchObject({ id: runId, ownerAccountId: ownerId });
    expect(requireResult(await execute('workflow.run.wait', { runId, conditions: ['terminal'] }), 'wait for the good base'))
      .toMatchObject({ observation: 'terminal', run: { state: 'failed' } });
    const history = WorkflowInvocationListResultV1Schema.parse(requireResult(await execute('workflow.run.invocations.list', {
      runId, includeContent: true,
    }), 'read the base replay history'));
    const scenarioBlock = run.authoredDefinition.blocks.find(block => block.kind === 'parallel');
    expect(scenarioBlock).toMatchObject({ kind: 'parallel', failurePolicy: 'collect_outcomes', maxConcurrent: 1 });
    if (scenarioBlock?.kind !== 'parallel') throw new Error('Comparison did not retain its scenario branches');
    expect(scenarioBlock.branches).toHaveLength(4);
    const authoredActions = walkWorkflowBlocks(run.authoredDefinition.blocks).filter(block => block.kind === 'action');
    const authoredChecks = authoredActions.filter(block => block.actionId === 'browser.automation.check');
    expect(authoredChecks.length).toBeGreaterThan(0);
    for (const check of authoredChecks) expect(check.onFailure).toEqual({ then: 'continue' });
    const replayedType = authoredActions.find(block => block.name === 'Save the Open filter'
      && block.actionId === 'browser.automation.type');
    expect(replayedType).toBeDefined();
    expect(history.invocationDetails?.find(row => row.progress.invocationPath.blockId === replayedType?.id))
      .toMatchObject({ index: { lifecycle: 'completed' },
        progress: { execution: { kind: 'action', actionId: 'browser.automation.type' } } });
    const viewportCheck = authoredChecks.find(block => block.name === 'Check the page width');
    expect(viewportCheck).toBeDefined();
    expect(history.invocationDetails?.find(row => row.progress.invocationPath.blockId === viewportCheck?.id))
      .toMatchObject({ index: { lifecycle: 'completed' }, progress: { result: { check: { met: true } } } });
    const compareReloadCheck = authoredChecks.find(block => block.name === 'Check the reloaded list');
    const compareReloadWait = authoredActions.find(block => block.name === 'Check the reloaded list'
      && block.actionId === 'browser.automation.waitFor');
    expect(compareReloadCheck).toBeDefined();
    expect(compareReloadWait).toBeDefined();
    expect(history.invocationDetails?.find(row => row.progress.invocationPath.blockId === compareReloadCheck?.id))
      .toMatchObject({ index: { lifecycle: 'failed' }, progress: { result: { check: { met: false } } } });
    expect(history.invocationDetails?.find(row => row.progress.invocationPath.blockId === compareReloadWait?.id))
      .toMatchObject({ index: { lifecycle: 'completed' } });
    let opened: ReviewBeforeAfterReadV1 | undefined;
    await waitForApi(async () => {
      opened = await readComparison(execute);
      return ['reload', 'invoices'].every(stepId =>
        opened?.steps.find(step => step.address.stepId === stepId)?.before.kind === 'workflow_film');
    }, { failFast: true, context: 'both the failed and fully passing scenarios publish their retained films' });
    if (!opened) throw new Error('Comparison was not reopened');
    return opened;
  });
  expect(settled.base).toMatchObject({ url: base.url, revision: null, run: { id: runId, state: 'failed' } });
  for (const address of [{ ...reload, stepId: 'save' }, reload, compareReload, invoices]) {
    expect.soft(settled.steps.find(step => step.address.scenarioId === address.scenarioId && step.address.stepId === address.stepId))
      .toMatchObject({ address, before: { kind: 'workflow_film' },
        after: { kind: 'session_recording', sessionId: tester.sessionId } });
  }
  for (const address of [protectedPin, afterProtectedPin]) {
    expect.soft(settled.steps.find(step => step.address.scenarioId === address.scenarioId && step.address.stepId === address.stepId))
      .toMatchObject({ address, before: { kind: 'unavailable', reason: 'protected_operand' } });
  }
  const save = settled.steps.find(step => step.address.stepId === 'save');
  const reloaded = settled.steps.find(step => step.address.stepId === 'reload');
  if (save?.before.kind !== 'workflow_film' || reloaded?.before.kind !== 'workflow_film'
    || save.after.kind !== 'session_recording' || reloaded.after.kind !== 'session_recording') {
    throw new Error('The saved filter steps did not retain both picture moments');
  }
  expect(save.before.atMs).toBeLessThan(reloaded.before.atMs);
  expect(save.after.atMs).toBeLessThan(reloaded.after.atMs);
  expect(await owner.withPersonActionClient(readComparison)).toEqual(settled);

  const filmUrl = new URL(`/v3/workflow-runs/${runId}/files/${reloaded.before.download.blobId}`, home.server.baseUrl);
  const downloaded = await fetch(filmUrl, { headers: { Authorization: `Bearer ${owner.auth.token}` } });
  expect(downloaded.status).toBe(200);
  expect((await downloaded.arrayBuffer()).byteLength).toBeGreaterThan(0);
  expect((await fetch(filmUrl, { headers: { Authorization: `Bearer ${guest.auth.token}` } })).status).toBe(404);
  // A computer refuses a person without access to it, before the Review is asked.
  const outsider = await home.createAccount('ledger-review-outsider', encryptionMode === 'plain' ? { encryptionMode: 'plain' } : {});
  for (const person of [guest, outsider]) {
    await person.withPersonActionClient(async execute => {
      const denied = await execute(compareStart, start(base.url));
      expect.soft(denied, JSON.stringify(denied)).toMatchObject({ ok: false, errorCode: 'access_denied' });
    });
  }
  await owner.withPersonActionClient(async execute => {
    expect(requireResult(await execute('machines.access.grant.set', {
      ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass: 'full',
    }), 'grant access to the installed Account’s Machine')).toMatchObject({ kind: 'saved' });
    if (encryptionMode === 'e2ee') expect(requireResult(await execute('machines.access.prepareKeys', machine.target),
      'prepare Machine keys for the requester')).toEqual({ kind: 'prepared' });
  });
  const runIds = async (execute: Parameters<typeof readComparison>[0]) => WorkflowRunListResultV1Schema.parse(requireResult(
    await execute('workflow.run.list', {}), 'list requester Runs')).runs.map(item => item.id).sort();
  await guest.withPersonActionClient(async execute => {
    const before = await runIds(execute);
    const denied = await execute(compareStart, start(base.url));
    // The encrypted App refuses before lending a key. Plain reaches the Review writer.
    expect(denied).toMatchObject({ ok: false,
      errorCode: encryptionMode === 'e2ee' ? 'review_record_unavailable' : 'artifact_view_only',
    });
    expect(await runIds(execute)).toEqual(before);
  });
  await owner.withPersonActionClient(async execute => {
    requireResult(await execute('artifact.access.grants.set', {
      artifactId: address.reviewId, principal: { kind: 'account', accountId: guestId }, accessLevel: 'edit',
    }), 'grant Review edit access');
  });

  const encryptedGuestRunId = encryptionMode === 'e2ee' ? await guest.withPersonActionClient(async execute => {
    const before = await runIds(execute);
    const failed = requireComparison(await execute(compareStart, start(closedBase.url)), 'press Before/After as the encrypted guest');
    expect(failed).toMatchObject({ runId: expect.any(String), baseUrl: closedBase.url });
    const first = failed as { runId: string };
    expect(requireResult(await execute('workflow.run.wait', { runId: first.runId, conditions: ['terminal'] }),
      'wait for the first encrypted guest Run')).toMatchObject({ observation: 'terminal' });

    const actionRequestId = randomUUID();
    const press = () => execute(compareStart, start(base.url), { actionRequestId });
    const started = requireComparison(await press(), 'press Before/After again as the encrypted guest');
    expect(started).toMatchObject({ runId: expect.any(String), baseUrl: base.url });
    const { runId } = started as { runId: string };
    expect(runId).not.toBe(first.runId);
    expect(requireComparison(await press(), 'replay the encrypted guest’s second press')).toEqual(started);
    expect(WorkflowRunGetResultV1Schema.parse(requireResult(
      await execute('workflow.run.get', { runId }), 'open the encrypted guest’s Run')).run)
      .toMatchObject({ id: runId, ownerAccountId: guestId });
    expect(requireResult(await execute('workflow.run.wait', { runId, conditions: ['terminal'] }),
      'wait for the encrypted guest’s Run')).toMatchObject({ observation: 'terminal' });
    expect(await runIds(execute)).toEqual([...before, first.runId, runId].sort());
    return runId;
  }) : undefined;
  if (encryptedGuestRunId) {
    await guest.withPersonActionClient(async execute => {
      await waitForApi(async () => {
        const reopened = await readComparison(execute);
        expect(reopened.base).toMatchObject({ url: base.url, revision: null, run: { id: encryptedGuestRunId } });
        const pictures = reopened.steps.find(step => step.address.scenarioId === invoices.scenarioId && step.address.stepId === invoices.stepId);
        return pictures?.before.kind === 'workflow_film' && pictures.after.kind === 'session_recording';
      }, { failFast: true, context: 'the encrypted guest reopens both sides of their saved comparison' });
    });
    await owner.withPersonActionClient(async execute => {
      const reopened = await readComparison(execute);
      expect(reopened.base).toMatchObject({ kind: 'unavailable', reason: 'run_not_found' });
      expect(reopened.steps.find(step => step.address.scenarioId === invoices.scenarioId && step.address.stepId === invoices.stepId))
        .toMatchObject({ address: invoices, before: { kind: 'unavailable', reason: 'run_not_found' },
          after: { kind: 'session_recording' } });
    });
  }

  if (encryptionMode === 'plain') await guest.withPersonActionClient(async execute => {
    const unavailable = await readComparison(execute);
    expect(unavailable.base).toMatchObject({ kind: 'unavailable', reason: 'run_not_found' });
    expect(unavailable.steps.find(step => step.address.scenarioId === reload.scenarioId && step.address.stepId === reload.stepId))
      .toMatchObject({ address: reload, before: { kind: 'unavailable', reason: 'run_not_found' },
        after: { kind: 'session_recording' } });
  });
  const guestRunId = encryptionMode === 'plain' ? await guest.withPersonActionClient(async execute => {
    const failed = requireComparison(await execute(compareStart, start(closedBase.url)), 'start comparison against an unreachable base');
    expect(failed).toMatchObject({ runId: expect.any(String), baseUrl: closedBase.url });
    const { runId } = failed as { runId: string };
    expect(requireResult(await execute('workflow.run.wait', { runId, conditions: ['terminal'] }),
      'wait for unreachable base')).toMatchObject({ observation: 'terminal' });
    expect(WorkflowRunGetResultV1Schema.parse(requireResult(
      await execute('workflow.run.get', { runId }), 'open the guest’s Run')).run)
      .toMatchObject({ id: runId, ownerAccountId: guestId });
    const opened = await readComparison(execute);
    expect(opened.base).toMatchObject({ url: closedBase.url, revision: null, run: { id: runId } });
    expect.soft(opened.steps.find(step => step.address.scenarioId === invoices.scenarioId && step.address.stepId === invoices.stepId))
      .toMatchObject({ address: invoices, before: { kind: 'unavailable', reason: 'workflow_not_set_up' },
        after: { kind: 'session_recording' } });
    return runId;
  }) : undefined;
  if (guestRunId !== undefined) expect(guestRunId).not.toBe(runId);

  await owner.withPersonActionClient(async execute => {
    requireResult(await execute('session.stop', { sessionId: tester.sessionId }), 'stop source Session');
    requireResult(await execute('session.archive', { sessionId: tester.sessionId }), 'archive source Session');
    expectOpen(requireResult(await execute('workflow.definition.capture', capture), 'open capture after archive'));
    requireResult(await execute('session.delete', { sessionId: tester.sessionId }), 'delete source Session');
    expectOpen(requireResult(await execute('workflow.definition.capture', capture), 'open capture after deletion'));
  });
});
