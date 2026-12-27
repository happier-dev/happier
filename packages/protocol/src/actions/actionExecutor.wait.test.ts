import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { normalizeExecutionRunWaitTimeoutMs, waitForExecutionRunTerminal } from '../execution/runs/waitForTerminal.js';
import { WorkflowRunSummaryV1Schema } from '../workflows/workflowProgressV1.js';
import { createWorkflowAccountRunActionOwner } from './executor/workflowRunActions.js';
import { createWorkflowActionExecutor } from './executor/workflowAccountActions.js';
import { createWorkflowDefinitionActions } from './executor/workflowDefinitions.js';
import { WaitActionResultV1Schema } from './specs/wait.js';
import { executeActionOperationActionV1 } from './executor/actionOperationActions.js';
import { ActionOperationGetV2RequestSchema } from './operations/v1.js';

// Only the session RPC boundary is substituted; Action policy and the run waiter stay real.
function executor(allowed = true) {
  return createActionExecutor({
    isActionEnabled: (id) => id !== 'execution.run.wait' || allowed,
    executionRunWait: async (_sessionId, request, options) => waitForExecutionRunTerminal({
      runId: request.runId, condition: request.condition, timeoutMs: null, signal: options?.signal,
      readRun: async () => ({ ok: true, data: { run: {
        runId: request.runId, callId: 'call', sidechainId: 'call', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1, status: 'failed',
      } } }),
      waitForTerminal: async () => {},
    }),
  } as unknown as ActionExecutorDeps);
}
const input = { target: { kind: 'execution_run', serverId: 'home', machineId: 'machine', sessionId: 'session', runId: 'run' }, condition: { kind: 'terminal' } };
it('executes through canonical policy and returns failure as terminal evidence', async () => {
  expect(await executor().execute('wait', input, { surface: 'cli', serverId: 'home' })).toMatchObject({ ok: true, result: { disposition: 'matched', snapshot: { status: 'failed' } } });
});
it('refuses a target outside the captured Home before touching the transport', async () => {
  const result = await executor().execute('wait', { ...input, timeout: { durationMs: 1000 } }, { surface: 'cli', serverId: 'other' });
  expect(result).toMatchObject({ ok: true, result: { disposition: 'permission_denied' } });
  if (result.ok) expect(WaitActionResultV1Schema.safeParse(result.result).success).toBe(true);
});
it('does not bypass a disabled domain Action', async () => {
  expect(await executor(false).execute('wait', input, { surface: 'cli', serverId: 'home' })).toMatchObject({ ok: true, result: { disposition: 'permission_denied' } });
});

it.each(['needs_attention', 'terminal_or_needs_attention'] as const)('routes generic %s to the native execution condition', async (condition) => {
  const owner = createActionExecutor({
    executionRunWait: async (_sessionId, request, options) => waitForExecutionRunTerminal({
      runId: request.runId, condition: request.condition, timeoutMs: null, signal: options?.signal,
      readRun: async () => ({ ok: true, data: { run: {
        runId: request.runId, callId: 'call', sidechainId: 'call', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1, status: 'running',
        attention: { kind: 'permission_required', requestIds: ['request'] },
      } } }),
      waitForTerminal: async () => { throw new Error('attention selector was lost'); },
    }),
  } satisfies Pick<ActionExecutorDeps, 'executionRunWait'> as unknown as ActionExecutorDeps);
  expect(await owner.execute('wait', { ...input, condition: { kind: condition } }, { surface: 'cli', serverId: 'home' }))
    .toMatchObject({ ok: true, result: { disposition: 'matched', snapshot: { disposition: 'needs_attention' } } });
});

const workflowRunId = '11111111-1111-4111-8111-111111111111';
afterEach(() => vi.useRealTimers());

