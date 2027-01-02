import { expect, it } from 'vitest';

import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { SessionAgentSpawnPolicyV1StrictSchema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readSessionWorkCapacityV1, writeSessionWorkCapacityLimitV1ToMetadata } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { withManagedMessageWorkCapacity, withSessionWorkCapacity } from './sessionWorkCapacity';

it('loans every free place before handoff and returns them after the exact Run ends', async () => {
  const sessionId = 'lead';
  const runId = 'workflow';
  let metadata = writeSessionWorkCapacityLimitV1ToMetadata(createTestMetadata(), 6);
  let ended = false;
  const host: HappyMcpSessionClient = {
    sessionId,
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.test' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
    getMetadataSnapshot: () => metadata,
    updateMetadata: async update => { metadata = update(metadata); },
    readWorkingManagedSessionCount: async () => 1,
    readActiveExecutionRunCount: () => 0,
  };
  const readFinished = async (ids: readonly string[]) => new Set(ids.filter(id => id === runId && ended));
  const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
  const baseline = { machineId: 'home-computer', directory: '/workspace' };
  const agentStartContext = { caller, baseline, ledSubtreeSessionIds: [], workDepthLimit: null,
    roles: {}, callerPermissionCeiling: 'read-only' as const };
  const startWorkflow = (id: string, beforeStart?: () => Promise<void>) => withSessionWorkCapacity(host, undefined, undefined, async capacity => {
    await beforeStart?.();
    const admitted = admitAgentStartV1(SessionAgentSpawnPolicyV1StrictSchema.parse({}), {
      kind: 'workflow_run', facts: { ...baseline, permissionMode: 'read-only' },
    }, { ...agentStartContext, workCapacityV1: capacity });
    return admitted.ok ? { ok: true, result: admitted.stamped }
      : { ok: false, errorCode: admitted.refusal.code, error: admitted.refusal.code, details: admitted.refusal, effectAttempted: false };
  }, readFinished, id);

  expect.soft(await startWorkflow(runId)).toMatchObject({ ok: true, result: { workCapacityShareV1: 5 } });
  const shares = { [runId]: 5 };
  expect.soft(readSessionWorkCapacityV1(metadata)?.workflowShares).toEqual(shares);

  const directRuns: string[] = [];
  const executor = createActionExecutor({ executionRunStart: async sessionId => {
    if (sessionId === null) throw new Error('Expected a Session for the Run');
    directRuns.push(sessionId);
    return { runId: 'direct-run', callId: 'call', sidechainId: 'call' };
  } });
  const actionContext: ActionExecutorContext = {
    surface: 'agent', actionCaller: caller, defaultSessionId: sessionId, sessionListAccess: 'current_session',
    callerPermissionMode: 'read-only', agentStartContext,
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
  };
  const startDirectRun = () => withSessionWorkCapacity(host, undefined, undefined, async capacity =>
    executor.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
      sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Do the work', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response',
    }, { ...actionContext, agentStartWorkCapacityV1: capacity }), readFinished);
  expect.soft(await startDirectRun()).toMatchObject({ ok: false, errorCode: 'work_capacity_exhausted',
    details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' },
      agentStartRefusal: { code: 'work_capacity_exhausted', workflowShares: shares } } });
  expect.soft(directRuns).toEqual([]);
  expect.soft(await startWorkflow('second-workflow')).toMatchObject({ ok: false, errorCode: 'work_capacity_exhausted' });
  expect.soft(readSessionWorkCapacityV1(metadata)?.workflowShares).toEqual(shares);

  ended = true;
  const retryEntered = Promise.withResolvers<void>();
  const finishRetry = Promise.withResolvers<void>();
  const retry = startWorkflow(runId, async () => {
    retryEntered.resolve();
    await finishRetry.promise;
  });
  await retryEntered.promise;
  try {
    expect(await startDirectRun()).toMatchObject({ ok: false, errorCode: 'work_capacity_exhausted' });
    expect(readSessionWorkCapacityV1(metadata)?.workflowShares).toEqual(shares);
  } finally {
    finishRetry.resolve();
    await retry;
  }
  expect(await startDirectRun()).toMatchObject({ ok: true, result: { runId: 'direct-run' } });
  expect(readSessionWorkCapacityV1(metadata)).toEqual({ v: 1, limit: 6 });
});

it('admits a message only when every resting helper it names has a place', async () => {
  const sessionId = 'lead';
  let metadata = writeSessionWorkCapacityLimitV1ToMetadata(createTestMetadata(), 2);
  const host: HappyMcpSessionClient = {
    sessionId,
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.test' }),
    rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }),
    getMetadataSnapshot: () => metadata,
    updateMetadata: async update => { metadata = update(metadata); },
    readManagedSessionWorkCapacity: async () => ({ working: 1, places: { 'working-one': true, 'resting-one': false, 'resting-two': false } }),
    readActiveExecutionRunCount: () => 0,
  };
  const send = (target: Parameters<typeof withManagedMessageWorkCapacity>[1], until: Promise<void> = Promise.resolve()) =>
    withManagedMessageWorkCapacity(host, target, undefined, async () => { await until; return { ok: true, result: null }; }, async () => new Set());
  const refused = { ok: false, errorCode: 'work_capacity_exhausted', effectAttempted: false };
  const address = (id: string) => ({ serverId: 'home', sessionId: id });

  for (const target of ['resting-one', 'resting-o', 'working-one', 'resting-', 'somebody-else', 'manager'] as const) {
    expect.soft(await send(target), target).toMatchObject({ ok: true });
  }
  expect.soft(await send({ selector: 'sessions', addresses: [address('working-one'), address('resting-one')] })).toMatchObject({ ok: true });
  for (const target of ['workers', { selector: 'workers' }, { selector: 'sessions', addresses: [address('resting-one'), address('resting-two')] }] as const) {
    expect.soft(await send(target as Parameters<typeof send>[0]), JSON.stringify(target)).toMatchObject(refused);
  }
  const answered = Promise.withResolvers<void>();
  const first = send('resting-o', answered.promise);
  expect.soft(await send('resting-two')).toMatchObject(refused);
  expect.soft(await send('resting-one')).toMatchObject({ ok: true });
  answered.resolve();
  expect.soft(await first).toMatchObject({ ok: true });
  expect(await send('resting-two')).toMatchObject({ ok: true });
});
