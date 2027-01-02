import { holdOmissionTurn, insertedAgentInput, omissionDefinition, startRunForOmissionRepair } from './composedWorkflowHarnessCases.composed.testkit';
import { accountId, authorization, currentness, leafLabel, machineId, openRowProgress, projectDirectory, readSessionReadiness, rowFor, sessionId, sessionInputBoundary, step, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRevisionSubmissionV1Schema, type WorkflowRunRevisionAdmittedSubmissionV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { ActionIdSchema, openWorkflowCheckpointStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, WorkflowActionOutputSchemasV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { WorkflowRuntimeInterruption } from './coordinator';
import { workflowSequenceKeyV1 } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowCheckpointEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { compareWorkflowRunDefinitionRevisionV1, createWorkflowRunRevisionHistoryV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

it('moves a Workflow Agent only for pieces that have not admitted it', async () => {
  const source = step('source');
  const moved = step('moved', { oneAtATime: true, input: [insertedAgentInput] });
  const tail = step('tail');
  const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
    items: { kind: 'literal', value: [1, 2, 3] } }, body: [source, moved, tail] } satisfies WorkflowDefinitionV1['blocks'][number];
  const held = holdOmissionTurn('moved', { source: { kind: 'final_text', text: 'Produced by the source Agent' } });
  const run = await startRunForOmissionRepair(omissionDefinition([loop]), { sessionInput: held.input },
    undefined, undefined, undefined, { starter: 'workflow-starter', editor: 'other-editor' });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Moved Agent was never observed')), held.started.reject);
  const rows = () => run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === moved.id);
  try {
    await held.started.promise;
    await vi.waitFor(() => expect(rows().map(({ index }) => index.lifecycle).sort())
      .toEqual(['running', 'waiting_for_capacity', 'waiting_for_capacity']));
    expect(held.input.enqueue.mock.calls.find(([request]) => leafLabel(request.text) === moved.id)?.[0].text)
      .toContain('Produced by the source Agent');
    await expect(run.edit(0, omissionDefinition([{ ...loop, body: [source, tail, moved] }])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); await running; }
  expect(held.input.enqueue.mock.calls.filter(([request]) => leafLabel(request.text) === moved.id)).toHaveLength(3);
});


it.each(['two moves', 'restart', 'restart after advancing', 'addition in the passed gap', 'dependency prevents the move',
  'missing inserted producer keeps the previous order', 'a later addition uses the actual passed boundary'] as const)(
  'uses the final Workflow order for each piece: %s', async mode => {
    const pieces = ['already-admitted', 'past-destination', 'still-approaching'] as const;
    const item = { kind: 'item', field: 'value' } as const;
    const source = step('source', { input: [item] });
    const gate = step('gate', { input: [item] });
    const a = step('a', { input: [item] });
    const added = step('added-gap', { input: [item, insertedAgentInput] });
    const producer = mode === 'dependency prevents the move'
      ? { ...insertedAgentInput, producer: { ...insertedAgentInput.producer, blockId: gate.id } }
      : insertedAgentInput;
    const moved = step('moved', { input: [item, producer] });
    const b = step('b', { input: [item] });
    const original = [source, gate, a, moved, b];
    const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel',
      failurePolicy: 'collect_outcomes', items: { kind: 'literal', value: [...pieces] } },
      body: original } satisfies WorkflowDefinitionV1['blocks'][number];
    const definition = (body: WorkflowDefinitionV1['blocks']) => omissionDefinition([{ ...loop, body }]);
    const holds = new Map([
      ['moved:already-admitted', Promise.withResolvers<void>()],
      ['gate:past-destination', Promise.withResolvers<void>()],
      ['source:still-approaching', Promise.withResolvers<void>()],
    ]);
    const observed = new Set<string>();
    const sent: { block: string; piece: typeof pieces[number]; text: string }[] = [];
    const sessionInput = sessionInputBoundary(Object.fromEntries(pieces.map(piece => [
      `source:${piece}`, { kind: 'final_text', text: `Produced by Source for ${piece}` } as const,
    ])), {
      onObserve: async (id, signal) => {
        observed.add(id);
        const hold = holds.get(id);
        if (!hold) return;
        const stopped = Promise.withResolvers<void>();
        const stop = () => stopped.reject(signal?.reason);
        signal?.throwIfAborted();
        signal?.addEventListener('abort', stop, { once: true });
        try { await Promise.race([hold.promise, stopped.promise]); }
        finally { signal?.removeEventListener('abort', stop); }
      },
    });
    sessionInput.enqueue.mockImplementation(async ({ text }) => {
      const block = leafLabel(text);
      const piece = pieces.find(value => text.includes(value));
      if (!piece) throw new Error('Missing piece in Session input');
      sent.push({ block, piece, text });
      return { status: 'accepted', localId: `${block}:${piece}` };
    });
    const run = await startRunForOmissionRepair(definition(original), { sessionInput },
      undefined, undefined, undefined, { starter: 'workflow-starter', editor: 'other-editor' });
    const lifetime = new AbortController();
    const first = run.coordinate(0, lifetime.signal);
    let running = first;
    try {
      await vi.waitFor(() => expect([...holds.keys()].every(id => observed.has(id))).toBe(true));
      const alsoAdds = mode === 'addition in the passed gap' || mode === 'missing inserted producer keeps the previous order';
      const nextB = mode === 'missing inserted producer keeps the previous order'
        ? { ...b, input: [item, { ...insertedAgentInput, producer: { ...insertedAgentInput.producer, blockId: added.id } }] }
        : b;
      const next = [source, ...(alsoAdds ? [added] : []), moved, gate, a, nextB];
      const firstEdit = await run.edit(0, definition(next));
      if (mode === 'dependency prevents the move') {
        expect(firstEdit).toMatchObject({ ok: false, errorCode: 'invalid_input', details: {
          issues: expect.arrayContaining([expect.objectContaining({ code: 'invalid_reference_scope', blockId: moved.id })]),
        } });
      } else {
        expect(firstEdit).toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
        await expect(run.read()).resolves.toMatchObject({ ok: true, result: {
          editor: { definition: definition(next), steps: expect.arrayContaining([expect.objectContaining({ blockId: moved.id, remainingPieces: 2,
            lastEdit: expect.any(Object) })]) },
          definitionRevisionHistory: [{ revision: 1, blockIds: alsoAdds ? [added.id, moved.id] : [moved.id],
            attribution: { editorAccountId: 'other-editor' } }],
        } });
      }
      if (mode === 'two moves') {
        await expect(run.edit(1, definition([source, moved, gate, b, a])))
          .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
        await expect(run.read()).resolves.toMatchObject({ ok: true, result: { definitionRevisionHistory:
          expect.arrayContaining([expect.objectContaining({ revision: 2, blockIds: [b.id, a.id], movedBlockIds: [b.id, a.id] })]) } });
      }
      if (mode === 'restart after advancing' || mode === 'a later addition uses the actual passed boundary') {
        const label = 'a:past-destination';
        holds.set(label, Promise.withResolvers<void>());
        holds.get('gate:past-destination')!.resolve();
        await vi.waitFor(() => expect(observed.has(label)).toBe(true));
      }
      if (mode === 'a later addition uses the actual passed boundary') {
        await expect(run.edit(1, definition([source, a, moved, added, gate, b])))
          .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
        await expect(run.read()).resolves.toMatchObject({ ok: true, result: {
          editor: { steps: expect.arrayContaining([expect.objectContaining({ blockId: added.id, remainingPieces: 3 })]) },
        } });
      }
      if (mode === 'restart' || mode === 'restart after advancing') {
        lifetime.abort(new WorkflowRuntimeInterruption());
        await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
        await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
          expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
        running = run.coordinate(1);
      }
    } finally {
      for (const hold of holds.values()) hold.resolve();
      await running;
    }
    await expect(running).resolves.toMatchObject({ state: 'succeeded' });
    const readOrder = (piece: typeof pieces[number]) => sent.filter(entry => entry.piece === piece).map(entry => entry.block);
    const oldOrder = ['source', 'gate', 'a', 'moved', 'b'];
    const suffix = mode === 'two moves' ? ['b', 'a'] : ['a', 'b'];
    if (mode === 'a later addition uses the actual passed boundary') {
      expect(readOrder('past-destination')).toEqual(['source', 'gate', 'moved', 'a', added.id, 'b']);
      expect(readOrder('already-admitted')).toEqual(['source', 'gate', 'a', 'moved', added.id, 'b']);
      expect(readOrder('still-approaching')).toEqual(['source', 'a', 'moved', added.id, 'gate', 'b']);
    } else {
      expect(readOrder('already-admitted')).toEqual(oldOrder);
      expect(readOrder('past-destination')).toEqual(
        mode === 'dependency prevents the move' || mode === 'missing inserted producer keeps the previous order'
          ? oldOrder : ['source', 'gate', 'moved', ...suffix]);
      expect(readOrder('still-approaching')).toEqual(mode === 'dependency prevents the move' ? oldOrder
        : ['source', ...(mode.includes('gap') || mode.includes('inserted producer') ? [added.id] : []), 'moved', 'gate', ...suffix]);
    }
    for (const [pieceIndex, piece] of pieces.entries()) {
      const shipments = sent.filter(entry => entry.piece === piece && entry.block === moved.id);
      expect(shipments).toHaveLength(1);
      expect(shipments[0]!.text).toContain(mode === 'dependency prevents the move'
        ? `gate:${piece}` : `Produced by Source for ${piece}`);
      const row = run.storage.rows().find(({ index }) => {
        const { blockId, scope } = openRowProgress(run.storage, index).invocationPath;
        return blockId === moved.id && scope.some(frame => frame.kind === 'iteration' && frame.index === pieceIndex);
      });
      if (!row) throw new Error(`Missing moved invocation for ${piece}`);
      const pin = piece === 'already-admitted' || mode === 'dependency prevents the move'
        || (piece === 'past-destination' && mode === 'missing inserted producer keeps the previous order')
        ? 0 : mode === 'two moves' || mode === 'a later addition uses the actual passed boundary' && piece === 'still-approaching' ? 2 : 1;
      const progress = openRowProgress(run.storage, row.index);
      expect(progress.definitionRevision ?? 0).toBe(pin);
      await expect(run.executor.execute(ActionIdSchema.parse('workflow.run.invocations.get'),
        { runId: run.runId, invocationId: row.index.id }, run.context)).resolves.toMatchObject({ ok: true, result: {
        invocation: { index: { memberOrdinal: '3' }, progress: { invocationPath: progress.invocationPath,
          ...(pin > 0 ? { definitionRevision: pin } : {}) } },
      } });
    }
  });

