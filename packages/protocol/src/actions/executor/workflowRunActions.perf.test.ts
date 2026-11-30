import { describe, expect, it, vi } from 'vitest';
import { createWorkflowAccountRunActionOwner, type WorkflowAccountRunActionDeps } from './workflowRunActions.js';
import { WorkflowInvocationListResultV1Schema } from '../../workflows/actionsV1.js';
import { WorkflowProgressEnvelopeV1Schema, WorkflowRunInvocationIndexV1Schema, WorkflowRunSummaryV1Schema, type WorkflowRunInvocationIndexV1 } from '../../workflows/workflowProgressV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from '../../workflows/workflowRunKeyV1.js';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '../../workflows/workflowStoredContentV1.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';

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

function createTargetedRunDeps(params: Readonly<{
  runId: string;
  rows: readonly Readonly<{ index: WorkflowRunInvocationIndexV1; contentEnvelope: string }>[];
  observeRecovery?: WorkflowAccountRunActionDeps['observeRecovery'];
}>) {
  const definition = validateWorkflowDefinition({
    version: 1,
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: ['work'],
  }).normalizedDefinition!;
  const snapshotPromise = materializeWorkflowAcceptedSnapshotV1({
    definition,
    context: {
      source: { kind: 'saved', definitionId: 'def-1', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
      inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct', originSessionId: 'origin-1' },
      authorization: { principal: { kind: 'host' } },
    },
    admission: { kind: 'user' },
    effects: { resolveTargetAvailability: async () => true },
  });

  const operations: Array<Record<string, unknown>> = [];
  const returnedRowIds: string[] = [];

  const createOwner = async () => {
    const acceptedSnapshotResult = await snapshotPromise;
    if (!acceptedSnapshotResult.ok) throw new Error(`snapshot_failed:${acceptedSnapshotResult.error.code}`);
    const run = WorkflowRunSummaryV1Schema.parse({
      sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
      id: params.runId, origin: { kind: 'direct' }, state: 'interrupted', revision: 2,
      machineId: 'machine-a', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      finishedAt: null, attentionSeenFailureAt: null, failureUnseen: false,
      invocationAttentionRequired: false, attentionRequired: false,
      availability: { pause: false, resumeBoundary: true, restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId: params.runId, ownerAccountId: 'account-1', visibleTeamId: null,
      encryptionMode: 'plain', access: 'owner',
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
      dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
    });
    const snapshot = {
      run,
      managedCreationId: null,
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-1', runId: params.runId },
        acceptedSnapshot: acceptedSnapshotResult.snapshot,
      })),
      checkpointEnvelope: null,
      resultEnvelope: null,
      keyCensus,
    };

    return createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => 'account-1',
      storage: {
        execute: async (operation) => {
          operations.push(operation);
          if (operation.operation === 'get') return snapshot;
          if (operation.operation === 'invocations.get') {
            const match = params.rows.find(row => row.index.id === operation.invocationId);
            if (!match) {
              throw Object.assign(new Error('not_found'), { code: 'invocation_not_found' });
            }
            returnedRowIds.push(match.index.id);
            return { invocation: { ...match, parentRevision: 2 } };
          }
          if (operation.operation === 'invocations.list') {
            const parentIds = Array.isArray(operation.parentRecordIds)
              ? operation.parentRecordIds as string[]
              : undefined;
            const hasParentFilter = Object.hasOwn(operation, 'parentRecordId');
            const lifecycles = Array.isArray(operation.lifecycles)
              ? new Set(operation.lifecycles as string[])
              : undefined;

            let filtered = params.rows.filter(row => {
              if (hasParentFilter && row.index.parentRecordId !== operation.parentRecordId) return false;
              if (parentIds && (row.index.parentRecordId === null || !parentIds.includes(row.index.parentRecordId))) return false;
              if (operation.memberOrdinal !== undefined && row.index.memberOrdinal !== operation.memberOrdinal) return false;
              if (lifecycles && !lifecycles.has(row.index.lifecycle)) return false;
              return true;
            });

            if (hasParentFilter && operation.memberOrdinal !== undefined) {
              // Mirrors workflowRunService readCurrentWorkflowRunInvocationRowInTx: newest attempt in slot.
              filtered = filtered.reduce<typeof filtered>((best, row) => {
                if (best.length === 0) return [row];
                return BigInt(row.index.attempt) > BigInt(best[0]!.index.attempt) ? [row] : best;
              }, []);
            } else if (hasParentFilter && lifecycles) {
              // Mirrors workflowRunService overallAttemptByOrdinal slot check so superseded/completed newer attempts mask older rows.
              const newestByOrdinal = new Map<string, WorkflowRunInvocationIndexV1>();
              for (const row of params.rows) {
                if (row.index.parentRecordId !== operation.parentRecordId) continue;
                const prev = newestByOrdinal.get(row.index.memberOrdinal);
                if (!prev || BigInt(row.index.attempt) > BigInt(prev.attempt)) newestByOrdinal.set(row.index.memberOrdinal, row.index);
              }
              filtered = filtered.filter(row => {
                const newest = newestByOrdinal.get(row.index.memberOrdinal);
                return newest !== undefined && newest.id === row.index.id;
              });
            }

            returnedRowIds.push(...filtered.map(row => row.index.id));
            return {
              invocations: filtered.map(row => row.index),
              parentRevision: 2,
              keyCensus,
              ...(operation.progressEnvelopes ? {
                progressEnvelopesByInvocationId: Object.fromEntries(filtered.map(row => [row.index.id, row.contentEnvelope])),
              } : {}),
            };
          }
          throw new Error(`unexpected_op:${String(operation.operation)}`);
        },
      },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: (dir) => dir.startsWith('/') ? dir : null,
      ...(params.observeRecovery ? { observeRecovery: params.observeRecovery } : {}),
    });
  };

  return { createOwner, operations, returnedRowIds };
}

