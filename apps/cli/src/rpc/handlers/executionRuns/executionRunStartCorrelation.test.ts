import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { SESSION_RPC_METHODS, RPC_METHODS } from '@happier-dev/protocol/rpc';
import axios from 'axios';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { buildActionExecutorContextForRpc } from '../_actionDispatchAdapter';
import { deriveExecutionRunIdFromActionRequestId } from '@/agent/runtime/bridges/executionRun/startExecutionRun';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { reloadConfiguration } from '@/configuration';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';

const runtimeFactoryMock = vi.hoisted(() => ({
  createExecutionRunBridgeRuntime: vi.fn(),
}));
const markerWriterMock = vi.hoisted(() => ({
  writeExecutionRunMarker: vi.fn<(marker: Readonly<Record<string, unknown>>) => Promise<void>>(
    async () => {},
  ),
}));

vi.mock('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: runtimeFactoryMock.createExecutionRunBridgeRuntime,
}));

vi.mock('@/daemon/executionRunRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/executionRunRegistry')>()),
  writeExecutionRunMarker: markerWriterMock.writeExecutionRunMarker,
}));

// The Session RPC process reaches daemon admission over HTTP. Keep the request
// owner and response parser real while admitting this fixture's isolated Runs.
vi.mock('@/daemon/controlHttp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/controlHttp')>();
  const { EXECUTION_RUN_ADMISSION_PATH } = await import('@/daemon/lifecycle/admissionDrain');
  return {
    ...actual,
    daemonPost: async (...args: Parameters<typeof actual.daemonPost>) => args[0] === EXECUTION_RUN_ADMISSION_PATH
      ? { admitted: true }
      : actual.daemonPost(...args),
  };
});

import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';

import { createExecutionRunRpcActionExecutor } from './dispatchExecutionRunRpcAction';
import {
  registerExecutionRunRpcHandlers,
  type ExecutionRunRpcHandlerContext,
} from './registerExecutionRunRpcHandlers';

const TEST_BACKEND_ID = `${'task'}.${'backend'}` as never;

/**
 * A reused correlation value is the exact predecessor-shaped input this owner
 * must tolerate without acquiring accepted-start correlation semantics.
 */
const REUSED_START_REQUEST_ID = 'reused-start-request-1';

function createDetachedTaskStartInput(params: Readonly<{
  instructions: string;
  startRequestId?: string;
}>): Record<string, unknown> {
  return {
    sessionId: null,
    ...(params.startRequestId ? { startRequestId: params.startRequestId } : {}),
    intent: 'task',
    backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
    instructions: params.instructions,
    intentInput: { input: { topic: 'execution lifecycle' } },
    permissionMode: 'read_only',
    retentionPolicy: 'ephemeral',
    runClass: 'bounded',
    ioMode: 'request_response',
  };
}

function createDetachedStartHarness() {
  runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => {
    const runtime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => {
        runtime.emitMessage({ type: 'model-output', fullText: 'bounded result' } as AgentMessage);
      },
      onWaitForTurnCompletion: async () => {},
    });
    return runtime as ExecutionRunHostRuntime;
  });

  const manager = new ExecutionRunHostBridge({
    parentProvider: TEST_BACKEND_ID,
    cwd: process.cwd(),
    sendAcp: async () => {},
    getNowMs: () => 1_700_000_000_000,
  });
  const start = vi.spyOn(manager, 'start');
  const executor = createExecutionRunRpcActionExecutor({
    manager,
    context: { sessionId: null, cwd: process.cwd() },
    policy: resolveExecutionRunPolicy({
      defaults: {
        boundedTimeoutMs: null,
        reviewBoundedTimeoutMs: null,
        maxTurns: null,
      },
    }),
    isExecutionRunsEnabled: () => true,
  });

  return { manager, start, executor };
}

