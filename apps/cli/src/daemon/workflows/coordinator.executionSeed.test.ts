import { describe, expect, it } from 'vitest';
import { materializeWorkflowAcceptedSnapshotV1, walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import type { WorkflowRunExecutionSeedV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { workflowInvocationKey, WorkflowRuntimeInterruption, type WorkflowStepExecutor } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;
const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } as const;
const sourceRunId = 'c0c01212-9bc5-4efe-a8ed-b8ff8a399914';
const targetRunId = 'd47661d6-e1fd-482b-8fa4-9da4683ef74a';
const firstPath = { blockId: 'first', scope: [] };
const secondPath = { blockId: 'second', scope: [] };

function step(id: string, input: Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'step' }>['input'] = []) {
  return { kind: 'step' as const, id, document: { text: id, references: [], attachments: [] }, input,
    execution: { conversation: { kind: 'fresh' as const } }, result: { kind: 'text' as const } };
}

function definition(blocks: WorkflowDefinitionV1['blocks']): WorkflowDefinitionV1 {
  return { version: 1, inputs: [], defaults: { agentTarget }, blocks };
}

const previous = { kind: 'result', producer: { blockId: 'first', scope: { kind: 'current' } }, path: [] } satisfies
  Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'step' }>['input'][number];

function coordinator(store = createInMemoryWorkflowCoordinatorStore(), executeStep: WorkflowStepExecutor) {
  const owner = createTestWorkflowCoordinator({ store, executeStep, resolveWorkspace: async () => ({ ok: true, workspace }) });
  return { store, run: (input: Pick<Parameters<typeof owner.run>[0], 'runId' | 'definition' | 'inputs'> & {
    executionSeed?: WorkflowRunExecutionSeedV1; frozenChildren?: Record<string, WorkflowDefinitionV1>;
  }) => owner.run({
    ...input, frozenChildren: input.frozenChildren ?? {}, executionTarget: { kind: 'session' },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    materializedLeaves: [['$root', input.definition] as const, ...Object.entries(input.frozenChildren ?? {})].flatMap(([sourceKey, workflow]) =>
      walkWorkflowBlocks(workflow.blocks).flatMap(block => block.kind === 'step' || block.kind === 'workflow' ? [{
        sourceKey, blockId: block.id, kind: block.kind, selection: { agentTarget, conversation: { kind: 'fresh' } },
        authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' },
        ...(block.kind === 'workflow' ? { childRef: block.workflowRef } : {}),
      }] : [])),
  }) };
}

async function sourceFacts(workflow: WorkflowDefinitionV1, inputs: Parameters<ReturnType<typeof coordinator>['run']>[0]['inputs'],
  frozenChildren: Record<string, WorkflowDefinitionV1> = {}) {
  const source = coordinator(undefined, async ({ step, invocation, beforeInputAdmission }) => {
    await beforeInputAdmission();
    const iteration = invocation.invocationPath.scope.find(part => part.kind === 'iteration');
    return { kind: 'completed', result: iteration ? `${step.id}:${iteration.index}` : step.id };
  });
  await expect(source.run({ runId: sourceRunId, definition: workflow, inputs, frozenChildren })).resolves.toMatchObject({ state: 'succeeded' });
  return { seededFromRunId: sourceRunId, definition: workflow, frozenChildren, inputs, facts: await captureSourceRows(source.store) };
}

async function captureSourceRows(store: ReturnType<typeof createInMemoryWorkflowCoordinatorStore>) {
  const ids = store.list().map(row => row.recordId);
  const rootId = workflowInvocationKey({ runId: sourceRunId, blockId: '$root', scope: [], attempt: 0 });
  return Promise.all([...new Set([rootId, ...ids])].map(async id => {
    const { index, progress } = (await store.readInvocationBindingRow(id))!;
    const { attempt, blockKind, invocationPath, frame, container, result } = progress;
    return { index, progress: { attempt, blockKind, invocationPath, frame, container, result } };
  }));
}

