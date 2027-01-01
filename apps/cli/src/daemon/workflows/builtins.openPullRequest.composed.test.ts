import { allowedPrAction, builtin, accepted, harness } from './builtins.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import { composeWorkflowRunWorkerUpdateV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import { type ActionExecutorDeps } from '@happier-dev/protocol';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each(['disagree', 'uncertain'] as const)('holds the PR effect on %s', async (opinion) => {
    const h = harness({ opinion });
    expect(await h.run(builtin('open-a-pull-request'), { base: 'main', title: 'PR' }, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.events).toEqual(['second-opinion']);
  });
  it.each(['allow', 'ask'] as const)('counts questions after a PR disagreement with an explicit %s profile', async (policy) => {
    const actionId = 'scm.pullRequest.openOrReuse';
    const profile = ApprovalProfileV1Schema.parse({ id: 'pr-policy', name: 'PR policy',
      ...(policy === 'allow' ? { approvalWaivedSurfaces: { [actionId]: ['agent'] } }
        : { actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }),
    });
    const questions: string[] = [];
    let approval: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]['request'] | undefined;
    const h = harness({ opinion: 'disagree',
      readApprovalProfile: id => bindApprovalProfileV1([{ id: profile.id, profile }], id),
      approvalsCreate: async ({ request }) => {
        approval = request;
        questions.push(request.actionId);
        return { artifactId: 'pr-approval' };
      },
      approvalsGet: async ({ artifactId }) => artifactId === 'pr-approval' ? approval ?? null : null,
    });
    const definition = builtin('open-a-pull-request');
    const runId = 'builtin-run';
    const snapshot = await accepted({ ...definition, defaults: { ...definition.defaults, approvalProfileId: profile.id } },
      { base: 'main', title: 'PR' }, false);
    const started = await h.runAccepted({ ...snapshot, origin: { kind: 'direct', ...snapshot.origin,
      authenticatedStarterV1: { requestRef: 'pr-start', requester: { serverId: 'home', accountId: 'account' } },
    } }, false, runId);
    expect(started, JSON.stringify(started)).toMatchObject({ state: 'waiting_for_review' });
    const held = h.store.list().filter(row => row.lifecycle === 'waiting_for_review');
    expect(held).toEqual([expect.objectContaining({ blockId: 'confirm-open-pr' })]);
    expect(questions).toEqual([]);
    expect(h.scmRequests).toEqual([]);
    const [wait] = held;
    if (!wait) throw new Error('Missing PR risk review');
    await h.store.commitFact({ key: wait.key, lifecycle: 'completed',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });

    const outcome = await h.runRetained(runId);
    if (policy === 'ask') {
      expect(outcome).toMatchObject({ state: 'paused', reason: 'approval_required' });
      expect(questions).toEqual([actionId]);
      expect(h.scmRequests).toEqual([]);
    } else {
      expect(outcome).toMatchObject({ state: 'succeeded', finalOutput: { pullRequest: { url: 'https://example.test/pr/1' } } });
      expect(questions).toEqual([]);
      expect(h.scmRequests).toHaveLength(1);
    }
  });
  it('reports the created PR and the remedy when attachment to its origin Session fails', async () => {
    const attachPullRequest = vi.fn(async () => { throw new Error('Attachment transport unavailable'); });
    const h = harness({ opinion: 'agree', actionsSettings: allowedPrAction, attachPullRequest });
    const run = await h.run(builtin('open-a-pull-request'), { base: 'main', title: 'PR', body: 'Details' });
    const url = 'https://example.test/pr/1';
    const remedy = 'Link the existing pull request to this Session.';
    expect(h.scmRequests).toEqual([expect.objectContaining({ input: expect.objectContaining({ cwd: '/repo', base: 'main', title: 'PR', body: 'Details' }) })]);
    expect(attachPullRequest).toHaveBeenCalledExactlyOnceWith({ kind: 'attach', sessionId: 'origin',
      pullRequest: { repository: 'acme/repo', number: 1 } }, expect.anything());
    const output = { success: true, result: 'created', pullRequest: { url },
      outcome: { kind: 'effect_applied_with_warning', effect: { kind: 'pull_request', url }, message: expect.stringContaining(remedy) } };
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: output, finalResult: { result: { kind: 'json', value: output } } });
    if (!run.finalResult) throw new Error('Missing PR final result');
    const recipient = composeWorkflowRunWorkerUpdateV1({ run: { id: 'builtin-run', state: 'succeeded', attentionRequired: false },
      finalResult: run.finalResult });
    expect(recipient?.result).toContain(url);
    expect(recipient?.result).toContain(remedy);
  });
  it('opens no PR when the person stops after the second opinion disagrees', async () => {
    let stopRequested = false;
    const h = harness({ opinion: 'disagree', actionsSettings: allowedPrAction,
      readRunControl: async () => stopRequested ? 'cancel_requested' : 'running' });
    const snapshot = await accepted(builtin('open-a-pull-request'), { base: 'main', title: 'PR' }, false);
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.scmRequests).toEqual([]);

    stopRequested = true;
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'cancelled' });
    expect(h.scmRequests).toEqual([]);
  });
  it('opens exactly one PR when the person continues after the second opinion disagrees', async () => {
    const h = harness({ opinion: 'disagree', actionsSettings: allowedPrAction });
    const snapshot = await accepted(builtin('open-a-pull-request'), { base: 'main', title: 'PR' }, false);
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.scmRequests).toEqual([]);

    const held = h.store.list().find(row => row.blockId === 'confirm-open-pr' && row.lifecycle === 'waiting_for_review');
    if (!held) throw new Error('Missing PR risk review');
    await h.store.commitFact({ key: held.key, lifecycle: 'completed',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0' } } });
    expect(await h.runAccepted(snapshot, false)).toMatchObject({ state: 'succeeded' });
    expect(h.scmRequests).toHaveLength(1);
  });
  it('links the opened PR to the origin Session', async () => {
    const attachPullRequest = vi.fn(async () => ({ kind: 'attached' as const, bindingId: 'binding-one' }));
    const h = harness({ opinion: 'agree', actionsSettings: allowedPrAction, attachPullRequest });
    expect(await h.run(builtin('open-a-pull-request'), { base: 'main', title: 'PR' })).toMatchObject({ state: 'succeeded' });
    expect(h.scmRequests).toHaveLength(1);
    expect(attachPullRequest).toHaveBeenCalledExactlyOnceWith({
      kind: 'attach', sessionId: 'origin', pullRequest: { repository: 'acme/repo', number: 1 },
    }, expect.anything());
  });
});
