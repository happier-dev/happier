import { omissionDefinition, startRunForOmissionRepair, holdOmissionTurn } from './composedWorkflowHarnessCases.composed.testkit';
import { openWorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { accountId, leafLabel, openRowProgress, rowFor, sessionInputBoundary, step } from './composedWorkflowHarness.composed.testkit';
import { workflowRunRevisionRecordIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { expect, it, vi } from 'vitest';
import { type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { WorkflowRuntimeInterruption } from './coordinator';


it.each(['next always', 'next failure', 'previous failure', 'cleanup walk'] as const)(
  'crosses omitted Workflow neighbors for %s', async mode => {
    const source = step('source');
    const target = { ...step('omit'), ...(mode === 'next always' ? { runWhen: 'always' as const }
      : mode === 'next failure' ? { runWhen: 'failure' as const } : {}) };
    const cleanup = { ...step('first-cleanup'), runWhen: 'always' as const };
    const last = mode === 'previous failure' ? { ...step('last'), runWhen: 'failure' as const }
      : mode === 'cleanup walk' ? { ...step('last'), runWhen: 'always' as const } : step('last');
    const blocks = [source, ...(mode === 'cleanup walk' ? [cleanup] : []), target, last];
    const held = holdOmissionTurn('source', { source: 'failed' });
    const run = await startRunForOmissionRepair(omissionDefinition(blocks), { sessionInput: held.input });
    const running = run.coordinate(0);
    void running.catch(held.started.reject);
    try {
      await held.started.promise;
      await expect(run.edit(0, omissionDefinition(blocks.filter(block => block.id !== target.id))))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    } finally { held.release.resolve(); }
    // An unhandled Session failure stays available for explicit recovery.
    const expectedState = mode === 'previous failure' ? 'succeeded' : mode === 'cleanup walk' ? 'failed' : 'interrupted';
    await expect(running).resolves.toMatchObject({ state: expectedState });
    expect(rowFor(run.storage, 'source')?.lifecycle).toBe('failed');
    expect(rowFor(run.storage, 'last')?.lifecycle).toBe(
      mode === 'previous failure' || mode === 'cleanup walk' ? 'completed' : undefined);
    expect(rowFor(run.storage, 'omit')).toBeUndefined();
  });

it('reclaims a pending retry pinned before a Workflow omission', async () => {
  const source = step('source', { result: { kind: 'json',
    schema: { type: 'object', properties: { locator: { type: 'string' } }, required: ['locator'] } } });
  const input = {
    v: 1, automationRequestId: 'retry-omission', browserSessionId: 'browser-session', viewId: 'view',
    navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'workflow', id: 'retry-omission' },
    actionKind: 'waitFor', timeoutMs: 5000,
  };
  const target: WorkflowDefinitionV1['blocks'][number] = {
    kind: 'action', id: 'target', actionId: 'browser.automation.waitFor', timeoutMs: 1_000,
    retry: { maxAttempts: 2, allowSideEffects: true },
    input: { ...Object.fromEntries(Object.entries(input).map(([name, value]) => [name, { kind: 'literal', value }])),
      payload: { kind: 'result', producer: { blockId: source.id, scope: { kind: 'current' } }, path: [] } },
  };
  const lifetime = new AbortController();
  const started = Promise.withResolvers<void>();
  const firstStopped = Promise.withResolvers<void>();
  const dispatched: unknown[] = [];
  const runtimeActionExecute = async (request: Parameters<NonNullable<Parameters<typeof createActionExecutor>[0]['runtimeActionExecute']>>[0]) => {
    dispatched.push(request.input);
    if (dispatched.length === 1) {
      started.resolve();
      await firstStopped.promise;
    }
    return { v: 1, automationRequestId: input.automationRequestId, status: 'succeeded', durationMs: 1,
      adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: false,
      navigationGenerationBefore: 1, navigationGenerationAfter: 1, controlEpochBefore: 0, controlEpochAfter: 0 } as const;
  };
  const run = await startRunForOmissionRepair(omissionDefinition([source, target]), {
    sessionInput: sessionInputBoundary({ source: { kind: 'final_text', text: JSON.stringify({ locator: 'text=From session' }) } }),
    action: {
      executor: createActionExecutor({ ...createUnavailableActionTransportDeps(), runtimeActionExecute }),
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true }),
      observeRun: async () => { throw new Error('Browser Action cannot open a Run'); },
    },
  }, undefined, operation => {
    if (operation.operation === 'invocations.admit' && Array.isArray(operation.invocations) && operation.invocations.some(row => row.replaces)) {
      lifetime.abort(new WorkflowRuntimeInterruption());
    }
  });
  const running = run.coordinate(0, lifetime.signal);
  void running.then(() => started.reject(new Error('Action did not start')), started.reject);
  try {
    await started.promise;
    expect(dispatched).toEqual([expect.objectContaining({ payload: { locator: 'text=From session' } })]);
    await expect(run.edit(0, omissionDefinition([source])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(run.storage.rows().find(({ index }) => index.attempt === '1')?.index.lifecycle).toBe('pending');
    await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
      expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'succeeded' });
    expect(dispatched).toHaveLength(2);
    expect(dispatched[1]).toEqual(dispatched[0]);
    expect(run.storage.rows().find(({ index }) => index.attempt === '1')?.index.lifecycle).toBe('completed');
  } finally { firstStopped.resolve(); }
});

