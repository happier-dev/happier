import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1,
  openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, getActionSpec,
} from '@happier-dev/protocol';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { REVIEW_SETTLE_ROUND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ArtifactEncryptionMaterialUnavailableError } from '@/api/artifacts/accountArtifactStore';
import { createSessionRecordFixture } from '@/testkit';
import { createProductionWorkflowRunCoordinator, type WorkflowProductionExecutionDeps } from './production';
import { resolveWorkflowSessionConversation } from './invocationRecoveryObserver';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { runObservedWorkflowSessionStartup } from './workflowSessionStartup';
import { buildWorkflowActionContext } from './workflowActionContext';

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const accountId = 'account-1';
const machineId = 'machine-1';
const rootRecordId = 'review-root';
const sessionId = 'c123456789012345678901234';
const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
afterEach(() => vi.restoreAllMocks());

describe('production Review round lifecycle', () => {
  it.each(['cancelled', 'cancelled_by_recovery', 'cancelled_after_review_deleted', 'cancelled_with_review_write_failure', 'cancelled_then_recovered',
    'cancelled_before_prepare', 'prepare_failed', 'failed', 'failed_with_review_write_failure', 'interrupted', 'outcome_uncertain',
    'partial_interrupted', 'partial_uncertain', 'resume_interrupted', 'resume_paused', 'waiting_for_review', 'session_review', 'reviewer_startup_lost'] as const)(
    'settles only terminal Review execution after %s, using the actual prepared round', async state => {
      const records = createInMemoryReviewRecordPortV1();
      const failedReviewWrite = state === 'cancelled_with_review_write_failure';
      const liveReviewWriteFailed = state === 'failed_with_review_write_failure';
      const reviewerFailed = state === 'failed' || liveReviewWriteFailed;
      const startupLost = state === 'reviewer_startup_lost';
      const creationKey = `workflow:${runId}:reviewer`;
      const recoveryReplay = state === 'cancelled_then_recovered';
      const retainedSessionCustody = failedReviewWrite || recoveryReplay;
      const partial = state === 'partial_interrupted' || state === 'partial_uncertain';
      const uncertain = state === 'outcome_uncertain' || state === 'partial_uncertain';
      const interrupted = state === 'interrupted' || state === 'partial_interrupted';
      const resume = state === 'resume_interrupted' || state === 'resume_paused';
      const { reviewRound: first } = await records.start({ reviewId: 'review', title: 'Review', subjectKind: 'comparison',
        sourceKind: 'workflow', reviewerIds: ['reviewer'], startedAt: 1 });
      const beforePrepare = state === 'cancelled_before_prepare';
      if (!beforePrepare) await records.settle({ ...first, outcome: 'completed', finishedAt: 2, runs: [],
        reviewerOutcomes: [{ key: 'reviewer', outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' } }] });
      const preparedRecord = beforePrepare ? undefined : await records.start({ reviewId: 'review', title: 'Review', subjectKind: 'comparison',
        sourceKind: 'workflow', reviewerIds: partial ? ['finished', 'reviewer', 'not-started'] : ['reviewer'], startedAt: 3, newRound: true,
        ...(state === 'prepare_failed' ? { workflowRunId: runId } : {}) });
      const prepared = preparedRecord?.reviewRound ?? first;
      const prepareFailed = state === 'prepare_failed';
      const sessionStep = retainedSessionCustody || reviewerFailed || interrupted || uncertain
        || state === 'resume_interrupted' || state === 'session_review' || startupLost;
      const resultContract = { kind: 'json' as const, schema: zodSchemaToJsonSchemaObject(ReviewStartTerminalValueV1Schema, { target: 'draft-7' }) };
      const definition: WorkflowDefinitionV1 = { version: 1,
        inputs: [{ name: 'reviewRound', valueType: 'json', required: true }], defaults: {}, blocks: [
          { kind: 'action', id: 'prepare', actionId: 'review.prepare_round', input: {} },
          ...(partial ? [{ kind: 'step' as const, id: 'finished', document: { text: 'Review', references: [], attachments: [] },
            input: [], result: resultContract }] : []),
          sessionStep
            ? { kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] },
              input: [], result: resultContract }
            : { kind: 'wait', id: 'human', document: { text: 'Continue', references: [], attachments: [] } },
          ...(startupLost ? [{ kind: 'action' as const, id: 'settle', actionId: REVIEW_SETTLE_ROUND_ACTION_ID_V1, input: {
            reviewRound: { kind: 'result' as const, producer: { blockId: 'prepare', scope: { kind: 'current' as const } }, path: ['reviewRound'] },
            reviewerResults: { kind: 'list' as const, items: [
              { kind: 'result' as const, producer: { blockId: 'review', scope: { kind: 'current' as const } }, path: [] },
            ] },
          } }] : []),
        ] };
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
          definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0, frozenChildren: {}, metadata: null,
          inputs: { reviewRound: first }, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
          materializedLeaves: [
            { authoredWorkspace: { kind: 'inherit' }, sourceKey: '$root', blockId: 'prepare', kind: 'action',
              actionId: 'review.prepare_round', selection: {}, executionTarget: { kind: 'session' } },
            ...(partial ? [{ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: 'finished', kind: 'step' as const,
              selection: {}, executionTarget: { kind: 'session' as const } }] : []),
            sessionStep
              ? { authoredWorkspace: { kind: 'inherit' }, sourceKey: '$root', blockId: 'review', kind: 'step',
                selection: startupLost ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } : {},
                executionTarget: { kind: 'session' } }
              : { authoredWorkspace: { kind: 'inherit' }, sourceKey: '$root', blockId: 'human', kind: 'wait',
                selection: {}, executionTarget: { kind: 'session' } },
            ...(startupLost ? [{ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: 'settle',
              kind: 'action' as const, actionId: REVIEW_SETTLE_ROUND_ACTION_ID_V1, selection: {}, executionTarget: { kind: 'session' as const },
              actionContract: freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(REVIEW_SETTLE_ROUND_ACTION_ID_V1)))!,
            }] : []),
          ], source: { kind: 'inline' }, origin: { kind: 'direct' },
        } }));
      const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId, acceptedEnvelope,
        origin: { kind: 'direct' }, invocationPageSize: 1 });
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: {
          kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: partial ? '4' : '3',
          frontier: { nextBlockOrdinal: beforePrepare || prepareFailed ? 0 : partial ? 2 : 1, paused: false },
        } }));
      const serialize = (id: string, sequence: string, parentRecordId: string | null, memberOrdinal: string,
        progress: Omit<WorkflowProgressEnvelopeV1, 'logicalInvocationRecordId'>) =>
        serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence,
            parentRecordId, memberOrdinal, attempt: '0' }, progress: { ...progress, logicalInvocationRecordId: id } }));
      await boundary.execute({ operation: 'initialize', runId, expectedRevision: 0, parentAttempt: 0,
        accountCurrentness: witness, checkpointEnvelope, rootInvocation: { id: rootRecordId,
          contentEnvelope: serialize(rootRecordId, '0', null, '0', { kind: 'happier.workflow-progress.v1',
            invocationPath: { blockId: '$root', scope: [] }, blockKind: 'root', attempt: '0' }) } });
      if (!beforePrepare) {
        await boundary.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, accountCurrentness: witness,
        expectedRevision: boundary.run().revision, checkpointEnvelope, invocations: [{ id: 'prepare', sequence: '1',
          parentRecordId: rootRecordId, memberOrdinal: '0', contentEnvelope: serialize('prepare', '1', rootRecordId, '0', {
            kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'prepare', scope: [] }, blockKind: 'action', attempt: '0',
            execution: { kind: 'action', actionId: 'review.prepare_round', localInputId: 'prepare', actionRequestId: 'prepare', input: {} },
            // A step that fails after it made its round has no answer that names the round.
            ...(prepareFailed ? { reason: { code: 'schema_mismatch' } }
              : { result: { reviewRound: prepared, newRoundCostConsent: null, retryFromRuns: {}, retainedExtension: true } }),
          }) }] });
        const prepareRow = boundary.rowById('prepare')!;
        prepareRow.index = { ...prepareRow.index, lifecycle: prepareFailed ? 'failed' : 'completed' };
      }
      if (partial) {
        await boundary.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, accountCurrentness: witness,
          expectedRevision: boundary.run().revision, checkpointEnvelope, invocations: [{ id: 'finished', sequence: '2',
            parentRecordId: rootRecordId, memberOrdinal: '1', contentEnvelope: serialize('finished', '2', rootRecordId, '1', {
              kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'finished', scope: [] }, blockKind: 'step', attempt: '0',
              execution: { kind: 'session', sessionId, localInputId: 'finished-input' },
              result: { reviewRound: prepared, reviewedFingerprint: null, commentIds: [], perEngineOutcome: [
                { key: 'finished', outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' },
                  quality: { score: 4, rationale: 'Reviewed successfully.' }, startedAt: 4, finishedAt: 8 },
              ] },
            }) }] });
        const finished = boundary.rowById('finished')!;
        finished.index = { ...finished.index, lifecycle: 'completed' };
      }
      if (sessionStep) {
        const sequence = partial ? '3' : '2';
        const memberOrdinal = partial ? '2' : '1';
        await boundary.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, accountCurrentness: witness,
          expectedRevision: boundary.run().revision, checkpointEnvelope, invocations: [{ id: 'reviewer', sequence,
            parentRecordId: rootRecordId, memberOrdinal, contentEnvelope: serialize('reviewer', sequence, rootRecordId, memberOrdinal, {
              kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'review', scope: [] }, blockKind: 'step', attempt: '0',
              ...(startupLost ? { execution: { kind: 'action' as const, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, actionRequestId: creationKey,
                localInputId: creationKey, input: { creationKey },
                awaitedOperations: [{ key: 'startup', serverId: 'server', machineId, operationId: 'startup-before-restart' }],
                output: { operation: { version: 1, operationId: 'startup-before-restart', revision: 1, state: 'running',
                  actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, scope: { accountId, machineId }, requestId: creationKey,
                  title: 'Create Session', cancellation: 'supported', createdAt: 1, startedAt: 1 } },
              } } : uncertain ? {} : { execution: { kind: 'session' as const, sessionId, localInputId: 'review-input' } }),
              workspace: { descriptor: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
              input: { document: { text: 'Review', references: [], attachments: [] }, input: [
                { reviewRound: prepared }, { kind: 'review_session.v1', reviewerId: 'reviewer' },
              ] },
              ...(reviewerFailed ? { reason: { code: 'missing_reference' } }
                : interrupted || uncertain ? { reason: { code: 'agent_isolation_unavailable' } } : {}),
            }) }] });
        const failed = boundary.rowById('reviewer')!;
        failed.index = { ...failed.index, lifecycle: reviewerFailed || interrupted ? 'failed'
          : uncertain ? 'outcome_uncertain' : 'running' };
      }
      if (state === 'cancelled' || state === 'cancelled_by_recovery' || state === 'cancelled_after_review_deleted' || retainedSessionCustody || beforePrepare) {
        const stopped = await boundary.execute({ operation: 'cancel', runId, expectedRevision: boundary.run().revision });
        expect(stopped).toMatchObject({ intent: 'cancel_requested' });
      }
      if (state === 'session_review') {
        const session = createSessionRecordFixture({ id: sessionId, machineId, active: true,
          encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: '/repo',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
          const path = new URL(String(url)).pathname;
          if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
            mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
          } };
          if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
          throw new Error(`Unexpected Session metadata read: ${path}`);
        });
      }
      if (startupLost) {
        vi.spyOn(axios, 'post').mockImplementation(async url => {
          expect(new URL(String(url)).pathname).toBe('/v2/sessions/lookup-by-tags');
          return { status: 200, data: { sessions: [] } };
        });
      }
      const replacement = createHostActionOperationRuntime({ serverId: 'server', machineId, resolveAccountId: async () => accountId });
      const unavailableReviewRecords = createReviewRecordPortV1({
        read: async () => { throw new ArtifactEncryptionMaterialUnavailableError(); },
        create: async () => { throw new Error('Review recovery cannot create a Review'); },
        update: async () => { throw new Error('An unopened Review cannot be updated'); },
      });
      let reviewAvailable = !liveReviewWriteFailed;
      const execution: WorkflowProductionExecutionDeps = { credentials: { token: 'token', encryption: null }, serverId: 'server',
        machineAdmissionTransport: async () => { throw new Error('Retained execution cannot admit new input'); },
        ...(startupLost ? { sessionStartup: input => runObservedWorkflowSessionStartup(input, {
          serverId: 'server', machineId, rpcContext: {}, observeExecution: async () => { throw new Error('A replacement cannot start the reviewer again'); },
          transport: () => { throw new Error('A replacement cannot spawn the reviewer again'); },
          observeOperation: target => replacement.handlers.getV2({ operationId: target.operationId }),
          cancelOperation: async () => {}, cleanupOnFailure: async () => {},
        }), action: {
          executor: createActionExecutor({ reviewRecords: () => records }),
          buildContext: async input => buildWorkflowActionContext(input),
          observeRun: async () => { throw new Error('Review settlement does not start a Run'); },
        } } : {}),
        resolveExistingSessionConversation: input => resolveWorkflowSessionConversation({ ...input, credentials: { token: 'token', encryption: null } }),
        sessionInput: { enqueue: async () => { throw new Error('Retained input must be observed'); }, observe: async () => ({
          ok: true, sessionId, localId: 'review-input', result: { kind: 'final_text',
            text: JSON.stringify({ reviewOutcome: 'complete', summary: 'Inspected', overviewMarkdown: 'Inspected',
              findings: [], questions: [], assumptions: [], commentIds: ['invented'] }) },
        }) },
        detachedRun: { actionExecutor: {
          execute: async () => { throw new Error('Retained execution cannot start native work'); },
          resolveReviewServices: async () => ({ records: reviewAvailable ? records : unavailableReviewRecords,
            comments: async () => { throw new Error('Empty findings cannot publish a comment'); } }),
        }, buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) } };
      const execute = vi.spyOn(boundary, 'execute');
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
        workspaceScm: { inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }), verifyRecordedWorkspace: async () => 'available' },
        execution, resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }), isAcceptedAuthorizationCurrent: async () => !resume,
        onCommittedTransition: () => {}, onReviewEntered: () => {} });
      const reviewServices = execution.detachedRun.actionExecutor.resolveReviewServices;
      const createRecovery = (resolveReviewServices = reviewServices) => createWorkflowRunRecoveryReader({
        resolveReviewServices, accountId, machineId,
        storage: { execute: async operation => operation.operation === 'recovery.list'
          ? { candidates: [{ run: boundary.run(), parentAttempt: 0 }] }
          : await boundary.execute(operation) },
        resolveAccountEncryption: async () => ({ kind: 'available', witness }),
        reconcileInvocation: async () => {
          if (!retainedSessionCustody) throw new Error('Only Prepare completed before Stop');
          return { kind: 'cancelled' };
        },
      });
      if (failedReviewWrite) {
        const root = boundary.rowById(rootRecordId)!.index;
        await boundary.execute({ operation: 'transition', runId, parentAttempt: 0, accountCurrentness: witness,
          expectedRevision: boundary.run().revision, state: 'cancelled', checkpointEnvelope, settleCustodyWhenClear: true,
          invocationTransitions: [{ id: root.id, expectedLifecycle: root.lifecycle,
            expectedContentRevision: root.contentRevision, lifecycle: 'cancelled' }],
        });
        const stopped = boundary.run();
        expect(stopped).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
        const reviewBeforeFailure = await records.read('review');
        const failingRecords = createReviewRecordPortV1({
          read: async reviewId => reviewId === prepared.reviewId ? preparedRecord!.updateHandle : null,
          create: async () => { throw new Error('Recovery cannot create a Review'); },
          update: async () => ({ ok: false, errorCode: 'version_mismatch' }),
        });
        let writeAvailable = false;
        const recover = createRecovery(async context => {
          const services = await reviewServices!(context);
          return { ...services, records: writeAvailable ? records : failingRecords };
        });
        await expect(recover('startup', undefined, runId)).rejects.toMatchObject({ code: 'version_mismatch' });
        expect(boundary.run()).toEqual(stopped);
        expect(await boundary.execute({ operation: 'wait', runId, conditions: ['terminal'] })).toMatchObject({
          observation: 'terminal', run: { state: 'cancelled', workflowCustodyState: 'pending' },
        });
        expect(boundary.rowById('reviewer')?.index.lifecycle).toBe('cancelled');
        expect(await records.read('review')).toEqual(reviewBeforeFailure);
        writeAvailable = true;
        await recover('reconnect', undefined, runId);
        expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
      } else if (state === 'cancelled_after_review_deleted') {
        const deleted = createReviewRecordPortV1({ read: async () => null,
          create: async () => { throw new Error('Recovery cannot create a Review'); },
          update: async () => { throw new Error('A deleted Review cannot be updated'); } });
        await createRecovery(async context => ({ ...await reviewServices!(context), records: deleted }))('control', undefined, runId);
        expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
        return;
      } else if (state === 'cancelled_by_recovery') {
        await createRecovery()('control', undefined, runId);
        expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
      } else {
        const coordinated = await coordinate({ runId, attempt: 0, expectedRevision: boundary.run().revision,
          accountCurrentness: witness, acceptedEnvelope, ...(resume ? { workflowResumeRequestedRevision: 1 } : {}) });
        expect(coordinated, JSON.stringify(coordinated)).toMatchObject({ state: state === 'session_review' ? 'succeeded'
          : beforePrepare || recoveryReplay ? 'cancelled' : prepareFailed || interrupted || state === 'resume_interrupted' ? 'interrupted'
          : reviewerFailed || startupLost ? 'failed' : uncertain ? 'outcome_uncertain' : state === 'resume_paused' ? 'paused' : state });
        if (liveReviewWriteFailed) {
          const ended = boundary.run();
          expect(coordinated).toMatchObject({ reason: 'missing_reference' });
          expect(ended).toMatchObject({ state: 'failed', workflowCustodyState: 'pending' });
          expect(execute.mock.calls.map(([operation]) => operation)).toContainEqual(
            expect.objectContaining({ operation: 'transition', state: 'failed', errorCode: 'missing_reference' }),
          );
          expect(await boundary.execute({ operation: 'wait', runId, conditions: ['terminal'] })).toMatchObject({
            observation: 'terminal', run: ended,
          });
          expect((await records.read('review'))?.rounds.at(-1)?.state).toBe('running');
          await expect(createRecovery()('startup', undefined, runId)).rejects.toMatchObject({
            code: 'artifact_encryption_material_unavailable',
          });
          expect(boundary.run()).toEqual(ended);
          reviewAvailable = true;
          await createRecovery()('reconnect', undefined, runId);
          expect(boundary.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
          expect((await records.read('review'))?.rounds.at(-1)?.state).toBe('failed');
          return;
        }
        if (recoveryReplay) {
          expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
          const settledReview = await records.read('review');
          expect(settledReview?.rounds.at(-1)).toMatchObject({ state: 'cancelled', runs: [{ kind: 'workflow', runId }] });
          const writesAfterStop = records.readTransportCounts().updates;
          await createRecovery()('reconnect', undefined, runId);
          expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
          expect(boundary.rowById('reviewer')?.index.lifecycle).toBe('cancelled');
          expect(await records.read('review')).toEqual(settledReview);
          expect(records.readTransportCounts().updates).toBe(writesAfterStop);
        }
      }
      const review = await records.read('review');
      const nonterminal = state === 'waiting_for_review' || state === 'session_review' || state === 'resume_paused';
      expect(review?.rounds.map(round => round.state)).toEqual(beforePrepare ? ['cancelled'] : ['completed', nonterminal ? 'running'
        : partial ? 'partial' : interrupted || uncertain || state === 'resume_interrupted' ? 'failed'
        : state === 'cancelled_by_recovery' || retainedSessionCustody ? 'cancelled' : prepareFailed || startupLost ? 'failed' : state]);
      expect(review?.rounds.at(-1)?.runs).toEqual(nonterminal ? [] : [{ kind: 'workflow', runId }]);
      if (prepareFailed) expect(review?.rounds.at(-1)?.reviewerOutcomes).toMatchObject([
        { reviewerId: 'reviewer', outcome: 'failed', reason: { run: 'launch_failed', errorCode: 'schema_mismatch' } },
      ]);
      if (state === 'failed' || interrupted || uncertain) {
        expect(review?.rounds.at(-1)?.reviewerOutcomes).toMatchObject([
          ...(partial ? [{ reviewerId: 'finished', outcome: 'completed', startedAt: 4, finishedAt: 8 }] : []),
          { reviewerId: 'reviewer', outcome: 'failed',
            reason: { run: 'failed', errorCode: state === 'failed' ? 'missing_reference' : 'agent_isolation_unavailable' } },
          ...(partial ? [{ reviewerId: 'not-started', outcome: 'failed' }] : []),
        ]);
        expect(records.readMetadata('review')?.state).toBe(partial ? 'partial' : 'failed');
        if (partial) expect(review?.rounds.at(-1)?.reviewerQuality).toEqual([
          { reviewerId: 'finished', score: 4, rationale: 'Reviewed successfully.' },
        ]);
      }
      if (startupLost) {
        expect(review?.rounds.at(-1)?.reviewerOutcomes).toMatchObject([
          { reviewerId: 'reviewer', outcome: 'failed', reason: { run: 'failed', errorCode: 'workflow_startup_owner_absent' } },
        ]);
        expect(boundary.run()).toMatchObject({ state: 'failed' });
        const next = await records.start({ reviewId: 'review', title: 'Review', subjectKind: 'comparison',
          sourceKind: 'workflow', reviewerIds: ['reviewer'], startedAt: 4, newRound: true });
        expect(next.reviewRound).not.toEqual(prepared);
        expect((await records.read('review'))?.rounds.map(round => round.state)).toEqual(['completed', 'failed', 'running']);
      }
      if (state === 'session_review') {
        const row = boundary.rowById('reviewer')!;
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
            sequence: row.index.sequence, parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
          envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
        expect(opened).toMatchObject({ kind: 'available', content: { result: { reviewRound: prepared, commentIds: [],
          perEngineOutcome: [{ key: 'reviewer', outcome: 'completed', materialization: { kind: 'complete' } }] } } });
      }
    });
});
