import { tmpdir } from 'node:os';
import { AxiosError, type AxiosResponse } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import {
  ActionIdSchema,
  AutomationRunCauseSchema,
  WorkflowDefinitionV1Schema,
  createActionExecutor,
  materializeWorkflowAcceptedSnapshotV1,
  openWorkflowProgressSnapshotV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  type JsonValue,
  type WorkflowRunStorageOperation,
} from '@happier-dev/protocol';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { executeClaimedRun, type ClaimableRunPayload } from '@/daemon/automation/automationRunExecutor';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const accountId = 'account-fin-defect';
const machineId = 'machine-fin-defect';
const workspaceDir = tmpdir();
const encryption = {
  witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null },
};

async function materializeWorkflow(params: Readonly<{
  runId: string;
  blocks: readonly Record<string, unknown>[];
  inputs?: readonly Record<string, unknown>[];
  inputValues?: Readonly<Record<string, JsonValue>>;
  finalOutput?: Record<string, unknown>;
}>) {
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: params.inputs ?? [],
    defaults: {},
    blocks: params.blocks,
    ...(params.finalOutput ? { finalOutput: params.finalOutput } : {}),
  });
  const materialized = await materializeWorkflowAcceptedSnapshotV1({
    definition,
    context: {
      source: { kind: 'inline' },
      inputs: params.inputValues ?? {},
      machineId,
      executionTarget: { kind: 'session' },
      workspaceTarget: {
        project: { machineId, directory: workspaceDir, checkoutRootPath: workspaceDir },
      },
      origin: { kind: 'direct' },
      authorization: { principal: { kind: 'host' } },
    },
    admission: { kind: 'user' },
    effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async (id) =>
        freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
    },
  });
  if (!materialized.ok) throw new Error(materialized.error.code);
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: params.runId },
    acceptedSnapshot: materialized.snapshot,
  }));
  return { definition, snapshot: materialized.snapshot, acceptedEnvelope };
}

function makeActionExecution(executor: ReturnType<typeof createActionExecutor>) {
  return {
    credentials: {
      token: 'token',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    },
    serverId: 'server-fin-defect',
    machineAdmissionTransport: vi.fn() as never,
    resolveExistingSessionConversation: async () => null,
    detachedRun: {
      actionExecutor: executor as never,
      resolveSessionConversation: async () => null,
    } as never,
    action: {
      executor,
      buildContext: async () => ({
        surface: 'cli' as const,
        authority: 'account_automation' as const,
        callerPermissionMode: 'yolo' as const,
      }),
      observeRun: async () => { throw new Error('unexpected run observation'); },
    },
  };
}

function makeCoordinator(params: Readonly<{
  storage: Pick<ReturnType<typeof createWorkflowRunStorageTestkit>, 'execute' | 'observeChanges'>;
  executor: ReturnType<typeof createActionExecutor>;
}>) {
  return createProductionWorkflowRunCoordinator({
    token: 'token',
    accountId,
    machineId,
    storage: params.storage,
    execution: makeActionExecution(params.executor),
    resolveControllerContext: async () => ({
      surface: 'cli',
      authority: 'account_automation',
      callerPermissionMode: 'yolo',
    }),
    resolveAccountEncryption: async () => ({ kind: 'available', witness: encryption.witness }),
    isAcceptedAuthorizationCurrent: async () => true,
    workspaceScm: {
      realizeWorktree: async () => { throw new Error('unexpected worktree'); },
      inspectLocation: async () => ({
        inspection: { rootPath: workspaceDir, isGitRepository: true, isWorktree: false, branch: 'main', committedRevision: 'abc' },
        canonicalPath: workspaceDir,
      }),
      verifyRecordedWorkspace: async () => 'available',
    },
  });
}