it.each(['queued workflow', 'reclaimed queued workflow', 'queued agent', 'reclaimed queued agent', 'wait count', 'queued workflow after insertion'] as const)(
  'honors structural omission at the capacity frontier: %s', async mode => {
    const wait = mode === 'wait count';
    const reclaim = mode.startsWith('reclaimed');
    const agent = mode.endsWith('agent');
    const dispatched = agent ? 'omit' : 'child';
    const inserted = mode === 'queued workflow after insertion';
    const sourcesStarted = Promise.withResolvers<void>();
    const letSourcesFinish = Promise.withResolvers<void>();
    const source = step('source', { input: [{ kind: 'item', field: 'value' }] });
    const result = { kind: 'result' as const, producer: { blockId: 'source', scope: { kind: 'current' as const } }, path: [] };
    const target: WorkflowDefinitionV1['blocks'][number] = wait
      ? { kind: 'wait', id: 'omit', document: { text: 'Ask', references: [], attachments: [] }, result: { kind: 'text' } }
      : agent ? step('omit', { oneAtATime: true, input: [result] })
      : { kind: 'workflow', id: 'omit', oneAtATime: true, workflowRef: 'builtin:child', input: { prepared: result } };
    const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
      items: { kind: 'literal', value: ['first', 'second', 'third', 'fourth'] } }, body: [source, target] } satisfies WorkflowDefinitionV1['blocks'][number];
    const held = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    let hold = true;
    const boundary = sessionInputBoundary({ source: { kind: 'final_text', text: 'Prepared by real Session' } }, { onObserve: async (id, signal) => {
      if (inserted && id === 'source') {
        sourcesStarted.resolve();
        await letSourcesFinish.promise;
        return;
      }
      if (!hold || id !== (wait ? 'source' : dispatched)) return;
      if (!wait) hold = false;
      held.resolve();
      if (reclaim) {
        const abandoned = Promise.withResolvers<void>();
        const stop = () => abandoned.reject(signal?.reason);
        signal?.throwIfAborted();
        signal?.addEventListener('abort', stop, { once: true });
        try { await Promise.race([gate.promise, abandoned.promise]); }
        finally { signal?.removeEventListener('abort', stop); }
      } else await gate.promise;
    } });
    const child = { ...omissionDefinition([step('child', { input: [{ kind: 'input', name: 'prepared' }] })]),
      inputs: [{ name: 'prepared', valueType: 'string', required: true }] } satisfies WorkflowDefinitionV1;
    const run = await startRunForOmissionRepair(omissionDefinition([loop]), { sessionInput: boundary },
      async () => ({ definition: child, sourceKey: 'builtin:child' }));
    const rows = () => run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === 'omit');
    const running = run.coordinate(0, reclaim ? lifetime.signal : undefined);
    void running.then(() => held.reject(new Error('No held turn')), error => {
      held.reject(error);
      if (inserted) sourcesStarted.reject(error);
    });
    const question = { kind: 'wait', id: 'later-review', runWhen: 'failure',
      document: { text: 'Review if the child fails', references: [], attachments: [] },
    } satisfies WorkflowDefinitionV1['blocks'][number];
    try {
      if (inserted) {
        await sourcesStarted.promise;
        await expect(run.edit(0, omissionDefinition([{ ...loop, body: [source, target, question] }])))
          .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
        letSourcesFinish.resolve();
      }
      await held.promise;
      if (!wait) {
        await vi.waitFor(() => expect(rows().filter(({ index }) => index.lifecycle === 'waiting_for_capacity')).toHaveLength(3));
        expect(boundary.enqueue.mock.calls.find(([request]) => leafLabel(request.text) === dispatched)?.[0].text)
          .toContain('Prepared by real Session');
      }
      await expect(run.edit(inserted ? 1 : 0, omissionDefinition([{ ...loop, body: inserted ? [source, question] : [source] }])))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: inserted ? 2 : 1 } });
      await expect.soft(run.read()).resolves.toMatchObject({ ok: true,
        result: { editor: { omittedSteps: [{ blockId: 'omit', remainingPieces: wait ? 4 : 3 }] } } });
      if (reclaim) {
        lifetime.abort(new WorkflowRuntimeInterruption());
        await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
          expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
      }
    } finally { hold = false; gate.resolve(); letSourcesFinish.resolve(); }
    await expect(reclaim ? run.coordinate(1) : running).resolves.toMatchObject({ state: 'succeeded' });
    expect(rows().map(({ index }) => index.lifecycle).sort()).toEqual(wait ? [] : ['completed', 'skipped', 'skipped', 'skipped']);
    expect(boundary.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === dispatched)).toHaveLength(wait ? 0 : 1);
  });

