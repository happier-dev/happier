import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import {
  API_TOKEN_FULL_GRANT_V1,
  PrivateLabelReadV1Schema,
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
  materializeWorkflowAcceptedSnapshotV1,
  openWorkflowProgressSnapshotV1,
  parseWorkflowStoredContentEnvelopeV1,
  prepareWorkflowDestinationPublicationV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowAcceptedSnapshotV1,
  type WorkflowRunDestinationProgressV1,
  type WorkflowRunStorageOperation,
} from '@happier-dev/protocol';
import {
  ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import {
  createWorkflowCoordinator,
  WorkflowControlBoundary,
  workflowInvocationKey,
} from './coordinator';
import { DurableWorkflowCoordinatorStore } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { WorkflowStepProgress } from './stepProgress';
import { createCredentialedWorkflowAcceptedAuthorizationCurrentness } from './daemonRuntime';

const accountId = 'account-r7-perf';
const machineId = 'machine-r7-perf';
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

async function seedDurableCoordinator(params: Readonly<{
  runId: string;
  definition: ReturnType<typeof WorkflowDefinitionV1Schema.parse>;
  destinations?: readonly WorkflowRunDestinationProgressV1[];
}>) {
  const materialized = await materializeWorkflowAcceptedSnapshotV1({
    definition: params.definition,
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
    state: 'running',
  });
  const rootId = `root-${params.runId}`;
  const checkpoint = {
    kind: 'happier.workflow-checkpoint.v1' as const,
    rootRecordId: rootId,
    nextSequence: '1',
    frontier: { nextBlockOrdinal: 0, paused: false },
  };
  const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId: params.runId },
    checkpoint,
  }));
  const rootProgress = WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1',
    blockKind: 'root',
    attempt: '0',
    invocationPath: { blockId: '$root', scope: [] },
    logicalInvocationRecordId: rootId,
    stepProgress: {
      completed: 0,
      skipped: 0,
      total: params.definition.blocks.length,
      ...(params.destinations ? { destinations: [...params.destinations] } : {}),
    },
  });
  const rootPub = prepareWorkflowDestinationPublicationV1({
    accountId,
    runId: params.runId,
    mode: 'plain',
    progress: rootProgress,
  });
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
        progress: rootPub.progress,
      }),
      ...(rootPub.destinationWrites.length ? { destinationWrites: rootPub.destinationWrites } : {}),
    },
    rootLifecycle: 'running',
  });

  const store = await DurableWorkflowCoordinatorStore.load({
    accountId,
    runId: params.runId,
    parentAttempt: 0,
    rootRecordId: rootId,
    checkpoint,
    encryption,
    storage,
    revision: storage.run().revision,
    authoredDefinition: params.definition,
    definition: params.definition,
    ...(params.destinations ? { destinations: [...params.destinations] } : {}),
  });

  return { storage, store, rootId, checkpoint, snapshot: materialized.snapshot };
}

function runFromSnapshot(
  coordinator: ReturnType<typeof createWorkflowCoordinator>,
  runId: string,
  snapshot: WorkflowAcceptedSnapshotV1,
) {
  return coordinator.run({
    runId,
    source: snapshot.source,
    definition: snapshot.definition,
    authoredDefinition: snapshot.authoredDefinition,
    inputs: snapshot.inputs,
    executionTarget: snapshot.executionTarget,
    materializedLeaves: snapshot.materializedLeaves,
    frozenChildren: snapshot.frozenChildren,
    workDepth: snapshot.workDepth,
    authorization: snapshot.authorization,
  });
}

