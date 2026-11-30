import { describe, expect, it } from 'vitest';
import {
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
  materializeWorkflowAcceptedSnapshotV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowRunStorageOperation,
} from '@happier-dev/protocol';
import { workflowInvocationKey } from './coordinator';
import { DurableWorkflowCoordinatorStore } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const accountId = 'account-w3b02a';
const machineId = 'machine-w3b02a';
const encryption = {
  witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
  runCrypto: { mode: 'plain' as const },
};

function sealProgress(params: Readonly<{
  runId: string;
  recordId: string;
  sequence: string;
  parentRecordId: string | null;
  memberOrdinal: string;
  attempt: string;
  progress: unknown;
}>): string {
  return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain',
    binding: {
      v: 1,
      purpose: 'invocation_progress',
      accountId,
      runId: params.runId,
      recordId: params.recordId,
      sequence: params.sequence,
      parentRecordId: params.parentRecordId,
      memberOrdinal: params.memberOrdinal,
      attempt: params.attempt,
    },
    progress: WorkflowProgressEnvelopeV1Schema.parse(params.progress),
  }));
}

async function seedWorkflowStore(params: Readonly<{
  runId: string;
  stepCount: number;
  withChildren?: boolean;
  childLifecycle?: 'pending' | 'running' | 'completed';
  destinations?: [];
}>) {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: [],
    defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
    },
    blocks: Array.from({ length: params.stepCount }, (_, idx) => ({
      kind: 'step',
      id: `step-${idx}`,
      document: { text: `Step ${idx}`, references: [], attachments: [] },
    })),
  });
  const materialized = await materializeWorkflowAcceptedSnapshotV1({
    definition,
    context: {
      source: { kind: 'inline' },
      inputs: {},
      machineId,
      executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' },
      authorization: { principal: { kind: 'host' } },
    },
    admission: { kind: 'user' },
    effects: { resolveTargetAvailability: async () => true },
  });
  if (!materialized.ok) throw new Error(materialized.error.code);

  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: params.runId },
    acceptedSnapshot: materialized.snapshot,
  }));
  const storage = createWorkflowRunStorageTestkit({
    runId: params.runId,
    machineId,
    origin: { kind: 'direct' },
    acceptedEnvelope,
    state: 'running',
  });
  const rootId = 'root-w3b02a';
  const childCount = params.withChildren ? params.stepCount : 0;
  const checkpoint = {
    kind: 'happier.workflow-checkpoint.v1' as const,
    rootRecordId: rootId,
    nextSequence: String(childCount + 1),
    frontier: { nextBlockOrdinal: 0, paused: false },
  };
  const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId: params.runId },
    checkpoint,
  }));
  await storage.execute({
    operation: 'initialize',
    runId: params.runId,
    expectedRevision: 0,
    checkpointEnvelope,
    rootInvocation: {
      id: rootId,
      contentEnvelope: sealProgress({
        runId: params.runId,
        recordId: rootId,
        sequence: '0',
        parentRecordId: null,
        memberOrdinal: '0',
        attempt: '0',
        progress: {
          kind: 'happier.workflow-progress.v1',
          blockKind: 'root',
          attempt: '0',
          invocationPath: { blockId: '$root', scope: [] },
          logicalInvocationRecordId: rootId,
          stepProgress: {
            completed: 0,
            skipped: 0,
            total: definition.blocks.length,
            ...(params.destinations ? { destinations: params.destinations } : {}),
          },
        },
      }),
    },
    rootLifecycle: 'running',
  });

  if (childCount > 0) {
    await storage.execute({
      operation: 'invocations.admit',
      runId: params.runId,
      parentAttempt: 0,
      accountCurrentness: encryption.witness,
      expectedRevision: storage.run().revision,
      checkpointEnvelope,
      invocations: Array.from({ length: childCount }, (_, idx) => {
        const recordId = `child-${idx}`;
        return {
          id: recordId,
          sequence: String(idx + 1),
          parentRecordId: rootId,
          memberOrdinal: String(idx),
          contentEnvelope: sealProgress({
            runId: params.runId,
            recordId,
            sequence: String(idx + 1),
            parentRecordId: rootId,
            memberOrdinal: String(idx),
            attempt: '0',
            progress: {
              kind: 'happier.workflow-progress.v1',
              blockKind: 'step',
              attempt: '0',
              invocationPath: { blockId: `step-${idx}`, scope: [] },
              logicalInvocationRecordId: recordId,
            },
          }),
        };
      }),
    });
    if (params.childLifecycle && params.childLifecycle !== 'pending') {
      for (let idx = 0; idx < childCount; idx += 1) {
        const recordId = `child-${idx}`;
        const row = storage.rowById(recordId)!;
        await storage.execute({
          operation: 'invocations.fact',
          runId: params.runId,
          parentAttempt: 0,
          accountCurrentness: encryption.witness,
          invocationId: recordId,
          invocationAttempt: '0',
          expectedLifecycle: row.index.lifecycle,
          expectedContentRevision: row.index.contentRevision,
          lifecycle: params.childLifecycle,
          contentEnvelope: row.contentEnvelope,
        });
      }
    }
  }

  return { storage, rootId, checkpoint, definition };
}

