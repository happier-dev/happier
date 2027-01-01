import { agentTarget, engine, otherEngine, historicalReview, engineReviewers, accepted, harness } from './builtins.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema, ReviewCommentV1Schema } from '@happier-dev/protocol';
import { SessionInputRequestV2Schema, settleSessionInputRequestV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { type WorkflowDefinitionV1, WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import * as reviewComposition from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each([false, true])('sends one explicit Fix request from persisted acceptance (one reviewer refused: %s)', async (reviewerRefused) => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'accepted', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Accepted defect', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'accepted', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const undecided = ReviewCommentV1Schema.parse({ ...comment, id: 'undecided', threadId: 'undecided',
      findingIdentity: 'b'.repeat(64), body: 'Undecided finding', reviewTriageStatus: undefined });
    const h = harness({ requireReviewWorkflowReadProof: true, ...(reviewerRefused ? { reviewerProvisioningRefusal: 'first' } : {}),
      reviewCounts: { total: 2, needsDecision: 1 }, comments: () => [comment, undecided],
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'review.apply': ['agent'], 'session.message.send': ['agent'] } }) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine },
      ...(reviewerRefused ? [{ kind: 'engine', engineId: otherEngine }] : [])],
      sessionId: 'origin', instructions: 'Review once', then: 'fix' });
    const binding = await h.admitReview(reviewInput);
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, binding);
    const run = await h.run(composed.definition, composed.inputs);
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded',
      finalOutput: { review: { state: reviewerRefused ? 'partial' : 'completed', counts: { total: 2, needsDecision: 1 } } } });
    if (reviewerRefused) expect((await h.readReview(binding.reviewId))?.rounds[0]?.reviewerOutcomes).toMatchObject([
      { reviewerId: 'step-1-reviewer-1', outcome: 'failed', reason: { run: 'launch_failed', errorCode: 'connected_service_run_materialization_blocked' } },
      { reviewerId: 'step-1-reviewer-2', outcome: 'completed' },
    ]);
    expect(h.sentMessages).toEqual([{ sessionId: 'origin', message: expect.stringContaining('Accepted defect') }]);
    expect(h.sentMessages[0]?.message).not.toContain('Undecided finding');
    // The Session that fixes may edit; a Session its person keeps read-only refuses the message instead.
    expect(h.sentPermissions).toEqual(['default']);
    const settleFix = (currentSessionPermissionCeiling: string) => settleSessionInputRequestV2({ currentSessionPermissionCeiling,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
      request: SessionInputRequestV2Schema.parse({ v: 2, producer: 'workflow', caller: { kind: 'host' },
        workflow: { purpose: 'invocation', runId: 'builtin-run', invocationRecordId: 'fix' },
        permission: { requestedPermissionCeiling: h.sentPermissions[0] } }) }).permission.admittedPermissionCeiling;
    expect(settleFix('default')).toBe('default');
    expect(() => settleFix('read-only')).toThrow('permission_escalation_denied');
    expect(h.launches.filter(({ request }) => request.intent === 'review').map(({ request }) => request.permissionMode))
      .toEqual(reviewerRefused ? ['read_only', 'read_only'] : ['read_only']);
    expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(reviewerRefused ? 2 : 1);
    expect(h.commentReads).toEqual([{ actionId: 'reviews.comments.list' }]);
    expect(h.aggregateReads).toEqual(['review']);
    expect(h.events).not.toContain('check');
  });
  it('fails the Fix and its Run with the refusal of the Session', async () => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'accepted', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Accepted defect', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'accepted', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open', reviewTriageStatus: 'accept',
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const messageRefusal = 'session_input_permission_ceiling_rejected';
    const h = harness({ messageRefusal, reviewCounts: { total: 1, needsDecision: 0 }, comments: () => [comment],
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'review.apply': ['agent'], 'session.message.send': ['agent'] } }) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }],
      sessionId: 'origin', instructions: 'Review once', then: 'fix' });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    expect(await h.run(composed.definition, composed.inputs)).toMatchObject({ state: 'interrupted', reason: messageRefusal });
    expect(h.sentMessages).toHaveLength(1);
    expect(h.store.list().find(row => row.blockId === 'fix')).toMatchObject({ lifecycle: 'failed',
      reason: messageRefusal });
  });
  it.each([
    { decision: 'undecided', requireApproval: false },
    { decision: 'undecided', requireApproval: true },
    { decision: 'ignored', requireApproval: false },
  ])('finishes Fix without asking or sending with only a $decision finding (Ask: $requireApproval)', async ({ decision, requireApproval }) => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'nit', accountId: 'account', reviewId: 'review',
      findingIdentity: 'a'.repeat(64),
      workspace: { machineId: 'machine', path: '/repo' }, body: 'Rename the helper', bodyVersion: 1,
      edits: [], flags: {}, dispositions: {}, threadId: 'nit', transitions: [],
      anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
      author: { kind: 'workflow', runId: 'builtin-run' }, state: 'open',
      ...(decision === 'ignored' ? { reviewTriageStatus: 'reject' } : {}),
      serverRevision: 3, createdAt: 1, updatedAt: 1 });
    const h = harness({ reviewCounts: { total: 1, needsDecision: decision === 'undecided' ? 1 : 0 }, comments: () => [comment],
      ...(requireApproval ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        actions: { 'review.apply': { approvalRequiredSurfaces: ['agent'] } } }) } : {}) });
    const reviewInput = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: engine }],
      sessionId: 'origin', instructions: 'Review once', then: 'fix' });
    const composed = reviewComposition.buildReviewStepsWorkflowV1(reviewInput, await h.admitReview(reviewInput));
    await expect(h.run(composed.definition, composed.inputs)).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { review: { counts: { total: 1, needsDecision: decision === 'undecided' ? 1 : 0 } } },
    });
    expect(h.sentMessages).toEqual([]);
  });
  it.each([
    { name: 'parent default', supplied: undefined, target: 'parent-session' },
    { name: 'supplied Session', supplied: { destination: { serverId: 'home', sessionId: 'supplied-session' } }, target: 'supplied-session' },
  ])('runs a child in the Session selected by the $name', async ({ supplied, target }) => {
    const h = harness({ session: () => 'Report delivered' });
    const childRef = 'plugin:external.workflow/write-report';
    const child = WorkflowDefinitionV1Schema.parse({ version: 1,
      inputs: [{ name: 'destination', valueType: 'json', required: false, inputType: { hostType: 'session' },
        default: { serverId: 'home', sessionId: 'child-session' } }],
      defaults: { agentTarget, conversation: { kind: 'input', name: 'destination' } },
      blocks: [{ kind: 'step', id: 'report', document: { text: 'Write the report', references: [], attachments: [] },
        input: [], result: { kind: 'text' } }],
    });
    const parent = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [{
      name: 'route', valueType: 'json', required: false,
      default: { destination: { serverId: 'home', sessionId: 'parent-session' } },
    }], blocks: [{ kind: 'workflow', id: 'child', workflowRef: childRef,
      input: { destination: { kind: 'input', name: 'route', path: ['destination'] } } }] });
    const snapshot = await accepted(parent, supplied === undefined ? {} : { route: supplied }, true, false, {
      admission: { kind: 'user' },
      effects: { readWorkflowDefinition: async () => ({ sourceKey: childRef, definition: child }) },
    });
    expect(await h.runAccepted(snapshot)).toMatchObject({ state: 'succeeded' });
    expect(h.sessionTargets).toEqual([target]);
  });

  it('runs admitted Review on its Machine and verifies in the selected reviewSession', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }, { verdict: 'converged' }], session: (id) => {
      expect(id).toBe('verify'); return 'verified';
    } });
    expect(await h.run(historicalReview(), {
      reviewers: engineReviewers([engine]), reviewSession: { serverId: 'home', sessionId: 'review-target' },
    })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    // c3fdd1c57c1 keeps Workflow Review on the admitted Machine while the
    // accepted Session binding remains its scope and verification destination.
    const reviews = h.launches.filter(({ request }) => request.intent === 'review');
    expect(reviews, JSON.stringify(h.store.list())).toHaveLength(2);
    for (const review of reviews) expect(review).toMatchObject({ sessionId: null,
      options: { targetMachineId: 'machine', workflowScope: { sessions: [{ serverId: 'home', sessionId: 'review-target' }] } },
    });
    expect(h.reviewReads).toEqual([]);
    expect(h.sessionTargets).toEqual(['review-target']);
  });
  it('resolves the admitted reviewSession once through comment transport', async () => {
    let accessObservations = 0;
    const h = harness({ reviewSessionAccess: observation => {
      accessObservations = observation;
      return observation === 1;
    } });
    const definition: WorkflowDefinitionV1 = { version: 1, defaults: {},
      inputs: [{ name: 'reviewSession', valueType: 'json', required: true, inputType: { hostType: 'session' } }],
      blocks: [{ kind: 'action', id: 'read', actionId: 'reviews.comments.list',
        input: { sessionId: { kind: 'input', name: 'reviewSession', path: ['sessionId'] } } }] };
    await expect(h.run(definition, { reviewSession: { serverId: 'home', sessionId: 'review-target' } }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(h.launches).toEqual([]);
    expect(h.reviewReads).toEqual(['review-target']);
    expect(h.sessionTargets).toEqual([]);
    expect(accessObservations).toBe(1);
  });
});