describe('W04: monotonic parent frontier folding after batched frame admission', () => {
  it('folds K=4 concurrent parallel branch frontier advances into 1 container commit instead of K serial writes', async () => {
    const runId = '00000000-0000-4000-8000-000000000401';
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [
        {
          kind: 'parallel',
          id: 'fanout',
          failurePolicy: 'fail_stop',
          branches: [0, 1, 2, 3].map((i) => ({
            id: `branch-${i}`,
            blocks: [{ kind: 'step', id: `step-${i}`, document: { text: `B${i}`, references: [], attachments: [] } }],
          })),
        },
      ],
    });
    const { store, rootId, snapshot } = await seedDurableCoordinator({ runId, definition });

    const parallelFrontierWrites: string[] = [];
    const origCommitFact = store.commitFact.bind(store);
    store.commitFact = async (fact) => {
      if (fact.container?.kind === 'parallel' && fact.lifecycle === 'running') {
        parallelFrontierWrites.push(fact.container.nextBranchOrdinal);
      }
      return await origCommitFact(fact);
    };

    let nextId = 1;
    const coordinator = createWorkflowCoordinator({
      store,
      rootInvocationRecordId: rootId,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      allocateInvocationRecordId: () => `rec-${nextId++}`,
      executeStep: async ({ step }) => ({ kind: 'completed', result: `ok:${step.id}` }),
    });
    const outcome = await runFromSnapshot(coordinator, runId, snapshot);
    expect(outcome.state).toBe('succeeded');
    expect(parallelFrontierWrites).toEqual(['4']);
  });

  it('folds K=4 concurrent parallel items-loop frontier advances into 1 container commit instead of K serial writes', async () => {
    const runId = '00000000-0000-4000-8000-000000000402';
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [
        {
          kind: 'loop',
          id: 'items-loop',
          repetition: {
            kind: 'items',
            items: { kind: 'literal', value: ['a', 'b', 'c', 'd'] },
            execution: 'parallel',
            maxConcurrent: 4,
            failurePolicy: 'fail_stop',
          },
          body: [{ kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] } }],
        },
      ],
    });
    const { store, rootId, snapshot } = await seedDurableCoordinator({ runId, definition });

    const loopFrontierWrites: string[] = [];
    const origCommitFact = store.commitFact.bind(store);
    store.commitFact = async (fact) => {
      if (fact.container?.kind === 'loop' && fact.lifecycle === 'running') {
        loopFrontierWrites.push(fact.container.nextMemberIndex);
      }
      return await origCommitFact(fact);
    };

    let nextId = 1;
    const coordinator = createWorkflowCoordinator({
      store,
      rootInvocationRecordId: rootId,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      allocateInvocationRecordId: () => `rec-${nextId++}`,
      executeStep: async ({ step }) => ({ kind: 'completed', result: `ok:${step.id}` }),
    });
    const outcome = await runFromSnapshot(coordinator, runId, snapshot);
    expect(outcome.state).toBe('succeeded');
    expect(loopFrontierWrites).toEqual(['4']);
  });

  it('preserves occupied capacity: maxConcurrent=2 only advances frontier to 2 before queued branches acquire capacity', async () => {
    const runId = '00000000-0000-4000-8000-000000000403';
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [
        {
          kind: 'parallel',
          id: 'capped',
          maxConcurrent: 2,
          failurePolicy: 'fail_stop',
          branches: [0, 1, 2, 3].map((i) => ({
            id: `b-${i}`,
            blocks: [{ kind: 'step', id: `s-${i}`, document: { text: `S${i}`, references: [], attachments: [] } }],
          })),
        },
      ],
    });
    const { store, rootId, snapshot } = await seedDurableCoordinator({ runId, definition });

    const frontierWrites: string[] = [];
    const origCommitFact = store.commitFact.bind(store);
    store.commitFact = async (fact) => {
      if (fact.container?.kind === 'parallel' && fact.lifecycle === 'running') {
        frontierWrites.push(fact.container.nextBranchOrdinal);
      }
      return await origCommitFact(fact);
    };

    let releaseFirstWave!: () => void;
    const firstWaveGate = new Promise<void>((resolve) => { releaseFirstWave = resolve; });
    let firstWaveEntered = 0;
    let frontierWritesAtWave1: string[] = [];

    let nextId = 1;
    const coordinator = createWorkflowCoordinator({
      store,
      rootInvocationRecordId: rootId,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      allocateInvocationRecordId: () => `rec-${nextId++}`,
      executeStep: async ({ step }) => {
        firstWaveEntered += 1;
        if (firstWaveEntered === 2) {
          frontierWritesAtWave1 = [...frontierWrites];
          releaseFirstWave();
        }
        if (step.id === 's-0' || step.id === 's-1') {
          await firstWaveGate;
        }
        return { kind: 'completed', result: 'ok' };
      },
    });

    const outcome = await runFromSnapshot(coordinator, runId, snapshot);
    expect(outcome.state).toBe('succeeded');
    expect(frontierWritesAtWave1).toEqual(['2']);
    expect(frontierWrites[0]).toBe('2');
    expect(frontierWrites.at(-1)).toBe('4');
  });

  it('negative: Pause/Stop rejection on folded frontier commit does not advance committed frontier and propagates control boundary', async () => {
    const runId = '00000000-0000-4000-8000-000000000404';
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [
        {
          kind: 'parallel',
          id: 'pausable',
          failurePolicy: 'fail_stop',
          branches: [0, 1, 2].map((i) => ({
            id: `b-${i}`,
            blocks: [{ kind: 'step', id: `s-${i}`, document: { text: `S${i}`, references: [], attachments: [] } }],
          })),
        },
      ],
    });
    const { store, rootId, snapshot } = await seedDurableCoordinator({ runId, definition });

    let pauseOnce = true;
    const frontierAttempts: string[] = [];
    const origCommitFact = store.commitFact.bind(store);
    store.commitFact = async (fact) => {
      if (fact.container?.kind === 'parallel' && fact.lifecycle === 'running') {
        frontierAttempts.push(fact.container.nextBranchOrdinal);
        if (pauseOnce) {
          pauseOnce = false;
          throw new WorkflowControlBoundary('paused');
        }
      }
      return await origCommitFact(fact);
    };

    let nextId = 1;
    const coordinator = createWorkflowCoordinator({
      store,
      rootInvocationRecordId: rootId,
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      allocateInvocationRecordId: () => `rec-${nextId++}`,
      executeStep: async () => ({ kind: 'completed', result: 'ok' }),
    });

    const pausedOutcome = await runFromSnapshot(coordinator, runId, snapshot);
    expect(pausedOutcome.state).toBe('paused');
    expect(frontierAttempts).toEqual(['3']);

    const resumedOutcome = await runFromSnapshot(coordinator, runId, snapshot);
    expect(resumedOutcome.state).toBe('succeeded');
    expect(frontierAttempts).toEqual(['3', '3']);
  });
});

