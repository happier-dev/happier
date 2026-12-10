import { describe, expect, it } from 'vitest';
import { createWorkflowAccountRunActionOwner } from './workflowRunActions.js';
import { WorkflowRunStartRequestV1Schema } from '../../workflows/actionsV1.js';
import { WorkflowProgressEnvelopeV1Schema, WorkflowRunInvocationIndexV1Schema, WorkflowRunSummaryV1Schema } from '../../workflows/workflowProgressV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from '../../workflows/workflowRunKeyV1.js';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '../../workflows/workflowStoredContentV1.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';

const sourceRunId = '11111111-1111-4111-8111-111111111111';
const destRunId = '99999999-9999-4999-8999-999999999999';
const accountId = 'account-1';
const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } };

function makeInvocation(params: Readonly<{
  id: string;
  parentRecordId: string | null;
  memberOrdinal: string;
  sequence: string;
  blockId: string;
  blockKind: 'root' | 'step';
  lifecycle: 'completed' | 'failed';
}>) {
  const index = WorkflowRunInvocationIndexV1Schema.parse({
    id: params.id,
    runId: sourceRunId,
    parentRecordId: params.parentRecordId,
    memberOrdinal: params.memberOrdinal,
    sequence: params.sequence,
    attempt: '0',
    lifecycle: params.lifecycle,
    contentRevision: '1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:01.000Z',
  });
  const progress = WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1',
    blockKind: params.blockKind,
    attempt: index.attempt,
    logicalInvocationRecordId: index.id,
    invocationPath: { blockId: params.blockId, scope: [] },
    ...(params.blockKind === 'step' ? { result: `res-${params.sequence}` } : {}),
  });
  const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain',
    binding: {
      v: 1,
      purpose: 'invocation_progress',
      accountId,
      runId: sourceRunId,
      recordId: index.id,
      sequence: index.sequence,
      parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal,
      attempt: index.attempt,
    },
    progress,
  }));
  return { index, progress, contentEnvelope };
}

describe('workflowRunActions W78 cost contracts', () => {
  it('reads applicable prior invocation progress envelopes concurrently in readSeedInvocationGraph during seeded workflow.run.start', async () => {
    const blocks = Array.from({ length: 6 }, (_, i) => ({
      kind: 'step' as const,
      id: `step-${i}`,
      document: { text: `Step ${i}`, references: [], attachments: [] },
    }));
    const definition = validateWorkflowDefinition({
      version: 1,
      defaults: { agentTarget },
      blocks,
    }).normalizedDefinition!;
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'inline' as const, sourceArtifactId: 'def-1' },
        inputs: {},
        machineId: 'machine-1',
        executionTarget: { kind: 'session' as const },
        workspaceTarget: { project: { machineId: 'machine-1', directory: '/project', checkoutRootPath: '/project' } },
        origin: { kind: 'direct' as const },
        authorization: { principal: { kind: 'host' as const } },
      },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!materialized.ok) throw new Error('expected materialized workflow');

    const rootId = '22222222-2222-4222-8222-222222222200';
    const rootInv = makeInvocation({
      id: rootId,
      parentRecordId: null,
      memberOrdinal: '0',
      sequence: '0',
      blockId: '$root',
      blockKind: 'root',
      lifecycle: 'failed',
    });
    const stepInvs = blocks.map((b, i) => makeInvocation({
      id: `22222222-2222-4222-8222-22222222220${i + 1}`,
      parentRecordId: rootId,
      memberOrdinal: String(i),
      sequence: String(i + 1),
      blockId: b.id,
      blockKind: 'step',
      lifecycle: i === blocks.length - 1 ? 'failed' : 'completed',
    }));
    const allInvs = [rootInv, ...stepInvs];
    const invById = new Map(allInvs.map((entry) => [entry.index.id, entry]));

    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: sourceRunId },
      acceptedSnapshot: materialized.snapshot,
    }));
    const run = WorkflowRunSummaryV1Schema.parse({
      sourceArtifactId: 'def-1',
      ownerAccountId: accountId,
      visibleTeamId: null,
      id: sourceRunId,
      origin: { kind: 'direct' },
      state: 'interrupted',
      revision: 3,
      machineId: 'machine-1',
      workflowCustodyState: 'pending',
      originDeliveryAckRevision: null,
      finishedAt: null,
      attentionSeenFailureAt: null,
      failureUnseen: false,
      invocationAttentionRequired: false,
      attentionRequired: false,
      availability: { pause: false, resumeBoundary: true, restoreWorkspace: false, cancel: true, inspectExecution: true, disabledReasons: [] },
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:05.000Z',
    });
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
      runId: sourceRunId,
      ownerAccountId: accountId,
      access: 'owner',
      encryptionMode: 'plain',
      dataEncryptionKey: null,
      callerDataEncryptionKey: null,
      recipients: [],
      visibleTeamId: null,
      ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const owner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => accountId,
      definitions: { read: async () => ({}) } as never,
      storage: {
        execute: async (op) => {
          if (op.operation === 'get') { if (op.runId !== sourceRunId) throw Object.assign(new Error('not_found'), { code: 'run_not_found' });
            return {
              managedCreationId: null,
              run,
              acceptedEnvelope,
              checkpointEnvelope: null,
              resultEnvelope: null,
              keyCensus,
            };
          }
          if (op.operation === 'invocations.list') {
            return {
              invocations: allInvs.map((e) => e.index),
              parentRevision: run.revision,
              keyCensus,
            };
          }
          if (op.operation === 'invocations.get') {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 20));
            inFlight -= 1;
            const entry = invById.get(op.invocationId);
            if (!entry) throw Object.assign(new Error('not_found'), { code: 'invocation_not_found' });
            return {
              invocation: { index: entry.index, contentEnvelope: entry.contentEnvelope, parentRevision: run.revision },
            };
          }
          if (op.operation === 'admit') {
            return {
              kind: 'created',
              run: { ...run, id: destRunId, state: 'queued', revision: 1 },
            };
          }
          throw new Error(`unexpected_op:${op.operation}`);
        },
      },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: materialized.snapshot.workspaceTarget }),
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    });

    const targetStep = stepInvs.at(-1)!;
    const input = WorkflowRunStartRequestV1Schema.parse({
      runId: destRunId,
      source: {
        kind: 'inline',
        sourceArtifactId: 'def-1',
        definition,
        testStep: {
          fromOccurrencePath: { scope: [], blockId: 'step-5' },
          seed: { seededFromRunId: sourceRunId, sourceAttemptId: targetStep.index.id },
        },
      },
    });
    const res = await owner.execute({
      actionId: 'workflow.run.start',
      input,
      context: {
        surface: 'ui',
        authority: 'present_user',
        callerPermissionMode: 'default',
        externalActionTarget: {
          kind: 'machine',
          machineId: 'machine-1',
          project: { machineId: 'machine-1', directory: '/project' },
        },
      },
    });
    expect(res).toMatchObject({ admission: 'created' });
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