describe('execution.run.start correlation freedom', () => {
  let happyHomeDir: string;
  beforeEach(async () => {
    happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-start-correlation-'));
    vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
    vi.stubEnv('HAPPIER_EXPERIMENTAL_EXECUTION_RUNS', '1');
    reloadConfiguration();
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReset();
    markerWriterMock.writeExecutionRunMarker.mockClear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(happyHomeDir, { recursive: true, force: true });
  });

  it.each([false, true])('keeps admitted Workflow native custody through direct Action transport (miswired=%s)', async miswired => {
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v1/artifacts') return { status: 200, data: [] };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (path.includes('/acp/')) return { status: 200, data: { status: 'absent' } };
      throw new Error(`Unexpected HTTP read: ${path}`);
    });
    const { manager, executor: nativeExecutor } = createDetachedStartHarness();
    let releaseTurn!: () => void;
    const turn = new Promise<void>(resolve => { releaseTurn = resolve; });
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => createTestExecutionRunHostRuntime({
      onWaitForTurnCompletion: () => turn,
      onCancel: () => releaseTurn(),
      onDispose: () => releaseTurn(),
    }));
    const actionRequestId = 'workflow-input-v2:reclaim-owned-input:execution-run-start';
    const expectedRunId = deriveExecutionRunIdFromActionRequestId(actionRequestId);
    const capabilities = createCapabilitiesService({
      capabilities: [executionRunsCapability],
      checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
      buildContext: async () => { throw new Error('Effectful capability discovery is unavailable'); },
    });
    const deps = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine-1', workflowRunId: 'workflow-1', invoke: async (method, input, options) => {
        if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
        const localActionContext = { ...options?.localActionContext };
        // Removing this actual in-process binding must reproduce the custody
        // split: the native owner must never trust a same-named public field.
        if (miswired) delete localActionContext.actionCaller;
        // This native transport belongs to an already admitted Machine caller.
        // Keep requester attribution distinct from the Workflow custody toggle.
        const context = buildActionExecutorContextForRpc({ localActionContext, serverId: 'home-1',
          machineAdmission: { actorAccountId: 'account-1', custodianAccountId: 'account-1',
            machineId: 'machine-1', installationId: 'installation-1', role: 'manage', encryptionMode: 'plain' },
        });
        const actionId = method === SESSION_RPC_METHODS.EXECUTION_RUN_START ? 'execution.run.start'
          : method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP ? 'execution.run.stop' : 'execution.run.get';
        const result = await nativeExecutor.execute(actionId, input, context);
        return result.ok ? result.result : result;
      } } });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"execution.run.start": Object.keys(ActionSurfaceSchema.shape), "execution.run.stop": Object.keys(ActionSurfaceSchema.shape), "execution.run.get": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps, isActionEnabled: () => true });
    const workflowContext = { surface: 'rpc' as const, authority: 'account_automation' as const,
      actionRequestId, executionRunTargetMachineId: 'machine-1',
      actionCaller: { kind: 'workflowRun' as const, runId: 'workflow-1', authorization: {
        admittedPermissionCeiling: 'read-only' as const, principal: { kind: 'host' as const },
      } },
      callerPermissionMode: 'read-only',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const },
    };
    try {
      const started = await executor.execute('execution.run.start', createDetachedTaskStartInput({ instructions: 'Keep exact input custody.' }), workflowContext);
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      const actualRunId = manager.listPublic()[0]!.runId;
      expect(actualRunId === expectedRunId).toBe(!miswired);
      expect(manager.get(actualRunId)?.status).toBe('running');
      const reclaimed = await executor.execute('execution.run.get', { sessionId: null, runId: expectedRunId }, workflowContext);
      if (miswired) {
        expect(reclaimed).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
        expect(manager.get(actualRunId)).not.toBeNull();
      } else {
        expect(reclaimed, JSON.stringify(reclaimed)).toMatchObject({ ok: true, result: { run: { runId: actualRunId } } });
        await expect(executor.execute('execution.run.start', createDetachedTaskStartInput({ instructions: 'Keep exact input custody.' }), workflowContext))
          .resolves.toMatchObject({ ok: true, result: { runId: actualRunId } });
        expect(manager.listPublic()).toHaveLength(1);
        await expect(executor.execute('execution.run.stop', { sessionId: null, runId: expectedRunId }, workflowContext))
          .resolves.toMatchObject({ ok: true });
        expect(manager.get(actualRunId)?.status).toBe('cancelled');
        expect(manager.listPublic()).toHaveLength(1);
        // One step that starts several Agents owns one Run per Agent, and a retry of the step finds the same Runs.
        const startPanel = async () => {
          const result = await executor.execute('subagents.plan.start', { target: { kind: 'detached' },
            instructions: 'Plan the change.', backendTargetKeys: ['agent:claude', 'agent:codex', 'agent:codex'],
          }, { ...workflowContext, surface: 'cli', actionRequestId: 'workflow-1/panel/0' });
          expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
          return (result as { result: { results: { result: { runId: string } }[] } }).result.results.map(entry => entry.result?.runId ?? entry);
        };
        const panel = await startPanel();
        expect(panel[0]).toBe(deriveExecutionRunIdFromActionRequestId('workflow-1/panel/0'));
        expect(new Set(panel).size, JSON.stringify(panel)).toBe(3);
        expect(await startPanel()).toEqual(panel);
        expect(manager.listPublic()).toHaveLength(4);
      }
    } finally { releaseTurn(); await manager.dispose(); }
  });

  it('treats raw parent refs as correlation and keeps a human start at depth zero', async () => {
    const { manager, executor } = createDetachedStartHarness();
    try {
      const result = await executor.execute('execution.run.start', {
        ...createDetachedTaskStartInput({ instructions: 'Human-started task.' }),
        parentRunId: 'unknown-parent-run',
        parentCallId: 'unknown-parent-call',
      }, { surface: 'rpc' });
      expect(result).toMatchObject({ ok: true });
      expect(manager.listPublic()).toHaveLength(1);
      const runId = manager.listPublic()[0]!.runId;
      expect(manager.get(runId)?.depth).toBe(0);
    } finally {
      await manager.dispose();
    }
  });

  it.each([
    {
      name: 'materially different requests',
      secondInstructions: 'Second, materially different bounded task.',
    },
    {
      name: 'byte-identical repeated requests',
      secondInstructions: 'First bounded task.',
    },
  ] as const)('creates a distinct run per accepted start for %s that reuse one correlation id', async ({ secondInstructions }) => {
    const { manager, start, executor } = createDetachedStartHarness();

    try {
      const first = await executor.execute('execution.run.start', createDetachedTaskStartInput({
        instructions: 'First bounded task.',
        startRequestId: REUSED_START_REQUEST_ID,
      }), { surface: 'rpc' });
      const second = await executor.execute('execution.run.start', createDetachedTaskStartInput({
        instructions: secondInstructions,
        startRequestId: REUSED_START_REQUEST_ID,
      }), { surface: 'rpc' });

      expect(first).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
      expect(second).toMatchObject({ ok: true, result: { runId: expect.any(String) } });

      const firstRunId = (first as { result: { runId: string } }).result.runId;
      const secondRunId = (second as { result: { runId: string } }).result.runId;
      // A reused correlation id must never resolve a caller onto an earlier run.
      expect(secondRunId).not.toBe(firstRunId);
      expect(manager.get(firstRunId)).not.toBeNull();
      expect(manager.get(secondRunId)).not.toBeNull();

      expect(start).toHaveBeenCalledTimes(2);
      for (const [startParams] of start.mock.calls) {
        // The reused value stays an inert passthrough input: nothing derives a
        // request fingerprint from it, so no second dispatch authority exists.
        expect(startParams).not.toHaveProperty('startRequestFingerprint');
      }
      for (const [marker] of markerWriterMock.writeExecutionRunMarker.mock.calls) {
        // The marker is diagnostic visibility, never a durable start receipt.
        expect(marker).not.toHaveProperty('startRequestId');
        expect(marker).not.toHaveProperty('startRequestFingerprint');
      }
    } finally {
      await manager.dispose();
    }
  });

  it('invokes the incumbent run manager exactly once for an ordinary start', async () => {
    const { manager, start, executor } = createDetachedStartHarness();

    try {
      const started = await executor.execute('execution.run.start', createDetachedTaskStartInput({
        instructions: 'Ordinary bounded task.',
      }), { surface: 'rpc' });

      expect(started).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
      expect(start).toHaveBeenCalledTimes(1);
      expect(runtimeFactoryMock.createExecutionRunBridgeRuntime).toHaveBeenCalledTimes(1);
      expect(manager.listPublic()).toHaveLength(1);
    } finally {
      await manager.dispose();
    }
  });

  it.each(['bounded', 'long_lived'] as const)('keeps a %s Run on the admitted request whose input its Agent took last', async runClass => {
    const { manager, executor } = createDetachedStartHarness();
    let endTurn!: () => void;
    let turnOpen = false;
    const turn = new Promise<void>(resolve => { endTurn = resolve; });
    const steer = vi.fn<NonNullable<ExecutionRunHostRuntime['steerInput']>>(async () => ({ status: 'admitted' }));
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => ({ ...createTestExecutionRunHostRuntime({
      onWaitForTurnCompletion: () => { turnOpen = true; return turn; }, onCancel: () => endTurn(), onDispose: () => endTurn(),
    }), steerInput: steer }));
    const from = (requestRef: string) => ({ surface: 'rpc' as const, runtimeAccountId: 'owner', actionRequestAttributionV1: named(requestRef),
      requesterWorkAttributionV1: { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' } });
    const named = (requestRef: string, accountId = 'owner') => ({ requestRef, requester: { serverId: 'home', accountId },
      persona: { serverId: 'home', sessionId: 'shared-session' }, origin: null });
    try {
      const started = await executor.execute('execution.run.start', { sessionId: null, intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Keep working.', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass, ioMode: 'request_response', actionRequestAttributionV1: named('first', 'someone-else'),
      }, from('first'));
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      const { runId } = manager.listPublic()[0]!;
      const current = () => manager.get(runId)?.launch?.actionRequestAttributionV1;
      expect(current()).toEqual(named('first'));
      if (runClass === 'long_lived') void executor.execute('execution.run.send', { sessionId: null, runId, message: 'Begin.' },
        from('first'));
      await vi.waitFor(() => expect(turnOpen).toBe(true));
      const send = (requestRef: string, delivery: 'steer' | 'steer_if_supported' = 'steer_if_supported') => executor.execute(
        'execution.run.send', { sessionId: null, runId, message: 'One more thing.', delivery }, from(requestRef));
      const sent = await send('second');
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      expect(current()).toEqual(named('second'));
      // Input the Agent refuses leaves the Run as it was; a lost answer counts as taken.
      const refusal = { status: 'rejected', diagnostic: { code: 'refused', severity: 'error' }, retryable: false } as const;
      steer.mockResolvedValueOnce(refusal);
      expect(await send('refused', 'steer')).toMatchObject({ ok: false });
      expect(current()).toEqual(named('second'));
      // Without "Steer now" it waits for a turn of its own, and the Run changes hands only with that turn.
      steer.mockResolvedValueOnce(refusal);
      const refusedSteers = steer.mock.calls.length;
      const waiting = send('waiting');
      await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(refusedSteers + 1));
      expect(current()).toEqual(named('second'));
      steer.mockRejectedValueOnce(new Error('connection lost'));
      expect(await send('unanswered')).toMatchObject({ ok: false, errorCode: 'execution_run_send_outcome_unknown' });
      expect(current()).toEqual(named('unanswered'));
      endTurn();
      expect(await waiting).toMatchObject({ ok: true });
      expect(current()).toEqual(named('waiting'));
    } finally {
      endTurn();
      await manager.dispose();
    }
  });

  it.each([
    'save retry', 'released replay', 'completed replay', 'definite refusal', 'release failed', 'saved plan', 'lead title',
  ] as const)('settles an Always Delegate Start and its Task: %s', async scenario => {
    const sessionId = 'session-owner';
    const scope = { serverId: 'home', accountId: 'owner' };
    const instructions = 'Inspect the change.';
    const rows = new Map<string, { key: string; value: unknown; version: number }>();
    let refuseSave = scenario === 'save retry';
    let refusedReleases = 0;
    let refusedSaves = 0;
    const port: AccountJsonKvCollectionPort = {
      read: async key => rows.get(key) ?? { value: null, version: -1 },
      list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        if (refuseSave) {
          refusedSaves += 1;
          throw new Error('Account storage unavailable');
        }
        if (scenario === 'release failed' && mutations.some(mutation => mutation.key.startsWith('todo.')
          && (mutation.value as { state?: string })?.state === 'unstarted' && mutation.version > 0)) {
          refusedReleases += 1;
          throw Object.assign(new Error('Task release unavailable'), { code: 'task_release_unavailable' });
        }
        const errors = mutations.flatMap(mutation => {
          const previous = rows.get(mutation.key) ?? { key: mutation.key, value: null, version: -1 };
          return mutation.version !== previous.version ? [previous] : [];
        });
        if (errors.length) return { success: false, errors };
        const results = mutations.map(mutation => {
          const row = { ...mutation, version: mutation.version + 1 };
          rows.set(row.key, row);
          return { key: row.key, version: row.version };
        });
        return { success: true, results };
      },
    };
    const listTasks = () => executeInternalTaskAction({ actionId: 'tasks.internal.list', input: {}, scope, port,
      requireCurrent() {}, createId: () => 'unused' });
    const providerInputs: { tasks: Awaited<ReturnType<typeof listTasks>>; prompt: string }[] = [];
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => createTestExecutionRunHostRuntime({
      onSendPrompt: async (_runtimeId, prompt) => { providerInputs.push({ tasks: await listTasks(), prompt }); },
    }));
    const ownAccount = createActionExecutor({
      readActionsSettings: () => normalizeActionsSettingsV1({
        v: 1, actions: {}, approvalWaivedSurfaces: { 'tasks.internal.create': ['agent'], 'tasks.internal.transition': ['agent'] },
      }),
      sessionList: async () => ({ sessions: [] }),
      sessionSendMessage: async input => ({ status: 'accepted', localId: input.localId }),
      internalTaskAction: async ({ actionId, input, claimant }) => executeInternalTaskAction({
        actionId, input, claimant, scope, port, requireCurrent() {}, createId: () => 'unused',
      }),
    });
    const budgetRegistry = new ExecutionBudgetRegistry();
    if (scenario === 'definite refusal' || scenario === 'release failed') {
      // Inject an owner failure at the last pre-registration operation.
      vi.spyOn(budgetRegistry, 'tryAcquireExecutionRun').mockImplementation(() => {
        throw Object.assign(new Error('Run start refused'), { code: 'execution_run_not_allowed' });
      });
    }
    const manager = new ExecutionRunHostBridge({
      parentProvider: TEST_BACKEND_ID, cwd: process.cwd(), sendAcp: async () => {}, getNowMs: () => 1_700_000_000_000,
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      budgetRegistry,
    });
    const executor = createExecutionRunRpcActionExecutor({
      manager,
      context: { sessionId, cwd: process.cwd(), serverId: scope.serverId, runtimeAccountId: scope.accountId,
        resolveOwnAccountActionExecutor: async () => ownAccount,
        getSessionMetadata: () => scenario === 'lead title' ? {
          summary: { text: 'Release the update', updatedAt: 1 }, name: 'Old Session name',
        } : null },
      policy: resolveExecutionRunPolicy(),
      isExecutionRunsEnabled: () => true,
    });
    const caller = {
      surface: 'agent', authority: 'account_automation', bypassApprovals: true,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      agentStartContext: {
        caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        baseline: { machineId: 'machine_1', directory: process.cwd() },
        roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4, callerPermissionCeiling: 'yolo',
      },
      defaultSessionId: sessionId, actionRequestId: 'delegate-request',
      actionRequestAttributionV1: { requestRef: 'lead-input', requester: scope, persona: { serverId: scope.serverId, sessionId }, origin: null },
      workStartPreferencesV1: { v: 1, saveAsTasks: 'always' },
    } as const;
    const start = (taskId?: string, actionRequestId: string = caller.actionRequestId, taskInstructions = instructions) =>
      executor.execute('execution.run.start', {
        sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: taskInstructions,
        ...(taskId === undefined ? {} : { intentInput: { taskId } }),
        modelSelection: null,
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      }, { ...caller, actionRequestId });
    const changeTask = (input: unknown, runId?: string) => executeInternalTaskAction({
      actionId: 'tasks.internal.transition', input, claimant: { sessionId, runId }, scope, port, requireCurrent() {}, createId: () => 'unused',
    });
    try {
      if (scenario === 'lead title') {
        await expect(start()).resolves.toMatchObject({ ok: true });
        await expect(start(undefined, 'second-delegate-request', 'Check the release.'))
          .resolves.toMatchObject({ ok: true });

        const inventory = await listTasks();
        if (inventory.status !== 'ok') throw new Error(JSON.stringify(inventory));
        const job = inventory.todos.find(todo => todo.group);
        expect(job).toMatchObject({ title: 'Release the update' });
        expect(inventory.todos.filter(todo => todo.parentId === job!.id).map(todo => todo.title).sort())
          .toEqual(['Check the release.', instructions]);
        return;
      }
      if (scenario === 'save retry') {
        const failedStarts = [await start(), await start()];
        expect(refusedSaves, JSON.stringify(failedStarts)).toBe(2);
        expect(manager.listPublic()).toEqual([]);
        expect(providerInputs).toEqual([]);
        expect(failedStarts).toMatchObject([{ ok: false }, { ok: false }]);
        await expect(listTasks()).resolves.toMatchObject({ status: 'ok', todos: [] });
        refuseSave = false;
      }
      let planTaskId: string | undefined;
      if (scenario === 'saved plan') {
        const saved = await executeInternalTaskAction({ actionId: 'tasks.internal.create',
          input: { plan: { source: { kind: 'native_exit_plan', id: 'adopted-plan' }, sessionId,
            tasks: [{ id: 'inspect', title: instructions }] } },
          scope, port, requireCurrent() {}, createId: () => 'unused' });
        if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
        planTaskId = saved.tasks[0]!.taskId;
        await expect(changeTask({ taskId: planTaskId, scope, expectedVersion: 0, state: 'started',
          claim: { kind: 'take', attemptBinding: { sessionId }, takeKey: 'plan-start' } }))
          .resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: { sessionId } } });
      }
      const result = await start(planTaskId);
      if (scenario === 'definite refusal' || scenario === 'release failed') {
        expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed',
          details: { executionRunStart: { runCreation: 'noRunCreated' } } });
        expect(refusedReleases).toBe(scenario === 'release failed' ? 1 : 0);
        expect(manager.listPublic()).toEqual([]);
        expect(providerInputs).toEqual([]);
        const inventory = await listTasks();
        expect(inventory).toMatchObject({
          status: 'ok', todos: [scenario === 'definite refusal'
            ? { state: 'unstarted' }
            : { state: 'started', attemptBinding: { sessionId, runId: expect.any(String) } }],
        });
        if (scenario === 'definite refusal' && inventory.status === 'ok') {
          expect(inventory.todos[0]).not.toHaveProperty('attemptBinding');
        }
        return;
      }

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
      const [run] = manager.listPublic();
      expect(run).toBeDefined();
      const attemptBinding = { sessionId, runId: run!.runId };
      await vi.waitFor(() => expect(providerInputs[0]).toMatchObject({
        prompt: expect.stringContaining(instructions),
        tasks: { status: 'ok', todos: [{
          state: 'started', attemptBinding, ...(planTaskId === undefined ? {} : { id: planTaskId }),
        }] },
      }));
      if (scenario === 'released replay' || scenario === 'completed replay') {
        const before = await listTasks();
        if (before.status !== 'ok') throw new Error(JSON.stringify(before));
        const [todo] = before.todos;
        const released = scenario === 'released replay';
        await expect(changeTask({ taskId: todo!.id, scope, expectedVersion: todo!.version,
          state: released ? 'unstarted' : 'completed',
          claim: released ? { kind: 'release', attemptBinding } : { kind: 'result' },
        }, run!.runId)).resolves.toMatchObject({ status: 'applied' });
      }
      const beforeReplay = await listTasks();
      await expect(start(planTaskId)).resolves.toMatchObject({ ok: true, result: { runId: run!.runId } });
      await expect(listTasks()).resolves.toEqual(beforeReplay);
      expect(manager.listPublic()).toHaveLength(1);
    } finally {
      await manager.dispose();
    }
  });

  it('carries the runtime owner Account settings snapshot into execution-run runtime creation', async () => {
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => (
      createTestExecutionRunHostRuntime() as ExecutionRunHostRuntime
    ));
    const ownerSnapshot = {
      source: 'cache' as const,
      settings: accountSettingsParse({}),
      settingsVersion: 7,
      loadedAtMs: 10,
      settingsSecretsReadKeys: [],
      scopeKey: 'account:owner',
    };
    const resolveAccountSettingsSnapshot = vi.fn(async () => ownerSnapshot);
    const managers: ExecutionRunHostBridge[] = [];
    const context = {
      sessionId: 'session-owner',
      cwd: process.cwd(),
      parentProvider: TEST_BACKEND_ID,
      sendAcp: async () => {},
      executionRunProfileCatalog: buildExecutionRunProfileCatalog(),
      resolveAccountSettingsSnapshot,
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      onManagerCreated: (created: ExecutionRunHostBridge) => {
        managers.push(created);
      },
    } satisfies ExecutionRunRpcHandlerContext;

    registerExecutionRunRpcHandlers({ registerHandler: vi.fn() }, context);

    const manager = managers[0];
    if (!manager) {
      throw new Error('execution-run manager was not created');
    }

    try {
      await manager.start({
        sessionId: 'session-owner',
        intent: 'task',
        modelSelection: null,
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        instructions: 'Use the owning Account configuration.',
        intentInput: { input: { topic: 'runtime owner' } },
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      });

      const runtimeOptions = runtimeFactoryMock.createExecutionRunBridgeRuntime.mock.calls[0]?.[0] as
        | Readonly<{ resolveAccountSettingsSnapshot?: () => Promise<unknown> }>
        | undefined;
      expect(runtimeOptions?.resolveAccountSettingsSnapshot).toBeTypeOf('function');
      await expect(runtimeOptions!.resolveAccountSettingsSnapshot!()).resolves.toBe(ownerSnapshot);
    } finally {
      await manager.dispose();
    }
  });
});
