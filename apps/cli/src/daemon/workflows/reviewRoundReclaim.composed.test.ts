import { expect, it } from 'vitest';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  getActionSpec, type JsonValue, type WorkflowDefinitionV1,
} from '@happier-dev/protocol';
import { dispatchReviewSettlementAction } from '@happier-dev/protocol/actions/executor/review/settlement';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { createProductionWorkflowRunCoordinator, type WorkflowProductionExecutionDeps } from './production';
import { createWorkflowInvocationRecoveryFactWriter } from './recovery';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const accountId = 'account-1';
const machineId = 'machine-1';
const rootId = '2aaf1a39-4c48-4904-83a4-7eae318dfc2c';
const sizeId = '44444444-4444-4444-8444-444444444444';
const settleId = '33333333-3333-4333-8333-333333333333';
const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const reviewers = ['reviewer-1', 'reviewer-2'];
type Records = ReturnType<typeof createInMemoryReviewRecordPortV1>;

const outcome = (key: string, failed = false) => ({ key, runId: `run-${key}`, startedAt: 4, finishedAt: 8,
  ...(failed ? { outcome: 'failed' as const, errorCode: 'review_output_unavailable' }
    : { outcome: 'completed' as const, reviewOutcome: 'complete' as const, materialization: { kind: 'complete' as const } }) });

