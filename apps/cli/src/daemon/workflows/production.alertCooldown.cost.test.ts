import { describe, expect, it, vi } from 'vitest';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import {
  openWorkflowProgressStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type WorkflowDefinitionV1,
  type WorkflowProgressEnvelopeV1,
} from '@happier-dev/protocol';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { createProductionWorkflowRunCoordinator, type WorkflowProductionExecutionDeps } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const accountId = 'account-1';
const machineId = 'machine-1';
const onlyStep = {
  kind: 'step' as const,
  id: 'work',
  document: { text: 'work', references: [], attachments: [] },
  input: [],
  result: { kind: 'text' as const },
};

function makeRunUuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function productionExecution(): WorkflowProductionExecutionDeps {
  return {
    credentials: { token: 'token', encryption: null },
    serverId: 'server-1',
    machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'local-1' }),
    resolveExistingSessionConversation: async () => ({ sessionId: 'session-1', machineId, directory: '/repo' }),
    detachedRun: {
      actionExecutor: { execute: async () => ({ ok: false as const, errorCode: 'unused' }) } as never,
      buildActionContext: () => ({ surface: 'agent' as const, authority: 'account_automation' as const }),
    },
  };
}

function makeAcceptedAnomalyEnvelope(): string {
  const anomaly = {
    kind: 'anomaly' as const,
    series: {
      kind: 'result' as const,
      producer: { blockId: 'metricSeries', scope: { kind: 'current' as const } },
      path: [],
    },
    robustScoreThreshold: 3,
    minAbsoluteChange: 5,
    minPercentChange: 10,
    seasonality: 'none' as const,
    cooldownMs: 86_400_000,
  };
  const blocks: WorkflowDefinitionV1['blocks'] = [
    { ...onlyStep, id: 'metricSeries', result: { kind: 'json', schema: { type: 'object' } } },
    {
      kind: 'action',
      id: 'notice',
      actionId: 'notifications.notify_me',
      input: { message: { kind: 'literal', value: 'Metric changed' } },
      onlyWhen: anomaly,
    },
  ];
  return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: {
      startedBy: 'trigger',
      definition: { version: 1, inputs: [], defaults: {}, blocks },
      authoredDefinition: { version: 1, inputs: [], defaults: {}, blocks },
      workDepth: 0,
      metadata: null,
      materializedLeaves: [],
      frozenChildren: {},
      inputs: {},
      machineId,
      executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      source: { kind: 'automation', automationId: 'automation-1' },
    },
  }));
}

async function createRootedPriorRun(params: Readonly<{
  priorRunId: string;
  rootId: string;
  state: 'succeeded' | 'failed' | 'cancelled';
  alertConditionStates?: WorkflowProgressEnvelopeV1['alertConditionStates'];
  checkReading?: WorkflowProgressEnvelopeV1['checkReading'];
}>) {
  const prior = createWorkflowRunStorageTestkit({
    runId: params.priorRunId,
    machineId,
    origin: { kind: 'automation', automationId: 'automation-1' },
    acceptedEnvelope: 'opaque-accepted',
  });
  const checkpoint = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId: params.priorRunId },
    checkpoint: {
      kind: 'happier.workflow-checkpoint.v1',
      rootRecordId: params.rootId,
      nextSequence: '1',
      frontier: { nextBlockOrdinal: 0, paused: false },
    },
  }));
  const progress: WorkflowProgressEnvelopeV1 = {
    kind: 'happier.workflow-progress.v1',
    blockKind: 'root',
    invocationPath: { blockId: '$root', scope: [] },
    attempt: '0',
    logicalInvocationRecordId: params.rootId,
    ...(params.alertConditionStates === undefined ? {} : { alertConditionStates: params.alertConditionStates }),
    ...(params.checkReading === undefined ? {} : { checkReading: params.checkReading }),
  };
  await prior.execute({
    operation: 'initialize',
    runId: params.priorRunId,
    expectedRevision: 0,
    checkpointEnvelope: checkpoint,
    rootInvocation: {
      id: params.rootId,
      contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: {
          v: 1,
          purpose: 'invocation_progress',
          accountId,
          runId: params.priorRunId,
          recordId: params.rootId,
          sequence: '0',
          parentRecordId: null,
          memberOrdinal: '0',
          attempt: '0',
        },
        progress,
      })),
    },
  });
  await prior.execute({
    operation: 'transition',
    runId: params.priorRunId,
    expectedRevision: prior.run().revision,
    state: params.state,
    checkpointEnvelope: checkpoint,
  });
  return {
    run: prior.run(),
    rootIndex: prior.rows()[0]!.index,
    progress,
    revision: prior.run().revision,
  };
}