it.each(['retry', 'reclaim'] as const)('settles a started Code step after omission: %s', async mode => {
  const code = {
    kind: 'code', id: 'omit-code', input: [], timeoutMs: 3_000, retry: { maxAttempts: 2, allowSideEffects: true },
    code: `
      const { existsSync, writeFileSync } = await import('node:fs');
      if (existsSync('started')) return { retried: true };
      writeFileSync('started', 'first attempt');
      const { setTimeout } = await import('node:timers/promises');
      await setTimeout(60000);
    `,
  } satisfies WorkflowDefinitionV1['blocks'][number];
  const next = step('after-code');
  const lifetime = new AbortController();
  const run = await startRunForOmissionRepair(omissionDefinition([code, next]), { sessionInput: sessionInputBoundary(), action: {
    executor: createActionExecutor(createUnavailableActionTransportDeps()),
    buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
      serverId: 'server-1', runtimeAccountId: accountId }),
    observeRun: async () => { throw new Error('Code must not start a detached Run'); },
  } });
  const running = run.coordinate(0, lifetime.signal);
  void running.catch(() => undefined);
  try {
    await vi.waitFor(() => {
      const row = rowFor(run.storage, code.id);
      expect(row).toMatchObject({ lifecycle: 'running' });
    });
    await expect(run.edit(0, omissionDefinition([next])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    if (mode === 'reclaim') {
      lifetime.abort(new WorkflowRuntimeInterruption());
      await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
        expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
      await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'outcome_uncertain' });
      expect(rowFor(run.storage, code.id)).toMatchObject({ lifecycle: 'outcome_uncertain' });
      expect(rowFor(run.storage, next.id)).toBeUndefined();
    } else {
      await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      const attempts = run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === code.id);
      expect(attempts.map(({ index }) => openRowProgress(run.storage, index))).toMatchObject([
        { attempt: '0', reason: { code: 'code_step_timeout' } },
        { attempt: '1', result: { retried: true } },
      ]);
    }
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    await running.catch(() => undefined);
  }
});

