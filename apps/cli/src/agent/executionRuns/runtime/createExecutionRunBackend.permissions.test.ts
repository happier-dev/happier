import { describe, expect, it, vi } from 'vitest';

import { buildAcpFormElicitationRegistration } from '@/agent/acp/elicitation/acpFormElicitation';
import { createExecutionRunPermissionHandler } from './createExecutionRunBackend';

describe('createExecutionRunPermissionHandler', () => {
  it('auto-approves write-like ACP tools for safe-yolo execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'copilot',
      permissionMode: 'safe-yolo',
    });

    await expect(handler.handleToolCall('tool-1', 'bash', { command: 'bash -lc "echo hi"' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('denies write-like ACP tools for read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'copilot',
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('tool-2', 'bash', { command: 'bash -lc "echo hi"' })).resolves.toEqual({
      decision: 'denied',
    });
  });

  it.each(['default', 'not-a-mode'])(
    'routes write-like tools in admitted %s mode through the available permission response route',
    async (permissionMode) => {
      const interactiveHandler = {
        handleToolCall: vi.fn(async () => ({ decision: 'approved' as const })),
        cancelPendingRequest: vi.fn(() => true),
      };
      const handler = createExecutionRunPermissionHandler({
        backendId: 'codex',
        permissionMode,
        interactiveHandler,
      });

      await expect(handler.handleToolCall('tool-default', 'bash', { command: 'echo write' })).resolves.toEqual({
        decision: 'approved',
      });
      expect(interactiveHandler.handleToolCall).toHaveBeenCalledWith(
        'tool-default',
        'bash',
        { command: 'echo write' },
        { permissionMode: 'default' },
      );
      expect(handler.cancelPendingRequest?.('tool-default', 'run cancelled')).toBe(true);
      expect(interactiveHandler.cancelPendingRequest).toHaveBeenCalledWith('tool-default', 'run cancelled');
    },
  );

  it.each(['default', 'not-a-mode'])(
    'fails with a typed interaction-unavailable error when %s mode needs approval but no response route exists',
    async (permissionMode) => {
      const handler = createExecutionRunPermissionHandler({
        backendId: 'codex',
        permissionMode,
      });

      await expect(handler.handleToolCall('tool-unavailable', 'bash', { command: 'echo write' })).rejects.toMatchObject({
        executionRunErrorCode: 'execution_run_interaction_unavailable',
      });
    },
  );

  it('auto-approves read-like ACP tools for read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'opencode',
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('tool-3', 'read', { path: 'README.md' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it('denies unknown, external MCP, and safe-name substring collisions in read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'opencode',
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('tool-unknown', 'mcp__db__drop_table', {})).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('tool-k8s', 'mcp__k8s__apply_manifest', {})).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('tool-substring', 'rethinking_write', {})).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('tool-punctuation', 'r-e-a-d', {})).resolves.toEqual({
      decision: 'denied',
    });
  });

  it('allows only the curated exact git inspection commands in read-only execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'claude',
      permissionMode: 'read_only',
    });

    await expect(handler.handleToolCall('git-status', 'Bash', { command: 'git status' })).resolves.toEqual({
      decision: 'approved_for_session',
    });
    await expect(handler.handleToolCall('git-prefix', 'Bash', { command: 'PATH=/tmp/evil git status' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('git-args', 'Bash', { command: 'git status --porcelain' })).resolves.toEqual({
      decision: 'denied',
    });
    await expect(handler.handleToolCall('git-compound', 'Bash', { command: 'git status && id' })).resolves.toEqual({
      decision: 'denied',
    });
  });

  it('denies all ACP tools for no_tools execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'opencode',
      permissionMode: 'no_tools',
    });

    await expect(handler.handleToolCall('tool-4', 'read', { path: 'README.md' })).resolves.toEqual({
      decision: 'denied',
    });
  });

  it('still auto-approves session_title_set for no_tools execution runs', async () => {
    const handler = createExecutionRunPermissionHandler({
      backendId: 'opencode',
      permissionMode: 'no_tools',
    });

    await expect(handler.handleToolCall('tool-5', 'session_title_set', {})).resolves.toEqual({
      decision: 'approved_for_session',
    });
  });

  it.each(['workspace_write', 'full_access', 'read_only', 'no_tools', 'default'])(
    'denies AskUserQuestion without structured answers in headless %s runs and declines ACP form elicitations',
    async (permissionMode) => {
      const handler = createExecutionRunPermissionHandler({
        backendId: 'agy',
        permissionMode,
      });

      await expect(handler.handleToolCall('ask-1', 'AskUserQuestion', { questions: [] })).resolves.toEqual({
        decision: 'denied',
      });

      const registration = buildAcpFormElicitationRegistration(handler);
      let registeredHandler: ((context: any) => Promise<unknown>) | null = null;
      registration.register(
        {
          onRequest(_method: string, _parser: unknown, fn: (context: any) => Promise<unknown>) {
            registeredHandler = fn;
          },
        } as any,
        () => ({
          sessionId: 'sess-1',
          agentName: 'agy',
          signal: new AbortController().signal,
          turnId: 'turn-1',
        } as any),
      );
      expect(registeredHandler).not.toBeNull();
      const response = await registeredHandler!({
        signal: new AbortController().signal,
        params: {
          sessionId: 'sess-1',
          params: {
            sessionId: 'sess-1',
            mode: 'form',
            message: 'Choose an option',
            toolCallId: 'ask-call-1',
            requestedSchema: {
              type: 'object',
              properties: {
                q1: {
                  type: 'string',
                  title: 'Which color?',
                  oneOf: [
                    { const: '1', title: 'Red' },
                    { const: '2', title: 'Blue' },
                  ],
                },
              },
            },
          },
        },
      });
      expect(response).toEqual({ action: 'decline' });
    },
  );

  it.each(['no_tools', 'read_only', 'read-only', 'plan', 'workspace_write', 'safe-yolo', 'yolo'])(
    'denies interactive-only question/plan tools in %s runs without invoking interactiveHandler',
    async (permissionMode) => {
      const interactiveHandler = {
        handleToolCall: vi.fn(async () => ({ decision: 'approved' as const })),
      };
      const handler = createExecutionRunPermissionHandler({
        backendId: 'agy',
        permissionMode,
        interactiveHandler,
      });

      for (const toolName of ['AskUserQuestion', 'ask_user_question', 'ask_question', 'request_user_input', 'ExitPlanMode', 'exit_plan_mode']) {
        await expect(handler.handleToolCall(`call-${toolName}`, toolName, { questions: [] })).resolves.toEqual({
          decision: 'denied',
        });
      }
      expect(interactiveHandler.handleToolCall).not.toHaveBeenCalled();
    },
  );

  it('delegates ask_question to interactiveHandler as AskUserQuestion only in default mode', async () => {
    const interactiveHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved' as const, answers: { q1: ['yes'] } })),
    };
    const handler = createExecutionRunPermissionHandler({
      backendId: 'agy',
      permissionMode: 'default',
      interactiveHandler,
    });

    await expect(handler.handleToolCall('ask-default', 'ask_question', { questions: [] })).resolves.toEqual({
      decision: 'approved',
      answers: { q1: ['yes'] },
    });
    expect(interactiveHandler.handleToolCall).toHaveBeenCalledWith(
      'ask-default',
      'AskUserQuestion',
      { questions: [] },
      { permissionMode: 'default' },
    );
  });
});
