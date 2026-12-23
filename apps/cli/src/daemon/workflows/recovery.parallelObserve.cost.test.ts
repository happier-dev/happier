import { describe, expect, it, vi } from 'vitest';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1,
  type WorkflowMaterializedLeafV1,
} from '@happier-dev/protocol';

import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const accountId = 'account-1';
const machineId = 'machine-1';
const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const now = '2026-09-08T12:00:00.000Z';

function buildAcceptedEnvelope(params: Readonly<{
  definition: WorkflowDefinitionV1;
  materializedLeaves: WorkflowMaterializedLeafV1[];
}>) {
  return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: {
      startedBy: 'user',
      definition: params.definition,
      authoredDefinition: params.definition,
      workDepth: 0,
      metadata: null,
      frozenChildren: {},
      materializedLeaves: params.materializedLeaves,
      source: { kind: 'inline' },
      inputs: {},
      machineId,
      executionTarget: { kind: 'session' },
      workspaceTarget: {
        project: { machineId, directory: '/repo', checkoutRootPath: '/repo', workspaceRefId: 'workspace-1' },
        originalCommittedRevision: 'a'.repeat(40),
      },
      origin: { kind: 'direct', originSessionId: 'session-origin' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      resultDelivery: { kind: 'originating_session', originSessionId: 'session-origin' },
    },
  }));
}

function buildCheckpointEnvelope(rootRecordId: string, nextSequence: string) {
  return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    checkpoint: {
      kind: 'happier.workflow-checkpoint.v1',
      rootRecordId,
      nextSequence,
      frontier: { nextBlockOrdinal: 0, paused: false },
    },
  }));
}