/** A Workflow whose daemon died while the round-end Action's answer was on its way, with a Fix step behind it. */
async function lostRoundEnd(failed = false, recoveringSize = false) {
  const records: Records = createInMemoryReviewRecordPortV1();
  const sizeReviewer = 'step-1-reviewer-1';
  const roster = recoveringSize ? [sizeReviewer] : reviewers;
  const start = (reviewId: string, newRound = false) => records.start({ reviewId, title: 'Review', subjectKind: 'comparison',
    sourceKind: 'workflow', reviewerIds: roster, startedAt: 1, ...(newRound ? { newRound } : {}) });
  const { reviewRound } = await start('review');
  const sizeBlock = 'step-1-reviewer-1-size-2';
  const sizeReceipt = { ...outcome(sizeReviewer), targetId: 'phone', tryIt: { v: 1,
    targets: [{ targetId: 'phone', kind: 'browser' }], scenarios: [], steps: [], recordings: [], notCovered: [],
  } };
  const settleInput: Record<string, JsonValue> = { reviewRound, reviewerResults: roster.map(key => ({
    reviewRound, reviewedFingerprint: null, commentIds: [], perEngineOutcome: [recoveringSize ? sizeReceipt : outcome(key, failed)] })) };
  const definition: WorkflowDefinitionV1 = { version: 1, defaults: {},
    inputs: [{ name: 'reviewRound', valueType: 'json', required: true }], blocks: [
      ...(recoveringSize ? [{ kind: 'step' as const, id: sizeBlock, input: [],
        document: { text: 'Try the saved filters', references: [], attachments: [] }, onFailure: { then: 'continue' as const },
        result: { kind: 'text' as const },
      }] : []),
      { kind: 'action', id: 'settle', actionId: 'review.settle_round', input: {
        reviewRound: { kind: 'input', name: 'reviewRound' }, reviewerResults: { kind: 'literal', value: settleInput.reviewerResults! } } },
      { kind: 'action', id: 'fix', actionId: 'review.apply', input: {
        reviewId: { kind: 'result', producer: { blockId: 'settle', scope: { kind: 'current' } }, path: ['reviewId'] },
        sessionId: { kind: 'literal', value: 'session-1' } } },
    ] };
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
      definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0, frozenChildren: {}, metadata: null,
      inputs: { reviewRound }, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      materializedLeaves: [...(recoveringSize ? [{ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root',
        blockId: sizeBlock, kind: 'step' as const, selection: {}, executionTarget: { kind: 'session' as const } }] : []),
        ...(['review.settle_round', 'review.apply'] as const).map((actionId, index) => ({
        authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: index ? 'fix' : 'settle', kind: 'action' as const,
        actionId, selection: {}, executionTarget: { kind: 'session' as const },
        actionContract: freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId)))! }))],
      source: { kind: 'inline' }, origin: { kind: 'direct' },
    } }));
  const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
      rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
  const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root ? rootId : settleId,
      sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'action',
      invocationPath: { blockId: root ? '$root' : 'settle', scope: [] }, attempt: '0', logicalInvocationRecordId: root ? rootId : settleId,
      ...(root ? {} : { execution: { kind: 'action' as const, actionId: 'review.settle_round', actionRequestId: 'settle',
        localInputId: 'settle', input: settleInput } }) } }));
  const kit = createWorkflowRunStorageTestkit({ runId, accountId, machineId, acceptedEnvelope, origin: { kind: 'direct' } });
  await kit.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
    rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
  const writer = () => createWorkflowInvocationRecoveryFactWriter({ accountId, run: kit.run(), parentAttempt: 0, storage: kit,
    encryption: { witness, runCrypto: { mode: 'plain' } } });
  if (recoveringSize) {
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: sizeId,
        sequence: '1', parentRecordId: rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: sizeBlock, scope: [] },
        attempt: '0', logicalInvocationRecordId: sizeId,
        execution: { kind: 'session', sessionId: 'size-session', localInputId: 'size-input' },
        input: { document: { text: 'Try the saved filters', references: [], attachments: [] }, input: [{ reviewRound }, {
          kind: 'review_session.v1', reviewerId: sizeReviewer, targetId: 'desktop',
          tryIt: { app: { url: 'https://ledger.example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }],
            chosenFeatures: [{ name: 'saved-filters', title: 'Saved filters', reason: 'Selected' }] },
        }] },
      } }));
    await kit.execute({ operation: 'invocations.admit', runId, expectedRevision: kit.run().revision, checkpointEnvelope,
      invocations: [{ id: sizeId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'admitting', contentEnvelope }] });
    const recovery = writer();
    const held = await recovery.readInvocation(sizeId);
    if (!held) throw new Error('The size was not admitted');
    await recovery.commitObservation(held, { kind: 'cancelled', code: 'stopped_by_person' });
    expect(await recovery.readInvocation(sizeId)).toMatchObject({ index: { lifecycle: 'failed' },
      progress: { reason: { code: 'stopped_by_person' } } });
    expect((await recovery.readInvocation(sizeId))?.progress.result).toBeUndefined();
  } else {
    await kit.execute({ operation: 'invocations.admit', runId, expectedRevision: kit.run().revision, checkpointEnvelope,
      invocations: [{ id: settleId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'admitting', contentEnvelope: seal(false) }] });
  }
  const finish = (round = reviewRound) => records.settle({ ...round, outcome: 'completed', finishedAt: 9,
    runs: [{ kind: 'workflow', runId }], reviewerOutcomes: reviewers.map(key => outcome(key, failed)) });
  const applied: unknown[] = [];
  const step = async () => (await createWorkflowInvocationRecoveryFactWriter({ accountId, run: kit.run(), parentAttempt: 0, storage: kit,
    encryption: { witness, runCrypto: { mode: 'plain' } } }).readInvocation(settleId))!;
  /** The next daemon claims the Run again, as after a crash. */
  const claimAgain = async () => {
    const execution: WorkflowProductionExecutionDeps = { credentials: { token: 'token', encryption: null }, serverId: 'server',
      machineAdmissionTransport: async () => { throw new Error('No Session input'); },
      resolveExistingSessionConversation: async () => { throw new Error('No Session'); },
      sessionInput: { enqueue: async () => { throw new Error('No Session input'); }, observe: async () => { throw new Error('No Session input'); } },
      detachedRun: { actionExecutor: { execute: async () => { throw new Error('No detached work'); },
        resolveReviewServices: async () => ({ records }) }, buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
      action: { buildContext: async input => buildWorkflowActionContext(input),
        observeRun: async () => { throw new Error('No Run'); },
        executor: { prepare: async (actionId, input, ctx) => ({ kind: 'ready', invocation: { run: async () => {
          if (actionId === 'review.settle_round') {
            if (!ctx) throw new Error('The claimed Run lacks Action context');
            return await dispatchReviewSettlementAction({ deps: { reviewRecords: () => records } as never, ctx, data: input });
          }
          if (actionId !== 'review.apply') throw new Error(`Started again: ${actionId}`);
          applied.push(input);
          return { ok: true, result: { status: 'prepared', prompt: 'Fix the findings', commentIds: ['finding-1'] } };
        } } }) as never } } };
    return await createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: kit,
      workspaceScm: { inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }), verifyRecordedWorkspace: async () => 'available' },
      execution, resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness }), isAcceptedAuthorizationCurrent: async () => true,
      onCommittedTransition: () => {}, onReviewEntered: () => {},
    })({ runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: witness, acceptedEnvelope });
  };
  return { records, reviewRound, start, finish, step, claimAgain, applied, kit };
}