describe('W05: step progress preview reuse and exact changed ordinals', () => {
  it('preview carries exact changedDestinationOrdinals and commitPreview reuses the acknowledged destinations vector without double-cloning', () => {
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: Array.from({ length: 8 }, (_, idx) => ({
        kind: 'step',
        id: `step-${idx}`,
        document: { text: `Step ${idx}`, references: [], attachments: [] },
      })),
    });
    const destinations: WorkflowRunDestinationProgressV1[] = Array.from({ length: 8 }, (_, idx) => ({
      sourceKey: '$root',
      blockId: `step-${idx}`,
      sessionIds: [],
    }));
    const tracker = new WorkflowStepProgress({ definition, destinations });

    const runId = '00000000-0000-4000-8000-000000000501';
    const index = {
      id: 'inv-3',
      runId,
      sequence: '4',
      parentRecordId: 'root-0',
      memberOrdinal: '3',
      attempt: '0',
      lifecycle: 'running' as const,
      contentRevision: '1',
      createdAt: new Date(1).toISOString(),
      updatedAt: new Date(1).toISOString(),
    };
    const progress = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1',
      blockKind: 'step',
      attempt: '0',
      invocationPath: { blockId: 'step-3', scope: [] },
      logicalInvocationRecordId: 'inv-3',
    });
    const record = {
      key: workflowInvocationKey({ runId, blockId: 'step-3', scope: [], attempt: 0 }),
      recordId: 'inv-3',
      sequence: '4',
      contentRevision: '1',
      blockKind: 'step' as const,
      logicalInvocationRecordId: 'inv-3',
      runId,
      blockId: 'step-3',
      memberOrdinal: '3',
      path: { blockId: 'step-3', scope: [] },
      attempt: 0,
      acceptedAtMs: 1,
      lifecycle: 'running' as const,
    };

    const preview = tracker.preview(index, progress, record, true);
    expect(preview.changed).toBe(true);
    if (!preview.changed) throw new Error('expected changed preview');
    expect(preview.changedDestinationOrdinals).toEqual([3]);

    const applied = tracker.commitPreview(preview);
    expect(applied).toBe(true);
    // Exact same destinations array reference — no second clone!
    expect(tracker.project().destinations).toBe(preview.stepProgress.destinations);
    expect(tracker.project().destinations?.[3]?.observation?.lifecycle).toBe('running');
  });

  it('negative: commitPreview refuses a stale CAS basis after an intervening observation and fallback remember preserves both', () => {
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: [0, 1].map((idx) => ({
        kind: 'step',
        id: `step-${idx}`,
        document: { text: `Step ${idx}`, references: [], attachments: [] },
      })),
    });
    const destinations: WorkflowRunDestinationProgressV1[] = [0, 1].map((idx) => ({
      sourceKey: '$root',
      blockId: `step-${idx}`,
      sessionIds: [],
    }));
    const tracker = new WorkflowStepProgress({ definition, destinations });
    const runId = '00000000-0000-4000-8000-000000000502';
    const make = (idx: number) => ({
      index: {
        id: `inv-${idx}`,
        runId,
        sequence: String(idx + 1),
        parentRecordId: 'root-0',
        memberOrdinal: String(idx),
        attempt: '0',
        lifecycle: 'running' as const,
        contentRevision: '1',
        createdAt: new Date(1).toISOString(),
        updatedAt: new Date(1).toISOString(),
      },
      progress: WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1',
        blockKind: 'step',
        attempt: '0',
        invocationPath: { blockId: `step-${idx}`, scope: [] },
        logicalInvocationRecordId: `inv-${idx}`,
      }),
      record: {
        key: workflowInvocationKey({ runId, blockId: `step-${idx}`, scope: [], attempt: 0 }),
        recordId: `inv-${idx}`,
        sequence: String(idx + 1),
        contentRevision: '1',
        blockKind: 'step' as const,
        logicalInvocationRecordId: `inv-${idx}`,
        runId,
        blockId: `step-${idx}`,
        memberOrdinal: String(idx),
        path: { blockId: `step-${idx}`, scope: [] },
        attempt: 0,
        acceptedAtMs: 1,
        lifecycle: 'running' as const,
      },
    });
    const a = make(0);
    const b = make(1);
    const previewA = tracker.preview(a.index, a.progress, a.record, true);
    expect(previewA.changed).toBe(true);
    if (!previewA.changed) throw new Error('expected changed preview');

    // Intervening mutation advances the tracker's CAS basis.
    tracker.remember(b.index, b.progress, b.record, true, true);
    expect(tracker.commitPreview(previewA)).toBe(false);

    // Fallback remember preserves both step-0 and step-1 observations.
    tracker.remember(a.index, a.progress, a.record, true, true);
    const projected = tracker.project().destinations!;
    expect(projected[0]?.observation?.lifecycle).toBe('running');
    expect(projected[1]?.observation?.lifecycle).toBe('running');
  });

  it('folded durable commit writes only the exact changed destination ordinal and preserves authenticated digest across conflict rebase', async () => {
    const runId = '00000000-0000-4000-8000-000000000503';
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: Array.from({ length: 6 }, (_, idx) => ({
        kind: 'step',
        id: `step-${idx}`,
        document: { text: `Step ${idx}`, references: [], attachments: [] },
      })),
    });
    const destinations: WorkflowRunDestinationProgressV1[] = Array.from({ length: 6 }, (_, idx) => ({
      sourceKey: '$root',
      blockId: `step-${idx}`,
      sessionIds: [],
    }));
    const { storage, store, rootId } = await seedDurableCoordinator({ runId, definition, destinations });

    // Admit step-2 as pending, then transition to running (triggers folded root progress write).
    const stepKey = workflowInvocationKey({ runId, blockId: 'step-2', scope: [], attempt: 0 });
    await store.ensureIntent({
      key: stepKey,
      recordId: 'inv-step-2',
      runId,
      blockId: 'step-2',
      blockKind: 'step',
      parentKey: workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 }),
      memberOrdinal: '2',
      path: { blockId: 'step-2', scope: [] },
      attempt: 0,
      acceptedAtMs: Date.now(),
      lifecycle: 'pending',
    });

    // Ensure step progress reconstruction is initialized as in coordinator startup.
    await store.refreshStepProgress();
    const callsBefore = storage.calls.length;
    await store.commitFact({ key: stepKey, lifecycle: 'running' });
    const factCall = storage.calls.slice(callsBefore).find((call) => call.operation === 'invocations.fact');
    expect(factCall).toMatchObject({ rootProgress: { destinationWrites: [expect.objectContaining({ ordinal: 2 })] } });

    // Verify authenticated snapshot digest opens cleanly.
    const rootRow = storage.rowById(rootId)!;
    const opened = openWorkflowProgressSnapshotV1({
      mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(rootRow.contentEnvelope),
      binding: {
        v: 1,
        purpose: 'invocation_progress',
        accountId,
        runId,
        recordId: rootRow.index.id,
        sequence: rootRow.index.sequence,
        parentRecordId: null,
        memberOrdinal: rootRow.index.memberOrdinal,
        attempt: rootRow.index.attempt,
      },
      destinationEnvelopes: rootRow.destinationEnvelopes,
    });
    expect(opened.kind).toBe('available');
    if (opened.kind === 'available') {
      expect(opened.content.stepProgress?.destinations?.[2]?.observation?.lifecycle).toBe('running');
    }
  });
});

