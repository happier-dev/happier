import { expect, it, vi } from 'vitest';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import {
  openWorkflowAcceptedSnapshotStoredEnvelopeV1,
  openWorkflowProgressStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1,
} from '@happier-dev/protocol';
import { createProductionWorkflowRunCoordinator, type WorkflowProductionExecutionDeps } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const accountId = 'account-1';
const machineId = 'machine-1';
const onlyStep = { kind: 'step' as const, id: 'work', document: { text: 'work', references: [], attachments: [] },
  input: [], result: { kind: 'text' as const } };
function productionExecution(): WorkflowProductionExecutionDeps {
  return {
    credentials: { token: 'token', encryption: null }, serverId: 'server-1',
    machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'local-1' }),
    resolveExistingSessionConversation: async () => ({ sessionId: 'session-1', machineId, directory: '/repo' }),
    detachedRun: { actionExecutor: { execute: async () => ({ ok: false as const, errorCode: 'unused' }) } as never,
      buildActionContext: () => ({ surface: 'agent' as const, authority: 'account_automation' as const }) },
  };
}

it.each([
  { terminalState: 'failed' as const, shadowed: false },
  { terminalState: 'cancelled' as const, shadowed: false },
  { terminalState: 'cancelled' as const, shadowed: true },
])('inherits a delivered anomaly cooldown from a $terminalState Run (newer uninitialized cancellation: $shadowed)', async ({ terminalState, shadowed }) => {
    const priorRunId = 'c91d7426-6b17-4bce-bc05-4164d326e716';
    const priorRootId = 'prior-alert-root';
    const priorState = { notice: { conditionFingerprint: 'metric-condition', signal: 'active' as const,
      lastDeliveredAt: 1_800_000, lastObservedPeriodTo: 1_700_000 } };
    const prior = createWorkflowRunStorageTestkit({ runId: priorRunId, machineId,
      origin: { kind: 'automation', automationId: 'automation-1' }, acceptedEnvelope: 'opaque-accepted' });
    const priorCheckpoint = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId: priorRunId },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: priorRootId,
        nextSequence: '1', frontier: { nextBlockOrdinal: 0, paused: false } } }));
    const priorProgress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'root',
      invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: priorRootId,
      alertConditionStates: priorState };
    await prior.execute({ operation: 'initialize', runId: priorRunId, expectedRevision: 0,
      checkpointEnvelope: priorCheckpoint, rootInvocation: { id: priorRootId,
        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId: priorRunId,
            recordId: priorRootId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
          progress: priorProgress })) } });
    await prior.execute({ operation: 'transition', runId: priorRunId, expectedRevision: prior.run().revision,
      state: terminalState, checkpointEnvelope: priorCheckpoint });

    const anomaly = { kind: 'anomaly' as const, series: { kind: 'result' as const,
      producer: { blockId: 'metricSeries', scope: { kind: 'current' as const } }, path: [] },
      robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10,
      seasonality: 'none' as const, cooldownMs: 86_400_000 };
    const blocks: WorkflowDefinitionV1['blocks'] = [{ ...onlyStep, id: 'metricSeries', result: {
      kind: 'json', schema: { type: 'object' } } }, { kind: 'action', id: 'notice',
      actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Metric changed' } }, onlyWhen: anomaly }];
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: {
        startedBy: 'trigger', definition: { version: 1, inputs: [], defaults: {}, blocks },
        authoredDefinition: { version: 1, inputs: [], defaults: {}, blocks },
        workDepth: 0, metadata: null, materializedLeaves: [], frozenChildren: {}, inputs: {}, machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        source: { kind: 'automation', automationId: 'automation-1' },
      } }));
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) })).toMatchObject({ kind: 'available',
      content: { authoredDefinition: { blocks: [expect.anything(), { kind: 'action', actionId: 'notifications.notify_me',
        onlyWhen: { kind: 'anomaly' } }] } } });
    const current = createWorkflowRunStorageTestkit({ runId, machineId,
      origin: { kind: 'automation', automationId: 'automation-1' }, acceptedEnvelope });
    let initializedRoot: { id: string; contentEnvelope: string } | undefined;
    const stopAfterInitialize = new Error('root_initialized');
    const executeAction = vi.fn(async (actionId: string, input: { states?: string[]; cursor?: string; runId?: string }) => {
      if (actionId === 'workflow.run.list') return { ok: true as const, result: {
        runs: input.states?.includes(terminalState)
          ? shadowed && !input.cursor ? [{ ...prior.run(), id: '36a5a588-df75-4358-9364-aceb5f958ac8', state: 'cancelled' as const }]
            : [prior.run()] : [],
        ...(shadowed && !input.cursor ? { nextCursor: 'older-run' } : {}),
        projection: 'membership', metadataByRunId: {},
      } };
      if (actionId === 'workflow.run.invocations.list') return { ok: true as const, result: {
        invocations: input.runId === priorRunId ? [prior.rows()[0]!.index] : [], parentRevision: prior.run().revision,
        invocationDetails: input.runId === priorRunId
          ? [{ index: prior.rows()[0]!.index, progress: priorProgress, parentRevision: prior.run().revision }] : [],
      } };
      throw new Error(`unexpected_action:${actionId}`);
    });
    const execution = productionExecution();
    const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
      storage: { observeChanges: current.observeChanges, execute: async operation => {
        if (operation.operation === 'initialize') {
          initializedRoot = operation.rootInvocation as { id: string; contentEnvelope: string };
          throw stopAfterInitialize;
        }
        return current.execute(operation);
      } }, execution: { ...execution, detachedRun: { ...execution.detachedRun,
        actionExecutor: { execute: executeAction } as never } }, onCommittedTransition: vi.fn(),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      isAcceptedAuthorizationCurrent: async () => true,
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1',
      automationCause: { kind: 'trigger', triggerKind: 'schedule', triggerId: AutomationTriggerIdSchema.parse('trigger-1'), triggerRevision: 1,
        occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('A'.repeat(43)), occurredAt: 2_000_000, evidence: { scheduledFor: 2_000_000 } },
      accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null }, acceptedEnvelope,
    })).rejects.toBe(stopAfterInitialize);
    expect(executeAction).toHaveBeenCalledWith('workflow.run.list', expect.objectContaining({ states: ['succeeded', 'failed', 'cancelled', 'interrupted', 'skipped'] }), expect.anything());
    if (shadowed) expect(executeAction).toHaveBeenCalledWith('workflow.run.list', expect.objectContaining({ cursor: 'older-run' }), expect.anything());
    const opened = openWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(initializedRoot?.contentEnvelope),
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: initializedRoot!.id,
        sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' } });
    expect(opened).toMatchObject({ kind: 'available', content: { alertConditionStates: {
      notice: { ...priorState.notice, lastObservedPeriodTo: shadowed ? 0 : priorState.notice.lastObservedPeriodTo },
    } } });
  });
