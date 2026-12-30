import { expect, it } from 'vitest';

import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { SessionAgentSpawnPolicyV1StrictSchema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readSessionWorkCapacityV1, writeSessionWorkCapacityLimitV1ToMetadata } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { withSessionWorkCapacity } from './sessionWorkCapacity';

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
  const readFinished = async (ids: string[]) => new Set(ids.filter(id => id === runId && ended));
  const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
  const baseline = { machineId: 'home-computer', directory: '/workspace' };
  const agentStartContext = { caller, baseline, ledSubtreeSessionIds: [], workDepthLimit: null,
    roles: {}, callerPermissionCeiling: 'read-only' as const };
  const startWorkflow = (id: string) => withSessionWorkCapacity(host, undefined, undefined, async capacity => {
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
  expect(await startDirectRun()).toMatchObject({ ok: true, result: { runId: 'direct-run' } });
  expect(readSessionWorkCapacityV1(metadata)).toEqual({ v: 1, limit: 6 });
});
