import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskTransitionInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol';
import type { TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { TaskAccessGrantSetRequestV1Schema, TaskResourceMutateRequestV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { SESSION_RPC_METHODS, RPC_METHODS } from '@happier-dev/protocol/rpc';
import axios from 'axios';
import { ExecutionRunStopResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { buildActionExecutorContextForRpc } from '../_actionDispatchAdapter';
import { deriveExecutionRunIdFromActionRequestId } from '@/agent/runtime/bridges/executionRun/startExecutionRun';

import type { AgentMessage } from '@/agent/core/AgentMessage';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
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

import { projectInternalTaskJobsV1 } from '../../../../../../packages/plugins/triage/src/internalTasks/source';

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
    'returned job part', 'shared while working', 'self-returned', 'failed Run', 'initialization failed', 'stopped Run', 'new claimant',
    'finished long-lived turn', 'interrupted long-lived turn', 'resumed Run', 'resumed after new claimant', 'resumed after return',
    'resumed after host loss', 'stopped idle long-lived Run after host loss',
    'resumed with a different Account after host loss',
    'resumed with a different Home after host loss', 'resumed after release and restart',
  ] as const)('settles an Always Delegate Start and its Task: %s', async scenario => {
    const sessionId = 'session-owner';
    const wrongAccount = scenario === 'resumed with a different Account after host loss';
    const wrongHome = scenario === 'resumed with a different Home after host loss';
    const releasedBeforeRestart = scenario === 'resumed after release and restart';
    const stopAfterRestore = scenario === 'stopped idle long-lived Run after host loss';
    const restarting = scenario === 'resumed after host loss' || wrongAccount || wrongHome || releasedBeforeRestart || stopAfterRestore;
    const installedAccountId = 'installed-owner';
    const scope = { serverId: 'home-identity', accountId: restarting ? 'session-requester' : 'owner' };
    const localHomeProfileId = restarting ? 'local-home-profile' : scope.serverId;
    const instructions = 'Inspect the change.';
    type Row = { key: string; value: unknown; version: number };
    const rows = new Map<string, Row>();
    let refuseSave = scenario === 'save retry';
    let refusedReleases = 0;
    let refusedSaves = 0;
    const createPort = (rows: Map<string, Row>): AccountJsonKvCollectionPort => ({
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
    });
    const port = createPort(rows);
    const team = { kind: 'team', teamId: 'delegates' } as const;
    let teamAccess = false;
    const taskResources = (accountId: string): TaskResourceClientOptionsV1 => {
      const noKeys = () => { throw new Error('Plain Task has no keys'); };
      const resource = (row: { key: string; value: unknown; version: number }) => ({
        taskId: row.key.slice('todo.'.length), ownerAccountId: scope.accountId, version: row.version,
        content: { t: 'plain', v: row.value }, encryptionMode: 'plain', encryptedDataKey: null,
        access: accountId === scope.accountId ? 'owner' : 'view',
      });
      return {
        accountId, requireCurrent() {},
        crypto: { randomBytes: noKeys, openAccount: noKeys, sealAccount: noKeys, openKey: noKeys, open: noKeys, seal: noKeys },
        request: async ({ method, path, body }) => {
          if (method === 'POST' && path === '/v1/tasks/batch') return { status: 404, body: { error: 'Not found', method, path } };
          if (method === 'GET' && path.startsWith('/v1/tasks?')) {
            return { status: 200, body: { selectionApplied: true, tasks: [] } };
          }
          if (method === 'GET' && path === '/v1/tasks') return { status: 200, body: {
            tasks: [...rows.values()].filter(row => row.key.startsWith('todo.') && row.key !== 'todo.index').map(resource),
          } };
          const [, , , owner, id, operation] = path.split('/');
          const key = `todo.${decodeURIComponent(id ?? '')}`;
          const row = rows.get(key);
          if (owner !== scope.accountId || !row || (accountId !== owner && !teamAccess)) {
            return { status: 404, body: { error: 'task_not_found' } };
          }
          if (method === 'GET') return { status: 200, body: resource(row) };
          if (operation === 'grants') {
            expect(TaskAccessGrantSetRequestV1Schema.parse(body)).toEqual({ principal: team, accessLevel: 'view' });
            teamAccess = true;
            return { status: 200, body: { changed: true } };
          }
          const write = TaskResourceMutateRequestV1Schema.parse(body);
          if (write.expectedVersion !== row.version) return { status: 409, body: { error: 'task_version_conflict' } };
          expect(write.content.t).toBe('plain');
          if (write.content.t !== 'plain') throw new Error('Expected plain Task');
          const updated = { key, version: row.version + 1, value: write.content.v };
          rows.set(key, updated);
          return { status: 200, body: resource(updated) };
        },
      };
    };
    const sharedResources = scenario === 'shared while working' ? taskResources(scope.accountId) : undefined;
    const listTasks = () => executeInternalTaskAction({ actionId: 'tasks.internal.list', input: {}, scope, port,
      requireCurrent() {}, createId: () => 'unused' });
    const providerInputs: { tasks: Awaited<ReturnType<typeof listTasks>>; prompt: string }[] = [];
    const report = 'The change is ready for acceptance.';
    const details = 'The comparison found no missing entries.';
    const fullAnswer = [report, '**Finding**', details].join('\n\n');
    const evidence = { kind: 'screenshot', artifactId: 'acceptance-screenshot', bodyVersion: 4 };
    const turn = Promise.withResolvers<void>();
    const followup = Promise.withResolvers<void>();
    const longLived = stopAfterRestore || scenario === 'finished long-lived turn' || scenario === 'interrupted long-lived turn';
    const resumeAfterFailure = scenario === 'resumed Run' || scenario === 'resumed after new claimant' || releasedBeforeRestart;
    const resumable = longLived || resumeAfterFailure || scenario === 'resumed after return' || restarting;
    const startupError = 'Claude Agent SDK process exited during initialization (exitCode=1)';
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation(() => {
      let isFollowup = false;
      const runtime = createTestExecutionRunHostRuntime({
        providerSessionId: 'delegate-provider-session',
        resumeSupported: resumable,
        replayResumeSupported: resumable,
        onProvisionRuntime: async () => {
          if (scenario === 'initialization failed') throw new Error(startupError);
        },
        onSendPrompt: async (_runtimeId, prompt) => {
          isFollowup = prompt.includes('Follow up on the change.');
          providerInputs.push({ tasks: await listTasks(), prompt });
          runtime.emitMessage({ type: 'model-output', fullText: JSON.stringify({
            summary: isFollowup ? 'The follow-up answer.' : report,
            deliverables: [{ id: 'finding', title: 'Finding', details }], evidence: [evidence],
          }) });
        },
        onWaitForTurnCompletion: async () => {
          if (isFollowup) {
            await followup.promise;
          } else {
            await turn.promise;
            if (scenario === 'failed Run' || resumeAfterFailure) throw new Error('Provider failed');
          }
        },
        onCancel: async () => { turn.resolve(); followup.resolve(); },
      });
      return runtime;
    });
    const observeReturn = vi.fn<(result: Awaited<ReturnType<typeof executeInternalTaskAction>>) => void>();
    const createAccountExecutor = (boundScope: typeof scope, boundPort: AccountJsonKvCollectionPort) => createActionExecutor({
      readActionsSettings: () => normalizeActionsSettingsV1({
        v: 1, actions: {}, approvalWaivedSurfaces: { 'tasks.internal.create': ['agent'], 'tasks.internal.transition': ['agent'] },
      }),
      sessionList: async () => ({ sessions: [] }),
      sessionSendMessage: async input => ({ status: 'accepted', localId: input.localId }),
      internalTaskAction: async ({ actionId, input, claimant, context }) => {
        if (restarting && !wrongAccount) expect(context.runtimeAccountId).toBe(boundScope.accountId);
        const result = await executeInternalTaskAction({
          actionId, input, claimant, scope: boundScope, port: boundPort, resources: sharedResources, requireCurrent() {}, createId: () => 'unused',
        });
        if (actionId === INTERNAL_TASK_TRANSITION_ACTION_ID_V1
          && InternalTaskTransitionInputSchema.parse(input).claim?.kind === 'result') {
          observeReturn(result);
        }
        return result;
      },
    });
    const ownAccount = createAccountExecutor(scope, port);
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
      ...(restarting ? { runtimeAccountId: installedAccountId } : {}),
      budgetRegistry,
    });
    let freshHost: ExecutionRunHostBridge | undefined;
    let runRegistration: ReturnType<typeof registerExecutionRunRpcHandlers> | undefined;
    const executor = createExecutionRunRpcActionExecutor({
      manager,
      context: { sessionId, cwd: process.cwd(), serverId: localHomeProfileId, runtimeAccountId: scope.accountId,
        readHomeServerIdentityId: () => scope.serverId,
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
        permissionMode: 'read_only', retentionPolicy: resumable ? 'resumable' : 'ephemeral',
        runClass: longLived ? 'long_lived' : 'bounded', ioMode: 'request_response',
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
        planTaskId = saved.tasks.find(task => task.planTaskId === 'inspect')!.taskId;
        await expect(changeTask({ taskId: planTaskId, scope, expectedVersion: 0, state: 'started',
          claim: { kind: 'take', attemptBinding: { sessionId }, takeKey: 'plan-start' } }))
          .resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: { sessionId } } });
      }
      const result = await start(planTaskId);
      if (scenario === 'initialization failed') {
        expect(result).toMatchObject({ ok: true, result: { runId: expect.any(String) } });
        const [run] = manager.listPublic();
        await manager.waitForTerminal(run!.runId);
        expect(manager.get(run!.runId)).toMatchObject({ status: 'failed', error: { message: expect.stringContaining(startupError) } });
        expect(providerInputs).toEqual([]);
        const released = await vi.waitFor(async () => {
          const inventory = await listTasks();
          expect(inventory).toMatchObject({ status: 'ok', todos: [expect.objectContaining({ state: 'unstarted' })] });
          if (inventory.status !== 'ok') throw new Error(JSON.stringify(inventory));
          return inventory.todos[0]!;
        });
        expect(released).toMatchObject({ lastAttemptFailed: true, readiness: { ready: true } });
        expect(released).not.toHaveProperty('attemptBinding');
        expect(released).not.toHaveProperty('report');
        expect(observeReturn).not.toHaveBeenCalled();

        const newAttempt = { sessionId, runId: 'replacement-worker' };
        const retaken = await changeTask({ taskId: released.id, scope, expectedVersion: released.version,
          state: 'started', claim: { kind: 'take', attemptBinding: newAttempt } }, newAttempt.runId);
        expect(retaken).toMatchObject({ status: 'applied', todo: { state: 'started', attemptBinding: newAttempt } });
        expect(retaken).not.toHaveProperty('todo.lastAttemptFailed');
        return;
      }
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
        tasks: { status: 'ok', todos: expect.arrayContaining([expect.objectContaining({
          state: 'started', attemptBinding, ...(planTaskId === undefined ? {} : { id: planTaskId }),
        })]) },
      }));
      const inventory = await listTasks();
      if (inventory.status !== 'ok') throw new Error(JSON.stringify(inventory));
      const task = inventory.todos.find(todo => todo.attemptBinding?.runId === run!.runId)!;
      let jobTaskId: string | undefined;
      if (scenario === 'returned job part') {
        const saved = await executeInternalTaskAction({ actionId: 'tasks.internal.create',
          input: { plan: { source: { kind: 'session_work', id: 'another-work-item' }, sessionId,
            tasks: [{ id: 'check', title: 'Run the checks' }] } }, scope, port, requireCurrent() {}, createId: () => 'unused' });
        if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
        jobTaskId = saved.jobTaskId;
        expect(jobTaskId).toBeDefined();
      }
      const readTask = async () => {
        const current = await listTasks();
        if (current.status !== 'ok') throw new Error(JSON.stringify(current));
        return current.todos.find(todo => todo.id === task.id);
      };
      const expectedReturn = {
        state: 'ready_for_review', done: false, report: fullAnswer,
        results: [{ artifactId: evidence.artifactId, bodyVersion: evidence.bodyVersion }],
        runLink: attemptBinding, lastReturned: { by: attemptBinding },
      };
      if (restarting) {
        expect(scope.accountId).not.toBe(installedAccountId);
        if (releasedBeforeRestart) {
          turn.resolve();
          await manager.waitForTerminal(run!.runId);
          await vi.waitFor(async () => expect(await readTask()).toMatchObject({ state: 'unstarted', lastAttemptFailed: true }));
        }
        const taskBeforeRestore = await readTask();
        await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(run!.runId))?.state).toMatchObject({
          status: releasedBeforeRestart ? 'failed' : 'running',
          resumeHandle: { providerSessionId: 'delegate-provider-session' },
        }));

        const wrongScope = wrongAccount || wrongHome;
        const restoredScope = {
          accountId: wrongAccount ? installedAccountId : scope.accountId,
          serverId: wrongHome ? 'other-home-identity' : scope.serverId,
        };
        const otherRows = new Map<string, Row>();
        if (wrongScope) {
          // The other Account or Home can have the same Task id and attempt.
          for (const [key, row] of rows) {
            otherRows.set(key, key === `todo.${task.id}` ? { ...row, value: { ...readRecord(row.value), title: 'Other Task' } } : row);
          }
        }
        const readOtherTask = () => executeInternalTaskAction({
          actionId: 'tasks.internal.read', input: { taskId: task.id }, scope: restoredScope, port: createPort(otherRows),
          requireCurrent() {}, createId: () => 'unused',
        });
        const expectedOtherTask = { status: 'applied', todo: { title: 'Other Task', state: 'started', attemptBinding } };
        if (wrongScope) await expect(readOtherTask()).resolves.toMatchObject(expectedOtherTask);
        const resolveAccountExecutor = vi.fn(async () => wrongScope
          ? createAccountExecutor(restoredScope, createPort(otherRows)) : ownAccount);
        let restoredHomeIdentity: string | null = stopAfterRestore ? restoredScope.serverId : null;
        const restoredHosts: ExecutionRunHostBridge[] = [];
        const restoredRpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
        runRegistration = registerExecutionRunRpcHandlers(restoredRpc, {
          sessionId, cwd: process.cwd(), parentProvider: TEST_BACKEND_ID, sendAcp: async () => {},
          serverId: localHomeProfileId, runtimeAccountId: restoredScope.accountId,
          readHomeServerIdentityId: () => restoredHomeIdentity,
          resolveOwnAccountActionExecutor: resolveAccountExecutor,
          executionRunProfileCatalog: buildExecutionRunProfileCatalog(),
          resolveRunReportPolicy: async () => ({ preset: 'important' }),
          onManagerCreated: host => { restoredHosts.push(host); },
        });
        freshHost = restoredHosts[0];
        if (!freshHost) throw new Error('No restored Run host');
        await freshHost.recoverRetainedRuns(() => false);
        expect(freshHost.get(run!.runId)).toMatchObject(releasedBeforeRestart
          ? { status: 'failed' }
          : { status: 'failed', error: { code: 'execution_run_host_lost' } });
        expect(await readTask()).toEqual(taskBeforeRestore);
        expect(resolveAccountExecutor).not.toHaveBeenCalled();

        restoredHomeIdentity = restoredScope.serverId;
        const person = { verifiedPeerAuthority: 'present_user' } as const;
        const request = { runId: run!.runId };
        if (stopAfterRestore) {
          await expect(restoredRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
            { ...request, resume: true }, person)).resolves.toMatchObject({ ok: true });
        }
        const sent = freshHost.send(run!.runId, {
          message: 'Follow up on the change.', localInputId: 'after-host-loss', resume: !stopAfterRestore,
        });
        await vi.waitFor(() => expect(providerInputs).toHaveLength(2));
        followup.resolve();
        expect(await sent).toMatchObject({ ok: true });
        if (stopAfterRestore) {
          await vi.waitFor(() => {
            expect(freshHost!.get(run!.runId)).toMatchObject({
              status: 'running', terminalOccurrenceId: expect.any(String),
            });
            const turns = freshHost!.getPublic(run!.runId)?.inputTurns;
            expect(turns?.current).toBeUndefined();
            expect(turns?.last).toMatchObject({ state: 'completed', inputIds: ['after-host-loss'] });
          });
          expect(await readTask()).toMatchObject({ state: 'started' });
          expect(observeReturn).not.toHaveBeenCalled();

          const stop = async () => ExecutionRunStopResponseSchema.parse(await restoredRpc.invokeLocal(
            SESSION_RPC_METHODS.EXECUTION_RUN_STOP, request, person,
          ));
          expect(await stop()).toMatchObject({ status: 'cancelled' });
          await freshHost.waitForTerminal(run!.runId);
          expect(freshHost.get(run!.runId)?.status).toBe('cancelled');
          const returned = {
            ...expectedReturn, report: fullAnswer.replace(report, 'The follow-up answer.'),
          };
          await vi.waitFor(async () => expect(await readTask()).toMatchObject(returned));
          const saved = await readTask();
          expect(await stop()).toMatchObject({ outcome: 'already_finished' });
          expect(await readTask()).toEqual(saved);
          expect(observeReturn).toHaveBeenCalledOnce();

          await expect(restoredRpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
            { ...request, resume: true }, person)).resolves.toMatchObject({ ok: true });
          expect(freshHost.get(run!.runId)?.status).toBe('running');
          expect(await readTask()).toEqual(saved);
          expect(observeReturn).toHaveBeenCalledOnce();
          return;
        }
        await freshHost.waitForTerminal(run!.runId);
        expect(freshHost.get(run!.runId)).toMatchObject({ status: 'succeeded', summary: 'The follow-up answer.' });
        if (wrongScope) {
          expect(resolveAccountExecutor).not.toHaveBeenCalled();
          expect(await readTask()).toEqual(taskBeforeRestore);
          await expect(readOtherTask()).resolves.toMatchObject(expectedOtherTask);
          return;
        }
        if (releasedBeforeRestart) {
          await vi.waitFor(() => expect(observeReturn).toHaveBeenCalledWith(
            expect.objectContaining({ status: 'refused', reason: 'task_claim_lost' }),
          ));
          expect(await readTask()).toEqual(taskBeforeRestore);
          return;
        }
        await vi.waitFor(async () => expect(await readTask()).toMatchObject({
          ...expectedReturn, report: fullAnswer.replace(report, 'The follow-up answer.'),
        }));
        return;
      }
      if (scenario === 'shared while working') {
        const recipient = { ...scope, accountId: 'teammate' };
        const readAsRecipient = () => executeInternalTaskAction({
          actionId: 'tasks.internal.read', input: { taskId: task.id, ownerAccountId: scope.accountId },
          scope: recipient, port, resources: taskResources(recipient.accountId), requireCurrent() {}, createId: () => 'unused',
        });
        expect(await readAsRecipient()).toMatchObject({ status: 'refused', reason: 'task_not_found' });
        await expect(executeInternalTaskAction({
          actionId: 'tasks.internal.share', input: { taskId: task.id, scope, principal: team, accessLevel: 'view' },
          scope, port, resources: sharedResources, requireCurrent() {}, createId: () => 'unused',
        })).resolves.toMatchObject({ status: 'applied', todo: { state: 'started', attemptBinding } });
        expect(await readAsRecipient()).toMatchObject({ status: 'applied', todo: { state: 'started' } });
        turn.resolve();
        await manager.waitForTerminal(run!.runId);
        await vi.waitFor(async () => expect(await readAsRecipient()).toMatchObject({
          status: 'applied', todo: { ...expectedReturn, access: 'view' },
        }));
        return;
      }
      if (longLived) {
        turn.resolve();
        await vi.waitFor(() => expect(manager.listPublic()[0]?.turnInFlight).not.toBe(true));
        if (scenario === 'interrupted long-lived turn') {
          void manager.send(run!.runId, { message: 'Follow up on the change.', localInputId: 'second-input' });
          await vi.waitFor(() => expect(providerInputs).toHaveLength(2));
        }
        await manager.stop(run!.runId);
        await manager.waitForTerminal(run!.runId);
        await vi.waitFor(async () => expect(await readTask()).toMatchObject(
          scenario === 'finished long-lived turn' ? expectedReturn : { state: 'unstarted' },
        ));
        return;
      }
      if (resumeAfterFailure || scenario === 'resumed after return') {
        turn.resolve();
        await manager.waitForTerminal(run!.runId);
        const firstTask = await vi.waitFor(async () => {
          const todo = await readTask();
          expect(todo).toMatchObject({ state: resumeAfterFailure ? 'unstarted' : 'ready_for_review' });
          return todo;
        });
        const other = { sessionId: 'other-worker', runId: 'other-run' };
        if (scenario === 'resumed after new claimant') {
          await expect(executeInternalTaskAction({ actionId: 'tasks.internal.transition',
            input: { taskId: task.id, scope, expectedVersion: firstTask?.version,
              state: 'started', claim: { kind: 'take', takeKey: 'other', attemptBinding: other } },
            claimant: other, scope, port, requireCurrent() {}, createId: () => 'unused',
          })).resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: other } });
        }
        observeReturn.mockClear();
        const sent = manager.send(run!.runId, { message: 'Follow up on the change.', localInputId: 'follow-up', resume: true });
        await vi.waitFor(() => expect(providerInputs).toHaveLength(2));
        followup.resolve();
        expect(await sent).toMatchObject({ ok: true });
        await manager.waitForTerminal(run!.runId);
        if (scenario === 'resumed Run') {
          await vi.waitFor(async () => expect(await readTask()).toMatchObject({
            ...expectedReturn, report: fullAnswer.replace(report, 'The follow-up answer.'),
          }));
        } else if (scenario === 'resumed after return') {
          await vi.waitFor(() => expect(observeReturn).toHaveBeenCalled());
          expect(await readTask()).toEqual(firstTask);
        } else {
          expect(await readTask()).toMatchObject({ state: 'started', attemptBinding: other });
        }
        return;
      }
      if (scenario === 'returned job part' || scenario === 'failed Run' || scenario === 'stopped Run'
        || scenario === 'self-returned' || scenario === 'new claimant') {
        if (scenario === 'self-returned') {
          const returned = await ownAccount.execute('tasks.internal.transition', {
            taskId: task.id, scope, expectedVersion: task.version, state: 'ready_for_review',
            claim: { kind: 'result', report: 'The worker returned the Task itself.' },
          }, { ...caller, runtimeRunId: run!.runId, runtimeAccountId: scope.accountId,
            serverId: scope.serverId, serverIdentityId: scope.serverId });
          expect(returned, JSON.stringify(returned)).toMatchObject({ ok: true, result: { status: 'applied' } });
        }
        if (scenario === 'new claimant') {
          const other = { sessionId: 'other-worker', runId: 'other-run' };
          await expect(changeTask({ taskId: task.id, scope, expectedVersion: task.version,
            state: 'unstarted', claim: { kind: 'release', attemptBinding } }, run!.runId))
            .resolves.toMatchObject({ status: 'applied' });
          await expect(executeInternalTaskAction({ actionId: 'tasks.internal.transition',
            input: { taskId: task.id, scope, expectedVersion: (await readTask())?.version,
              state: 'started', claim: { kind: 'take', takeKey: 'other', attemptBinding: other } },
            claimant: other, scope, port, requireCurrent() {}, createId: () => 'unused',
          })).resolves.toMatchObject({ status: 'applied', todo: { attemptBinding: other } });
        }
        const beforeEnd = await readTask();
        observeReturn.mockClear();
        if (scenario === 'stopped Run') await manager.stop(run!.runId);
        else turn.resolve();
        await manager.waitForTerminal(run!.runId);
        if (scenario === 'failed Run' || scenario === 'stopped Run') {
          expect(manager.get(run!.runId)?.status).toBe(scenario === 'failed Run' ? 'failed' : 'cancelled');
          const released = await vi.waitFor(async () => {
            const todo = await readTask();
            expect(todo).toMatchObject({ state: 'unstarted', readiness: { ready: true } });
            return todo;
          });
          expect(released).not.toHaveProperty('attemptBinding');
          expect(released).not.toHaveProperty('report');
          if (scenario === 'failed Run') expect(released).toHaveProperty('lastAttemptFailed', true);
          else expect(released).not.toHaveProperty('lastAttemptFailed');
          expect(observeReturn).not.toHaveBeenCalled();
        } else {
          expect(manager.get(run!.runId)).toMatchObject({ status: 'succeeded', summary: report });
          if (scenario === 'returned job part') {
            await vi.waitFor(async () => {
              const tasks = await listTasks();
              if (tasks.status !== 'ok') throw new Error(JSON.stringify(tasks));
              const returned = tasks.todos.find(todo => todo.id === task.id)!;
              expect(returned).toMatchObject({
                ...expectedReturn, parentId: jobTaskId,
              });
              expect(projectInternalTaskJobsV1(tasks).get(returned)).toMatchObject({
                task: { id: jobTaskId }, total: 2, completed: 0,
              });
            });
          } else {
            await vi.waitFor(() => expect(observeReturn)
              .toHaveBeenCalledWith(expect.objectContaining({ status: 'refused', reason: 'task_claim_lost' })));
            expect(await readTask()).toEqual(beforeEnd);
          }
        }
        return;
      }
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
      turn.resolve();
      followup.resolve();
      runRegistration?.dispose();
      await freshHost?.dispose();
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
