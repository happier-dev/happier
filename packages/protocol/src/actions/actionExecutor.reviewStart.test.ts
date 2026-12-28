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

describe('createActionExecutor (review.start)', () => {
  it('starts resumable review runs with ioMode=streaming so sidechain progress can stream', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));

    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'review.start',
      {
        sessionId: 's1',
        engineIds: ['claude'],
        instructions: 'Review this.',
        permissionMode: 'read_only',
        changeType: 'committed',
        base: { kind: 'none' },
      },
      { defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    expect(executionRunStart).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        retentionPolicy: 'resumable',
        ioMode: 'streaming',
      }),
      undefined,
    );
  });

  it('marks malformed execution-run start payloads as failed fanout items', async () => {
    const executionRunStart = vi.fn(async () => ({ error: 'Unable to resolve a default base branch for CodeRabbit review.' }));

    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'review.start',
      {
        sessionId: 's1',
        engineIds: ['coderabbit'],
        instructions: 'Review this.',
        permissionMode: 'read_only',
        changeType: 'committed',
        base: { kind: 'none' },
      },
      { defaultSessionId: 's1' },
    );

    expect(res).toEqual({
      ok: true,
      result: {
        intent: 'review',
        sessionId: 's1',
        results: [
          {
            key: 'coderabbit',
            ok: false,
            error: 'Unable to resolve a default base branch for CodeRabbit review.',
          },
        ],
      },
    });
  });

  it('routes current-session reviews to the inline review dependency', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const reviewStartInline = vi.fn(async () => ({ ok: true, reviewTurnId: 'turn_1' }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      reviewStartInline,
      resolveServerIdForSessionId: (sessionId) => sessionId === 's1' ? 'server_1' : null,
    }));

    const input = {
      sessionId: 's1',
      engineIds: ['codex'],
      instructions: 'Review this.',
      runLocation: 'current_session',
      permissionMode: 'read_only',
      changeType: 'committed',
      base: { kind: 'none' },
    } as const;

    const res = await executor.execute('review.start', input, { defaultSessionId: 's1' });

    expect(res).toEqual({
      ok: true,
      result: { ok: true, reviewTurnId: 'turn_1' },
    });
    expect(reviewStartInline).toHaveBeenCalledWith({
      sessionId: 's1',
      engineId: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Review this.',
      input: { ...input, engineIds: ['codex'], engines: { coderabbit: {} } },
      serverId: 'server_1',
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('rejects current-session review fanout', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const reviewStartInline = vi.fn(async () => ({ ok: true, reviewTurnId: 'turn_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart, reviewStartInline }));

    const res = await executor.execute(
      'review.start',
      {
        sessionId: 's1',
        engineIds: ['codex', 'claude'],
        runLocation: 'current_session',
      },
      { defaultSessionId: 's1' },
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'inline_review_requires_single_engine',
      error: 'inline_review_requires_single_engine',
    });
    expect(reviewStartInline).not.toHaveBeenCalled();
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('reports unsupported current-session reviews when no inline dependency is available', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'review.start',
      {
        sessionId: 's1',
        engineIds: ['codex'],
        runLocation: 'current_session',
      },
      { defaultSessionId: 's1' },
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'inline_review_not_supported',
      error: 'inline_review_not_supported',
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('forwards notifyParentOnCompletion to executionRunStart without leaking it into intentInput', async () => {
    for (const value of [true, false, undefined] as const) {
      const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
      const executor = createActionExecutor(createDeps({ executionRunStart }));

      const res = await executor.execute(
        'review.start',
        {
          sessionId: 's1',
          engineIds: ['codex'],
          instructions: 'Review this.',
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
  });

  it('does not leak notifyParentOnCompletion into inline review input for current_session reviews', async () => {
    for (const value of [true, false, undefined] as const) {
      const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
      const reviewStartInline = vi.fn(async () => ({ ok: true, reviewTurnId: 'turn_1' }));
      const executor = createActionExecutor(createDeps({ executionRunStart, reviewStartInline }));

      const res = await executor.execute(
        'review.start',
        {
          sessionId: 's1',
          engineIds: ['codex'],
          instructions: 'Review inline.',
          runLocation: 'current_session',
          ...(value === undefined ? {} : { notifyParentOnCompletion: value }),
        },
        { defaultSessionId: 's1' },
      );

      expect(res.ok).toBe(true);
      expect(executionRunStart).not.toHaveBeenCalled();
      const [inlineParams] = reviewStartInline.mock.calls[0] as [Record<string, unknown>];
      const inlineInput = inlineParams.input as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(inlineInput, 'notifyParentOnCompletion')).toBe(false);
    }
  });
});
