import { describe, expect, it } from 'vitest';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1,
} from '@happier-dev/protocol';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';

import { createDeferred } from '@/testkit/async/deferred';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const accountId = 'account-w20-3';
const machineId = 'machine-w20-3';
const runId = '6b22c4a1-4b5a-4f42-9c31-1234567890ab';
const now = '2026-12-21T20:00:00.000Z';

function buildFixture(params: Readonly<{
  corruptSecond?: boolean;
  onUsageSettle: (observationId: string) => Promise<void> | void;
}>) {
  const rootId = '11111111-1111-4111-8111-111111111111';
  const invA = '22222222-2222-4222-8222-222222222201';
  const invB = '22222222-2222-4222-8222-222222222202';
  const definition: WorkflowDefinitionV1 = {
    version: 1,
    inputs: [],
    defaults: {},
    blocks: [
      { kind: 'action', id: 'query-a', actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: {} },
      { kind: 'action', id: 'query-b', actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: {} },
    ],
  };
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: {
      startedBy: 'trigger',
      definition,
      authoredDefinition: definition,
      workDepth: 0,
      metadata: null,
      frozenChildren: {},
      materializedLeaves: [
        {
          sourceKey: '$root',
          blockId: 'query-a',
          kind: 'action',
          actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
          actionInput: {},
          authoredWorkspace: { kind: 'inherit' },
          selection: {},
          executionTarget: { kind: 'session' },
        },
        {
          sourceKey: '$root',
          blockId: 'query-b',
          kind: 'action',
          actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
          actionInput: {},
          authoredWorkspace: { kind: 'inherit' },
          selection: {},
          executionTarget: { kind: 'session' },
        },
      ],
      source: { kind: 'automation', automationId: 'auto-paid-order' },
      inputs: {},
      machineId,
      executionTarget: { kind: 'session' },
      workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
      },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    },
  }));

  const kit = createWorkflowRunStorageTestkit({
    accountId,
    runId,
    machineId,
    now,
    origin: {
      kind: 'automation',
      automationId: 'auto-paid-order',
      cause: { kind: 'conversation', occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('A'.repeat(43)), occurredAt: 1_700_000_000_000 },
    },
    acceptedEnvelope,
  });

  const checkpoint = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    checkpoint: {
      kind: 'happier.workflow-checkpoint.v1',
      rootRecordId: rootId,
      nextSequence: '4',
      frontier: { nextBlockOrdinal: 2, paused: false },
    },
  }));

  const sealRoot = () => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
    progress: {
      kind: 'happier.workflow-progress.v1',
      blockKind: 'root',
      invocationPath: { blockId: '$root', scope: [] },
      attempt: '0',
      logicalInvocationRecordId: rootId,
    },
  }));

  const sealPaidAction = (recordId: string, blockId: string, sequence: string, memberOrdinal: string, obsId: string) =>
    serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId, sequence, parentRecordId: rootId, memberOrdinal, attempt: '0' },
      progress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'action',
        invocationPath: { blockId, scope: [] },
        attempt: '0',
        logicalInvocationRecordId: recordId,
        execution: {
          kind: 'action',
          actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
          actionRequestId: `req-${recordId}`,
          localInputId: `in-${recordId}`,
          input: {},
          output: {
            paidWorkSourceUsage: [{
              id: obsId,
              observedAt: 1_700_000_001_000,
              reportedCostUsd: 0.25,
            }],
          },
        },
      },
    }));

  const setup = async () => {
    await kit.execute({
      operation: 'initialize',
      runId,
      expectedRevision: 0,
      checkpointEnvelope: checkpoint,
      rootInvocation: { id: rootId, contentEnvelope: sealRoot() },
    });
    await kit.execute({
      operation: 'invocations.admit',
      runId,
      expectedRevision: kit.run().revision,
      checkpointEnvelope: checkpoint,
      invocations: [
        {
          id: invA,
          sequence: '1',
          parentRecordId: rootId,
          memberOrdinal: '0',
          lifecycle: 'completed',
          contentEnvelope: sealPaidAction(invA, 'query-a', '1', '0', 'bigquery:job-a'),
        },
        {
          id: invB,
          sequence: '2',
          parentRecordId: rootId,
          memberOrdinal: '1',
          lifecycle: 'completed',
          // Corrupt envelope binding when corruptSecond is set so readInvocationPage yields opened=null for B.
          contentEnvelope: params.corruptSecond
            ? JSON.stringify({ t: 'plain', v: { invalid: true } })
            : sealPaidAction(invB, 'query-b', '2', '1', 'bigquery:job-b'),
        },
      ],
    });
    await kit.execute({
      operation: 'transition',
      runId,
      parentAttempt: 0,
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      expectedRevision: kit.run().revision,
      state: 'cancelled',
      checkpointEnvelope: checkpoint,
      custodyState: 'pending',
    });
  };

  const storage: typeof kit = {
    ...kit,
    execute: async (operation, options) => {
      if (operation.operation === 'recovery.list') {
        return { candidates: kit.run().workflowCustodyState === 'pending' ? [{ run: kit.run(), parentAttempt: 0 }] : [] };
      }
      if (operation.operation === 'usage.settle') {
        await params.onUsageSettle(operation.observation.id);
        return { eventId: operation.observation.id };
      }
      return await kit.execute(operation, options);
    },
  };

  const recover = createWorkflowRunRecoveryReader({
    accountId,
    machineId,
    serverIdentityId: 'srv_home',
    storage,
    resolveAccountEncryption: async () => ({ witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, dataEncryptionKey: null, contentKeyPair: null }),
    resolveReviewServices: async () => ({}),
    onReviewEntered: async () => {},
    reconcileInvocation: async () => { throw new Error('unexpected reconcile'); },
  });

  return { setup, recover };
}

