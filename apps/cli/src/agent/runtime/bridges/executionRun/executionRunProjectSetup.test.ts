import { EventEmitter, once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions';
import { RetainedExecutionRunRecordSchema, projectRetainedExecutionRunState } from './retainedState';
import type { ExecutionRunState } from './executionRunTypes';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createExecutionRunProjectSetupProjection, createExecutionRunProjectSetupProjectionOwner, projectExecutionRunSetupBase } from './executionRunProjectSetup';

describe('Execution Run setup snapshot publication', () => {
  it.each([
    { name: 'scheduled Workflow', originWorkflowRunId: 'scheduled', workflowOwnsRunFailure: true, expected: 'scheduled' },
    { name: 'manual or older Workflow', originWorkflowRunId: 'manual-or-older', expected: undefined },
    { name: 'direct Run', expected: undefined },
    { name: 'scheduled Workflow with an unavailable requester Home', originWorkflowRunId: 'scheduled',
      workflowOwnsRunFailure: true, code: 'project_requester_home_unavailable', expected: undefined },
    { name: 'scheduled Workflow whose Run host was lost before recording a turn', originWorkflowRunId: 'scheduled',
      workflowOwnsRunFailure: true, code: 'execution_run_host_lost', noTurn: true, expected: undefined },
  ] as const)('projects the notification owner for a failed $name', ({ name: _name, expected, ...fixture }) => {
    const { code = 'agent_stopped_with_error', noTurn = false, ...origin } = { code: undefined, noTurn: false, ...fixture };
    const run: ExecutionRunState = {
      runId: 'child', callId: 'call', sidechainId: 'sidechain', sessionId: null, depth: 0,
      intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude',
      instructions: 'Do the work', permissionMode: 'workspace_write', retentionPolicy: 'resumable',
      runClass: 'long_lived', ioMode: 'request_response', status: 'failed', startedAtMs: 1, finishedAtMs: 2, error: { code },
      ...(noTurn ? {} : { inputTurns: { occurrenceId: 'occurrence', last: { turnId: 'turn', inputIds: ['input'], state: 'failed' } } }),
      ...origin,
    };
    const retained = RetainedExecutionRunRecordSchema.parse(JSON.parse(JSON.stringify({
      ownerPid: null, state: projectRetainedExecutionRunState(run),
    })));
    const snapshot = projectExecutionRunSetupBase(retained.state, { accountId: 'account', machineId: 'machine' });
    const operation = ActionOperationSnapshotV1Schema.parse({ ...snapshot, revision: 1 });
    expect(operation).toMatchObject({ operationId: 'child', state: 'failed', error: { errorCode: code } });
    expect(operation.originRunId).toBe(expected);
  });

  it.each(['succeeded', 'cancelled'] as const)('publishes a valid %s operation for a Run with a reason', (status) => {
    const scope = { accountId: 'account', machineId: 'machine' };
    const error = status === 'succeeded' ? { code: 'codex_output_limit' } : { code: 'execution_run_transcript_custody_unavailable' };
    const snapshot = projectExecutionRunSetupBase({ runId: 'run', status, startedAtMs: 1, finishedAtMs: 2, error }, scope);

    const operation = ActionOperationSnapshotV1Schema.parse({ ...snapshot, revision: 1 });
    expect(operation.state).toBe(status);
    expect(operation).not.toHaveProperty('error');
  });
  it('publishes equal progress and owner facts once, and still carries their real changes', () => {
    const scope = { accountId: 'account', machineId: 'machine' };
    let publications = 0;
    const setup = createExecutionRunProjectSetupProjection({ runId: 'run', scope, signal: new AbortController().signal,
      readBaseSnapshot: () => ({ version: 1, operationId: 'run', actionId: 'execution.run.start', state: 'running',
        scope, title: 'Run', createdAt: 1, startedAt: 1, cancellation: 'supported' }), publish: () => { publications++; } });
    for (let i = 0; i < 100; i++) {
      setup.context.operationProgress?.update({ phase: 'preparing', label: 'Preparing' });
      setup.context.operationOwnerUpdate?.update({ observation: null, state: 'running', cancellation: 'supported' });
    }
    expect(publications).toBe(1);
    expect(setup.snapshot()?.progress).toEqual({ kind: 'phase', phase: 'preparing', label: 'Preparing' });
    setup.context.operationProgress?.update({ phase: 'ready', label: 'Ready' });
    expect(publications).toBe(2);
    expect(setup.snapshot()?.progress).toEqual({ kind: 'phase', phase: 'ready', label: 'Ready' });
  });
  it.each([true, false])('waits for new Run setup progress only when a revision is supplied (%s)', async (sinceRevision) => {
    const observer = new AbortController();
    const scope = { accountId: 'account', machineId: 'machine' };
    const runId = 'run';
    const runtime = createHostActionOperationRuntime({ machineId: scope.machineId,
      resolveAccountId: async () => scope.accountId });
    const changes = new EventEmitter();
    const waitingForChange = Promise.withResolvers<string>();
    const waitingAgain = Promise.withResolvers<string>();
    let settled = false;
    const publish = () => { changes.emit('change', runId); };
    const setup = createExecutionRunProjectSetupProjection({ runId, scope, signal: new AbortController().signal, publish,
      readBaseSnapshot: () => projectExecutionRunSetupBase({ runId, startedAtMs: 1,
        ...(settled ? { status: 'succeeded', finishedAtMs: 2 } : { status: 'running' }) }, scope),
    });
    let changesObserved = 0;
    const detach = runtime.attachOwner(createExecutionRunProjectSetupProjectionOwner({
      getSetup: id => id === runId ? setup : undefined,
      listIds: () => [runId],
      async waitForChange(_id, signal) {
        const change = once(changes, 'change', { signal });
        if (changesObserved++ === 0) waitingForChange.resolve('waiting');
        else waitingAgain.resolve('waiting again');
        await change;
      },
      subscribe(listener) { changes.on('change', listener); return () => { changes.off('change', listener); }; },
    }));
    const initial = await runtime.handlers.getV2({ operationId: runId });
    if (initial.kind !== 'found') throw new Error('Expected to read the Run setup');
    const read = runtime.handlers.getV2({ operationId: runId, waitForTerminal: true,
      ...(sinceRevision ? { sinceRevision: initial.operation.revision } : {}) }, { signal: observer.signal });
    try {
      expect(await Promise.race([read, waitingForChange.promise])).toBe('waiting');
      setup.context.operationProgress.update({ phase: 'preparing', label: 'Preparing' });
      const next = await Promise.race([read, waitingAgain.promise]);
      if (sinceRevision) {
        expect(next).toMatchObject({ kind: 'found', operation: { state: 'running', revision: initial.operation.revision + 1,
          progress: { kind: 'phase', phase: 'preparing', label: 'Preparing' } } });
      } else {
        expect(next).toBe('waiting again');
        settled = true;
        publish();
        await expect(read).resolves.toMatchObject({ kind: 'found', operation: { state: 'succeeded', settledAt: 2 } });
      }
    } finally {
      observer.abort();
      await read.catch(() => undefined);
      detach();
    }
  });

  it('does not create a push-refresh feedback loop for equal reviews and publishes a changed review once', async () => {
    const controller = new AbortController();
    const scope = { accountId: 'account', machineId: 'machine' };
    const pushed: ActionOperationSnapshotV1[] = [];
    const runtime = createHostActionOperationRuntime({ machineId: scope.machineId,
      resolveAccountId: async () => scope.accountId, publishSnapshot: snapshot => { pushed.push(snapshot); } });
    const listeners = new Set<(id: string) => void>();
    const setup = createExecutionRunProjectSetupProjection({ runId: 'run', scope, signal: controller.signal,
      readBaseSnapshot: () => ({ version: 1, operationId: 'run', actionId: 'execution.run.start', state: 'running',
        scope, title: 'Run', createdAt: 1, startedAt: 1, cancellation: 'supported' }),
      publish: () => { for (const listener of listeners) listener('run'); },
    });
    const detach = runtime.attachOwner(createExecutionRunProjectSetupProjectionOwner({
      getSetup: id => id === 'run' ? setup : undefined, listIds: () => ['run'],
      waitForChange: async () => { throw new Error('A snapshot read must not wait for execution'); },
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    }));
    setup.context.operationOwnerUpdate?.update({ domainRef: { kind: 'projectCommand', purpose: 'setup',
      serverId: 'home', machineId: scope.machineId, workspaceRefId: 'workspace', cwd: '/workspace' } });
    let details = { kind: 'pendingApproval' as const, code: 'project_setup_consent_required' as const,
      reviewedEffectDigest: 'first', reviewedEffect: { commands: ['install'] } };
    const waiting = setup.context.operationReview!.waitForResume(details, { review: async () => ({ ...details }) });
    const completed = waiting.catch(() => undefined);
    try {
      const initial = await runtime.handlers.getV2({ operationId: 'run', refreshSetupReview: true });
      pushed.length = 0;
      for (let i = 0; i < 100; i++) await runtime.handlers.getV2({ operationId: 'run', refreshSetupReview: true });
      expect(pushed).toHaveLength(0);
      expect(await runtime.handlers.getV2({ operationId: 'run', refreshSetupReview: true })).toEqual(initial);
      details = { ...details, reviewedEffectDigest: 'changed', reviewedEffect: { commands: ['build'] } };
      const changed = await runtime.handlers.getV2({ operationId: 'run', refreshSetupReview: true });
      expect(pushed).toHaveLength(1);
      expect(changed).toMatchObject({ kind: 'found', operation: { setupReview: details } });
      expect(initial.kind === 'found' && changed.kind === 'found' && changed.operation.revision > initial.operation.revision).toBe(true);
    } finally { detach(); controller.abort(); await completed; }
  });
});
