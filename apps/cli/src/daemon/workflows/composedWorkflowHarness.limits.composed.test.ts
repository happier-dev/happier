import './composedWorkflowHarnessCases.composed.testkit';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON, WorkflowRuntimeInterruption } from './coordinator';
import { accountId, currentness, leafLabel, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionInputBoundary, sessionReadiness, step, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';
import { createWorkflowRunRecoveryReader } from './recovery';
import { describe, expect, it } from 'vitest';
import { type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';


describe('composed durable rows carry no fabricated defaults', () => {
  it('admits omitted-concurrency siblings together and persists no capacity wait or observation deadline', async () => {
    const runId = '66666666-6666-4666-8666-666666666666';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'collect_outcomes',
        branches: [
          { id: 'left', blocks: [step('left-1')] },
          { id: 'right', blocks: [step('right-1')] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    // Neither sibling may settle before both are admitted. A fabricated
    // concurrency fallback of one would deadlock this gate rather than merely
    // reordering work.
    let admitted = 0;
    let releaseBoth!: () => void;
    const bothAdmitted = new Promise<void>((resolve) => { releaseBoth = resolve; });
    const sessionInput = sessionInputBoundary({}, {
      onObserve: async () => {
        admitted += 1;
        if (admitted >= 2) releaseBoth();
        await bothAdmitted;
      },
    });
    const lifecycles: string[] = [];
    const storage = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        if (typeof operation.lifecycle === 'string') lifecycles.push(operation.lifecycle);
        return await kit.execute(operation, options);
      },
    };
    await expect(workflowDaemonProcess({ storage, sessionInput, directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });
    expect(admitted).toBe(2);
    expect(lifecycles).not.toContain('waiting_for_capacity');
    for (const row of kit.rows()) {
      expect(openRowProgress(kit, row.index).observationDeadline).toBeUndefined();
    }
  }, 20_000);

  it('queues only an authored container limit and persists one absolute deadline only for an authored timeout', async () => {
    const runId = '77777777-7777-4777-8777-777777777777';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [{
        kind: 'parallel',
        id: 'fan',
        failurePolicy: 'collect_outcomes',
        maxConcurrent: 1,
        branches: [
          { id: 'first', blocks: [step('untimed')] },
          { id: 'second', blocks: [step('timed', { timeoutMs: 60_000 })] },
        ],
      }],
    };
    const kit = createWorkflowRunStorageTestkit({
      runId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
    });
    const lifecycles: string[] = [];
    const storage = {
      execute: async (operation: WorkflowRunStorageTestkitOperation, options?: Readonly<{ signal?: AbortSignal }>) => {
        const response = await kit.execute(operation, options);
        if (operation.operation === 'invocations.admit' && Array.isArray(operation.invocations)) {
          for (const row of operation.invocations) {
            if (typeof row?.lifecycle === 'string') lifecycles.push(row.lifecycle);
          }
        }
        return response;
      },
    };
    await expect(workflowDaemonProcess({ storage, sessionInput: sessionInputBoundary(), directory })({
      runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedEnvelope: kit.acceptedEnvelope()!,
    } as never)).resolves.toMatchObject({ state: 'succeeded' });
    expect(lifecycles).toContain('waiting_for_capacity');
    expect(openRowProgress(kit, rowFor(kit, 'untimed')!).observationDeadline).toBeUndefined();
    expect(openRowProgress(kit, rowFor(kit, 'timed')!).observationDeadline).toMatchObject({ kind: 'at' });
  });
});

describe('composed practical large Run without invented limits', () => {
  it.each(['authored_blocks', 'loop_items'] as const)('executes 500 ordered Session inputs through the production Run owner (%s)', async shape => {
    const runId = '99999999-9999-4999-8999-999999999999';
    const directory = await projectDirectory();
    // 50 practical file names repeated 10 times preserve order and
    // duplicates. This fixture proves no item/invocation quota rejects a
    // valid large Run; it does not add a product limit or timeout.
    const files = Array.from({ length: 500 }, (_, index) => `src/file-${index % 50}.ts`);
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: shape === 'authored_blocks' ? files.map((file, index) => step(`process-${index}`, {
        document: { text: file, references: [], attachments: [] },
      })) : [{
        kind: 'loop',
        id: 'files',
        repetition: {
          kind: 'items',
          items: { kind: 'literal', value: files },
          execution: 'sequential',
          failurePolicy: 'collect_outcomes',
        },
        body: [step('process', { input: [{ kind: 'item', field: 'value' }] })],
      }],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const sessionInput = sessionInputBoundary();
    const coordinate = workflowDaemonProcess({ storage: kit, sessionInput, directory });
    await expect(coordinate({ protocol: 'v3', automationId: null, runId, attempt: 0, expectedRevision: 0,
      accountCurrentness: currentness, acceptedSnapshotEnvelope: acceptedEnvelope } as never))
      .resolves.toMatchObject({ state: 'succeeded' });
    // Count the actual Session transport boundary, not the internal step dispatcher.
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(files.length);
    expect(sessionInput.observe).toHaveBeenCalledTimes(files.length);
    expect(sessionInput.cancel).not.toHaveBeenCalled();
    const sent = sessionInput.enqueue.mock.calls.map(([request]) => request.text);
    if (shape === 'authored_blocks') expect(sent.map(leafLabel)).toEqual(files);
    else for (const [index, text] of sent.entries()) expect(text).toContain(files[index]);
    const processed = kit.rows().map(row => openRowProgress(kit, row.index))
      .filter(progress => progress.blockKind === 'step');
    expect(processed).toHaveLength(500);
    expect(processed.map(progress => progress.result)).toEqual(shape === 'authored_blocks' ? files : files.map(() => 'process'));
    // Reconstructing the settled Run must not replay any admitted block effect.
    await expect(workflowDaemonProcess({ storage: kit, sessionInput, directory })({
      protocol: 'v3', automationId: null, runId, attempt: 0, expectedRevision: kit.run().revision,
      accountCurrentness: currentness, acceptedSnapshotEnvelope: acceptedEnvelope } as never))
      .resolves.toMatchObject({ state: 'succeeded' });
    expect(sessionInput.enqueue).toHaveBeenCalledTimes(files.length);
  }, 120_000);
});


function recoverStoppedRun(kit: ReturnType<typeof createWorkflowRunStorageTestkit>, trigger: 'control' | 'reconnect') {
  const reconcileInvocation = createWorkflowInvocationRecoveryObserver({
    credentials: { token: 'token', encryption: null },
    machineId,
    actionExecutor: { execute: async () => { throw new Error('unexpected_native_action'); } },
    nativeActionOperations: {
      findStartup: async () => ({ kind: 'absent' }),
      findSession: async () => null,
      get: async () => { throw new Error('unexpected_native_operation'); },
      wait: async () => { throw new Error('unexpected_native_wait'); },
      cancel: async () => { throw new Error('unexpected_native_cancel'); },
    },
  });
  return createWorkflowRunRecoveryReader({
    accountId, machineId, reconcileInvocation,
    storage: { execute: async (operation, options) => operation.operation === 'recovery.list'
      ? { candidates: [{ run: kit.run(), parentAttempt: 0 }] }
      : kit.execute(operation, options) },
    resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
  })(trigger);
}

describe('admitted Run places', () => {
  it('records admission before an uncapped fresh Session starts', async () => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('fresh', { execution: { conversation: { kind: 'fresh' } } })],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const daemon = new AbortController();
    const interruption = new WorkflowRuntimeInterruption();
    const reachedStartup = Promise.withResolvers<string>();
    const run = workflowDaemonProcess({
      directory, storage: kit,
      sessionStartup: async () => {
        reachedStartup.resolve(rowFor(kit, 'fresh')!.lifecycle);
        daemon.abort(interruption);
        throw interruption;
      },
    })({ runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness,
      acceptedEnvelope, signal: daemon.signal });
    await expect(run).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    expect(await Promise.race([reachedStartup.promise, run.catch(() => 'did not reach Session startup')])).toBe('admitting');
  });

  it.each([
    { interruptAt: 'admitting', next: 'resume', expected: 'completed' },
    { interruptAt: 'admitting', next: 'stop', expected: 'outcome_uncertain' },
    { interruptAt: 'pending', next: 'stop', expected: 'cancelled' },
  ] as const)('handles an inputless fresh Session interrupted at $interruptAt ($next)', async ({
    interruptAt, next, expected,
  }) => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('fresh', { inputMode: 'none', document: { text: '', references: [], attachments: [] },
        execution: { conversation: { kind: 'fresh' } } })],
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, admitWorkPlaces: 1 });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const interrupted = new AbortController();
    const launches: unknown[] = [];
    sessionReadiness.start = request => {
      launches.push(request);
      return { type: 'success', sessionId: 'capacity-inputless', sessionCreationOutcome: {
        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
      } };
    };
    const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation, options?: { signal?: AbortSignal }) => {
      const result = await kit.execute(operation, options);
      if (operation.operation === (interruptAt === 'pending' ? 'invocations.admit' : 'invocations.fact')
        && rowFor(kit, 'fresh')?.lifecycle === interruptAt) {
        const interruption = new WorkflowRuntimeInterruption();
        interrupted.abort(interruption);
        throw interruption;
      }
      return result;
    } };
    const claim = { runId, attempt: 0, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope };
    await expect(workflowDaemonProcess({ directory, storage })({ ...claim, signal: interrupted.signal }))
      .rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
    const reserved = rowFor(kit, 'fresh')!;
    expect(reserved.lifecycle).toBe(interruptAt);
    expect(openRowProgress(kit, reserved).execution).toBeUndefined();
    expect(launches).toHaveLength(0);

    if (next === 'stop') {
      await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
        .resolves.toMatchObject({ intent: 'cancel_requested' });
      expect(rowFor(kit, 'fresh')?.lifecycle).toBe('cancel_requested');
      await recoverStoppedRun(kit, 'reconnect');
      expect(rowFor(kit, 'fresh')).toMatchObject({ id: reserved.id, lifecycle: expected });
      expect(launches).toHaveLength(0);
      return;
    }

    await kit.execute({ operation: 'transition', runId, parentAttempt: 1, accountCurrentness: currentness,
      expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
    const sessionInput = sessionInputBoundary();
    await expect(workflowDaemonProcess({ directory, storage: kit, sessionInput })({
      ...claim, attempt: 1, expectedRevision: kit.run().revision,
    })).resolves.toMatchObject({ state: 'succeeded' });
    expect(launches).toHaveLength(1);
    expect(sessionInput.enqueue).not.toHaveBeenCalled();
    expect(rowFor(kit, 'fresh')).toMatchObject({ id: reserved.id, lifecycle: expected });
  });

  it.each(['release', 'restart', 'stop', 'stop while offline', 'pause', 'existing', 'worktree'] as const)(
    'holds two of four Agent steps at capacity (%s)', async mode => {
      const runId = randomUUID();
      const directory = await projectDirectory();
      const git = (args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
      let baseRef: string | undefined;
      if (mode === 'worktree') {
        git(['init', '--initial-branch=main']);
        git(['-c', 'user.name=Workflow Test', '-c', 'user.email=workflow@example.test',
          'commit', '--allow-empty', '-m', 'Initial version']);
        baseRef = git(['rev-parse', 'HEAD']).trim();
      }
      const labels = ['first', 'second', 'third', 'fourth'];
      const definition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: retainedConversationDefaults(),
        blocks: [{
          kind: 'parallel', id: 'group', failurePolicy: 'collect_outcomes',
          branches: labels.map(label => ({ id: `branch-${label}`, blocks: [step(label,
            mode === 'existing' ? {} : { execution: { conversation: { kind: 'fresh' },
              ...(baseRef ? { workspace: { kind: 'new_worktree', source: { kind: 'original' }, baseRef } } : {}),
            } })] })),
        }],
      };
      const acceptedEnvelope = await sealDirectAccepted({ runId, directory, definition, admitWorkPlaces: 2 });
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
      const launches: string[] = [];
      const thirdLaunch = Promise.withResolvers<void>();
      sessionReadiness.start = () => {
        const sessionId = `capacity-child-${launches.length + 1}`;
        launches.push(sessionId);
        if (launches.length === 3) thirdLaunch.resolve();
        return { type: 'success', sessionId, sessionCreationOutcome: {
          disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
        } };
      };
      const waitingOrder: string[] = [];
      const bothWaiting = Promise.withResolvers<void>();
      const storage = { execute: async (operation: WorkflowRunStorageTestkitOperation, options?: { signal?: AbortSignal }) => {
        const reply = await kit.execute(operation, options);
        if (operation.operation === 'invocations.fact' && operation.lifecycle === 'waiting_for_capacity') {
          const label = labels.find(candidate => rowFor(kit, candidate)?.id === operation.invocationId);
          if (label && !waitingOrder.includes(label)) waitingOrder.push(label);
          if (waitingOrder.length === 2) bothWaiting.resolve();
        }
        return reply;
      } };
      const turns: string[] = [];
      const observed: string[] = [];
      let reopened = false;
      const twoActive = Promise.withResolvers<void>();
      const thirdActive = Promise.withResolvers<void>();
      const fourthActive = Promise.withResolvers<void>();
      const twoReopened = Promise.withResolvers<void>();
      const releases = new Map(labels.map(label => [label, Promise.withResolvers<void>()]));
      const sessionInput = sessionInputBoundary({}, { onObserve: async (label, signal) => {
        if (reopened) {
          observed.push(label);
          if (observed.length === 2) twoReopened.resolve();
        }
        if (turns.length === 2) twoActive.resolve();
        if (turns.length === 3) thirdActive.resolve();
        if (turns.length === 4) fourthActive.resolve();
        const release = releases.get(label)!;
        if (!signal) return await release.promise;
        const abort = Promise.withResolvers<void>();
        const stop = () => abort.resolve();
        signal.addEventListener('abort', stop, { once: true });
        try {
          if (!signal.aborted) await Promise.race([release.promise, abort.promise]);
        } finally {
          signal.removeEventListener('abort', stop);
        }
      } });
      const observe = sessionInput.observe.getMockImplementation()!;
      sessionInput.observe.mockImplementation(async request => {
        const result = await observe(request);
        return request.signal?.reason instanceof WorkflowRuntimeInterruption ? { ok: false, code: 'cancelled' } : result;
      });
      const enqueue = sessionInput.enqueue.getMockImplementation()!;
      sessionInput.enqueue.mockImplementation(async request => {
        const result = await enqueue(request);
        turns.push(result.localId);
        return result;
      });
      const coordinates = (signal: AbortSignal, attempt = 0) => workflowDaemonProcess({
        directory, storage, sessionInput,
      })({ runId, attempt, expectedRevision: kit.run().revision, accountCurrentness: currentness, acceptedEnvelope, signal });
      const firstDaemon = new AbortController();
      const secondDaemon = new AbortController();
      let running = coordinates(firstDaemon.signal);
      // Surface a terminal failure before the expected waiting or turn event.
      const whileRunning = async (event: Promise<void>) => {
        await Promise.race([event, running.then(result => { throw new Error(JSON.stringify(result)); })]);
      };
      try {
        await whileRunning(twoActive.promise);
        await whileRunning(Promise.race([bothWaiting.promise, thirdLaunch.promise]));
        expect(launches).toHaveLength(mode === 'existing' ? 0 : 2);
        for (const label of waitingOrder) {
          const row = rowFor(kit, label)!;
          expect(row.lifecycle).toBe('waiting_for_capacity');
          expect(openRowProgress(kit, row).execution).toBeUndefined();
        }
        if (mode === 'worktree') {
          // The source checkout and the two working branches have worktrees.
          expect(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(3);
        }
        if (mode === 'stop' || mode === 'stop while offline') {
          if (mode === 'stop while offline') {
            firstDaemon.abort(new WorkflowRuntimeInterruption());
            await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
          }
          await expect(kit.execute({ operation: 'cancel', runId, expectedRevision: kit.run().revision }))
            .resolves.toMatchObject({ intent: 'cancel_requested' });
          expect(waitingOrder.map(label => rowFor(kit, label)?.lifecycle)).toEqual([
            'cancel_requested', 'cancel_requested',
          ]);
          if (mode === 'stop') {
            firstDaemon.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
            await expect(running).resolves.toMatchObject({ state: 'cancelled' });
          }
          await recoverStoppedRun(kit, mode === 'stop' ? 'control' : 'reconnect');
          expect(waitingOrder.map(label => rowFor(kit, label)?.lifecycle)).toEqual(['cancelled', 'cancelled']);
          expect(turns).toHaveLength(2);
          expect(launches).toHaveLength(2);
          return;
        }
        if (mode === 'pause') {
          kit.requestControl('pause_requested');
          for (const label of turns) releases.get(label)!.resolve();
          await expect(running).resolves.toMatchObject({ state: 'paused' });
          expect(turns).toHaveLength(2);
          expect(launches).toHaveLength(2);
          return;
        }
        if (mode === 'restart') {
          firstDaemon.abort(new WorkflowRuntimeInterruption());
          await expect(running).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
          const beforeRestart = labels.map(label => {
            const row = rowFor(kit, label)!;
            return { label, lifecycle: row.lifecycle, execution: openRowProgress(kit, row).execution?.kind };
          });
          expect(beforeRestart.filter(row => row.execution === 'session').map(row => row.lifecycle)).toEqual([
            'running', 'running',
          ]);
          await kit.execute({ operation: 'transition', runId, parentAttempt: 1, accountCurrentness: currentness,
            expectedRevision: kit.run().revision, state: 'claimed', checkpointEnvelope: kit.checkpointEnvelope()! });
          reopened = true;
          running = coordinates(secondDaemon.signal, 1);
          await whileRunning(twoReopened.promise);
          expect(launches, JSON.stringify({ beforeRestart, turns, observed })).toHaveLength(2);
          expect(observed.slice().sort()).toEqual(turns.slice().sort());
          expect(waitingOrder.map(label => rowFor(kit, label)?.lifecycle)).toEqual([
            'waiting_for_capacity', 'waiting_for_capacity',
          ]);
        }
        releases.get(turns[0]!)!.resolve();
        await whileRunning(thirdActive.promise);
        expect(turns[2]).toBe(waitingOrder[0]);
        if (mode !== 'existing') expect(launches).toHaveLength(3);
        releases.get(turns[1]!)!.resolve();
        await whileRunning(fourthActive.promise);
        expect(turns.slice(2)).toEqual(waitingOrder);
        expect(new Set(turns).size).toBe(4);
        expect(launches).toHaveLength(mode === 'existing' ? 0 : 4);
        for (const label of labels) releases.get(label)!.resolve();
        await expect(running).resolves.toMatchObject({ state: 'succeeded' });
      } finally {
        firstDaemon.abort(new WorkflowRuntimeInterruption());
        secondDaemon.abort(new WorkflowRuntimeInterruption());
        for (const release of releases.values()) release.resolve();
        await running.catch(() => undefined);
      }
    },
  );
});
