import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  materializeWorkflowAcceptedSnapshotV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
} from '@happier-dev/protocol';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const custodyTracker = vi.hoisted(() => ({
  writeActive: 0,
  writePeak: 0,
  trackWrites: false,
}));

vi.mock('../privateBearerFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../privateBearerFile')>();
  return {
    ...actual,
    writePrivateOwnerFile: async (...args: Parameters<typeof actual.writePrivateOwnerFile>) => {
      if (custodyTracker.trackWrites) {
        custodyTracker.writeActive += 1;
        custodyTracker.writePeak = Math.max(custodyTracker.writePeak, custodyTracker.writeActive);
        await delay(20);
        try {
          return await actual.writePrivateOwnerFile(...args);
        } finally {
          custodyTracker.writeActive -= 1;
        }
      }
      return await actual.writePrivateOwnerFile(...args);
    },
  };
});

import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createWorkflowRunRecoveryReader } from './recovery';
import { retainWorkflowInitialTriggerCredentials } from './requesterCustody';

const accountId = 'acct-w84';
const machineId = 'mach-w84';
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

async function seedCancelledRun(runId: string, childCount: number) {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: [],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: Array.from({ length: childCount }, (_, idx) => ({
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
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: materialized.snapshot,
  }));
  const storage = createWorkflowRunStorageTestkit({
    runId,
    machineId,
    origin: { kind: 'direct' },
    acceptedEnvelope,
    state: 'claimed',
  });
  const rootId = `${runId}-root`;
  const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    checkpoint: {
      kind: 'happier.workflow-checkpoint.v1',
      rootRecordId: rootId,
      nextSequence: String(childCount + 1),
      frontier: { nextBlockOrdinal: 0, paused: false },
    },
  }));
  await storage.execute({
    operation: 'initialize',
    runId,
    expectedRevision: 0,
    checkpointEnvelope,
    rootInvocation: {
      id: rootId,
      contentEnvelope: sealProgress({
        runId,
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
    rootLifecycle: 'running',
  });
  await storage.execute({
    operation: 'invocations.admit',
    runId,
    parentAttempt: 0,
    accountCurrentness: encryption.witness,
    expectedRevision: storage.run().revision,
    checkpointEnvelope,
    invocations: Array.from({ length: childCount }, (_, idx) => {
      const recordId = `${runId}-child-${idx}`;
      return {
        id: recordId,
        sequence: String(idx + 1),
        parentRecordId: rootId,
        memberOrdinal: String(idx),
        contentEnvelope: sealProgress({
          runId,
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
    runId,
    parentAttempt: 0,
    accountCurrentness: encryption.witness,
    expectedRevision: storage.run().revision,
    state: 'cancelled',
    checkpointEnvelope,
    custodyState: 'pending',
  });
  const current = await storage.execute({ operation: 'get', runId }) as { run: unknown };
  return { storage, run: current.run };
}

describe('W84 CLI workflows & reviews cost contracts', () => {
  afterEach(() => {
    custodyTracker.writeActive = 0;
    custodyTracker.writePeak = 0;
    custodyTracker.trackWrites = false;
  });

  it('recovers multiple pending runs on a recovery page concurrently in createWorkflowRunRecoveryReader', async () => {
    const runCount = 5;
    const seeded = await Promise.all(Array.from({ length: runCount }, (_, i) => seedCancelledRun(`run-w84-${i}`, 1)));
    const byRunId = new Map(seeded.map((entry, i) => [`run-w84-${i}`, entry]));

    let censusActive = 0;
    let censusPeak = 0;

    const reader = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      resolveAccountEncryption: async () => ({
        kind: 'available',
        witness: encryption.witness,
      }) as never,
      reconcileInvocation: async () => ({ kind: 'cancelled' }),
      storage: {
        execute: async (input: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
          if (input.operation === 'recovery.list') {
            return {
              candidates: seeded.map((entry) => ({
                run: entry.run,
                parentAttempt: 0,
              })),
            };
          }
          const runId = String(input.runId);
          if (input.operation === 'run-key.census') {
            censusActive += 1;
            censusPeak = Math.max(censusPeak, censusActive);
            await delay(20);
            censusActive -= 1;
            return {
              runId,
              ownerAccountId: accountId,
              access: 'owner',
              encryptionMode: 'plain',
              dataEncryptionKey: null,
              callerDataEncryptionKey: null,
              visibleTeamId: null,
              ownerAccountCurrentness: encryption.witness,
              recipients: [],
            };
          }
          return await byRunId.get(runId)!.storage.execute(input as never, opts);
        },
      },
    });

    await reader('startup');
    expect(censusPeak).toBeGreaterThanOrEqual(4);
  });

  it('prefetches uninlined invocations concurrently in recoverInvocationCustody', async () => {
    const runId = 'run-prefetch-w84';
    const childCount = 6;
    const { storage, run } = await seedCancelledRun(runId, childCount);

    let getActive = 0;
    let getPeak = 0;

    const reader = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      resolveAccountEncryption: async () => ({
        kind: 'available',
        witness: encryption.witness,
      }) as never,
      reconcileInvocation: async () => ({ kind: 'cancelled' }),
      storage: {
        execute: async (input: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
          if (input.operation === 'recovery.list') {
            return { candidates: [{ run, parentAttempt: 0 }] };
          }
          if (input.operation === 'run-key.census') {
            return {
              runId,
              ownerAccountId: accountId,
              access: 'owner',
              encryptionMode: 'plain',
              dataEncryptionKey: null,
              callerDataEncryptionKey: null,
              visibleTeamId: null,
              ownerAccountCurrentness: encryption.witness,
              recipients: [],
            };
          }
          if (input.operation === 'invocations.list') {
            const res = await storage.execute(input as never, opts) as Record<string, unknown>;
            return { ...res, progressEnvelopesByInvocationId: {} };
          }
          if (input.operation === 'invocations.get') {
            getActive += 1;
            getPeak = Math.max(getPeak, getActive);
            await delay(20);
            try {
              return await storage.execute(input as never, opts);
            } finally {
              getActive -= 1;
            }
          }
          return await storage.execute(input as never, opts);
        },
      },
    });

    await reader('startup');
    expect(getPeak).toBeGreaterThanOrEqual(4);
  });

  it('retains multiple initial trigger custody bindings concurrently in retainWorkflowInitialTriggerCredentials', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w84-custody-init-'));
    try {
      custodyTracker.writeActive = 0;
      custodyTracker.writePeak = 0;
      custodyTracker.trackWrites = true;

      const retained = await retainWorkflowInitialTriggerCredentials({
        happyHomeDir: dir,
        attribution: {
          serverId: 'home',
          accountId: 'guest-w84',
          machineId: 'mach-w84',
          installationId: 'inst-w84',
        },
        credentials: { token: 'guest-tok', encryption: null },
        initialTriggers: Array.from({ length: 5 }, (_, i) => ({
          automationId: `11111111-1111-4111-8111-11111111110${i}`,
          enabled: true,
          assignments: [{ machineId: 'mach-w84', enabled: true }],
          triggers: [{ triggerId: `trig-init-${i}` as never, trigger: { enabled: true } }],
        })),
      });
      expect(custodyTracker.writePeak).toBeGreaterThanOrEqual(4);
      await retained.cleanupOnFailure();
    } finally {
      custodyTracker.trackWrites = false;
      await rm(dir, { recursive: true, force: true });
    }
  });

});