function makeInvocationRow(params: Readonly<{
  runId: string;
  id: string;
  parentRecordId: string | null;
  memberOrdinal: string;
  sequence: string;
  attempt: string;
  lifecycle: WorkflowRunInvocationIndexV1['lifecycle'];
  blockKind: 'root' | 'step' | 'parallel';
  blockId: string;
  scope?: readonly ({ kind: 'branch'; blockId: string; branchId: string } | { kind: 'iteration'; blockId: string; index: number } | { kind: 'workflow'; blockId: string })[];
  logicalInvocationRecordId?: string;
  previousAttemptRecordId?: string;
  execution?: Readonly<{ kind: 'session'; sessionId: string; localInputId: string }>;
  reason?: Readonly<{ code: string; message?: string }>;
  corruptEnvelope?: boolean;
}>) {
  const index = WorkflowRunInvocationIndexV1Schema.parse({
    id: params.id,
    runId: params.runId,
    parentRecordId: params.parentRecordId,
    memberOrdinal: params.memberOrdinal,
    sequence: params.sequence,
    attempt: params.attempt,
    lifecycle: params.lifecycle,
    contentRevision: '0',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:01.000Z',
  });
  const progress = WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1',
    blockKind: params.blockKind,
    invocationPath: { blockId: params.blockId, scope: params.scope ? [...params.scope] : [] },
    attempt: params.attempt,
    logicalInvocationRecordId: params.logicalInvocationRecordId ?? params.id,
    ...(params.previousAttemptRecordId ? { previousAttemptRecordId: params.previousAttemptRecordId } : {}),
    ...(params.execution ? { execution: params.execution } : {}),
    ...(params.reason ? { reason: params.reason } : {}),
    ...(params.blockKind === 'step' ? {
      recovery: {
        conversation: 'same_conversation',
        input: { kind: 'replacement', value: { document: { text: 'retry', references: [], attachments: [] }, input: [] } },
      },
    } : {}),
  });
  return {
    index,
    contentEnvelope: params.corruptEnvelope
      ? 'not-expected-to-open-unrelated-completed'
      : serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: {
          v: 1,
          purpose: 'invocation_progress',
          accountId: 'account-1',
          runId: params.runId,
          recordId: params.id,
          sequence: params.sequence,
          parentRecordId: params.parentRecordId,
          memberOrdinal: params.memberOrdinal,
          attempt: params.attempt,
        },
        progress,
      })),
  };
}