it.each(['Agent', 'if', 'loop', 'called Workflow'] as const)(
  'retries a handled %s after the Workflow order moves past it', async kind => {
    const source = step('source');
    const produced = 'Prepared by the Agent before the move';
    const target = step('retry-target', { input: [insertedAgentInput] });
    const check = { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true },
      right: { kind: 'literal', value: true } } as const;
    const innerCleanup = { ...step('inner-cleanup'), runWhen: 'always' } as const;
    const innerTail = step('inner-tail');
    const nestedTarget = step(target.id, { input: [{
      ...insertedAgentInput, producer: { blockId: source.id, scope: { kind: 'outer', levels: 1 } },
    }] });
    const child = { ...omissionDefinition([step(target.id, { input: [{ kind: 'input', name: 'prepared' }] }), innerCleanup]),
      inputs: [{ name: 'prepared', valueType: 'string', required: true }] } satisfies WorkflowDefinitionV1;
    const variants = {
      Agent: target,
      if: { kind: 'if', id: 'target-branch', when: check, then: [nestedTarget, innerCleanup, innerTail], otherwise: [] },
      loop: { kind: 'loop', id: 'target-loop', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } },
        body: [nestedTarget, innerCleanup] },
      'called Workflow': { kind: 'workflow', id: 'target-call', workflowRef: 'builtin:child', input: { prepared: insertedAgentInput } },
    } satisfies Record<typeof kind, WorkflowDefinitionV1['blocks'][number]>;
    const member = variants[kind];
    const moved = step('moved', { input: [insertedAgentInput] });
    const cleanup = { ...step('cleanup'), runWhen: 'always' } as const;
    const tail = step('tail', { input: [insertedAgentInput] });
    // The failed body itself is definitive. Its enclosing failure handler leaves
    // the Run interrupted, so the real Retry Action can reopen the failed body.
    const handler = { ...step('failure-handler'), runWhen: 'failure' } as const;
    const definition = (then: WorkflowDefinitionV1['blocks']) => omissionDefinition([
      { kind: 'if', id: 'outer-body', when: check, then: [
        { kind: 'loop', id: 'body', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body: then },
        handler,
      ], otherwise: [] },
    ]);
    const held = holdOmissionTurn(source.id, {
      source: { kind: 'final_text', text: produced }, 'retry-target': 'failed', [handler.id]: 'failed',
    });
    const enqueue = held.input.enqueue.getMockImplementation()!;
    held.input.enqueue.mockImplementation(async request => {
      const reply = await enqueue(request);
      if (reply.localId !== target.id) return reply;
      const shipments = held.input.enqueue.mock.calls.filter(([call]) => leafLabel(call.text) === target.id);
      return shipments.length === 1 ? reply : { ...reply, localId: 'target-retry' };
    });
    const run = await startRunForOmissionRepair(definition([source, member, moved, cleanup, tail]), { sessionInput: held.input },
      kind === 'called Workflow' ? async () => ({ definition: child, sourceKey: 'builtin:child' }) : undefined,
      undefined, async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }));
    const first = run.coordinate(0);
    void first.then(() => held.started.reject(new Error('Source did not start')), held.started.reject);
    try {
      await held.started.promise;
      await expect(run.edit(0, definition([source, moved, member, cleanup, tail])))
        .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    } finally { held.release.resolve(); }
    await expect(first).resolves.toMatchObject({ state: 'interrupted' });
    const prompts = () => held.input.enqueue.mock.calls.map(([request]) => request.text);
    const firstOrder = [source.id, moved.id, target.id, ...(kind === 'Agent' ? [] : [innerCleanup.id]), cleanup.id, handler.id];
    expect(prompts().map(leafLabel)).toEqual(firstOrder);
    expect(prompts()[1]).toContain(produced);
    expect(prompts()[2]).toContain(produced);
    expect(rowFor(run.storage, member.id)?.lifecycle).toBe('failed');
    expect(rowFor(run.storage, 'body')?.lifecycle).toBe('failed');
    const failed = rowFor(run.storage, target.id)!;
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId: run.runId, invocationId: failed.id }, context: run.context,
    }));
    const retry = details.invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('Expected Retry on the failed Agent');
    await expect(run.owner.execute({ actionId: 'workflow.run.invocations.retry', context: run.context, input: {
      runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: failed.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } })).resolves.toMatchObject({ disposition: 'accepted' });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
        return { status: 200, data: { pending: [] } };
      }
      return readSessionReadiness(url);
    });
    vi.mocked(axios.post).mockImplementation(async (url, body) => {
      if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending/${target.id}/withdraw`) {
        return { status: 200, data: { outcome: 'already_delivered' } };
      }
      return writeSessionReadiness(url, body);
    });
    await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
      expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    const editorBeforeRecovery = kind === 'if' ? await run.read() : undefined;
    const recovered = await run.coordinate(1);
    expect(prompts().map(leafLabel)).toEqual([...firstOrder, target.id, ...(kind === 'if' ? [innerTail.id] : []), tail.id]);
    if (kind === 'if') {
      expect(editorBeforeRecovery).toMatchObject({ ok: true, result: { editor: {
        steps: expect.arrayContaining([expect.objectContaining({ blockId: innerTail.id, remainingPieces: 1 })]),
      } } });
    }
    expect(prompts()[firstOrder.length]).toContain(produced);
    expect(prompts().at(-1)).toContain(produced);
    expect(run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === target.id)
      .map(({ index }) => [index.attempt, index.lifecycle])).toContainEqual(['1', 'completed']);
    expect(run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === 'body')
      .map(({ index }) => [index.attempt, index.lifecycle])).toContainEqual(['1', 'completed']);
    expect(recovered).toMatchObject({ state: 'interrupted' });
  });

it.each([
  { runWhen: 'always', branchAfterRetry: 'failed' },
  { runWhen: 'failure', branchAfterRetry: 'completed' },
] as const)('retries a $runWhen step against the predecessor that actually ran after a move', async ({
  runWhen, branchAfterRetry,
}) => {
  const gate = step('gate');
  const a = step('a');
  const b = step('b');
  const handler = { ...step('handler'), runWhen };
  const branchId = 'moved-branch';
  const tail = step('tail');
  const definition = (then: WorkflowDefinitionV1['blocks']) => omissionDefinition([{
    kind: 'if', id: branchId,
    when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
    then: [gate, ...then], otherwise: [],
  }, tail]);
  const held = holdOmissionTurn(gate.id, { [a.id]: 'failed', [handler.id]: 'failed' });
  const enqueue = held.input.enqueue.getMockImplementation()!;
  const prompts = () => held.input.enqueue.mock.calls.map(([request]) => leafLabel(request.text));
  held.input.enqueue.mockImplementation(async request => {
    const reply = await enqueue(request);
    return reply.localId === handler.id && prompts().filter(id => id === handler.id).length > 1
      ? { ...reply, localId: 'handler-retry' } : reply;
  });

  const skips: string[] = [];
  const visited = new Set<string>();
  const repeated: string[] = [];
  let retryBranchIds: ReadonlySet<string> | undefined;
  const run = await startRunForOmissionRepair(definition([a, b, handler]), { sessionInput: held.input }, undefined,
    operation => {
      if (operation.operation === 'invocations.fact' && operation.lifecycle === 'skipped') skips.push(String(operation.invocationId));
      if (operation.operation === 'invocations.admit' && Array.isArray(operation.invocations)) {
        for (const row of operation.invocations) {
          if (row.lifecycle === 'skipped') skips.push(String(row.id));
        }
      }
      if (operation.operation !== 'invocations.list' || !retryBranchIds?.has(String(operation.parentRecordId))) return;
      const snapshot = JSON.stringify([operation.parentRecordId, operation.cursor, run.storage.run().revision,
        run.storage.rows().map(({ index }) => [index.id, index.contentRevision])]);
      if (visited.has(snapshot)) {
        repeated.push(String(operation.parentRecordId));
        throw new WorkflowRuntimeInterruption();
      }
      visited.add(snapshot);
    }, async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }));
  const first = run.coordinate(0);
  void first.then(() => held.started.reject(new Error('Gate did not start')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, definition([b, a, handler])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); }
  await expect(first).resolves.toMatchObject({ state: 'interrupted' });
  expect(prompts()).toEqual([gate.id, b.id, a.id, handler.id]);
  expect(rowFor(run.storage, b.id)?.lifecycle).toBe('completed');
  expect(rowFor(run.storage, a.id)?.lifecycle).toBe('failed');
  const failed = rowFor(run.storage, handler.id)!;
  expect(failed.lifecycle).toBe('failed');

  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId: run.runId, invocationId: failed.id }, context: run.context,
  }));
  const retry = details.invocation.recoveryAvailability?.retry;
  if (retry?.kind !== 'available') throw new Error('Expected Retry on the failed handler');
  await expect(run.owner.execute({ actionId: 'workflow.run.invocations.retry', context: run.context, input: {
    runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: failed.id },
    causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
  } })).resolves.toMatchObject({ disposition: 'accepted' });
  vi.mocked(axios.get).mockImplementation(async url => {
    if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending`) {
      return { status: 200, data: { pending: [] } };
    }
    return readSessionReadiness(url);
  });
  vi.mocked(axios.post).mockImplementation(async (url, body) => {
    if (new URL(url, 'http://workflow-home.test').pathname === `/v2/sessions/${sessionId}/pending/${handler.id}/withdraw`) {
      return { status: 200, data: { outcome: 'already_delivered' } };
    }
    return writeSessionReadiness(url, body);
  });
  await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
    expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
  retryBranchIds = new Set(run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === branchId)
    .map(({ index }) => index.id));
  await run.coordinate(1);
  const attempts = (id: string) => run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === id)
    .map(({ index }) => [index.attempt, index.lifecycle]);
  expect(skips).toEqual([]);
  expect(repeated).toEqual([]);
  expect(attempts(handler.id)).toEqual([['0', 'superseded'], ['1', 'completed']]);
  expect(attempts(branchId)).toContainEqual(['1', branchAfterRetry]);
  expect(prompts()).toEqual([gate.id, b.id, a.id, handler.id, handler.id, ...(runWhen === 'failure' ? [tail.id] : [])]);
});

