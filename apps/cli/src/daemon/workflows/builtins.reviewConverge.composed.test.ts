import { agentTarget, engine, otherAgentTarget, otherEngine, allowedCommentActions, askCommentActions, builtin, historicalReview, engineReviewers, accepted, harness } from './builtins.composed.testkit';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { describe, expect, it, vi } from 'vitest';
import { readBackendTargetRefV2, type JsonValue, ReviewCommentV1Schema } from '@happier-dev/protocol';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it('READY311 interrupts before Fix when the acknowledged reviewer never executed', async () => {
    const h = harness({ reviewerProvisioningRefusal: 'retained', reviewCounts: { total: 0, needsDecision: 0 } });
    const reviewers = [{ kind: 'engine', engineId: engine }];
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers, then: 'fix' });
    const run = await h.runAccepted(snapshot);
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const reviewRound = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    expect((await h.readReview(reviewRound.reviewId))?.rounds[0]).toMatchObject({ state: 'failed', reviewerOutcomes: [
      { reason: { errorCode: 'connected_service_run_materialization_blocked' } },
    ] });
    expect(h.store.list().find(row => row.blockId === 'fix')).toBeUndefined();
    expect(run).toMatchObject({ state: 'interrupted', reason: 'connected_service_run_materialization_blocked' });
  });
  it('READY311 skips Fix for a complete review with zero findings', async () => {
    const h = harness({ reviewCounts: { total: 0, needsDecision: 0 } });
    const snapshot = await accepted(builtin('review-and-converge'), { reviewers: [{ kind: 'engine', engineId: engine }], then: 'fix' });
    const run = await h.runAccepted(snapshot);
    expect(h.store.list().find(row => row.blockId === 'fix')).toMatchObject({ lifecycle: 'skipped' });
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: { review: { review: { state: 'completed', counts: { total: 0 } } } } });
  });
  it('runs default Review without missing Judge results and verifies before the second panel', async () => {
    let comments = [ReviewCommentV1Schema.parse({ v: 1, id: 'finding-1', accountId: 'account', projectId: 'project',
      sessionId: 'origin', anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'A material finding', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: {}, dispositions: {}, threadId: 'finding-1', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 })];
    const h = harness({ comments: () => comments, checks: [{ verdict: 'continue' }, { verdict: 'converged' }], session: (id, input) => {
      expect(id).toBe('verify');
      expect(input.values).toHaveLength(1); expect(JSON.stringify(input.values)).toContain('finding-1');
      comments = []; return 'verified and fixed';
    } });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]) })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).not.toContain('judge');
    expect(h.events.indexOf('verify')).toBeGreaterThan(h.events.indexOf('check'));
    expect(h.events.slice(h.events.indexOf('verify') + 1).filter((event) => event === 'review')).toHaveLength(2);
    expect(h.launches.filter(({ request }) => request.intent === 'review').every(({ request, sessionId }) =>
      sessionId === null && request.instructions === 'Review the changes made in this session.')).toBe(true);
    expect(String(h.launches.find(({ request }) => request.intent === 'agent')?.request.instructions)).toContain('A material finding');
  });
  it.each([{ engines: ['codex'] }, { engines: [engine, otherEngine] }])('supplies the complete requested engine set to Check for a zero-finding panel: $engines', async ({ engines }) => {
    const h = harness();
    const reviewers = engineReviewers(engines);
    await h.run(historicalReview(), { reviewers, maxRounds: 1 });
    const check = h.store.list().find(row => row.blockId === 'check');
    // READY227 supplied completed/materialized outcomes and no commentIds,
    // but omitted the requested engines, so Check could not establish coverage.
    expect(check?.input?.input).toContainEqual(reviewers);
    expect(check?.input?.input).toContainEqual(expect.arrayContaining(engines.map(() => expect.objectContaining({
      status: 'completed', results: { review: expect.objectContaining({ commentIds: [],
        perEngineOutcome: [expect.objectContaining({ key: reviewReviewerIdForSelectionV1(0), outcome: 'completed', materialization: { kind: 'complete' } })],
      }) },
    }))));
  });
  it('reports once without fixing or another panel, with Judge off', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }], session: (id, input) => {
      expect(id).toBe('report');
      expect(input.values).toHaveLength(1); return 'verified only';
    } });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), apply: 'report' })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 1 } });
    expect(h.events.filter((event) => event === 'review')).toHaveLength(2); expect(h.events).not.toContain('verify');
  });
  it('notifies after non-convergence without parking or leaving the next run blocked', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }] });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), maxRounds: 1 })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.notifications).toHaveLength(1); expect(h.store.list().some((row) => row.lifecycle === 'waiting_for_review')).toBe(false);
  });
  it('retains a failed reviewer as check evidence rather than losing the round', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }], reviewerFailureCode: 'native_review_failed' });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), maxRounds: 1 }))
      .toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(String(h.launches.find(({ request }) => request.intent === 'agent')?.request.instructions)).toContain('native_review_failed');
    expect(h.notifications).toHaveLength(1);
  });
  it('collects a reviewer that provably launched no run while preserving its successful sibling', async () => {
    const h = harness({ checks: [{ verdict: 'continue' }], reviewLaunchFailureAgentId: agentTarget.identity.localId });
    expect(await h.run(historicalReview(), { reviewers: engineReviewers([engine, otherEngine]), maxRounds: 1 }))
      .toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.store.list().map(({ blockKind, lifecycle, reason }) => ({ blockKind, lifecycle, reason })))
      .toContainEqual({ blockKind: 'action', lifecycle: 'failed', reason: 'execution_run_target_unavailable' });
    const reviewLaunches = h.launches.filter(({ request }) => request.intent === 'review');
    expect(reviewLaunches).toHaveLength(1);
    expect(areSameAgentRoutingIdentity(
      readBackendTargetRefV2(reviewLaunches[0].request.backendTarget).backendId,
      otherAgentTarget.identity.localId,
    )).toBe(true);
    expect(h.notifications).toHaveLength(1);
  });
  it.each([
    { verdict: 'dismiss', project: true }, { verdict: 'dismiss', project: false },
    { verdict: 'uphold', project: true }, { verdict: 'uphold', project: false },
  ] as const)('applies $verdict through the canonical scoped CAS Action (project: $project)', async ({ verdict, project }) => {
    const scope: Record<string, JsonValue> = project ? { projectId: 'project' } : { workspace: { machineId: 'machine', path: '/repo' } };
    let comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding-1', accountId: 'account', ...scope,
      sessionId: 'origin', anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'A disputed finding', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: { disputed: true }, dispositions: {}, threadId: 'finding-1', transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 2 });
    const writes: unknown[] = [];
    const h = harness({ actionsSettings: allowedCommentActions, comments: () => [comment], judgeVerdicts: [{ commentId: comment.id, verdict,
      reason: 'Concrete evidence', expectedServerRevision: comment.serverRevision, expectedState: comment.state,
      clientMutationId: 'judge-finding-1-r2', ...scope,
      ...(verdict === 'dismiss' && project ? { evidence: [{ kind: 'reasoning', message: 'Proof' }] } : {}) }],
      checks: [{ verdict: verdict === 'dismiss' ? 'converged' : 'continue' }],
      commentWrite: async (actionId, input) => {
        writes.push(input);
        expect(actionId).toBe(verdict === 'dismiss' ? 'reviews.comments.transition' : 'reviews.comments.setDisposition');
        comment = { ...comment, serverRevision: 3, ...(verdict === 'dismiss' ? { state: 'dismissed' as const }
          : { dispositions: { 'workflow:builtin-run': 'blocking' as const } }) };
        return { comment };
      },
    });
    const retained = await accepted(historicalReview(), { reviewers: engineReviewers([engine]), useJudge: true, maxRounds: 1 });
    expect(await h.runAccepted(retained)).toMatchObject({ state: 'succeeded' });
    expect(writes).toEqual([expect.objectContaining({ ...scope, commentId: 'finding-1', expectedServerRevision: 2,
      clientMutationId: 'judge-finding-1-r2', ...(verdict === 'dismiss' ? { expectedState: 'open', toState: 'dismissed', reason: 'Concrete evidence',
        ...(project ? { evidence: [{ kind: 'reasoning', message: 'Proof' }] } : {}) }
        : { disposition: 'blocking' }) })]);
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    expect(String(check?.request.instructions)).toContain(verdict === 'dismiss' ? 'dismissed' : 'blocking');
  });
  it('keeps a rejected CAS verdict unresolved and reaches the persisted convergence check', async () => {
    const comment = ReviewCommentV1Schema.parse({ v: 1, id: 'finding-1', accountId: 'account', projectId: 'project',
      sessionId: 'origin', anchor: { kind: 'line', filePath: 'a.ts', line: 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: 'Unresolved after concurrent edit', bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: 'builtin-run' },
      state: 'open', flags: { disputed: true }, dispositions: {}, threadId: 'finding-1', transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 3 });
    const h = harness({ actionsSettings: allowedCommentActions, judgeVerdicts: [{ commentId: 'finding-1', verdict: 'dismiss', reason: 'Evidence',
      expectedServerRevision: 2, expectedState: 'open', clientMutationId: 'judge-r2', projectId: 'project' }],
      comments: () => [comment], checks: [{ verdict: 'continue' }],
      commentWrite: async () => ({ ok: false, errorCode: 'review_comment_conflict', error: 'review_comment_conflict' }),
    });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), useJudge: true, maxRounds: 1 }))
      .resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.events).toContain('check');
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    expect(String(check?.request.instructions)).toContain('Unresolved after concurrent edit');
    expect(comment.state).toBe('open');
    expect(h.store.list().find((row) => row.blockId === 'dismiss-project'))
      .toMatchObject({ lifecycle: 'failed', reason: 'review_comment_conflict' });
    expect(h.notifications).toHaveLength(1);
  });
  it.each([false, true])('reads only current panel findings amid retained session history (Judge: %s)', async (useJudge) => {
    const comments = Array.from({ length: 54 }, (_, index) => ReviewCommentV1Schema.parse({ v: 1,
      id: `finding-${index}`, accountId: 'account', projectId: 'project', sessionId: 'origin',
      anchor: { kind: 'line', filePath: 'a.ts', line: index + 1 }, snapshot: { kind: 'none', capturedAt: 1 },
      body: `Persisted finding body [${index}]`, bodyVersion: 1, edits: [], author: { kind: 'workflow', runId: index < 51 ? 'other-run' : 'builtin-run' },
      state: 'resolved', flags: {}, dispositions: {}, threadId: `finding-${index}`, transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 1 }));
    const current = comments.slice(-3);
    const unrelated = comments.slice(0, -3);
    const h = harness({ comments: () => comments, panelCommentIds: current.map((comment) => comment.id) });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), maxRounds: 1, useJudge }))
      .resolves.toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    for (const comment of current) expect(String(check?.request.instructions)).toContain(comment.body);
    for (const comment of unrelated) expect(String(check?.request.instructions)).not.toContain(comment.body);
    expect(h.commentReads).toHaveLength(current.length * (useJudge ? 2 : 1));
    expect(h.commentReads.every((read) => read.actionId === 'reviews.comments.get' && current.some((comment) => comment.id === read.commentId))).toBe(true);
    const judge = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Rule only on disputed'));
    if (useJudge) {
      for (const comment of current) expect(String(judge?.request.instructions)).toContain(comment.body);
      for (const comment of unrelated) expect(String(judge?.request.instructions)).not.toContain(comment.body);
    } else expect(judge).toBeUndefined();
  });
  it('keeps a missing panel comment as persisted convergence failure evidence', async () => {
    const h = harness({ panelCommentIds: ['missing-finding'], checks: [{ verdict: 'continue' }] });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), maxRounds: 1 }))
      .resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { kind: 'exhausted', rounds: 1 } });
    const check = h.launches.find(({ request }) => typeof request.instructions === 'string' && request.instructions.includes('Check convergence'));
    expect(String(check?.request.instructions)).toContain('review_comment_not_found');
    expect(h.notifications).toHaveLength(1);
  });
  it('refuses an undeclared apply mode before launching any reviewer or verification turn', async () => {
    const h = harness();
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), apply: 'anything' })).rejects.toThrow('invalid_input');
    expect(h.launches).toEqual([]);
    expect(h.events).toEqual([]);
  });
  it.each(['uphold', 'dismiss'] as const)('keeps the person\'s own Ask first for Judge %s before the native mutation', async verdict => {
    // Starting the Run answers the default question (84270874eb2); an Ask the person set stays.
    const h = harness({ actionsSettings: askCommentActions, judgeVerdicts: [{ commentId: 'finding-1', verdict, reason: 'Evidence',
      expectedServerRevision: 2, expectedState: 'open', clientMutationId: 'judge-r2', projectId: 'project' }],
      checks: [{ verdict: 'continue' }],
      commentWrite: async () => { throw new Error('Unapproved comment mutation'); },
    });
    await expect(h.run(historicalReview(), { reviewers: engineReviewers([engine]), useJudge: true, maxRounds: 1 }))
      .resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true, finalOutput: { kind: 'exhausted', rounds: 1 } });
    expect(h.events).not.toContain(verdict === 'uphold' ? 'reviews.comments.setDisposition' : 'reviews.comments.transition');
    expect(h.events).toContain('check');
    expect(h.store.list().find((row) => row.blockId === `${verdict}-project`))
      .toMatchObject({ lifecycle: 'failed', reason: 'approvals_not_supported' });
  });
});