describe('workflowRunActions W4-01 targeted recovery lineage perf contracts', () => {
  it('reads only target + causal/same_conversation lineage on workflow.run.invocations.get instead of scanning N=20 unrelated completed invocations', async () => {
    const runId = '11111111-1111-4111-8111-111111111111';
    const rootId = '22222222-2222-4222-8222-000000000000';
    const priorAttemptId = '22222222-2222-4222-8222-000000000001';
    const targetId = '22222222-2222-4222-8222-000000000002';

    const root = makeInvocationRow({
      runId, id: rootId, parentRecordId: null, memberOrdinal: '0', sequence: '0', attempt: '0',
      lifecycle: 'completed', blockKind: 'root', blockId: '$root',
    });
    const priorAttempt = makeInvocationRow({
      runId, id: priorAttemptId, parentRecordId: rootId, memberOrdinal: '0', sequence: '1', attempt: '0',
      lifecycle: 'superseded', blockKind: 'step', blockId: 'work',
      execution: { kind: 'session', sessionId: 'session-1', localInputId: 'input-1' },
    });
    const target = makeInvocationRow({
      runId, id: targetId, parentRecordId: rootId, memberOrdinal: '0', sequence: '2', attempt: '1',
      lifecycle: 'failed', blockKind: 'step', blockId: 'work',
      logicalInvocationRecordId: priorAttemptId,
      previousAttemptRecordId: priorAttemptId,
    });
    const unrelated = Array.from({ length: 20 }, (_, i) => makeInvocationRow({
      runId,
      id: `33333333-3333-4333-8333-${String(i).padStart(12, '0')}`,
      parentRecordId: rootId,
      memberOrdinal: String(i + 1),
      sequence: String(i + 3),
      attempt: '0',
      lifecycle: 'completed',
      blockKind: 'step',
      blockId: `done-${i}`,
      corruptEnvelope: true,
    }));

    const { createOwner, operations, returnedRowIds } = createTargetedRunDeps({
      runId,
      rows: [root, priorAttempt, target, ...unrelated],
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }),
    });
    const owner = await createOwner();

    const result = await owner.execute({
      actionId: 'workflow.run.invocations.get',
      input: { runId, invocationId: targetId },
      context: { surface: 'ui', authority: 'present_user' },
    });

    expect(result).toMatchObject({
      invocation: {
        index: { id: targetId },
        recoveryAvailability: {
          retry: { kind: 'available', causalInvocationIds: [targetId] },
          continueSameConversation: { kind: 'available' },
          continueFreshAgent: { kind: 'available' },
        },
      },
    });

    const unscopedLists = operations.filter(op =>
      op.operation === 'invocations.list' && !Object.hasOwn(op, 'parentRecordId') && !Array.isArray(op.parentRecordIds));
    expect(unscopedLists).toHaveLength(0);
    for (const row of unrelated) {
      expect(returnedRowIds).not.toContain(row.index.id);
    }
    expect(new Set(returnedRowIds).size).toBeLessThanOrEqual(4);
  });

  it('derives parallel fail_stop causal set without reading unrelated completed steps or completed branches', async () => {
    const runId = '11111111-1111-4111-8111-111111111112';
    const rootId = '44444444-4444-4444-8444-000000000000';
    const parallelId = '44444444-4444-4444-8444-000000000001';
    const failedBranchId = '44444444-4444-4444-8444-000000000002';
    const cancelledBranchId = '44444444-4444-4444-8444-000000000003';
    const completedBranchId = '44444444-4444-4444-8444-000000000004';

    const root = makeInvocationRow({
      runId, id: rootId, parentRecordId: null, memberOrdinal: '0', sequence: '0', attempt: '0',
      lifecycle: 'completed', blockKind: 'root', blockId: '$root',
    });
    const parallel = makeInvocationRow({
      runId, id: parallelId, parentRecordId: rootId, memberOrdinal: '0', sequence: '1', attempt: '0',
      lifecycle: 'failed', blockKind: 'parallel', blockId: 'fanout',
      reason: { code: `container_fail_stop:${parallelId}`, message: 'fail_stop' },
    });
    const failedBranch = makeInvocationRow({
      runId, id: failedBranchId, parentRecordId: parallelId, memberOrdinal: '0', sequence: '2', attempt: '0',
      lifecycle: 'failed', blockKind: 'step', blockId: 'branch-a',
      scope: [{ kind: 'branch', blockId: 'fanout', branchId: 'branch-a' }],
      execution: { kind: 'session', sessionId: 'session-a', localInputId: 'input-a' },
    });
    const cancelledBranch = makeInvocationRow({
      runId, id: cancelledBranchId, parentRecordId: parallelId, memberOrdinal: '1', sequence: '3', attempt: '0',
      lifecycle: 'cancelled', blockKind: 'step', blockId: 'branch-b',
      scope: [{ kind: 'branch', blockId: 'fanout', branchId: 'branch-b' }],
      reason: { code: `container_fail_stop:${parallelId}`, message: 'fail_stop' },
      execution: { kind: 'session', sessionId: 'session-b', localInputId: 'input-b' },
    });
    const completedBranch = makeInvocationRow({
      runId, id: completedBranchId, parentRecordId: parallelId, memberOrdinal: '2', sequence: '4', attempt: '0',
      lifecycle: 'completed', blockKind: 'step', blockId: 'branch-c',
      scope: [{ kind: 'branch', blockId: 'fanout', branchId: 'branch-c' }],
      corruptEnvelope: true,
    });
    const unrelated = Array.from({ length: 20 }, (_, i) => makeInvocationRow({
      runId,
      id: `55555555-5555-4555-8555-${String(i).padStart(12, '0')}`,
      parentRecordId: rootId,
      memberOrdinal: String(i + 1),
      sequence: String(i + 5),
      attempt: '0',
      lifecycle: 'completed',
      blockKind: 'step',
      blockId: `done-${i}`,
      corruptEnvelope: true,
    }));

    const { createOwner, operations, returnedRowIds } = createTargetedRunDeps({
      runId,
      rows: [root, parallel, failedBranch, cancelledBranch, completedBranch, ...unrelated],
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }),
    });
    const owner = await createOwner();

    const result = await owner.execute({
      actionId: 'workflow.run.invocations.get',
      input: { runId, invocationId: failedBranchId },
      context: { surface: 'ui', authority: 'present_user' },
    });

    expect(result).toMatchObject({
      invocation: {
        index: { id: failedBranchId },
        recoveryAvailability: {
          retry: { kind: 'available', causalInvocationIds: [parallelId, failedBranchId, cancelledBranchId] },
          continueSameConversation: { kind: 'available' },
          continueFreshAgent: { kind: 'available' },
        },
      },
    });
    const unscopedLists = operations.filter(op =>
      op.operation === 'invocations.list' && !Object.hasOwn(op, 'parentRecordId') && !Array.isArray(op.parentRecordIds));
    expect(unscopedLists).toHaveLength(0);
    expect(returnedRowIds).not.toContain(completedBranchId);
    for (const row of unrelated) {
      expect(returnedRowIds).not.toContain(row.index.id);
    }
  });

  it('rejects a stale replaced attempt as invocation_not_recoverable without scanning unrelated steps', async () => {
    const runId = '11111111-1111-4111-8111-111111111113';
    const rootId = '66666666-6666-4666-8666-000000000000';
    const staleId = '66666666-6666-4666-8666-000000000001';
    const latestId = '66666666-6666-4666-8666-000000000002';

    const root = makeInvocationRow({
      runId, id: rootId, parentRecordId: null, memberOrdinal: '0', sequence: '0', attempt: '0',
      lifecycle: 'completed', blockKind: 'root', blockId: '$root',
    });
    const stale = makeInvocationRow({
      runId, id: staleId, parentRecordId: rootId, memberOrdinal: '0', sequence: '1', attempt: '0',
      lifecycle: 'failed', blockKind: 'step', blockId: 'work',
      execution: { kind: 'session', sessionId: 'session-1', localInputId: 'input-1' },
    });
    const latest = makeInvocationRow({
      runId, id: latestId, parentRecordId: rootId, memberOrdinal: '0', sequence: '2', attempt: '1',
      lifecycle: 'pending', blockKind: 'step', blockId: 'work',
      logicalInvocationRecordId: staleId,
      previousAttemptRecordId: staleId,
    });
    const unrelated = Array.from({ length: 20 }, (_, i) => makeInvocationRow({
      runId,
      id: `77777777-7777-4777-8777-${String(i).padStart(12, '0')}`,
      parentRecordId: rootId,
      memberOrdinal: String(i + 1),
      sequence: String(i + 3),
      attempt: '0',
      lifecycle: 'completed',
      blockKind: 'step',
      blockId: `done-${i}`,
      corruptEnvelope: true,
    }));

    const { createOwner, operations, returnedRowIds } = createTargetedRunDeps({
      runId,
      rows: [root, stale, latest, ...unrelated],
      observeRecovery: async () => ({ activity: 'not_active', canReattach: false, canContinueConversation: true }),
    });
    const owner = await createOwner();

    const result = await owner.execute({
      actionId: 'workflow.run.invocations.get',
      input: { runId, invocationId: staleId },
      context: { surface: 'ui', authority: 'present_user' },
    });

    expect(result).toMatchObject({
      invocation: {
        index: { id: staleId },
        recoveryAvailability: {
          retry: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
        },
      },
    });
    const unscopedLists = operations.filter(op =>
      op.operation === 'invocations.list' && !Object.hasOwn(op, 'parentRecordId') && !Array.isArray(op.parentRecordIds));
    expect(unscopedLists).toHaveLength(0);
    for (const row of unrelated) {
      expect(returnedRowIds).not.toContain(row.index.id);
    }
  });
});