it.each(['c', 'b'] as const)(
  'refuses a saved Workflow replay across a moved step when %s failed', async failedId => {
    const directory = await projectDirectory();
    const definitionId = 'moved-step-source';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const sourceStep = step('source');
    const b = step('b', { input: [insertedAgentInput] });
    const c = step('c', { input: [insertedAgentInput] });
    const definition = omissionDefinition([sourceStep, b, c]);
    const sourceRunId = randomUUID();
    const runId = randomUUID();
    const makeStore = (id: string) => createWorkflowRunStorageTestkit({ runId: id, machineId, origin: { kind: 'direct' } });
    const source = makeStore(sourceRunId);
    const destination = makeStore(runId);
    let submitRevision: ((input: WorkflowRunRevisionAdmittedSubmissionV1) => Promise<WorkflowRunUpdateResultV1>) | undefined;
    const owner = createWorkflowRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: { execute: async (operation, options) => {
        if (operation.operation === 'run-revisions.submit') {
          if (!submitRevision) throw new Error('Coordinator has not registered for Run edits');
          return await submitRevision({ ...WorkflowRunRevisionSubmissionV1Schema.parse({
            runId: operation.runId, requestId: operation.requestId, revisionRecord: operation.revisionRecord,
          }), editedAtMs: 42, editorAccountId: accountId });
        }
        return await (operation.runId === sourceRunId ? source : destination).execute(operation, options);
      } },
      definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Saved order' } }) },
      resolveEncryption: async () => ({ kind: 'available', witness: currentness }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
    });
    const context = { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } } } as const;
    const start = (input: unknown) => owner.execute({
      actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse(input), context,
    });
    await start({ runId: sourceRunId, source: { kind: 'saved', definitionId, revision } });
    const produced = 'Produced by the saved Workflow before its order changed';
    const held = holdOmissionTurn(sourceStep.id, { source: { kind: 'final_text', text: produced }, [failedId]: 'failed' });
    const running = workflowDaemonProcess({ directory, storage: source, sessionInput: held.input })({
      runId: sourceRunId, attempt: 0, expectedRevision: source.run().revision, accountCurrentness: currentness,
      acceptedEnvelope: source.acceptedEnvelope()!, registerRunRevisionSubmission: submit => { submitRevision = submit; },
    });
    void running.then(() => held.started.reject(new Error('Source did not start')), held.started.reject);
    try {
      await held.started.promise;
      await expect(owner.execute({ actionId: 'workflow.run.update', context, input: {
        runId: sourceRunId, requestId: 'move-c-before-b', expectedRevision: 0, definition: omissionDefinition([sourceStep, c, b]),
      } })).resolves.toMatchObject({ kind: 'accepted', revision: 1 });
    } finally { held.release.resolve(); }
    await expect(running).resolves.toMatchObject({ state: 'interrupted' });
    const sourcePrompts = held.input.enqueue.mock.calls.map(([request]) => request.text);
    expect(sourcePrompts.map(leafLabel)).toEqual(failedId === 'c' ? [sourceStep.id, c.id] : [sourceStep.id, c.id, b.id]);
    for (const prompt of sourcePrompts.slice(1)) expect(prompt).toContain(produced);
    if (failedId === 'c') expect(rowFor(source, b.id)).toBeUndefined();
    else expect(rowFor(source, c.id)?.lifecycle).toBe('completed');
    const failed = rowFor(source, failedId)!;
    expect(failed.lifecycle).toBe('failed');
    await expect(start({ runId, source: { kind: 'inline', sourceArtifactId: definitionId, definition, replay: {
      intent: 'from_occurrence', runId: sourceRunId, sourceAttemptId: failed.id,
      fromOccurrencePath: openRowProgress(source, failed).invocationPath, targetRevision: revision,
    } } })).rejects.toMatchObject({ code: 'workflow_seed_cut_invalid' });
    expect(destination.acceptedEnvelope()).toBeFalsy();
  });

