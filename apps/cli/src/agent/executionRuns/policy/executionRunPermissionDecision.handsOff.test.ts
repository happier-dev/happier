import { describe, expect, it, vi } from 'vitest';
import { resolveExecutionRunPermissionInteractionMode } from './executionRunPermissionInteractionPolicy';
import { createExecutionRunPermissionHandler, resolveExecutionRunInputAuthority } from './executionRunPermissionDecision';
import { createRunScopedExecutionPermissionHandler } from './runScopedExecutionPermissionHandler';

describe('execution-run hands-off permission ceiling', () => {
  it('refuses a host file write when the Role forbids workspace writes even in Full access', async () => {
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'yolo', backendId: 'grok', workspaceWrites: 'deny' });
    await expect(handler.handleToolCall('write', 'writeTextFile', { path: '/repo/a' }, { origin: 'host_acp_fs_write' }))
      .resolves.toMatchObject({ decision: 'denied', reasonCode: 'workspace_write_denied' });
  });

  it('keeps an attached Auto host write below its admitted input ceiling', async () => {
    const run = createRunScopedExecutionPermissionHandler({
      runId: 'run', controllerOccurrenceId: 'occurrence', parentSessionId: 'session',
      handler: createExecutionRunPermissionHandler({ permissionMode: 'default', backendId: 'grok' }),
      toolPolicy: { permissionMode: 'workspace_write' },
    });
    try {
      await expect(run.handler.handleToolCall('write', 'writeTextFile', { path: '/repo/a' }, {
        origin: 'host_acp_fs_write',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
      })).resolves.toMatchObject({ decision: 'denied', reasonCode: 'permission_exceeds_ceiling' });
    } finally {
      await run.dispose('test completed');
    }
  });

  it('offers the workspace terminal approval that Auto cannot supply', async () => {
    const publishPendingRequest = vi.fn();
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'workspace_write', backendId: 'grok', publishPendingRequest });
    const run = createRunScopedExecutionPermissionHandler({
      runId: 'run', controllerOccurrenceId: 'occurrence', parentSessionId: null, handler,
      readInteractionMode: requestKind => resolveExecutionRunPermissionInteractionMode({
        intent: 'agent', runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response',
        permissionMode: 'workspace_write', requestKind, interactionTargetAvailable: true,
        backendCapabilities: { canRespondToPermission: true, canSurfaceParentSessionPrompt: true },
      }),
    });
    const signal = new AbortController();
    try {
      const result = run.handler.handleToolCall('terminal', 'Bash', { command: 'echo', args: ['hello'] },
        { origin: 'host_acp_terminal', requireExplicitApproval: 'provider', signal: signal.signal });
      // A pending request stays open for a person. A silent refusal wins this race immediately.
      const offered = vi.waitFor(() => expect(publishPendingRequest).toHaveBeenCalledWith(
        expect.objectContaining({ toolName: 'Bash' })));
      expect(await Promise.race([offered.then(() => 'offered'), result.then(result => result.decision)])).toBe('offered');
      expect(await run.respondToPermissionRequest('terminal', true)).toBe(true);
      await expect(result).resolves.toMatchObject({ decision: 'approved' });
    } finally {
      signal.abort();
      await run.dispose('test completed');
    }
  });
  it('uses the workspace read policy for Runs while refusing the compound Morning command', async () => {
    const admitted = resolveExecutionRunInputAuthority({ permissionMode: 'read_only' });
    if (!admitted.ok) throw new Error(admitted.error);
    const handler = createExecutionRunPermissionHandler({
      permissionMode: 'read_only', backendId: 'muse', workspaceWrites: 'deny',
    });
    const context = { causalPermissionAuthority: admitted.causalPermissionAuthority,
      callerPermissionMode: admitted.effectiveCallerPermissionMode };
    for (const command of ['ls -la', 'git log', 'ls -la && cat README.md']) {
      await expect(handler.handleToolCall(command, 'bash', { command }, context))
        .resolves.toEqual({ decision: 'approved' });
    }
    for (const command of [
      'ls -la; git log --since="1 day ago" --oneline 2>&1 | head -n 50; echo ---; git remote -v 2>&1 | head',
      'git status > changed.txt',
    ]) {
      await expect(handler.handleToolCall(command, 'bash', { command }, context))
        .resolves.toEqual({ decision: 'denied' });
    }
    await expect(handler.handleToolCall('read-file', 'read_file', { path: '/repo/README.md' }, context))
      .resolves.toEqual({ decision: 'approved' });
  });

  it('admits public inputs from Run policy and refuses missing private authority', () => {
    const publicInput = resolveExecutionRunInputAuthority({ permissionMode: 'read_only' });
    if (!publicInput.ok) throw new Error(publicInput.error);
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: 'claude' });
    const context = { causalPermissionAuthority: publicInput.causalPermissionAuthority,
      callerPermissionMode: publicInput.effectiveCallerPermissionMode };
    expect(handler.getImmediateDecision('public-read', 'Read', { file_path: '/repo/a' }, context)).toEqual({ decision: 'approved' });
    expect(handler.getImmediateDecision('public-write', 'Write', { path: '/repo/a' }, context)).toEqual({ decision: 'denied', storedRefusalReason: 'read_only_write_refused' });
    expect(handler.getImmediateDecision('idle-read', 'Read', { file_path: '/repo/a' }, { causalPermissionAuthority: null }))
      .toMatchObject({ decision: 'denied', reasonCode: 'causal_permission_authority_invalid' });
    expect(resolveExecutionRunInputAuthority({ permissionMode: 'yolo', effectiveCallerPermissionMode: 'read-only' }))
      .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed', error: 'Happier can’t tell whose request this turn answers, so it didn’t run this. Ask the person to send a message, then try again.' });
    expect(resolveExecutionRunInputAuthority({ permissionMode: 'yolo', causalPermissionAuthority: null }))
      .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed', error: 'Happier can’t tell whose request this turn answers, so it didn’t run this. Ask the person to send a message, then try again.' });
  });

  it('keeps the original authority immutable while bounding later caller and Run modes', () => {
    const causalPermissionAuthority = Object.freeze({ kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const });
    expect(resolveExecutionRunInputAuthority({ permissionMode: 'read_only', causalPermissionAuthority, effectiveCallerPermissionMode: 'yolo' }))
      .toMatchObject({ ok: true, causalPermissionAuthority, effectiveCallerPermissionMode: 'read-only' });
    expect(resolveExecutionRunInputAuthority({ permissionMode: 'yolo', causalPermissionAuthority, effectiveCallerPermissionMode: 'read-only' }))
      .toMatchObject({ ok: true, causalPermissionAuthority, effectiveCallerPermissionMode: 'read-only' });
    expect(causalPermissionAuthority.admittedPermissionCeiling).toBe('yolo');
  });

  it('keeps retained native tools below the current caller mode without rewriting its original ceiling', () => {
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'yolo', backendId: 'claude' });
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const };
    const context = { causalPermissionAuthority, callerPermissionMode: 'read-only' };
    expect(handler.getImmediateDecision('write', 'Write', { path: '/repo/a' }, context)).toEqual({ decision: 'denied', storedRefusalReason: 'read_only_write_refused' });
    expect(handler.getImmediateDecision('read', 'Read', { file_path: '/repo/a' }, context)).toEqual({ decision: 'approved' });
    expect(causalPermissionAuthority.admittedPermissionCeiling).toBe('yolo');
  });

  it.each(['read-only', 'yolo'])('keeps listed builtin writes below the admitted read-only ceiling (%s)', (permissionMode) => {
    const handler = createExecutionRunPermissionHandler({ permissionMode, backendId: 'claude',
      allowedTools: ['Write', 'mcp__wilson-brief__*'], unlistedTools: 'deny' });
    const context = { causalPermissionAuthority: { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const } };
    expect(handler.getImmediateDecision('write', 'Write', { path: '/repo/a' }, context)).toEqual({ decision: 'denied', storedRefusalReason: 'read_only_write_refused' });
    expect(handler.getImmediateDecision('mcp', 'mcp__wilson-brief__save_brief', {}, context)).toEqual({ decision: 'approved_for_session' });
  });

  it.each(['default', 'no_tools'])('checks semantic Happier Action effects before shared-safe tool approval (%s)', (permissionMode) => {
    const handler = createExecutionRunPermissionHandler({ permissionMode, backendId: 'codex' });
    const context = { causalPermissionAuthority: {
      kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'read-only' as const,
    } };
    for (const [tool, input, refusal] of [
      ['mcp__happier__session_stop', { sessionId: 'other-session' }],
      ['mcp__happier__settings_invoke', { anchor: 'voicePrivacy.forgetVoiceAgentMemory' }],
      ['mcp__happier__action_execute', { actionId: 'settings.set', input: { anchor: 'voiceConversations.minSpeechMs', value: 1100 } },
        { reasonCode: 'permission_exceeds_ceiling' }],
    ] as const) {
      expect.soft(handler.getImmediateDecision(tool, tool, input, context)).toMatchObject({ decision: 'denied', ...refusal });
      // Normal approval remains owned by the Action executor, with no second native Ask.
      expect(handler.getImmediateDecision(tool, tool, input)).toEqual({ decision: 'approved' });
    }
    expect(handler.getImmediateDecision('read', 'mcp__happier__settings_get',
      { anchor: 'voiceConversations.minSpeechMs' }, context)).toEqual({ decision: 'approved' });
  });

  it('retains the explicit legacy no_tools policy independently of its normalized mode', () => {
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'no_tools', backendId: 'codex' });
    expect(handler.getImmediateDecision('safe', 'mcp__happier__session_stop', { sessionId: 'other-session' }))
      .toEqual({ decision: 'approved' });
    expect(handler.getImmediateDecision('dispatch', 'mcp__happier__action_execute',
      { actionId: 'settings.get', input: { anchor: 'voiceConversations.minSpeechMs' } })).toEqual({ decision: 'approved' });
    expect(handler.getImmediateDecision('write', 'Write', { path: '/repo/a' })).toEqual({ decision: 'denied' });
    expect(handler.getImmediateDecision('invalid', 'mcp__happier__session_stop', { sessionId: 'other-session' },
      { causalPermissionAuthority: null })).toEqual({ decision: 'denied', reasonCode: 'causal_permission_authority_invalid' });
  });

  it('uses the attached Run policy ahead of parent grants and preserves parent denial', async () => {
    const parent = createExecutionRunPermissionHandler({ permissionMode: 'default', backendId: 'claude',
      workspaceWrites: 'deny', allowedTools: ['Glob', 'Read'] });
    const run = createRunScopedExecutionPermissionHandler({ runId: 'run', controllerOccurrenceId: 'occurrence',
      handler: parent,
      toolPolicy: { permissionMode: 'default', backendId: 'claude', workspaceWrites: 'deny',
        allowedTools: ['Read', 'Write'], unlistedTools: 'deny' } });
    expect(run.handler.getImmediateDecision?.('unlisted', 'Glob', { pattern: '*' })).toEqual({ decision: 'denied' });
    await expect(run.handler.handleToolCall('unlisted', 'Glob', { pattern: '*' })).resolves.toEqual({ decision: 'denied' });
    await expect(run.handler.handleToolCall('listed', 'Read', { file_path: '/repo/a' })).resolves.toEqual({ decision: 'approved_for_session' });
    await expect(run.handler.handleToolCall('parent-deny', 'Write', { path: '/repo/a' })).resolves.toEqual({ decision: 'denied' });
    await expect(run.handler.handleToolCall('causal-deny', 'Read', { file_path: '/repo/a' },
      { causalPermissionAuthority: null })).resolves.toEqual({ decision: 'denied', reasonCode: 'causal_permission_authority_invalid' });
    await run.dispose('test completed');
  });

  it('denies every unlisted tool before permissive modes without publishing an approval', async () => {
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'yolo', backendId: 'claude',
      allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny' });
    await expect(handler.handleToolCall('read', 'Read', { file_path: '/repo/secret' })).resolves.toEqual({ decision: 'denied' });
    await expect(handler.handleToolCall('coordination', 'mcp__happier__session_spawn_new', {})).resolves.toEqual({ decision: 'denied' });
    expect(handler.getImmediateDecision('listed', 'mcp__wilson-brief__save_brief', {})).toEqual({ decision: 'approved_for_session' });
  });

  it('pre-approves listed Run tools in the interactive mode and leaves others interactive by default', () => {
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'default', backendId: 'claude',
      allowedTools: ['mcp__wilson-brief__*'] });
    expect(handler.getImmediateDecision('listed', 'mcp__wilson-brief__save_brief', {})).toEqual({ decision: 'approved_for_session' });
    expect(handler.getImmediateDecision('other', 'mcp__other__save_brief', {})).toBeNull();
  });

  it.each(['codex', 'opencode'])('denies %s writes and unsafe shell before YOLO while preserving coordination', async backendId => {
    const handler = createExecutionRunPermissionHandler({ permissionMode: 'yolo', backendId, workspaceWrites: 'deny' });
    await expect(handler.handleToolCall('write', 'Write', { path: '/repo/a' })).resolves.toEqual({ decision: 'denied' });
    await expect(handler.handleToolCall('native-write', 'write', { filePath: '/repo/a', content: 'changed' }))
      .resolves.toEqual({ decision: 'denied' });
    expect(handler.getImmediateDecision('shell', 'Bash', { command: 'git status > changed.txt' })).toEqual({ decision: 'denied' });
    expect(handler.getImmediateDecision('read', 'Bash', { command: 'git status' })).not.toEqual({ decision: 'denied' });
    expect(handler.getImmediateDecision('spawn', 'mcp__happier__session_spawn_new', {})).not.toEqual({ decision: 'denied' });
  });
});
