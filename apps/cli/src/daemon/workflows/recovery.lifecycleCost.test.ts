import { describe, expect, it } from 'vitest';
import {
  materializeWorkflowAcceptedSnapshotV1,
  openWorkflowProgressSnapshotV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
} from '@happier-dev/protocol';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const accountId = 'account-1';
const machineId = 'machine-1';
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

async function seedRecoveryRun(params: Readonly<{
  runId: string;
  childCount: number;
  runState: 'cancelled' | 'interrupted';
  rootLifecycle: 'running' | 'cancelled';
}>) {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: [],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: Array.from({ length: params.childCount }, (_, idx) => ({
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
      executionTarget: { kind: 'detached_run' },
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
    state: 'claimed',
  });
  const rootId = 'root-0';
  const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId: params.runId },
    checkpoint: {
      kind: 'happier.workflow-checkpoint.v1',
      rootRecordId: rootId,
      nextSequence: String(params.childCount + 1),
      frontier: { nextBlockOrdinal: 0, paused: false },
    },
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
          stepProgress: { completed: 0, skipped: 0, total: definition.blocks.length },
        },
      }),
    },
    rootLifecycle: params.rootLifecycle,
  });

  await storage.execute({
    operation: 'invocations.admit',
    runId: params.runId,
    parentAttempt: 0,
    accountCurrentness: encryption.witness,
    expectedRevision: storage.run().revision,
    checkpointEnvelope,
    invocations: Array.from({ length: params.childCount }, (_, idx) => {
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
            execution: { kind: 'detached_run', runId: `exec-${idx}`, localInputId: `input-${idx}`, runtimeSelection: {} },
          },
        }),
        lifecycle: 'running',
      };
    }),
  });

  await storage.execute({
    operation: 'transition',
    runId: params.runId,
    parentAttempt: 0,
    accountCurrentness: encryption.witness,
    expectedRevision: storage.run().revision,
    state: params.runState,
    checkpointEnvelope,
    custodyState: 'pending',
  });

  return { storage, rootId };
}

describe('W10-A workflow recovery storage RTT & ancestor cache contracts', () => {
  it('terminal cancelled run recovery avoids per-child get and root invocations.get storms', async () => {
    const runId = '00000000-0000-4000-8000-0000000010a1';
    const { storage, rootId } = await seedRecoveryRun({
      runId,
      childCount: 6,
      runState: 'cancelled',
      rootLifecycle: 'cancelled',
    });

    const callsBefore = storage.calls.length;
    const wrappedStorage = {
      execute: async (op: Parameters<typeof storage.execute>[0], options?: Parameters<typeof storage.execute>[1]) => {
        if (op.operation === 'recovery.list') {
          return { candidates: [{ run: storage.run(), parentAttempt: 0 }] };
        }
        return await storage.execute(op, options);
      },
    };
    const recover = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      storage: wrappedStorage,
      resolveAccountEncryption: async () => ({
        witness: encryption.witness,
        dataEncryptionKey: null,
        contentKeyPair: null,
      }),
      reconcileInvocation: async () => ({ kind: 'stopped', code: 'cancelled' }),
    });

    await recover('startup', undefined, runId);
    const calls = storage.calls.slice(callsBefore);
    const getCalls = calls.filter(c => c.operation === 'get');
    const rootGetCalls = calls.filter(c => c.operation === 'invocations.get' && c.invocationId === rootId);

    expect(storage.run().workflowCustodyState).toBe('settled');
    // Before fix: 9 get calls and 7 invocations.get(root-0) calls for 6 children.
    expect(getCalls.length).toBeLessThanOrEqual(2);
    expect(rootGetCalls.length).toBeLessThanOrEqual(1);
  });

  it('interrupted run recovery defers root step-progress refresh to once per pass and caches immutable ancestor reads', async () => {
    const runId = '00000000-0000-4000-8000-0000000010a2';
    const { storage, rootId } = await seedRecoveryRun({
      runId,
      childCount: 6,
      runState: 'interrupted',
      rootLifecycle: 'running',
    });

    const callsBefore = storage.calls.length;
    const wrappedStorage = {
      execute: async (op: Parameters<typeof storage.execute>[0], options?: Parameters<typeof storage.execute>[1]) => {
        if (op.operation === 'recovery.list') {
          return { candidates: [{ run: storage.run(), parentAttempt: 0 }] };
        }
        return await storage.execute(op, options);
      },
    };
    const recover = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      storage: wrappedStorage,
      resolveAccountEncryption: async () => ({
        witness: encryption.witness,
        dataEncryptionKey: null,
        contentKeyPair: null,
      }),
      reconcileInvocation: async () => ({ kind: 'completed', result: 'ok' }),
    });

    await recover('startup', undefined, runId);
    const calls = storage.calls.slice(callsBefore);
    const getCalls = calls.filter(c => c.operation === 'get');
    const listCalls = calls.filter(c => c.operation === 'invocations.list');
    const rootGetCalls = calls.filter(c => c.operation === 'invocations.get' && c.invocationId === rootId);
    const rootFactCalls = calls.filter(c => c.operation === 'invocations.fact' && c.invocationId === rootId);

    // Verify root stepProgress still updated accurately to completed: 6.
    const rootDetail = await storage.execute({ operation: 'invocations.get', runId, invocationId: rootId }) as {
      invocation: { index: { id: string; sequence: string; parentRecordId: string | null; memberOrdinal: string; attempt: string }; contentEnvelope: string };
    };
    const openedRoot = openWorkflowProgressSnapshotV1({
      mode: 'plain',
      binding: {
        v: 1,
        purpose: 'invocation_progress',
        accountId,
        runId,
        recordId: rootDetail.invocation.index.id,
        sequence: rootDetail.invocation.index.sequence,
        parentRecordId: rootDetail.invocation.index.parentRecordId,
        memberOrdinal: rootDetail.invocation.index.memberOrdinal,
        attempt: rootDetail.invocation.index.attempt,
      },
      envelope: parseWorkflowStoredContentEnvelopeV1(rootDetail.invocation.contentEnvelope),
    });
    expect(openedRoot.kind).toBe('available');
    if (openedRoot.kind === 'available') {
      expect(openedRoot.content.stepProgress?.completed).toBe(6);
    }

    // Before fix: 10 get calls, 8 invocations.list calls, 19+ root invocations.get calls, 7 root invocations.fact writes!
    expect(getCalls.length).toBeLessThanOrEqual(2);
    expect(listCalls.length).toBeLessThanOrEqual(2);
    expect(rootGetCalls.length).toBeLessThanOrEqual(2);
    expect(rootFactCalls.length).toBe(1);
  });
});