it('runs the failure handler after a moved Agent that was waiting for its turn', async () => {
  const a = step('a', { oneAtATime: true, input: [{ kind: 'item', field: 'value' }] });
  const b = step('b', { input: [insertedAgentInput, { kind: 'item', field: 'value' }] });
  const handler = { ...step('handler', { input: [{ kind: 'item', field: 'value' }] }), runWhen: 'failure' } as const;
  const tail = step('tail', { input: [{ kind: 'item', field: 'value' }] });
  const source = step('source', { input: [{ kind: 'item', field: 'value' }] });
  const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel',
    failurePolicy: 'collect_outcomes', items: { kind: 'literal', value: ['first-piece', 'waiting-piece'] } },
    body: [source, a, b, handler, tail] } satisfies WorkflowDefinitionV1['blocks'][number];
  const definition = (body: WorkflowDefinitionV1['blocks']) => omissionDefinition([{ ...loop, body }]);
  const produced = 'Source result for the waiting piece';
  const firstTurn = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const input = sessionInputBoundary({
    'source:waiting-piece': { kind: 'final_text', text: produced }, 'a:waiting-piece': 'failed',
  }, { onObserve: async id => {
    if (id === 'source:waiting-piece') await firstTurn.promise;
    if (id === 'a:first-piece') {
      firstTurn.resolve();
      await release.promise;
    }
  } });
  const waitingPrompts: string[] = [];
  input.enqueue.mockImplementation(async ({ text }) => {
    const piece = text.includes('waiting-piece') ? 'waiting-piece' : 'first-piece';
    if (piece === 'waiting-piece') waitingPrompts.push(text);
    return { status: 'accepted', localId: leafLabel(text) + ':' + piece };
  });
  const run = await startRunForOmissionRepair(definition(loop.body), { sessionInput: input });
  const lifetime = new AbortController();
  const first = run.coordinate(0, lifetime.signal);
  void first.then(() => firstTurn.reject(new Error('First piece did not take its turn')), firstTurn.reject);
  const pieceRow = (id: string) => run.storage.rows().find(({ index }) => {
    const path = openRowProgress(run.storage, index).invocationPath;
    return path.blockId === id && path.scope.some(frame => frame.kind === 'iteration' && frame.index === 1);
  })?.index;
  try {
    await firstTurn.promise;
    await vi.waitFor(() => expect(pieceRow(a.id)?.lifecycle).toBe('waiting_for_capacity'));
    expect(pieceRow(b.id)).toBeUndefined();
    await expect(run.edit(0, definition([source, b, a, handler, tail])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally {
    lifetime.abort(new WorkflowRuntimeInterruption());
    release.resolve();
    await expect(first).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  }
  expect(pieceRow(a.id)?.lifecycle).toBe('waiting_for_capacity');
  await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
    expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
  await run.coordinate(1);
  expect(waitingPrompts[1]).toContain(produced);
  expect(pieceRow(a.id)?.lifecycle).toBe('failed');
  expect(pieceRow(b.id)?.lifecycle).toBe('completed');
  expect(waitingPrompts.map(leafLabel)).toEqual([source.id, b.id, a.id, handler.id, tail.id]);
  expect(pieceRow(handler.id)?.lifecycle).toBe('completed');
  expect(pieceRow(tail.id)?.lifecycle).toBe('completed');
});

it('reports the earlier cleanup failure after retrying the Agent and then the last cleanup', async () => {
  const gate = step('gate');
  const moved = step('moved');
  const a = step('a');
  const c1 = { ...step('cleanup-first'), runWhen: 'always' } as const;
  const c2 = { ...step('cleanup-last'), runWhen: 'always' } as const;
  const tail = step('tail');
  const branchId = 'retry-cleanups';
  const definition = (then: WorkflowDefinitionV1['blocks']) => omissionDefinition([{
    kind: 'if', id: branchId,
    when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
    then: [gate, ...then], otherwise: [],
  }, tail]);
  const held = holdOmissionTurn(gate.id, { [a.id]: 'failed', [c1.id]: 'failed', [c2.id]: 'failed' });
  const prompts = () => held.input.enqueue.mock.calls.map(([request]) => leafLabel(request.text));
  held.input.enqueue.mockImplementation(async ({ text }) => {
    const id = leafLabel(text);
    return { status: 'accepted', localId: prompts().filter(label => label === id).length > 1 ? id + '-retry' : id };
  });
  const run = await startRunForOmissionRepair(definition([a, moved, c1, c2]), { sessionInput: held.input },
    undefined, undefined, async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }));
  const first = run.coordinate(0);
  void first.then(() => held.started.reject(new Error('Gate did not start')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, definition([moved, a, c1, c2])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); }
  await expect(first).resolves.toMatchObject({ state: 'interrupted' });
  expect(prompts()).toEqual([gate.id, moved.id, a.id, c1.id, c2.id]);
  const rows = (id: string) => run.storage.rows().filter(({ index }) => openRowProgress(run.storage, index).invocationPath.blockId === id);
  for (const id of [a.id, c1.id, c2.id]) expect(rows(id).map(({ index }) => index.lifecycle)).toEqual(['failed']);

  vi.mocked(axios.get).mockImplementation(async url => {
    if (new URL(url, 'http://workflow-home.test').pathname === '/v2/sessions/' + sessionId + '/pending') {
      return { status: 200, data: { pending: [] } };
    }
    return readSessionReadiness(url);
  });
  vi.mocked(axios.post).mockImplementation(async (url, body) => {
    if (new URL(url, 'http://workflow-home.test').pathname.startsWith('/v2/sessions/' + sessionId + '/pending/')) {
      return { status: 200, data: { outcome: 'already_delivered' } };
    }
    return writeSessionReadiness(url, body);
  });
  const retry = async (id: string, attempt: number) => {
    const prior = rows(id).filter(({ index }) => index.lifecycle === 'failed').at(-1)?.index;
    if (!prior) throw new Error('Expected a failed invocation for ' + id);
    const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.owner.execute({
      actionId: 'workflow.run.invocations.get', input: { runId: run.runId, invocationId: prior.id }, context: run.context,
    }));
    const choice = details.invocation.recoveryAvailability?.retry;
    if (choice?.kind !== 'available') throw new Error('Expected Retry for ' + id);
    await expect(run.owner.execute({ actionId: 'workflow.run.invocations.retry', context: run.context, input: {
      runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: prior.id },
      causalInvocationIds: choice.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
    } })).resolves.toMatchObject({ disposition: 'accepted' });
    await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: attempt,
      expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
    return await run.coordinate(attempt);
  };
  await expect(retry(a.id, 1)).resolves.toMatchObject({ state: 'interrupted' });
  expect(rows(a.id).map(({ index }) => index.lifecycle)).toContain('completed');
  const recovered = await retry(c2.id, 2);
  expect(rows(c2.id).map(({ index }) => index.lifecycle)).toContain('completed');
  expect(rows(c1.id).map(({ index }) => index.lifecycle)).toEqual(['failed']);
  expect(rows(branchId).map(({ index }) => [index.attempt, index.lifecycle])).toContainEqual(['2', 'failed']);
  expect(prompts()).toEqual([gate.id, moved.id, a.id, c1.id, c2.id, a.id, c2.id]);
  const firstCleanup = rows(c1.id)[0]!.index;
  const reason = openRowProgress(run.storage, firstCleanup).reason?.code;
  expect(reason).toBeDefined();
  expect(recovered).toMatchObject({ state: 'failed', reason });
});

