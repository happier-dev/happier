import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol';
import { DurableWorkflowCoordinatorStore } from './production';

describe('DurableWorkflowCoordinatorStore batched envelope hydration', () => {
  it('batches omitted-envelope and missing-parent hydration in listByLifecycle instead of serial per-row invocations.get', async () => {
    const accountId = 'account-hydrate';
    const machineId = 'machine-hydrate';
    const runId = randomUUID();
    const rootRecordId = randomUUID();
    const parentIds = [randomUUID(), randomUUID()];
    const childIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];

    const sealProgress = (params: {
      recordId: string;
      sequence: string;
      parentRecordId: string | null;
      memberOrdinal: string;
      blockKind: 'root' | 'if' | 'action';
      blockId: string;
    }) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: params.recordId, sequence: params.sequence,
        parentRecordId: params.parentRecordId, memberOrdinal: params.memberOrdinal, attempt: '0',
      },
      progress: {
        kind: 'happier.workflow-progress.v1',
        blockKind: params.blockKind,
        invocationPath: { blockId: params.blockId, scope: [] },
        attempt: '0',
        logicalInvocationRecordId: params.recordId,
      },
    }));

    const rowsById = new Map<string, { index: Record<string, unknown>; contentEnvelope: string }>();
    rowsById.set(rootRecordId, {
      index: {
        id: rootRecordId, runId, sequence: '0', parentRecordId: null, memberOrdinal: '0',
        attempt: '0', contentRevision: '0', lifecycle: 'running', createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
      },
      contentEnvelope: sealProgress({
        recordId: rootRecordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', blockKind: 'root', blockId: '$root',
      }),
    });
    parentIds.forEach((pid, pIdx) => {
      rowsById.set(pid, {
        index: {
          id: pid, runId, sequence: String(pIdx + 1), parentRecordId: rootRecordId, memberOrdinal: String(pIdx),
          attempt: '0', contentRevision: '0', lifecycle: 'completed', createdAt: '2026-12-03T00:00:00.000Z',
          updatedAt: '2026-12-03T00:00:00.000Z',
        },
        contentEnvelope: sealProgress({
          recordId: pid, sequence: String(pIdx + 1), parentRecordId: rootRecordId, memberOrdinal: String(pIdx), blockKind: 'if', blockId: `if-${pIdx}`,
        }),
      });
    });
    childIds.forEach((cid, cIdx) => {
      const parentRecordId = parentIds[cIdx % 2]!;
      const seq = String(3 + cIdx);
      rowsById.set(cid, {
        index: {
          id: cid, runId, sequence: seq, parentRecordId, memberOrdinal: String(Math.floor(cIdx / 2)),
          attempt: '0', contentRevision: '0', lifecycle: 'completed', createdAt: '2026-12-03T00:00:00.000Z',
          updatedAt: '2026-12-03T00:00:00.000Z',
        },
        contentEnvelope: sealProgress({
          recordId: cid, sequence: seq, parentRecordId, memberOrdinal: String(Math.floor(cIdx / 2)), blockKind: 'action', blockId: `act-${cIdx}`,
        }),
      });
    });

    const ops: Array<{ operation: string; ids?: readonly string[]; invocationId?: string }> = [];
    const storage = {
      execute: async (op: any) => {
        if (op.operation === 'invocations.list' && !op.invocationIds) {
          ops.push({ operation: 'invocations.list:lifecycles' });
          return {
            invocations: childIds.map(id => rowsById.get(id)!.index),
            progressEnvelopesByInvocationId: {},
            parentRevision: 10,
          };
        }
        if (op.operation === 'invocations.list' && Array.isArray(op.invocationIds)) {
          ops.push({ operation: 'invocations.list:batch', ids: op.invocationIds });
          const found = (op.invocationIds as string[]).map(id => rowsById.get(id)!).filter(Boolean);
          return {
            invocations: found.map(r => r.index),
            progressEnvelopesByInvocationId: Object.fromEntries(found.map(r => [r.index.id, r.contentEnvelope])),
            parentRevision: 10,
          };
        }
        if (op.operation === 'invocations.get') {
          ops.push({ operation: 'invocations.get', invocationId: op.invocationId });
          const row = rowsById.get(op.invocationId);
          return { invocation: { ...row, parentRevision: 10 } };
        }
        throw new Error(`Unexpected storage op: ${op.operation}`);
      },
    };

    const checkpoint = {
      kind: 'happier.workflow-checkpoint.v1' as const,
      rootRecordId,
      nextSequence: '10',
      frontier: { nextBlockOrdinal: 0, paused: false },
    };
    const rootRow = rowsById.get(rootRecordId)!;
    const store = await DurableWorkflowCoordinatorStore.load({
      accountId, runId, parentAttempt: 0, machineId, storage,
      encryption: { witness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, runCrypto: { mode: 'plain' } },
      rootRecordId, checkpoint, revision: 10,
      createdRoot: { index: rootRow.index, contentEnvelope: rootRow.contentEnvelope, parentRevision: 10 },
    });

    const listed = await store.listByLifecycle({ runId, lifecycles: ['completed'] });
    expect(listed.map(r => r.recordId)).toEqual(childIds);
    const getCount = ops.filter(o => o.operation === 'invocations.get').length;
    expect(getCount).toBe(0);
    expect(ops.filter(o => o.operation === 'invocations.list:batch').length).toBeLessThanOrEqual(2);
  });
});
