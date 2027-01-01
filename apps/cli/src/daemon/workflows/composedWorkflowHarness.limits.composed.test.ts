import './composedWorkflowHarnessCases.composed.testkit';
import { currentness, leafLabel, machineId, openRowProgress, projectDirectory, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionInputBoundary, step, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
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
        if (operation.operation === 'invocations.admit') {
          lifecycles.push(...operation.invocations.flatMap(row => row.lifecycle ? [row.lifecycle] : []));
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