it('keeps an addition behind a skipped step after another move', async () => {
  const gate = step('gate');
  const a = step('a');
  const skipped = { ...step('skipped'), runWhen: 'failure' } as const;
  const b = step('b');
  const tail = step('tail');
  const added = step('added');
  const gates = new Map([[gate.id, Promise.withResolvers<void>()], [tail.id, Promise.withResolvers<void>()]]);
  const started = new Set<string>();
  const sessionInput = sessionInputBoundary({}, { onObserve: async id => {
    started.add(id);
    await gates.get(id)?.promise;
  } });
  const run = await startRunForOmissionRepair(omissionDefinition([gate, a, skipped, b, tail]), { sessionInput });
  const running = run.coordinate(0);
  try {
    await vi.waitFor(() => expect(started.has(gate.id)).toBe(true));
    await expect(run.edit(0, omissionDefinition([gate, b, a, skipped, tail])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
    gates.get(gate.id)!.resolve();
    await vi.waitFor(() => expect(started.has(tail.id)).toBe(true));
    const skip = rowFor(run.storage, skipped.id)!;
    expect(skip.lifecycle).toBe('skipped');
    expect(openRowProgress(run.storage, skip)).toMatchObject({ reason: { code: 'run_when_false' } });
    await expect(run.edit(1, omissionDefinition([gate, tail, b, a, added, skipped])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 2 } });
    await expect(run.read()).resolves.toMatchObject({ ok: true, result: { editor: {
      steps: expect.arrayContaining([expect.objectContaining({ blockId: added.id, remainingPieces: 0 })]),
    } } });
  } finally { for (const hold of gates.values()) hold.resolve(); await running; }
  await expect(running).resolves.toMatchObject({ state: 'succeeded' });
  expect([...started]).toEqual([gate.id, b.id, a.id, tail.id]);
  expect(rowFor(run.storage, added.id)).toBeUndefined();
});

it('retains the failure of an inserted step when stopping a reordered piece', async () => {
  const gate = step('gate');
  const moved = step('moved');
  const added = step('added');
  const wait = { kind: 'wait', id: 'hold', runWhen: 'always',
    document: { text: 'Hold for review', references: [], attachments: [] } } satisfies WorkflowDefinitionV1['blocks'][number];
  const definition = (then: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 => ({
    ...omissionDefinition([{ kind: 'if', id: 'stop-piece',
      when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
      then: [gate, ...then], otherwise: [] }]),
    alwaysAtEnd: [step('run-cleanup')],
  });
  const held = holdOmissionTurn(gate.id, { [added.id]: 'failed' });
  const run = await startRunForOmissionRepair(definition([moved, wait]), { sessionInput: held.input },
    undefined, undefined, undefined, undefined, true);
  const first = run.coordinate(0);
  void first.then(() => held.started.reject(new Error('Gate did not start')), held.started.reject);
  try {
    await held.started.promise;
    await expect(run.edit(0, definition([added, wait, moved])))
      .resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: 1 } });
  } finally { held.release.resolve(); }
  await expect(first).resolves.toMatchObject({ state: 'waiting_for_review' });
  const failed = rowFor(run.storage, added.id)!;
  expect(failed.lifecycle).toBe('failed');
  const reason = openRowProgress(run.storage, failed).reason?.code;
  expect(reason).toBeDefined();
  run.storage.requestControl('cancel_requested');
  await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: 1,
    expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
  await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'cancelled', reason });
  expect(rowFor(run.storage, 'run-cleanup')?.lifecycle).toBe('completed');
});

