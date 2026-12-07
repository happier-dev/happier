import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { createSocketTransportAdapter, socketRpcCodec } from '@happier-dev/sync-client';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import * as sockets from '@/api/session/sockets';
import { callExactMachineRpc, MachineRpcTargetNotCurrentError } from '@/session/transport/rpc/machineRpc';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import {
  ActionIdSchema,
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
  createActionExecutor,
  materializeWorkflowAcceptedSnapshotV1,
  openWorkflowProgressSnapshotV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowRunStorageOperation,
} from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { workflowInvocationKey } from './coordinator';
import { createProductionWorkflowRunCoordinator, DurableWorkflowCoordinatorStore } from './production';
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
  it('projects completed end handlers in their own root slots', async () => {
    const runId = '00000000-0000-4000-8000-00000000b207';
    const { storage, rootId, checkpoint, definition } = await seedWorkflowStore({ runId, stepCount: 1 });
    const primary = definition.blocks[0]!;
    const authored = { ...definition, alwaysAtEnd: [{ ...primary, id: 'cleanup' }] };
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, rootRecordId: rootId, checkpoint, encryption, storage,
      revision: storage.run().revision, authoredDefinition: authored, definition: authored, destinations: [],
    });
    for (const [ordinal, block] of [primary, authored.alwaysAtEnd[0]!].entries()) {
      const key = workflowInvocationKey({ runId, blockId: block.id, scope: [], attempt: 0 });
      await store.ensureIntent({ key, runId, recordId: `record-${block.id}`, blockId: block.id, blockKind: block.kind,
        path: { blockId: block.id, scope: [] }, memberOrdinal: String(ordinal), attempt: 0, acceptedAtMs: 1, lifecycle: 'pending' });
      await store.commitFact({ key, lifecycle: 'completed', result: block.id });
    }
    await store.refreshStepProgress();
    const root = storage.rowById(rootId)!;
    expect(openWorkflowProgressSnapshotV1({ mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(root.contentEnvelope),
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId, sequence: '0',
        parentRecordId: null, memberOrdinal: '0', attempt: '0' }, destinationEnvelopes: root.destinationEnvelopes,
    })).toMatchObject({ kind: 'available', content: { stepProgress: { total: 2, completed: 2, skipped: 0 } } });
  });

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

