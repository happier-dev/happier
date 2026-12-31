import { describe, expect, it, vi } from 'vitest';
import {
  createActionExecutor,
  ActionDefinitionV1Schema,
  materializeWorkflowAcceptedSnapshotV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  StrictJsonValueSchema,
  WorkflowApprovedOperationV1Schema,
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
  WorkflowRunSummaryV1Schema,
  WorkflowInvocationFactResultV1Schema,
} from '@happier-dev/protocol';
import { readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createWorkflowCoordinator, workflowInvocationKey } from './coordinator';
import { prepareWorkflowExecutionSeed } from './executionSeed';
import { DurableWorkflowCoordinatorStore } from './production';
import { materializeWorkflowContainerResult } from './workflowContainerResult';
import { createCoordinatorWorkspaceResolver } from './resolveWorkflowWorkspace';
import { createWorkflowRunRecoveryReader, isWorkflowDiscussionModelReservationCurrent } from './recovery';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { createWorkflowActionContextResolver } from './workflowActionContext';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import {
  commitActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse } from '@happier-dev/protocol';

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
        kind: 'available',
        witness: encryption.witness,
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

  it('W3B-02c: createWorkflowActionContextResolver overlaps resolveMaterializer with resolveRequesterContext and invalidates signal cache when pushed settings advance', async () => {
    resetActiveAccountSettingsSnapshotForTests();
    try {
      commitActiveAccountSettingsSnapshot({
        scopeKey: 'account-1',
        source: 'network',
        settings: accountSettingsParse({ workDepthLimit: 3 }),
        rawSettings: { workDepthLimit: 3 },
        settingsVersion: 1,
        loadedAtMs: Date.now(),
        settingsSecretsReadKeys: [],
      });
      let requesterStarted = false;
      let materializerCalls = 0;
      const resolveMaterializer = vi.fn(async () => {
        materializerCalls++;
        const version = getActiveAccountSettingsSnapshot()?.settingsVersion ?? 1;
        await Promise.resolve();
        expect(requesterStarted).toBe(true);
        return {
          agentStartPolicySnapshot: {
            policy: { kind: 'allow_all' },
            workDepthLimit: version + 2,
            allowLists: {},
          },
        };
      }) as unknown as Parameters<typeof createWorkflowActionContextResolver>[0];
      const resolveRequesterContext = vi.fn(async () => {
        requesterStarted = true;
        return null;
      });
      const resolveContext = createWorkflowActionContextResolver(
        resolveMaterializer,
        undefined,
        resolveRequesterContext,
      );
      const controller = new AbortController();
      const execution = {
        runId: 'w3b02c-run',
        authorization: { admittedPermissionCeiling: 'default' as const, principal: { kind: 'host' as const } },
        workspace: { machineId, directory: '/repo' },
        workDepth: 0,
        signal: controller.signal,
      };
      const first = await resolveContext(execution);
      expect(first.agentStartContext?.workDepthLimit).toBe(3);
      requesterStarted = false;
      const second = await resolveContext(execution);
      expect(second.agentStartContext?.workDepthLimit).toBe(3);
      expect(materializerCalls).toBe(1);

      commitActiveAccountSettingsSnapshot({
        scopeKey: 'account-1',
        source: 'network',
        settings: accountSettingsParse({ workDepthLimit: 4 }),
        rawSettings: { workDepthLimit: 4 },
        settingsVersion: 2,
        loadedAtMs: Date.now(),
        settingsSecretsReadKeys: [],
      });
      requesterStarted = false;
      const upgraded = await resolveContext(execution);
      expect(upgraded.agentStartContext?.workDepthLimit).toBe(4);
      expect(materializerCalls).toBe(2);
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
    }
  });

  it('DP1-7 & W3B-02b: absent approval skips reader calls and nested trigger approval uses the existing step admission', async () => {
    const action = { pluginId: 'acme.deploy', localId: 'publish' };
    const qualifiedId = formatQualifiedPluginActionId(action);
    const makeDefinitionSpec = (safety: 'safe' | 'danger') => ActionDefinitionV1Schema.parse({
      kindVersion: 1,
      id: qualifiedId,
      title: 'Publish',
      description: null,
      safety,
      sideEffectClass: 'read',
      placements: [],
      slash: null,
      bindings: null,
      examples: null,
      surfaces: { agent: true },
      inputHints: { fields: [{ path: 'token', widget: 'secret', title: 'Token' }] },
      inputSchema: { type: 'object', properties: { item: { type: 'string' }, token: { type: 'string' } }, additionalProperties: false },
      outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, additionalProperties: false },
    });

    const buildWorkflowFixture = async (withApproval: boolean, runId: string) => {
      const definitionSpec = makeDefinitionSpec(withApproval ? 'danger' : 'safe');
      const definition = WorkflowDefinitionV1Schema.parse({
        version: 1,
        inputs: [],
        defaults: {},
        blocks: [{
          kind: 'loop',
          id: 'items-loop',
          repetition: { kind: 'items', items: { kind: 'literal', value: ['one'] }, execution: 'sequential', failurePolicy: 'fail_stop' },
          body: [{
            kind: 'action',
            id: 'publish-step',
            actionId: qualifiedId,
            input: {
              item: { kind: 'literal', value: 'one' },
              ...(withApproval ? {} : { token: { kind: 'literal', value: 'secret-val' } }),
            },
          }],
        }],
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
        effects: {
          resolveTargetAvailability: async () => true,
          readActionContract: async id => id === qualifiedId
            ? { inputSchema: StrictJsonValueSchema.parse(definitionSpec.inputSchema), outputSchema: StrictJsonValueSchema.parse(definitionSpec.outputSchema), secretInputPaths: ['token'] }
            : null,
        },
      });
      if (!materialized.ok) throw new Error(materialized.error.code);
      const stepInput = withApproval ? { item: 'one' } : { item: 'one', token: 'secret-val' };
      const operation = withApproval ? WorkflowApprovedOperationV1Schema.parse({
        parent: { actionId: 'workflow.trigger.add', input: {
          target: { kind: 'inline', definition: StrictJsonValueSchema.parse(definition) },
          project: { machineId, directory: '/repo' },
          trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
          actionApproval: 'automatic',
        } },
        approvedBy: { accountId },
        steps: [{ actionId: qualifiedId, input: stepInput }],
      }) : undefined;
      const accepted = withApproval ? { ...materialized.snapshot, approvedOperation: operation } : materialized.snapshot;
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        acceptedSnapshot: accepted,
      }));
      const origin = withApproval
        ? {
          kind: 'automation' as const,
          automationId: 'auto-1',
          cause: {
            kind: 'trigger' as const, triggerKind: 'schedule' as const, triggerId: AutomationTriggerIdSchema.parse('trig-1'),
            triggerRevision: 0, occurrenceKey: deriveAutomationOccurrenceKeyV1({
              triggerId: 'trig-1', evidence: { v: 1, kind: 'schedule', scheduledFor: 1 },
            }), occurredAt: 1, evidence: { scheduledFor: 1 },
          },
        }
        : { kind: 'direct' as const };
      const storage = createWorkflowRunStorageTestkit({
        accountId,
        runId,
        machineId,
        state: 'claimed',
        origin,
        acceptedEnvelope,
      });
      let rootRecordId = 'root-0';
      const checkpoint = {
        kind: 'happier.workflow-checkpoint.v1' as const,
        rootRecordId,
        nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false },
      };
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        checkpoint,
      }));
      await storage.execute({
        operation: 'initialize',
        runId,
        expectedRevision: 0,
        checkpointEnvelope,
        rootInvocation: {
          id: rootRecordId,
          contentEnvelope: sealProgress({
            runId, recordId: rootRecordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
            progress: {
              kind: 'happier.workflow-progress.v1',
              blockKind: 'root',
              attempt: '0',
              invocationPath: { blockId: '$root', scope: [] },
              logicalInvocationRecordId: rootRecordId,
            },
          }),
        },
        rootLifecycle: 'running',
      });
      const store = await DurableWorkflowCoordinatorStore.load({
        accountId,
        runId,
        parentAttempt: 0,
        rootRecordId,
        checkpoint,
        encryption,
        storage,
        revision: storage.run().revision,
        authoredDefinition: accepted.authoredDefinition,
        definition: accepted.definition,
      });
      const readerCalls: Array<{ operation: string; invocationId?: string }> = [];
      const readerStorage: Pick<typeof storage, 'execute'> = {
        execute: (req, opts) => {
          readerCalls.push({
            operation: req.operation,
            ...('invocationId' in req && typeof req.invocationId === 'string' ? { invocationId: req.invocationId } : {}),
          });
          return storage.execute(req, opts);
        },
      };
      let encryptionReads = 0;
      const reader = createWorkflowApprovedOperationReader({
        storage: readerStorage,
        nativeAccountId: accountId,
        resolveEncryption: async () => {
          encryptionReads++;
          return encryption;
        },
      });
      let actionSpecGets = 0;
      let effects = 0;
      const executor = createActionExecutor({
        listContributedActionDefinitions: () => [definitionSpec],
        readContributedActionSchemas: async id => id === qualifiedId
          ? { inputSchema: definitionSpec.inputSchema, outputSchema: definitionSpec.outputSchema }
          : null,
        readApprovedOperation: req => req.runId ? reader({ ...req, runId: req.runId }) : Promise.resolve(null),
        invokeContributedAction: async req => {
          const approvedOperation = readHostReviewedChildOperationV1(req.context, qualifiedId, req.input);
          if (resolveActionApprovalRouting({
            actionId: 'action.invoke',
            profileActionId: qualifiedId,
            spec: getActionSpec('action.invoke'),
            settings: normalizeActionsSettingsV1({ v: 1, actions: {} }),
            context: req.context,
            defaultSafety: definitionSpec.safety,
            defaultConfirmation: definitionSpec.safety === 'danger',
            input: req.input,
            approvedOperation,
          }).required) {
            return { ok: false, errorCode: 'approval_required', error: 'approval_required' };
          }
          effects++;
          expect(req.context.actionCaller?.kind).toBe('workflowRun');
          return { ok: true, result: { ok: true } };
        },
      });
      const instrumentedExecutor: typeof executor = {
        ...executor,
        prepare: async (actionId, input, context, options) => {
          if (actionId === 'action.spec.get') actionSpecGets++;
          return await executor.prepare(actionId, input, context, options);
        },
      };
      const coordinator = createWorkflowCoordinator({
        store,
        rootInvocationRecordId: rootRecordId,
        executeStep: async () => ({ kind: 'completed', result: 'ok' }),
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
        action: {
          executor: instrumentedExecutor,
          buildContext: async exec => ({
            surface: 'agent',
            authority: 'account_automation',
            runtimeAccountId: accountId,
            actionCaller: { kind: 'workflowRun', runId: exec.runId, authorization: exec.authorization },
            executionRunWorkflowRunId: exec.runId,
            callerPermissionMode: exec.authorization.admittedPermissionCeiling,
          }),
          prepareTargetAction: async actionId => actionId === qualifiedId ? { definition: definitionSpec } : { definition: null },
          observeRun: async () => { throw new Error('unexpected observeRun'); },
        },
      });
      return {
        accepted,
        storage,
        coordinator,
        reader,
        counts: () => ({
          storageGets: readerCalls.filter(c => c.operation === 'get').length,
          invocationsGets: readerCalls.filter(c => c.operation === 'invocations.get').length,
          encryptionReads,
          actionSpecGets,
          effects,
        }),
      };
    };

    // Case 1 (DP1-7): hasApprovedOperation === false -> 0 reader GETs/encrypts + 0 action.spec.get calls.
    const noApprovalRunId = '00000000-0000-4000-8000-000000000301';
    const noApproval = await buildWorkflowFixture(false, noApprovalRunId);
    const noApprovalResult = await noApproval.coordinator.run({
      runId: noApprovalRunId,
      definition: noApproval.accepted.definition,
      authoredDefinition: noApproval.accepted.authoredDefinition,
      inputs: noApproval.accepted.inputs,
      authorization: noApproval.accepted.authorization,
      executionTarget: noApproval.accepted.executionTarget,
      materializedLeaves: noApproval.accepted.materializedLeaves,
      frozenChildren: noApproval.accepted.frozenChildren,
      workDepth: noApproval.accepted.workDepth,
      source: noApproval.accepted.source,
      hasApprovedOperation: false,
    });
    expect(noApprovalResult).toMatchObject({ state: 'succeeded' });
    expect(noApproval.counts()).toEqual({
      storageGets: 0,
      invocationsGets: 0,
      encryptionReads: 0,
      actionSpecGets: 0,
      effects: 1,
    });

    // Case 2 (W3B-02b): saved trigger approval + nested loop ancestor -> 1x each + 0 action.spec.get, and revocation still enforced!
    const approvedRunId = '00000000-0000-4000-8000-000000000302';
    const approved = await buildWorkflowFixture(true, approvedRunId);
    const approvedOrigin = approved.storage.run().origin;
    const approvedResult = await approved.coordinator.run({
      runId: approvedRunId,
      definition: approved.accepted.definition,
      authoredDefinition: approved.accepted.authoredDefinition,
      inputs: approved.accepted.inputs,
      authorization: approved.accepted.authorization,
      executionTarget: approved.accepted.executionTarget,
      materializedLeaves: approved.accepted.materializedLeaves,
      frozenChildren: approved.accepted.frozenChildren,
      workDepth: approved.accepted.workDepth,
      source: approved.accepted.source,
      ...(approvedOrigin.kind === 'automation' ? { automationCause: approvedOrigin.cause } : {}),
      hasApprovedOperation: true,
    });
    expect(approvedResult).toMatchObject({ state: 'succeeded' });
    expect(approved.counts()).toEqual({
      storageGets: 1,
      invocationsGets: 1,
      encryptionReads: 1,
      actionSpecGets: 0,
      effects: 1,
    });
  });

  it('skips op=get and 404 invocations.get during unpersisted prepare while keeping 1x fresh dispatch read', async () => {
    const qualifiedId = formatQualifiedPluginActionId({ pluginId: 'acme.deploy', localId: 'deploy' });
    const definitionSpec = ActionDefinitionV1Schema.parse({
      kindVersion: 1,
      id: qualifiedId,
      title: 'Deploy',
      description: null,
      safety: 'danger',
      sideEffectClass: 'write',
      placements: [],
      slash: null,
      bindings: null,
      examples: null,
      surfaces: { agent: true },
      inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'], additionalProperties: false },
      outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, additionalProperties: false },
      inputHints: { fields: [] },
    });
    const directActionRunId = '00000000-0000-4000-8000-000000000304';
    const directPrepareActionId = 'action.invoke';
    const stepInput = { target: 'prod' };
    const directDefinition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      blocks: [
        {
          kind: 'action',
          id: 'step-direct',
          actionId: qualifiedId,
          input: { target: { kind: 'literal', value: 'prod' } },
        },
      ],
    });
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition: directDefinition,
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
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async id => id === qualifiedId
          ? { inputSchema: StrictJsonValueSchema.parse(definitionSpec.inputSchema), outputSchema: StrictJsonValueSchema.parse(definitionSpec.outputSchema), secretInputPaths: [] }
          : null,
      },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const operation = WorkflowApprovedOperationV1Schema.parse({
      parent: { actionId: 'workflow.trigger.add', input: {
        target: { kind: 'inline', definition: StrictJsonValueSchema.parse(directDefinition) },
        project: { machineId, directory: '/repo' },
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
        actionApproval: 'automatic',
      } },
      approvedBy: { accountId },
      steps: [{ actionId: qualifiedId, input: stepInput }],
    });
    const directAccepted = { ...materialized.snapshot, approvedOperation: operation };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: directActionRunId },
      acceptedSnapshot: directAccepted,
    }));
    const origin = {
      kind: 'automation' as const,
      automationId: 'auto-1',
      cause: {
        kind: 'trigger' as const, triggerKind: 'schedule' as const, triggerId: AutomationTriggerIdSchema.parse('trig-1'),
        triggerRevision: 0, occurrenceKey: deriveAutomationOccurrenceKeyV1({
          triggerId: 'trig-1', evidence: { v: 1, kind: 'schedule', scheduledFor: 1 },
        }), occurredAt: 1, evidence: { scheduledFor: 1 },
      },
    };
    const directStorage = createWorkflowRunStorageTestkit({
      runId: directActionRunId,
      machineId,
      accountId,
      state: 'claimed',
      origin,
      acceptedEnvelope,
    });
    const directRootId = 'root-direct-0';
    const checkpoint = {
      kind: 'happier.workflow-checkpoint.v1' as const,
      rootRecordId: directRootId,
      nextSequence: '1',
      frontier: { nextBlockOrdinal: 0, paused: false },
    };
    const directInit = await directStorage.execute({
      operation: 'initialize',
      runId: directActionRunId,
      parentAttempt: 0,
      expectedRevision: 0,
      checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId: directActionRunId },
        checkpoint,
      })),
      rootInvocation: {
        id: directRootId,
        contentEnvelope: sealProgress({
          runId: directActionRunId, recordId: directRootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
          progress: {
            kind: 'happier.workflow-progress.v1',
            blockKind: 'root',
            attempt: '0',
            invocationPath: { blockId: '$root', scope: [] },
            logicalInvocationRecordId: directRootId,
          },
        }),
      },
      rootLifecycle: 'running',
    }) as { run: { revision: number } };
    const directStore = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId: directActionRunId,
      parentAttempt: 0,
      rootRecordId: directRootId,
      checkpoint,
      encryption,
      storage: directStorage,
      revision: directStorage.run().revision,
      authoredDefinition: directAccepted.authoredDefinition,
      definition: directAccepted.definition,
    });
    const directReaderCalls: Array<{ operation: string }> = [];
    const directReader = createWorkflowApprovedOperationReader({
      storage: {
        execute: async (op, opts) => {
          directReaderCalls.push({ operation: op.operation });
          return directStorage.execute(op, opts);
        },
      },
      nativeAccountId: accountId,
      resolveEncryption: async () => encryption,
    });
    let directEffects = 0;
    const directExecutor = createActionExecutor({
      listContributedActionDefinitions: () => [definitionSpec],
      readContributedActionSchemas: async id => id === qualifiedId
        ? { inputSchema: definitionSpec.inputSchema, outputSchema: definitionSpec.outputSchema }
        : null,
      readApprovedOperation: req => req.runId ? directReader({ ...req, runId: req.runId }) : Promise.resolve(null),
      invokeContributedAction: async req => {
        const approvedOperation = readHostReviewedChildOperationV1(req.context, qualifiedId, req.input);
        if (resolveActionApprovalRouting({
          actionId: directPrepareActionId,
          profileActionId: qualifiedId,
          spec: getActionSpec(directPrepareActionId),
          settings: normalizeActionsSettingsV1({ v: 1, actions: {} }),
          context: req.context,
          defaultSafety: definitionSpec.safety,
          defaultConfirmation: definitionSpec.safety === 'danger',
          input: req.input,
          approvedOperation,
        }).required) {
          return { ok: false, errorCode: 'approval_required', error: 'approval_required' };
        }
        directEffects++;
        return { ok: true, result: { ok: true } };
      },
    });
    const directCoordinator = createWorkflowCoordinator({
      store: directStore,
      rootInvocationRecordId: directRootId,
      executeStep: async () => ({ kind: 'completed', result: 'ok' }),
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      action: {
        executor: directExecutor,
        buildContext: async exec => ({
          surface: 'agent',
          authority: 'account_automation',
          runtimeAccountId: accountId,
          actionCaller: { kind: 'workflowRun', runId: exec.runId, authorization: exec.authorization },
          executionRunWorkflowRunId: exec.runId,
          callerPermissionMode: exec.authorization.admittedPermissionCeiling,
        }),
        prepareTargetAction: async actionId => actionId === qualifiedId ? { definition: definitionSpec } : { definition: null },
        observeRun: async () => { throw new Error('unexpected observeRun'); },
      },
    });
    const directResult = await directCoordinator.run({
      runId: directActionRunId,
      definition: directAccepted.definition,
      authoredDefinition: directAccepted.authoredDefinition,
      inputs: directAccepted.inputs,
      authorization: directAccepted.authorization,
      executionTarget: directAccepted.executionTarget,
      materializedLeaves: directAccepted.materializedLeaves,
      frozenChildren: directAccepted.frozenChildren,
      workDepth: directAccepted.workDepth,
      source: directAccepted.source,
      automationCause: origin.cause,
      hasApprovedOperation: true,
    });
    expect(directResult).toEqual({ state: 'succeeded' });
    expect(directEffects).toBe(1);
    expect(directReaderCalls.filter(c => c.operation === 'get')).toHaveLength(1);
    expect(directReaderCalls.filter(c => c.operation === 'invocations.get')).toHaveLength(1);
  });

  it('W7-13: loadInvocationsBatch fallback loads pending IDs concurrently via Promise.all while preserving order and errors', async () => {
    const runId = '00000000-0000-4000-8000-000000000713';
    const { storage, rootId, checkpoint, definition } = await seedRunWithChildren({
      runId,
      childCount: 5,
      childLifecycle: 'running',
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const deferreds: Array<() => void> = [];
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
          const res = await storage.execute(op, options);
          if (op.operation === 'invocations.list' && res && typeof res === 'object' && 'progressEnvelopesByInvocationId' in res) {
            return { ...(res as Record<string, unknown>), progressEnvelopesByInvocationId: {} };
          }
          if (op.operation === 'invocations.get' && typeof op.invocationId === 'string' && op.invocationId !== 'child-0' && op.invocationId.startsWith('child-')) {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise<void>(resolve => {
              deferreds.push(resolve);
              if (deferreds.length === 4) {
                for (const release of deferreds.splice(0)) release();
              } else {
                setTimeout(resolve, 25);
              }
            });
            inFlight -= 1;
          }
          return res;
        },
      },
    });

    const child0 = (await store.readByLogicalInvocation('child-0'))!;
    await store.commitFact({ key: child0.key, lifecycle: 'completed' });
    const rootKey = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
    const members = await store.listCurrentMembers(rootKey);
    expect(members.map(member => member.id)).toEqual(['child-0', 'child-1', 'child-2', 'child-3', 'child-4']);
    expect(maxInFlight).toBe(4);

    // Error propagation: a failing invocations.get in the fallback rejects the batch load.
    const failingRunId = '00000000-0000-4000-8000-00000000713e';
    const failingSeed = await seedRunWithChildren({
      runId: failingRunId,
      childCount: 5,
      childLifecycle: 'running',
    });
    const failingStore = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId: failingRunId,
      parentAttempt: 0,
      rootRecordId: failingSeed.rootId,
      checkpoint: failingSeed.checkpoint,
      encryption,
      revision: failingSeed.storage.run().revision,
      authoredDefinition: failingSeed.definition,
      definition: failingSeed.definition,
      storage: {
        execute: async (op, options) => {
          if (op.operation === 'invocations.get' && op.invocationId === 'child-2') {
            throw new Error('forced_get_failure');
          }
          const res = await failingSeed.storage.execute(op, options);
          if (op.operation === 'invocations.list' && res && typeof res === 'object' && 'progressEnvelopesByInvocationId' in res) {
            return { ...(res as Record<string, unknown>), progressEnvelopesByInvocationId: {} };
          }
          return res;
        },
      },
    });
    const failingChild0 = (await failingStore.readByLogicalInvocation('child-0'))!;
    await expect(failingStore.commitFact({ key: failingChild0.key, lifecycle: 'completed' })).rejects.toThrow('forced_get_failure');
  });

  it('container result materialization and result-source walk batch child reads with and without a progress projection', async () => {
    const childCount = 20;
    const makeContainerRun = async (runId: string) => {
      const seed = await seedRunWithChildren({
        runId,
        childCount,
      });
      const rootRow = seed.storage.rowById(seed.rootId)!;
      const rootEnvelope = sealProgress({
        runId,
        recordId: seed.rootId,
        sequence: '0',
        parentRecordId: null,
        memberOrdinal: '0',
        attempt: '0',
        progress: {
          kind: 'happier.workflow-progress.v1',
          blockKind: 'root',
          attempt: '0',
          invocationPath: { blockId: '$root', scope: [] },
          logicalInvocationRecordId: seed.rootId,
          container: { kind: 'body', nextBlockOrdinal: String(childCount) },
          containerResult: { kind: 'container', containerRecordId: seed.rootId },
          stepProgress: { completed: childCount, skipped: 0, total: childCount },
        },
      });
      await seed.storage.execute({
        operation: 'invocations.fact',
        runId,
        parentAttempt: 0,
        accountCurrentness: encryption.witness,
        invocationId: seed.rootId,
        invocationAttempt: '0',
        expectedLifecycle: rootRow.index.lifecycle,
        expectedContentRevision: rootRow.index.contentRevision,
        lifecycle: 'completed',
        contentEnvelope: rootEnvelope,
      });
      for (let idx = 0; idx < childCount; idx += 1) {
        const recordId = `child-${idx}`;
        const row = seed.storage.rowById(recordId)!;
        await seed.storage.execute({
          operation: 'invocations.fact',
          runId,
          parentAttempt: 0,
          accountCurrentness: encryption.witness,
          invocationId: recordId,
          invocationAttempt: '0',
          expectedLifecycle: row.index.lifecycle,
          expectedContentRevision: row.index.contentRevision,
          lifecycle: 'completed',
          contentEnvelope: sealProgress({
            runId,
            recordId,
            sequence: String(idx + 1),
            parentRecordId: seed.rootId,
            memberOrdinal: String(idx),
            attempt: '0',
            progress: {
              kind: 'happier.workflow-progress.v1',
              blockKind: 'step',
              attempt: '0',
              invocationPath: { blockId: `step-${idx}`, scope: [] },
              logicalInvocationRecordId: recordId,
              result: `val-${idx}`,
            },
          }),
        });
      }
      return seed;
    };

    // Case 1: WITHOUT a progress projection on the parent (cold store -> invocations.list with progressEnvelopes: true).
    const coldSeed = await makeContainerRun('00000000-0000-4000-8000-000000000f01');
    const coldOps: string[] = [];
    const coldStore = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId: '00000000-0000-4000-8000-000000000f01',
      parentAttempt: 0,
      rootRecordId: coldSeed.rootId,
      checkpoint: coldSeed.checkpoint,
      encryption,
      revision: coldSeed.storage.run().revision,
      authoredDefinition: coldSeed.definition,
      definition: coldSeed.definition,
      storage: {
        execute: async (op, options) => {
          coldOps.push(op.operation);
          return await coldSeed.storage.execute(op, options);
        },
      },
    });
    const coldRoot = (await coldStore.readByLogicalInvocation(coldSeed.rootId))!;
    coldOps.length = 0;
    const coldResult = await materializeWorkflowContainerResult(coldRoot, coldStore);
    expect(coldResult).toEqual(Object.fromEntries(Array.from({ length: childCount }, (_, idx) => [`step-${idx}`, `val-${idx}`])));
    expect(coldOps.filter(op => op === 'invocations.list')).toHaveLength(1);
    expect(coldOps.filter(op => op === 'invocations.get')).toHaveLength(0);

    // Case 2: WITH an existing progress projection on the parent (unopened children loaded via one batch instead of N gets).
    const warmSeed = await makeContainerRun('00000000-0000-4000-8000-000000000f02');
    const warmOps: string[] = [];
    const warmStore = await DurableWorkflowCoordinatorStore.load({
      accountId,
      runId: '00000000-0000-4000-8000-000000000f02',
      parentAttempt: 0,
      rootRecordId: warmSeed.rootId,
      checkpoint: warmSeed.checkpoint,
      encryption,
      revision: warmSeed.storage.run().revision,
      authoredDefinition: warmSeed.definition,
      definition: warmSeed.definition,
      storage: {
        execute: async (op, options) => {
          warmOps.push(op.operation);
          return await warmSeed.storage.execute(op, options);
        },
      },
    });
    const warmRoot = (await warmStore.readByLogicalInvocation(warmSeed.rootId))!;
    // Populate progressMembers without opening child content first (openContent=false).
    await warmStore.listCurrentMembers(warmRoot.key, false);
    warmOps.length = 0;
    const warmResult = await materializeWorkflowContainerResult(warmRoot, warmStore);
    expect(warmResult).toEqual(Object.fromEntries(Array.from({ length: childCount }, (_, idx) => [`step-${idx}`, `val-${idx}`])));
    expect(warmOps.filter(op => op === 'invocations.get')).toHaveLength(0);
    expect(warmOps.length).toBeLessThanOrEqual(1);

    // Case 3: executionSeed proxy forwards openContent=true to base.listCurrentMembers.
    const proxyListCalls: Array<[string, boolean | undefined]> = [];
    const baseStore = createInMemoryWorkflowCoordinatorStore();
    const origList = baseStore.listCurrentMembers.bind(baseStore);
    const wrappedStore: typeof baseStore = {
      ...baseStore,
      listCurrentMembers: async (parentKey: string, openContent?: boolean) => {
        proxyListCalls.push([parentKey, openContent]);
        return await origList(parentKey, openContent);
      },
    };
    const rootKey = workflowInvocationKey({ runId: 'run-seed', blockId: '$root', scope: [], attempt: 0 });
    const execSeed = await prepareWorkflowExecutionSeed({
      executionSeed: {
        kind: 'run_from',
        fromOccurrencePath: { blockId: 'step-0', scope: [] },
      } as never,
      runId: 'run-seed',
      definition: coldSeed.definition,
      frozenChildren: {},
      inputs: {},
      store: wrappedStore,
      invocationKey: workflowInvocationKey,
    });
    await execSeed.results.listCurrentMembers(rootKey, true);
    expect(proxyListCalls).toContainEqual([rootKey, true]);
  });
});
