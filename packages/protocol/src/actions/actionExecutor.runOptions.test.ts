import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor';

function createDeps(overrides: Partial<ActionExecutorDeps> = {}): ActionExecutorDeps {
  return {
    executionRunStart: async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }),
    executionRunList: async () => ({}),
    executionRunGet: async () => ({}),
    executionRunSend: async () => ({}),
    executionRunStop: async () => ({}),
    executionRunAction: async () => ({}),
    executionRunWait: async () => ({}),
    sessionOpen: async () => ({}),
    sessionFork: async () => ({}),
    sessionRollback: async () => ({}),
    sessionSpawnNew: async () => ({}),
    sessionSpawnPicker: async () => ({}),
    pathsListRecent: async () => ({ items: [] }),
    machinesList: async () => ({ items: [] }),
    serversList: async () => ({ items: [] }),
    reviewEnginesList: async () => ({ items: [] }),
    agentsBackendsList: async () => ({ items: [] }),
    agentsModelsList: async () => ({ items: [] }),
    sessionSendMessage: async () => ({}),
    sessionPermissionRespond: async () => ({}),
    sessionUserActionAnswer: async () => ({}),
    sessionModeSet: async () => ({}),
    sessionModesList: async () => ({ items: [] }),
    sessionTargetPrimarySet: async () => ({}),
    sessionTargetTrackedSet: async () => ({}),
    sessionList: async () => ({}),
    sessionActivityGet: async () => ({}),
    sessionRecentMessagesGet: async () => ({}),
    daemonMemorySearch: async () => ({ v: 1, ok: true as const, hits: [] }),
    daemonMemoryGetWindow: async () => ({ v: 1, snippets: [], citations: [] }),
    daemonMemoryEnsureUpToDate: async () => ({ ok: true }),
    resetGlobalVoiceAgent: async () => {},
    ...overrides,
  };
}

describe('createActionExecutor model/effort run-option parity', () => {
  it('threads modelId + configOptions(reasoning_effort) into subagents.delegate.start as canonical overrides', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'subagents.delegate.start',
      {
        sessionId: 's1',
        backendTargetKeys: ['agent:codex'],
        instructions: 'Do the thing.',
        modelId: 'gpt-5.5',
        configOptions: { reasoning_effort: 'high' },
      },
      { defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    const [, request] = executionRunStart.mock.calls[0]!;
    expect((request as { modelId?: string }).modelId).toBe('gpt-5.5');
    const overrides = (request as { sessionConfigOptionOverrides?: { overrides: Record<string, { value: unknown }> } })
      .sessionConfigOptionOverrides;
    expect(overrides?.overrides.reasoning_effort?.value).toBe('high');
  });

  it('preserves exact nonblank opaque model, config, and value identifiers', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'subagents.delegate.start',
      {
        sessionId: 's1',
        backendTargetKeys: ['agent:cursor'],
        instructions: 'Do the thing.',
        modelId: ' model-a ',
        configOptions: { ' effort ': ' high ' },
      },
      { defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    const [, request] = executionRunStart.mock.calls[0]!;
    expect((request as { modelId?: string }).modelId).toBe(' model-a ');
    const overrides = (request as { sessionConfigOptionOverrides?: { overrides: Record<string, { value: unknown }> } })
      .sessionConfigOptionOverrides;
    expect(overrides?.overrides[' effort ']?.value).toBe(' high ');
  });

  it('threads modelId + sessionConfigOptionOverrides into execution.run.start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'execution.run.start',
      {
        sessionId: 's1',
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'Do it.',
        permissionMode: 'workspace_write',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
        modelId: 'gpt-5.5',
        configOptions: { reasoning_effort: 'xhigh' },
      },
      { defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    const [, request] = executionRunStart.mock.calls[0]!;
    expect((request as { modelId?: string }).modelId).toBe('gpt-5.5');
    const overrides = (request as { sessionConfigOptionOverrides?: { overrides: Record<string, { value: unknown }> } })
      .sessionConfigOptionOverrides;
    expect(overrides?.overrides.reasoning_effort?.value).toBe('xhigh');
    // configOptions shorthand must be merged away, not forwarded as a second vocabulary.
    expect((request as { configOptions?: unknown }).configOptions).toBeUndefined();
  });

  it('rejects conflicting configOptions vs sessionConfigOptionOverrides with typed invalid_parameters', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'subagents.delegate.start',
      {
        sessionId: 's1',
        backendTargetKeys: ['agent:codex'],
        instructions: 'Do the thing.',
        configOptions: { reasoning_effort: 'high' },
        sessionConfigOptionOverrides: {
          v: 1,
          updatedAt: 1,
          overrides: { reasoning_effort: { updatedAt: 1, value: 'low' } },
        },
      },
      { defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errorCode).toBe('invalid_parameters');
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it.each([
    'subagents.delegate.start',
    'subagents.plan.start',
    'voice_agent.start',
  ] as const)(
    'forwards notifyParentOnCompletion and excludes it from intentInput for %s',
    async (actionId) => {
      for (const value of [true, false, undefined] as const) {
        const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
        const executor = createActionExecutor(createDeps({ executionRunStart }));

        const res = await executor.execute(
          actionId,
          {
            sessionId: 's1',
            backendTargetKeys: ['agent:codex'],
            instructions: 'Do the thing.',
            ...(value === undefined ? {} : { notifyParentOnCompletion: value }),
          },
          { defaultSessionId: 's1' },
        );

        expect(res.ok).toBe(true);
        const [, request] = executionRunStart.mock.calls[0] as [string, Record<string, unknown>];
        if (value === undefined) {
          expect(Object.prototype.hasOwnProperty.call(request, 'notifyParentOnCompletion')).toBe(false);
        } else {
          expect(request.notifyParentOnCompletion).toBe(value);
        }
        const intentInput = request.intentInput as Record<string, unknown>;
        expect(Object.prototype.hasOwnProperty.call(intentInput, 'notifyParentOnCompletion')).toBe(false);
      }
    },
  );

  it('forwards notifyParentOnCompletion cleanly in execution.run.start for true, false, and omitted', async () => {
    for (const value of [true, false, undefined] as const) {
      const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
      const executor = createActionExecutor(createDeps({ executionRunStart }));

      const res = await executor.execute(
        'execution.run.start',
        {
          sessionId: 's1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'Do it.',
          permissionMode: 'workspace_write',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
          ...(value === undefined ? { notifyParentOnCompletion: undefined } : { notifyParentOnCompletion: value }),
        },
        { defaultSessionId: 's1' },
      );

      expect(res.ok).toBe(true);
      const [, request] = executionRunStart.mock.calls[0] as [string, Record<string, unknown>];
      if (value === undefined) {
        expect(Object.prototype.hasOwnProperty.call(request, 'notifyParentOnCompletion')).toBe(false);
      } else {
        expect(request.notifyParentOnCompletion).toBe(value);
      }
    }
  });
});
