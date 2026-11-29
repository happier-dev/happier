import { describe, expect, it, vi } from 'vitest';
import { createWorkflowAccountRunActionOwner } from './workflowRunActions.js';
import { WorkflowInvocationListResultV1Schema } from '../../workflows/actionsV1.js';
import { WorkflowProgressEnvelopeV1Schema, WorkflowRunInvocationIndexV1Schema } from '../../workflows/workflowProgressV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from '../../workflows/workflowRunKeyV1.js';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '../../workflows/workflowStoredContentV1.js';

function createProgressFixture(params: Readonly<{ runId: string; id: string; sequence: string; contentRevision: string }>) {
  const index = WorkflowRunInvocationIndexV1Schema.parse({
    id: params.id,
    runId: params.runId,
    parentRecordId: null,
    memberOrdinal: '0',
    sequence: params.sequence,
    attempt: '0',
    lifecycle: 'completed',
    contentRevision: params.contentRevision,
    createdAt: '2026-11-29T10:00:00.000Z',
    updatedAt: '2026-11-29T10:00:01.000Z',
  });
  const progress = WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1',
    blockKind: 'step',
    attempt: index.attempt,
    logicalInvocationRecordId: index.id,
    invocationPath: { blockId: `step-${params.sequence}`, scope: [] },
    result: `done-${params.sequence}`,
  });
  const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain',
    binding: {
      v: 1,
      purpose: 'invocation_progress',
      accountId: 'account-a',
      runId: params.runId,
      recordId: index.id,
      sequence: index.sequence,
      parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal,
      attempt: index.attempt,
    },
    progress,
  }));
  return { index, progress, envelope };
}

describe('workflowRunActions perf contracts (W3-08)', () => {
  it('parses workflow.run.invocations.list output schema once (not twice) when includeContent is true and omits knownProgressRevisions', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const first = createProgressFixture({
      runId,
      id: '22222222-2222-4222-8222-222222222222',
      sequence: '0',
      contentRevision: '1',
    });
    const second = createProgressFixture({
      runId,
      id: '33333333-3333-4333-8333-333333333333',
      sequence: '1',
      contentRevision: '2',
    });
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId,
      ownerAccountId: 'account-a',
      access: 'owner',
      encryptionMode: 'plain',
      dataEncryptionKey: null,
      callerDataEncryptionKey: null,
      recipients: [],
      visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });

    const owner = createWorkflowAccountRunActionOwner({
      storage: {
        execute: async (input) => {
          if (input.operation !== 'invocations.list') throw new Error(`unexpected_op:${String(input.operation)}`);
          const known = (input.knownProgressRevisions ?? {}) as Record<string, string>;
          const progressEnvelopesByInvocationId: Record<string, string> = {};
          for (const item of [first, second]) {
            if (known[item.index.id] !== item.index.contentRevision) {
              progressEnvelopesByInvocationId[item.index.id] = item.envelope;
            }
          }
          return {
            invocations: [first.index, second.index],
            parentRevision: 4,
            keyCensus,
            progressEnvelopesByInvocationId,
          };
        },
      },
      resolveEncryption: async () => ({ kind: 'available', mode: 'plain', version: 1, contentKeyFingerprint: null }),
    });

    const parseSpy = vi.spyOn(WorkflowInvocationListResultV1Schema, 'parse');
    try {
      const result = await owner.execute({
        actionId: 'workflow.run.invocations.list',
        input: {
          runId,
          includeContent: true,
          knownProgressRevisions: { [first.index.id]: first.index.contentRevision },
        },
        context: { surface: 'ui', authority: 'present_user' },
      });

      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        parentRevision: 4,
        invocations: [first.index, second.index],
      });
      const details = (result as { invocationDetails?: Array<{ index: { id: string } }> }).invocationDetails ?? [];
      expect(details.map(item => item.index.id)).toEqual([second.index.id]);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('still fails closed when storage returns a malformed invocation index', async () => {
    const owner = createWorkflowAccountRunActionOwner({
      storage: {
        execute: async () => ({
          invocations: [{ id: 'bad-row' }],
          parentRevision: 1,
        }),
      },
      resolveEncryption: async () => ({ kind: 'available', mode: 'plain', version: 1, contentKeyFingerprint: null }),
    });

    await expect(owner.execute({
      actionId: 'workflow.run.invocations.list',
      input: { runId: '11111111-1111-4111-8111-111111111111', includeContent: true },
      context: { surface: 'ui', authority: 'present_user' },
    })).rejects.toThrow();
  });
});