describe('recovery cancelled-run paid-work settlement preserves sequential partial-failure semantics', () => {
  it('settles valid invocation A before throwing workflow_invocation_content_unavailable for missing/corrupt invocation B', async () => {
    const settled: string[] = [];
    const { setup, recover } = buildFixture({
      corruptSecond: true,
      onUsageSettle: (id) => { settled.push(id); },
    });
    await setup();

    await expect(recover('control', undefined, runId)).rejects.toThrow('workflow_invocation_content_unavailable');
    expect(settled).toEqual(['bigquery:job-a']);
  });

  it('does not start invocation B settlement after invocation A fails', async () => {
    const attempted: string[] = [];
    const { setup, recover } = buildFixture({
      onUsageSettle: (id) => {
        attempted.push(id);
        if (id === 'bigquery:job-a') throw new Error('usage_a_failed');
      },
    });
    await setup();

    await expect(recover('control', undefined, runId)).rejects.toThrow('usage_a_failed');
    expect(attempted).toEqual(['bigquery:job-a']);
  });

  it('does not start or reject on invocation B while invocation A is still pending', async () => {
    const enteredA = createDeferred<void>();
    const gateA = createDeferred<void>();
    const started: string[] = [];
    let settledA = false;
    let bStartedWhileAPending = false;
    let rejectedWhileAPending = false;
    const { setup, recover } = buildFixture({
      onUsageSettle: async (id) => {
        started.push(id);
        if (id === 'bigquery:job-a') {
          enteredA.resolve();
          await gateA.promise;
          settledA = true;
          return;
        }
        if (!settledA) bStartedWhileAPending = true;
        throw new Error('usage_b_failed');
      },
    });
    await setup();

    const settledOutcome = recover('control', undefined, runId).then(
      () => ({ ok: true as const }),
      (error: unknown) => {
        if (!settledA) rejectedWhileAPending = true;
        return { ok: false as const, error };
      },
    );

    await enteredA.promise;
    await Promise.resolve();
    gateA.resolve();

    const outcome = await settledOutcome;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error).toBeInstanceOf(Error);
      expect((outcome.error as Error).message).toContain('usage_b_failed');
    }
    expect(settledA).toBe(true);
    expect(bStartedWhileAPending).toBe(false);
    expect(rejectedWhileAPending).toBe(false);
    expect(started).toEqual(['bigquery:job-a', 'bigquery:job-b']);
  });
});