describe('occurrence-seeded workflow execution', () => {
  it('does not use a Test Step’s made-up result as a declared reading', async () => {
    const targetInput = { ...previous, path: ['reading'], optional: true as const };
    const workflow = definition([{ kind: 'action', id: 'first', actionId: 'machines.command.run',
      report: { kind: 'reading' }, input: { command: { kind: 'literal', value: 'command' } } }, step('second', [targetInput])]);
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(input.values);
      return { kind: 'completed', result: 'new' };
    });
    await expect(target.run({ runId: targetRunId, definition: workflow, inputs: {}, executionSeed: {
      kind: 'test_step', fromOccurrencePath: secondPath, mockOutputs: [{ occurrencePath: firstPath,
        output: { reading: { kind: 'unavailable', reason: 'forged' } } }],
    } })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([[]]);
  });

  it('replays a declared reading from its original occurrence without executing the producer', async () => {
    const targetInput = { ...previous, path: ['reading'] };
    const workflow = definition([{ kind: 'action', id: 'first', actionId: 'machines.command.run',
      report: { kind: 'reading' }, input: { command: { kind: 'literal', value: 'command' } } }, step('second', [targetInput])]);
    const source = await sourceFacts(definition([step('first'), step('second')]), {});
    const first = source.facts.find(fact => fact.progress.invocationPath.blockId === 'first')!;
    const second = source.facts.find(fact => fact.progress.invocationPath.blockId === 'second')!;
    const reading = { reading: { kind: 'unavailable' as const, reason: 'missing_report' as const },
      source: { invocation: { runId: sourceRunId, invocationRecordId: first.index.id, invocationAttempt: first.index.attempt },
        revision: 'sha', environment: 'source', runner: 'source-machine' } };
    const facts = source.facts.map(fact => fact === first
      ? { ...fact, progress: { ...fact.progress, blockKind: 'action' as const, reading } } : fact);
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(input.values);
      return { kind: 'completed', result: 'new' };
    });
    await expect(target.run({ runId: targetRunId, definition: workflow, inputs: {}, executionSeed: {
      kind: 'replay', fromOccurrencePath: secondPath, source: { ...source, definition: workflow, facts, sourceAttemptId: second.index.id },
    } })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([[reading]]);
  });

  it('uses the exact prior result without admitting either upstream invocation', async () => {
    const workflow = definition([step('first'), step('second'), step('third', [{ ...previous }])]);
    const source = await sourceFacts(workflow, {});
    const fromOccurrencePath = { blockId: 'third', scope: [] };
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'third')!.index.id;
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    await expect(target.run({ runId: targetRunId, inputs: {}, definition: workflow,
      executionSeed: { kind: 'replay', fromOccurrencePath, source: { ...source, sourceAttemptId } },
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['third', ['first']]]);
    expect(target.store.list().filter(row => row.blockKind === 'step').map(row => row.blockId)).toEqual(['third']);
  });

  it.each([
    { dateOnly: false, reason: 'wait_expired' },
    { dateOnly: true, reason: 'wait_date_reached' },
  ] as const)('does not reopen a dated wait after $reason', async ({ dateOnly, reason }) => {
    const waitEndsAt = '2026-01-01T00:00:00.000Z';
    const workflow = definition([
      { kind: 'wait', id: 'first', waitEndsAt, document: { text: 'deadline', references: [], attachments: [] },
        ...(dateOnly ? { dateOnly } : {}) },
      step('second'),
    ]);
    const source = await sourceFacts(definition([step('first'), step('second')]), {});
    const facts = source.facts.map(fact => {
      if (fact.progress.invocationPath.blockId !== 'first') return fact;
      const { result: _result, ...progress } = fact.progress;
      return {
        index: { ...fact.index, lifecycle: 'skipped' as const, ...(dateOnly ? { waitDateOnly: dateOnly } : {}) },
        progress: { ...progress, blockKind: 'wait' as const, reason: { code: reason },
          wait: { waitEndsAt, ...(dateOnly ? { dateOnly } : {}) } },
      };
    });
    const sourceAttemptId = facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;
    const calls: string[] = [];
    const target = coordinator(undefined, async ({ step, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(step.id);
      return { kind: 'completed', result: step.id };
    });
    await expect(target.run({ runId: targetRunId, definition: workflow, inputs: {},
      executionSeed: { kind: 'replay', fromOccurrencePath: secondPath, source: { ...source, definition: workflow, facts, sourceAttemptId } },
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual(['second']);
    expect(target.store.list().filter(row => row.blockKind === 'wait')).toEqual([]);
  });

  it.each([true, false])('keeps an earlier failure before a positional cleanup step (reason kept: %s)', async reasonKept => {
    const workflow = definition([step('first'), { ...step('second'), runWhen: 'always' }, step('third')]);
    const source = await sourceFacts(definition([step('first'), step('second')]), {});
    const facts = source.facts.map(fact => {
      if (fact.progress.invocationPath.blockId !== 'first') return fact;
      const { result: _result, ...progress } = fact.progress;
      return { index: { ...fact.index, lifecycle: 'failed' as const },
        progress: { ...progress, ...(reasonKept ? { reason: { code: 'source_failure' } } : {}) } };
    });
    const sourceAttemptId = facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;
    const calls: string[] = [];
    const target = coordinator(undefined, async ({ step, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(step.id);
      return { kind: 'completed', result: step.id };
    });
    await expect(target.run({ runId: targetRunId, definition: workflow, inputs: {},
      executionSeed: { kind: 'replay', fromOccurrencePath: secondPath, source: { ...source, definition: workflow, facts, sourceAttemptId } },
    })).resolves.toMatchObject({ state: 'failed', reason: reasonKept ? 'source_failure' : 'workflow_seed_cut_invalid' });
    expect(calls).toEqual(reasonKept ? ['second'] : []);
  });

  it('replays the selected branch and downstream steps without executing a completed parallel sibling again', async () => {
    const parallel = { kind: 'parallel' as const, id: 'release', failurePolicy: 'collect_outcomes' as const, branches: [
      { id: 'notes', blocks: [step('write-notes')] },
      { id: 'ci', blocks: [step('check-ci')] },
    ] };
    const workflow = definition([step('prepare'), parallel, step('publish')]);
    const source = await sourceFacts(workflow, {});
    const editedNotes = { ...step('write-notes'), document: { text: 'Write shorter notes', references: [], attachments: [] } };
    const editedWorkflow = definition([step('prepare'), { ...parallel, branches: [
      { id: 'notes', blocks: [editedNotes] }, parallel.branches[1]!,
    ] }, step('publish')]);
    const fromOccurrencePath = { blockId: 'write-notes',
      scope: [{ kind: 'branch', blockId: 'release', branchId: 'notes' }] } satisfies WorkflowInvocationPathV1;
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'write-notes')!.index.id;
    const calls: string[] = [];
    const target = coordinator(undefined, async ({ step, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(step.id);
      return { kind: 'completed', result: step.id };
    });

    await expect(target.run({ runId: targetRunId, definition: editedWorkflow, inputs: {},
      executionSeed: { kind: 'replay', fromOccurrencePath, source: { ...source, sourceAttemptId } },
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual(['write-notes', 'publish']);
  });

  it('refuses changed captured upstream input before admitting effects', async () => {
    const workflow = { ...definition([step('first', [{ kind: 'input', name: 'value' }]), step('second')]),
      inputs: [{ name: 'value', valueType: 'string', required: true }] } satisfies WorkflowDefinitionV1;
    const source = await sourceFacts(workflow, { value: 'captured' });
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;
    const target = coordinator(undefined, async () => ({ kind: 'completed', result: 'should not execute' }));
    await expect(target.run({ runId: targetRunId, definition: workflow, inputs: { value: 'changed' },
      executionSeed: { kind: 'replay', fromOccurrencePath: secondPath, source: { ...source, sourceAttemptId } },
    })).resolves.toEqual({ state: 'failed', reason: 'workflow_seed_input_changed' });
    expect(target.store.list()).toEqual([]);
  });

  it.each([
    { sessionId: 'A', overridden: false, state: 'succeeded' },
    { sessionId: 'B', overridden: false, state: 'failed' },
    { sessionId: 'B', overridden: true, state: 'succeeded' },
  ] as const)('checks a reused step’s effective Session binding ($sessionId, override: $overridden)', async ({ sessionId, overridden, state }) => {
    const first = step('first');
    const workflow = {
      ...definition([overridden ? first : { ...first, execution: {} }, step('second', [previous])]),
      inputs: [{ name: 'targetSession', valueType: 'json', inputType: { hostType: 'session' }, required: true }],
      defaults: { agentTarget, conversation: { kind: 'input', name: 'targetSession' } },
    } satisfies WorkflowDefinitionV1;
    const source = await sourceFacts(workflow, { targetSession: { serverId: 'home', sessionId: 'A' } });
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    const outcome = await target.run({ runId: targetRunId, definition: workflow,
      inputs: { targetSession: { serverId: 'home', sessionId } },
      executionSeed: { kind: 'replay', fromOccurrencePath: secondPath, source: { ...source, sourceAttemptId } },
    });
    if (state === 'failed') {
      expect(outcome).toEqual({ state, reason: 'workflow_seed_input_changed' });
      expect(calls).toEqual([]);
    } else {
      expect(outcome).toMatchObject({ state });
      expect(calls).toEqual([['second', ['first']]]);
    }
  });

  it('reuses completed input only while its loop item selector is unchanged', async () => {
    const workflow: WorkflowDefinitionV1 = {
      ...definition([
        { kind: 'loop', id: 'choices', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
          items: { kind: 'literal', value: ['first choice', 'second choice'] } }, body: [step('first')] },
        step('second', [{ ...previous, producer: { blockId: 'first', scope: { kind: 'item', loopBlockId: 'choices',
          index: { kind: 'input', name: 'selected', path: ['index'] } } } }]),
        step('third', [{ ...previous, producer: { blockId: 'second', scope: { kind: 'current' } } }]),
      ]),
      inputs: [{ name: 'selected', valueType: 'json', required: true }],
    };
    const source = await sourceFacts(workflow, { selected: { index: 0 } });
    const fromOccurrencePath = { blockId: 'third', scope: [] };
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'third')!.index.id;
    const executionSeed = { kind: 'replay', fromOccurrencePath, source: { ...source, sourceAttemptId } } as const;

    const calls: unknown[] = [];
    const reused = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    await expect(reused.run({ runId: targetRunId, definition: workflow, inputs: { selected: { index: 0 } }, executionSeed }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['third', ['second']]]);

    const refused = coordinator(undefined, async () => ({ kind: 'completed', result: 'unexpected' }));
    await expect(refused.run({ runId: targetRunId, definition: workflow, inputs: { selected: { index: 1 } }, executionSeed }))
      .resolves.toEqual({ state: 'failed', reason: 'workflow_seed_input_changed' });
    expect(refused.store.list()).toEqual([]);
  });

  it('refuses an attempt from a different occurrence even when the block id matches', async () => {
    const workflow = definition([{ kind: 'loop', id: 'loop', body: [step('first')],
      repetition: { kind: 'count', count: { kind: 'literal', value: 2 } } }]);
    const source = await sourceFacts(workflow, {});
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'first')!.index.id;
    const target = coordinator(undefined, async () => ({ kind: 'completed', result: 'should not execute' }));
    await expect(target.run({ runId: targetRunId, inputs: {}, definition: workflow,
      executionSeed: { kind: 'replay', fromOccurrencePath: { blockId: 'first', scope: [{ kind: 'iteration', blockId: 'loop', index: 1 }] },
        source: { ...source, sourceAttemptId } },
    })).resolves.toEqual({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
    expect(target.store.list()).toEqual([]);
  });

  it.each(['result', 'input'] as const)('runs only the selected Test Step without publishing the workflow %s observation fingerprint', async (kind) => {
    const workflow: WorkflowDefinitionV1 = {
      ...definition([step('first'), step('second')]),
      inputs: [{ name: 'snapshot', valueType: 'string', required: true }],
      observationFingerprint: kind === 'result' ? previous : { kind: 'input', name: 'snapshot' },
    };
    const inputs = { snapshot: 'observed-snapshot' };
    const control = coordinator(undefined, async ({ step, beforeInputAdmission }) => {
      await beforeInputAdmission();
      return { kind: 'completed', result: step.id };
    });
    await expect(control.run({ runId: sourceRunId, definition: workflow, inputs })).resolves.toEqual({
      state: 'succeeded', observationFingerprint: kind === 'result' ? 'first' : inputs.snapshot,
    });

    const calls: string[] = [];
    const target = coordinator(undefined, async ({ step, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(step.id);
      return { kind: 'completed', result: step.id };
    });
    await expect(target.run({ runId: targetRunId, definition: workflow, inputs,
      executionSeed: { kind: 'test_step', fromOccurrencePath: secondPath },
    })).resolves.toEqual({ state: 'succeeded' });
    expect(calls).toEqual(['second']);
    expect(target.store.list().filter(row => row.blockKind === 'step').map(row => row.blockId)).toEqual(['second']);
  });

  it('refuses a Test Step in a failure handler before admitting the failed leaf', async () => {
    const workflow = definition([{ ...step('first'), onFailure: { then: 'continue', steps: [step('handler')] } }]);
    const calls: string[] = [];
    const target = coordinator(undefined, async ({ step, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(step.id);
      return { kind: 'completed', result: 'should not execute' };
    });
    await expect(target.run({ runId: targetRunId, definition: workflow, inputs: {},
      executionSeed: { kind: 'test_step', fromOccurrencePath: { blockId: 'handler', scope: [] } },
    })).resolves.toEqual({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
    expect(calls).toEqual([]);
    expect(target.store.list()).toEqual([]);
  });

  it.each([
    { originalLimit: 4, acceptedLimit: 2, replayLimit: 2, index: 2 },
    { originalLimit: 3, acceptedLimit: 5, replayLimit: 3, index: 3 },
    { originalLimit: 3, acceptedLimit: 3, replayLimit: 3, index: 2, replayElapsedMs: 7_200_000 },
  ])('replays a selected round above the new Run limit ($originalLimit to $acceptedLimit)', async ({
    originalLimit, acceptedLimit, replayLimit, index, replayElapsedMs = 3_600_000,
  }) => {
    const until = (maxIterations: number, maxElapsedMs = 3_600_000) => ({
      ...definition([{ kind: 'loop', id: 'loop', body: [step('first'), step('second', [previous])],
        repetition: { kind: 'until', maxIterations, maxElapsedMs,
          stopWhen: { kind: 'exists', value: { kind: 'input', name: 'stop' } } } }]),
      inputs: [{ name: 'stop', valueType: 'boolean' as const, required: false }],
    });
    let revised = false;
    const sourceStore = createInMemoryWorkflowCoordinatorStore();
    const source = coordinator({ ...sourceStore, selectDefinitionRevision: async ({ blockId, invocation }) => {
      const revision = invocation?.definitionRevision ?? (revised ? 2 : 1);
      return blockId === 'loop' && revision === 2
        ? { revision, settings: { kind: 'loop', blockId, maxIterations: acceptedLimit } }
        : { revision };
    } }, async ({ step, iteration, beforeInputAdmission }) => {
      await beforeInputAdmission();
      if (step.id === 'second' && iteration?.index === 2) revised = true;
      return { kind: 'completed', result: `${step.id}:${iteration?.index}` };
    });
    const sourceDefinition = until(originalLimit);
    await expect(source.run({ runId: sourceRunId, definition: sourceDefinition, inputs: {} })).resolves.toMatchObject({ state: 'succeeded' });
    const facts = await captureSourceRows(sourceStore);
    const fromOccurrencePath = { blockId: 'second', scope: [{ kind: 'iteration', blockId: 'loop', index }] } satisfies WorkflowInvocationPathV1;
    const sourceAttemptId = facts.find(({ progress }) => progress.invocationPath.blockId === 'second'
      && progress.invocationPath.scope.some(part => part.kind === 'iteration' && part.index === index))!.index.id;
    const admitted: unknown[] = [];
    const target = coordinator(undefined, async ({ step, iteration, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      admitted.push([step.id, iteration?.index, input.values]);
      return { kind: 'completed', result: 'replayed' };
    });
    await expect(target.run({ runId: targetRunId, definition: until(replayLimit, replayElapsedMs), inputs: {}, executionSeed: {
      kind: 'replay', fromOccurrencePath, source: {
        seededFromRunId: sourceRunId, sourceAttemptId, definition: sourceDefinition, inputs: {}, frozenChildren: {}, facts,
      },
    } })).resolves.toEqual({ state: 'succeeded' });
    expect(admitted).toEqual([['second', index, [`first:${index}`]]]);
    expect(target.store.list().find(row => row.blockId === 'loop' && !row.frame)?.container?.closing?.outcome)
      .toEqual({ kind: 'exhausted', rounds: index + 1 });
  });

  it('settles exhaustion once when reclaimed after recording the last round', async () => {
    const workflow = {
      ...definition([{ kind: 'loop', id: 'loop', body: [step('first')], repetition: {
        kind: 'until', maxIterations: 2, stopWhen: { kind: 'exists', value: { kind: 'input', name: 'stop' } },
      } }]),
      inputs: [{ name: 'stop', valueType: 'boolean' as const, required: false }],
    };
    const store = createInMemoryWorkflowCoordinatorStore();
    const admitted: number[] = [];
    const execute: WorkflowStepExecutor = async ({ iteration, beforeInputAdmission }) => {
      await beforeInputAdmission();
      admitted.push(iteration!.index);
      return { kind: 'completed', result: 'recorded' };
    };
    const first = coordinator({ ...store, commitContainerResult: async (fact) => {
      const row = await store.commitContainerResult(fact);
      const source = row.frame?.source;
      if (source?.kind === 'iteration' && source.index === '1') throw new WorkflowRuntimeInterruption();
      return row;
    } }, execute);
    const run = { runId: targetRunId, definition: workflow, inputs: {} };
    await expect(first.run(run)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    const outcomes = () => store.list().flatMap(row => row.blockId === 'loop' && row.container?.closing
      ? [row.container.closing.outcome] : []);
    expect(outcomes()).toEqual([]);
    await expect(coordinator(store, execute).run(run)).resolves.toMatchObject({ state: 'succeeded' });
    expect(outcomes()).toEqual([{ kind: 'exhausted', rounds: 2 }]);
    expect(admitted).toEqual([0, 1]);
  });

  it('uses the exact loop occurrence on both sides of reclaim', async () => {
    const workflow = definition([{ kind: 'loop', id: 'loop', body: [step('first'), step('second', [{ ...previous }])],
      repetition: { kind: 'count', count: { kind: 'literal', value: 3 } } }]);
    const source = await sourceFacts(workflow, {});
    const fromOccurrencePath = { blockId: 'second', scope: [{ kind: 'iteration', blockId: 'loop', index: 1 }] } satisfies WorkflowInvocationPathV1;
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'second'
      && row.progress.invocationPath.scope.some(part => part.kind === 'iteration' && part.index === 1))!.index.id;
    const seed = { kind: 'replay', fromOccurrencePath, source: { ...source, sourceAttemptId } } satisfies WorkflowRunExecutionSeedV1;
    const calls: unknown[] = [];
    const execute: WorkflowStepExecutor = async ({ step, iteration, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, iteration?.index, input.values]);
      return { kind: 'completed', result: `${step.id}:target` };
    };
    const store = createInMemoryWorkflowCoordinatorStore();
    const commit = store.commitFact;
    let interrupted = false;
    const first = coordinator({ ...store, commitFact: async (fact) => {
      const row = await commit(fact);
      if (!interrupted && row.lifecycle === 'completed' && row.blockId === 'second') {
        interrupted = true;
        throw new WorkflowRuntimeInterruption();
      }
      return row;
    } }, execute);
    const run = { runId: targetRunId, definition: workflow, inputs: {}, executionSeed: seed };
    await first.run(run).catch(error => { if (!(error instanceof WorkflowRuntimeInterruption)) throw error; });
    expect(interrupted).toBe(true);
    await expect(coordinator(store, execute).run(structuredClone(run))).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['second', 1, ['first:1']], ['first', 2, []], ['second', 2, ['first:target']]]);
  });

  it('lets a one-off mock replace the prior result and runs only the draft step', async () => {
    const workflow = definition([step('first'), step('second', [{ ...previous }]), step('third')]);
    const source = await sourceFacts(workflow, {});
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;
    const calls: unknown[] = [];
    const store = createInMemoryWorkflowCoordinatorStore();
    let interrupted = false;
    const execute: WorkflowStepExecutor = async ({ step, input, beforeInputAdmission }) => {
      if (!interrupted) {
        interrupted = true;
        throw new WorkflowRuntimeInterruption();
      }
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    };
    const run = { runId: targetRunId, inputs: {}, definition: workflow,
      executionSeed: { kind: 'test_step', fromOccurrencePath: secondPath, source: { ...source, sourceAttemptId },
        mockOutputs: [{ occurrencePath: firstPath, output: 'pinned' }] },
    } satisfies Parameters<ReturnType<typeof coordinator>['run']>[0];
    await expect(coordinator(store, execute).run(run)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    await expect(coordinator(store, execute).run(structuredClone(run))).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['second', ['pinned']]]);
    expect(store.list().filter(row => row.blockKind === 'step').map(row => row.blockId)).toEqual(['second']);
  });

  it.each([
    { input: 'pin without source', index: 2, pinned: true, seeded: false, values: ['pinned:first:1'] },
    { input: 'recorded result without source', index: 2, pinned: false, seeded: false, values: ['first:1'] },
    { input: 'pin with source', index: 2, pinned: true, seeded: true, values: ['pinned:first:1'] },
    { input: 'recorded result with source', index: 2, pinned: false, seeded: true, values: ['first:1'] },
    { input: 'pin in the first round', index: 0, pinned: true, seeded: false, values: [] },
  ])('binds the previous iteration for a Test Step with $input', async ({ index, pinned, seeded, values }) => {
    const loop = { kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
      body: [step('first'), step('second', [{
        ...previous, producer: { blockId: 'first', scope: { kind: 'previous_iteration', loopBlockId: 'rounds' } }, optional: true,
      }])],
    } satisfies WorkflowDefinitionV1['blocks'][number];
    const workflow = definition([{
      kind: 'parallel', id: 'work', failurePolicy: 'collect_outcomes',
      branches: [{ id: 'rounds-branch', blocks: [loop] }, { id: 'other-branch', blocks: [step('other')] }],
    }]);
    const source = await sourceFacts(workflow, {});
    const fromOccurrencePath = { blockId: 'second', scope: [
      { kind: 'branch', blockId: 'work', branchId: 'rounds-branch' },
      { kind: 'iteration', blockId: 'rounds', index },
    ] } satisfies WorkflowInvocationPathV1;
    const sourceAttemptId = source.facts.find(({ progress }) => progress.invocationPath.blockId === 'second'
      && progress.invocationPath.scope.some(part => part.kind === 'iteration' && part.index === index))!.index.id;
    const mockOutputs = seeded && !pinned ? [] : source.facts.flatMap(({ progress }) => {
      const occurrencePath = progress.invocationPath;
      const round = occurrencePath.scope.at(-1);
      if (occurrencePath.blockId !== 'first' || round?.kind !== 'iteration' || round.index > index
        || progress.result === undefined) return [];
      return [{ occurrencePath, output: pinned ? `pinned:${progress.result}` : progress.result }];
    });

    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    const result = await target.run({ runId: targetRunId, definition: workflow, inputs: {},
      executionSeed: { kind: 'test_step', fromOccurrencePath, mockOutputs,
        ...(seeded ? { source: { ...source, sourceAttemptId } } : {}) },
    });
    expect({ result, calls }).toEqual({ result: { state: 'succeeded' }, calls: [['second', values]] });
  });

  it.each([undefined, true] as const)('uses the exact pinned loop item for a new Test Step (optional: %s)', async optional => {
    const loop = { kind: 'loop', id: 'choices', body: [step('first')], repetition: {
      kind: 'items', items: { kind: 'literal', value: ['Alpha', 'Beta'] }, execution: 'sequential', failurePolicy: 'fail_stop',
    } } satisfies WorkflowDefinitionV1['blocks'][number];
    const earlierRun = await sourceFacts(definition([loop]), {});
    const mockOutputs = earlierRun.facts.flatMap(({ progress }) => progress.invocationPath.blockId === 'first'
      && progress.result !== undefined ? [{ occurrencePath: progress.invocationPath, output: progress.result }] : []);
    expect(mockOutputs.map(({ output }) => output)).toEqual(['first:0', 'first:1']);
    const workflow = definition([loop, step('second', [{
      ...previous, producer: { blockId: 'first', scope: { kind: 'item', loopBlockId: loop.id, index: { kind: 'literal', value: 1 } } },
      ...(optional === undefined ? {} : { optional }),
    }])]);
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    const result = await target.run({ runId: targetRunId, definition: workflow, inputs: {},
      executionSeed: { kind: 'test_step', fromOccurrencePath: secondPath, mockOutputs },
    });
    expect({ result, calls }).toEqual({ result: { state: 'succeeded' }, calls: [['second', ['first:1']]] });
  });

  it.each([{ oldest: 'yes', count: 3 }, { oldest: 'no', count: 2 }])(
    'counts $count matching trailing results from exact pins without a source Run', async ({ oldest, count }) => {
      const loop = { kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
        body: [step('first'), step('consumer', [{
          kind: 'loop_trailing_count', producer: previous.producer, path: [], equals: 'yes',
        }])],
      } satisfies WorkflowDefinitionV1['blocks'][number];
      const workflow = definition([{
        kind: 'parallel', id: 'work', failurePolicy: 'collect_outcomes',
        branches: [{ id: 'one', blocks: [loop] }, { id: 'two', blocks: [step('other')] }],
      }]);
      const round = (index: number): WorkflowInvocationPathV1['scope'] => [
        { kind: 'branch', blockId: 'work', branchId: 'one' },
        { kind: 'iteration', blockId: 'rounds', index },
      ];
      const calls: unknown[] = [];
      const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
        await beforeInputAdmission();
        calls.push([step.id, input.values]);
        return { kind: 'completed', result: 'new' };
      });
      const result = await target.run({ runId: targetRunId, definition: workflow, inputs: {}, executionSeed: {
        kind: 'test_step', fromOccurrencePath: { blockId: 'consumer', scope: round(2) },
        mockOutputs: [oldest, 'yes', 'yes'].map((output, index) => ({ occurrencePath: { blockId: 'first', scope: round(index) }, output })),
      } });
      expect({ result, calls }).toEqual({ result: { state: 'succeeded' }, calls: [['consumer', [count]]] });
    },
  );

  it.each(['all', 'latest'] as const)('runs only a nested body Test in round three with %s evaluator history', async history => {
    const loop = { kind: 'loop', id: 'rounds', body: [step('body')], repetition: {
      kind: 'evaluate', maxIterations: 3, history,
      evaluator: { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
    } } satisfies WorkflowDefinitionV1['blocks'][number];
    const workflow = definition([{
      kind: 'parallel', id: 'work', failurePolicy: 'collect_outcomes',
      branches: [{ id: 'one', blocks: [loop] }, { id: 'two', blocks: [step('other')] }],
    }]);
    const fromOccurrencePath = { blockId: 'body', scope: [
      { kind: 'branch', blockId: 'work', branchId: 'one' },
      { kind: 'iteration', blockId: 'rounds', index: 2 },
    ] } satisfies WorkflowInvocationPathV1;
    const calls: string[] = [];
    const target = coordinator(undefined, async ({ step, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push(step.id);
      return { kind: 'completed', result: 'body' };
    });
    const result = await target.run({ runId: targetRunId, definition: workflow, inputs: {},
      executionSeed: { kind: 'test_step', fromOccurrencePath, mockOutputs: [] },
    });
    expect({ result, calls }).toEqual({ result: { state: 'succeeded' }, calls: ['body'] });
  });

  it.each([
    { history: 'all', mockAnswers: ['continue', 'stop'], expected: ['continue', 'stop'] },
    { history: 'latest', mockAnswers: ['continue', 'stop'], expected: ['stop'] },
    { history: 'latest', mockAnswers: ['continue'], expected: ['continue'] },
  ] as const)('uses $history history for an evaluator Test with $mockAnswers', async ({ history, mockAnswers, expected }) => {
    const loop = { kind: 'loop', id: 'rounds', body: [step('body')], repetition: {
      kind: 'evaluate', maxIterations: 3, history,
      evaluator: { ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
    } } satisfies WorkflowDefinitionV1['blocks'][number];
    const address = (index: number): WorkflowInvocationPathV1 => ({
      blockId: 'judge', scope: [{ kind: 'iteration', blockId: 'rounds', index }],
    });
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', resultEncoding: 'typed', result: 'stop' };
    });
    const result = await target.run({ runId: targetRunId, definition: definition([loop]), inputs: {},
      executionSeed: { kind: 'test_step', fromOccurrencePath: address(2),
        mockOutputs: mockAnswers.map((output, index) => ({ occurrencePath: address(index), output })) },
    });
    expect({ result, calls }).toEqual({ result: { state: 'succeeded' },
      calls: [['judge', [{ kind: 'evaluation_history', evaluations: expected }]]] });
  });

  it('binds distinct exported branch leaf pins without a source Run', async () => {
    const branches = [{ id: 'left', blocks: [step('left-leaf')] }, { id: 'right', blocks: [step('right-leaf')] }];
    const workflow = definition([
      { kind: 'parallel', id: 'work', failurePolicy: 'collect_outcomes', branches },
      step('consumer', branches.map(branch => ({
        kind: 'result', producer: { blockId: branch.id, scope: { kind: 'current' } }, path: [branch.blocks[0]!.id],
      }))),
    ]);
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    const result = await target.run({ runId: targetRunId, definition: workflow, inputs: {}, executionSeed: {
      kind: 'test_step', fromOccurrencePath: { blockId: 'consumer', scope: [] },
      mockOutputs: branches.map(branch => ({ output: branch.id,
        occurrencePath: { blockId: branch.blocks[0]!.id, scope: [{ kind: 'branch', blockId: 'work', branchId: branch.id }] },
      })),
    } });
    expect({ result, calls }).toEqual({ result: { state: 'succeeded' }, calls: [['consumer', ['left', 'right']]] });
  });

  it('counts exact exported branch leaf pins across rounds', async () => {
    const parallel = { kind: 'parallel', id: 'work', failurePolicy: 'collect_outcomes',
      branches: [{ id: 'left', blocks: [step('left-leaf')] }, { id: 'right', blocks: [step('right-leaf')] }],
    } satisfies WorkflowDefinitionV1['blocks'][number];
    const loop = { kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
      body: [parallel, step('consumer', [{ kind: 'loop_trailing_count', producer: { blockId: 'left', scope: { kind: 'current' } },
        path: ['left-leaf'], equals: 'yes' }])],
    } satisfies WorkflowDefinitionV1['blocks'][number];
    const round = (index: number) => ({ kind: 'iteration' as const, blockId: 'rounds', index });
    const calls: unknown[] = [];
    const target = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    const result = await target.run({ runId: targetRunId, definition: definition([loop]), inputs: {}, executionSeed: {
      kind: 'test_step', fromOccurrencePath: { blockId: 'consumer', scope: [round(2)] },
      mockOutputs: [0, 1, 2].map(index => ({ output: 'yes', occurrencePath: {
        blockId: 'left-leaf', scope: [round(index), { kind: 'branch', blockId: 'work', branchId: 'left' }],
      } })),
    } });
    expect({ result, calls }).toEqual({ result: { state: 'succeeded' }, calls: [['consumer', [3]]] });
  });

  it('distinguishes the same Test Step in separate child calls', async () => {
    const childRef = 'builtin:seed-child';
    const child = definition([step('first'), step('second', [{ ...previous }]), step('third')]);
    const left = { kind: 'workflow', id: 'left', workflowRef: childRef, input: {} } as const;
    const right = { ...left, id: 'right' } as const;
    const workflow = definition([left, right, step('after')]);
    const calls: unknown[] = [];
    const store = createInMemoryWorkflowCoordinatorStore();
    const owner = createTestWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async ({ step, invocation, input, beforeInputAdmission }) => {
        await beforeInputAdmission();
        calls.push([step.id, invocation.invocationPath.scope, input.values]);
        return { kind: 'completed', result: 'new' };
      } });
    const scope = [{ kind: 'workflow', blockId: 'right' }] satisfies WorkflowInvocationPathV1['scope'];
    const leaf = { selection: { agentTarget, conversation: { kind: 'fresh' } }, authoredWorkspace: { kind: 'inherit' },
      executionTarget: { kind: 'session' } } as const;
    await expect(owner.run({ runId: targetRunId, definition: workflow, inputs: {}, executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } }, frozenChildren: { [childRef]: child },
      materializedLeaves: [
        ...[left, right].map(block => ({ ...leaf, kind: 'workflow' as const, sourceKey: '$root', blockId: block.id, childRef })),
        ...child.blocks.map(block => ({ ...leaf, kind: 'step' as const, sourceKey: childRef, blockId: block.id })),
      ],
      executionSeed: { kind: 'test_step', fromOccurrencePath: { ...secondPath, scope },
        mockOutputs: [{ occurrencePath: { ...firstPath, scope }, output: 'right only' }] },
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['second', scope, ['right only']]]);
    expect(store.list().filter(row => row.blockKind === 'workflow').map(row => row.blockId)).toEqual(['right']);
  });

  it.each([
    { inherited: false, edited: true },
    { inherited: true, edited: false },
    { inherited: true, edited: true },
  ])('checks accepted upstream Role instructions (inherited: $inherited, edited: $edited)', async ({ inherited, edited }) => {
    const roleId = 'local-reviewer';
    const original = roleInstructionsFromTextV1('Check unit tests.');
    const revised = roleInstructionsFromTextV1('Check security boundaries instead.');
    const { execution: _execution, ...first } = step('first');
    const materialize = async (instructions: typeof original) => {
      const authored: WorkflowDefinitionV1 = {
        ...definition([
          inherited ? first : { ...first, execution: { roleId } },
          { ...step('second', [previous]), execution: { agentTarget, conversation: { kind: 'fresh' } } },
        ]),
        defaults: { conversation: { kind: 'fresh' }, ...(inherited ? { roleId } : {}) },
        roles: [{ roleId, name: 'Local Reviewer', instructions, runsAs: { kind: 'session' },
          engine: { agentTargetKey: 'agent:happier.agent.test/test' } }],
      };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition: authored, admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId,
          executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace }, origin: { kind: 'direct' },
          authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      expect(accepted.snapshot.materializedLeaves.find(leaf => leaf.blockId === 'first')?.role)
        .toMatchObject({ roleId, instructions });
      return accepted.snapshot;
    };
    const acceptedSource = await materialize(original);
    const store = createInMemoryWorkflowCoordinatorStore();
    const calls: unknown[] = [];
    const createOwner = (rows: typeof store) => createTestWorkflowCoordinator({ store: rows, resolveWorkspace: async () => ({ ok: true, workspace }),
      executeStep: async ({ step, input, beforeInputAdmission }) => {
        await beforeInputAdmission();
        calls.push([step.id, input.values]);
        return { kind: 'completed', result: step.id };
      } });
    await expect(createOwner(store).run({ ...acceptedSource, runId: sourceRunId })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls.splice(0)).toEqual([['first', []], ['second', ['first']]]);
    const facts = await captureSourceRows(store);
    const sourceAttemptId = facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;
    const target = await materialize(edited ? revised : original);
    const outcome = await createOwner(createInMemoryWorkflowCoordinatorStore()).run({ ...target, runId: targetRunId, executionSeed: {
      kind: 'replay', fromOccurrencePath: secondPath, source: { seededFromRunId: sourceRunId, sourceAttemptId,
        definition: acceptedSource.authoredDefinition, frozenChildren: acceptedSource.frozenChildren, inputs: acceptedSource.inputs, facts },
    } });
    if (edited) {
      expect(outcome).toEqual({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
      expect(calls).toEqual([]);
    } else {
      expect(outcome, JSON.stringify({ outcome, calls })).toMatchObject({ state: 'succeeded' });
      expect(calls).toEqual([['second', ['first']]]);
    }
  });

  it('refuses upstream reuse when the selected workflow-local Role changes, while ignoring unrelated Role edits', async () => {
    const reviewer = {
      roleId: 'local-reviewer',
      name: 'Local Reviewer',
      instructions: 'Check unit tests carefully.',
      runsAs: { kind: 'session' as const },
    };
    const writer = {
      roleId: 'local-writer',
      name: 'Local Writer',
      instructions: 'Draft the summary.',
      runsAs: { kind: 'session' as const },
    };
    const workflow: WorkflowDefinitionV1 = {
      ...definition([
        { ...step('first'), execution: { conversation: { kind: 'fresh' }, roleId: 'local-reviewer' } },
        { ...step('second', [{ ...previous }]), execution: { conversation: { kind: 'fresh' }, roleId: 'local-writer' } },
      ]),
      roles: [reviewer, writer],
    };
    const source = await sourceFacts(workflow, {});
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;

    // Editing an unrelated downstream Role keeps upstream reuse valid.
    const editedUnrelated: WorkflowDefinitionV1 = {
      ...workflow,
      roles: [reviewer, { ...writer, instructions: 'Draft a shorter summary.' }],
    };
    const unrelatedCalls: unknown[] = [];
    const unrelatedTarget = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      unrelatedCalls.push([step.id, input.values]);
      return { kind: 'completed', result: 'reused-ok' };
    });
    await expect(unrelatedTarget.run({
      runId: targetRunId,
      inputs: {},
      definition: editedUnrelated,
      executionSeed: { kind: 'replay', fromOccurrencePath: secondPath, source: { ...source, sourceAttemptId } },
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(unrelatedCalls).toEqual([['second', ['first']]]);

    // Editing the upstream step's selected Role instructions invalidates the cut before admitting effects.
    const editedUpstreamRole: WorkflowDefinitionV1 = {
      ...workflow,
      roles: [{ ...reviewer, instructions: 'Check security boundaries instead.' }, writer],
    };
    const refusedTarget = coordinator(undefined, async () => ({ kind: 'completed', result: 'should not execute' }));
    await expect(refusedTarget.run({
      runId: targetRunId,
      inputs: {},
      definition: editedUpstreamRole,
      executionSeed: { kind: 'replay', fromOccurrencePath: secondPath, source: { ...source, sourceAttemptId } },
    })).resolves.toEqual({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
    expect(refusedTarget.store.list()).toEqual([]);
  });

  it.each([
    ['unchanged', (child: WorkflowDefinitionV1) => child, true],
    ['returning another step', (child: WorkflowDefinitionV1) => ({ ...child,
      finalOutput: { ...previous, producer: { ...previous.producer, blockId: 'second' } } }), false],
    ['returning nothing', ({ finalOutput: _finalOutput, ...child }: WorkflowDefinitionV1) => child, false],
    ['with one more step', (child: WorkflowDefinitionV1) => ({ ...child, blocks: [...child.blocks, step('third')] }), false],
  ] as const)('reuses the answer of a called Workflow only while it is %s', async (_name, edit, reusable) => {
    const childRef = 'builtin:seed-output-child';
    const child: WorkflowDefinitionV1 = { ...definition([step('first'), step('second')]), finalOutput: previous };
    const workflow = definition([{ kind: 'workflow', id: 'call', workflowRef: childRef, input: {} },
      step('after', [{ ...previous, producer: { ...previous.producer, blockId: 'call' } }])]);
    const source = await sourceFacts(workflow, {}, { [childRef]: child });
    const executionSeed = { kind: 'replay', fromOccurrencePath: { blockId: 'after', scope: [] }, source: { ...source,
      sourceAttemptId: source.facts.find(row => row.progress.invocationPath.blockId === 'after')!.index.id } } satisfies WorkflowRunExecutionSeedV1;
    const calls: unknown[] = [];
    const replay = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    const outcome = await replay.run({ runId: targetRunId, definition: workflow, inputs: {}, frozenChildren: { [childRef]: edit(child) }, executionSeed });
    if (reusable) {
      expect(outcome).toMatchObject({ state: 'succeeded' });
      expect(calls).toEqual([['after', ['first']]]);
    } else {
      expect(outcome).toEqual({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
      expect(calls).toEqual([]);
    }
  });

  it('compares the Role a child Workflow input selects for a reused child step', async () => {
    const childRef = 'builtin:seed-role-child';
    const reviewer = { roleId: 'local-reviewer', name: 'Local Reviewer', instructions: 'Check unit tests carefully.',
      runsAs: { kind: 'session' as const } };
    const child: WorkflowDefinitionV1 = {
      ...definition([
        { ...step('first'), execution: { conversation: { kind: 'fresh' }, engine: { kind: 'input', name: 'choice' } } },
        step('second', [{ ...previous }]),
      ]),
      inputs: [{ name: 'choice', valueType: 'json', required: true }],
      roles: [reviewer],
    };
    const workflow: WorkflowDefinitionV1 = {
      ...definition([{ kind: 'workflow', id: 'call', workflowRef: childRef, input: { choice: { kind: 'input', name: 'pick' } } }]),
      inputs: [{ name: 'pick', valueType: 'json', required: true }],
    };
    const inputs = { pick: { role: 'local-reviewer' } };
    const source = await sourceFacts(workflow, inputs, { [childRef]: child });
    const scope = [{ kind: 'workflow', blockId: 'call' }] satisfies WorkflowInvocationPathV1['scope'];
    const fromOccurrencePath = { ...secondPath, scope };
    const sourceAttemptId = source.facts.find(row => row.progress.invocationPath.blockId === 'second')!.index.id;
    const executionSeed = { kind: 'replay', fromOccurrencePath, source: { ...source, sourceAttemptId } } satisfies WorkflowRunExecutionSeedV1;

    const calls: unknown[] = [];
    const reused = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    await expect(reused.run({ runId: targetRunId, definition: workflow, inputs, frozenChildren: { [childRef]: child }, executionSeed }))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['second', ['first']]]);

    // The child input still selects the same Role id, but that Role now runs differently.
    const editedChild = { ...child, roles: [{ ...reviewer, instructions: 'Check security boundaries instead.' }] };
    const refused = coordinator(undefined, async () => ({ kind: 'completed', result: 'should not execute' }));
    await expect(refused.run({ runId: targetRunId, definition: workflow, inputs, frozenChildren: { [childRef]: editedChild },
      executionSeed })).resolves.toEqual({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
    expect(refused.store.list()).toEqual([]);
  });

  it('compares the Role selected by the exact item of a reused loop step', async () => {
    const reviewer = { roleId: 'local-reviewer', name: 'Local Reviewer', instructions: 'Check the tests.',
      runsAs: { kind: 'session' as const } };
    const writer = { roleId: 'local-writer', name: 'Local Writer', instructions: 'Draft a summary.',
      runsAs: { kind: 'session' as const } };
    const workflow: WorkflowDefinitionV1 = {
      ...definition([{
        kind: 'loop', id: 'loop',
        repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
          items: { kind: 'input', name: 'choices' } },
        body: [
          { ...step('first'), execution: { conversation: { kind: 'fresh' }, engine: { kind: 'item', field: 'value', path: ['engine'] } } },
          step('second', [previous]),
        ],
      }]),
      inputs: [{ name: 'choices', valueType: 'json', required: true }],
      roles: [reviewer, writer],
    };
    const inputs = { choices: [{ engine: { role: reviewer.roleId } }, { engine: { role: writer.roleId } }] };
    const source = await sourceFacts(workflow, inputs);
    const fromOccurrencePath = {
      ...secondPath, scope: [{ kind: 'iteration', blockId: 'loop', index: 0 }],
    } satisfies WorkflowInvocationPathV1;
    const sourceAttemptId = source.facts.find(({ progress }) => progress.invocationPath.blockId === 'second')!.index.id;
    const executionSeed = {
      kind: 'replay', fromOccurrencePath, source: { ...source, sourceAttemptId },
    } satisfies WorkflowRunExecutionSeedV1;

    const refused = coordinator(undefined, async () => ({ kind: 'completed', result: 'should not execute' }));
    await expect(refused.run({ runId: targetRunId, inputs, executionSeed,
      definition: { ...workflow, roles: [{ ...reviewer, instructions: 'Check for data leaks.' }, writer] },
    })).resolves.toEqual({ state: 'failed', reason: 'workflow_seed_cut_invalid' });
    expect(refused.store.list()).toEqual([]);

    const calls: unknown[] = [];
    const reused = coordinator(undefined, async ({ step, input, beforeInputAdmission }) => {
      await beforeInputAdmission();
      calls.push([step.id, input.values]);
      return { kind: 'completed', result: 'new' };
    });
    await expect(reused.run({ runId: targetRunId, inputs, executionSeed,
      definition: { ...workflow, roles: [reviewer, { ...writer, instructions: 'Draft a shorter summary.' }] },
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['second', ['first:0']], ['first', []], ['second', ['new']]]);
  });
});