function makeCoordinatorForScan(params: Readonly<{
  acceptedEnvelope: string;
  executeAction: (actionId: string, input: Record<string, unknown>) => Promise<unknown>;
}>) {
  const current = createWorkflowRunStorageTestkit({
    runId,
    machineId,
    origin: { kind: 'automation', automationId: 'automation-1' },
    acceptedEnvelope: params.acceptedEnvelope,
  });
  let initializedRoot: { id: string; contentEnvelope: string } | undefined;
  const stopAfterInitialize = new Error('root_initialized');
  const execution = productionExecution();
  const coordinate = createProductionWorkflowRunCoordinator({
    token: 'token',
    accountId,
    machineId,
    storage: {
      observeChanges: current.observeChanges,
      execute: async (operation) => {
        if (operation.operation === 'initialize') {
          initializedRoot = operation.rootInvocation as { id: string; contentEnvelope: string };
          throw stopAfterInitialize;
        }
        return current.execute(operation);
      },
    },
    execution: {
      ...execution,
      detachedRun: {
        ...execution.detachedRun,
        actionExecutor: { execute: params.executeAction } as never,
      },
    },
    onCommittedTransition: vi.fn(),
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
    resolveAccountEncryption: async () => ({
      kind: 'available',
      witness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    }),
    isAcceptedAuthorizationCurrent: async () => true,
  });

  const claim = {
    runId,
    attempt: 0,
    expectedRevision: 0,
    automationId: 'automation-1',
    automationCause: {
      kind: 'trigger',
      triggerKind: 'schedule',
      triggerId: AutomationTriggerIdSchema.parse('trigger-1'),
      triggerRevision: 1,
      occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('A'.repeat(43)),
      occurredAt: 2_000_000,
      evidence: { scheduledFor: 2_000_000 },
    },
    accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    acceptedEnvelope: params.acceptedEnvelope,
  } as const;
  const failRun = vi.fn<Parameters<typeof executeClaimedRun>[0]['claimClient']['failRun']>(async () => {});

  return {
    runClaim: (signal?: AbortSignal) => coordinate({ ...claim, ...(signal ? { signal } : {}) }),
    executeScheduledClaim: () => executeClaimedRun({
      machineId,
      heartbeatMs: 60_000,
      leaseDurationMs: 120_000,
      claimClient: { failRun, heartbeatRun: async ({ leaseDurationMs }) => Date.now() + leaseDurationMs },
      coordinateWorkflowRun: coordinate,
      resolveAutomationAccountEncryption: async () => ({ kind: 'available', witness: claim.accountCurrentness }),
      claimed: {
        protocol: 'v3',
        accountCurrentness: claim.accountCurrentness,
        automation: { id: claim.automationId, name: 'Metric alert', enabled: true },
        run: {
          id: claim.runId,
          automationId: claim.automationId,
          revision: claim.expectedRevision,
          attempt: claim.attempt,
          leaseExpiresAt: Date.now() + 120_000,
          recipeKind: 'workflow-v2',
          triggerId: claim.automationCause.triggerId,
          cause: claim.automationCause,
          causeWorkDepth: 0,
          executionInputEnvelope: params.acceptedEnvelope,
          workflowAcceptedSnapshotEnvelope: params.acceptedEnvelope,
          resultDelivery: { kind: 'none' },
        },
      },
    }),
    failRun,
    stopAfterInitialize,
    readInitializedRootProgress: () => {
      if (!initializedRoot) return undefined;
      return openWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        envelope: parseWorkflowStoredContentEnvelopeV1(initializedRoot.contentEnvelope),
        binding: {
          v: 1,
          purpose: 'invocation_progress',
          accountId,
          runId,
          recordId: initializedRoot.id,
          sequence: '0',
          parentRecordId: null,
          memberOrdinal: '0',
          attempt: '0',
        },
      });
    },
  };
}

