import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1,
  openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, getActionSpec,
} from '@happier-dev/protocol';
import { isTerminalWorkflowInvocationLifecycleV1, WORKFLOW_INVOCATION_LIFECYCLES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { ActionIdSchema, REVIEW_SETTLE_ROUND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createWorkflowAccountRunActionOwner, materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import type { ReadReviewTryItViewFacts } from './reviewTryItReport';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createDeferred } from '@/testkit/async/deferred';
import { logger } from '@/ui/logger';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ArtifactEncryptionMaterialUnavailableError } from '@/api/artifacts/accountArtifactStore';
import { createSessionRecordFixture } from '@/testkit';
import { createProductionWorkflowRunCoordinator, type WorkflowProductionExecutionDeps } from './production';
import { createWorkflowInvocationRecoveryObserver, resolveWorkflowSessionConversation } from './invocationRecoveryObserver';
import { createWorkflowRunRecoveryReader } from './recovery';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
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
  it.each(['native cancellation', 'computer unavailable'] as const)('settles an active App exploration after Stop with %s', async stop => {
    const computerUnavailable = stop === 'computer unavailable';
    const repo = await mkdtemp(join(tmpdir(), 'happier-explored-app-'));
    onTestFinished(() => rm(repo, { recursive: true, force: true }));
    await mkdir(join(repo, '.happier/app'), { recursive: true });
    await writeFile(join(repo, '.happier/app/browse-customers.md'),
      '# Browse customers\n\nYou know it works when all customers are listed\n\n## The way in\n\n1. Choose Customers\n');
    await writeFile(join(repo, '.happier/app/half-written.md'), 'No title yet');
    const records = createInMemoryReviewRecordPortV1();
    const reviewerId = 'explorer';
    const { reviewRound } = await records.start({ reviewId: 'live-review', title: 'Review', subjectKind: 'comparison',
      sourceKind: 'workflow', reviewerIds: [reviewerId], startedAt: 1, workflowRunId: runId });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [
      { name: 'reviewRound', valueType: 'json', required: true },
    ], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    blocks: [{ kind: 'step', id: reviewerId, document: { text: 'Explore the app', references: [], attachments: [] },
      input: [{ kind: 'literal', value: { reviewRound } }, { kind: 'literal', value: { kind: 'review_session.v1', reviewerId,
        tryIt: { exploreApp: true, app: { url: 'https://ledger.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }] },
      } }], result: { kind: 'json', schema: {} },
    }] };
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
      source: { kind: 'inline' }, inputs: { reviewRound }, machineId, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: repo, checkoutRootPath: repo } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
    }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
    }));
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, acceptedEnvelope, origin: { kind: 'direct' }, state: 'claimed' });
    const session = createSessionRecordFixture({ id: sessionId, machineId, active: true,
      encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: repo,
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
    let invocationRecordId: string | undefined;
    let askedOfTester = '';
    let lifecycleWhenReadingEvidence: string | undefined;
    let nativeTerminal = false;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (path === `/v1/sessions/${sessionId}/turns`) {
        lifecycleWhenReadingEvidence = invocationRecordId && storage.rowById(invocationRecordId)?.index.lifecycle;
        return { status: 200, data: { v: 1, sessionId, updatedAt: 8,
          turns: nativeTerminal ? [{ turnId: 'explore-turn', status: 'cancelled', startedAt: 2, updatedAt: 8, terminalAt: 8,
            workflowInvocation: { runId, invocationRecordId },
            transcriptAnchors: { startUserMessageSeq: 2, userMessageSeqs: [2], startSeqInclusive: 2, endSeqInclusive: 7 } }] : [],
        } };
      }
      if (path === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { hasMore: false, messages: [{
        id: 'feature-post', seq: 4, createdAt: 4, content: { t: 'plain', v: {
          role: 'agent', meta: { runtimeTurnId: 'explore-turn' }, content: {
            type: 'event', id: 'feature-event', data: { type: 'worker-report', appFeature: {
              page: { name: 'filter-invoices', title: 'Filter invoices', way: ['Choose Open'], tests: [] },
              evidence: { requestId: 'saw-invoices', targetId: 'desktop' },
            } },
          },
        } },
      }] } };
      throw new Error(`Unexpected Session read: ${path}`);
    });
    const observing = createDeferred();
    const draining = createDeferred();
    const terminal = createDeferred();
    const controller = new AbortController();
    const readTryItView = vi.fn<ReadReviewTryItViewFacts>(async () => ({ actions: [], recordings: [] }));
    const actionExecutor = createActionExecutor({ reviewRecords: () => records });
    const execution: WorkflowProductionExecutionDeps = {
      credentials: { token: 'token', encryption: null }, serverId: 'server', readTryItView,
      machineAdmissionTransport: async () => { throw new Error('Session input uses the Session transport fixture'); },
      resolveExistingSessionConversation: async () => null, sessionStartup: async () => ({ sessionId }),
      sessionInput: {
        enqueue: async ({ workflow, text }) => {
          askedOfTester = text;
          invocationRecordId = workflow.invocationRecordId;
          return { status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(workflow) };
        },
        observe: async ({ localId, signal, onInputMaterialized }) => {
          if (signal) {
            await onInputMaterialized?.(Date.now());
            observing.resolve();
            if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            return { ok: false, code: 'cancelled' };
          }
          draining.resolve();
          await terminal.promise;
          nativeTerminal = true;
          return { ok: true, sessionId, localId, result: { kind: 'cancelled', message: 'Stopped by the person' } };
        },
        cancel: async () => computerUnavailable
          ? { kind: 'turn_cancel_unavailable', code: 'session_input_cancel_unavailable' } : { kind: 'turn_cancel_requested' },
      },
      action: { executor: actionExecutor, buildContext: async params => buildWorkflowActionContext(params),
        observeRun: async () => { throw new Error('Review settlement must not launch a child Run'); } },
      detachedRun: { actionExecutor: { ...actionExecutor, resolveReviewServices: async () => ({ records }) },
        buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) },
    };
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage, execution,
      resolveAccountEncryption: async () => ({ kind: 'available', witness }),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: { inspectLocation: async () => ({ inspection: { rootPath: repo } }), verifyRecordedWorkspace: async () => 'available' },
      onCommittedTransition: () => {}, onReviewEntered: () => {},
    });
    const running = coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
      accountCurrentness: witness, acceptedEnvelope, signal: controller.signal });
    const whileRunning = async (reached: Promise<void>) => {
      await Promise.race([reached, running.then(outcome => {
        throw new Error(`The Run ended before the explorer reached the Stop boundary: ${JSON.stringify(outcome)}`);
      })]);
    };
    try {
      await whileRunning(observing.promise);
      await expect(storage.execute({ operation: 'cancel', runId, expectedRevision: storage.run().revision }))
        .resolves.toMatchObject({ intent: 'cancel_requested' });
      controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      if (!computerUnavailable) {
        await whileRunning(draining.promise);
        expect((await records.read(reviewRound.reviewId))?.rounds[0]?.state).toBe('running');
        expect(readTryItView).not.toHaveBeenCalled();
      }
    } finally {
      controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      terminal.resolve();
      await running;
    }
    expect(await running).toMatchObject({ state: 'cancelled' });
    // The tester may not be able to read the project's files, so the saved map comes with its task.
    expect(askedOfTester).toContain('{"name":"browse-customers","title":"Browse customers","way":["Choose Customers"],"worksWhen":"all customers are listed"}');
    expect(askedOfTester).toContain('{"name":"half-written"}');
    const row = invocationRecordId && storage.rowById(invocationRecordId);
    if (!row) throw new Error('The explorer did not admit its input');
    const round = (await records.read(reviewRound.reviewId))?.rounds[0];
    expect(round?.state).toBe('cancelled');
    if (computerUnavailable) {
      expect(isTerminalWorkflowInvocationLifecycleV1(row.index.lifecycle)).toBe(false);
      expect(storage.run().workflowCustodyState).toBe('pending');
      expect(readTryItView).not.toHaveBeenCalled();
    } else {
      expect(row.index.lifecycle).toBe('cancelled');
      expect(lifecycleWhenReadingEvidence).toBe('cancelled');
      expect(readTryItView).toHaveBeenCalledWith(
        { browserSessionId: sessionId, viewId: reviewTryItViewIdV1(reviewRound, reviewerId, 'desktop', row.index.id) },
        { finishRecording: true },
      );
      expect(round?.reviewerOutcomes).toMatchObject([{ reviewerId, outcome: 'cancelled', tryIt: {
        sourceTurn: { sessionId, invocationRecordId: row.index.id, startSeqInclusive: 2, endSeqInclusive: 7 },
        scenarios: [{ scenarioId: 'filter-invoices' }],
      } }]);
    }
  });

  it.each(['open', 'settled after daemon restart'] as const)(
    'refuses a second paid start when a failed reviewer is retried in a round that is %s', async timing => {
      const records = createInMemoryReviewRecordPortV1();
      const reviewerIds = ['first-reviewer', 'second-reviewer'];
      const { reviewRound } = await records.start({ reviewId: 'retry-review', title: 'Review', subjectKind: 'comparison',
        sourceKind: 'workflow', reviewerIds, startedAt: 1, workflowRunId: runId });
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [
        { name: 'reviewRound', valueType: 'json', required: true },
        { name: WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1, valueType: 'json', required: false },
      ], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'parallel', id: 'reviewers', failurePolicy: 'collect_outcomes',
        branches: reviewerIds.map((id): Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'parallel' }>['branches'][number] => ({ id: `branch-${id}`, blocks: [{ kind: 'step', id,
          document: { text: 'Review the changes', references: [], attachments: [] },
          input: [{ kind: 'literal', value: { reviewRound } }, { kind: 'literal', value: { kind: 'review_session.v1', reviewerId: id } }],
          result: { kind: 'json', schema: {} },
        }] })),
      }, { kind: 'action', id: 'settle', actionId: REVIEW_SETTLE_ROUND_ACTION_ID_V1, input: {
        reviewRound: { kind: 'literal', value: reviewRound },
        reviewerResults: { kind: 'list', items: [{ kind: 'result',
          producer: { scope: { kind: 'current' }, blockId: 'reviewers' }, path: [] }] },
      } }] };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, context: {
        source: { kind: 'inline' }, inputs: { reviewRound }, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
      }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
      }));
      const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, acceptedEnvelope, origin: { kind: 'direct' }, state: 'claimed' });
      const siblingStarted = createDeferred();
      const finishSibling = createDeferred();
      const sessions: string[] = [];
      const starts: { sessionId: string; localId: string; invocationId: string }[] = [];
      const secondSessionId = 'c987654321098765432109876';
      const observe: NonNullable<WorkflowProductionExecutionDeps['sessionInput']>['observe'] = async ({ sessionId: observed, localId }) => {
        if (observed === secondSessionId) await finishSibling.promise;
        const httpStatus = observed === secondSessionId ? 422 : 400;
        const runtimeIssueV1: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed',
          source: 'agent_session_error', code: 'agent_startup_transport_failed', occurredAt: 3,
          sanitizedPreview: `The provider refused this request (HTTP ${httpStatus}).`,
          failureCause: { code: 'agent_startup_transport_failed', phase: 'client_start',
            failureReason: 'unclassified_provider_error', httpStatus },
        };
        return { ok: true, sessionId: observed, localId, result: { kind: 'fulfilled', outcome: { kind: 'failed', runtimeIssueV1 } } };
      };
      const actionExecutor = createActionExecutor({ reviewRecords: () => records });
      const resolveReviewServices = async () => ({ records });
      const resolveAccountEncryption = async () => ({ kind: 'available' as const, witness });
      const execution: WorkflowProductionExecutionDeps = {
        credentials: { token: 'token', encryption: null }, serverId: 'server',
        machineAdmissionTransport: async () => { throw new Error('Session input uses the Session transport fixture'); },
        resolveExistingSessionConversation: async () => null,
        sessionStartup: async () => {
          const id = [sessionId, secondSessionId][sessions.length] ?? `unexpected-session-${sessions.length}`;
          sessions.push(id);
          return { sessionId: id };
        },
        sessionInput: {
          enqueue: async ({ sessionId: admitted, workflow }) => {
            const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
            starts.push({ sessionId: admitted, localId, invocationId: workflow.invocationRecordId });
            if (admitted === secondSessionId) siblingStarted.resolve();
            return { status: 'accepted', localId };
          }, observe,
        },
        action: { executor: actionExecutor, buildContext: async params => buildWorkflowActionContext(params),
          observeRun: async () => { throw new Error('Review settlement must not launch a child Run'); } },
        detachedRun: { actionExecutor: { ...actionExecutor, resolveReviewServices },
          buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) },
      };
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage, execution,
        resolveAccountEncryption, resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        isAcceptedAuthorizationCurrent: async () => true,
        workspaceScm: { inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }), verifyRecordedWorkspace: async () => 'available' },
        onCommittedTransition: () => {}, onReviewEntered: () => {},
      });
      const reader = () => createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, resolveEncryption: resolveAccountEncryption,
        normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('A plain Account needs no keys'); },
        definitions: { get: async () => { throw new Error('The accepted Review already has its definition'); } }, storage });
      const context = { surface: 'ui' as const, authority: 'present_user' as const, callerPermissionMode: 'yolo' as const };
      const assertRetryRefused = async () => {
        const failed = starts.find(start => start.sessionId === sessionId);
        if (!failed) throw new Error('The first reviewer did not start');
        const owner = reader();
        const invocation = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
          actionId: 'workflow.run.invocations.get', input: { runId, invocationId: failed.invocationId }, context,
        })).invocation;
        expect(invocation.index.lifecycle).toBe('failed');
        expect(invocation.progress.result).toMatchObject({ reviewRound,
          perEngineOutcome: [{ key: invocation.progress.invocationPath.blockId, outcome: 'failed',
            runtimeIssueV1: { failureCause: { httpStatus: 400 } } }] });
        const before = storage.run();
        const oldRows = storage.rows().map(row => row.index);
        expect(invocation.recoveryAvailability?.retry).toEqual({ kind: 'unavailable', reason: 'run_not_interrupted' });
        await expect(owner.execute({ actionId: 'workflow.run.invocations.retry', context, input: { runId,
          expectedRevision: before.revision, invocation: { recordId: failed.invocationId },
          causalInvocationIds: [failed.invocationId], conversation: 'fresh_agent', input: { kind: 'original' },
        } })).rejects.toMatchObject({ code: 'ineligible_state' });
        expect(storage.run()).toEqual(before);
        expect(storage.rows().map(row => row.index)).toEqual(oldRows);
        expect(starts).toHaveLength(2);
      };
      const running = coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
        acceptedEnvelope, accountCurrentness: witness });
      try {
        await Promise.race([siblingStarted.promise, running.then(outcome => {
          throw new Error(`The Run ended before both reviewers started: ${JSON.stringify(outcome)}`);
        })]);
        const failed = starts.find(start => start.sessionId === sessionId);
        if (!failed) throw new Error('The first reviewer did not admit its input');
        await vi.waitFor(() => expect(storage.rowById(failed.invocationId)?.index.lifecycle).toBe('failed'));
        if (timing === 'open') {
          expect(storage.run().state).toBe('running');
          const open = await records.read(reviewRound.reviewId);
          expect(open?.rounds).toMatchObject([{ state: 'running' }]);
          expect(open?.rounds[0]?.reviewerOutcomes ?? []).toHaveLength(0);
          await assertRetryRefused();
        }
      } finally {
        finishSibling.resolve();
        await running;
      }
      expect(await running).toMatchObject({ state: 'failed' });
      const settled = await records.read(reviewRound.reviewId);
      expect(settled?.rounds).toHaveLength(1);
      expect(settled?.rounds[0]).toMatchObject({ state: 'failed' });
      const outcomes = settled?.rounds[0]?.reviewerOutcomes;
      expect(outcomes?.map(outcome => ({ reviewerId: outcome.reviewerId, outcome: outcome.outcome })))
        .toEqual(reviewerIds.map(reviewerId => ({ reviewerId, outcome: 'failed' })));
      expect(outcomes?.map(outcome => outcome.reason?.runtimeIssue?.failureCause?.httpStatus).sort()).toEqual([400, 422]);
      expect(records.readTransportCounts().updates).toBe(1);
      if (timing === 'settled after daemon restart') {
        const reconcileInvocation = vi.fn(createWorkflowInvocationRecoveryObserver({ credentials: execution.credentials,
          actionExecutor: execution.detachedRun.actionExecutor, machineId, observeSession: observe }));
        const listRecovery = vi.fn(() => ({ candidates: storage.run().workflowCustodyState === 'settled'
          ? [] : [{ run: storage.run(), parentAttempt: 0 }] }));
        const recover = createWorkflowRunRecoveryReader({ accountId, machineId, resolveAccountEncryption, resolveReviewServices, reconcileInvocation,
          storage: { execute: async operation => operation.operation === 'recovery.list'
            ? listRecovery()
            : await storage.execute(operation) } });
        await recover('startup');
        expect(listRecovery).toHaveBeenCalled();
        expect(reconcileInvocation).not.toHaveBeenCalled();
        await assertRetryRefused();
        expect(await records.read(reviewRound.reviewId)).toEqual(settled);
        expect(records.readTransportCounts().updates).toBe(1);
      }
      expect(sessions).toHaveLength(2);
      expect(starts).toHaveLength(2);
      expect(new Set(starts.map(start => start.localId)).size).toBe(2);
    },
  );

  it.each(['cancelled', 'cancelled_by_recovery', 'cancelled_after_review_deleted', 'stopped_exploration', 'stopped_exploration_browser_unavailable',
    'stopped_exploration_transcript_unavailable', 'stopped_exploration_session_deleted', 'stopped_exploration_abort_transcript', 'stopped_exploration_abort_browser',
    'cancelled_with_review_write_failure', 'cancelled_then_recovered',
    'cancelled_before_prepare', 'prepare_failed', 'later_prepare_failed', 'failed', 'failed_with_review_write_failure', 'failed_with_invocation_list_failure', 'interrupted', 'outcome_uncertain',
    'partial_interrupted', 'partial_uncertain', 'resume_interrupted', 'resume_paused', 'waiting_for_review', 'session_review', 'recovered_session_review', 'reviewer_startup_lost'] as const)(
    'settles only terminal Review execution after %s, using the actual prepared round', async state => {
      const records = createInMemoryReviewRecordPortV1();
      const failedReviewWrite = state === 'cancelled_with_review_write_failure';
      const liveReviewWriteFailed = state === 'failed_with_review_write_failure';
      const invocationListFailed = state === 'failed_with_invocation_list_failure';
      const reviewerFailed = state === 'failed' || liveReviewWriteFailed || invocationListFailed;
      const recoveredSessionReview = state === 'recovered_session_review';
      const originSessionId = 'c987654321098765432109876';
      const requester = { serverId: 'server', accountId };
      const requesterWorkAttributionV1 = { ...requester, machineId, installationId: 'requester-installation' };
      const startupLost = state === 'reviewer_startup_lost';
      const creationKey = `workflow:${runId}:reviewer`;
      const recoveryReplay = state === 'cancelled_then_recovered';
      const browserUnavailable = state === 'stopped_exploration_browser_unavailable';
      const transcriptUnavailable = state === 'stopped_exploration_transcript_unavailable';
      const sessionDeleted = state === 'stopped_exploration_session_deleted';
      const abortTranscript = state === 'stopped_exploration_abort_transcript';
      const abortBrowser = state === 'stopped_exploration_abort_browser';
      const recoveryAbort = new AbortController();
      const abortReason = new Error('Review recovery stopped');
      const stoppedExploration = state === 'stopped_exploration' || browserUnavailable || transcriptUnavailable || sessionDeleted
        || abortTranscript || abortBrowser;
      const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
      const retainedSessionCustody = failedReviewWrite || recoveryReplay || stoppedExploration;
      const reviewInputId = stoppedExploration
        ? deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: 'reviewer' }) : 'review-input';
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
        ...(state === 'prepare_failed' || state === 'later_prepare_failed' ? { workflowRunId: runId } : {}) });
      const prepared = preparedRecord?.reviewRound ?? first;
      const laterPrepareFailed = state === 'later_prepare_failed';
      const prepareFailed = state === 'prepare_failed' || laterPrepareFailed;
      const sessionStep = retainedSessionCustody || reviewerFailed || interrupted || uncertain
        || state === 'resume_interrupted' || state === 'session_review' || recoveredSessionReview || startupLost;
      const resultContract = { kind: 'json' as const, schema: zodSchemaToJsonSchemaObject(ReviewStartTerminalValueV1Schema, { target: 'draft-7' }) };
      const definition: WorkflowDefinitionV1 = { version: 1,
        inputs: [{ name: 'reviewRound', valueType: 'json', required: true }], defaults: {}, blocks: [
          ...(laterPrepareFailed ? [{ kind: 'action' as const, id: 'earlier-prepare', actionId: 'review.prepare_round' as const, input: {} }] : []),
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
          authorization: { principal: recoveredSessionReview ? { kind: 'session', sessionId: originSessionId } : { kind: 'host' },
            admittedPermissionCeiling: 'default' },
          materializedLeaves: [
            ...(laterPrepareFailed ? [{ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: '$root', blockId: 'earlier-prepare', kind: 'action' as const,
              actionId: 'review.prepare_round' as const, selection: {}, executionTarget: { kind: 'session' as const } }] : []),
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
          ], source: { kind: 'inline' }, origin: { kind: 'direct', ...(recoveredSessionReview ? { originSessionId,
            actionPolicy: { surface: 'agent', authority: 'account_automation' },
            actionRequestAttributionV1: { requestRef: runId, requester, persona: { serverId: requester.serverId, sessionId: originSessionId }, origin: null },
          } : {}) },
        } }));
      const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId, acceptedEnvelope,
        origin: { kind: 'direct' }, invocationPageSize: 1 });
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: {
          kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: partial ? '4' : '3',
          frontier: { nextBlockOrdinal: beforePrepare || state === 'prepare_failed' ? 0 : partial ? 2 : 1, paused: false },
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
        if (laterPrepareFailed) {
          await boundary.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, accountCurrentness: witness,
            expectedRevision: boundary.run().revision, checkpointEnvelope, invocations: [{ id: 'earlier-prepare', sequence: '1',
              parentRecordId: rootRecordId, memberOrdinal: '0', contentEnvelope: serialize('earlier-prepare', '1', rootRecordId, '0', {
                kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'earlier-prepare', scope: [] }, blockKind: 'action', attempt: '0',
                execution: { kind: 'action', actionId: 'review.prepare_round', localInputId: 'earlier-prepare', actionRequestId: 'earlier-prepare', input: {} },
                result: { reviewRound: first, retryFromRuns: {} },
              }) }] });
          const earlierPrepare = boundary.rowById('earlier-prepare')!;
          earlierPrepare.index = { ...earlierPrepare.index, lifecycle: 'completed' };
        }
        const prepareSequence = laterPrepareFailed ? '2' : '1';
        const prepareOrdinal = laterPrepareFailed ? '1' : '0';
        await boundary.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, accountCurrentness: witness,
        expectedRevision: boundary.run().revision, checkpointEnvelope, invocations: [{ id: 'prepare', sequence: prepareSequence,
          parentRecordId: rootRecordId, memberOrdinal: prepareOrdinal, contentEnvelope: serialize('prepare', prepareSequence, rootRecordId, prepareOrdinal, {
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
              } } : uncertain ? {} : { execution: { kind: 'session' as const, sessionId, localInputId: reviewInputId } }),
              workspace: { descriptor: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
              input: { document: { text: 'Review', references: [], attachments: [] }, input: [
                { reviewRound: prepared }, { kind: 'review_session.v1', reviewerId: 'reviewer',
                  ...(stoppedExploration ? { tryIt: { exploreApp: true, app: { url: 'https://ledger.test' },
                    targets: [{ targetId: 'desktop', kind: 'browser' }] } } : {}) },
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
      if (state === 'session_review' || recoveredSessionReview || stoppedExploration) {
        const session = createSessionRecordFixture({ id: sessionId, machineId, active: true,
          encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: '/repo',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } }) });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
          const path = new URL(String(url)).pathname;
          if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
            mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
          } };
          if (path === `/v2/sessions/${sessionId}`) return sessionDeleted
            ? { status: 404, data: {} } : { status: 200, data: { session } };
          if (stoppedExploration && path === `/v1/sessions/${sessionId}/turns`) return { status: 200, data: {
            v: 1, sessionId, updatedAt: 8, turns: [{ turnId: 'explore-turn', status: 'cancelled',
              startedAt: 2, updatedAt: 8, terminalAt: 8, workflowInvocation: { runId, invocationRecordId: 'reviewer' },
              transcriptAnchors: { startUserMessageSeq: 2, userMessageSeqs: [2], startSeqInclusive: 2, endSeqInclusive: 7 } }],
          } };
          if (stoppedExploration && path === `/v1/sessions/${sessionId}/messages`) {
            if (abortTranscript) recoveryAbort.abort(abortReason);
            if (transcriptUnavailable || abortTranscript) return { status: 500, data: {} };
            const post = (seq: number, name: string) => ({ id: 'post-' + seq, seq, createdAt: seq,
              content: { t: 'plain', v: { role: 'agent', meta: { runtimeTurnId: 'explore-turn' }, content: {
                type: 'event', id: 'event-' + seq, data: { type: 'worker-report', appFeature: {
                  page: { name, title: 'Filter invoices', way: ['Choose Open'], tests: [] },
                  evidence: { requestId: 'saw-invoices', targetId: 'desktop' },
                  picture: { kind: 'request', requestId: 'saw-invoices', crop: { x: 0, y: 0, width: 160, height: 100 } },
                } },
              } } },
            });
            return { status: 200, data: { hasMore: false, messages: [post(1, 'earlier'), post(4, 'filter-invoices'), post(9, 'later')] } };
          }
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
      const commentWrites: unknown[] = [];
      const createBatch: NonNullable<NonNullable<ActionExecutorDeps['reviewCommentAction']>['createBatch']> =
        async items => items.map(({ input, principal }) => {
          commentWrites.push({ input, principal });
          const { authorIntent, clientMutationId, appearance, ...fields } = input;
          return { ok: true, replayed: false, comment: ReviewCommentV1Schema.parse({
            ...fields, v: 1, id: 'stored-finding', threadId: 'stored-finding', accountId, bodyVersion: 1,
            author: { kind: 'agent', agentId: 'claude', sessionId },
            state: 'proposed', flags: {}, dispositions: {}, edits: [], transitions: [],
            createdAt: 1, updatedAt: 1, serverRevision: 1,
          }) };
        });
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
            comments: Object.assign(async () => { throw new Error('Unexpected individual comment request'); }, { createBatch }) }),
        }, buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) } };
      const readTryItView = vi.fn<ReadReviewTryItViewFacts>(async view => {
        if (abortBrowser) recoveryAbort.abort(abortReason);
        if (browserUnavailable || abortBrowser) throw new Error('The recording cannot be saved');
        expect(view.browserSessionId).toBe(sessionId);
        expect(view.viewId).toBe(reviewTryItViewIdV1(prepared, 'reviewer', 'desktop', 'reviewer'));
        return {
          actions: [{ requestId: 'saw-invoices', actionId: 'browser.automation.click', status: 'succeeded', timelineEntryId: 'open' }],
          recordings: [{ recordingId: 'film', coverage: 'partial', sessionId, outcomeReason: 'session_closed',
            mediaRef: { refKind: 'sessionMedia', mediaKind: 'video', mediaId: 'saved-video', mimeType: 'video/mp4', sizeBytes: 1200 },
            chapters: [{ v: 1, chapterId: 'open', actionId: 'browser.automation.click', actionKind: 'click',
              startOffsetMs: 200, endOffsetMs: 500, status: 'succeeded', requesterClass: 'agent', diagnosticsRefs: [] }] }],
        };
      });
      const executeStorage = boundary.execute;
      let invocationListAvailable = !invocationListFailed;
      const invocationListError = new Error('Review invocation list unavailable');
      const execute = vi.spyOn(boundary, 'execute').mockImplementation(async operation => {
        if (!invocationListAvailable && operation.operation === 'invocations.list'
          && Array.isArray(operation.lifecycles) && operation.lifecycles.length === WORKFLOW_INVOCATION_LIFECYCLES_V1.length) throw invocationListError;
        return await executeStorage(operation);
      });
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId, storage: boundary,
        workspaceScm: { inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }), verifyRecordedWorkspace: async () => 'available' },
        execution, resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }), isAcceptedAuthorizationCurrent: async () => !resume,
        onCommittedTransition: () => {}, onReviewEntered: () => {} });
      const reviewServices = execution.detachedRun.actionExecutor.resolveReviewServices;
      const createRecovery = (resolveReviewServices = reviewServices) => createWorkflowRunRecoveryReader({
        resolveReviewServices, accountId, machineId,
        ...(stoppedExploration ? { sessionReview: { credentials: execution.credentials, serverId: 'server',
          actionExecutor: execution.detachedRun.actionExecutor, readTryItView } } : {}),
        storage: { execute: async operation => operation.operation === 'recovery.list'
          ? { candidates: [{ run: boundary.run(), parentAttempt: 0 }] }
          : await boundary.execute(operation) },
        resolveAccountEncryption: async () => ({ kind: 'available', witness }),
        reconcileInvocation: async () => {
          if (!retainedSessionCustody) throw new Error('Only Prepare completed before Stop');
          return { kind: 'cancelled' };
        },
      });
      if (recoveredSessionReview) {
        const reviewer = boundary.rowById('reviewer')!.index;
        await boundary.execute({ operation: 'transition', runId, parentAttempt: 0, accountCurrentness: witness,
          expectedRevision: boundary.run().revision, state: 'interrupted', checkpointEnvelope });
        const observeSession = vi.fn(async ({ sessionId: observedSession, localId }: { sessionId: string; localId: string }) => {
          expect({ observedSession, localId }).toEqual({ observedSession: sessionId, localId: 'review-input' });
          return { ok: true as const, sessionId: observedSession, localId, result: { kind: 'final_text' as const,
            text: JSON.stringify({ reviewOutcome: 'complete', summary: 'Inspected', overviewMarkdown: 'Inspected',
              findings: [{ id: 'finding', severity: 'high', category: 'correctness', filePath: 'totals.py', startLine: 1,
                title: 'Empty average raises', summary: 'The empty input divides by zero.' }] }) } };
        });
        const sessionReview = { credentials: execution.credentials, serverId: execution.serverId,
          actionExecutor: execution.detachedRun.actionExecutor };
        const reconcileInvocation = createWorkflowInvocationRecoveryObserver({ ...sessionReview, machineId, observeSession });
        const resolveReviewServices = vi.fn(async () => await reviewServices!());
        const recoveryOptions = { accountId, machineId, sessionReview, reconcileInvocation, resolveReviewServices, requesterWorkAttributionV1,
          storage: { execute: async (operation: Parameters<typeof boundary.execute>[0]) => operation.operation === 'recovery.list'
            ? { candidates: [{ run: boundary.run(), parentAttempt: 0 }] }
            : await boundary.execute(operation) },
          resolveAccountEncryption: async () => ({ kind: 'available' as const, witness }),
        };
        for (const unreachable of [async () => { throw new Error('Home unreachable'); }, async () => ({})]) {
          await createWorkflowRunRecoveryReader({ ...recoveryOptions, resolveReviewServices: unreachable })('reconnect', undefined, runId);
          expect(boundary.rowById('reviewer')!.index).toEqual(reviewer);
        }
        observeSession.mockClear();
        await createWorkflowRunRecoveryReader(recoveryOptions)('reconnect', undefined, runId);
        expect(observeSession).toHaveBeenCalledTimes(1);
        expect(resolveReviewServices).toHaveBeenCalledWith(expect.objectContaining({ requesterWorkAttributionV1,
          actionRequestAttributionV1: expect.objectContaining({ requester, persona: { serverId: requester.serverId, sessionId: originSessionId } }),
        }));
        const row = boundary.rowById('reviewer')!;
        const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: row.index.id,
            sequence: row.index.sequence, parentRecordId: row.index.parentRecordId, memberOrdinal: row.index.memberOrdinal, attempt: row.index.attempt },
          envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope) });
        expect(row.index).toMatchObject({ lifecycle: 'completed', id: reviewer.id, attempt: reviewer.attempt });
        expect(opened.kind).toBe('available');
        if (opened.kind !== 'available') throw new Error('Expected the retained reviewer result');
        expect(ReviewStartTerminalValueV1Schema.parse(opened.content.result)).toMatchObject({
          reviewRound: prepared, commentIds: ['stored-finding'], perEngineOutcome: [{ key: 'reviewer', outcome: 'completed',
            materialization: { kind: 'complete' }, questionSummary: { runRef: { runId, callId: 'review-input', backendId: 'claude' } } }],
        });
        expect(commentWrites).toMatchObject([{ input: { sessionId, reviewId: prepared.reviewId,
          finding: { title: 'Empty average raises' } }, principal: { currentIntent: { callId: 'review-input', workflowRunId: runId } } }]);
        expect(boundary.run().state).toBe('interrupted');
        return;
      }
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
      } else if (state === 'cancelled_by_recovery' || stoppedExploration) {
        if (abortTranscript || abortBrowser) {
          await expect(createRecovery()('control', recoveryAbort.signal, runId)).rejects.toBe(abortReason);
          expect((await records.read('review'))?.rounds.at(-1)?.state).toBe('running');
          expect(warnLocalFile).not.toHaveBeenCalled();
          return;
        }
        await createRecovery()('control', undefined, runId);
        expect(boundary.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
      } else {
        const coordinated = await coordinate({ runId, attempt: 0, expectedRevision: boundary.run().revision,
          accountCurrentness: witness, acceptedEnvelope, ...(resume ? { workflowResumeRequestedRevision: 1 } : {}) });
        expect(coordinated, JSON.stringify(coordinated)).toMatchObject({ state: state === 'session_review' ? 'succeeded'
          : beforePrepare || recoveryReplay ? 'cancelled' : prepareFailed || interrupted || state === 'resume_interrupted' ? 'interrupted'
          : reviewerFailed || startupLost ? 'failed' : uncertain ? 'outcome_uncertain' : state === 'resume_paused' ? 'paused' : state });
        if (liveReviewWriteFailed || invocationListFailed) {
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
          const recovering = createRecovery()('startup', undefined, runId);
          if (invocationListFailed) await expect(recovering).rejects.toBe(invocationListError);
          else await expect(recovering).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
          expect(boundary.run()).toEqual(ended);
          reviewAvailable = true;
          invocationListAvailable = true;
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
      if (browserUnavailable) {
        expect(readTryItView).toHaveBeenCalledTimes(1);
        expect(review?.rounds.at(-1)?.reviewerOutcomes).toMatchObject([
          { reviewerId: 'reviewer', outcome: 'cancelled', tryIt: {
            sourceTurn: { sessionId, invocationRecordId: 'reviewer', startSeqInclusive: 2, endSeqInclusive: 7 },
            scenarios: [{ scenarioId: 'filter-invoices', title: 'Filter invoices' }],
            steps: [{ scenarioId: 'filter-invoices', actions: [], moments: [] }],
          } },
        ]);
        expect(review?.rounds.at(-1)?.reviewerOutcomes?.[0]?.tryIt?.recordings ?? []).toEqual([]);
      }
      if (transcriptUnavailable || sessionDeleted) {
        expect(readTryItView).not.toHaveBeenCalled();
        expect(review?.rounds.at(-1)?.reviewerOutcomes).toMatchObject([{ reviewerId: 'reviewer', outcome: 'cancelled' }]);
        expect(review?.rounds.at(-1)?.reviewerOutcomes?.[0]?.tryIt).toBeUndefined();
        expect(warnLocalFile).toHaveBeenCalledTimes(1);
        expect(warnLocalFile).toHaveBeenCalledWith('[WORKFLOW] Stopped Review exploration posts unavailable', {
          runId, invocationRecordId: 'reviewer',
        });
      }
      if (state === 'stopped_exploration') expect(review?.rounds.at(-1)?.reviewerOutcomes).toMatchObject([
        { reviewerId: 'reviewer', outcome: 'cancelled', tryIt: {
          sourceTurn: { sessionId, invocationRecordId: 'reviewer', startSeqInclusive: 2, endSeqInclusive: 7 },
          scenarios: [{ scenarioId: 'filter-invoices', title: 'Filter invoices' }],
          steps: [{ scenarioId: 'filter-invoices', actions: [{ requestId: 'saw-invoices' }],
            moments: [{ recordingId: 'film', chapterId: 'open' }] }],
          recordings: [{ recordingId: 'film', coverage: 'partial', mediaRef: { mediaId: 'saved-video' } }],
        } },
      ]);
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