describe('recoverInvocationCustody parallel leaf observation cost contract', () => {
  it('observes 6 recoverable step leaves concurrently while committing facts sequentially in page order', async () => {
    const rootId = '11111111-1111-4111-8111-111111111111';
    const leafCount = 6;
    const leafIds = Array.from({ length: leafCount }, (_, i) => `22222222-2222-4222-8222-22222222220${i}`);
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'agent.test', localId: 'test' } } },
      blocks: leafIds.map((_, i) => ({
        kind: 'step' as const,
        id: `step-${i}`,
        document: { text: `Work ${i}`, references: [], attachments: [] },
        input: [],
        result: { kind: 'text' as const },
      })),
    };
    const materializedLeaves: WorkflowMaterializedLeafV1[] = leafIds.map((_, i) => ({
      sourceKey: '$root',
      blockId: `step-${i}`,
      kind: 'step',
      authoredWorkspace: { kind: 'inherit' },
      selection: definition.defaults,
      executionTarget: { kind: 'session' },
    }));

    const kit = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      now,
      origin: { kind: 'direct' },
      acceptedEnvelope: buildAcceptedEnvelope({ definition, materializedLeaves }),
    });

    const sealRoot = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      },
      progress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'root',
        invocationPath: { blockId: '$root', scope: [] },
        attempt: '0',
        logicalInvocationRecordId: rootId,
      },
    }));
    await kit.execute({
      operation: 'initialize',
      runId,
      expectedRevision: 0,
      checkpointEnvelope: buildCheckpointEnvelope(rootId, '1'),
      rootInvocation: { id: rootId, contentEnvelope: sealRoot },
    });

    await kit.execute({
      operation: 'invocations.admit',
      runId,
      expectedRevision: kit.run().revision,
      checkpointEnvelope: buildCheckpointEnvelope(rootId, String(leafCount + 1)),
      invocations: leafIds.map((id, i) => ({
        id,
        sequence: String(i + 1),
        parentRecordId: rootId,
        memberOrdinal: String(i),
        lifecycle: 'admitting' as const,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain',
          binding: {
            v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: id, sequence: String(i + 1), parentRecordId: rootId, memberOrdinal: String(i), attempt: '0',
          },
          progress: {
            kind: 'happier.workflow-progress.v1',
            blockKind: 'step',
            invocationPath: { blockId: `step-${i}`, scope: [] },
            attempt: '0',
            logicalInvocationRecordId: id,
            execution: { kind: 'session', sessionId: `session-${i}`, localInputId: `input-${i}` },
          },
        })),
      })),
    });
    kit.requestControl('cancelled');

    let inFlight = 0;
    let maxConcurrent = 0;
    const committedLeafOrder: string[] = [];
    const reconcileInvocation = vi.fn(async (input: Readonly<{ index: Readonly<{ id: string }> }>) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return { kind: 'completed' as const, result: `done:${input.index.id}` };
    });

    const recover = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      storage: {
        execute: async (operation, options) => {
          if (operation.operation === 'recovery.list') {
            return { candidates: kit.run().workflowCustodyState === 'pending' ? [{ run: kit.run(), parentAttempt: 0 }] : [] };
          }
          if (operation.operation === 'invocations.fact'
            && typeof operation.invocationId === 'string'
            && leafIds.includes(operation.invocationId)) {
            committedLeafOrder.push(operation.invocationId);
          }
          return await kit.execute(operation, options);
        },
      },
      resolveAccountEncryption: async () => ({
        kind: 'available',
        witness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      }),
      reconcileInvocation,
    });

    await recover('reconnect');

    expect(reconcileInvocation).toHaveBeenCalledTimes(leafCount);
    expect(maxConcurrent).toBe(leafCount);
    expect(committedLeafOrder).toEqual(leafIds);
    expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
  });

  it('observes 4 recoverable action leaves concurrently with resolved frozen contracts', async () => {
    const rootId = '33333333-3333-4333-8333-333333333333';
    const leafCount = 4;
    const leafIds = Array.from({ length: leafCount }, (_, i) => `44444444-4444-4444-8444-44444444440${i}`);
    const actionContract = {
      inputSchema: {},
      outputSchema: {
        type: 'object',
        properties: { updated: { type: 'boolean' } },
        required: ['updated'],
        additionalProperties: false,
      },
    };
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: {},
      blocks: leafIds.map((_, i) => ({
        kind: 'action' as const,
        id: `action-${i}`,
        actionId: 'example.workflow/actions/update',
        input: {},
      })),
    };
    const materializedLeaves: WorkflowMaterializedLeafV1[] = leafIds.map((_, i) => ({
      sourceKey: '$root',
      blockId: `action-${i}`,
      kind: 'action',
      actionId: 'example.workflow/actions/update',
      actionInput: {},
      authoredWorkspace: { kind: 'inherit' },
      selection: {},
      executionTarget: { kind: 'session' },
      actionContract,
    }));

    const kit = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      now,
      origin: { kind: 'direct' },
      acceptedEnvelope: buildAcceptedEnvelope({ definition, materializedLeaves }),
    });

    const sealRoot = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      },
      progress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'root',
        invocationPath: { blockId: '$root', scope: [] },
        attempt: '0',
        logicalInvocationRecordId: rootId,
      },
    }));
    await kit.execute({
      operation: 'initialize',
      runId,
      expectedRevision: 0,
      checkpointEnvelope: buildCheckpointEnvelope(rootId, '1'),
      rootInvocation: { id: rootId, contentEnvelope: sealRoot },
    });

    await kit.execute({
      operation: 'invocations.admit',
      runId,
      expectedRevision: kit.run().revision,
      checkpointEnvelope: buildCheckpointEnvelope(rootId, String(leafCount + 1)),
      invocations: leafIds.map((id, i) => ({
        id,
        sequence: String(i + 1),
        parentRecordId: rootId,
        memberOrdinal: String(i),
        lifecycle: 'admitting' as const,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain',
          binding: {
            v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: id, sequence: String(i + 1), parentRecordId: rootId, memberOrdinal: String(i), attempt: '0',
          },
          progress: {
            kind: 'happier.workflow-progress.v1',
            blockKind: 'action',
            invocationPath: { blockId: `action-${i}`, scope: [] },
            attempt: '0',
            logicalInvocationRecordId: id,
            execution: {
              kind: 'action',
              actionId: 'example.workflow/actions/update',
              actionRequestId: `req-${i}`,
              localInputId: `local-${i}`,
              input: {},
            },
          },
        })),
      })),
    });
    kit.requestControl('cancelled');

    let inFlight = 0;
    let maxConcurrent = 0;
    const seenContracts: unknown[] = [];
    const reconcileInvocation = vi.fn(async (input: Readonly<{ frozenActionContract?: unknown }>) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      seenContracts.push(input.frozenActionContract);
      await Promise.resolve();
      inFlight -= 1;
      return { kind: 'completed' as const, result: { updated: true } };
    });

    const recover = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      storage: {
        execute: async (operation, options) => operation.operation === 'recovery.list'
          ? { candidates: kit.run().workflowCustodyState === 'pending' ? [{ run: kit.run(), parentAttempt: 0 }] : [] }
          : await kit.execute(operation, options),
      },
      resolveAccountEncryption: async () => ({
        kind: 'available',
        witness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      }),
      reconcileInvocation,
    });

    await recover('reconnect');

    expect(maxConcurrent).toBe(leafCount);
    expect(seenContracts).toHaveLength(leafCount);
    for (const contract of seenContracts) {
      expect(contract).toEqual(actionContract);
    }
    expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' });
  });

  it('propagates the first failing leaf observation deterministically in page order without committing later leaves', async () => {
    const rootId = '55555555-5555-4555-8555-555555555555';
    const leafIds = [
      '66666666-6666-4666-8666-666666666600',
      '66666666-6666-4666-8666-666666666601',
      '66666666-6666-4666-8666-666666666602',
    ];
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'agent.test', localId: 'test' } } },
      blocks: leafIds.map((_, i) => ({
        kind: 'step' as const,
        id: `step-${i}`,
        document: { text: `Work ${i}`, references: [], attachments: [] },
        input: [],
        result: { kind: 'text' as const },
      })),
    };
    const materializedLeaves: WorkflowMaterializedLeafV1[] = leafIds.map((_, i) => ({
      sourceKey: '$root',
      blockId: `step-${i}`,
      kind: 'step',
      authoredWorkspace: { kind: 'inherit' },
      selection: definition.defaults,
      executionTarget: { kind: 'session' },
    }));

    const kit = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      now,
      origin: { kind: 'direct' },
      acceptedEnvelope: buildAcceptedEnvelope({ definition, materializedLeaves }),
    });

    const sealRoot = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: rootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0',
      },
      progress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: 'root',
        invocationPath: { blockId: '$root', scope: [] },
        attempt: '0',
        logicalInvocationRecordId: rootId,
      },
    }));
    await kit.execute({
      operation: 'initialize',
      runId,
      expectedRevision: 0,
      checkpointEnvelope: buildCheckpointEnvelope(rootId, '1'),
      rootInvocation: { id: rootId, contentEnvelope: sealRoot },
    });
    await kit.execute({
      operation: 'invocations.admit',
      runId,
      expectedRevision: kit.run().revision,
      checkpointEnvelope: buildCheckpointEnvelope(rootId, '4'),
      invocations: leafIds.map((id, i) => ({
        id,
        sequence: String(i + 1),
        parentRecordId: rootId,
        memberOrdinal: String(i),
        lifecycle: 'admitting' as const,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
          mode: 'plain',
          binding: {
            v: 1, purpose: 'invocation_progress', accountId, runId,
            recordId: id, sequence: String(i + 1), parentRecordId: rootId, memberOrdinal: String(i), attempt: '0',
          },
          progress: {
            kind: 'happier.workflow-progress.v1',
            blockKind: 'step',
            invocationPath: { blockId: `step-${i}`, scope: [] },
            attempt: '0',
            logicalInvocationRecordId: id,
            execution: { kind: 'session', sessionId: `session-${i}`, localInputId: `input-${i}` },
          },
        })),
      })),
    });
    kit.requestControl('cancelled');

    const committedLeafOrder: string[] = [];
    const recover = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      storage: {
        execute: async (operation, options) => {
          if (operation.operation === 'recovery.list') {
            return { candidates: kit.run().workflowCustodyState === 'pending' ? [{ run: kit.run(), parentAttempt: 0 }] : [] };
          }
          if (operation.operation === 'invocations.fact'
            && typeof operation.invocationId === 'string'
            && leafIds.includes(operation.invocationId)) {
            committedLeafOrder.push(operation.invocationId);
          }
          return await kit.execute(operation, options);
        },
      },
      resolveAccountEncryption: async () => ({
        kind: 'available',
        witness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      }),
      reconcileInvocation: async (input) => {
        await Promise.resolve();
        if (input.index.id === leafIds[1]) throw new Error('leaf_observe_boom');
        return { kind: 'completed' as const, result: `done:${input.index.id}` };
      },
    });

    await expect(recover('reconnect')).rejects.toThrow('leaf_observe_boom');
    expect(committedLeafOrder).toEqual([leafIds[0]]);
  });
});