type Blocks = WorkflowDefinitionV1['blocks'];
type Results = Parameters<typeof sessionInputBoundary>[0];
const truth = { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } } as const;

function holding(ids: readonly string[], results: Results = {}) {
  const holds = new Map(ids.map(id => [id, Promise.withResolvers<void>()]));
  const seen = new Set<string>();
  const input = sessionInputBoundary(results, { onObserve: async (id, signal) => {
    seen.add(id);
    const hold = holds.get(id);
    if (!hold) return;
    const stopped = Promise.withResolvers<void>();
    const stop = () => stopped.reject(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', stop, { once: true });
    try { await Promise.race([hold.promise, stopped.promise]); } finally { signal?.removeEventListener('abort', stop); }
  } });
  const prompts = () => input.enqueue.mock.calls.map(([request]) => leafLabel(request.text));
  const until = (id: string) => vi.waitFor(() => expect(seen.has(id)).toBe(true), { timeout: 20_000 });
  return { holds, input, prompts, until, releaseAll: () => { for (const hold of holds.values()) hold.resolve(); } };
}
type OmissionRun = Awaited<ReturnType<typeof startRunForOmissionRepair>>;
const claim = async (run: OmissionRun, attempt: number) => {
  await run.storage.execute({ operation: 'transition', runId: run.runId, parentAttempt: attempt,
    expectedRevision: run.storage.run().revision, state: 'claimed', checkpointEnvelope: run.storage.checkpointEnvelope()! });
};
const accepted = (revision: number) => ({ ok: true, result: { kind: 'accepted', revision } });

it('T1 an addition of an unusable edit runs once a later edit is usable', async () => {
  const [source, gate, b, tail, y, p] = ['source', 'gate', 'b', 'tail', 'y', 'p'].map(id => step(id));
  const x = step('x', { input: [{ ...insertedAgentInput, producer: { ...insertedAgentInput.producer, blockId: 'p' } }] });
  const loop = { kind: 'loop', id: 'pieces', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes',
    items: { kind: 'literal', value: [1] } }, body: [source!, gate!, b!, tail!] } satisfies Blocks[number];
  const definition = (body: Blocks) => omissionDefinition([{ ...loop, body }]);
  const h = holding(['gate']);
  const run = await startRunForOmissionRepair(definition(loop.body), { sessionInput: h.input });
  const running = run.coordinate(0);
  try {
    await h.until('gate');
    expect(await run.edit(0, definition([source!, p!, gate!, x, y!, b!, tail!]))).toMatchObject(accepted(1));
    expect(await run.edit(1, definition([source!, p!, gate!, tail!, y!, b!]))).toMatchObject(accepted(2));
  } finally { h.releaseAll(); await running; }
  expect(h.prompts()).toEqual(['source', 'gate', 'tail', 'y', 'b']);
});

const retry = async (run: OmissionRun, id: string, attempt: number, observe: () => void,
  conversation: 'same_conversation' | 'fresh_agent' = 'same_conversation') => {
  vi.mocked(axios.get).mockImplementation(async url =>
    new URL(url, 'http://workflow-home.test').pathname === '/v2/sessions/' + sessionId + '/pending'
      ? { status: 200, data: { pending: [] } } : readSessionReadiness(url));
  vi.mocked(axios.post).mockImplementation(async (url, body) =>
    new URL(url, 'http://workflow-home.test').pathname.startsWith('/v2/sessions/' + sessionId + '/pending/')
      ? { status: 200, data: { outcome: 'already_delivered' } } : writeSessionReadiness(url, body));
  const prior = run.storage.rows().filter(({ index }) => index.lifecycle === 'failed'
    && openRowProgress(run.storage, index).invocationPath.blockId === id).at(-1)!.index;
  const details = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await run.owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId: run.runId, invocationId: prior.id }, context: run.context }));
  const choice = details.invocation.recoveryAvailability?.retry;
  if (choice?.kind !== 'available') throw new Error('Expected Retry');
  await expect(run.owner.execute({ actionId: 'workflow.run.invocations.retry', context: run.context, input: {
    runId: run.runId, expectedRevision: run.storage.run().revision, invocation: { recordId: prior.id },
    causalInvocationIds: choice.causalInvocationIds, conversation, input: { kind: 'original' },
  } })).resolves.toMatchObject({ disposition: 'accepted' });
  await claim(run, attempt);
  observe();
};

it.each(['no move', 'move', 'move and restart', 'insertion before the failure'] as const)('T2 retry before a failed cleanup: %s', async mode => {
  const [gate, a, d, e, z] = ['gate', 'a', 'd', 'e', 'z'].map(id => step(id));
  const c1 = { ...step('c1'), runWhen: 'always' } as const;
  const definition = (then: Blocks) => omissionDefinition([{ kind: 'if', id: 'branch', when: truth, then: [gate!, ...then], otherwise: [] }]);
  const h = holding(['gate', 'a-retry'], { a: 'failed', c1: 'failed' });
  h.input.enqueue.mockImplementation(async ({ text }) => {
    const id = leafLabel(text);
    return { status: 'accepted', localId: h.prompts().filter(label => label === id).length > 1 ? id + '-retry' : id };
  });
  const run = await startRunForOmissionRepair(definition([a!, c1, d!, e!]), { sessionInput: h.input },
    undefined, undefined, async () => ({ activity: 'not_active', canReattach: true, canContinueConversation: true }));
  const first = run.coordinate(0);
  await h.until('gate');
  if (mode === 'insertion before the failure') {
    expect(await run.edit(0, definition([a!, c1, d!, e!, z!]))).toMatchObject(accepted(1));
  }
  h.holds.get('gate')!.resolve();
  await expect(first).resolves.toMatchObject({ state: 'interrupted' });
  expect(h.prompts()).toEqual(['gate', 'a', 'c1']);
  const lifetime = new AbortController();
  let second!: ReturnType<OmissionRun['coordinate']>;
  await retry(run, 'a', 1, () => { second = run.coordinate(1, lifetime.signal); });
  void second.catch(() => undefined);
  if (mode !== 'insertion before the failure') {
    await h.until('a-retry');
    if (mode !== 'no move') expect(await run.edit(0, definition([a!, c1, e!, d!]))).toMatchObject(accepted(1));
    if (mode === 'move and restart') {
      lifetime.abort(new WorkflowRuntimeInterruption());
      await expect(second).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      await claim(run, 2);
      second = run.coordinate(2);
    }
  }
  h.releaseAll();
  const result = await second;
  expect({ prompts: h.prompts(), state: result.state }).toEqual({ prompts: ['gate', 'a', 'c1', 'a'], state: 'interrupted' });
});

