import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildWorkflowActionContext } from './workflowActionContext';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows';
import {
  createWorkflowCoordinator,
  WORKFLOW_CANCEL_REQUESTED_ABORT_REASON,
  WorkflowControlBoundary,
  WorkflowRuntimeInterruption,
  workflowInvocationKey,
} from './coordinator';
import {
  projectWorkflowRootSettlementLifecycle,
  projectWorkflowTerminalCustodySettlement,
} from './production';
import { isCleanlySettledWorkflowCoordinationResult } from '../automation/automationRunExecutor';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;
const executionTarget = { kind: 'session' } as const;
const authorization = { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } as const;

const resolveWorkspace = async () => ({
  ok: true as const,
  workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' },
});

function step(id: string): WorkflowBlock {
  return {
    kind: 'step',
    id,
    document: { text: `Run ${id}`, references: [], attachments: [] },
    input: [],
    result: { kind: 'text' },
    execution: { conversation: { kind: 'fresh' } },
  };
}

function materializeStepLeaves(workflow: WorkflowDefinitionV1): WorkflowMaterializedLeafV1[] {
  return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(workflow))
    .filter((block): block is Extract<WorkflowBlock, { kind: 'step' }> => block.kind === 'step')
    .map((block) => ({
      sourceKey: '$root',
      blockId: block.id,
      kind: 'step' as const,
      authoredWorkspace: { kind: 'inherit' as const },
      selection: { agentTarget },
      executionTarget,
    }));
}

function definition(
  blocks: readonly WorkflowBlock[],
  extra?: Partial<Pick<WorkflowDefinitionV1, 'onRunFailure' | 'alwaysAtEnd'>>,
): WorkflowDefinitionV1 {
  return {
    version: 1,
    inputs: [],
    defaults: { agentTarget },
    blocks: [...blocks],
    ...(extra ?? {}),
  };
}