describe('W08: exact API-token currentness projection with strict per-admission revocation', () => {
  const tokenId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
  const makeTokenSummary = (expiresAt: string | null = null) => ({
    tokenId,
    label: PrivateLabelReadV1Schema.parse({ content: { t: 'plain', v: 'workflow' }, recipientEnvelope: null }),
    displayPrefix: 'hap_v1_8f250f0e',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: null,
    expiresAt,
    hasEncryptionAccess: false,
    hasUnattendedTeamAccess: false,
    grant: API_TOKEN_FULL_GRANT_V1,
    parentTokenId: null,
    activeChildCount: 0,
    embedConfig: null,
  });

  it('projects the exact tokenId at the currentness authority and enforces per-admission revocation between steps', async () => {
    const endpoint = 'http://127.0.0.1:43199';
    const bodies: unknown[] = [];
    let revoked = false;
    const request = vi.spyOn(axios, 'request').mockImplementation(async (config) => {
      const url = new URL(String(config.url));
      expect(url.origin).toBe(endpoint);
      expect(url.pathname).toBe(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1);
      bodies.push(config.data);
      return { status: 200, data: { tokens: revoked ? [] : [makeTokenSummary()] } };
    });
    try {
      const current = createCredentialedWorkflowAcceptedAuthorizationCurrentness({
        credentials: { token: 'token', encryption: null },
        accountId: 'account-1',
        serverHttpBaseUrl: endpoint,
      });
      const authorization = {
        admittedPermissionCeiling: 'default' as const,
        principal: { kind: 'api' as const, accountId: 'account-1', principalId: 'account-1', credentialId: tokenId },
      };

      // Step 1 admission: projects exact tokenId and succeeds.
      await expect(current({ authorization })).resolves.toBe(true);
      // A Run can be started with a limited child token, which the Home lists only on request.
      expect(bodies).toEqual([{ includeChildren: true, tokenId }]);

      // Revoke between step 1 and step 2: step 2 MUST re-check and fail closed (no cross-step cache!).
      revoked = true;
      await expect(current({ authorization })).resolves.toBe(false);
      expect(bodies).toEqual([{ includeChildren: true, tokenId }, { includeChildren: true, tokenId }]);
    } finally {
      request.mockRestore();
    }
  });

  it('falls back cleanly to unfiltered list when an older server rejects optional tokenId with invalid_request', async () => {
    const endpoint = 'http://127.0.0.1:43198';
    const bodies: unknown[] = [];
    const request = vi.spyOn(axios, 'request').mockImplementation(async (config) => {
      bodies.push(config.data);
      const payload = config.data as Record<string, unknown>;
      if ('tokenId' in payload) {
        return { status: 400, data: { error: 'invalid_request' } };
      }
      return { status: 200, data: { tokens: [makeTokenSummary()] } };
    });
    try {
      const current = createCredentialedWorkflowAcceptedAuthorizationCurrentness({
        credentials: { token: 'token', encryption: null },
        accountId: 'account-1',
        serverHttpBaseUrl: endpoint,
      });
      const authorization = {
        admittedPermissionCeiling: 'default' as const,
        principal: { kind: 'api' as const, accountId: 'account-1', principalId: 'account-1', credentialId: tokenId },
      };

      await expect(current({ authorization })).resolves.toBe(true);
      expect(bodies).toEqual([{ includeChildren: true, tokenId }, {}]);
    } finally {
      request.mockRestore();
    }
  });
});