it('runs a pending Code Retry before replaying failed cleanup after the first move', async () => {
  const gate = step('gate');
  const code = {
    kind: 'code', id: 'a', input: [{
      ...insertedAgentInput, producer: { ...insertedAgentInput.producer, blockId: gate.id },
    }], timeoutMs: 3_000, code: 'throw new Error(String(input));',
  } satisfies Blocks[number];
  const cleanup = { ...step('cleanup'), runWhen: 'always' } as const;
  const d = step('d');
  const e = step('e');
  const definition = (tail: Blocks) => omissionDefinition([{
    kind: 'if', id: 'branch', when: truth, then: [gate, code, cleanup, ...tail], otherwise: [],
  }]);
  const produced = 'Produced by the gate for Code';
  const sessionInput = sessionInputBoundary({
    [gate.id]: { kind: 'final_text', text: produced },
    [cleanup.id]: 'failed',
  });
  let editOnBranchRead = false;
  const run = await startRunForOmissionRepair(definition([d, e]), {
    sessionInput, action: {
      executor: createActionExecutor(createUnavailableActionTransportDeps()),
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
        serverId: 'server-1', runtimeAccountId: accountId }),
      observeRun: async () => { throw new Error('Code must not start a detached Run'); },
    },
  }, undefined, async operation => {
    if (!editOnBranchRead || operation.operation !== 'invocations.current' || operation.memberOrdinal !== '0'
      || operation.parentRecordId !== rowFor(run.storage, '$root')?.id) return;
    editOnBranchRead = false;
    await expect(run.edit(0, definition([e, d]))).resolves.toMatchObject(accepted(1));
  });
  const firstRun = await run.coordinate(0);
  expect(firstRun.state).toMatch(/^(failed|interrupted)$/);
  const firstCode = rowFor(run.storage, code.id)!;
  expect(firstCode).toMatchObject({ lifecycle: 'failed' });
  expect(openRowProgress(run.storage, firstCode).reason?.message).toContain(produced);
  expect(rowFor(run.storage, cleanup.id)).toMatchObject({ lifecycle: 'failed' });

  await retry(run, code.id, 1, () => { editOnBranchRead = true; }, 'fresh_agent');
  const retriedCode = run.storage.rows().find(({ index }) => index.attempt === '1'
    && openRowProgress(run.storage, index).invocationPath.blockId === code.id)!.index;
  expect(retriedCode).toMatchObject({ lifecycle: 'pending' });
  expect(openRowProgress(run.storage, retriedCode).definitionRevision).toBeUndefined();
  await run.coordinate(1);
  expect(editOnBranchRead).toBe(false);

  const settled = run.storage.rowById(retriedCode.id)!.index;
  expect(settled.lifecycle).toBe('failed');
  expect(openRowProgress(run.storage, settled).reason?.message).toContain(produced);
  expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual([gate.id, cleanup.id]);
});

it('T3 counts the steps ahead after an addition and then a move', async () => {
  const [a, s, x, b, t] = ['a', 's', 'x', 'b', 't'].map(id => step(id));
  const h = holding(['a', 'x']);
  const run = await startRunForOmissionRepair(omissionDefinition([a!, s!, b!, t!]), { sessionInput: h.input });
  const running = run.coordinate(0);
  let read: unknown;
  try {
    await h.until('a');
    expect(await run.edit(0, omissionDefinition([a!, s!, x!, b!, t!]))).toMatchObject(accepted(1));
    h.holds.get('a')!.resolve();
    await h.until('x');
    expect(await run.edit(1, omissionDefinition([a!, s!, x!, t!, b!]))).toMatchObject(accepted(2));
    read = await run.read();
  } finally { h.releaseAll(); await running; }
  expect(h.prompts()).toEqual(['a', 's', 'x', 't', 'b']);
  expect(read).toMatchObject({ ok: true, result: { editor: { steps: expect.arrayContaining([
    expect.objectContaining({ blockId: 't', remainingPieces: 1 }), expect.objectContaining({ blockId: 'b', remainingPieces: 1 })]) } } });
});

it.each([false, true])('T4 cleanup code of a stopped group reads the steps before it, moved %s', async moved => {
  const [a, s, z] = ['a', 's', 'z'].map(id => step(id));
  const group = { kind: 'group', id: 'group', body: [{ kind: 'wait', id: 'hold',
    document: { text: 'Hold for review', references: [], attachments: [] } }],
    always: [{ kind: 'code', id: 'cleanup', input: [], code: 'return { keys: Object.keys(steps).sort() };', timeoutMs: 10_000 }] } satisfies Blocks[number];
  const h = holding(['a'], { s: { kind: 'final_text', text: 'made-by-s' }, a: { kind: 'final_text', text: 'made-by-a' }, z: { kind: 'final_text', text: 'made-by-z' } });
  const run = await startRunForOmissionRepair(omissionDefinition(moved ? [a!, s!, group, z!] : [a!, z!, s!, group]), {
    sessionInput: h.input,
    action: {
      executor: createActionExecutor(createUnavailableActionTransportDeps()),
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true,
        serverId: 'server-1', runtimeAccountId: accountId }),
      observeRun: async () => { throw new Error('Code must not start a detached Run'); },
    },
  }, undefined, undefined, undefined, undefined, true);
  const first = run.coordinate(0);
  try {
    await h.until('a');
    if (moved) expect(await run.edit(0, omissionDefinition([a!, z!, s!, group]))).toMatchObject(accepted(1));
  } finally { h.releaseAll(); }
  await expect(first).resolves.toMatchObject({ state: 'waiting_for_review' });
  run.storage.requestControl('cancel_requested');
  await claim(run, 1);
  await expect(run.coordinate(1)).resolves.toMatchObject({ state: 'cancelled' });
  const row = rowFor(run.storage, 'cleanup')!;
  const progress = openRowProgress(run.storage, row);
  expect(row.lifecycle, JSON.stringify(progress.reason)).toBe('completed');
  expect(progress.result).toEqual({ keys: ['a', 's', 'z'] });
});

