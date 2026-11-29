import { describe, expect, it, vi } from 'vitest';
import {
  materializeWorkflowAcceptedSnapshotV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
  WorkflowRunSummaryV1Schema,
  WorkflowInvocationFactResultV1Schema,
} from '@happier-dev/protocol';
import { createWorkflowCoordinator, workflowInvocationKey } from './coordinator';
import { DurableWorkflowCoordinatorStore } from './production';
import { createCoordinatorWorkspaceResolver } from './resolveWorkflowWorkspace';
import { createWorkflowRunRecoveryReader, isWorkflowDiscussionModelReservationCurrent } from './recovery';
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

async function seedRunWithChildren(params: Readonly<{
  runId: string;
  childCount: number;
  childLifecycle?: 'completed' | 'running' | 'failed';
  runState?: 'claimed' | 'running' | 'cancelled' | 'failed';
  destinations?: [];
}>) {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: [],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: Array.from({ length: Math.max(1, params.childCount) }, (_, idx) => ({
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
  const checkpoint = {
    kind: 'happier.workflow-checkpoint.v1' as const,
    rootRecordId: rootId,
    nextSequence: String(params.childCount + 1),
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

  if (params.childCount > 0) {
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
            },
          }),
        };
      }),
    });

    if (params.childLifecycle) {
      for (let idx = 0; idx < params.childCount; idx += 1) {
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

  if (params.runState && params.runState !== 'claimed' && params.runState !== 'running') {
    await storage.execute({
      operation: 'transition',
      runId: params.runId,
      parentAttempt: 0,
      accountCurrentness: encryption.witness,
      expectedRevision: storage.run().revision,
      state: params.runState,
      checkpointEnvelope,
    });
  }

  return { storage, rootId, checkpoint, definition, snapshot: materialized.snapshot };
}

describe('FIN Wave 2 Batch 2 daemon workflow performance contracts', () => {
  it('W2-07: listByLifecycle uses progressEnvelopes sidecar (0 invocations.get for page-supplied rows) and falls back only on omission', async () => {
    const runId = '00000000-0000-4000-8000-000000000207';
    const { storage, rootId, checkpoint, definition } = await seedRunWithChildren({
      runId,
      childCount: 15,
      childLifecycle: 'completed',
    });

    const coldStore = await DurableWorkflowCoordinatorStore.load({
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
    });

    const callsBefore = storage.calls.length;
    const completed = await coldStore.listByLifecycle({ runId, lifecycles: ['completed'] });
    const callsDuring = storage.calls.slice(callsBefore);

    expect(completed).toHaveLength(15);
    const listCalls = callsDuring.filter(c => c.operation === 'invocations.list');
    const getCalls = callsDuring.filter(c => c.operation === 'invocations.get');
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0]).toMatchObject({ operation: 'invocations.list', progressEnvelopes: true });
    expect(getCalls).toHaveLength(0);

    // Omission fallback: if sidecar omits 1 row, only that 1 row falls back to invocations.get.
    const omittingCalls: Array<{ operation: string }> = [];
    const omittingStore = await DurableWorkflowCoordinatorStore.load({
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
          omittingCalls.push({ operation: op.operation });
          const res = await storage.execute(op, options);
          if (op.operation === 'invocations.list' && res && typeof res === 'object' && 'progressEnvelopesByInvocationId' in res) {
            const envelopes = { ...(res as { progressEnvelopesByInvocationId: Record<string, string> }).progressEnvelopesByInvocationId };
            delete envelopes['child-7'];
            return { ...res, progressEnvelopesByInvocationId: envelopes };
          }
          return res;
        },
      },
    });
    omittingCalls.length = 0;
    const withFallback = await omittingStore.listByLifecycle({ runId, lifecycles: ['completed'] });
    expect(withFallback).toHaveLength(15);
    expect(omittingCalls.filter(c => c.operation === 'invocations.get')).toHaveLength(1);
  });

  it('W2-03: commitFact on root with empty destinations[] does not trigger redundant refreshStepProgress list/fact RTTs', async () => {
    const runId = '00000000-0000-4000-8000-000000000203';
    const { storage, rootId, checkpoint, definition } = await seedRunWithChildren({
      runId,
      childCount: 1,
      childLifecycle: 'running',
      destinations: [],
    });

    // Load a cold store with destinations: [] (which is what deriveWorkflowDestinationsV1 returns when empty).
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

    // Committing a fact on root itself should NOT trigger refreshStepProgress (which would run invocations.list to reconstruct stepProgress).
    expect(callsDuring.map(c => c.operation)).toEqual(['invocations.fact']);
  });

  it('W2-08b: resolveWorkflowWorkspace allows publishProjectWorkspaceWithAdmission for step blocks (0 separate workspace fact RTTs)', async () => {
    const runId = '00000000-0000-4000-8000-000000000208';
    const { storage, rootId, checkpoint, definition } = await seedRunWithChildren({
      runId,
      childCount: 1,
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
    });
    const stepRow = (await store.readByLogicalInvocation('child-0'))!;
    const resolver = createCoordinatorWorkspaceResolver({
      store,
      projectWorkspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
      scm: {
        inspectLocation: async () => ({
          inspection: {
            rootPath: '/repo',
            isGitRepository: true,
            isWorktree: false,
            branch: 'main',
            committedRevision: 'abc123',
          },
          canonicalPath: '/repo',
        }),
        verifyRecordedWorkspace: async () => 'available' as const,
      },
    });

    const callsBefore = storage.calls.length;
    const resolved = await resolver({
      runId,
      definition,
      step: definition.blocks[0] as never,
      invocation: stepRow,
      scope: [],
      producerBinding: { resolve: async () => undefined },
      publishProjectWorkspaceWithAdmission: true,
    });
    const callsDuring = storage.calls.slice(callsBefore);

    expect(resolved.ok).toBe(true);
    expect(resolved.publishWithAdmission).toBe(true);
    expect(callsDuring.filter(c => c.operation === 'invocations.fact')).toHaveLength(0);
  });

  it('W2-08c: fresh succeeding run skips trailing invocations.list([failed]) RTT', async () => {
    const runId = '00000000-0000-4000-8000-00000000028c';
    const { storage, rootId, checkpoint, definition, snapshot } = await seedRunWithChildren({
      runId,
      childCount: 0,
    });
    const rootRow = storage.rowById(rootId)!;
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
      createdRoot: {
        index: rootRow.index,
        contentEnvelope: rootRow.contentEnvelope,
        parentRevision: storage.run().revision,
      },
    });

    const callsBefore = storage.calls.length;
    const coordinator = createWorkflowCoordinator({
      store,
      rootInvocationRecordId: rootId,
      resolveWorkspace: async () => ({
        ok: true,
        workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
        publishWithAdmission: true,
      }),
      executeStep: async ({ beforeInputAdmission, onInputAccepted }) => {
        await beforeInputAdmission?.('Step 0');
        await onInputAccepted({
          kind: 'detached_run',
          runId: 'exec-1',
          localInputId: 'local-1',
          runtimeSelection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
        }, Date.now());
        return { kind: 'completed', result: 'ok' };
      },
    });

    const outcome = await coordinator.run({
      runId,
      definition: snapshot.definition,
      authoredDefinition: snapshot.authoredDefinition,
      inputs: snapshot.inputs,
      authorization: snapshot.authorization,
      executionTarget: snapshot.executionTarget,
      materializedLeaves: snapshot.materializedLeaves,
      frozenChildren: snapshot.frozenChildren,
      workDepth: snapshot.workDepth,
      source: snapshot.source,
    });
    const callsDuring = storage.calls.slice(callsBefore);

    expect(outcome.state).toBe('succeeded');
    const failedListCalls = callsDuring.filter(
      c => c.operation === 'invocations.list' && Array.isArray(c.lifecycles) && c.lifecycles.includes('failed'),
    );
    expect(failedListCalls).toHaveLength(0);
  });

  it('W2-16: recovery reader uses single run-key.census, progressEnvelopes on invocations.list, and zero post-write invocations.get', async () => {
    const runId = '00000000-0000-4000-8000-000000000216';
    const { storage } = await seedRunWithChildren({
      runId,
      childCount: 6,
      childLifecycle: 'running',
      runState: 'cancelled',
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
    const callsDuring = storage.calls.slice(callsBefore);

    const censusCalls = callsDuring.filter(c => c.operation === 'run-key.census');
    const listCalls = callsDuring.filter(c => c.operation === 'invocations.list');
    const getRowCalls = callsDuring.filter(c => c.operation === 'invocations.get');

    // 1 census (not 2!), progressEnvelopes: true on invocations.list, and 0 per-child invocations.get!
    expect(censusCalls).toHaveLength(1);
    expect(listCalls.some(c => c.progressEnvelopes === true)).toBe(true);
    // Only root row (if any) may be fetched via invocations.get; never the 6 child rows in loop/commitObservation/settleRecoveredRun!
    const childGetCalls = getRowCalls.filter(c => typeof c.invocationId === 'string' && c.invocationId.startsWith('child-'));
    expect(childGetCalls).toHaveLength(0);
  });

  it('W2-16: isWorkflowDiscussionModelReservationCurrent uses 1 get RTT (no duplicate get or run-key.census)', async () => {
    const runId = '00000000-0000-4000-8000-00000000216b';
    const { storage } = await seedRunWithChildren({ runId, childCount: 1, childLifecycle: 'running' });

    const callsBefore = storage.calls.length;
    const current = await isWorkflowDiscussionModelReservationCurrent({
      accountId,
      storage,
      resolveAccountEncryption: async () => ({
        witness: encryption.witness,
        dataEncryptionKey: null,
        contentKeyPair: null,
      }),
      reservation: {
        origin: {
          accountId,
          machineId,
          actionId: 'discussion.invite',
          requestId: `workflow:${runId}:child-0:discussion.invite`,
          target: { kind: 'machine', machineId },
          caller: {
            kind: 'workflowRun',
            runId,
            authorization: { principal: { kind: 'host' } },
            discussionModelReservation: {
              discussionId: 'disc-1',
              participantSlotId: `workflow:${runId}:child-0`,
              policySurface: 'session',
            },
          },
        } as never,
        input: {
          discussionId: 'disc-1',
          participant: {
            kind: 'model',
            participantSlotId: `workflow:${runId}:child-0`,
            launch: {
              executionTarget: { serverId: 'home', machineId },
              directory: { kind: 'path', path: '/repo' },
              agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
            },
          },
        },
      },
    });
    const callsDuring = storage.calls.slice(callsBefore);

    expect(current).toBe(false);
    expect(callsDuring.filter(c => c.operation === 'get')).toHaveLength(1);
    expect(callsDuring.filter(c => c.operation === 'run-key.census')).toHaveLength(0);
  });

  it('W2-16: workflowRunStorageClient does not double-parse transition or frontier fact responses via Zod schemas', async () => {
    const runSafeParse = vi.spyOn(WorkflowRunSummaryV1Schema, 'safeParse');
    const factSafeParse = vi.spyOn(WorkflowInvocationFactResultV1Schema, 'safeParse');
    const axiosMod = await import('@/api/client/credentialAxios');
    const postSpy = vi.spyOn(axiosMod.default, 'post');
    const transport = await import('../controlHttp');
    const hintSpy = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const { createWorkflowRunStorageClient } = await import('./workflowRunStorageClient');

    try {
      const boundary = createWorkflowRunStorageTestkit({
        runId: 'workflow-perf-follow',
        machineId,
        origin: { kind: 'direct', originSessionId: 'c111111111111111111111111' },
        state: 'succeeded',
      });
      const committed = { ...boundary.run(), revision: 4 };
      postSpy.mockResolvedValueOnce({ data: committed } as never);
      const client = createWorkflowRunStorageClient({
        token: 'token',
        machineId,
        serverHttpBaseUrl: 'https://home.test',
        createPublisherHeader: async () => 'signed-publisher',
      });
      await client.execute({ operation: 'transition', runId: committed.id });
      expect(hintSpy).toHaveBeenCalledTimes(1);
      expect(runSafeParse).not.toHaveBeenCalled();

      const date = '2026-11-28T00:00:00.000Z';
      postSpy.mockResolvedValueOnce({
        data: {
          id: 'leaf',
          runId: committed.id,
          sequence: '1',
          parentRecordId: 'root',
          memberOrdinal: '0',
          attempt: '0',
          contentRevision: '2',
          lifecycle: 'completed',
          createdAt: date,
          updatedAt: date,
          parentRevision: 5,
          frontierCommitted: { originSessionId: 'c111111111111111111111111', attentionRequired: false },
        },
      } as never);
      await client.execute({
        operation: 'invocations.fact',
        runId: committed.id,
        frontier: { expectedParentRevision: 4, checkpointEnvelope: 'checkpoint' },
      });
      expect(hintSpy).toHaveBeenCalledTimes(2);
      expect(factSafeParse).not.toHaveBeenCalled();
    } finally {
      runSafeParse.mockRestore();
      factSafeParse.mockRestore();
      postSpy.mockRestore();
      hintSpy.mockRestore();
    }
  });
});
