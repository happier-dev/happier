import { describe, expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';

function createDeps(overrides: Partial<ActionExecutorDeps> = {}): ActionExecutorDeps {
  return {
    executionRunStart: vi.fn(async () => ({})),
    executionRunList: vi.fn(async () => ({})),
    executionRunGet: vi.fn(async () => ({})),
    detachedExecutionRunSend: vi.fn(async () => ({})),
    executionRunStop: vi.fn(async () => ({})),
    executionRunAction: vi.fn(async () => ({})),
    executionRunWait: vi.fn(async () => ({})),

    sessionOpen: vi.fn(async () => ({})),
    sessionFork: vi.fn(async () => ({})),
    sessionSpawnNew: vi.fn(async () => ({})),

    pathsListRecent: vi.fn(async () => ({ items: [] })),
    machinesList: vi.fn(async () => ({ items: [] })),
    serversList: vi.fn(async () => ({ items: [] })),
    reviewEnginesList: vi.fn(async () => ({ items: [] })),
    agentsBackendsList: vi.fn(async () => ({ items: [] })),
    agentsModelsList: vi.fn(async () => ({ items: [] })),

    sessionSendMessage: vi.fn(async () => ({})),
    sessionPermissionRespond: vi.fn(async () => ({})),
    sessionUserActionAnswer: vi.fn(async () => ({})),
    sessionModeSet: vi.fn(async () => ({})),
    sessionModesList: vi.fn(async () => ({ items: [] })),

    sessionTargetPrimarySet: vi.fn(async () => ({})),
    sessionTargetTrackedSet: vi.fn(async () => ({})),
    sessionList: vi.fn(async () => ({})),
    sessionActivityGet: vi.fn(async () => ({})),
    sessionRecentMessagesGet: vi.fn(async () => ({})),

    daemonMemorySearch: vi.fn(async (): Promise<any> => ({ v: 1, ok: true, hits: [] })),
    daemonMemoryGetWindow: vi.fn(async (): Promise<any> => ({ v: 1, snippets: [], citations: [] })),
    daemonMemoryEnsureUpToDate: vi.fn(async () => ({ ok: true })),

    resetGlobalVoiceAgent: vi.fn(),
    teleportVoiceAgentToSessionRoot: vi.fn(async () => ({ ok: true })),
    // These cases isolate rollback routing using explicit Account waivers.
    readActionsSettings: context => context.actionsSettings ?? normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { 'session.rollback': [context.surface], 'session.checkpoint_code_rollback': [context.surface],
        'session.checkpoint': [context.surface], 'session.restore': [context.surface] } }),
    ...overrides,
  } as ActionExecutorDeps;
}

describe('createActionExecutor (session.rollback)', () => {
  it.each(['ui', 'cli'] as const)('rolls back the selected session through the %s surface', async (surface) => {
    const target = { type: 'before_user_message', userMessageSeq: 7 } as const;
    const nativeResult = { ok: true, target, threadId: 'native-thread' } as const;
    const sessionRollback = vi.fn(async () => nativeResult);
    const deps = createDeps({
      sessionRollback: sessionRollback as any,
      resolveServerIdForSessionId: vi.fn(() => 'server_a'),
    } as any);
    const executor = createActionExecutor(deps);

    const signal = new AbortController().signal;
    const result = await executor.execute(
      'session.rollback' as any,
      { target },
      { surface, defaultSessionId: 'sess_1', signal },
    );

    expect(result).toMatchObject({ ok: true, result: nativeResult });
    expect(sessionRollback).toHaveBeenCalledWith({
      sessionId: 'sess_1',
      serverId: 'server_a',
      target,
      signal,
    }, expect.objectContaining({ surface, signal }));
  });

  it('fails when no session can be resolved', async () => {
    const deps = createDeps({
      sessionRollback: vi.fn(async () => ({ ok: true, rolledBack: true })) as any,
    } as any);
    const executor = createActionExecutor(deps);

    const result = await executor.execute(
      'session.rollback' as any,
      { target: { type: 'latest_turn' } },
      { surface: 'ui' },
    );

    expect(result).toEqual({
      ok: false,
      errorCode: 'session_not_selected',
      error: 'session_not_selected',
    });
  });

  it('carries the exact requested workspace mode and a partial provider restore result', async () => {
    const target = { type: 'before_user_message', userMessageSeq: 7 } as const;
    const result = {
      ok: true,
      target,
      effects: {
        restoredScopes: ['conversation'],
        failedScopes: [{ scope: 'workspace', code: 'provider_workspace_restore_failed' }],
      },
    } as const;
    const sessionRollback = vi.fn(async () => result);
    const executor = createActionExecutor(createDeps({ sessionRollback }));

    await expect(executor.execute('session.rollback', {
      target,
      mode: 'conversation_and_workspace',
    }, { surface: 'cli', defaultSessionId: 'sess_1' })).resolves.toMatchObject({ ok: true, result });
    expect(sessionRollback).toHaveBeenCalledWith({
      sessionId: 'sess_1', target, mode: 'conversation_and_workspace',
    }, expect.objectContaining({ surface: 'cli' }));
  });
});

