import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ReviewStartInputSchema } from '@happier-dev/protocol';

const createSessionActionDraft = vi.hoisted(() => vi.fn());
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    storage: {
    getState: () => ({
      createSessionActionDraft,
    }),
  },
});
});

async function loadSubject() {
  const mod = await import('./executeSessionComposerResolution');
  return mod.executeSessionComposerResolution;
}

describe('executeSessionComposerResolution', () => {
  beforeEach(() => {
    vi.resetModules();
    createSessionActionDraft.mockReset();
  });

  it('executes ui.voice_global.reset via the action executor and clears the composer', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { ok: true } })) };
    const setMessage = vi.fn();
    const clearDraft = vi.fn();
    const clearTransientInputState = vi.fn();
    const clearSemanticDraftValues = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'ui.voice_global.reset', rest: '' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default',
      actionExecutor,
      setMessage,
      clearDraft,
      clearTransientInputState,
      clearSemanticDraftValues,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
    });

    expect(handled).toBe(true);
    expect(actionExecutor.execute).toHaveBeenCalledWith('ui.voice_global.reset', {}, {
      defaultSessionId: 's1',
      surface: 'ui',
      placement: 'slash_command',
    });
    expect(setMessage).toHaveBeenCalledWith('');
    expect(clearDraft).toHaveBeenCalledTimes(1);
    expect(clearSemanticDraftValues).toHaveBeenCalledTimes(1);
    expect(clearTransientInputState).toHaveBeenCalledTimes(1);
  });

  it('preserves semantic draft values when ui.voice_global.reset fails', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = {
      execute: vi.fn(async () => ({ ok: false as const, error: 'reset failed', errorCode: 'reset_failed' })),
    };
    const setMessage = vi.fn();
    const restoreComposerSnapshot = vi.fn();
    const clearSemanticDraftValues = vi.fn();
    const clearTransientInputState = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'ui.voice_global.reset', rest: '' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default',
      actionExecutor,
      previousMessage: '/voice reset',
      setMessage,
      clearDraft: vi.fn(),
      clearTransientInputState,
      clearSemanticDraftValues,
      restoreComposerSnapshot,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
    });

    expect(handled).toBe(true);
    expect(restoreComposerSnapshot).toHaveBeenCalledWith({
      sessionId: 's1',
      text: '/voice reset',
    });
    expect(clearSemanticDraftValues).not.toHaveBeenCalled();
    expect(clearTransientInputState).not.toHaveBeenCalled();
  });

  it('marks the current goal complete from a client-side goal slash command', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const setSessionGoal = vi.fn(async () => ({ ok: true as const }));
    const setMessage = vi.fn();
    const clearDraft = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'goal', command: 'complete' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      permissionMode: 'default',
      actionExecutor: { execute: vi.fn(async () => ({ ok: true as const, result: { ok: true } })) },
      setMessage,
      clearDraft,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
      setSessionGoal,
    });

    expect(handled).toBe(true);
    expect(setMessage).toHaveBeenCalledWith('');
    expect(clearDraft).toHaveBeenCalled();
    expect(setSessionGoal).toHaveBeenCalledWith('s1', { status: 'complete' });
  });

  it('treats a transient unsupported_session_runtime_method as a not-ready (retry) state, not a permanent unsupport', async () => {
    // A freshly-opened active session can return `unsupported_session_runtime_method` from the live
    // session RPC before its runtime goal controls have registered. That is a transient load race,
    // not a genuine backend limitation, so the user must see a retryable "not ready yet" message
    // rather than the permanent-sounding "does not support goals" message.
    const executeSessionComposerResolution = await loadSubject();
    const modalAlert = vi.fn();
    const setSessionGoal = vi.fn(async () => ({
      ok: false as const,
      error: 'unsupported_session_runtime_method:session.goal.set',
      errorCode: 'unsupported_session_runtime_method',
    }));

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'goal', command: 'set', objective: 'migrate plugin support' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      permissionMode: 'default',
      actionExecutor: { execute: vi.fn() },
      previousMessage: '/goal migrate plugin support',
      setMessage: vi.fn(),
      clearDraft: vi.fn(),
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert,
      setSessionGoal,
    });

    expect(handled).toBe(true);
    expect(modalAlert).toHaveBeenCalledWith('Goal controls not ready yet', 'This session is still starting up. Try setting the goal again in a moment.');
    expect(modalAlert).not.toHaveBeenCalledWith('Goal unavailable', 'This backend does not support editable session goals yet.');
  });

  it('submits empty pet chooser navigation through its Action and clears the accepted composer', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { ok: true } })) };
    const setMessage = vi.fn();
    const clearDraft = vi.fn();
    const clearSemanticDraftValues = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'ui.pet.choose', rest: '' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default',
      actionExecutor,
      setMessage,
      clearDraft,
      clearSemanticDraftValues,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
    });

    expect(handled).toBe(true);
    expect(actionExecutor.execute).toHaveBeenCalledWith('ui.pet.choose', {}, expect.objectContaining({ surface: 'ui' }));
    expect(setMessage).toHaveBeenCalledWith('');
    expect(clearDraft).toHaveBeenCalled();
    expect(clearSemanticDraftValues).toHaveBeenCalledTimes(1);
  });

  it('opens a seeded Run form without admission when /h.review has no instructions', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { ok: true } })) };
    const modalAlert = vi.fn();
    const setMessage = vi.fn();
    const clearDraft = vi.fn();
    const clearTransientInputState = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'review.start', rest: '   ' },
      sessionId: 's1',
      accountScope: { serverId: 'home-a', accountId: 'account-a' },
      openExecutionRunDraft: seed => createSessionActionDraft(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default',
      actionExecutor,
      setMessage,
      clearDraft,
      clearTransientInputState,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert,
    });

    expect(handled).toBe(true);
    expect(actionExecutor.execute).not.toHaveBeenCalled();
    expect(modalAlert).not.toHaveBeenCalled();
    expect(setMessage).toHaveBeenCalledWith('');
    expect(clearDraft).toHaveBeenCalled();
    expect(clearTransientInputState).toHaveBeenCalledTimes(1);
    expect(createSessionActionDraft.mock.calls[0]?.slice(0, 2)).toEqual([
      { serverId: 'home-a', accountId: 'account-a' },
      { serverId: 'home-a', sessionId: 's1' },
    ]);
    const draftArgs = createSessionActionDraft.mock.calls[0]?.[2] as any;
    expect(draftArgs?.input?.permissionMode).toBe('read_only');
  });

  it('does not inject coderabbit-specific config into review.start drafts (generic input only)', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { ok: true } })) };
    const setMessage = vi.fn();
    const clearDraft = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'review.start', rest: '   ' },
      sessionId: 's1',
      accountScope: { serverId: 'home-a', accountId: 'account-a' },
      openExecutionRunDraft: seed => createSessionActionDraft(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
      agentId: 'coderabbit',
      backendTarget: { kind: 'builtInAgent', agentId: 'coderabbit' },
      permissionMode: 'read_only',
      actionExecutor,
      setMessage,
      clearDraft,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
    });

    expect(handled).toBe(true);
    expect(createSessionActionDraft).toHaveBeenCalledWith(
      { serverId: 'home-a', accountId: 'account-a' },
      { serverId: 'home-a', sessionId: 's1' },
      expect.objectContaining({
        actionId: 'review.start',
        input: expect.objectContaining({
          sessionId: 's1',
          permissionMode: 'read_only',
        }),
      }),
    );
    const draftArgs = createSessionActionDraft.mock.calls[0]?.[2] as any;
    expect(draftArgs?.input?.engines ?? {}).not.toHaveProperty('coderabbit');
  });

  it('sends an admitted Review Start roster and safe permission mode from the composer', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = {
      execute: vi.fn(async (_actionId: ActionId, input: unknown) => {
        ReviewStartInputSchema.parse(input);
        return { ok: true as const, result: { runId: 'r1' } };
      }),
    };
    const clearDraft = vi.fn();
    const trackMessageSent = vi.fn();
    const setMessage = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'review.start', rest: 'Review this.' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'safe-yolo',
      actionExecutor,
      setMessage,
      clearDraft,
      trackMessageSent,
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
      previousMessage: '/h.review Review this.',
    });

    expect(handled).toBe(true);
    expect(setMessage).toHaveBeenCalledWith('');
    expect(clearDraft).toHaveBeenCalled();
    expect(trackMessageSent).toHaveBeenCalled();
    expect(actionExecutor.execute).toHaveBeenCalledWith(
      'review.start',
      expect.objectContaining({
        sessionId: 's1',
        reviewers: [{ kind: 'engine', engineId: 'claude' }],
        instructions: 'Review this.',
        permissionMode: 'read_only',
        changeType: 'uncommitted',
        base: { kind: 'none' },
      }),
      { defaultSessionId: 's1', surface: 'ui', placement: 'slash_command' },
    );
  });

  it('restores the previous composer text when review.start fails', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: false as const, errorCode: 'boom', error: 'boom' })) };
    const setMessage = vi.fn();
    const restoreComposerSnapshot = vi.fn();
    const clearTransientInputState = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'review.start', rest: 'Review this.' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default',
      actionExecutor,
      setMessage,
      clearDraft: vi.fn(),
      clearTransientInputState,
      restoreComposerSnapshot,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
      previousMessage: '/h.review Review this.',
    });

    expect(handled).toBe(true);
    expect(setMessage).toHaveBeenCalledWith('');
    expect(restoreComposerSnapshot).toHaveBeenCalledWith({
      sessionId: 's1',
      text: '/h.review Review this.',
    });
    expect(clearTransientInputState).not.toHaveBeenCalled();
  });

  it('restores a failed review.start only when the cleared composer is still empty', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: false as const, errorCode: 'boom', error: 'boom' })) };
    const setMessage = vi.fn();
    const restoreComposerSnapshot = vi.fn();
    const restoreComposerSnapshotIfCurrentValueMatches = vi.fn(() => false);

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'review.start', rest: 'Review this.' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default',
      actionExecutor,
      setMessage,
      clearDraft: vi.fn(),
      restoreComposerSnapshot,
      restoreComposerSnapshotIfCurrentValueMatches,
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
      previousMessage: '/h.review Review this.',
    });

    expect(handled).toBe(true);
    expect(setMessage).toHaveBeenCalledWith('');
    expect(restoreComposerSnapshotIfCurrentValueMatches).toHaveBeenCalledWith({
      sessionId: 's1',
      text: '/h.review Review this.',
    }, '');
    expect(restoreComposerSnapshot).not.toHaveBeenCalled();
    expect(setMessage).not.toHaveBeenCalledWith('/h.review Review this.');
  });

  it('restores the previous composer text and shows an error when review.start fanout returns a failed result item', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = {
      execute: vi.fn(async () => ({
        ok: true as const,
        result: {
          results: [{ ok: false, error: 'backend_unavailable' }],
        },
      })),
    };
    const setMessage = vi.fn();
    const modalAlert = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'review.start', rest: 'Review this.' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default',
      actionExecutor,
      setMessage,
      clearDraft: vi.fn(),
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert,
      previousMessage: '/h.review Review this.',
    });

    expect(handled).toBe(true);
    expect(setMessage).toHaveBeenCalledWith('');
    expect(setMessage).toHaveBeenCalledWith('/h.review Review this.');
    expect(modalAlert).toHaveBeenCalledWith('Error', 'Failed to start execution run');
  });

  it('defaults subagents.delegate.start permissionMode to workspace_write when executing', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { runId: 'r1' } })) };
    const clearDraft = vi.fn();
    const trackMessageSent = vi.fn();
    const setMessage = vi.fn();

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'subagents.delegate.start', rest: 'Do the thing.' },
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: null,
      actionExecutor,
      setMessage,
      clearDraft,
      trackMessageSent,
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
      previousMessage: '/h.delegate Do the thing.',
    });

    expect(handled).toBe(true);
    expect(actionExecutor.execute).toHaveBeenCalledWith(
      'subagents.delegate.start',
      expect.objectContaining({
        sessionId: 's1',
        backendTargetKeys: ['agent:claude'],
        instructions: 'Do the thing.',
        permissionMode: 'workspace_write',
      }),
      { defaultSessionId: 's1', surface: 'ui', placement: 'slash_command' },
    );
  });

  it('defaults subagents.delegate.start draft permissionMode to workspace_write when instructions are missing', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { ok: true } })) };

    const handled = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'subagents.delegate.start', rest: '   ' },
      sessionId: 's1',
      accountScope: { serverId: 'home-a', accountId: 'account-a' },
      openExecutionRunDraft: seed => createSessionActionDraft(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: null,
      actionExecutor,
      setMessage: vi.fn(),
      clearDraft: vi.fn(),
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
    });

    expect(handled).toBe(true);
    expect(actionExecutor.execute).not.toHaveBeenCalled();
    expect(createSessionActionDraft).toHaveBeenCalledWith(
      { serverId: 'home-a', accountId: 'account-a' },
      { serverId: 'home-a', sessionId: 's1' },
      expect.objectContaining({
        actionId: 'subagents.delegate.start',
      }),
    );
    const draftArgs = createSessionActionDraft.mock.calls[0]?.[2] as any;
    expect(draftArgs?.input?.permissionMode).toBe('workspace_write');
  });

  it('preserves configured ACP backend targets for subagent drafts and execution', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { runId: 'r1' } })) };

    const handledDraft = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'subagents.plan.start', rest: '   ' },
      sessionId: 's1',
      accountScope: { serverId: 'home-a', accountId: 'account-a' },
      openExecutionRunDraft: seed => createSessionActionDraft(seed.scope, { serverId: seed.scope.serverId, sessionId: seed.sessionId }, { actionId: seed.actionId, input: seed.input }),
      agentId: 'customAcp',
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      permissionMode: 'safe-yolo',
      actionExecutor,
      setMessage: vi.fn(),
      clearDraft: vi.fn(),
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
    });

    expect(handledDraft).toBe(true);
    const draftArgs = createSessionActionDraft.mock.calls[0]?.[2] as any;
    expect(draftArgs?.input?.backendTargetKeys).toEqual(['acpBackend:review-bot']);
    expect(draftArgs?.input?.permissionMode).toBe('read_only');

    createSessionActionDraft.mockReset();
    actionExecutor.execute.mockClear();

    const handledExecute = await executeSessionComposerResolution({
      resolved: { kind: 'action', actionId: 'subagents.plan.start', rest: 'Plan this.' },
      sessionId: 's1',
      agentId: 'customAcp',
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      permissionMode: 'safe-yolo',
      actionExecutor,
      setMessage: vi.fn(),
      clearDraft: vi.fn(),
      trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
      previousMessage: '/h.plan Plan this.',
    });

    expect(handledExecute).toBe(true);
    expect(actionExecutor.execute).toHaveBeenCalledWith(
      'subagents.plan.start',
      expect.objectContaining({
        sessionId: 's1',
        backendTargetKeys: ['acpBackend:review-bot'],
        instructions: 'Plan this.',
        permissionMode: 'read_only',
      }),
      { defaultSessionId: 's1', surface: 'ui', placement: 'slash_command' },
    );
  });

  it('dispatches a submitted /h.voice through voice_agent.start with the session Agent and instructions', async () => {
    const executeSessionComposerResolution = await loadSubject();
    const { resolveSessionComposerSend } = await import('./resolveSessionComposerSend');
    const actionExecutor = { execute: vi.fn(async () => ({ ok: true as const, result: { runId: 'r1' } })) };
    const setMessage = vi.fn();
    const trackMessageSent = vi.fn();
    const input = '/h.voice Talk me through the failing relay test.';

    const resolved = resolveSessionComposerSend({ input, executionRunsEnabled: true, sessionId: 's1' });
    expect(resolved).toMatchObject({ kind: 'action', actionId: 'voice_agent.start' });
    if (resolved.kind !== 'action') return;

    const handled = await executeSessionComposerResolution({
      resolved,
      sessionId: 's1',
      agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: null,
      actionExecutor,
      setMessage,
      clearDraft: vi.fn(),
      trackMessageSent,
      navigateToRuns: vi.fn(),
      modalAlert: vi.fn(),
      previousMessage: input,
    });

    expect(handled).toBe(true);
    expect(actionExecutor.execute).toHaveBeenCalledWith(
      'voice_agent.start',
      expect.objectContaining({
        sessionId: 's1',
        backendTargetKeys: ['agent:claude'],
        instructions: 'Talk me through the failing relay test.',
      }),
      { defaultSessionId: 's1', surface: 'ui', placement: 'slash_command' },
    );
    expect(setMessage).toHaveBeenCalledWith('');
    expect(trackMessageSent).toHaveBeenCalledTimes(1);
  });

  it('sends /h.voice to the Agent unchanged while execution runs are off', async () => {
    const { resolveSessionComposerSend } = await import('./resolveSessionComposerSend');
    expect(resolveSessionComposerSend({ input: '/h.voice hello', executionRunsEnabled: false }))
      .toEqual({ kind: 'send', text: '/h.voice hello' });
  });
});
