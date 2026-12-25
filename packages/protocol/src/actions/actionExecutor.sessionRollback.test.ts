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
      approvalWaivedSurfaces: { 'session.rollback': [context.surface], 'session.checkpoint_code_rollback': [context.surface] } }),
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

  it.each([
    { from: 'its own call', modes: ['workspace_only'], refusal: 'This Agent cannot rewind with mode conversation_only. It offers: workspace_only.' },
    { from: 'an Ask it files', modes: ['workspace_only'], refusal: 'This Agent cannot rewind with mode conversation_only. It offers: workspace_only.' },
    { from: 'its own call', modes: [], refusal: 'This Agent cannot rewind this conversation.' },
    { from: 'its own call', modes: ['conversation_only'], refusal: null },
    // A Session whose Agent has not said yet what it offers is asked about, as before.
    { from: 'its own call', modes: undefined, refusal: null },
    { from: 'its own call', modes: 'unreadable', refusal: null },
  ])('asks a person only about a rewind the Agent offers ($from, $modes)', async ({ from, modes, refusal }) => {
    const sessionRollback = vi.fn(async () => ({ ok: true, target: { type: 'latest_turn' } } as const));
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'question' }));
    const executor = createActionExecutor(createDeps({
      sessionRollback, approvalsCreate, readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
      sessionStatusGet: async ({ sessionId }) => {
        if (modes === 'unreadable') throw new Error('Home is unreachable');
        return { ok: true, session: { id: sessionId }, ...(modes ? { rollbackModes: modes } : {}) };
      },
    }));
    const input = { sessionId: 'sess_1', target: { type: 'latest_turn' } };
    const context = { surface: 'mcp', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'owner', defaultSessionMachineId: 'machine', actionRequestId: 'ask' } as const;
    const result = from === 'its own call'
      ? await executor.execute('session.rollback', input, context)
      : await executor.execute('approval.request.create', { actionId: 'session.rollback', actionArgs: input, summary: 'Rewind', createdBy: { surface: 'mcp' } }, context);
    if (refusal) expect(result).toMatchObject({ ok: false, errorCode: 'native_conversation_rollback_mode_unsupported', error: refusal });
    expect(approvalsCreate).toHaveBeenCalledTimes(refusal ? 0 : 1);
    expect(sessionRollback).not.toHaveBeenCalled();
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