describe('Workflow code/finish production execution and deterministic executor defect settlement', () => {
  it('settles a direct Workflow Run to terminal failed (workflow_execution_failed) instead of hanging in running on a deterministic TypeError', async () => {
    const runId = '00000000-0000-4000-8000-00000000f001';
    const { acceptedEnvelope } = await materializeWorkflow({
      runId,
      blocks: [
        { kind: 'action', id: 'boom', actionId: 'machines.list', input: {} },
      ],
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    const throwingStorage = {
      observeChanges: boundary.observeChanges,
      execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
        if (op.operation === 'invocations.admit') {
          throw new TypeError('context.deps.store.admit is not a function');
        }
        return await boundary.execute(op, options);
      },
    };
    const coordinate = makeCoordinator({
      storage: throwingStorage,
      executor: createActionExecutor({ machinesList: async () => ({ items: [] }) }),
    });
    const claimed: ClaimableRunPayload = {
      protocol: 'v3',
      accountCurrentness: encryption.witness,
      automation: null,
      run: {
        id: runId,
        automationId: null,
        origin: { kind: 'direct' },
        triggerId: null,
        attempt: 0,
        revision: 0,
        leaseExpiresAt: Date.now() + 60_000,
        workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
      },
    };

    const result = await executeClaimedRun({
      machineId,
      claimed,
      heartbeatMs: 60_000,
      leaseDurationMs: 120_000,
      claimClient: {
        heartbeatRun: async ({ leaseDurationMs }) => Date.now() + leaseDurationMs,
        failRun: vi.fn(async () => {}),
      },
      coordinateWorkflowRun: coordinate,
    });

    expect(result).toEqual({ custodySettled: true });
    expect(boundary.calls).toContainEqual(expect.objectContaining({
      operation: 'transition',
      runId,
      state: 'failed',
      errorCode: 'workflow_execution_failed',
      settleCustodyWhenClear: true,
    }));
    const snapshot = await boundary.execute({ operation: 'get', runId });
    expect(snapshot).toMatchObject({
      run: {
        id: runId,
        state: 'failed',
        workflowCustodyState: 'settled',
      },
    });
    const rootRow = boundary.rows().find(row => row.index.parentRecordId === null)!;
    const openedRoot = openWorkflowProgressSnapshotV1({
      mode: 'plain',
      envelope: parseWorkflowStoredContentEnvelopeV1(rootRow.contentEnvelope),
      binding: {
        v: 1, purpose: 'invocation_progress', accountId, runId,
        recordId: rootRow.index.id, sequence: rootRow.index.sequence,
        parentRecordId: null, memberOrdinal: '0', attempt: rootRow.index.attempt,
      },
      destinationEnvelopes: rootRow.destinationEnvelopes,
    });
    expect(openedRoot).toMatchObject({
      kind: 'available',
      content: {
        reason: {
          code: 'workflow_execution_failed',
          message: expect.stringContaining('TypeError: context.deps.store.admit is not a function'),
        },
      },
    });
  });

  it('still rethrows non-deterministic runtime errors so lease-reclaim recovery remains intact', async () => {
    const runId = '00000000-0000-4000-8000-00000000f002';
    const { acceptedEnvelope } = await materializeWorkflow({
      runId,
      blocks: [
        { kind: 'action', id: 'transient', actionId: 'machines.list', input: {} },
      ],
    });
    const boundary = createWorkflowRunStorageTestkit({
      accountId,
      runId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
    });
    const crashingStorage = {
      observeChanges: boundary.observeChanges,
      execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
        if (op.operation === 'invocations.admit') {
          throw new Error('simulated_transient_worker_crash');
        }
        return await boundary.execute(op, options);
      },
    };
    const coordinate = makeCoordinator({
      storage: crashingStorage,
      executor: createActionExecutor({ machinesList: async () => ({ items: [] }) }),
    });

    await expect(coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope,
      accountCurrentness: encryption.witness,
    })).rejects.toThrow('simulated_transient_worker_crash');
  });

  it('fails a begun Run whose only computer the Home refuses, without the request\'s own words', async () => {
    const runId = '00000000-0000-4000-8000-00000000f003';
    const { acceptedEnvelope } = await materializeWorkflow({ runId, blocks: [{ kind: 'action', id: 'refused', actionId: 'machines.list', input: {} }] });
    const boundary = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const refused = new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', undefined, undefined,
      { status: 403, data: { error: 'run_access_denied' } } as AxiosResponse);
    const coordinate = makeCoordinator({
      storage: {
        observeChanges: boundary.observeChanges,
        execute: async (op: WorkflowRunStorageOperation, options?: Parameters<typeof boundary.execute>[1]) => {
          if (op.operation === 'invocations.admit') throw refused;
          return await boundary.execute(op, options);
        },
      },
      executor: createActionExecutor({ machinesList: async () => ({ items: [] }) }),
    });
    await expect(coordinate({ runId, attempt: 0, expectedRevision: 0, acceptedEnvelope, accountCurrentness: encryption.witness,
      endsRun: error => error === refused })).resolves.toMatchObject({ state: 'failed' });
    expect(boundary.run()).toMatchObject({ state: 'failed', workflowCustodyState: 'settled' });
    const root = boundary.rows().find(row => row.index.parentRecordId === null)!;
    expect(root.contentEnvelope).toContain('workflow_execution_failed');
    expect(root.contentEnvelope).not.toMatch(/AxiosError|status code/);
  });

  it('settles a pre-start Automation Run via failRun when executeClaimedRun catches a deterministic TypeError', async () => {
    const failRun = vi.fn(async () => {});
    const claimed: ClaimableRunPayload = {
      protocol: 'v3',
      accountCurrentness: encryption.witness,
      automation: {
        id: 'automation-fin-1',
        name: 'FIN Test Automation',
        enabled: true,
        workflowDefinitionId: null,
        scopeSessionId: null,
      },
      run: {
        id: '00000000-0000-4000-8000-00000000f003',
        automationId: 'automation-fin-1',
        triggerId: null,
        recipeKind: 'workflow-v2',
        attempt: 1,
        revision: 0,
        leaseExpiresAt: Date.now() + 60_000,
        executionInputEnvelope: '{}',
        workflowAcceptedSnapshotEnvelope: undefined,
        automationEvidenceEnvelope: null,
        cause: AutomationRunCauseSchema.parse({ kind: 'manual', invokedAt: Date.now() }),
        resultDelivery: { kind: 'none' },
      },
    };

    const result = await executeClaimedRun({
      machineId,
      claimed,
      heartbeatMs: 60_000,
      leaseDurationMs: 120_000,
      claimClient: {
        heartbeatRun: async ({ leaseDurationMs }) => Date.now() + leaseDurationMs,
        failRun,
      },
      coordinateWorkflowRun: async () => {
        throw new TypeError('pre_init_defect');
      },
    });

    expect(result).toEqual({ custodySettled: true });
    expect(failRun).toHaveBeenCalledTimes(1);
    expect(failRun).toHaveBeenCalledWith(expect.objectContaining({
      protocol: 'v3',
      runId: '00000000-0000-4000-8000-00000000f003',
      machineId,
      attempt: 1,
      errorCode: 'workflow_execution_failed',
    }));
  });

  it.each([
    { name: 'refuses Workflow code when the executor cannot request approval', waiveCommandApproval: false },
    { name: 'executes Workflow code and finish blocks cleanly through the production durable store', waiveCommandApproval: true },
  ])('$name', async ({ waiveCommandApproval }) => {
    const settings = ActionsSettingsV1Schema.parse({
      v: 1,
      approvalWaivedSurfaces: { 'machines.command.run': ['cli'] },
    });
    const executor = createActionExecutor(waiveCommandApproval ? { readActionsSettings: () => settings } : {});
    const codeRunId = '00000000-0000-4000-8000-00000000f004';
    const { acceptedEnvelope: codeEnvelope } = await materializeWorkflow({
      runId: codeRunId,
      inputs: [{ name: 'target', valueType: 'string', required: true }],
      inputValues: { target: 'machine-2' },
      blocks: [
        {
          kind: 'code',
          id: 'pick-target',
          name: 'Pick target',
          code: 'return { outcome: "continue", selected: String(input) };',
          timeoutMs: 10_000,
          input: [{ kind: 'input', name: 'target' }],
          output: {
            kind: 'json',
            schema: {
              type: 'object',
              required: ['outcome', 'selected'],
              additionalProperties: false,
              properties: {
                outcome: { type: 'string' },
                selected: { type: 'string' },
              },
            },
          },
        },
      ],
      finalOutput: { kind: 'result', producer: { blockId: 'pick-target', scope: { kind: 'current' } }, path: [] },
    });
    const codeBoundary = createWorkflowRunStorageTestkit({
      accountId,
      runId: codeRunId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope: codeEnvelope,
    });
    const codeCoordinate = makeCoordinator({
      storage: codeBoundary,
      executor,
    });

    const codeOutcome = await codeCoordinate({
      runId: codeRunId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope: codeEnvelope,
      accountCurrentness: encryption.witness,
    });
    if (!waiveCommandApproval) {
      expect(codeOutcome).toMatchObject({ state: 'failed', reason: 'approvals_not_supported' });
      return;
    }
    expect(codeOutcome).toMatchObject({
      state: 'succeeded',
      finalOutput: { outcome: 'continue', selected: 'machine-2' },
    });

    const finishRunId = '00000000-0000-4000-8000-00000000f005';
    const { acceptedEnvelope: finishEnvelope } = await materializeWorkflow({
      runId: finishRunId,
      blocks: [
        {
          kind: 'code',
          id: 'check-work',
          name: 'Check work',
          code: 'return { outcome: "no_work", summary: "Nothing to do" };',
          timeoutMs: 10_000,
          input: [],
        },
        {
          kind: 'finish',
          id: 'done-no-work',
          outcome: 'no_work',
          summary: { kind: 'result', producer: { blockId: 'check-work', scope: { kind: 'current' } }, path: ['summary'] },
        },
      ],
    });
    const finishBoundary = createWorkflowRunStorageTestkit({
      accountId,
      runId: finishRunId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope: finishEnvelope,
    });
    const finishCoordinate = makeCoordinator({
      storage: finishBoundary,
      executor,
    });

    const finishOutcome = await finishCoordinate({
      runId: finishRunId,
      attempt: 0,
      expectedRevision: 0,
      acceptedEnvelope: finishEnvelope,
      accountCurrentness: encryption.witness,
    });
    expect(finishOutcome).toMatchObject({
      state: 'skipped',
      skippedReason: 'no_work',
      skippedSummary: 'Nothing to do',
    });
  });
});
