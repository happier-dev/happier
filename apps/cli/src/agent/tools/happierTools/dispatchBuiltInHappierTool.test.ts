import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ActionsSettingsV1Schema,
  createActionExecutor,
  ExecutionRunStartRequestSchema,
  type ActionExecutorDeps,
} from '@happier-dev/protocol';

import type { AgentBackend, AgentMessage, AgentMessageHandler, SessionId } from '@/agent/core/AgentBackend';
import { ExecutionRunManager } from '@/agent/executionRuns/runtime/ExecutionRunManager';
import { reloadConfiguration } from '@/configuration';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createActionToolExecutorBridge } from './createActionToolExecutorBridge';
import { listBuiltInHappierTools } from './listBuiltInHappierTools';
import { dispatchBuiltInHappierTool } from './dispatchBuiltInHappierTool';
import type { HappierBuiltInToolDispatchResult } from './types';

function ok(result: unknown): HappierBuiltInToolDispatchResult {
  return { ok: true, result };
}

function unsupported(): HappierBuiltInToolDispatchResult {
  return { ok: false, errorCode: 'unsupported', error: 'unsupported' };
}

describe('built-in Happier tools', () => {
  it('lists manual and action-backed tools from the shared catalog', () => {
    const names = listBuiltInHappierTools().map((tool) => tool.name);

    expect(names).toContain('change_title');
    expect(names).toContain('action_spec_search');
    expect(names).toContain('action_spec_get');
    expect(names).toContain('action_options_resolve');
    expect(names).toContain('action_execute');
    expect(names).not.toContain('review_start');
    expect(names).not.toContain('subagents_plan_start');
    expect(names).not.toContain('subagents_delegate_start');
    expect(names).not.toContain('execution_run_start');
  });

  it('dispatches change_title through the injected title updater', async () => {
    const changeTitle = vi.fn(async (_sessionId: string, title: string) => ({ success: true, title }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'change_title',
      args: { title: 'New title' },
      sessionId: 'sess-1',
      deps: {
        changeTitle,
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(changeTitle).toHaveBeenCalledWith('sess-1', 'New title');
    expect(result).toEqual({ ok: true, result: { success: true, title: 'New title' } });
  });

  it('surfaces change_title failures as tool errors', async () => {
    const result = await dispatchBuiltInHappierTool({
      toolName: 'change_title',
      args: { title: 'New title' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: false, error: 'update failed' }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'change_title_failed',
      error: 'update failed',
    });
  });

  it('rejects change_title when the equivalent session.title.set action is disabled', async () => {
    const changeTitle = vi.fn(async () => ({ success: true, title: 'New title' }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'change_title',
      args: { title: 'New title' },
      sessionId: 'sess-1',
      surface: 'cli',
      deps: {
        changeTitle,
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
        isActionEnabled: (id) => id !== 'session.title.set',
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
    expect(changeTitle).not.toHaveBeenCalled();
  });

  it('rejects change_title when session title updates are discoverable-only', async () => {
    const changeTitle = vi.fn(async () => ({ success: true, title: 'New title' }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'change_title',
      args: { title: 'New title' },
      sessionId: 'sess-1',
      surface: 'session_agent',
      actionsSettings: ActionsSettingsV1Schema.parse({
        v: 1,
        actions: {
          'session.title.set': {
            toolExposureModes: { session_agent: 'discoverable_only' },
          },
        },
      }),
      deps: {
        changeTitle,
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'unknown_tool',
      error: 'Unknown built-in Happier tool: change_title',
    });
    expect(changeTitle).not.toHaveBeenCalled();
  });

  it('returns serialized action spec payloads without needing transport deps', async () => {
    const listResult = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_search',
      args: { query: 'review' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(listResult.ok).toBe(true);
    if (!listResult.ok) {
      throw new Error(`expected action_spec_search to succeed: ${listResult.errorCode}`);
    }
    expect(Array.isArray((listResult.result as { actionSpecs?: unknown }).actionSpecs)).toBe(true);
    expect((listResult.result as { actionSpecs: Array<{ id: string }> }).actionSpecs.some((spec) => spec.id === 'session.mode.set')).toBe(false);
    expect((listResult.result as { actionSpecs: Array<{ id: string }> }).actionSpecs.some((spec) => spec.id === 'review.start')).toBe(true);

    const getResult = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_get',
      args: { id: 'review.start' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(getResult).toEqual(expect.objectContaining({
      ok: true,
      result: expect.objectContaining({
        actionSpec: expect.objectContaining({ id: 'review.start' }),
      }),
    }));

    const delegateGetResult = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_get',
      args: { id: 'subagents.delegate.start' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(delegateGetResult).toEqual(expect.objectContaining({
      ok: true,
      result: expect.objectContaining({
        actionSpec: expect.objectContaining({ id: 'subagents.delegate.start' }),
      }),
    }));
  });

  it('resolves action options through the shared options resolver hook', async () => {
    const result = await dispatchBuiltInHappierTool({
      toolName: 'action_options_resolve',
      args: { actionId: 'subagents.plan.start', fieldPath: 'backendTargetKeys' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
        resolveActionOptions: async ({ actionId, fieldPath, optionsSourceId }) => ({
          ok: true,
          result: {
            actionId,
            fieldPath,
            optionsSourceId,
            options: [{ value: 'agent:codex', label: 'Codex' }],
          },
        }),
      },
    });

    expect(result).toEqual({
      ok: true,
      result: {
        actionId: 'subagents.plan.start',
        fieldPath: 'backendTargetKeys',
        optionsSourceId: 'execution.backends.enabled',
        options: [{ value: 'agent:codex', label: 'Codex' }],
      },
    });
  });

  it('rejects action_options_resolve on the CLI surface', async () => {
    const result = await dispatchBuiltInHappierTool({
      toolName: 'action_options_resolve',
      args: { optionsSourceId: 'session.modes.available' },
      sessionId: 'sess-1',
      surface: 'cli',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
        resolveActionOptions: async () => ({
          ok: true,
          result: {
            actionId: null,
            fieldPath: null,
            optionsSourceId: 'session.modes.available',
            options: [{ value: 'plan', label: 'Plan' }],
          },
        }),
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
  });

  it('resolves action options directly from an optionsSourceId', async () => {
    const result = await dispatchBuiltInHappierTool({
      toolName: 'action_options_resolve',
      args: { optionsSourceId: 'session.modes.available' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
        resolveActionOptions: async ({ actionId, fieldPath, optionsSourceId }) => ({
          ok: true,
          result: {
            actionId,
            fieldPath,
            optionsSourceId,
            options: [{ value: 'plan', label: 'Plan' }],
          },
        }),
      },
    });

    expect(result).toEqual({
      ok: true,
      result: {
        actionId: null,
        fieldPath: null,
        optionsSourceId: 'session.modes.available',
        options: [{ value: 'plan', label: 'Plan' }],
      },
    });
  });

  it('rejects disabled action specs through the shared policy hook', async () => {
    const getResult = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_get',
      args: { id: 'review.start' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
        isActionEnabled: (id) => id !== 'review.start',
      },
    });

    expect(getResult).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
  });

  it('includes structured availability details when action_spec_get is disabled by caller policy', async () => {
    const getResult = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_get',
      args: { id: 'review.start' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
        isActionEnabled: (id) => id !== 'review.start',
      },
    });

    expect(getResult).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
      details: {
        actionId: 'review.start',
        surface: 'session_agent',
        reason: 'disabled_by_policy',
      },
    });
  });

  it('includes structured availability details when action_options_resolve targets a disabled action field', async () => {
    const getResult = await dispatchBuiltInHappierTool({
      toolName: 'action_options_resolve',
      args: { actionId: 'subagents.plan.start', fieldPath: 'backendTargetKeys' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
        resolveActionOptions: async () => ({
          ok: true,
          result: {
            actionId: 'subagents.plan.start',
            fieldPath: 'backendTargetKeys',
            optionsSourceId: 'execution.backends.enabled',
            options: [],
          },
        }),
        isActionEnabled: (id) => id !== 'subagents.plan.start',
      },
    });

    expect(getResult).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
      details: {
        actionId: 'subagents.plan.start',
        surface: 'session_agent',
        reason: 'disabled_by_policy',
      },
    });
  });

  it('includes structured availability details when action_execute targets an unsupported surface', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ unreachable: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'action_execute',
      args: { actionId: 'action.spec.search', input: { query: 'review' } },
      sessionId: 'sess-1',
      surface: 'cli',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
      details: {
        actionId: 'action.spec.search',
        surface: 'cli',
        reason: 'unsupported_surface',
      },
    });
    expect(executeActionByToolName).not.toHaveBeenCalled();
  });

  it('does not expose non-MCP action specs through the shared discovery tools', async () => {
    const getResult = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_get',
      args: { id: 'memory.search' },
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(getResult).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
      details: {
        actionId: 'memory.search',
        surface: 'mcp',
        reason: 'unsupported_surface',
      },
    });
  });

  it('rejects discoverable-only action-backed tools as direct session-agent calls', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ unreachable: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'review_start',
      args: { instructions: 'Check this' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'unknown_tool',
      error: 'Unknown built-in Happier tool: review_start',
    });
    expect(executeActionByToolName).not.toHaveBeenCalled();
  });

  it('dispatches direct action-backed tools through the shared action executor hook for external MCP', async () => {
    const executeActionByToolName = vi.fn(
      async (toolName: string, args: unknown, defaultSessionId: string): Promise<HappierBuiltInToolDispatchResult> =>
        ok({ toolName, args, defaultSessionId }),
    );

    const result = await dispatchBuiltInHappierTool({
      toolName: 'review_start',
      args: { instructions: 'Check this' },
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(executeActionByToolName).toHaveBeenCalledWith('review_start', { instructions: 'Check this' }, 'sess-1');
    expect(result).toEqual({
      ok: true,
      result: { toolName: 'review_start', args: { instructions: 'Check this' }, defaultSessionId: 'sess-1' },
    });
  });

  it('rejects disabled action-backed tools before execution', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ unreachable: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'review_start',
      args: { instructions: 'Check this' },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
        isActionEnabled: (id) => id !== 'review.start',
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
    expect(executeActionByToolName).not.toHaveBeenCalled();
  });

  it('rejects action-backed tools when the action is unavailable on the current surface', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ unreachable: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'memory_ensure_up_to_date',
      args: { machineId: 'machine-1', sessionId: 'sess-1' },
      sessionId: 'sess-1',
      surface: 'cli',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
    expect(executeActionByToolName).not.toHaveBeenCalled();
  });

  it('rejects disabled action_execute calls before execution', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ unreachable: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'action_execute',
      args: { actionId: 'review.start', input: { sessionId: 'sess-1' } },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
        isActionEnabled: (id) => id !== 'review.start',
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
    expect(executeActionByToolName).not.toHaveBeenCalled();
  });

  it('rejects action_execute when the action is unavailable on the current surface', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ unreachable: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'action_execute',
      args: { actionId: 'action.spec.search', input: { query: 'review' } },
      sessionId: 'sess-1',
      surface: 'cli',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
    expect(executeActionByToolName).not.toHaveBeenCalled();
  });

  it('dispatches action_execute through the shared action executor hook', async () => {
    const executeActionByToolName = vi.fn(
      async (toolName: string, args: unknown, defaultSessionId: string): Promise<HappierBuiltInToolDispatchResult> =>
        ok({ toolName, args, defaultSessionId }),
    );

    const result = await dispatchBuiltInHappierTool({
      toolName: 'action_execute',
      args: { actionId: 'review.start', input: { sessionId: 'sess-1', instructions: 'Check this', engineIds: ['claude'] } },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(executeActionByToolName).toHaveBeenCalledWith(
      'action_execute',
      { actionId: 'review.start', input: { sessionId: 'sess-1', instructions: 'Check this', engineIds: ['claude'] } },
      'sess-1',
    );
    expect(result).toEqual({
      ok: true,
      result: {
        toolName: 'action_execute',
        args: { actionId: 'review.start', input: { sessionId: 'sess-1', instructions: 'Check this', engineIds: ['claude'] } },
        defaultSessionId: 'sess-1',
      },
    });
  });

  it('dispatches execution_run_start with a backendTarget and defaults', async () => {
    const startExecutionRun = vi.fn(async (_sessionId: string, request: unknown) => ok(request));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'execution_run_start',
      args: {
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Review.',
      },
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun,
        executeActionByToolName: async () => unsupported(),
      },
    });

    expect(startExecutionRun).toHaveBeenCalledWith('sess-1', {
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
    });
    expect(result).toEqual({
      ok: true,
      result: {
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Review.',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
    });
  });

  it('routes delegate execution_run_start through the shared action tool executor', async () => {
    const startExecutionRun = vi.fn(async (_sessionId: string, request: unknown) => ok(request));
    const executeActionByToolName = vi.fn(
      async (toolName: string, args: unknown, defaultSessionId: string): Promise<HappierBuiltInToolDispatchResult> =>
        ok({ toolName, args, defaultSessionId }),
    );

    const result = await dispatchBuiltInHappierTool({
      toolName: 'execution_run_start',
      args: {
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Delegate.',
      },
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun,
        executeActionByToolName,
      },
    });

    expect(executeActionByToolName).toHaveBeenCalledWith('action_execute', {
      actionId: 'subagents.delegate.start',
      input: expect.objectContaining({
        sessionId: 'sess-1',
        instructions: 'Delegate.',
        backendTargetKeys: ['agent:claude'],
      }),
    }, 'sess-1');
    expect(startExecutionRun).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      result: expect.objectContaining({ toolName: 'action_execute' }),
    });
  });

  it('routes voice_agent execution_run_start through the shared action tool executor', async () => {
    const startExecutionRun = vi.fn(async (_sessionId: string, request: unknown) => ok(request));
    const executeActionByToolName = vi.fn(
      async (toolName: string, args: unknown, defaultSessionId: string): Promise<HappierBuiltInToolDispatchResult> =>
        ok({ toolName, args, defaultSessionId }),
    );

    const result = await dispatchBuiltInHappierTool({
      toolName: 'execution_run_start',
      args: {
        intent: 'voice_agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Start voice agent.',
      },
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun,
        executeActionByToolName,
      },
    });

    expect(executeActionByToolName).toHaveBeenCalledWith('action_execute', {
      actionId: 'voice_agent.start',
      input: expect.objectContaining({
        sessionId: 'sess-1',
        instructions: 'Start voice agent.',
        backendTargetKeys: ['agent:claude'],
      }),
    }, 'sess-1');
    expect(startExecutionRun).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      result: expect.objectContaining({ toolName: 'action_execute' }),
    });
  });

  it('routes plan execution_run_start through the shared action tool executor', async () => {
    const startExecutionRun = vi.fn(async (_sessionId: string, request: unknown) => ok(request));
    const executeActionByToolName = vi.fn(
      async (toolName: string, args: unknown, defaultSessionId: string): Promise<HappierBuiltInToolDispatchResult> =>
        ok({ toolName, args, defaultSessionId }),
    );

    const result = await dispatchBuiltInHappierTool({
      toolName: 'execution_run_start',
      args: {
        intent: 'plan',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'Plan.',
      },
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun,
        executeActionByToolName,
      },
    });

    expect(executeActionByToolName).toHaveBeenCalledWith('action_execute', {
      actionId: 'subagents.plan.start',
      input: expect.objectContaining({
        sessionId: 'sess-1',
        instructions: 'Plan.',
        backendTargetKeys: ['agent:codex'],
      }),
    }, 'sess-1');
    expect(startExecutionRun).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      result: expect.objectContaining({ toolName: 'action_execute' }),
    });
  });

  it('rejects execution_run_start when the equivalent action is disabled by policy', async () => {
    const startExecutionRun = vi.fn(async () => ok({ unreachable: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'execution_run_start',
      args: {
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Review this task.',
      },
      sessionId: 'sess-1',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun,
        executeActionByToolName: async () => unsupported(),
        isActionEnabled: (id) => id !== 'review.start',
      },
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'action_disabled',
      error: 'Action is disabled',
    });
    expect(startExecutionRun).not.toHaveBeenCalled();
  });

  it('delivers or suppresses parent completion notifications end-to-end across built-in tool and action start paths for true, false, and omitted', async () => {
    await withTempDir('happier-notify-parent-e2e-', async (root) => {
      vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'happier-home'));
      reloadConfiguration();
      try {
        const createCompletingBackend = (): AgentBackend => {
          let handler: AgentMessageHandler | null = null;
          return {
            async startSession(): Promise<{ sessionId: SessionId }> {
              return { sessionId: 'child-session-1' as SessionId };
            },
            async sendPrompt(): Promise<void> {
              handler?.({
                type: 'model-output',
                fullText: JSON.stringify({ summary: 'done', findings: [], deliverables: [], sections: [] }),
              } as AgentMessage);
            },
            async cancel(): Promise<void> {},
            onMessage(next: AgentMessageHandler): void {
              handler = next;
            },
            async dispose(): Promise<void> {},
            async waitForResponseComplete(): Promise<void> {},
          };
        };

        const createActionDeps = (
          manager: ExecutionRunManager,
          accountDefault: boolean,
        ): ActionExecutorDeps => ({
          executionRunStart: async (sessionId, request) => {
            const parsed = ExecutionRunStartRequestSchema.parse(request);
            return await manager.start({
              sessionId,
              ...parsed,
              accountSettings: { executionRunsNotifyParentOnCompletionDefault: accountDefault },
            });
          },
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
        });

        const scenarios = [
          { notifyParentOnCompletion: true, accountDefault: false, expectNotification: true },
          { notifyParentOnCompletion: false, accountDefault: true, expectNotification: false },
          { notifyParentOnCompletion: undefined, accountDefault: true, expectNotification: true },
          { notifyParentOnCompletion: undefined, accountDefault: false, expectNotification: false },
        ] as const;

        type StartCase = Readonly<{
          name: string;
          start: (ctx: Readonly<{
            manager: ExecutionRunManager;
            executor: ReturnType<typeof createActionExecutor>;
            bridge: ReturnType<typeof createActionToolExecutorBridge>;
            accountDefault: boolean;
            notifyParentOnCompletion: boolean | undefined;
          }>) => Promise<string>;
          checkIntentInputNoLeak?: boolean;
        }>;

        const cases: ReadonlyArray<StartCase> = [
          {
            name: 'execution_run_start (action-backed delegate)',
            start: async ({ bridge, notifyParentOnCompletion }) => {
              const res = await dispatchBuiltInHappierTool({
                toolName: 'execution_run_start',
                args: {
                  intent: 'delegate',
                  backendTarget: { kind: 'builtInAgent', agentId: 'cursor' },
                  instructions: 'Delegate task.',
                  ...(notifyParentOnCompletion === undefined ? {} : { notifyParentOnCompletion }),
                },
                sessionId: 'sess-1',
                surface: 'mcp',
                deps: {
                  changeTitle: async () => ({ success: true }),
                  startExecutionRun: async () => unsupported(),
                  executeActionByToolName: bridge.executeActionByToolName,
                },
              });
              expect(res.ok).toBe(true);
              if (!res.ok) throw new Error(res.error);
              const first = (res.result as { results?: Array<{ runId?: string; result?: { runId?: string } }> }).results?.[0];
              const runId = first?.result?.runId ?? first?.runId;
              if (!runId) throw new Error(`Missing runId in action-backed result: ${JSON.stringify(res.result)}`);
              return runId;
            },
          },
          {
            name: 'execution_run_start (fallback review)',
            start: async ({ manager, accountDefault, notifyParentOnCompletion }) => {
              const res = await dispatchBuiltInHappierTool({
                toolName: 'execution_run_start',
                args: {
                  intent: 'review',
                  backendTarget: { kind: 'builtInAgent', agentId: 'cursor' },
                  instructions: 'Review task.',
                  ...(notifyParentOnCompletion === undefined ? {} : { notifyParentOnCompletion }),
                },
                sessionId: 'sess-1',
                surface: 'mcp',
                deps: {
                  changeTitle: async () => ({ success: true }),
                  startExecutionRun: async (sessionId, request) => {
                    const parsed = ExecutionRunStartRequestSchema.parse(request);
                    return ok(await manager.start({
                      sessionId,
                      ...parsed,
                      accountSettings: { executionRunsNotifyParentOnCompletionDefault: accountDefault },
                    }));
                  },
                  executeActionByToolName: async () => unsupported(),
                },
              });
              expect(res.ok).toBe(true);
              if (!res.ok) throw new Error(res.error);
              return (res.result as { runId: string }).runId;
            },
          },
          {
            name: 'review.start',
            checkIntentInputNoLeak: true,
            start: async ({ executor, notifyParentOnCompletion }) => {
              const res = await executor.execute(
                'review.start',
                {
                  sessionId: 'sess-1',
                  engineIds: ['codex'],
                  instructions: 'Review this.',
                  ...(notifyParentOnCompletion === undefined ? {} : { notifyParentOnCompletion }),
                },
                { defaultSessionId: 'sess-1' },
              );
              expect(res.ok).toBe(true);
              if (!res.ok) throw new Error(res.error);
              const first = (res.result as { results?: Array<{ runId?: string; result?: { runId?: string } }> }).results?.[0];
              const runId = first?.result?.runId ?? first?.runId;
              if (!runId) throw new Error(`Missing runId in action-backed result: ${JSON.stringify(res.result)}`);
              return runId;
            },
          },
          ...(['subagents.delegate.start', 'subagents.plan.start', 'voice_agent.start'] as const).map((actionId): StartCase => ({
            name: actionId,
            checkIntentInputNoLeak: true,
            start: async ({ executor, notifyParentOnCompletion }) => {
              const res = await executor.execute(
                actionId,
                {
                  sessionId: 'sess-1',
                  backendTargetKeys: ['agent:codex'],
                  instructions: `Run ${actionId}.`,
                  ...(actionId === 'voice_agent.start' ? { runClass: 'bounded', ioMode: 'request_response' } : {}),
                  ...(notifyParentOnCompletion === undefined ? {} : { notifyParentOnCompletion }),
                },
                { defaultSessionId: 'sess-1' },
              );
              expect(res.ok).toBe(true);
              if (!res.ok) throw new Error(res.error);
              const first = (res.result as { results?: Array<{ runId?: string; result?: { runId?: string } }> }).results?.[0];
              const runId = first?.result?.runId ?? first?.runId;
              if (!runId) throw new Error(`Missing runId in action-backed result: ${JSON.stringify(res.result)}`);
              return runId;
            },
          })),
          {
            name: 'execution.run.start',
            start: async ({ executor, notifyParentOnCompletion }) => {
              const res = await executor.execute(
                'execution.run.start',
                {
                  sessionId: 'sess-1',
                  intent: 'delegate',
                  backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                  instructions: 'Run direct.',
                  permissionMode: 'workspace_write',
                  retentionPolicy: 'ephemeral',
                  runClass: 'bounded',
                  ioMode: 'request_response',
                  ...(notifyParentOnCompletion === undefined ? {} : { notifyParentOnCompletion }),
                },
                { defaultSessionId: 'sess-1' },
              );
              expect(res.ok).toBe(true);
              if (!res.ok) throw new Error(res.error);
              return (res.result as { runId: string }).runId;
            },
          },
        ];

        for (const startCase of cases) {
          for (const scenario of scenarios) {
            const parentInputs: Array<{ text: string; meta?: Record<string, unknown> }> = [];
            const manager = new ExecutionRunManager({
              parentProvider: 'claude',
              cwd: root,
              createBackend: createCompletingBackend,
              sendAcp: () => {},
              getNowMs: () => 1_700_000_000_000,
              enqueueParentSessionInput: async (input) => {
                parentInputs.push(input);
              },
            });
            try {
              const executor = createActionExecutor(createActionDeps(manager, scenario.accountDefault));
              const bridge = createActionToolExecutorBridge({ executor, surface: 'mcp' });
              const runId = await startCase.start({
                manager,
                executor,
                bridge,
                accountDefault: scenario.accountDefault,
                notifyParentOnCompletion: scenario.notifyParentOnCompletion,
              });
              expect(typeof runId, `${startCase.name} must return a runId`).toBe('string');
              await manager.waitForTerminal(runId);

              const runRecord = manager.get(runId);
              expect(runRecord?.status, `${startCase.name} (${JSON.stringify(scenario)})`).toBe('succeeded');
              if (startCase.checkIntentInputNoLeak && runRecord?.intentInput && typeof runRecord.intentInput === 'object') {
                expect(
                  Object.prototype.hasOwnProperty.call(runRecord.intentInput, 'notifyParentOnCompletion'),
                  `${startCase.name} intentInput must not leak notifyParentOnCompletion`,
                ).toBe(false);
              }

              if (scenario.expectNotification) {
                expect(parentInputs, `${startCase.name} (${JSON.stringify(scenario)})`).toHaveLength(1);
                expect(parentInputs[0]?.text).toContain(runId);
                expect((parentInputs[0]?.meta as { happierStructuredInputV1?: unknown })?.happierStructuredInputV1).toMatchObject({
                  v: 1,
                  executionRunCompletion: {
                    v: 1,
                    runId,
                    status: 'succeeded',
                  },
                });
              } else {
                expect(parentInputs, `${startCase.name} (${JSON.stringify(scenario)})`).toHaveLength(0);
              }
            } finally {
              await manager.dispose();
            }
          }
        }
      } finally {
        vi.unstubAllEnvs();
        reloadConfiguration();
      }
    });
  }, 20_000);

  it('dispatches action-backed tools that are direct on the external MCP surface', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ ok: true }));

    const result = await dispatchBuiltInHappierTool({
      toolName: 'session_list',
      args: { limit: 10 },
      sessionId: 'sess-1',
      surface: 'mcp',
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(result).toEqual(ok({ ok: true }));
    expect(executeActionByToolName).toHaveBeenCalledWith(
      'session_list',
      { limit: 10 },
      'sess-1',
    );
  });

  it('passes approval origin metadata to direct action-backed tool execution', async () => {
    const executeActionByToolName = vi.fn(async () => ok({ ok: true }));
    const approvalOrigin = {
      kind: 'transcript_tool_call' as const,
      sessionId: 'sess-1',
      toolCallId: 'tool-1',
      toolName: 'session_list',
      toolInput: { limit: 10 },
    };

    const result = await dispatchBuiltInHappierTool({
      toolName: 'session_list',
      args: { limit: 10 },
      sessionId: 'sess-1',
      surface: 'mcp',
      approvalOrigin,
      deps: {
        changeTitle: async () => ({ success: true }),
        startExecutionRun: async () => unsupported(),
        executeActionByToolName,
      },
    });

    expect(result).toEqual(ok({ ok: true }));
    expect(executeActionByToolName).toHaveBeenCalledWith(
      'session_list',
      { limit: 10 },
      'sess-1',
      { approvalOrigin },
    );
  });
});