describe('Workflow Cancel & Quiet finish(no_work) Cleanup and Settlement (D-R1, D1-R3, D1-R4)', () => {
  it('D-R1: live Cancel executes outstanding Group always and root alwaysAtEnd, skips onRunFailure, and preserves Cancelled', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executed: string[] = [];
    const workflow = definition(
      [
        {
          kind: 'group',
          id: 'group',
          body: [step('work'), step('after-work')],
          always: [step('group-cleanup')],
        },
        step('later'),
      ],
      {
        onRunFailure: [step('run-failure')],
        alwaysAtEnd: [step('run-cleanup')],
      },
    );
    const coordinator = createWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current }) => {
        executed.push(current.id);
        if (current.id === 'work') return { kind: 'cancelled', code: 'user_cancelled' };
        return { kind: 'completed', result: current.id };
      },
    });

    const outcome = await coordinator.run({
      runId: 'd-r1-live-cancel',
      definition: workflow,
      authoredDefinition: workflow,
      inputs: {},
      materializedLeaves: materializeStepLeaves(workflow),
      frozenChildren: {},
      workDepth: 0,
      executionTarget,
      authorization,
    });

    expect(outcome).toEqual({ state: 'cancelled', reason: 'user_cancelled', terminalCancellation: 'child_cancelled' });
    expect(executed).toEqual(['work', 'group-cleanup', 'run-cleanup']);
    expect(store.list().find((row) => row.blockId === 'group')?.lifecycle).toBe('cancelled');
    expect(store.list().some((row) => row.blockId === 'run-failure')).toBe(false);
    expect(store.list().some((row) => row.blockId === 'after-work')).toBe(false);
    expect(store.list().some((row) => row.blockId === 'later')).toBe(false);
  });

  it.each(['claim', 'worker'] as const)('interrupts a running cleanup step on %s abort', async source => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const claim = new AbortController();
    const worker = new AbortController();
    const cleanupStarted = Promise.withResolvers<AbortSignal | undefined>();
    const release = new AbortController();
    const executed: string[] = [];
    const workflow = definition([step('work')], { alwaysAtEnd: [step('cleanup-1'), step('cleanup-2')] });
    const coordinator = createWorkflowCoordinator({
      store, resolveWorkspace, storageSignal: worker.signal,
      executeStep: async ({ step: current, signal }) => {
        executed.push(current.id);
        if (current.id === 'cleanup-1') {
          cleanupStarted.resolve(signal);
          await once(release.signal, 'abort', { signal });
        }
        return { kind: 'completed', result: current.id };
      },
    });
    const running = coordinator.run({
      runId: `interrupted-root-cleanup-${source}`,
      definition: workflow, authoredDefinition: workflow, inputs: {},
      materializedLeaves: materializeStepLeaves(workflow), frozenChildren: {}, workDepth: 0,
      executionTarget, authorization, signal: claim.signal,
    });
    const signal = await Promise.race([
      cleanupStarted.promise,
      running.then(result => { throw new Error(`Run settled before cleanup-1 started: ${JSON.stringify(result)}`); }),
    ]);
    const reason = new Error(source === 'claim' ? 'lease_lost' : 'daemon_shutdown');
    (source === 'claim' ? claim : worker).abort(reason);
    const abortedWithOwner = signal?.aborted;
    release.abort();

    await expect(running).rejects.toMatchObject({ name: 'AbortError', cause: reason });
    expect(abortedWithOwner).toBe(true);
    expect(executed).toEqual(['work', 'cleanup-1']);
    expect(store.list().some(row => row.blockId === 'cleanup-2')).toBe(false);
  });

  it('resolves the approved Action witness for normal alwaysAtEnd', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const witnessRecordIds: string[] = [];
    const coordinator = createTestWorkflowCoordinator({
      store, resolveWorkspace, executeStep: async () => ({ kind: 'completed', result: 'work' }),
      resolveActionStepWitness: ({ recordId }) => {
        witnessRecordIds.push(recordId);
        return undefined;
      },
      action: {
        executor: createActionExecutor({
          ...createUnavailableActionTransportDeps(),
          machinesList: async () => ({ items: [] }),
        }),
        buildContext: async input => buildWorkflowActionContext(input),
        observeRun: async () => { throw new Error('Listing has no execution Run'); },
      },
    });
    const signal = new AbortController().signal;
    await expect(coordinator.run({
      runId: 'normal-cleanup-action-witness',
      definition: definition([step('work')], {
        alwaysAtEnd: [{ kind: 'action', id: 'list-during-cleanup', actionId: 'machines.list', input: {} }],
      }),
      inputs: {}, executionTarget, authorization, hasApprovedOperation: true, signal,
    })).resolves.toMatchObject({ state: 'succeeded' });
    const cleanup = store.list().find(row => row.blockId === 'list-during-cleanup');
    expect(cleanup?.lifecycle).toBe('completed');
    expect(witnessRecordIds).toEqual([cleanup?.recordId]);
  });

  it('only resolves a preapproved Action witness before entering in-frame cancel cleanup', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const witnessRecordIds: string[] = [];
    let listEffects = 0;
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      machinesList: async () => {
        listEffects += 1;
        return { items: [] };
      },
    });
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async () => ({ kind: 'cancelled', code: 'user_cancelled' }),
      resolveActionStepWitness: ({ recordId }) => {
        witnessRecordIds.push(recordId);
        return undefined;
      },
      action: {
        executor,
        buildContext: async (input) => buildWorkflowActionContext(input),
        observeRun: async () => { throw new Error('Listing has no execution Run'); },
      },
    });

    const outcome = await coordinator.run({
      runId: 'cancel-cleanup-action-witness',
      definition: definition([
        { kind: 'action', id: 'list-before-cancel', actionId: 'machines.list', input: {} },
        {
          kind: 'group',
          id: 'group',
          body: [step('cancel')],
          always: [{ kind: 'action', id: 'list-during-cleanup', actionId: 'machines.list', input: {} }],
        },
      ]),
      inputs: {},
      executionTarget,
      authorization,
      hasApprovedOperation: true,
    });

    expect(outcome).toEqual({ state: 'cancelled', reason: 'user_cancelled', terminalCancellation: 'child_cancelled' });
    expect(listEffects).toBe(2);
    const ordinary = store.list().find((row) => row.blockId === 'list-before-cancel');
    expect(ordinary?.lifecycle).toBe('completed');
    expect(store.list().find((row) => row.blockId === 'list-during-cleanup')?.lifecycle).toBe('completed');
    expect(witnessRecordIds).toEqual([ordinary?.recordId]);
  });

  it('hands pushed Cancel off to cleanup and reports Group cleanup failure beside Cancelled', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executed: string[] = [];
    const controller = new AbortController();
    const workflow = definition(
      [
        {
          kind: 'group',
          id: 'group',
          body: [step('work')],
          always: [step('group-cleanup')],
        },
      ],
      {
        onRunFailure: [step('run-failure')],
        alwaysAtEnd: [step('run-cleanup')],
      },
    );
    const coordinator = createWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current }) => {
        executed.push(current.id);
        if (current.id === 'work') {
          controller.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
          return { kind: 'cancelled', code: 'user_cancelled' };
        }
        if (current.id === 'group-cleanup') {
          return { kind: 'failed', code: 'cleanup_failed' };
        }
        return { kind: 'completed', result: current.id };
      },
    });

    const request = {
      runId: 'd-r1-abort-signal-cleanup-failure',
      definition: workflow,
      authoredDefinition: workflow,
      inputs: {},
      materializedLeaves: materializeStepLeaves(workflow),
      frozenChildren: {},
      workDepth: 0,
      executionTarget,
      authorization,
    };
    await expect(coordinator.run({ ...request, signal: controller.signal }))
      .resolves.toMatchObject({ state: 'cancelled' });
    expect(executed).toEqual(['work']);
    const outcome = await coordinator.run({ ...request, cancelCleanup: true });

    expect(outcome).toEqual({ state: 'cancelled', reason: 'cleanup_failed' });
    expect(executed).toEqual(['work', 'group-cleanup', 'run-cleanup']);
    expect(store.list().find((row) => row.blockId === 'group-cleanup')).toMatchObject({
      lifecycle: 'failed',
      reason: 'cleanup_failed',
    });
    expect(store.list().find((row) => row.blockId === 'group')?.lifecycle).toBe('cancelled');
    expect(store.list().some((row) => row.blockId === 'run-failure')).toBe(false);
  });

  it.each([
    { mode: 'requeued', groupCleanup: step('group-cleanup'), expectedCleanup: ['group-cleanup'] },
    { mode: 'reclaim with quiet Group cleanup', groupCleanup: { kind: 'finish', id: 'group-finish', outcome: 'no_work' } as const, expectedCleanup: [] },
  ] as const)('runs root Always and keeps Cancelled after $mode', async ({ mode, groupCleanup, expectedCleanup }) => {
    const baseStore = createInMemoryWorkflowCoordinatorStore();
    let control: 'running' | 'pause_requested' | 'cancel_requested' = 'running';
    const store = {
      ...baseStore,
      readControl: async () => control,
    };
    const executed: string[] = [];
    const runId = 'd-r1-requeued-paused-cancel';
    const workflow = definition(
      [
        {
          kind: 'group',
          id: 'group',
          body: [step('work-1'), step('work-2')],
          always: [groupCleanup],
        },
      ],
      {
        onRunFailure: [step('run-failure')],
        alwaysAtEnd: [step('run-cleanup')],
      },
    );

    let pauseOnWork2 = true;
    const coordinator = createWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current }) => {
        if (current.id === 'work-2' && pauseOnWork2) {
          throw new WorkflowControlBoundary('paused');
        }
        executed.push(current.id);
        return { kind: 'completed', result: current.id };
      },
    });

    const paused = await coordinator.run({
      runId,
      definition: workflow,
      authoredDefinition: workflow,
      inputs: {},
      materializedLeaves: materializeStepLeaves(workflow),
      frozenChildren: {},
      workDepth: 0,
      executionTarget,
      authorization,
    });
    expect(paused).toEqual({ state: 'paused' });
    expect(executed).toEqual(['work-1']);
    expect(baseStore.list().some((row) => row.blockId === 'group-cleanup' || row.blockId === 'run-cleanup')).toBe(false);

    // Simulate server cancelWorkflowRun online requeue: root and open group become cancel_requested.
    pauseOnWork2 = false;
    control = 'cancel_requested';
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    await baseStore.ensureIntent({
      key: rootKey,
      recordId: 'root-rec',
      acceptedAtMs: Date.now(),
      runId,
      blockId: '$root',
      blockKind: 'root',
      path: { blockId: '$root', scope: [] },
      attempt: 0,
      lifecycle: 'cancel_requested',
    });
    const groupRow = baseStore.list().find((row) => row.blockId === 'group');
    expect(groupRow).toBeDefined();
    await baseStore.commitFact({ key: groupRow!.key, lifecycle: 'cancel_requested' });

    const cancelled = await coordinator.run({
      runId,
      definition: workflow,
      authoredDefinition: workflow,
      inputs: {},
      materializedLeaves: materializeStepLeaves(workflow),
      frozenChildren: {},
      workDepth: 0,
      executionTarget,
      authorization,
      cancelCleanup: true,
    });

    expect(cancelled.state).toBe('cancelled');
    expect(executed).toEqual(['work-1', ...expectedCleanup, 'run-cleanup']);
    expect(baseStore.list().find((row) => row.blockId === groupCleanup.id)?.lifecycle).toBe('completed');
    expect(baseStore.list().some((row) => row.blockId === 'run-failure')).toBe(false);
  });

  it('keeps what an Action said about its refusal when no Continue reaches the Run, and runs the steps for the end', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const workflow = definition([step('work')], { alwaysAtEnd: [step('run-cleanup')] });
    const ran: string[] = [];
    const coordinator = createWorkflowCoordinator({ store, resolveWorkspace, cannotBeContinued: true,
      prepareStep: async ({ step: current }) => {
        if (current.id === 'work') throw createActionExecuteFailureError({ ok: false, errorCode: 'account_unavailable', error: 'Sign in to the account again.' });
        return {};
      },
      executeStep: async ({ step: current }) => {
        ran.push(current.id);
        return { kind: 'completed', result: current.id };
      },
    });
    await expect(coordinator.run({ runId: 'refused-action', definition: workflow, authoredDefinition: workflow, inputs: {},
      materializedLeaves: materializeStepLeaves(workflow), frozenChildren: {}, workDepth: 0, executionTarget, authorization }))
      .resolves.toMatchObject({ state: 'failed', reason: 'account_unavailable' });
    expect(store.list().find(row => row.blockId === 'work')).toMatchObject({ lifecycle: 'failed', reason: 'account_unavailable', reasonMessage: 'Sign in to the account again.' });
    expect(ran).toEqual(['run-cleanup']);
  });

  it('D-R1: Cancel before entering a Group runs root alwaysAtEnd but does NOT run unentered Group always', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executed: string[] = [];
    const workflow = definition(
      [
        step('first'),
        {
          kind: 'group',
          id: 'unentered-group',
          body: [step('inner')],
          always: [step('group-cleanup')],
        },
      ],
      {
        onRunFailure: [step('run-failure')],
        alwaysAtEnd: [step('run-cleanup')],
      },
    );
    const coordinator = createWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current }) => {
        executed.push(current.id);
        if (current.id === 'first') return { kind: 'cancelled', code: 'user_cancelled' };
        return { kind: 'completed', result: current.id };
      },
    });

    const outcome = await coordinator.run({
      runId: 'd-r1-unentered-group',
      definition: workflow,
      authoredDefinition: workflow,
      inputs: {},
      materializedLeaves: materializeStepLeaves(workflow),
      frozenChildren: {},
      workDepth: 0,
      executionTarget,
      authorization,
    });

    expect(outcome).toEqual({ state: 'cancelled', reason: 'user_cancelled', terminalCancellation: 'child_cancelled' });
    expect(executed).toEqual(['first', 'run-cleanup']);
  });

  it.each([
    { body: 'failed', finishIn: 'onRunFailure', code: 'source_unavailable' },
    { body: 'failed', finishIn: 'alwaysAtEnd', code: 'source_unavailable' },
    { body: 'cancelled', finishIn: 'alwaysAtEnd', code: 'user_cancelled' },
  ] as const)('preserves a $body check when $finishIn finishes quietly', async ({ body, finishIn, code }) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const finish = { kind: 'finish', id: 'quiet-handler', outcome: 'no_work' } as const;
    const workflow = definition([step('check')], {
      ...(finishIn === 'onRunFailure' ? { onRunFailure: [finish] } : {}),
      alwaysAtEnd: [step('cleanup'), ...(finishIn === 'alwaysAtEnd' ? [finish] : [])],
    });
    const coordinator = createTestWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current, beforeInputAdmission }) => {
        await beforeInputAdmission();
        return current.id === 'check' ? { kind: body, code } : { kind: 'completed', result: 'cleaned' };
      },
    });

    await expect(coordinator.run({
      runId: `quiet-handler-${body}-${finishIn}`,
      definition: workflow,
      inputs: {},
      executionTarget,
      authorization,
    })).resolves.toEqual({ state: body, reason: code, ...(body === 'cancelled' ? { terminalCancellation: 'child_cancelled' } : {}) });
    expect(store.list().find(row => row.blockId === 'cleanup')?.lifecycle).toBe('completed');
    expect(store.list().find(row => row.blockId === 'quiet-handler')?.lifecycle).toBe('completed');
  });

  it.each(['finish', 'fail'] as const)('settles an unchanged observation when cleanup can %s', async (cleanup) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const workflow: WorkflowDefinitionV1 = {
      ...definition([step('check')], {
        alwaysAtEnd: [step('cleanup'), { kind: 'finish', id: 'quiet-handler', outcome: 'no_work' }],
      }),
      inputs: [{ name: 'snapshot', valueType: 'string', required: true }],
      observationFingerprint: { kind: 'input', name: 'snapshot' },
    };
    const executed: string[] = [];
    const run = () => createTestWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current, beforeInputAdmission }) => {
        await beforeInputAdmission();
        executed.push(current.id);
        return cleanup === 'fail'
          ? { kind: 'failed', code: 'source_unavailable' }
          : { kind: 'completed', result: 'cleaned' };
      },
    }).run({
      runId: `unchanged-cleanup-${cleanup}`,
      definition: workflow,
      inputs: { snapshot: 'accepted-fingerprint' },
      reserveObservation: async fingerprint => fingerprint !== 'accepted-fingerprint',
      executionTarget,
      authorization,
    });

    if (cleanup === 'fail') {
      await expect(run()).resolves.toEqual({ state: 'failed', reason: 'source_unavailable' });
    } else {
      const unchanged = { state: 'skipped', reason: 'unchanged', skippedReason: 'unchanged' };
      await expect(run()).resolves.toMatchObject(unchanged);
      expect(store.list().find(row => row.blockId === 'quiet-handler')?.lifecycle).toBe('completed');
      await expect(run()).resolves.toMatchObject(unchanged);
    }
    expect(executed).toEqual(['cleanup']);
  });

  it('D1-R3: finish(no_work) inside Group runs Group always and root alwaysAtEnd, settles Group as skipped, and excludes onRunFailure', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executed: string[] = [];
    const workflow = definition(
      [
        {
          kind: 'group',
          id: 'group',
          body: [
            step('check'),
            {
              kind: 'finish',
              id: 'quiet-finish',
              outcome: 'no_work',
              summary: { kind: 'literal', value: 'All checks green' },
            },
            step('after-finish'),
          ],
          always: [step('group-cleanup')],
        },
        step('later'),
      ],
      {
        onRunFailure: [step('run-failure')],
        alwaysAtEnd: [step('run-cleanup')],
      },
    );
    const coordinator = createWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current }) => {
        executed.push(current.id);
        return { kind: 'completed', result: current.id };
      },
    });

    const outcome = await coordinator.run({
      runId: 'd1-r3-group-finish-no-work',
      definition: workflow,
      authoredDefinition: workflow,
      inputs: {},
      materializedLeaves: materializeStepLeaves(workflow),
      frozenChildren: {},
      workDepth: 0,
      executionTarget,
      authorization,
    });

    expect(outcome).toEqual({
      state: 'skipped',
      reason: 'no_work',
      skippedReason: 'no_work',
      skippedSummary: 'All checks green',
    });
    expect(executed).toEqual(['check', 'group-cleanup', 'run-cleanup']);
    expect(store.list().find((row) => row.blockId === 'group')).toMatchObject({
      lifecycle: 'skipped',
      reason: 'no_work',
      reasonMessage: 'All checks green',
    });
    expect(store.list().some((row) => row.blockId === 'run-failure')).toBe(false);
    expect(store.list().some((row) => row.blockId === 'after-finish')).toBe(false);
    expect(store.list().some((row) => row.blockId === 'later')).toBe(false);
  });

  it('D1-R3: finish(no_work) keeps skipped outcome beside cleanup failure and replays root alwaysAtEnd without re-running Group or later blocks', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const executed: string[] = [];
    let crashRootCleanup = true;
    const workflow: WorkflowDefinitionV1 = { ...definition(
      [
        {
          kind: 'group',
          id: 'group',
          body: [
            {
              kind: 'finish',
              id: 'quiet-finish',
              outcome: 'no_work',
              summary: { kind: 'literal', value: 'Nothing changed' },
            },
          ],
          always: [step('group-cleanup')],
        },
        step('later'),
      ],
      {
        alwaysAtEnd: [step('run-cleanup')],
      },
    ), observationFingerprint: { kind: 'literal', value: 'evidence' } };
    const coordinator = createWorkflowCoordinator({
      store,
      resolveWorkspace,
      executeStep: async ({ step: current }) => {
        if (current.id === 'run-cleanup' && crashRootCleanup) {
          crashRootCleanup = false;
          throw new WorkflowRuntimeInterruption();
        }
        executed.push(current.id);
        if (current.id === 'group-cleanup') {
          return { kind: 'failed', code: 'cleanup_boom' };
        }
        return { kind: 'completed', result: current.id };
      },
    });

    await expect(
      coordinator.run({
        runId: 'd1-r3-finish-cleanup-failure-replay',
        definition: workflow,
        authoredDefinition: workflow,
        inputs: {},
        materializedLeaves: materializeStepLeaves(workflow),
        frozenChildren: {},
        workDepth: 0,
        executionTarget,
        authorization,
        reserveObservation: async () => true,
      }),
    ).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);

    const replayed = await coordinator.run({
      runId: 'd1-r3-finish-cleanup-failure-replay',
      definition: workflow,
      authoredDefinition: workflow,
      inputs: {},
      materializedLeaves: materializeStepLeaves(workflow),
      frozenChildren: {},
      workDepth: 0,
      executionTarget,
      authorization,
      reserveObservation: async () => true,
    });

    expect(replayed).toEqual({
      state: 'skipped',
      reason: 'no_work',
      skippedReason: 'no_work',
      skippedSummary: 'Nothing changed',
    });
    expect(executed).toEqual(['group-cleanup', 'run-cleanup']);
    expect(store.list().find((row) => row.blockId === 'group-cleanup')).toMatchObject({
      lifecycle: 'failed',
      reason: 'cleanup_boom',
    });
    expect(store.list().find((row) => row.blockId === 'group')?.lifecycle).toBe('skipped');
    expect(store.list().some((row) => row.blockId === 'later')).toBe(false);
  });

  it('D1-R4: maps skipped coordinator results to terminal skipped root lifecycle, settled custody, and cleanly settled worker state', () => {
    expect(projectWorkflowRootSettlementLifecycle('skipped', 'running')).toBe('skipped');
    expect(projectWorkflowTerminalCustodySettlement('skipped')).toBe('settled');
    expect(isCleanlySettledWorkflowCoordinationResult({ state: 'skipped', reason: 'no_work', skippedReason: 'no_work' })).toBe(true);
  });
});