describe('W3B-02a: DurableWorkflowCoordinatorStore invocations.fact & cold projection cost contracts', () => {
  it('committing a fact on root with empty destinations[] performs zero invocations.list / extra invocations.fact RTTs', async () => {
    const runId = '00000000-0000-4000-8000-00000000b203';
    const { storage, rootId, checkpoint, definition } = await seedWorkflowStore({
      runId,
      stepCount: 2,
      withChildren: true,
      childLifecycle: 'running',
      destinations: [],
    });

    const store = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId,
      parentAttempt: 0,
      rootRecordId: rootId,
      checkpoint,
      encryption,
      storage,
      revision: storage.run().revision,
      authoredDefinition: definition,
      definition,
      destinations: [],
    });

    const callsBefore = storage.calls.length;
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    await store.commitFact({ key: rootKey, lifecycle: 'running', reason: 'machine_start_capacity_wait' });
    const callsDuring = storage.calls.slice(callsBefore);

    expect(callsDuring.map(c => c.operation)).toEqual(['invocations.fact']);
  });

  it('cold projectStepProgress batches omitted child progress envelopes via invocations.list instead of N serial invocations.get RPCs', async () => {
    const runId = '00000000-0000-4000-8000-00000000b204';
    const { storage, rootId, checkpoint, definition } = await seedWorkflowStore({
      runId,
      stepCount: 8,
      withChildren: true,
      childLifecycle: 'completed',
    });

    const operations: WorkflowRunStorageOperation[] = [];
    let omitInitialPageEnvelopes = true;
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId,
      parentAttempt: 0,
      rootRecordId: rootId,
      checkpoint,
      encryption,
      revision: storage.run().revision,
      authoredDefinition: definition,
      definition,
      storage: {
        execute: async (op, options) => {
          operations.push(op);
          const result = await storage.execute(op, options);
          if (
            omitInitialPageEnvelopes
            && op.operation === 'invocations.list'
            && 'parentRecordId' in op
            && result
            && typeof result === 'object'
            && 'progressEnvelopesByInvocationId' in result
          ) {
            // Simulate response byte cap omitting progress envelopes for children on initial parent page.
            omitInitialPageEnvelopes = false;
            return { ...result, progressEnvelopesByInvocationId: {} };
          }
          return result;
        },
      },
    });

    operations.length = 0;
    await store.refreshStepProgress();

    const getCalls = operations.filter(op => op.operation === 'invocations.get');
    const batchedListCalls = operations.filter(op => op.operation === 'invocations.list' && 'invocationIds' in op);
    expect(getCalls).toHaveLength(0);
    expect(batchedListCalls).toHaveLength(1);
    expect(operations.filter(op => op.operation === 'invocations.fact')).toHaveLength(1);
  });

  it('coalesces concurrent step completions into minimal root invocations.fact updates', async () => {
    const runId = '00000000-0000-4000-8000-00000000b205';
    const { storage, rootId, checkpoint, definition } = await seedWorkflowStore({
      runId,
      stepCount: 4,
      withChildren: true,
      childLifecycle: 'running',
      destinations: [],
    });

    const store = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId,
      parentAttempt: 0,
      rootRecordId: rootId,
      checkpoint,
      encryption,
      storage,
      revision: storage.run().revision,
      authoredDefinition: definition,
      definition,
      destinations: [],
    });

    await store.refreshStepProgress();
    const callsBefore = storage.calls.length;

    await Promise.all([0, 1, 2, 3].map((idx) =>
      store.commitFact({
        key: workflowInvocationKey({ runId, blockId: `step-${idx}`, scope: [], attempt: 0 }),
        lifecycle: 'completed',
      }),
    ));

    const callsDuring = storage.calls.slice(callsBefore);
    const rootFactCalls = callsDuring.filter(
      (op): op is Extract<WorkflowRunStorageOperation, { operation: 'invocations.fact' }> =>
        op.operation === 'invocations.fact' && op.invocationId === rootId,
    );
    expect(rootFactCalls.length).toBeLessThanOrEqual(2);
  });

  it('seeds loopProgress on running loop admit and skips refreshLoopProgress / refreshStepProgress on non-completed or no-op updates', async () => {
    const runId = '00000000-0000-4000-8000-00000000b206';
    const rootId = 'root-w403';
    const loopId = 'loop-w403';
    const itemId = 'item-0-w403';
    const stepId = 'item-step-0-w403';
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        conversation: { kind: 'existing_session', sessionId: 'session-1', machineId },
      },
      blocks: [{
        kind: 'loop',
        id: 'batch',
        repetition: {
          kind: 'items',
          items: { kind: 'literal', value: ['a', 'b', 'c'] },
          execution: 'sequential',
          failurePolicy: 'collect_outcomes',
        },
        body: [{
          kind: 'step',
          id: 'item-step',
          document: { text: 'Work item', references: [], attachments: [] },
        }],
      }],
    });
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'inline' },
        inputs: {},
        machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: materialized.snapshot,
    }));
    const storage = createWorkflowRunStorageTestkit({
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
      state: 'running',
    });
    const checkpoint = {
      kind: 'happier.workflow-checkpoint.v1' as const,
      rootRecordId: rootId,
      nextSequence: '1',
      frontier: { nextBlockOrdinal: 0, paused: false },
    };
    const rootProgress: import('@happier-dev/protocol').WorkflowProgressEnvelopeV1 = {
      kind: 'happier.workflow-progress.v1',
      blockKind: 'root',
      attempt: '0',
      invocationPath: { blockId: '$root', scope: [] },
      logicalInvocationRecordId: rootId,
      stepProgress: { completed: 0, skipped: 0, total: 1, destinations: [] },
    };
    const init = await storage.execute({
      operation: 'initialize',
      runId,
      expectedRevision: 0,
      checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        checkpoint,
      })),
      rootInvocation: {
        id: rootId,
        contentEnvelope: sealProgress({
          runId,
          recordId: rootId,
          sequence: '0',
          parentRecordId: null,
          memberOrdinal: '0',
          attempt: '0',
          progress: rootProgress,
        }),
      },
      rootLifecycle: 'running',
    }) as Readonly<{ run: { revision: number }; rootInvocation: { index: unknown } }>;

    const store = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId,
      parentAttempt: 0,
      rootRecordId: rootId,
      checkpoint,
      encryption,
      storage,
      revision: storage.run().revision,
      authoredDefinition: definition,
      definition,
      destinations: [],
      createdRoot: { index: init.rootInvocation.index, progress: rootProgress, parentRevision: init.run.revision },
    });

    const loopKey = workflowInvocationKey({ runId, blockId: 'batch', scope: [], attempt: 0 });
    const admitStart = storage.calls.length;
    await store.ensureIntent({
      key: loopKey,
      recordId: loopId,
      runId,
      blockId: 'batch',
      blockKind: 'loop',
      path: { blockId: 'batch', scope: [] },
      memberOrdinal: '0',
      attempt: 0,
      acceptedAtMs: 0,
      lifecycle: 'running',
      container: {
        kind: 'loop',
        mode: 'items',
        source: { kind: 'definition', reference: { kind: 'literal', value: ['a', 'b', 'c'] } },
        itemCount: '3',
        nextMemberIndex: '0',
        nextBodyBlockOrdinal: '0',
      },
    });
    // Loop admission seeds loopProgress: { completed: 0, total: 3 } directly in invocations.admit,
    // avoiding an immediate follow-up invocations.fact for loopProgress.
    const admitCalls = storage.calls.slice(admitStart);
    expect(admitCalls.filter(c => c.operation === 'invocations.fact' && c.invocationId === loopId)).toEqual([]);

    const itemScope = [{ kind: 'iteration' as const, blockId: 'batch', index: 0 }];
    const itemKey = workflowInvocationKey({ runId, blockId: 'batch', scope: itemScope, attempt: 0 });
    await store.ensureIntent({
      key: itemKey,
      recordId: itemId,
      parentKey: loopKey,
      runId,
      blockId: 'batch',
      blockKind: 'loop',
      path: { blockId: 'batch', scope: itemScope },
      memberOrdinal: '0',
      attempt: 0,
      acceptedAtMs: 0,
      lifecycle: 'running',
      frame: { ownerBlockId: 'batch', source: { kind: 'item', index: '0' } },
      container: { kind: 'body', nextBlockOrdinal: '0' },
    });

    // Advancing admission frontier (nextMemberIndex) without completion must not trigger extra
    // refreshLoopProgress or refreshStepProgress invocations.fact calls.
    const beforeFrontier = storage.calls.length;
    await store.commitFact({
      key: loopKey,
      lifecycle: 'running',
      container: {
        kind: 'loop',
        mode: 'items',
        source: { kind: 'definition', reference: { kind: 'literal', value: ['a', 'b', 'c'] } },
        itemCount: '3',
        nextMemberIndex: '1',
        nextBodyBlockOrdinal: '0',
      },
    });
    expect(storage.calls.slice(beforeFrontier).filter(c => c.operation === 'invocations.fact')).toHaveLength(1);

    const stepKey = workflowInvocationKey({ runId, blockId: 'item-step', scope: itemScope, attempt: 0 });
    await store.ensureIntent({
      key: stepKey,
      recordId: stepId,
      parentKey: itemKey,
      runId,
      blockId: 'item-step',
      blockKind: 'step',
      path: { blockId: 'item-step', scope: itemScope },
      memberOrdinal: '0',
      attempt: 0,
      acceptedAtMs: 0,
      lifecycle: 'pending',
    });
    const beforeStepRunning = storage.calls.length;
    await store.commitFact({ key: stepKey, lifecycle: 'running' });
    // No-op commitFact right after running must skip all follow-up progress checks cleanly.
    await store.commitFact({ key: stepKey, lifecycle: 'running' });
    expect(storage.calls.slice(beforeStepRunning).map(c => c.operation)).toEqual(['invocations.fact']);

    // Completing item 0 actually changes completed count 0 -> 1, publishing loop + root progress.
    const beforeItemComplete = storage.calls.length;
    await store.commitContainerResult({
      key: itemKey,
      container: { kind: 'body', nextBlockOrdinal: '1' },
    });
    const completeFacts = storage.calls.slice(beforeItemComplete)
      .filter((op): op is Extract<WorkflowRunStorageOperation, { operation: 'invocations.fact' }> => op.operation === 'invocations.fact');
    expect(completeFacts.map(op => op.invocationId)).toEqual([itemId, loopId, rootId]);
  });
});