it.each(['reclaimed cleanup', 'queued failure handler', 'next failure handler'] as const)(
  'preserves a predecessor failure after omitting its handler: %s', async mode => {
    const reclaim = mode === 'reclaimed cleanup';
    const anotherHandler = mode === 'next failure handler';
    const source = step('source', { input: [{ kind: 'item', field: 'value' }] });
    const queued = { kind: 'workflow', id: 'omit', oneAtATime: true, workflowRef: 'builtin:child', input: {},
      runWhen: reclaim ? 'always' : 'failure' } satisfies WorkflowDefinitionV1['blocks'][number];
    const next = step('after', { runWhen: anotherHandler ? 'failure' : 'success', input: [{ kind: 'item', field: 'value' }] });
    const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
      items: { kind: 'literal', value: ['first', 'second'] } }, body: [source, queued, next] } satisfies WorkflowDefinitionV1['blocks'][number];
    const held = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const lifetime = new AbortController();
    let first = true;
    const boundary = sessionInputBoundary({ 'source-first-failed': 'failed', 'source-second-failed': 'failed' }, { onObserve: async (id, signal) => {
      if (id === 'source-second-failed') await held.promise;
      if (id !== 'cleanup-child' || !first) return;
      first = false;
      held.resolve();
      const abandoned = Promise.withResolvers<void>();
      const stop = () => abandoned.reject(signal?.reason);
      signal?.throwIfAborted();
      signal?.addEventListener('abort', stop, { once: true });
      try { await Promise.race([gate.promise, abandoned.promise]); }
      finally { signal?.removeEventListener('abort', stop); }
    } });
    boundary.enqueue.mockImplementation(async request => {
      const label = leafLabel(request.text);
      const localId = label !== 'source' ? label : request.text.includes('second') ? 'source-second-failed'
        : reclaim ? label : 'source-first-failed';
      return { status: 'accepted', localId };
    });
    const run = await startRunForOmissionRepair(omissionDefinition([loop]), { sessionInput: boundary },
      async () => ({ definition: omissionDefinition([step('cleanup-child')]), sourceKey: 'builtin:child' }));
    const running = run.coordinate(0, lifetime.signal);
    void running.then(() => held.reject(new Error('No held failure handler')), held.reject);
    try {
      await held.promise;
      await vi.waitFor(() => expect(run.storage.rows().filter(({ index }) => index.lifecycle === 'waiting_for_capacity'
        && openRowProgress(run.storage, index).invocationPath.blockId === 'omit')).toHaveLength(1));
      await expect(run.edit(0, omissionDefinition([{ ...loop, body: [source, next] }])))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
      if (reclaim) {
        lifetime.abort(new WorkflowRuntimeInterruption());
        await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
          expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
      }
    } finally { gate.resolve(); }
    await (reclaim ? run.coordinate(1) : running);
    const after = boundary.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === 'after'
      && request.text.includes('second'));
    expect(after).toHaveLength(anotherHandler ? 1 : 0);
  });

it('refuses to remove an evaluator loop through a Workflow omission', async () => {
  const loop = { kind: 'loop', id: 'judged', repetition: { kind: 'evaluate', maxIterations: 3, history: 'all',
    evaluator: step('judge', { result: { kind: 'decision', decisions: ['continue', 'stop'] } }),
  }, body: [step('source')] } satisfies WorkflowDefinitionV1['blocks'][number];
  const held = holdOmissionTurn('source', { judge: { kind: 'final_text', text: JSON.stringify('stop') } });
  const finish = step('after-loop');
  const run = await startRunForOmissionRepair(omissionDefinition([loop, finish]), { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.catch(held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, omissionDefinition([finish]))).resolves.toMatchObject({ ok: true, result: { kind: 'unsupported_change' } });
  } finally { held.release.resolve(); }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(rowFor(run.storage, 'judge')?.lifecycle).toBe('completed');
});

it('records accepted Workflow cleanup slots across omissions in different lists', async () => {
  const source = step('source');
  const first = { ...omissionDefinition([source, step('omit')]), alwaysAtEnd: [step('keep-cleanup'), step('omit-cleanup')] };
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: 'Inputs produced by Session' } });
  const run = await startRunForOmissionRepair(first, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.catch(held.started.reject);
  try {
    await held.started.promise;
    const next = { ...first, blocks: [source] };
    await expect(run.edit(0, next)).resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    await expect(run.edit(1, { ...next, alwaysAtEnd: [first.alwaysAtEnd[0]!] }))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    const selector = { recordId: workflowRunRevisionRecordIdV1(run.runId, accountId, 'omission-repair-1') };
    const retained = await run.storage.execute({ operation: 'run-revisions.read', runId: run.runId, selector });
    const opened = openWorkflowRunRevisionRecordV1({ mode: 'plain', accountId, runId: run.runId, selector,
      revisionRecord: (retained as { revisionRecord?: unknown }).revisionRecord });
    expect(opened).toMatchObject({ kind: 'available', content: { structure: [{
      members: [{ blockId: 'keep-cleanup', slot: 2 }], omitted: [{ blockId: 'omit-cleanup', slot: 3 }],
    }] } });
  } finally { held.release.resolve(); }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect(openRowProgress(run.storage, rowFor(run.storage, 'source')!).result).toBe('Inputs produced by Session');
  await expect(run.owner.execute({ actionId: 'workflow.run.get', input: { runId: run.runId }, context: run.context }))
    .resolves.not.toHaveProperty('revisedDefinition');
});