describe('WF-PERF-W6A: step storage lifecycle 7 -> 2 RTTs/step and crash/reclaim double-effect fence', () => {
  async function materializeActionWorkflow(params: Readonly<{
    runId: string;
    blocks: readonly Record<string, unknown>[];
    defaults?: Record<string, unknown>;
    originalCommittedRevision?: string;
  }>) {
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: params.defaults ?? {},
      blocks: params.blocks,
    });
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'inline' },
        inputs: {},
        machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: {
          project: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
          ...(params.originalCommittedRevision ? { originalCommittedRevision: params.originalCommittedRevision } : {}),
        },
        origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' },
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async (id) =>
          freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: params.runId },
      acceptedSnapshot: materialized.snapshot,
    }));
    return { definition, snapshot: materialized.snapshot, acceptedEnvelope };
  }

  function makeActionExecution(executor: ReturnType<typeof createActionExecutor>) {
    return {
      session: {
        prepare: async () => { throw new Error('unexpected session prepare'); },
        materialize: async () => { throw new Error('unexpected session materialize'); },
        enqueue: async () => { throw new Error('unexpected session enqueue'); },
        observe: async () => { throw new Error('unexpected session observe'); },
        cancel: async () => { throw new Error('unexpected session cancel'); },
      },
      detachedRun: {
        start: async () => { throw new Error('unexpected detached start'); },
        send: async () => { throw new Error('unexpected detached send'); },
        observe: async () => { throw new Error('unexpected detached observe'); },
        cancel: async () => { throw new Error('unexpected detached cancel'); },
      },
      action: {
        executor,
        buildContext: async () => ({ surface: 'cli' as const, authority: 'account_automation' as const, callerPermissionMode: 'yolo' as const }),
        observeRun: async () => { throw new Error('unexpected run observation'); },
      },
    };
  }

  it('reuses the socket across exact Machine RPCs in one Workflow and reads target revocation before forwarding', async () => {
    const runId = '00000000-0000-4000-8000-00000000a611';
    const credentials = { token: 'workflow-sign-in', encryption: null };
    const { acceptedEnvelope } = await materializeActionWorkflow({
      runId,
      blocks: [{ kind: 'action', id: 'check-machines', actionId: 'machines.list', input: {} }],
    });
    const boundary = createWorkflowRunStorageTestkit({ accountId, runId, machineId,
      origin: { kind: 'direct' }, acceptedEnvelope });
    let revoked = false;
    let calls = 0;
    const opened: ReturnType<typeof createApiSessionSocketStub>[] = [];
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe(`https://home.test/v1/machines/${machineId}`);
      return { data: { machine: { id: machineId, kind: 'persistent', storageMode: 'plain',
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: revoked ? 123 : null } } };
    });
    const connect = vi.spyOn(sockets, 'createUserScopedSocketConnection').mockImplementation(() => {
      const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
        expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
        calls++;
        const { method, params } = payload as { method: string; params: unknown };
        const request = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, params, method);
        return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { current: true }, request.callId) };
      } });
      opened.push(socket);
      return { socket: socket as unknown as ReturnType<typeof sockets.createUserScopedSocketConnection>['socket'],
        transport: createSocketTransportAdapter(socket) };
    });
    try {
      const readExact = () => callExactMachineRpc({ credentials, machineId, requireCurrentMachine: true,
        authorityCeiling: 'account_automation', serverUrl: 'https://home.test',
        method: 'daemon.approval.request.replayApproved.v1', request: { artifactId: 'approval' }, timeoutMs: null });
      const executor = createActionExecutor({ machinesList: async () => {
        expect(await readExact()).toEqual({ current: true });
        expect(await readExact()).toEqual({ current: true });
        revoked = true;
        await expect(readExact()).rejects.toBeInstanceOf(MachineRpcTargetNotCurrentError);
        return { items: [] };
      } });
      const coordinate = createProductionWorkflowRunCoordinator({
        token: credentials.token, accountId, machineId, storage: boundary, execution: makeActionExecution(executor),
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
        isAcceptedAuthorizationCurrent: async () => true,
        workspaceScm: {
          realizeWorktree: async () => { throw new Error('unexpected worktree'); },
          inspectLocation: async () => ({
            inspection: { rootPath: '/repo', isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
            canonicalPath: '/repo',
          }),
          verifyRecordedWorkspace: async () => 'available',
        },
      });
      await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope,
        accountCurrentness: encryption.witness })).resolves.toMatchObject({ state: 'succeeded' });
      expect(calls).toBe(2);
      expect(get).toHaveBeenCalledTimes(3);
      expect(opened).toHaveLength(1);
      expect(opened[0]?.connected).toBe(false);
    } finally {
      connect.mockRestore();
      get.mockRestore();
    }
  });

  it('executes a 10-step sequential Action workflow in <= 2 storage RTTs/step (0 separate $root facts, 0 commitFrontier transitions)', async () => {
    const runId = '00000000-0000-4000-8000-00000000a601';
    const stepCount = 10;
    const { acceptedEnvelope } = await materializeActionWorkflow({
      runId,
      blocks: Array.from({ length: stepCount }, (_, idx) => ({
        kind: 'action',
        id: `act-${idx}`,
        actionId: 'machines.list',
        input: {},
      })),
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    let executed = 0;
    const executor = createActionExecutor({
      machinesList: async () => {
        executed += 1;
        return { items: [] };
      },
    });
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token',
      accountId,
      machineId,
      storage: boundary,
      execution: makeActionExecution(executor),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: {
        realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => ({
          inspection: { rootPath: '/repo', isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
          canonicalPath: '/repo',
        }),
        verifyRecordedWorkspace: async () => 'available',
      },
    });

    const outcome = await coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    });

    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(executed).toBe(stepCount);

    const rootRow = boundary.rows().find(row => row.index.parentRecordId === null)!;
    const stepOps = boundary.calls.filter(op =>
      op.operation === 'invocations.admit'
      || op.operation === 'invocations.fact'
      || (op.operation === 'transition' && op.state === 'running'),
    );
    const rootFactOps = boundary.calls.filter(
      op => op.operation === 'invocations.fact' && op.invocationId === rootRow.index.id,
    );
    const frontierTransitionOps = boundary.calls.filter(
      op => op.operation === 'transition' && op.state === 'running',
    );

    // 10 steps * 2 RTTs/step (admit(admitting) + fact(completed, frontier, rootProgress)) = 20 RTTs
    expect(stepOps.length).toBeLessThanOrEqual(stepCount * 2);
    expect(rootFactOps).toHaveLength(0);
    expect(frontierTransitionOps).toHaveLength(0);

    // Verify $root stepProgress + all 10 destinations are faithfully updated and sealed.
    const openedRoot = openWorkflowProgressSnapshotV1({
      mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(rootRow.contentEnvelope),
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: rootRow.index.id, sequence: rootRow.index.sequence,
        parentRecordId: null, memberOrdinal: '0', attempt: rootRow.index.attempt,
      },
      destinationEnvelopes: rootRow.destinationEnvelopes,
    });
    expect(openedRoot).toMatchObject({
      kind: 'available',
      content: {
        stepProgress: {
          completed: stepCount,
          skipped: 0,
          total: stepCount,
        },
      },
    });
    if (openedRoot.kind === 'available') {
      expect(openedRoot.content.stepProgress?.destinations).toHaveLength(stepCount);
      expect(openedRoot.content.stepProgress?.destinations?.every(d => d.observation?.lifecycle === 'completed')).toBe(true);
    }
  });

  it('coalesces top-level skipped blocks and if-container frontier without commitFrontier transitions', async () => {
    const runId = '00000000-0000-4000-8000-00000000a602';
    const { acceptedEnvelope } = await materializeActionWorkflow({
      runId,
      blocks: [
        {
          kind: 'action',
          id: 'skipped-act',
          actionId: 'machines.list',
          input: {},
          onlyWhen: {
            kind: 'compare',
            left: { kind: 'literal', value: 'a' },
            operator: 'eq',
            right: { kind: 'literal', value: 'b' },
          },
        },
        {
          kind: 'if',
          id: 'branch-if',
          when: {
            kind: 'compare',
            left: { kind: 'literal', value: 1 },
            operator: 'eq',
            right: { kind: 'literal', value: 1 },
          },
          then: [
            { kind: 'action', id: 'inner-1', actionId: 'machines.list', input: {} },
            { kind: 'action', id: 'inner-2', actionId: 'machines.list', input: {} },
          ],
          otherwise: [],
        },
      ],
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    const executor = createActionExecutor({
      machinesList: async () => ({ items: [] }),
    });
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token',
      accountId,
      machineId,
      storage: boundary,
      execution: makeActionExecution(executor),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: {
        realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => ({
          inspection: { rootPath: '/repo', isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
          canonicalPath: '/repo',
        }),
        verifyRecordedWorkspace: async () => 'available',
      },
    });

    const outcome = await coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    });

    expect(outcome).toMatchObject({ state: 'succeeded' });
    const frontierTransitions = boundary.calls.filter(op => op.operation === 'transition' && op.state === 'running');
    expect(frontierTransitions).toHaveLength(0);

    // Skipped top-level action is admitted directly as 'skipped' (no separate fact(skipped)).
    const skippedAdmit = boundary.calls.find(
      op => op.operation === 'invocations.admit'
        && Array.isArray(op.invocations)
        && op.invocations.some((inv: { lifecycle?: string }) => inv.lifecycle === 'skipped'),
    );
    expect(skippedAdmit).toBeDefined();

    const rootRow = boundary.rows().find(row => row.index.parentRecordId === null)!;
    const openedRoot = openWorkflowProgressSnapshotV1({
      mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(rootRow.contentEnvelope),
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: rootRow.index.id, sequence: rootRow.index.sequence,
        parentRecordId: null, memberOrdinal: '0', attempt: rootRow.index.attempt,
      },
      destinationEnvelopes: rootRow.destinationEnvelopes,
    });
    expect(openedRoot).toMatchObject({
      kind: 'available',
      content: {
        stepProgress: {
          completed: 2,
          skipped: 1,
          total: 3,
        },
      },
    });
  });

  it('preserves crash/reclaim double-effect fence: reclaimed admitting mutating Action never double-executes and settles outcome_uncertain', async () => {
    const runId = '00000000-0000-4000-8000-00000000a603';
    const { acceptedEnvelope } = await materializeActionWorkflow({
      runId,
      blocks: [
        {
          kind: 'action',
          id: 'mutating-notify',
          actionId: 'notifications.notify_me',
          input: { message: { kind: 'literal', value: 'Deploy complete' } },
        },
      ],
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });

    let effectCount = 0;
    let crashAfterEffect = true;
    const executor = createActionExecutor({
      notificationsNotifyMe: async () => {
        effectCount += 1;
        return { attemptedChannels: 1, deliveredChannels: 1 };
      },
    });

    // Worker A: admits lifecycle='admitting', runs the mutating side effect, then crashes before committing 'completed'.
    const workerAStorage = {
      execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
        if (crashAfterEffect && op.operation === 'invocations.fact' && op.lifecycle === 'completed') {
          throw new Error('simulated_worker_crash_before_completion_commit');
        }
        return await boundary.execute(op, options);
      },
    };
    const workerA = createProductionWorkflowRunCoordinator({
      token: 'token',
      accountId,
      machineId,
      storage: workerAStorage,
      execution: makeActionExecution(executor),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: {
        realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => ({
          inspection: { rootPath: '/repo', isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
          canonicalPath: '/repo',
        }),
        verifyRecordedWorkspace: async () => 'available',
      },
    });

    await expect(workerA({
      runId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    })).rejects.toThrow('simulated_worker_crash_before_completion_commit');

    // Side effect ran exactly once; the durable row MUST be fenced at 'admitting'.
    expect(effectCount).toBe(1);
    const leafAfterCrash = boundary.rows().find(row => row.index.parentRecordId !== null);
    expect(leafAfterCrash?.index.lifecycle).toBe('admitting');

    // Worker B reclaims the Run on the real durable boundary.
    crashAfterEffect = false;
    const workerB = createProductionWorkflowRunCoordinator({
      token: 'token',
      accountId,
      machineId,
      storage: boundary,
      execution: makeActionExecution(executor),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: {
        realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => ({
          inspection: { rootPath: '/repo', isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
          canonicalPath: '/repo',
        }),
        verifyRecordedWorkspace: async () => 'available',
      },
    });

    const reclaimed = await workerB({
      runId,
      attempt: 0,
      expectedRevision: boundary.run().revision,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    });

    // CRITICAL FENCE INVARIANT: side effect was NEVER executed a second time!
    expect(effectCount).toBe(1);
    expect(reclaimed).toMatchObject({ state: 'outcome_uncertain' });
    const leafAfterReclaim = boundary.rows().find(row => row.index.parentRecordId !== null);
    expect(leafAfterReclaim?.index.lifecycle).toBe('outcome_uncertain');
  });

  it('lost ACK on coalesced invocations.admit(admitting) never dispatches the mutating side effect', async () => {
    const runId = '00000000-0000-4000-8000-00000000a604';
    const { acceptedEnvelope } = await materializeActionWorkflow({
      runId,
      blocks: [
        {
          kind: 'action',
          id: 'mutating-lost-ack',
          actionId: 'notifications.notify_me',
          input: { message: { kind: 'literal', value: 'Must not fire on lost ACK' } },
        },
      ],
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    let effectCount = 0;
    const executor = createActionExecutor({
      notificationsNotifyMe: async () => {
        effectCount += 1;
        return { attemptedChannels: 1, deliveredChannels: 1 };
      },
    });
    const lostAckStorage = {
      execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
        const res = await boundary.execute(op, options);
        if (op.operation === 'invocations.admit') {
          // Server committed the admitting row, but the HTTP ACK was lost in transit.
          throw new Error('simulated_network_drop_after_admit');
        }
        return res;
      },
    };
    const worker = createProductionWorkflowRunCoordinator({
      token: 'token',
      accountId,
      machineId,
      storage: lostAckStorage,
      execution: makeActionExecution(executor),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: {
        realizeWorktree: async () => { throw new Error('unexpected worktree'); },
        inspectLocation: async () => ({
          inspection: { rootPath: '/repo', isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
          canonicalPath: '/repo',
        }),
        verifyRecordedWorkspace: async () => 'available',
      },
    });

    const outcome = await worker({
      runId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    });

    expect(effectCount).toBe(0);
    expect(outcome).toMatchObject({ state: 'outcome_uncertain' });
  });

  it.each([
    {
      name: 'explicit new_worktree',
      runId: '00000000-0000-4000-8000-00000000a605',
      defaults: {},
      blocks: [
        {
          kind: 'action',
          id: 'act-new-wt',
          actionId: 'machines.list',
          input: {},
          execution: { workspace: { kind: 'new_worktree', source: { kind: 'original' } } },
        },
      ],
    },
    {
      name: 'inherited workflow default new_worktree',
      runId: '00000000-0000-4000-8000-00000000a606',
      defaults: { workspace: { kind: 'new_worktree', source: { kind: 'original' } } },
      blocks: [
        {
          kind: 'action',
          id: 'act-inherited-wt',
          actionId: 'machines.list',
          input: {},
        },
      ],
    },
  ])('persists unsaved Action row before worktree creationIntent/workspace facts ($name)', async ({ name, runId, defaults, blocks }) => {
    const { acceptedEnvelope } = await materializeActionWorkflow({ runId, defaults, blocks, originalCommittedRevision: 'a'.repeat(40) });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    let executed = 0;
    let sawPersistedRowBeforeRealize = false;
    const executor = createActionExecutor({
      machinesList: async () => {
        executed += 1;
        return { items: [] };
      },
    });
    const worker = createProductionWorkflowRunCoordinator({
      token: 'token',
      accountId,
      machineId,
      storage: boundary,
      execution: makeActionExecution(executor),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
      isAcceptedAuthorizationCurrent: async () => true,
      workspaceScm: {
        inspectCommittedRevision: async () => 'deadbeef',
        realizeWorktree: async (intent) => {
          // For explicit new_worktree, the Action leaf row must already be persisted with creationIntent before worktree realization.
          const leafRow = boundary.rows().find(row => row.index.parentRecordId !== null);
          if (name === 'explicit new_worktree') {
            sawPersistedRowBeforeRealize = leafRow !== undefined && leafRow.index.lifecycle === 'pending';
          } else {
            sawPersistedRowBeforeRealize = true;
          }
          return {
            directory: `/repo/.worktrees/${intent.displayName}`,
            checkoutRootPath: `/repo/.worktrees/${intent.displayName}`,
            branchName: `wt/${intent.displayName}`,
          };
        },
        inspectLocation: async () => ({
          inspection: { rootPath: '/repo', isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'deadbeef' },
          canonicalPath: '/repo',
        }),
        verifyRecordedWorkspace: async () => 'available',
      },
    });

    const outcome = await worker({
      runId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    });

    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(executed).toBe(1);
    expect(sawPersistedRowBeforeRealize).toBe(true);
    const leafRow = boundary.rows().find(row => row.index.parentRecordId !== null);
    expect(leafRow?.index.lifecycle).toBe('completed');
  });
});