describe('alert cooldown prior-run scan cost contracts (W6-5)', () => {
  it('skips detail requests for 25 cancelled Runs with no execution and opens the newest qualifying root', async () => {
    const qualifyingState = {
      notice: {
        conditionFingerprint: 'metric-condition',
        signal: 'active' as const,
        lastDeliveredAt: 1_800_000,
        lastObservedPeriodTo: 1_700_000,
      },
    };
    const staleState = {
      notice: {
        conditionFingerprint: 'stale-condition',
        signal: 'active' as const,
        lastDeliveredAt: 900_000,
        lastObservedPeriodTo: 800_000,
      },
    };
    const qualifying = await createRootedPriorRun({
      priorRunId: makeRunUuid(26),
      rootId: 'qualifying-root',
      state: 'succeeded',
      alertConditionStates: qualifyingState,
    });
    const stale = await createRootedPriorRun({
      priorRunId: makeRunUuid(27),
      rootId: 'stale-root',
      state: 'succeeded',
      alertConditionStates: staleState,
    });

    const unrootedRuns = Array.from({ length: 25 }, (_, index) => ({
      ...qualifying.run,
      id: makeRunUuid(index + 1),
      state: 'cancelled' as const,
      availability: { ...qualifying.run.availability, inspectExecution: false },
    }));
    const trailingOlderRuns = [
      stale.run,
      ...Array.from({ length: 4 }, (_, index) => ({
        ...stale.run,
        id: makeRunUuid(28 + index),
      })),
    ];
    const allRuns = [...unrootedRuns, qualifying.run, ...trailingOlderRuns];
    const rootedByRunId = new Map([
      [qualifying.run.id, qualifying],
      [stale.run.id, stale],
    ]);

    const listRequests: Array<{ limit?: number; cursor?: string }> = [];
    const openedRunIds: string[] = [];
    const harness = makeCoordinatorForScan({
      acceptedEnvelope: makeAcceptedAnomalyEnvelope(),
      executeAction: async (actionId, input) => {
        if (actionId === 'workflow.run.list') {
          const limit = typeof input.limit === 'number' ? input.limit : 1;
          const cursor = typeof input.cursor === 'string' ? input.cursor : undefined;
          listRequests.push({ limit, ...(cursor ? { cursor } : {}) });
          const offset = cursor ? Number(cursor.replace('offset-', '')) : 0;
          const runs = allRuns.slice(offset, offset + limit);
          const nextOffset = offset + runs.length;
          return {
            ok: true as const,
            result: {
              runs,
              ...(nextOffset < allRuns.length ? { nextCursor: `offset-${nextOffset}` } : {}),
              projection: 'membership',
              metadataByRunId: {},
            },
          };
        }
        if (actionId === 'workflow.run.invocations.list') {
          const targetRunId = String(input.runId ?? '');
          openedRunIds.push(targetRunId);
          const rooted = rootedByRunId.get(targetRunId);
          return {
            ok: true as const,
            result: {
              invocations: rooted ? [rooted.rootIndex] : [],
              parentRevision: rooted ? rooted.revision : qualifying.revision,
              invocationDetails: rooted
                ? [{ index: rooted.rootIndex, progress: rooted.progress, parentRevision: rooted.revision }]
                : [],
            },
          };
        }
        throw new Error(`unexpected_action:${actionId}`);
      },
    });

    await expect(harness.runClaim()).rejects.toBe(harness.stopAfterInitialize);

    // 25 unrooted + 1 qualifying = 26 runs -> ceil(26 / 20) = 2 workflow.run.list calls (not 26).
    expect(listRequests).toEqual([
      { limit: 20 },
      { limit: 20, cursor: 'offset-20' },
    ]);
    expect(openedRunIds).toEqual([qualifying.run.id]);
    expect(harness.readInitializedRootProgress()).toMatchObject({
      kind: 'available',
      content: { alertConditionStates: qualifyingState },
    });
  });

  it('opens only the first run when the newest prior run already has a root', async () => {
    const qualifyingState = {
      notice: {
        conditionFingerprint: 'first-root',
        signal: 'active' as const,
        lastDeliveredAt: 1_900_000,
        lastObservedPeriodTo: 1_850_000,
      },
    };
    const newest = await createRootedPriorRun({
      priorRunId: makeRunUuid(1),
      rootId: 'newest-root',
      state: 'failed',
      alertConditionStates: qualifyingState,
    });
    const allRuns = [
      newest.run,
      ...Array.from({ length: 19 }, (_, index) => ({
        ...newest.run,
        id: makeRunUuid(index + 2),
      })),
    ];

    const listLimits: number[] = [];
    const openedRunIds: string[] = [];
    const harness = makeCoordinatorForScan({
      acceptedEnvelope: makeAcceptedAnomalyEnvelope(),
      executeAction: async (actionId, input) => {
        if (actionId === 'workflow.run.list') {
          const limit = typeof input.limit === 'number' ? input.limit : 1;
          listLimits.push(limit);
          return {
            ok: true as const,
            result: {
              runs: allRuns.slice(0, limit),
              projection: 'membership',
              metadataByRunId: {},
            },
          };
        }
        if (actionId === 'workflow.run.invocations.list') {
          const targetRunId = String(input.runId ?? '');
          openedRunIds.push(targetRunId);
          return {
            ok: true as const,
            result: {
              invocations: [newest.rootIndex],
              parentRevision: newest.revision,
              invocationDetails: [{ index: newest.rootIndex, progress: newest.progress, parentRevision: newest.revision }],
            },
          };
        }
        throw new Error(`unexpected_action:${actionId}`);
      },
    });

    await expect(harness.runClaim()).rejects.toBe(harness.stopAfterInitialize);
    expect(listLimits).toEqual([20]);
    expect(openedRunIds).toEqual([newest.run.id]);
    expect(harness.readInitializedRootProgress()).toMatchObject({
      kind: 'available',
      content: { alertConditionStates: qualifyingState },
    });
  });

  it('handles empty prior-run lists and all-unrooted multi-page cursor termination cleanly', async () => {
    const emptyListLimits: number[] = [];
    let emptyInvocationCalls = 0;
    const emptyHarness = makeCoordinatorForScan({
      acceptedEnvelope: makeAcceptedAnomalyEnvelope(),
      executeAction: async (actionId, input) => {
        if (actionId === 'workflow.run.list') {
          emptyListLimits.push(typeof input.limit === 'number' ? input.limit : 1);
          return {
            ok: true as const,
            result: { runs: [], projection: 'membership', metadataByRunId: {} },
          };
        }
        emptyInvocationCalls += 1;
        throw new Error(`unexpected_action:${actionId}`);
      },
    });

    await expect(emptyHarness.runClaim()).rejects.toBe(emptyHarness.stopAfterInitialize);
    expect(emptyListLimits).toEqual([20]);
    expect(emptyInvocationCalls).toBe(0);
    const emptyRoot = emptyHarness.readInitializedRootProgress();
    expect(emptyRoot?.kind).toBe('available');
    if (emptyRoot?.kind === 'available') {
      expect(emptyRoot.content.alertConditionStates).toBeUndefined();
    }

    const template = createWorkflowRunStorageTestkit({
      runId: makeRunUuid(1),
      machineId,
      origin: { kind: 'automation', automationId: 'automation-1' },
      acceptedEnvelope: 'opaque-accepted',
    }).run();
    const unrootedRuns = Array.from({ length: 23 }, (_, index) => ({
      ...template,
      id: makeRunUuid(index + 1),
      state: index % 2 === 0 ? 'failed' as const : 'cancelled' as const,
      availability: { ...template.availability, inspectExecution: false },
    }));
    const pagedListRequests: Array<{ limit?: number; cursor?: string }> = [];
    const openedRunIds: string[] = [];
    const exhaustedHarness = makeCoordinatorForScan({
      acceptedEnvelope: makeAcceptedAnomalyEnvelope(),
      executeAction: async (actionId, input) => {
        if (actionId === 'workflow.run.list') {
          const limit = typeof input.limit === 'number' ? input.limit : 1;
          const cursor = typeof input.cursor === 'string' ? input.cursor : undefined;
          pagedListRequests.push({ limit, ...(cursor ? { cursor } : {}) });
          const offset = cursor ? Number(cursor.replace('offset-', '')) : 0;
          const runs = unrootedRuns.slice(offset, offset + limit);
          const nextOffset = offset + runs.length;
          return {
            ok: true as const,
            result: {
              runs,
              ...(nextOffset < unrootedRuns.length ? { nextCursor: `offset-${nextOffset}` } : {}),
              projection: 'membership',
              metadataByRunId: {},
            },
          };
        }
        if (actionId === 'workflow.run.invocations.list') {
          openedRunIds.push(String(input.runId ?? ''));
          return {
            ok: true as const,
            result: { invocations: [], parentRevision: template.revision, invocationDetails: [] },
          };
        }
        throw new Error(`unexpected_action:${actionId}`);
      },
    });

    await expect(exhaustedHarness.runClaim()).rejects.toBe(exhaustedHarness.stopAfterInitialize);
    expect(pagedListRequests).toEqual([
      { limit: 20 },
      { limit: 20, cursor: 'offset-20' },
    ]);
    expect(openedRunIds).toEqual([]);
    const exhaustedRoot = exhaustedHarness.readInitializedRootProgress();
    expect(exhaustedRoot?.kind).toBe('available');
    if (exhaustedRoot?.kind === 'available') {
      expect(exhaustedRoot.content.alertConditionStates).toBeUndefined();
    }
  });

  it('propagates a typed prior-run page failure without requesting another page', async () => {
    const template = createWorkflowRunStorageTestkit({
      runId: makeRunUuid(1),
      machineId,
      origin: { kind: 'automation', automationId: 'automation-1' },
      acceptedEnvelope: 'opaque-accepted',
    }).run();
    const runs = Array.from({ length: 22 }, (_, index) => ({
      ...template,
      id: makeRunUuid(index + 1),
      state: 'cancelled' as const,
      availability: { ...template.availability, inspectExecution: false },
    }));

    let pageFailureListCalls = 0;
    const pageFailureHarness = makeCoordinatorForScan({
      acceptedEnvelope: makeAcceptedAnomalyEnvelope(),
      executeAction: async (actionId, input) => {
        if (actionId === 'workflow.run.list') {
          pageFailureListCalls += 1;
          if (input.cursor) return { ok: false as const, errorCode: 'run_access_denied', error: 'run_access_denied' };
          const limit = typeof input.limit === 'number' ? input.limit : 1;
          return {
            ok: true as const,
            result: {
              runs: runs.slice(0, limit),
              nextCursor: `offset-${limit}`,
              projection: 'membership',
              metadataByRunId: {},
            },
          };
        }
        if (actionId === 'workflow.run.invocations.list') {
          return {
            ok: true as const,
            result: { invocations: [], parentRevision: template.revision, invocationDetails: [] },
          };
        }
        throw new Error(`unexpected_action:${actionId}`);
      },
    });
    await expect(pageFailureHarness.runClaim()).rejects.toMatchObject({ code: 'run_access_denied' });
    expect(pageFailureListCalls).toBe(2);
  });

  const interveningRoots = [
    { newerRoot: 'run_not_found', outcome: 'inherits' },
    { newerRoot: 'history_not_readable', outcome: 'owed' },
    { newerRoot: 'history_not_readable', outcome: 'delivered' },
    { newerRoot: 'history_not_readable', outcome: 'healthy' },
    { newerRoot: 'history_not_readable', outcome: 'mixed' },
    { newerRoot: 'missing inspectable root', outcome: 'owed' },
    { newerRoot: 'content_unavailable', outcome: 'owed' },
    { newerRoot: 'missing alert state', outcome: 'inherits' },
    { newerRoot: 'empty alert state', outcome: 'inherits' },
  ] as const;
  it.each([
    ...[2, 20].flatMap(count => interveningRoots.map(test => ({ ...test, count }))),
    ...([
      { newerRoot: 'run_access_denied', outcome: 'fails' },
      { newerRoot: 'cancel during open', outcome: 'cancels' },
      { newerRoot: 'failed observation', outcome: 'noncomparable' },
      { newerRoot: 'storage_unavailable', outcome: 'fails' },
      { newerRoot: 'waiting_for_keys', outcome: 'fails' },
      { newerRoot: 'encryption_setup_required', outcome: 'fails' },
      { newerRoot: 'unrecognized_read_failure', outcome: 'fails' },
    ] as const).map(test => ({ ...test, count: 1 })),
  ])(
    '$outcome with $count newer Runs returning $newerRoot',
    async ({ newerRoot, outcome, count }) => {
      const olderRunId = makeRunUuid(count + 1);
      const priorState = {
        notice: {
          conditionFingerprint: 'metric-condition',
          signal: 'active' as const,
          lastDeliveredAt: null,
          lastObservedPeriodTo: 1_700_000,
          reaction: {
            runId: olderRunId,
            comparable: true,
            untold: {
              curve: { points: [{ value: 42, periodStart: 1_600_000, periodEnd: 1_700_000 }], pointIndex: 0 },
              request: { id: 'existing-notice', message: 'Already owed' },
            },
          },
        },
      };
      const newer = await Promise.all(Array.from({ length: count }, (_, index) => createRootedPriorRun({
        priorRunId: makeRunUuid(index + 1),
        rootId: `newer-root-${index}`,
        state: 'failed',
        ...(newerRoot === 'empty alert state' ? { alertConditionStates: {} }
          : newerRoot === 'failed observation' ? { alertConditionStates: priorState, checkReading: { at: 1_900_000, outcome: 'failed' } }
            : {}),
      })));
      const older = await createRootedPriorRun({
        priorRunId: olderRunId,
        rootId: 'older-root',
        state: 'succeeded',
        alertConditionStates: priorState,
      });
      const settledRunId = makeRunUuid(count + 2);
      const settledStates = outcome === 'delivered' || outcome === 'healthy' || outcome === 'mixed' ? {
        notice: {
          ...priorState.notice,
          signal: outcome === 'healthy' ? 'recovered' as const : 'active' as const,
          lastDeliveredAt: outcome === 'healthy' ? null : 1_800_000,
          lastObservedPeriodTo: 1_800_000,
          reaction: { runId: settledRunId, comparable: true },
        },
        ...(outcome === 'mixed' ? { pending: {
          ...priorState.notice, conditionFingerprint: 'other-condition',
          reaction: { ...priorState.notice.reaction, runId: settledRunId },
        } } : {}),
      } : undefined;
      const settled = settledStates ? await createRootedPriorRun({
        priorRunId: settledRunId,
        rootId: 'settled-root',
        state: 'succeeded',
        alertConditionStates: settledStates,
      }) : undefined;
      const priorRuns = [...newer, ...(settled ? [settled] : []), older];
      const openedRunIds: string[] = [];
      const listCursors: unknown[] = [];
      const controller = new AbortController();
      const cancelled = new Error('test_cancelled');
      const harness = makeCoordinatorForScan({
        acceptedEnvelope: makeAcceptedAnomalyEnvelope(),
        executeAction: async (actionId, input) => {
          if (actionId === 'workflow.run.list') {
            listCursors.push(input.cursor);
            expect(input.limit).toBe(20);
            const offset = typeof input.cursor === 'string' ? Number(input.cursor) : 0;
            const end = offset + Number(input.limit);
            return {
              ok: true as const,
              result: {
                runs: priorRuns.slice(offset, end).map(prior => prior.run),
                ...(end < priorRuns.length ? { nextCursor: String(end) } : {}),
                projection: 'membership',
                metadataByRunId: {},
              },
            };
          }
          if (actionId === 'workflow.run.invocations.list') {
            const prior = priorRuns.find(candidate => candidate.run.id === input.runId);
            if (!prior) throw new Error('unexpected_prior_run');
            openedRunIds.push(prior.run.id);
            if (newer.includes(prior) && newerRoot === 'missing inspectable root') {
              return { ok: true as const, result: { invocations: [], invocationDetails: [], parentRevision: prior.revision } };
            }
            if (newer.includes(prior) && newerRoot === 'cancel during open') {
              controller.abort(cancelled);
              return { ok: false as const, errorCode: 'run_not_found', error: 'run_not_found' };
            }
            if (newer.includes(prior) && newerRoot !== 'missing alert state' && newerRoot !== 'empty alert state'
              && newerRoot !== 'failed observation') {
              return { ok: false as const, errorCode: newerRoot, error: newerRoot };
            }
            return {
              ok: true as const,
              result: {
                invocations: [prior.rootIndex],
                parentRevision: prior.revision,
                invocationDetails: [{ index: prior.rootIndex, progress: prior.progress, parentRevision: prior.revision }],
              },
            };
          }
          throw new Error(`unexpected_action:${actionId}`);
        },
      });

      if (outcome === 'fails') {
        await expect(harness.executeScheduledClaim()).resolves.toEqual({ custodySettled: true });
        expect(harness.failRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          runId, errorCode: newerRoot,
        }));
        expect(harness.readInitializedRootProgress()).toBeUndefined();
        expect(openedRunIds).toEqual([newer[0]!.run.id]);
      } else if (outcome === 'cancels') {
        await expect(harness.runClaim(controller.signal)).rejects.toBe(cancelled);
        expect(harness.readInitializedRootProgress()).toBeUndefined();
        expect(openedRunIds).toEqual([newer[0]!.run.id]);
      } else {
        await expect(harness.runClaim()).rejects.toBe(harness.stopAfterInitialize);
        const root = harness.readInitializedRootProgress();
        expect(root?.kind).toBe('available');
        if (root?.kind !== 'available') throw new Error('root_progress_not_opened');
        const expected = settledStates ? {
          notice: { ...settledStates.notice, lastObservedPeriodTo: 0,
            reaction: { ...settledStates.notice.reaction, comparable: false } },
          ...(settledStates.pending ? {
            pending: { ...settledStates.pending, lastObservedPeriodTo: 0,
              reaction: { ...settledStates.pending.reaction, comparable: false } },
          } : {}),
        } : outcome === 'noncomparable' || outcome === 'owed' ? {
          notice: { ...priorState.notice, lastObservedPeriodTo: outcome === 'owed' ? 0 : priorState.notice.lastObservedPeriodTo,
            reaction: { ...priorState.notice.reaction, comparable: false } },
        } : priorState;
        expect(root.content.alertConditionStates).toEqual(expected);
        expect(openedRunIds).toEqual((outcome === 'noncomparable' ? newer
          : settled ? [...newer, settled] : priorRuns).map(prior => prior.run.id));
        expect(listCursors).toEqual(count === 20 ? [undefined, '20'] : [undefined]);
      }
    },
  );
});
