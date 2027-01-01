import { agentTarget, engine, otherAgentTarget, otherEngine, deepSecEngine, defaultWorkspace, workspace, credentials, engineReviewers, accepted, harness, withDeepSecSpawn } from './builtins.composed.testkit';
import axios from 'axios';
import { createSocketRpcAbortError } from '@happier-dev/sync-client';
import { z } from 'zod';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { createExecutionRunRpcActionDeps } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ProjectAccountRowV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { readPromptDocInLibrary, updatePromptDocInLibrary } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { AGENT_TURN_OUTPUT_LIMIT } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readAssistantTurnOutcomeAfterCurrentUserTurn, resultFromAssistantTurnOutcome } from '@happier-dev/session-core/transcript';
import type { CapabilitiesDescribeResponse } from '@happier-dev/protocol/capabilities';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, buildBackendTargetKeyV2, readBackendTargetRefV2, type ActionExecutorDeps, type ActionExecutorContext, ActionsSettingsV1Schema, ReviewCommentV1Schema, type ReviewCommentV1 } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { AgentExecutionRunConversationRuntimeV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { ReviewCommentCreateRequestV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { readActionCompletionRunObservationV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { type WorkflowDefinitionV1, WorkflowDefinitionV1Schema, prepareWorkflowRunStartV1 } from '@happier-dev/protocol/workflows';
import { prepareWorkflowAcceptedWorkspaceTarget } from './resolveWorkflowWorkspace';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { reviewReviewerIdsForStartV1, reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { type ReviewWalkthroughRequest } from '@happier-dev/protocol/reviews/reviewNarration';
import * as reviewComposition from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { readWorkflowRunLeafStartRequestV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it('finishes one authored Review pass without reading the Review aggregate or paging findings', async () => {
    const h = harness({ reviewCounts: { total: 51, needsDecision: 1 } });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }], instructions: 'Review once' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.state).toBe('completed');
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
    expect(h.events).toEqual(['review']);
    expect(h.launches[0]?.request.instructions).toContain('"reviewId":"review"');
    expect(h.aggregateReads).toEqual([]);
    expect(h.commentReads).toEqual([]);
  });
  it('binds each Review question target to its own detached reviewer and settles both reviewers', async () => {
    const requestStores = new Map<string, object>();
    const h = harness({ createReviewPermissionRequestStore: key => {
      const target = {};
      requestStores.set(key, target);
      return target;
    } });
    const reviewInput = ReviewStartInputSchema.parse({ target: { kind: 'detached' }, instructions: 'Review once',
      reviewers: [engine, otherEngine].map(engineId => ({ kind: 'engine', engineId })) });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs, false)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });

    const reviewerIds = ['step-1-reviewer-1', 'step-1-reviewer-2'];
    const questionTargets = reviewerIds.map(reviewerId => {
      const invocation = h.store.list().find(row => row.blockId === reviewerId && row.execution?.kind === 'action');
      if (!invocation || invocation.execution?.kind !== 'action') throw new Error(`Missing reviewer invocation ${reviewerId}`);
      const { sessionId, request, options } = h.launches.find(({ request }) =>
        (request.intentInput as { reviewReviewerId?: string } | undefined)?.reviewReviewerId === reviewerId)!;
      expect(sessionId).toBeNull();
      expect(request.localInputId).toBe(invocation.execution.localInputId);
      expect(options?.permissionRequestStore).toBe(requestStores.get(invocation.key));
      return options?.permissionRequestStore;
    });
    expect(new Set(questionTargets).size).toBe(2);
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject(
      reviewerIds.map(reviewerId => ({ reviewerId, outcome: 'completed' })));
  });
  it.each([[engine], [engine, otherEngine], [engine, otherEngine, engine]].map(engineIds => ({ engineIds })))(
    'shares passive Machine reads across generated Review leaves ($engineIds)',
    async ({ engineIds }) => {
      const receiver = new RpcHandlerManager({ scopePrefix: workspace.machineId, encryptionMode: 'plain', logger: () => {} });
      registerCapabilitiesHandlers(receiver);
      const full = await receiver.invokeLocal(RPC_METHODS.CAPABILITIES_DESCRIBE, {}) as CapabilitiesDescribeResponse;
      expect(full.capabilities.some(({ id }) => id !== 'tool.executionRuns')).toBe(true);
      const descriptions: CapabilitiesDescribeResponse[] = [];
      const invoke = vi.fn(async (...args: Parameters<RpcHandlerManager['invokeLocal']>) => {
        const response = await receiver.invokeLocal(...args);
        if (args[0] === RPC_METHODS.CAPABILITIES_DESCRIBE) descriptions.push(response as CapabilitiesDescribeResponse);
        return response;
      });
      const caller = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'cli-global', mode: 'plain',
        ctx: null, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
        machineActionDirectTargetTransport: { machineId: workspace.machineId, invoke } });
      const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, readExecutionProtocol: caller.executionRunCheckProtocolV2 });
      const input = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once',
        reviewers: engineReviewers(engineIds) });
      const binding = await h.admitReview(input);
      const composed = reviewComposition.buildReviewStepsWorkflowV1(input, binding);
      const result = await h.run(composed.definition, composed.inputs);
      const described = invoke.mock.calls.filter(([method]) => method === RPC_METHODS.CAPABILITIES_DESCRIBE);
      const unrelatedDescriptors = descriptions.flatMap(response => response.capabilities)
        .filter(({ id }) => id !== 'tool.executionRuns').length;
      console.info('[review-machine-describe-projection-cost]', JSON.stringify({
        reviewers: engineIds.length, inventoryReads: h.reviewInventoryReads.length, describes: descriptions.length, unrelatedDescriptors,
        serializedResponseBytes: descriptions.reduce((bytes, response) => bytes + Buffer.byteLength(JSON.stringify(response)), 0),
      }));
      expect(result).toMatchObject({
        state: 'succeeded', finalOutput: { reviewId: binding.reviewId, roundOrdinal: binding.roundOrdinal },
      });
      expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes?.map(outcome => outcome.reviewerId).sort())
        .toEqual(reviewReviewerIdsForStartV1(input).slice().sort());
      expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(engineIds.length);
      expect(described).toHaveLength(invoke.mock.calls.length);
      expect(h.reviewInventoryReads).toHaveLength(new Set(engineIds).size);
      expect({
        queriedEngines: h.reviewInventoryReads.flatMap(read => read.engineIds ?? []).sort(),
        describedCapabilities: descriptions.map(response => response.capabilities),
      }).toEqual({
        queriedEngines: [...new Set(engineIds)].sort(),
        describedCapabilities: [full.capabilities.filter(({ id }) => id === 'tool.executionRuns')],
      });
    });

  it('keeps a Workflow reviewer failed while exposing the finding saved before it failed', async () => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding-before-exit', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64), workspace: { machineId: workspace.machineId, path: workspace.directory },
      body: 'Validate input', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'finding-before-exit', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open', serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const h = harness({ comments: () => [comment], reviewCounts: { total: 1, needsDecision: 1 },
      reviewerFailureCode: 'native_review_failed' });
    const input = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once',
      reviewers: [{ kind: 'engine', engineId: engine }] });
    const binding = await h.admitReview(input);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(input, binding);
    const run = await h.runAccepted(await accepted(composed.definition, composed.inputs));
    expect(run).toMatchObject({ state: 'failed', reason: 'native_review_failed' });
    expect(h.store.list().find(row => row.blockId === 'step-1-reviewer-1')?.result).toMatchObject({
      perEngineOutcome: [{ outcome: 'failed', errorCode: 'native_review_failed' }],
    });
    expect(h.store.list().find(row => row.blockId === 'settle')).toMatchObject({
      lifecycle: 'failed', reason: 'native_review_failed',
    });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reviewerId: 'step-1-reviewer-1', outcome: 'failed', reason: { errorCode: 'native_review_failed' } },
    ] });
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui', serverId: 'home' }))
      .resolves.toMatchObject({ ok: true, result: { review: { state: 'failed', counts: { total: 1 } } } });
  });

  it('retries only the selected reviewer in a new round of the same Review', async () => {
    const h = harness({ workDepthLimit: 1, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review once.', reviewers: [
      { kind: 'engine', engineId: engine, connectedServices: null }, { kind: 'engine', engineId: otherEngine, connectedServices: null }] });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    const snapshot = await accepted(composed.definition, { ...composed.inputs, previousRoundContext: { runId: 'partial-run',
      state: 'succeeded', outcomes: [], costConsent: false, reviewerIds: ['step-1-reviewer-2'] } }, true, false, {
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        readWorkflowRunLeafStartRequestV1(leaf), {
          caller: { kind: 'originless', runId: 'author', runDepth: 0 }, baseline: { machineId: workspace.machineId, directory: workspace.directory },
          ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          callerPermissionCeiling: 'read-only', workDepthLimit: 1,
        }) },
    });
    await h.runAccepted(snapshot, true, 'retry-selected-reviewer');
    expect(h.reviewInventoryReads.map(read => read.engineIds)).toEqual([[otherEngine]]);
    const leaves = h.store.list().filter(row => row.blockId.startsWith('step-1-reviewer-'));
    expect(leaves.map(row => [row.blockId, row.lifecycle === 'skipped'])).toEqual(expect.arrayContaining([
      ['step-1-reviewer-1', true], ['step-1-reviewer-2', false]]));
    expect(leaves.find(row => row.blockId === 'step-1-reviewer-1')?.reason).toBe('condition_false');
    expect((await h.readReview('review'))?.rounds.map(round => [round.ordinal, round.reviewerIds])).toEqual([
      [1, ['step-1-reviewer-1', 'step-1-reviewer-2']], [2, ['step-1-reviewer-2']]]);
    expect((await h.readReview('review'))?.rounds[1]?.runs).toContainEqual({ kind: 'workflow', runId: 'retry-selected-reviewer' });
  });
  it.each([
    { state: 'completed', fixtures: {} },
    { state: 'failed', fixtures: { reviewerFailureCode: 'native_review_failed' } },
    { state: 'partial', fixtures: { reviewPartial: true } },
  ])('keeps empty authored Review findings distinct from $state execution coverage ($fixtures)', async ({ state, fixtures }) => {
    const h = harness({ ...fixtures, reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }], instructions: 'Review once' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.runAccepted(await accepted(composed.definition, composed.inputs));
    if (state === 'failed') {
      expect(run).toMatchObject({ state: 'failed', reason: 'native_review_failed' });
      expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state });
      expect(h.aggregateReads).toEqual([]);
    } else {
      expect(run).toMatchObject({ state: 'succeeded', finalOutput: binding });
      expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state });
      expect(h.aggregateReads).toEqual([]);
    }
    expect(h.commentReads).toEqual([]);
    expect(h.events).not.toContain('check');
    expect(h.events).not.toContain('verify');
  });
  it.each([false, true])('retains a direct Review reviewer launch refusal (another reviewer succeeds: %s)', async anotherReviewer => {
    const refusedAgentId = agentTarget.identity.localId;
    const h = harness({ reviewLaunchFailureAgentId: refusedAgentId, reviewCounts: { total: 0, needsDecision: 0 } });
    const engines = anotherReviewer ? [otherEngine, engine] : [engine];
    const reviewInput = ReviewStartInputSchema.parse({
      reviewers: engines.map(engineId => ({ kind: 'engine', engineId })), instructions: 'Review once',
    });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const snapshot = await accepted(composed.definition, composed.inputs);
    expect(await h.runAccepted(snapshot)).toMatchObject(anotherReviewer ? { state: 'succeeded', finalOutput: binding }
      : { state: 'failed', reason: 'execution_run_target_unavailable' });
    const round = (await h.readReview(binding.reviewId))?.rounds[0];
    expect(round?.state).toBe(anotherReviewer ? 'partial' : 'failed');
    expect(round?.reviewerOutcomes).toHaveLength(engines.length);
    for (const [index, engineId] of engines.entries()) {
      const isRefusedAgent = areSameAgentRoutingIdentity(readBackendTargetRefV2(engineId).backendId, refusedAgentId);
      const receipt = round?.reviewerOutcomes?.find(outcome => outcome.reviewerId === reviewReviewerIdForSelectionV1(index));
      expect(receipt).toMatchObject(isRefusedAgent
        ? { reason: { run: 'launch_failed', errorCode: 'execution_run_target_unavailable' } }
        : { outcome: 'completed' });
    }
  });
  it.each(['both reviewers', 'one reviewer', 'a failed walkthrough'] as const)('walks once through the findings of %s', async mode => {
    const requests: ReviewWalkthroughRequest[] = [];
    const h = harness({ reviewCounts: { total: 2, needsDecision: 2 },
      ...(mode === 'one reviewer' ? { reviewLaunchFailureAgentId: agentTarget.identity.localId } : {}),
      startWalkthrough: request => {
        requests.push(request);
        // Nobody walks through a Review whose reviewers haven't all finished.
        expect(h.launches.filter(launch => launch.request.intent === 'review')).toHaveLength(mode === 'one reviewer' ? 1 : 2);
        if (mode === 'a failed walkthrough') return { ok: false, errorCode: 'review_narrator_required', error: 'review_narrator_required', effectAttempted: false };
        return { ok: true, result: { runId: 'narrator', mode: 'seeded_narrator', state: 'collecting', comparisonId: request.comparisonId } };
      } });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [otherEngine, engine].map(engineId => ({ kind: 'engine', engineId })),
      instructions: 'Review once', source: { kind: 'workingTree' }, comparisonId: 'c'.repeat(64), outputs: ['walkthrough'],
      narrator: { engineId: engine } });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.runAccepted(await accepted(composed.definition, composed.inputs));
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect(requests.map(request => ({ ...request, reviewRunIds: request.reviewRunIds?.toSorted() })))
      .toEqual([{ comparisonId: 'c'.repeat(64), narrator: { engineId: engine },
        reviewRunIds: mode === 'one reviewer' ? ['native-0'] : ['native-0', 'native-1'] }]);
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes?.map(outcome => outcome.outcome))
      .toEqual(mode === 'one reviewer' ? expect.arrayContaining(['completed', 'failed']) : ['completed', 'completed']);
  });
  it('keeps authored Review and verification engines read-only despite a broader launch preference', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewers = [{ kind: 'engine' as const, engineId: engine }];
    const reviewInput = ReviewStartInputSchema.parse({ reviewers, instructions: 'Review once', permissionMode: 'full_access',
      steps: [{ kind: 'review', reviewers, instructions: 'Find defects' },
        { kind: 'verify', reviewers, instructions: 'Verify persisted findings' }] });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const outcome = await h.run(composed.definition, composed.inputs).catch((error: unknown) => error);
    expect(h.launches[0]?.request.permissionMode).toBe('read_only');
    expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: { reviewId: binding.reviewId, roundOrdinal: binding.roundOrdinal } });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'completed' });
    expect(h.launches.filter(({ request }) => request.intent === 'review').map(({ request }) => request.permissionMode))
      .toEqual(['read_only', 'read_only']);
    expect(h.aggregateReads).toEqual([binding.reviewId]);
    expect(h.commentReads).toEqual([]);
  });
  it.each([{ hitLimit: false, expected: 'completed' }, { hitLimit: true, expected: 'partial' }] as const)(
    'materializes a Session reviewer finding and reopens its $expected coverage', async ({ hitLimit, expected }) => {
    const writes: unknown[] = [];
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'model-finding', accountId: 'account', reviewId: 'review',
      findingIdentity: 'b'.repeat(64), workspace: { machineId: 'machine', path: '/repo' }, sessionId: 'model-session',
      body: 'Unchecked input', bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'model-finding', transitions: [],
      anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 });
    const finding = { id: 'input', title: 'Unchecked input', summary: 'Validate before reading.', severity: 'high',
      category: 'correctness', filePath: 'a.ts', startLine: 1 };
    const h = harness({ freshSessionId: 'model-session', reviewCounts: () => ({ total: writes.length, needsDecision: writes.length }),
      comments: () => writes.length ? [comment] : [],
      session: () => ({ reviewOutcome: 'complete', summary: 'One defect', overviewMarkdown: 'One defect.',
        findings: [finding], questions: [], assumptions: [] }),
      ...(hitLimit ? { sessionInputResult: async (sessionId, localId) => {
        const answer = { seq: 2, id: 'review-answer', content: { t: 'plain' as const, v: {
          role: 'agent', content: { type: 'acp', agentId: 'codex',
            data: { type: 'text', text: `{"findings":[${JSON.stringify(finding)}` } },
        } } };
        const laterAnswer = { ...answer, seq: 4, id: 'other-turn-answer', content: { ...answer.content, v: {
          ...answer.content.v, content: { ...answer.content.v.content, data: { type: 'text', text: 'A later unowned answer' } },
        } } };
        const outcome = await readAssistantTurnOutcomeAfterCurrentUserTurn({
          localId, materializedSeq: 1, hostTurn: { turnId: 'review-turn', status: 'failed', startedAt: 1, updatedAt: 3,
            transcriptAnchors: { startUserMessageSeq: 1, endSeqInclusive: 3, finalAssistantMessageSeq: 2 },
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
              code: AGENT_TURN_OUTPUT_LIMIT, occurredAt: 3 },
          },
          transcript: { openContent: content => content.t === 'plain' ? content.v : null,
            readPage: async ({ afterSeq }) => [answer, laterAnswer].filter(row => row.seq > afterSeq) },
        });
        return outcome.kind === 'failed' ? outcome : resultFromAssistantTurnOutcome(outcome, { serverId: 'home', sessionId });
      } } : {}),
      commentWrite: async (actionId, input) => {
        expect(actionId).toBe('reviews.comments.create');
        writes.push(input);
        return { comment };
      },
    });
    const reviewInput = ReviewStartInputSchema.parse({ instructions: 'Review without changing code', reviewers: [{ kind: 'model',
      launch: { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' }, agentTarget, permissionMode: 'yolo' } }] });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.run(composed.definition, composed.inputs);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: expected,
      reviewerOutcomes: [{ outcome: expected,
        ...(hitLimit ? { reason: { errorCode: AGENT_TURN_OUTPUT_LIMIT, reviewOutcome: 'partial' } } : {}) }] });
    await expect(h.executeAction('reviews.comments.list', { reviewId: binding.reviewId }, { surface: 'ui' }))
      .resolves.toMatchObject({ ok: true, result: { items: [{ id: 'model-finding' }] } });
    expect(writes).toEqual([expect.objectContaining({ reviewId: 'review', sessionId: 'model-session',
      appearance: expect.objectContaining({ roundOrdinal: 1, reviewerId: 'step-1-reviewer-1', machineId: 'machine' }) })]);
    expect(h.launches).toEqual([]);
    expect(h.sessionTargets).toEqual(['model-session']);
    expect(h.aggregateReads).toEqual([]);
  });
  it.each([
    { source: 'own saved Workflow', confirmedCostWarning: false },
    { source: 'own saved Workflow', confirmedCostWarning: true },
    { source: 'colleague’s saved Workflow', confirmedCostWarning: true },
    { source: 'trigger set to Ask', confirmedCostWarning: true },
    { source: 'open approval', confirmedCostWarning: false },
    { source: 'open approval', confirmedCostWarning: true },
  ])('runs a saved Review with the requester policy for $source (legacy option $confirmedCostWarning)',
    async ({ source, confirmedCostWarning }) => {
    await withDeepSecSpawn(async ({ accountId, directory, bin, native, assertSpawned, assertReadOnlyRefusal }) => {
      const replayOpenApproval = source === 'open approval';
      let approval: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | null = null;
      const artifactId = 'retained-review-approval';
      const approvalsCreate = vi.fn<NonNullable<ActionExecutorDeps['approvalsCreate']>>(async ({ request }) => {
        approval = structuredClone(request);
        return { artifactId };
      });
      const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [],
        blocks: [{ kind: 'action', id: 'review', actionId: 'review.start', input: {
          target: { kind: 'literal', value: { kind: 'detached' } },
          scope: { kind: 'literal', value: 'repository' },
          instructions: { kind: 'literal', value: 'Review the repository.' },
          ...(replayOpenApproval ? { newRoundCostConsent: { kind: 'literal', value: confirmedCostWarning } } : {}),
          reviewers: { kind: 'literal', value: [
            { kind: 'engine', engineId: deepSecEngine.engineId, connectedServices: null, options: { confirmedCostWarning, mode: 'repository_security_audit',
              preferredExecutablePath: join(bin, 'deepsec') }, runnerAgentTarget: otherAgentTarget },
            ...(!replayOpenApproval ? [{ kind: 'engine', engineId: otherEngine }] : []),
          ] },
        } }] });
      const h = harness({ accountId, projectDirectory: directory, nativeDetachedRuns: native, deepSecEngine, approvalsCreate,
        ...(replayOpenApproval ? {
          // A configured Ask uses the same durable carrier the removed cost Ask used.
          actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
            'review.start': { approvalRequiredSurfaces: ['agent', 'ui'] },
          } }),
          approvalsGet: async () => approval,
          approvalsUpdate: async ({ request }) => {
            approval = structuredClone(request);
            return { ok: true };
          },
        } : {}),
        savedDefinition: async ({ definitionId }) => ({
        definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, definition, metadata: { title: 'Saved Review' },
        savedBy: source === 'colleague’s saved Workflow' ? { kind: 'person', accountId: 'colleague' }
          : { kind: source === 'trigger set to Ask' ? 'person' : 'agent', accountId },
      }) });
      const target = { kind: 'machine', machineId: defaultWorkspace.machineId,
        project: { machineId: defaultWorkspace.machineId, directory } } as const;
      const startSaved = (runId: string, requestId: string, caller: Pick<ActionExecutorContext,
        'surface' | 'authority' | 'agentStartContext' | 'sessionAgentSpawnPolicyV1'>) => {
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
          binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
            authentication: { kind: 'account', tokenEpoch: 0 }, machineId: target.machineId, installationId: 'installation',
            requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
            target, admittedMachineRole: 'manage', actionId: 'workflow.run.start' } });
        return h.executeAction('workflow.run.start', {
          runId, source: { kind: 'saved', definitionId: 'saved-review', revision: { headerVersion: 1, bodyVersion: 1 } },
          executionTarget: { kind: 'detached_run' },
        }, { ...caller, callerPermissionMode: 'default', actionCaller: { kind: 'host' },
          runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home', actionRequestId: requestId,
          externalActionTarget: target, externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
            accountId, serverId: 'home', accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
              randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
            isCurrent: async () => true, readArtifact: async () => null,
          } },
        });
      };
      const requestId = 'project-review-start';
      const started = await startSaved('00000000-0000-4000-8000-000000000a31', requestId,
        { surface: 'ui', authority: 'present_user' });
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!started.ok) throw new Error('Saved Workflow admission failed');
      const { run } = started.result as { run: { id: string } };
      const retained = h.openRetainedSnapshot(run.id);
      expect(retained.origin?.authenticatedStarterV1).toMatchObject({ requestRef: requestId,
        requester: { accountId, serverId: 'home' } });
      if (source === 'trigger set to Ask') {
        // The scheduler hands off this accepted origin for a trigger whose steps must ask.
        await h.runAccepted({ ...retained, source: { kind: 'automation', automationId: 'ask-trigger',
          definitionId: 'saved-review', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'person', accountId } },
        origin: { ...retained.origin!, triggerAsks: true, actionPolicy: { authority: 'account_automation' } } }, false, run.id);
      } else {
        await h.runRetained(run.id);
      }
      if (replayOpenApproval) {
        expect(approval).toMatchObject({ status: 'open', actionId: 'review.start',
          actionArgs: { newRoundCostConsent: confirmedCostWarning,
            reviewers: [{ options: { confirmedCostWarning } }] },
          executionOriginV1: { accountId, caller: { kind: 'workflowRun', runId: run.id,
            authenticatedStarterV1: { requestRef: requestId, requester: { accountId, serverId: 'home' } },
          } },
        });
        expect(h.launches).toEqual([]);

        const decision = await h.executeAction('approval.request.decide', { artifactId, decision: 'approve' },
          { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
            runtimeActionMachineId: target.machineId });
        expect(decision, JSON.stringify(decision))
          .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        await assertSpawned();
        expect(approvalsCreate).toHaveBeenCalledOnce();
        return;
      }
      if (source === 'own saved Workflow') {
        await assertSpawned();
      } else {
        await assertReadOnlyRefusal(source === 'trigger set to Ask');
      }
      expect(approvalsCreate).not.toHaveBeenCalled();
    });
  });

  it('runs a multi-reviewer Review and reopens its older Workflow snapshot without a cost approval', async () => {
    await withDeepSecSpawn(async ({ accountId, directory, bin, native, assertSpawned }) => {
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'unexpected-review-approval' }));
      const page = new AbortController();
      const h = harness({ accountId, projectDirectory: directory, deepSecEngine,
        onReviewCreated: () => {
          if (page.signal.aborted) return;
          expect(h.launches).toHaveLength(0);
          page.abort(createSocketRpcAbortError());
        },
        nativeDetachedRuns: native, approvalsCreate,
        prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
          pathIsDirectory: async () => true,
          inspectLocation: async () => ({ inspection: { rootPath: directory } }),
        }),
      });
      const ui = (actionId: 'review.start' | 'review.new_round', requestId: string): ActionExecutorContext => {
        const target = actionId === 'review.start' ? { kind: 'session', sessionId: 'origin' } as const
          : { kind: 'machine', machineId: defaultWorkspace.machineId } as const;
        const account = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
          binding: { serverIdentityId: 'home', accountId, custodianAccountId: accountId,
            authentication: { kind: 'account', tokenEpoch: 0 }, machineId: defaultWorkspace.machineId, installationId: 'installation',
            requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
            target, admittedMachineRole: 'manage', actionId } });
        return { surface: 'ui', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: accountId,
          authority: 'present_user', callerPermissionMode: 'default', actionRequestId: requestId,
          actionCaller: { kind: 'host' }, defaultSessionId: 'origin', defaultSessionMachineId: defaultWorkspace.machineId,
          externalActionTarget: target,
          actionRequestAttributionV1: { requestRef: requestId, requester: { serverId: 'home', accountId },
            persona: { serverId: 'home', sessionId: 'origin' }, origin: null },
          externalActionExecutionAuthorization: { ...account, requesterAccountProjection: {
            accountId, serverId: 'home', accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
              randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
            isCurrent: async () => true, readArtifact: async () => null,
          } },
        };
      };
      const startReview = (requestId: string, then: 'report' | 'fix') => h.executeAction('review.start', {
        sessionId: 'origin', cwd: directory, scope: 'repository', instructions: 'Review the repository.', then,
        sourceSession: { serverId: 'home', sessionId: 'origin' },
        reviewers: [{ kind: 'engine', engineId: deepSecEngine.engineId, connectedServices: null, options: { confirmedCostWarning: true,
          mode: 'repository_security_audit', preferredExecutablePath: join(bin, 'deepsec') },
          runnerAgentTarget: otherAgentTarget },
        { kind: 'engine', engineId: otherEngine }],
      }, { ...ui('review.start', requestId), ...(then === 'report' ? { signal: page.signal } : {}) });
      const result = await startReview('app-review-start', 'report');
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!result.ok) throw new Error('Review admission failed');
      const { run } = result.result as { run: { id: string } };
      const runRound = async (id: string, nativeSlot = 'step-1-reviewer-1') => {
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        await h.runRetained(id);
        const reviewer = h.store.list().find(row => row.runId === id && row.blockId === nativeSlot);
        expect(reviewer?.lifecycle, JSON.stringify({ reason: reviewer?.reason, failure: reviewer?.failureCause, output: reviewer?.result })).toBe('completed');
      };
      const startedSnapshot = h.openRetainedSnapshot(run.id);
      expect(startedSnapshot.approvedOperation).toBeUndefined();
      expect(startedSnapshot.inputs.reviewInput).not.toHaveProperty('reviewers.0.options.confirmedCostWarning');
      await runRound(run.id);
      const round = ReviewRoundBindingV1Schema.parse(startedSnapshot.inputs.reviewRound);
      expect((await h.readReview(round.reviewId))?.rounds).toEqual([expect.objectContaining({
        state: 'completed', reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2'],
        runs: expect.arrayContaining([expect.objectContaining({ kind: 'workflow', runId: run.id })]),
      })]);
      expect(h.store.list().find(row => row.runId === run.id && row.blockId === 'step-1-reviewer-2'))
        .toMatchObject({ lifecycle: 'completed' });
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned();

      const next = await h.executeAction('review.new_round', { runId: run.id, costConsent: false },
        ui('review.new_round', 'app-review-next-round'));
      expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!next.ok) throw new Error('New Review round admission failed');
      const nextRunId = (next.result as { run: { id: string } }).run.id;
      const snapshot = h.openRetainedSnapshot(nextRunId);
      // Restore the required result binding written by the previous Review graph producer.
      const withLegacyRoundBinding = (definition: WorkflowDefinitionV1): WorkflowDefinitionV1 => ({
        ...definition,
        blocks: definition.blocks.map(block => block.kind === 'parallel' ? {
          ...block,
          branches: block.branches.map(branch => ({
            ...branch,
            blocks: branch.blocks.map(leaf => leaf.kind === 'action' && leaf.actionId === 'review.start' ? {
              ...leaf,
              input: { ...leaf.input, newRoundCostConsent: { kind: 'result',
                producer: { blockId: 'prepare', scope: { kind: 'outer', levels: 1 } }, path: ['newRoundCostConsent'] } },
            } : leaf),
          })),
        } : block),
      });
      h.retainSnapshot(nextRunId, { ...snapshot, definition: withLegacyRoundBinding(snapshot.definition),
        authoredDefinition: withLegacyRoundBinding(snapshot.authoredDefinition) });
      await runRound(nextRunId);
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(2);
      expect(h.openRetainedSnapshot(nextRunId).inputs.previousRoundContext).not.toHaveProperty('costConsent');

      const changedReviewers = {
        'step-1-reviewer-1': { kind: 'engine', engineId: otherEngine },
        'step-1-reviewer-2': { kind: 'engine', engineId: deepSecEngine.engineId, connectedServices: null,
          options: { mode: 'repository_security_audit', preferredExecutablePath: join(bin, 'deepsec') }, runnerAgentTarget: otherAgentTarget },
      };
      const { reviewId: continuedReviewId } = ReviewRoundBindingV1Schema.parse(h.openRetainedSnapshot(run.id).inputs.reviewRound);
      const changed = await h.executeAction('review.new_round', { runId: nextRunId, continuedReviewId, costConsent: true, reviewers: changedReviewers },
        ui('review.new_round', 'app-review-changed-round'));
      expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!changed.ok) throw new Error('Changed Review round admission failed');
      const changedRunId = (changed.result as { run: { id: string } }).run.id;
      await runRound(changedRunId, 'step-1-reviewer-2');
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(3);

      const another = await h.executeAction('review.new_round', { runId: changedRunId, continuedReviewId, reviewers: changedReviewers },
        ui('review.new_round', 'app-review-round-without-legacy-option'));
      expect(another, JSON.stringify(another)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!another.ok) throw new Error('Review round admission failed');
      const anotherRunId = (another.result as { run: { id: string } }).run.id;
      await runRound(anotherRunId, 'step-1-reviewer-2');
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(4);

      const improve = await startReview('app-review-improve', 'fix');
      expect(improve, JSON.stringify(improve)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!improve.ok) throw new Error('Review Improve admission failed');
      const improveRunId = (improve.result as { run: { id: string } }).run.id;
      await runRound(improveRunId);
      expect(approvalsCreate).not.toHaveBeenCalled();
      await assertSpawned(5);
    });
  });

  it('supplies Project Review instructions to both native reviewers without storing them in Workflow progress', async () => {
    const projectKey = 'project-review';
    const artifactId = 'project-review-doc';
    const previousText = 'Leave findings like "Missing legacy guard".';
    const projectText = 'Leave findings like "Missing workspace guard".';
    const focus = 'Focus on the cache invalidation paths.';
    const docBodyReaders: Array<string | undefined> = [];
    await withAdmittedSessionRun({
      directOwner: true, machineRunOwner: true, machineId: defaultWorkspace.machineId, prepareAccountRoleOverrides: true,
      runtimePluginIds: ['happier.scm.backend.git'],
      machineRunAgentIsolation: requester => ({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false }, read: () => undefined,
      }),
      projectWorkspaces: ({ serverId, machineId, directory }) => [
        { id: 'review-checkout', serverId, machineId, rootPath: directory, projectKey, createdAtMs: 1 },
      ],
      projectRows: ({ serverId }) => {
        const key = { kind: 'project-organization', serverId, projectKey } as const;
        return [ProjectAccountRowV1Schema.parse({ key, revision: 1, content: { t: 'plain', v: {
          key, value: { promptStack: [{ id: 'review-instructions', ref: { kind: 'doc', artifactId },
            enabled: true, required: true, placement: 'system_append' }] },
        } } })];
      },
      registerArtifactHome(home, { accountId, token }) {
        let doc = { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
          header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Review instructions' }),
          body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: previousText, createdAtMs: 1, updatedAtMs: 1 }) }),
          dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const authorization = `Bearer ${token}`;
        home.get('/v1/artifacts', async request => artifactListResponse(request.url, []));
        home.get(`/v1/artifacts/${artifactId}`, async (request, reply) => request.headers.authorization === authorization
          ? doc : reply.code(401).send({ error: 'wrong_account' }));
        home.post('/v1/artifacts/read', async (request, reply) => {
          if (request.headers.authorization !== authorization) return reply.code(401).send({ error: 'wrong_account' });
          const result = artifactReadResponse(request.body, id => id === artifactId ? doc : null);
          const body = z.object({ artifactIds: z.array(z.string()), projection: z.string().optional() }).parse(request.body);
          if (body.projection !== 'headers' && body.artifactIds.includes(artifactId)) docBodyReaders.push(request.headers.authorization);
          return result.data;
        });
        home.post(`/v1/artifacts/${artifactId}`, async (request, reply) => {
          if (request.headers.authorization !== authorization) return reply.code(401).send({ error: 'wrong_account' });
          const mutation = ArtifactJsonUpdateHttpInputV1Schema.parse(request.body);
          if (mutation.expectedHeaderVersion !== doc.headerVersion || mutation.expectedBodyVersion !== doc.bodyVersion) {
            return { success: false, error: 'version-mismatch', currentHeaderVersion: doc.headerVersion, currentBodyVersion: doc.bodyVersion };
          }
          if (mutation.body === undefined) throw new Error('Expected the saved Review instruction body');
          doc = { ...doc, body: mutation.body, bodyVersion: doc.bodyVersion + 1,
            ...(mutation.header === undefined ? {} : { header: mutation.header, headerVersion: doc.headerVersion + 1 }),
            seq: doc.seq + 1, updatedAt: doc.updatedAt + 1 };
          return { success: true, headerVersion: doc.headerVersion, bodyVersion: doc.bodyVersion };
        });
      },
      async run(fixture) {
        const { accountId, serverId, machineId } = fixture.requesterWorkAttributionV1;
        const { directory, credentials, bridge } = fixture;
        if (!bridge) throw new Error('Missing native Machine Run host');
        const { promptLibraryStore: store } = createCliApprovalsArtifactStore({
          credentials, serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
        });
        const before = await readPromptDocInLibrary({ store, artifactId });
        expect(before).toMatchObject({ ok: true, markdown: previousText });
        if (!before.ok) throw new Error(before.errorCode);
        await expect(updatePromptDocInLibrary({ store, request: {
          artifactId, title: before.title, markdown: projectText, expectedRevision: before.revision,
        } })).resolves.toMatchObject({ ok: true, artifactId, revision: { bodyVersion: before.revision.bodyVersion + 1 } });
        docBodyReaders.length = 0;
        runGit(directory, ['init']);
        await writeFile(join(directory, 'example.ts'), 'export const value = 1;\n');
        const openedReviewers = new Map<string, string>();
        const sentReviewers = new Map<string, string>();
        fixture.nativeDetachedOpen.mockImplementation(async (request, context) => {
          if (request.kind !== 'create') throw new Error('Expected a new native reviewer');
          openedReviewers.set(context.scope.executionRunId, request.input.text);
          let publish: Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0] | undefined;
          return {
            watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
            async send({ input, inputIds, delivery }) {
              sentReviewers.set(context.scope.executionRunId, input.text);
              publish?.({ kind: 'input-accepted', inputIds, delivery });
              publish?.({ kind: 'turn-start', turnId: delivery.turnId, startedBy: 'host' });
              publish?.({ kind: 'message-delta', turnId: delivery.turnId, channel: 'assistant',
                text: JSON.stringify({ reviewOutcome: 'complete', summary: 'Reviewed', overviewMarkdown: 'Reviewed.',
                  findings: [], questions: [], assumptions: [] }) });
              publish?.({ kind: 'turn-complete', turnId: delivery.turnId });
              return { status: 'admitted' };
            },
            async dispose() {},
          };
        });
        const native = createExecutionRunRpcActionDeps({ manager: bridge,
          context: { sessionId: null, cwd: directory, machineId, serverId, serverUrl: fixture.serverHttpBaseUrl,
            runtimeAccountId: accountId, readPromptCredentials: async () => credentials },
          isExecutionRunsEnabled: () => true,
          policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
        });
        const reviewer = buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity });
        const h = harness({ accountId, serverId, projectDirectory: directory, additionalEngine: reviewer,
          requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
          actionAutomations: { select: async () => ({ status: 'ready', subjects: [], before: [], after: [] }), settle: async () => {} },
          nativeDetachedRuns: native, reviewCounts: { total: 0, needsDecision: 0 },
          observeNativeRun: async ({ runId, observation }, { signal }) => {
            await bridge.waitForTerminal(runId, { signal });
            const run = bridge.get(runId);
            if (!run) throw new Error(`Missing native reviewer Run ${runId}`);
            return readActionCompletionRunObservationV1({ run, latestToolResult: run.latestToolResult,
              structuredMeta: run.structuredMeta }, observation);
          } });
        const target = { kind: 'machine', machineId, project: { machineId, directory } } as const;
        const requestId = 'composed-project-review';
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId,
          binding: { serverIdentityId: serverId, accountId, custodianAccountId: accountId, machineId,
            installationId: fixture.requesterWorkAttributionV1.installationId, authentication: { kind: 'account', tokenEpoch: 0 },
            requestId, requestEnvelopeDigest: 'a'.repeat(43), accountEncryptionMode: 'plain',
            target, admittedMachineRole: 'manage', actionId: 'review.start' } });
        const result = await h.executeAction('review.start', {
          target: { kind: 'detached' }, cwd: directory, scope: 'repository', instructions: focus, then: 'report',
          reviewers: engineReviewers([reviewer, reviewer]),
        }, {
          surface: 'ui', serverId, serverIdentityId: serverId, runtimeAccountId: accountId, authority: 'present_user',
          callerPermissionMode: 'default', actionRequestId: requestId, actionCaller: { kind: 'host' },
          externalActionTarget: target,
          actionRequestAttributionV1: { requestRef: requestId, requester: { serverId, accountId },
            persona: { serverId, sessionId: fixture.session.sessionId }, origin: null },
          externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: {
            accountId, serverId, accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null,
              randomBytes: () => { throw new Error('Plain Account needs no keys'); } }),
            isCurrent: async () => true, readArtifact: async () => null,
          } },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!result.ok) throw new Error('Review admission failed');
        const { run } = result.result as { run: { id: string } };
        expect(JSON.stringify(h.openRetainedSnapshot(run.id))).not.toContain(projectText);
        const terminal = await h.runRetained(run.id);
        const rows = h.store.list().filter(row => row.runId === run.id);
        expect(terminal, JSON.stringify(rows)).toMatchObject({ state: 'succeeded' });
        const progress = await Promise.all(rows.map(row => h.store.readInvocationBindingRow(row.recordId)));
        expect(progress).toEqual(expect.arrayContaining([
          expect.objectContaining({ progress: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: 'step-1-reviewer-1' }) }) }),
          expect.objectContaining({ progress: expect.objectContaining({ invocationPath: expect.objectContaining({ blockId: 'step-1-reviewer-2' }) }) }),
        ]));
        expect(JSON.stringify(progress.map(row => row?.progress))).not.toContain(projectText);
        expect(rows.filter(row => row.blockId.startsWith('step-1-reviewer-')).map(row => row.lifecycle)).toEqual([
          'completed', 'completed',
        ]);
        expect(openedReviewers.size).toBe(2);
        expect([...sentReviewers.keys()].sort()).toEqual([...openedReviewers.keys()].sort());
        for (const prompt of [...openedReviewers.values(), ...sentReviewers.values()]) {
          expect(prompt).toContain(focus);
          expect(prompt).not.toContain(previousText);
          expect(prompt.split(projectText), prompt).toHaveLength(2);
          expect(prompt.indexOf(projectText)).toBeLessThan(prompt.indexOf(focus));
        }
        expect(docBodyReaders).toEqual([`Bearer ${credentials.token}`, `Bearer ${credentials.token}`]);
      },
    });
  });

  it('reopens only the Workflow reviewer that used the truncated transcript as partial', async () => {
    const transcript = vi.fn<NonNullable<ActionExecutorDeps['sessionTranscriptGet']>>(async ({ sessionId }) => ({
      ok: true, sessionId, items: [], nextCursor: null, hasMore: false,
      diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 1 },
    }));
    const h = harness({ sessionTranscriptGet: transcript });
    const result = await h.executeAction('review.start', {
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', instructions: 'Review the repository.',
      sourceSession: { serverId: 'home', sessionId: 'origin' },
      reviewers: [{ kind: 'engine', engineId: engine, includeSessionTranscript: true },
        { kind: 'engine', engineId: otherEngine }],
    }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' } });
    expect(result).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!result.ok) throw new Error('Review admission failed');
    const { run, reviewRound } = result.result as { run: { id: string }; reviewRound: { reviewId: string } };
    await expect(h.runRetained(run.id)).resolves.toMatchObject({ state: 'succeeded' });
    expect(transcript).toHaveBeenCalledTimes(1);
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject([
      { reviewerId: 'step-1-reviewer-1', outcome: 'partial' },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ]);
  });

  it('runs a Review Workflow again in a fresh round and preserves settled evidence', async () => {
    const published: { roundOrdinal: number; summary: string }[] = [];
    let answer: unknown = 'not a review';
    const setFinding = (summary: string) => {
      answer = { reviewOutcome: 'complete', summary, overviewMarkdown: summary, questions: [], assumptions: [],
        findings: [{ id: 'input', title: summary, summary, severity: 'high',
          category: 'correctness', filePath: 'a.ts', startLine: 1 }] };
    };
    const sessionId = 'c123456789012345678901234';
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
          updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
      }
      if (url.endsWith(`/v2/sessions/${sessionId}`)) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active: true,
          encryptionMode: 'plain', machineId: workspace.machineId, metadata: JSON.stringify({ machineId: workspace.machineId }) }) } };
      }
      throw new Error(`Unexpected Session wire read: ${url}`);
    });
    onTestFinished(() => { get.mockRestore(); });
    const transcript = vi.fn<NonNullable<ActionExecutorDeps['sessionTranscriptGet']>>(async ({ sessionId: sourceId }) => ({
      ok: true, sessionId: sourceId, items: [{ id: 'source-reply', semanticRole: 'assistant', role: 'assistant',
        kind: 'message', createdAt: 1, text: `OMITTED FIRST ${'x'.repeat(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES)} RETAINED TAIL` }],
      nextCursor: null, hasMore: false,
      diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 },
    }));
    const h = harness({ freshSessionId: sessionId, sessionTranscriptGet: transcript,
      session: () => answer,
      commentWrite: async (_actionId, input) => {
        const finding = input as { reviewId: string; body: string; appearance: { roundOrdinal: number } };
        published.push({ roundOrdinal: finding.appearance.roundOrdinal, summary: finding.body });
        const id = `finding-${finding.appearance.roundOrdinal}`;
        return { comment: ReviewCommentV1Schema.parse({ v: 1, id, accountId: 'account', reviewId: finding.reviewId,
          workspace: { machineId: workspace.machineId, path: workspace.directory }, sessionId,
          body: finding.body, bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: id, transitions: [],
          anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
          author: { kind: 'workflow', runId: 'publisher' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 }) };
      },
    });
    const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'read-only',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' },
    } as const;
    const start = await h.executeAction('review.start', {
      sessionId: 'origin', cwd: workspace.directory, scope: 'repository', instructions: 'Review this repository read-only.',
      sourceSession: { serverId: 'home', sessionId: 'origin' },
      reviewers: [{ kind: 'model', includeSessionTranscript: true, launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
        directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'read-only' } }],
    }, ui);
    expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
    if (!start.ok) throw new Error('Review admission failed');
    const { run: initialRun, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
    const { reviewId } = reviewRound;
    const runAgain = async (from: string, runId: string, swapReviewer = false) => {
      const accepted = h.openRetainedSnapshot(from);
      const { source, inputs, executionTarget, roleOverrides, metadata } = prepareWorkflowRunStartV1({
        definition: accepted.authoredDefinition, acceptedContext: accepted, replay: { runId: from,
          ...(swapReviewer ? { agentOverride: { sourceKey: '$root', blockId: 'step-1-reviewer-1', agentTarget: otherAgentTarget } } : {}) },
      });
      const repeated = await h.executeAction('workflow.run.start', {
        runId, source, inputs, executionTarget, roleOverrides, metadata,
      }, { ...ui, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } });
      expect(repeated, JSON.stringify(repeated)).toMatchObject({ ok: true, result: { admission: 'created', run: { id: runId } } });
      const replay = h.openRetainedSnapshot(runId);
      expect(replay.inputs.previousRoundContext).toMatchObject({ runId: from });
      // The in-memory checkpoint belongs to one Run. Keep old invocation rows available to replay admission.
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      const outcome = await h.runRetained(runId);
      expect(outcome, JSON.stringify({ outcome, failures: h.store.list()
        .filter(row => row.runId === runId && row.lifecycle === 'failed').map(({ blockId, reason, failureCause }) => ({ blockId, reason, failureCause })) }))
        .toMatchObject({ state: 'succeeded' });
      return (await h.readReview(reviewId))?.rounds;
    };

    await h.runRetained(initialRun.id);
    const failed = (await h.readReview(reviewId))?.rounds[0];
    expect(failed).toMatchObject({ ordinal: 1, state: 'failed' });
    expect(h.sessionInputs, JSON.stringify(h.store.list().filter(row => row.blockId === 'step-1-reviewer-1').map(({ reason, failureCause }) => ({ reason, failureCause }))))
      .toMatchObject([{ sessionId, stepId: 'step-1-reviewer-1' }]);
    expect(JSON.stringify(h.store.list())).toContain('invalid_output');
    expect(published).toEqual([]);

    setFinding('Check the input bounds.');
    const secondRunId = '00000000-0000-4000-8000-000000000bef';
    const second = await runAgain(initialRun.id, secondRunId);
    expect(h.sessionInputs[1]?.text).toContain('RETAINED TAIL');
    expect(h.sessionInputs[1]?.text).not.toContain('OMITTED FIRST');
    expect(second).toMatchObject([{ ordinal: 1, state: 'failed' }, { ordinal: 2, state: 'partial',
      reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'partial' }] }]);
    expect(second?.[0]).toEqual(failed);
    expect(published).toEqual([{ roundOrdinal: 2, summary: expect.stringContaining('Check the input bounds.') }]);

    setFinding('Handle the empty input.');
    const third = await runAgain(secondRunId, '00000000-0000-4000-8000-000000000bf0', true);
    expect(third).toMatchObject([{ ordinal: 1, state: 'failed' }, { ordinal: 2, state: 'partial' },
      { ordinal: 3, state: 'partial', reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'partial' }] }]);
    expect(transcript).toHaveBeenCalledTimes(1);
    expect(third?.slice(0, 2)).toEqual(second);
    expect(published[1]).toEqual({ roundOrdinal: 3, summary: expect.stringContaining('Handle the empty input.') });
  });

  it.each([
    { ending: 'after stopping only its existing Session reviewer', stop: 'session' },
    { ending: 'after stopping only its newly launched Agent reviewer', stop: 'model' },
  ] as const)('reopens a partial Review $ending', async ({ stop }) => {
    const interruptedReviewerStarted = Promise.withResolvers<void>();
    const survivorStarted = Promise.withResolvers<void>();
    const stopReviewer = Promise.withResolvers<void>();
    const finishSurvivor = Promise.withResolvers<void>();
    const savedComments: ReviewCommentV1[] = [];
    const h = harness({
      ...(stop === 'model' ? { freshSessionId: 'stopped-reviewer' } : {}),
      reviewCounts: () => ({ total: savedComments.length, needsDecision: savedComments.length }),
      comments: () => savedComments,
      reply: sessionId => sessionId === 'stopped-reviewer' ? { kind: 'cancelled' }
        : { kind: 'answer', result: { sessionId, messageId: 'finding-reply' } },
      session: async reviewerId => {
        if (reviewerId === 'step-1-reviewer-1') {
          interruptedReviewerStarted.resolve();
          await stopReviewer.promise;
        } else {
          survivorStarted.resolve();
          await finishSurvivor.promise;
        }
        return { reviewOutcome: 'complete', summary: 'One defect', overviewMarkdown: 'One defect.',
          findings: [{ id: 'input', title: 'Unchecked input', summary: 'Validate before reading.', severity: 'high',
            category: 'correctness', filePath: 'a.ts', startLine: 1 }], questions: [], assumptions: [] };
      },
      commentWrite: async (actionId, input) => {
        expect(actionId).toBe('reviews.comments.create');
        const request = ReviewCommentCreateRequestV1Schema.parse(input);
        expect(request).toMatchObject({ reviewId: 'review', sessionId: 'reporting-reviewer',
          appearance: { roundOrdinal: 1, reviewerId: 'step-1-reviewer-2' } });
        const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'surviving-finding', accountId: 'account', reviewId: 'review',
          sessionId: 'reporting-reviewer', findingIdentity: 'b'.repeat(64), workspace: { machineId: 'machine', path: '/repo' },
          body: request.body, bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'surviving-finding', transitions: [],
          anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
          author: { kind: 'workflow', runId: 'builtin-run' }, state: 'proposed', serverRevision: 1, createdAt: 1, updatedAt: 1 });
        savedComments.push(comment);
        return { comment };
      },
    });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [
      stop === 'model'
        ? { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: 'machine' },
          directory: { kind: 'path', path: '/repo' }, agentTarget, permissionMode: 'yolo' } }
        : { kind: 'session', session: { serverId: 'home', sessionId: 'stopped-reviewer' } },
      { kind: 'session', session: { serverId: 'home', sessionId: 'reporting-reviewer' } },
    ], instructions: 'Review independently' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = h.run(composed.definition, composed.inputs);
    try {
      const bothStarted = Promise.all([interruptedReviewerStarted.promise, survivorStarted.promise]).then(() => true);
      expect(await Promise.race([bothStarted, run.then(() => false)])).toBe(true);
      stopReviewer.resolve();
      await vi.waitFor(() => expect(h.store.list().find(row => row.blockId === 'step-1-reviewer-1'))
        .toMatchObject({ lifecycle: 'completed' }));
    } finally {
      // The native turn observer reports cancellation after the individual reviewer stops.
      stopReviewer.resolve();
      finishSurvivor.resolve();
    }
    expect(await run).toMatchObject({ state: 'succeeded', finalOutput: binding });
    const reopened = (await h.readReview(binding.reviewId))?.rounds[0];
    expect(reopened).toMatchObject({ state: 'partial', reviewerOutcomes: [
      { reviewerId: 'step-1-reviewer-1', outcome: 'cancelled', reason: { run: 'cancelled' } },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ] });
    expect(reopened?.reviewerOutcomes?.[0]?.reason).not.toHaveProperty('errorCode');
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { review: { state: 'partial', counts: { total: 1 } } },
    });
    await expect(h.executeAction('reviews.comments.list', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { items: [{ id: 'surviving-finding', body: expect.stringContaining('Validate before reading.'),
        sessionId: 'reporting-reviewer' }] },
    });
  });
  it('skips Fix when every reviewer stops despite a retained accepted finding', async () => {
    const acceptedFinding = ReviewCommentV1Schema.parse({ v: 1, id: 'accepted', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Accepted defect from the previous round', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'accepted', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'previous-run' }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const h = harness({
      reviewCounts: { total: 1, needsDecision: 0 }, comments: () => [acceptedFinding],
      reply: () => ({ kind: 'cancelled' }),
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'review.apply': ['agent'], 'session.message.send': ['agent'] } }),
    });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [
      { kind: 'session', session: { serverId: 'home', sessionId: 'first-reviewer' } },
      { kind: 'session', session: { serverId: 'home', sessionId: 'second-reviewer' } },
    ], sessionId: 'origin', instructions: 'Check the previous round', then: 'fix' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    expect(await h.run(composed.definition, composed.inputs)).toMatchObject({ state: 'succeeded',
      finalOutput: { review: { state: 'cancelled', counts: { total: 1, needsDecision: 0 } } } });
    expect((await h.readReview(binding.reviewId))?.rounds[0]?.state).toBe('cancelled');
    expect(h.sentMessages).toEqual([]);
  });
  it('returns the current human verdict from the canonical aggregate without another review pass', async () => {
    const principal = { kind: 'account' as const, accountId: 'account' };
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 }, reviewRequests: [
      { id: 'request', roundOrdinal: 1, principal, required: true, needsAccess: false },
    ], reviewVerdicts: [{ accountId: 'account', roundOrdinal: 1, verdict: 'request_changes', submittedAt: 2, revision: 1 }] });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'person', principal, required: true }],
      instructions: 'Please review these changes' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect(h.launches).toEqual([]);
    expect(h.aggregateReads).toEqual([]);
    await expect(h.executeAction('review.get', { reviewId: binding.reviewId }, { surface: 'ui' })).resolves.toMatchObject({
      ok: true, result: { review: { state: 'completed' }, human: { verdicts: [{ verdict: 'request_changes', revision: 1 }],
        needsYou: { needsYou: false, requestedVerdict: false } } },
    });
    expect(h.events).not.toContain('check');
  });
  it('retains a failed Session reviewer cause beside a successful engine reviewer', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 },
      reply: () => ({ kind: 'failed', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
        source: 'agent_session_error', occurredAt: 1, code: 'agent_cli_not_ready',
        failureCause: { phase: 'client_start', failureReason: 'unknown', code: 'agent_cli_not_ready', retryable: false } } }) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [
      { kind: 'session', session: { serverId: 'home', sessionId: 'selected-reviewer' } },
      { kind: 'engine', engineId: engine },
    ], instructions: 'Review independently' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    expect(await h.run(composed.definition, composed.inputs)).toMatchObject({ state: 'succeeded', finalOutput: binding });
    expect((await h.readReview(binding.reviewId))?.rounds[0]).toMatchObject({ state: 'partial', reviewerOutcomes: [
      { reviewerId: 'step-1-reviewer-1', outcome: 'failed', reason: { errorCode: 'agent_cli_not_ready',
        runtimeIssue: { source: 'agent_session_error', code: 'agent_cli_not_ready' } } },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ] });
  });
});