it.each(['no move', 'later', 'earlier'] as const)('T5 keeps the observed reading across a restart: %s', async mode => {
  const [s, x, p, y] = ['s', 'x', 'p', 'y'].map(id => step(id));
  const definition = (blocks: Blocks): WorkflowDefinitionV1 => ({ ...omissionDefinition(blocks),
    observationFingerprint: { kind: 'result', producer: { blockId: 'p', scope: { kind: 'current' } }, path: [] } });
  const original = mode === 'later' ? [s!, p!, x!, y!] : [s!, x!, p!, y!];
  const next = mode === 'later' ? [s!, x!, p!, y!] : [s!, p!, x!, y!];
  const held = mode === 'later' ? 'p' : 'y';
  const store = createInMemoryWorkflowCoordinatorStore();
  let frontier: WorkflowCheckpointEnvelopeV1['frontier'] = { nextBlockOrdinal: 0, paused: false };
  let restart = true;
  let revision = 0;
  const history = createWorkflowRunRevisionHistoryV1(async () => { throw new Error('Unexpected revision load'); });
  const sequenceKey = workflowSequenceKeyV1('$root', 'body');
  const heldPredecessor = mode === 'later' ? 'x' : mode === 'earlier' ? 'x' : 'p';
  const createCoordinator = () => createTestWorkflowCoordinator({
    store: { ...store, readFrontier: () => frontier,
      readEditedSequence: (key, blocks, offset) => history.readEditedSequence(revision, key, blocks, offset),
      commitFrontier: async ({ nextBlockOrdinal, sequenceCursor }) => {
        frontier = { ...frontier, nextBlockOrdinal, sequenceCursor };
        const last = sequenceCursor?.passed.at(-1) ?? original[nextBlockOrdinal - 1]?.id;
        if (restart && last === heldPredecessor) {
          restart = false;
          throw new WorkflowRuntimeInterruption();
        }
      } },
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
    executeStep: async ({ step: block, beforeInputAdmission }) => {
      await beforeInputAdmission();
      if (mode !== 'no move' && block.id === 's') {
        // Root observation definitions are excluded by Run edit admission.
        // Exercise the checkpoint reader with a history made by the real
        // revision owner for the same sequence, and let the coordinator save it.
        const change = compareWorkflowRunDefinitionRevisionV1(omissionDefinition(original), omissionDefinition(next));
        if (change.kind !== 'settings' || !change.structure) throw new Error('Expected a structural Run edit');
        revision = 1;
        history.remember(revision, { requestDigest: 'a'.repeat(43), settings: [], materializedLeaves: [], structure: change.structure });
        expect(history.readEditedSequence(revision, sequenceKey, original)?.firstMove).toBe(1);
      }
      return { kind: 'completed', result: block.id === 'p' ? 'reading-1' : block.id };
    },
  });
  const input = { runId: randomUUID(), definition: definition(original), inputs: {}, executionTarget: { kind: 'session' },
    authorization } as const;
  await expect(createCoordinator().run(input)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
  expect(frontier.sequenceCursor?.ahead[0]).toBe(mode === 'no move' ? undefined : held);
  await expect(createCoordinator().run(input)).resolves.toMatchObject({ state: 'succeeded', observationFingerprint: 'reading-1' });
});

it.each([false, true])('T5 a Session can wait after its step in the Run has passed, moved %s', async moved => {
  const [gate, sibling, agent] = ['gate', 'sibling', 'agent'].map(id => step(id));
  const review = { kind: 'wait', id: 'review',
    document: { text: 'Hold for review', references: [], attachments: [] } } satisfies Blocks[number];
  const h = holding(['gate']);
  const run = await startRunForOmissionRepair(omissionDefinition(moved
    ? [gate!, sibling!, agent!, review] : [gate!, agent!, sibling!, review]), { sessionInput: h.input });
  const first = run.coordinate(0);
  try {
    await h.until('gate');
    if (moved) expect(await run.edit(0, omissionDefinition([gate!, agent!, sibling!, review]))).toMatchObject(accepted(1));
  } finally { h.releaseAll(); }
  await expect(first).resolves.toMatchObject({ state: 'waiting_for_review' });
  expect(rowFor(run.storage, 'agent')?.lifecycle).toBe('completed');
  await expect(run.owner.execute({ actionId: 'workflow.run.wait', input: { runId: run.runId, timeoutSeconds: 1 },
    context: { ...run.context, surface: 'agent', defaultSessionId: sessionId } })).resolves.toMatchObject({ observation: 'needs_attention' });
});

it('T5 refuses a Session wait when an inserted step at the cursor head needs that Session', async () => {
  const gate = step('gate');
  const a = step('a');
  const b = step('b');
  const next = step('next');
  const held = holdOmissionTurn(gate.id);
  const saved = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let reached = false;
  const run = await startRunForOmissionRepair(omissionDefinition([gate, a, b]), { sessionInput: held.input }, undefined,
    async operation => {
      if (operation.operation !== 'transition' || !operation.checkpointEnvelope || reached) return;
      const envelope = parseWorkflowStoredContentEnvelopeV1(operation.checkpointEnvelope);
      if (!envelope) throw new Error('Expected the stored checkpoint envelope');
      const opened = openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId: run.runId }, envelope });
      if (opened.kind !== 'available' || opened.content.frontier.sequenceCursor?.ahead[0] !== next.id) return;
      reached = true;
      saved.resolve();
      await resume.promise;
    });
  const running = run.coordinate(0);
  void running.then(() => saved.reject(new Error('Inserted step never reached the cursor head')), saved.reject);
  try {
    await held.started.promise;
    expect(await run.edit(0, omissionDefinition([gate, next, b, a]))).toMatchObject(accepted(1));
    held.release.resolve();
    await saved.promise;
    expect(rowFor(run.storage, next.id)).toBeUndefined();
    await expect(run.owner.execute({ actionId: 'workflow.run.wait', input: { runId: run.runId, timeoutSeconds: 1 },
      context: { ...run.context, surface: 'agent', defaultSessionId: sessionId } })).rejects.toMatchObject({
      code: 'workflow_wait_self_dependency',
    });
  } finally {
    held.release.resolve();
    resume.resolve();
    await running;
  }
});

it('records for the Run page which steps were moved, also by one place and with other settings', async () => {
  const [source, a, b, c, tail] = ['source', 'a', 'b', 'c', 'tail'].map(id => step(id)) as [WorkflowDefinitionV1['blocks'][number],
    ...WorkflowDefinitionV1['blocks']];
  const held = holdOmissionTurn('source', { source: { kind: 'final_text', text: 'Prepared' } });
  const definition = omissionDefinition([source, a!, b!, c!, tail!]);
  const run = await startRunForOmissionRepair(definition, { sessionInput: held.input });
  const running = run.coordinate(0);
  void running.then(() => held.started.reject(new Error('Source turn was never observed')), held.started.reject);
  const save = async (revision: number, blocks: WorkflowDefinitionV1['blocks']) => {
    await expect(run.edit(revision, omissionDefinition(blocks))).resolves.toMatchObject({ ok: true, result: { kind: 'accepted', revision: revision + 1 } });
    const { definitionRevisionHistory } = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(
      await run.owner.execute({ actionId: 'workflow.run.get', input: { runId: run.runId, includeEditableSteps: true }, context: run.context }));
    const last = definitionRevisionHistory?.at(-1);
    return Object.fromEntries((last?.blockIds ?? []).map(id => [id, last?.movedBlockIds?.includes(id) ? 'moved' : 'changed']));
  };
  try {
    await held.started.promise;
    // Down by one: which of the two was taken is not recorded, so both say it.
    expect(await save(0, [source, b!, a!, c!, tail!])).toEqual({ a: 'moved', b: 'moved' });
    // Over two places it is one step.
    expect(await save(1, [source, c!, b!, a!, tail!])).toEqual({ c: 'moved' });
    const changed = step('a', { document: { text: 'a in green', references: [], attachments: [] } });
    expect(await save(2, [source, c!, b!, tail!, changed])).toEqual({ a: 'changed', tail: 'moved' });
  } finally { held.release.resolve(); await running; }
});