describe('createActionExecutor (session.checkpoint_code_rollback)', () => {
  const checkpointRollbackRequest = {
    v: 1,
    sessionId: 'sess_1',
    turnId: 'turn_1',
    cwd: '/repo',
    codeMode: 'code_only_without_stash',
    backupMode: 'happier_checkpoint_only',
    expectedStartRef: 'refs/happier/checkpoints/c2Vzc18x/turn-start/turn_1',
    expectedFinalRef: 'refs/happier/checkpoints/c2Vzc18x/turn-final/turn_1',
    codeOnlyTranscriptDivergenceConfirmed: true,
  } as const;

  it('delegates checkpoint code rollback with request and resolved server id', async () => {
    const checkpointCodeRollback: NonNullable<ActionExecutorDeps['checkpointCodeRollback']> = vi.fn(async () => ({
      status: 'applied',
      changedPaths: [],
      skippedPaths: [],
      receipts: [],
      diagnostics: [],
    }));
    const deps = createDeps({
      checkpointCodeRollback,
      resolveServerIdForSessionId: vi.fn(() => 'server_a'),
    });
    const executor = createActionExecutor(deps);

    const signal = new AbortController().signal;
    const result = await executor.execute(
      'session.checkpoint_code_rollback',
      checkpointRollbackRequest,
      { surface: 'ui', defaultSessionId: 'sess_1', signal },
    );

    expect(result.ok).toBe(true);
    expect(checkpointCodeRollback).toHaveBeenCalledWith({
      request: checkpointRollbackRequest,
      serverId: 'server_a',
      signal,
    });
  });

  it('fails closed when checkpoint code rollback dependency is unavailable', async () => {
    const executor = createActionExecutor(createDeps());

    const result = await executor.execute(
      'session.checkpoint_code_rollback',
      checkpointRollbackRequest,
      { surface: 'ui', defaultSessionId: 'sess_1' },
    );

    expect(result).toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:session.checkpoint_code_rollback',
    });
  });
});

describe('createActionExecutor (session.checkpoint / session.restore)', () => {
  it('exposes checkpoint creation to Agent, MCP and CLI without dropping their approval default', async () => {
    const effects: unknown[] = [];
    const output = { ok: true, status: 'succeeded', source: 'happier_scm', receipts: [] };
    const executor = createActionExecutor(createDeps({
      readActionsSettings: undefined,
      sessionCheckpoint: async args => { effects.push(args); return output; },
    }));
    const input = { v: 1, sessionId: 'sess_1', scopes: ['workspace'], candidate: { source: 'happier_scm' }, timing: 'idle' };
    for (const surface of ['agent', 'mcp', 'cli'] as const) {
      const context = { surface, authority: 'account_automation', defaultSessionId: 'sess_1', sessionListAccess: 'current_session' } as const;
      expect(await executor.execute('session.checkpoint', input, context), surface)
        .toEqual({ ok: false, errorCode: 'approvals_not_supported', error: 'approvals_not_supported',
          failureCause: { phase: 'approval.artifact_create', errorClass: 'Error', errorCode: 'approvals_not_supported',
            httpStatus: null, nativeErrorReason: 'request_creation_unavailable' } });
      expect(effects).toEqual([]);
      const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'session.checkpoint': [surface] } });
      expect(await executor.execute('session.checkpoint', input, { ...context, actionsSettings }))
        .toEqual({ ok: true, result: output });
      expect(effects.splice(0)).toEqual([{ request: input }]);
    }
  });

  it('delegates session.checkpoint with request and resolved server id', async () => {
    const sessionCheckpoint = vi.fn(async () => ({
      ok: true,
      status: 'succeeded',
      source: 'happier_scm',
      receipts: [],
    }));
    const deps = createDeps({
      sessionCheckpoint,
      resolveServerIdForSessionId: vi.fn(() => 'server_a'),
    } as Partial<ActionExecutorDeps>);
    const executor = createActionExecutor(deps);
    const request = {
      v: 1,
      sessionId: 'sess_1',
      scopes: ['workspace'],
      candidate: {
        source: 'happier_scm',
      },
      timing: 'idle',
    } as const;

    const signal = new AbortController().signal;
    const result = await executor.execute('session.checkpoint' as any, request, { surface: 'ui', defaultSessionId: 'ignored', signal });

    expect(result.ok).toBe(true);
    expect(sessionCheckpoint).toHaveBeenCalledWith({
      request,
      serverId: 'server_a',
      signal,
    });
  });

  it('delegates session.restore with request and resolved server id', async () => {
    const sessionRestore = vi.fn(async () => ({
      ok: true,
      status: 'succeeded',
      source: 'happier_scm',
      restoredScopes: ['workspace'],
      receipts: [],
    }));
    const deps = createDeps({
      sessionRestore,
      resolveServerIdForSessionId: vi.fn(() => 'server_a'),
    } as Partial<ActionExecutorDeps>);
    const executor = createActionExecutor(deps);
    const request = {
      v: 1,
      sessionId: 'sess_1',
      scopes: ['workspace'],
      candidate: {
        source: 'happier_scm',
        checkpointRef: 'refs/happier/checkpoints/scope/turn-final/turn-1',
      },
      confirmation: { sourceChoiceConfirmed: true },
    } as const;

    const signal = new AbortController().signal;
    const result = await executor.execute('session.restore' as any, request, { surface: 'ui', signal });

    expect(result.ok).toBe(true);
    expect(sessionRestore).toHaveBeenCalledWith({
      request,
      serverId: 'server_a',
      signal,
    });
  });

  it('fails closed when session.restore dependency is unavailable', async () => {
    const executor = createActionExecutor(createDeps());

    const result = await executor.execute('session.restore' as any, {
      v: 1,
      sessionId: 'sess_1',
      scopes: ['workspace'],
      candidate: {
        source: 'happier_scm',
        checkpointRef: 'refs/happier/checkpoints/scope/turn-final/turn-1',
      },
      confirmation: { sourceChoiceConfirmed: true },
    }, { surface: 'ui' });

    expect(result).toEqual({
      ok: false,
      errorCode: 'unsupported_action',
      error: 'unsupported_action:session.restore',
    });
  });
});