it.each(['execution_run', 'workflow_run'] as const)('keeps the exact 1500 ms generic wait deadline for %s', async (kind) => {
  vi.useFakeTimers();
  let finishRun!: () => void;
  let completed = false;
  const completion = new Promise<void>(resolve => { finishRun = resolve; }).then(() => { completed = true; });
  const observeCompletion = (signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => reject(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    void completion.then(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    });
  });
  const summary = WorkflowRunSummaryV1Schema.parse({
    id: workflowRunId, sourceArtifactId: null, ownerAccountId: 'account', visibleTeamId: null, origin: { kind: 'direct' },
    state: 'succeeded', revision: 1, machineId: 'machine', attentionRequired: false, invocationAttentionRequired: false,
    failureUnseen: false, attentionSeenFailureAt: null, workflowCustodyState: 'settled', originDeliveryAckRevision: null,
    availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: false, disabledReasons: [] },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', finishedAt: null,
  });
  const runs = createWorkflowAccountRunActionOwner({
    resolveAccountId: async () => 'account',
    storage: { execute: async (_request, options) => {
      await observeCompletion(options?.signal);
      return { run: summary, observation: 'terminal', matchedCondition: 'terminal' };
    } },
    definitions: { get: unexpected },
    resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
    normalizeAbsolutePath: () => null, randomBytes: unexpected,
  });
  const definitions = createWorkflowDefinitionActions({
    encodeListCursor: unexpected, assertDefinitionWriteAllowed: unexpected,
    artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected },
  });
  const actions = createActionExecutor({
    workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, runs }),
    executionRunWait: async (_sessionId, request, options) => waitForExecutionRunTerminal({
      runId: request.runId, timeoutMs: normalizeExecutionRunWaitTimeoutMs(request.timeoutSeconds), signal: options?.signal,
      readRun: async () => ({ ok: true, data: { run: {
        runId: request.runId, callId: 'call', sidechainId: 'call', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1,
        status: completed ? 'succeeded' : 'running',
      } } }),
      waitForTerminal: (_runId, signal) => observeCompletion(signal),
    }),
  } as unknown as ActionExecutorDeps);
  const target = kind === 'execution_run' ? input.target : { kind, serverId: 'home', runId: workflowRunId };
  const wait = () => actions.execute('wait', { ...input, target, timeout: { durationMs: 1500 } }, { surface: 'cli', serverId: 'home' });
  const expiring = wait();
  let expired = false;
  void expiring.then(() => { expired = true; });
  await vi.advanceTimersByTimeAsync(1000);
  const completing = wait();
  let observed = false;
  void completing.then(() => { observed = true; });
  await vi.advanceTimersByTimeAsync(499);
  expect(expired).toBe(false);
  expect(observed).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(expired).toBe(true);
  await expect(expiring).resolves.toMatchObject({ ok: true, result: { disposition: 'observation_timeout' } });
  expect(completed).toBe(false);
  expect(observed).toBe(false);
  finishRun();
  await expect(completing).resolves.toMatchObject({ ok: true, result: { disposition: 'matched',
    snapshot: kind === 'execution_run' ? { status: 'succeeded' } : { observation: 'terminal' } } });
});

function unexpected(): never {
  throw new Error('Wait requires no definitions or randomness');
}

it.each([
  ['needs_attention', 'target_unavailable'],
  ['terminal_or_needs_attention', 'matched'],
] as const)('reports an ended ephemeral Run without attention for %s', async (condition, disposition) => {
  const result = await executor().execute('wait', { ...input, condition: { kind: condition } }, { surface: 'cli', serverId: 'home' });
  expect(result).toMatchObject({ ok: true, result: { disposition, snapshot: { status: 'failed' } } });
});

it('refuses operation Watch and preserves the plain terminal wait', async () => {
  const request = {
    target: { kind: 'action_operation', serverId: 'home', machineId: 'machine', operationId: 'operation' },
    condition: { kind: 'terminal' },
  };
  const rpcRequests: unknown[] = [];
  const actions = createActionExecutor({
    actionOperationAction: (args) => executeActionOperationActionV1({
      ...args,
      transport: async ({ payload }) => {
        rpcRequests.push(ActionOperationGetV2RequestSchema.parse(payload));
        return { kind: 'found', operation: {
          version: 1, operationId: 'operation', revision: 3, actionId: 'projects.script.run', state: 'failed',
          scope: { accountId: 'account', machineId: 'machine' }, title: 'Run script', createdAt: 1,
          startedAt: 2, settledAt: 3, error: { errorCode: 'process_exited', error: 'Exit 1' }, cancellation: 'supported',
        } };
      },
    }),
  });
  const context = { surface: 'cli', serverId: 'home' } as const;

  await expect(actions.execute('wait', request, context)).resolves.toMatchObject({
    ok: true, result: { disposition: 'matched', snapshot: { state: 'failed' } },
  });
  await expect(actions.execute('wait', request, { ...context, onWaitSnapshot: vi.fn() })).resolves.toMatchObject({
    ok: true, result: { disposition: 'unsupported_condition' },
  });
  expect(rpcRequests).toEqual([{ operationId: 'operation', waitForTerminal: true }]);
});