it('takes the finished round as the lost answer and runs the Fix step behind it once', async () => {
  const run = await lostRoundEnd();
  await run.finish();
  const before = await run.records.read('review');
  expect(await run.claimAgain()).toMatchObject({ state: 'succeeded' });
  expect(await run.step()).toMatchObject({ index: { lifecycle: 'completed' }, progress: { result: run.reviewRound } });
  expect(await run.records.read('review')).toEqual(before);
  expect(run.applied).toEqual([{ reviewId: 'review', sessionId: 'session-1' }]);
});

it('finishes the round from the saved reviewer results when the request never arrived', async () => {
  const run = await lostRoundEnd();
  expect(await run.claimAgain()).toMatchObject({ state: 'succeeded' });
  expect((await run.records.read('review'))?.rounds.at(-1)).toMatchObject({ state: 'completed', runs: [{ kind: 'workflow', runId }],
    reviewerOutcomes: reviewers.map(reviewerId => ({ reviewerId, outcome: 'completed' })) });
  expect(run.applied).toHaveLength(1);
});

it('stops the Workflow with the round’s own failure when no reviewer brought a result', async () => {
  const run = await lostRoundEnd(true);
  await run.finish();
  expect(await run.claimAgain()).toMatchObject({ state: 'failed', reason: 'review_output_unavailable' });
  expect(run.applied).toEqual([]);
});

it('settles a person’s stop observed only by recovery alongside a sibling size receipt', async () => {
  const run = await lostRoundEnd(false, true);
  expect(await run.claimAgain()).toMatchObject({ state: 'succeeded' });
  expect((await run.records.read('review'))?.rounds[0]).toMatchObject({ state: 'partial', reviewerOutcomes: [{
    reviewerId: 'step-1-reviewer-1', reason: { errorCode: 'stopped_by_person' },
    tryIt: { targets: [{ targetId: 'phone' }, { targetId: 'desktop' }],
      notCovered: ['desktop — The tester did not return a readable Try it report.'],
      steps: [{ targetId: 'desktop', scenarioId: 'saved-filters', verdict: 'could_not_do' }],
    },
  }] });
});

it('never answers with a later round or another Review', async () => {
  const run = await lostRoundEnd();
  const other = await run.start('other-review');
  await run.finish();
  const later = await run.start('review', true);
  await run.claimAgain();
  expect((await run.step()).progress.result).toEqual({ ...run.reviewRound, reviewRunIds: reviewers.map(key => `run-${key}`) });
  expect((await run.records.read('review'))?.rounds.find(round => round.ordinal === later.reviewRound.roundOrdinal)?.state).toBe('running');
  expect((await run.records.read(other.reviewRound.reviewId))?.rounds.at(-1)?.state).toBe('running');
});

it('doesn’t settle the round as finished after Stop', async () => {
  const run = await lostRoundEnd();
  await run.kit.execute({ operation: 'cancel', runId, expectedRevision: run.kit.run().revision });
  await run.claimAgain();
  expect((await run.step()).index.lifecycle).not.toBe('completed');
  expect((await run.records.read('review'))?.rounds.at(-1)?.state).not.toBe('completed');
  expect(run.applied).toEqual([]);
});
