import { describe, expect, it } from 'vitest';
import {
  ActionDefinitionV1Schema,
  AutomationRunCauseSchema,
  WorkflowApprovedOperationV1Schema,
  WorkflowDefinitionV1Schema,
  type ActionExecutorContext,
  type WorkflowRunStorageOperation,
} from '@happier-dev/protocol';
import { freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { createActionExecutor, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowApprovedOperationReader } from './workflowApprovedOperation';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const accountId = 'account-sw5-workflow';
const machineId = 'machine-sw5-workflow';
const currentnessWitness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const plainReadEncryption = {
  witness: currentnessWitness,
  runCrypto: { mode: 'plain' as const },
};

function makeWorkspaceScm() {
  return {
    realizeWorktree: async () => { throw new Error('unexpected worktree'); },
    inspectLocation: async () => ({
      inspection: {
        rootPath: '/repo',
        isGitRepository: true,
        isWorktree: false,
        branch: 'main',
        committedRevision: 'abc123',
      },
      canonicalPath: '/repo',
    }),
    verifyRecordedWorkspace: async () => 'available' as const,
  };
}

describe('P-SW5-WORKFLOW: deferred Action approval target prep & local daemon step_witness cost contracts', () => {
  async function runDeferredApprovalScenario(params: Readonly<{
    runId: string;
    withCapture: boolean;
    reclaimAfterHold?: boolean;
  }>) {
    const targetPlugin = { pluginId: 'acme.db', localId: 'create-instance' } as const;
    const qualifiedId = formatQualifiedPluginActionId(targetPlugin);
    const artifactId = `art-approval-${params.runId}`;
    const targetDef = ActionDefinitionV1Schema.parse({
      kindVersion: 1,
      id: qualifiedId,
      title: 'Create Instance',
      description: null,
      safety: 'danger',
      sideEffectClass: 'write',
      executionPlacement: 'machine',
      placements: [],
      slash: null,
      bindings: null,
      examples: null,
      surfaces: { agent: true },
      inputHints: null,
      inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
      outputSchema: { type: 'object', properties: { instanceId: { type: 'string' } }, required: ['instanceId'], additionalProperties: false },
    });
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: {},
      blocks: [{
        kind: 'action',
        id: 'create-db',
        actionId: qualifiedId,
        input: { name: { kind: 'literal', value: 'primary-db' } },
      }],
    });
    const mat = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'inline' },
        inputs: {},
        machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' },
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async () => freezeWorkflowActionContractV1(targetDef),
      },
    });
    if (!mat.ok) throw new Error(`materialize failed: ${mat.error.code}`);

    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: params.runId },
      acceptedSnapshot: mat.snapshot,
    }));
    const storage = createWorkflowRunStorageTestkit({
      runId: params.runId,
      machineId,
      accountId,
      state: 'claimed',
      acceptedEnvelope,
      origin: { kind: 'direct' },
      keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId: params.runId, accountId }),
    });

    type PrepCall = Readonly<{
      callIndex: number;
      actionId: string;
      hasActionContext: boolean;
      captureId: string | null;
    }>;

    const buildCoordinator = (options: Readonly<{
      capturePrefix: string;
      abortAtObserve: boolean;
      observeInstanceId: string;
      prepCalls: PrepCall[];
      capturesInvoked: string[];
    }>) => {
      const exec = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        listContributedActionDefinitions: () => [targetDef],
        readContributedActionSchemas: async () => ({ inputSchema: targetDef.inputSchema, outputSchema: targetDef.outputSchema }),
        invokeContributedAction: async () => ({
          ok: true,
          result: {
            kind: 'approval_request_created',
            actionId: 'action.invoke',
            artifactId,
          },
        }),
      });
      return createProductionWorkflowRunCoordinator({
        token: 'token-sw5',
        accountId,
        machineId,
        storage,
        resolveAccountEncryption: async () => ({ kind: 'available', witness: currentnessWitness }),
        isAcceptedAuthorizationCurrent: async () => true,
        resolveControllerContext: async () => ({ surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default' }),
        workspaceScm: makeWorkspaceScm(),
        execution: {
          serverId: 'home-sw5',
          credentials: { token: 'token-sw5', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
          session: {
            resolveConversation: async () => { throw new Error('unexpected session'); },
            startSession: async () => { throw new Error('unexpected session'); },
            sendMessage: async () => { throw new Error('unexpected session'); },
          },
          detachedRun: {
            actionExecutor: exec,
            start: async () => { throw new Error('unexpected detached'); },
            observe: async () => { throw new Error('unexpected detached'); },
            cancel: async () => { throw new Error('unexpected detached'); },
          },
          action: {
            executor: exec,
            buildContext: async () => ({ surface: 'agent', authority: 'account_automation', callerPermissionMode: 'default' }),
            prepareTargetAction: async (actionId, actionContext) => {
              const callIndex = options.prepCalls.length + 1;
              const captureId = params.withCapture ? `${options.capturePrefix}#${callIndex}` : null;
              options.prepCalls.push({
                callIndex,
                actionId,
                hasActionContext: actionContext !== undefined,
                captureId,
              });
              return {
                definition: targetDef,
                ...(captureId ? {
                  captureResult: (output: unknown) => {
                    options.capturesInvoked.push(captureId);
                    return { capturedBy: captureId, output } as any;
                  },
                } : {}),
              };
            },
            observeApproval: async ({ signal }) => {
              if (options.abortAtObserve) {
                const err = new Error('simulated_daemon_restart');
                err.name = 'AbortError';
                throw err;
              }
              signal.throwIfAborted();
              return { ok: true, result: { instanceId: options.observeInstanceId } };
            },
            observeRun: async () => { throw new Error('unexpected observeRun'); },
          },
        } as any,
      });
    };

    const frame1PrepCalls: PrepCall[] = [];
    const frame1CapturesInvoked: string[] = [];
    const coord1 = buildCoordinator({
      capturePrefix: 'capture',
      abortAtObserve: params.reclaimAfterHold === true,
      observeInstanceId: 'db-fresh',
      prepCalls: frame1PrepCalls,
      capturesInvoked: frame1CapturesInvoked,
    });

    if (!params.reclaimAfterHold) {
      const outcome = await coord1({
        runId: params.runId,
        attempt: 0,
        expectedRevision: storage.run().revision,
        accountCurrentness: currentnessWitness,
        acceptedEnvelope,
      });
      return { outcome, frame1PrepCalls, frame1CapturesInvoked };
    }

    await expect(coord1({
      runId: params.runId,
      attempt: 0,
      expectedRevision: storage.run().revision,
      accountCurrentness: currentnessWitness,
      acceptedEnvelope,
    })).rejects.toThrow('simulated_daemon_restart');

    const frame2PrepCalls: PrepCall[] = [];
    const frame2CapturesInvoked: string[] = [];
    const coord2 = buildCoordinator({
      capturePrefix: 'reclaim-capture',
      abortAtObserve: false,
      observeInstanceId: 'db-reclaimed',
      prepCalls: frame2PrepCalls,
      capturesInvoked: frame2CapturesInvoked,
    });
    const outcome = await coord2({
      runId: params.runId,
      attempt: 0,
      expectedRevision: storage.run().revision,
      accountCurrentness: currentnessWitness,
      acceptedEnvelope,
    });
    return { outcome, frame1PrepCalls, frame1CapturesInvoked, frame2PrepCalls, frame2CapturesInvoked };
  }

  it('prepares target action once on a fresh deferred approval with captureResult and preserves capture#1 with actionContext', async () => {
    const res = await runDeferredApprovalScenario({ runId: 'run-sw5-lead1-capture', withCapture: true });
    expect(res.outcome.state).toBe('succeeded');
    expect(res.frame1PrepCalls).toHaveLength(1);
    expect(res.frame1PrepCalls[0]?.hasActionContext).toBe(true);
    expect(res.frame1CapturesInvoked).toEqual(['capture#1']);
  });

  it('prepares target action once on a fresh deferred approval when captureResult is deliberately undefined', async () => {
    const res = await runDeferredApprovalScenario({ runId: 'run-sw5-lead1-no-capture', withCapture: false });
    expect(res.outcome.state).toBe('succeeded');
    expect(res.frame1PrepCalls).toHaveLength(1);
    expect(res.frame1PrepCalls[0]?.hasActionContext).toBe(true);
    expect(res.frame1CapturesInvoked).toEqual([]);
  });

  it('still prepares target action once on Frame 2 reclaim after daemon abort/restart', async () => {
    const res = await runDeferredApprovalScenario({
      runId: 'run-sw5-lead1-reclaim',
      withCapture: true,
      reclaimAfterHold: true,
    });
    expect(res.outcome.state).toBe('succeeded');
    expect(res.frame1PrepCalls).toHaveLength(1);
    expect(res.frame1PrepCalls[0]?.hasActionContext).toBe(true);
    expect(res.frame1CapturesInvoked).toEqual([]);
    expect(res.frame2PrepCalls).toHaveLength(1);
    expect(res.frame2CapturesInvoked).toEqual(['reclaim-capture#1']);
  });

  async function runPreapprovedActionWorkflow(params: Readonly<{
    runId: string;
    leafCount: number;
    savedTrigger: boolean;
    revokeAfterLeaf?: number;
  }>) {
    const automationId = `auto-${params.runId}`;
    const triggerId = `trg-${params.runId}`;
    const targetPlugin = { pluginId: 'acme.ops', localId: 'ping-target' } as const;
    const qualifiedId = formatQualifiedPluginActionId(targetPlugin);
    const targetDef = ActionDefinitionV1Schema.parse({
      kindVersion: 1,
      id: qualifiedId,
      title: 'Ping Target',
      description: null,
      safety: 'danger',
      sideEffectClass: 'write',
      executionPlacement: 'machine',
      placements: [],
      slash: null,
      bindings: null,
      examples: null,
      surfaces: { agent: true },
      inputHints: null,
      inputSchema: { type: 'object', properties: { seq: { type: 'number' } }, required: ['seq'], additionalProperties: false },
      outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
    });
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: {},
      blocks: Array.from({ length: params.leafCount }, (_, idx) => ({
        kind: 'action' as const,
        id: `leaf-${idx + 1}`,
        actionId: qualifiedId,
        input: { seq: { kind: 'literal', value: idx + 1 } },
      })),
    });

    const scheduledFor = 1_700_000_000_000;
    const cause = AutomationRunCauseSchema.parse({
      kind: 'trigger',
      triggerId,
      triggerKind: 'schedule',
      triggerRevision: 1,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({
        triggerId,
        evidence: { v: 1, kind: 'schedule', scheduledFor },
      }),
      occurredAt: scheduledFor,
      evidence: { scheduledFor },
    });

    const mat = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'inline' },
        inputs: {},
        machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' },
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async () => freezeWorkflowActionContractV1(targetDef),
      },
    });
    if (!mat.ok) throw new Error(`materialize failed: ${mat.error.code}`);

    const steps = Array.from({ length: params.leafCount }, (_, idx) => ({
      actionId: qualifiedId,
      input: { seq: idx + 1 },
    }));
    const parent = params.savedTrigger
      ? {
          actionId: 'workflow.trigger.add' as const,
          input: {
            target: { kind: 'inline', definition: StrictJsonValueSchema.parse(definition) },
            project: { machineId, directory: '/repo' },
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 3_600_000, scheduleExpr: null, timezone: null } },
            actionApproval: 'automatic',
          },
        }
      : {
          actionId: 'workflow.run.start' as const,
          input: {
            target: { kind: 'inline', definition: StrictJsonValueSchema.parse(definition) },
            project: { machineId, directory: '/repo' },
            actionApproval: 'automatic',
          },
        };
    const approvedOperation = WorkflowApprovedOperationV1Schema.parse({
      parent,
      approvedBy: { accountId },
      steps,
    });
    const acceptedSnapshot = { ...mat.snapshot, approvedOperation };
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: params.runId },
      acceptedSnapshot,
    }));

    const storage = createWorkflowRunStorageTestkit({
      runId: params.runId,
      machineId,
      accountId,
      state: 'claimed',
      acceptedEnvelope,
      origin: params.savedTrigger ? { kind: 'automation', automationId, cause } : { kind: 'direct' },
      keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId: params.runId, accountId }),
    });

    const readerStorageOps: WorkflowRunStorageOperation['operation'][] = [];
    const readerStorage = {
      execute: async (op: WorkflowRunStorageOperation, opts?: Readonly<{ signal?: AbortSignal }>) => {
        readerStorageOps.push(op.operation);
        return await storage.execute(op, opts);
      },
    };

    let triggerEnabled = true;
    let resolveEncryptionCalls = 0;
    let savedTriggerConsentCalls = 0;
    let savedTriggerConsentPrepareCalls = 0;
    let currentPhase: 'prepare' | 'dispatch' = 'prepare';
    const approvedOpReader = createWorkflowApprovedOperationReader({
      storage: readerStorage,
      nativeAccountId: accountId,
      resolveEncryption: async () => {
        resolveEncryptionCalls += 1;
        return plainReadEncryption;
      },
      readSavedTriggerConsent: async (input) => {
        savedTriggerConsentCalls += 1;
        if (currentPhase === 'prepare') savedTriggerConsentPrepareCalls += 1;
        return triggerEnabled ? input.operation : null;
      },
    });

    let effects = 0;
    let approvalsRequired = 0;
    let firstDispatchContext: ActionExecutorContext | undefined;
    const readApprovedOpPhases: Array<'prepare' | 'dispatch'> = [];
    const exec = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      listContributedActionDefinitions: () => [targetDef],
      readContributedActionSchemas: async () => ({ inputSchema: targetDef.inputSchema, outputSchema: targetDef.outputSchema }),
      readApprovedOperation: async (req) => {
        currentPhase = req.phase;
        readApprovedOpPhases.push(req.phase);
        return req.runId ? await approvedOpReader({ ...req, runId: req.runId }) : null;
      },
      invokeContributedAction: async (req) => {
        firstDispatchContext ??= req.context;
        const op = readHostReviewedChildOperationV1(req.context, qualifiedId, req.input);
        if (resolveActionApprovalRouting({
          actionId: 'action.invoke',
          profileActionId: qualifiedId,
          spec: getActionSpec('action.invoke'),
          settings: normalizeActionsSettingsV1({ v: 1, actions: {} }),
          context: req.context,
          defaultSafety: targetDef.safety,
          defaultConfirmation: true,
          input: req.input,
          approvedOperation: op,
        }).required) {
          approvalsRequired += 1;
          return { ok: false, errorCode: 'approval_required', error: 'approval_required' };
        }
        effects += 1;
        if (params.revokeAfterLeaf !== undefined && effects === params.revokeAfterLeaf) {
          triggerEnabled = false;
        }
        return { ok: true, result: { ok: true } };
      },
    });

    const coord = createProductionWorkflowRunCoordinator({
      token: 'token-sw5',
      accountId,
      machineId,
      storage,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentnessWitness }),
      isAcceptedAuthorizationCurrent: async () => true,
      resolveControllerContext: async () => ({
        surface: 'agent',
        authority: 'account_automation',
        runtimeAccountId: accountId,
        callerPermissionMode: 'default',
      }),
      workspaceScm: makeWorkspaceScm(),
      execution: {
        serverId: 'home-sw5',
        credentials: { token: 'token-sw5', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        session: {
          resolveConversation: async () => { throw new Error('unexpected session'); },
          startSession: async () => { throw new Error('unexpected session'); },
          sendMessage: async () => { throw new Error('unexpected session'); },
        },
        detachedRun: {
          actionExecutor: exec,
          start: async () => { throw new Error('unexpected detached'); },
          observe: async () => { throw new Error('unexpected detached'); },
          cancel: async () => { throw new Error('unexpected detached'); },
        },
        action: {
          executor: exec,
          buildContext: async (execution) => ({
            surface: 'agent',
            authority: 'account_automation',
            runtimeAccountId: accountId,
            actionCaller: { kind: 'workflowRun', runId: execution.runId, authorization: execution.authorization },
            executionRunWorkflowRunId: execution.runId,
            callerPermissionMode: execution.authorization.admittedPermissionCeiling,
          }),
          prepareTargetAction: async (actionId) => actionId === qualifiedId ? { definition: targetDef } : { definition: null },
          observeRun: async () => { throw new Error('unexpected observeRun'); },
        },
      } as any,
    });

    const initialSnapshot = await storage.execute({ operation: 'get', runId: params.runId }) as any;
    const callsBeforeCoordinate = storage.calls.length;
    const outcome = await coord({
      runId: params.runId,
      ...(params.savedTrigger ? { automationId, automationCause: cause } : {}),
      attempt: 0,
      expectedRevision: storage.run().revision,
      accountCurrentness: currentnessWitness,
      acceptedEnvelope,
      workflowSnapshot: initialSnapshot,
    });
    const coordinatorStorageCalls = storage.calls.slice(callsBeforeCoordinate).map(c => c.operation);

    return {
      outcome,
      effects,
      approvalsRequired,
      readApprovedOpPhases,
      readerStorageOps,
      resolveEncryptionCalls,
      savedTriggerConsentCalls,
      savedTriggerConsentPrepareCalls,
      coordinatorStorageCalls,
      firstDispatchContext,
      approvedOpReader,
      qualifiedId,
    };
  }

  it('eliminates +2N reader storage.get + invocations.get on saved-trigger preapproved Action leaves while keeping server revocation checks', async () => {
    const N = 5;
    const res = await runPreapprovedActionWorkflow({
      runId: 'run-sw5-cand3-n5',
      leafCount: N,
      savedTrigger: true,
    });

    expect(res.outcome.state).toBe('succeeded');
    expect(res.effects).toBe(N);
    expect(res.approvalsRequired).toBe(0);
    // Prepare phase still skips with unpersisted_prepare (0 HTTP / 0 consent reads).
    expect(res.readApprovedOpPhases.filter(p => p === 'prepare')).toHaveLength(N);
    expect(res.readApprovedOpPhases.filter(p => p === 'dispatch')).toHaveLength(N);
    expect(res.savedTriggerConsentPrepareCalls).toBe(0);
    // Server-side saved-trigger consent check still runs once per dispatched leaf.
    expect(res.savedTriggerConsentCalls).toBe(N);
    // In-frame step_witness eliminates ALL redundant reader storage.get, invocations.get, and encryption reads.
    expect(res.readerStorageOps.filter(op => op === 'get')).toHaveLength(0);
    expect(res.readerStorageOps.filter(op => op === 'invocations.get')).toHaveLength(0);
    expect(res.resolveEncryptionCalls).toBe(0);
    // Total coordinator storage ops = initialize (1) + N*(invocations.admit + invocations.fact) + transition (1) = 2 + 2N.
    expect(res.coordinatorStorageCalls).toHaveLength(2 + 2 * N);
  });

  it('still interrupts mid-Run on leaf 3 with approval_required when saved-trigger consent is revoked after leaf 2', async () => {
    const res = await runPreapprovedActionWorkflow({
      runId: 'run-sw5-cand3-revoked',
      leafCount: 5,
      savedTrigger: true,
      revokeAfterLeaf: 2,
    });

    expect(res.outcome.state).toBe('interrupted');
    expect('reason' in res.outcome ? res.outcome.reason : undefined).toBe('approval_required');
    expect(res.effects).toBe(2);
    expect(res.approvalsRequired).toBe(1);
    expect(res.savedTriggerConsentCalls).toBe(3);
    expect(res.savedTriggerConsentPrepareCalls).toBe(0);
    expect(res.readerStorageOps.filter(op => op === 'get')).toHaveLength(0);
    expect(res.readerStorageOps.filter(op => op === 'invocations.get')).toHaveLength(0);
    expect(res.resolveEncryptionCalls).toBe(0);
  });

  it('eliminates redundant reader storage ops on direct preapproved Action leaves and clears the witness after dispatch', async () => {
    const N = 3;
    const res = await runPreapprovedActionWorkflow({
      runId: 'run-sw5-direct-n3',
      leafCount: N,
      savedTrigger: false,
    });

    expect(res.outcome.state).toBe('succeeded');
    expect(res.effects).toBe(N);
    expect(res.readerStorageOps.filter(op => op === 'get')).toHaveLength(0);
    expect(res.readerStorageOps.filter(op => op === 'invocations.get')).toHaveLength(0);
    expect(res.resolveEncryptionCalls).toBe(0);
    expect(res.coordinatorStorageCalls).toHaveLength(2 + 2 * N);

    // Witness is cleared in finally immediately after dispatch settles: reusing the captured context
    // after dispatch falls back to fresh storage.get and rejects the settled Run.
    expect(res.firstDispatchContext).toBeDefined();
    const opsBeforePostDispatch = res.readerStorageOps.length;
    const postDispatchRead = await res.approvedOpReader({
      runId: 'run-sw5-direct-n3',
      actionId: 'action.invoke',
      input: { action: { pluginId: 'acme.ops', localId: 'ping-target' }, input: { seq: 1 } },
      semanticInput: { action: { pluginId: 'acme.ops', localId: 'ping-target' }, input: { seq: 1 } },
      context: res.firstDispatchContext!,
      phase: 'dispatch',
    });
    expect(postDispatchRead).toBeNull();
    expect(res.readerStorageOps.slice(opsBeforePostDispatch)).toContain('get');
  });
});
