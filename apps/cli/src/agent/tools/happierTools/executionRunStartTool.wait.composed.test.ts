import { ActionsSettingsV1Schema, createActionExecutor } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createActionToolExecutorBridge } from './createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from './dispatchBuiltInHappierTool';

describe('named execution Run start', () => {
  it('uses the Action observation result and rejects a timeout without a wait', async () => {
    const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'execution.run.start': { toolExposureModes: { mcp: 'direct' } },
    } });
    const started = { runId: 'run-1', callId: 'call-1', sidechainId: 'call-1' };
    const observed = { ok: false as const, code: 'observation_timeout' as const };
    const executionRunStart = vi.fn(async () => started);
    const executionRunWait = vi.fn(async () => observed);
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(), executionRunStart, executionRunWait,
      executionRunCheckProtocolV2: async () => ({ ok: true }),
    });
    const { executeActionByToolName } = createActionToolExecutorBridge({ executor, surface: 'mcp', actionsSettings });
    const call = (toolName: string, args: unknown) => dispatchBuiltInHappierTool({
      toolName, args, sessionId: 'session-1', surface: 'mcp', actionsSettings,
      deps: { changeTitle: async () => ({ success: true }), executeActionByToolName },
    });
    const backendTarget = { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' };
    const raw = { intent: 'delegate', backendTarget, instructions: 'Summarize the result.' };
    const canonical = { ...raw, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response' };
    const wait = { waitForCompletion: true, waitTimeoutSeconds: 12 };

    await expect(call('execution_run_start', raw)).resolves.toMatchObject({ ok: true, result: started });
    expect(executionRunWait).not.toHaveBeenCalled();
    const action = await call('action_execute', { actionId: 'execution.run.start', input: { ...canonical, ...wait } });
    expect(action).toMatchObject({ ok: true, result: { ...started, wait: observed } });
    expect(executionRunWait).toHaveBeenLastCalledWith('session-1', { runId: 'run-1', timeoutSeconds: 12 }, expect.anything());
    await expect(call('execution_run_start', { ...raw, ...wait })).resolves.toEqual(action);
    expect(executionRunWait).toHaveBeenCalledTimes(2);
    expect(executionRunWait).toHaveBeenLastCalledWith('session-1', { runId: 'run-1', timeoutSeconds: 12 }, expect.anything());

    await expect(call('execution_run_start', { ...raw, waitTimeoutSeconds: 12 }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(executionRunStart).toHaveBeenCalledTimes(3);
  });
});
