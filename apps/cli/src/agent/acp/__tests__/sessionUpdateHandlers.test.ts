import { describe, expect, it, vi } from 'vitest';

import type { AgentMessage } from '@/agent/core';
import { normalizeToolCallV2 } from '@/agent/tools/normalization';

import type { HandlerContext, SessionUpdate } from '../sessionUpdateHandlers';
import { handleToolCall, handleToolCallUpdate, markToolCallRunningAfterPermission } from '../sessionUpdateHandlers';
import { DefaultTransport, defaultTransport } from '../../transport';
import { CodexAcpTransport } from '@/backends/codex/acp/transport';
import { GeminiTransport } from '@/backends/gemini/acp/transport';
import { KimiTransport } from '@/backends/kimi/acp/transport';
import { AgyTransport } from '@/backends/agy/acp/transport';
import { createGrokTransport, GROK_TOOL_CONTENT_CHAR_LIMIT } from '@/backends/grok/acp/transport';
import { GooseTransport } from '@/backends/goose/acp/transport';
import { createAcpToolCallLifecycle } from '../updates/toolCalls/createAcpToolCallLifecycle';

function createCtx(opts?: { transport?: HandlerContext['transport'] }): HandlerContext & { emitted: any[] } {
  const emitted: any[] = [];
  const transport = opts?.transport ?? defaultTransport;
  let ctx: HandlerContext & { emitted: any[] };
  const toolCalls = createAcpToolCallLifecycle({
    transport,
    emit: (msg) => emitted.push(msg),
    getToolNameContext: () => ({
      recentPromptHadChangeTitle: ctx.recentPromptHadChangeTitle === true,
      toolCallCountSincePrompt: ctx.toolCallCountSincePrompt,
    }),
  });
  ctx = {
    transport,
    toolCalls,
    idleTimeout: null,
    recentPromptHadChangeTitle: false,
    toolCallCountSincePrompt: 0,
    emit: (msg) => emitted.push(msg),
    emitIdleStatus: () => emitted.push({ type: 'status', status: 'idle' }),
    clearIdleTimeout: () => {},
    setIdleTimeout: () => {},
    emitted,
  };
  return ctx;
}

describe('sessionUpdateHandlers tool call tracking', () => {
  it.each(['meta', '_meta'])('keeps large Grok terminal deltas from %s through a metadata-free completion', (key) => {
    const ctx = createCtx({ transport: createGrokTransport() });
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'grok-terminal', kind: 'execute' };
    const data = '>' + 'x'.repeat(GROK_TOOL_CONTENT_CHAR_LIMIT);
    handleToolCallUpdate({ ...update, status: 'in_progress', [key]: { terminal_output: { data } } }, ctx);
    handleToolCallUpdate({ ...update, status: 'completed' }, ctx);

    const results = ctx.emitted.filter((message) => message.type === 'tool-result');
    expect(results).toMatchObject([{ result: { stdoutChunk: data } }, { result: { stdout: data } }]);
  });

  it('lets the provider transport suppress an update before the canonical lifecycle observes it', () => {
    class SuppressingTransport extends DefaultTransport {
      override shouldProcessToolUpdate(): boolean {
        return false;
      }
    }
    const ctx = createCtx({ transport: new SuppressingTransport('suppressing') });

    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_suppressed',
        status: 'in_progress',
        kind: 'execute',
      },
      ctx,
    );

    expect(ctx.toolCalls.get('call_suppressed')).toBeNull();
    expect(ctx.emitted).toEqual([]);
  });

  it('does not treat update.title as the tool name', () => {
    const ctx = createCtx();

    const update: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_test_1',
      status: 'in_progress',
      kind: 'execute',
      title: 'Run echo hello',
      content: { command: ['/bin/zsh', '-lc', 'echo hello'] },
    };

    handleToolCall(update, ctx);

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call');
    expect(toolCall).toBeTruthy();
    expect(toolCall.toolName).toBe('execute');
    expect(toolCall.args?._acp?.title).toBe('Run echo hello');
  });

  it('passes recent prompt context into tool name resolution for opaque tool calls', () => {
    class ContextAwareTransport extends DefaultTransport {
      override determineToolName(
        toolName: string,
        _toolCallId: string,
        _input: Record<string, unknown>,
        context: { recentPromptHadChangeTitle: boolean; toolCallCountSincePrompt: number },
      ): string {
        if (
          toolName === 'unknown' &&
          context.recentPromptHadChangeTitle &&
          context.toolCallCountSincePrompt === 0
        ) {
          return 'change_title';
        }
        return toolName;
      }
    }

    const ctx = createCtx({ transport: new ContextAwareTransport('ctx-aware') });
    ctx.recentPromptHadChangeTitle = true;

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_context_1',
        status: 'in_progress',
      },
      ctx,
    );

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call' && m.callId === 'call_context_1');
    expect(toolCall).toBeTruthy();
    expect(toolCall.toolName).toBe('change_title');
  });

  it('carries the provider auto-review decision on the tool call across later updates', () => {
    const ctx = createCtx({ transport: new AgyTransport() });
    const autoReview = { decision: 'escalated', mode: 'accept-edits', trigger: { type: 'default_fallback' } };

    handleToolCall({ sessionUpdate: 'tool_call', toolCallId: 'call_cmd', status: 'in_progress', kind: 'execute', rawInput: { CommandLine: 'echo ok' } }, ctx);
    handleToolCallUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'call_cmd', status: 'pending', _meta: { antigravity: { autoReview } } }, ctx);
    handleToolCallUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'call_cmd', status: 'in_progress' }, ctx);

    const calls = ctx.emitted.filter((message) => message.type === 'tool-call' && message.callId === 'call_cmd');
    const latest = calls[calls.length - 1];
    expect(latest.args._acp.autoReview).toEqual({ decision: 'escalated', mode: 'accept-edits', trigger: 'default_fallback' });
    const normalized = normalizeToolCallV2({ protocol: 'acp', provider: 'agy', toolName: latest.toolName, rawInput: latest.args });
    expect(normalized.input).toMatchObject({ _acp: { autoReview: { decision: 'escalated' } } });
  });

  // goose 1.63.0 sends no ACP `kind` on `tool_call`; its exact tool identity is `_meta.goose.toolCall`.
  it.each([
    [{ toolName: 'shell', extensionName: 'developer' }, 'shell · echo ok', { command: 'echo ok' }, 'shell', 'Bash'],
    [{ toolName: 'edit', extensionName: 'developer' }, 'edit · /src/main.rs', { path: '/src/main.rs', before: 'a', after: 'b' }, 'edit', 'Edit'],
    [{ toolName: 'happier__change_title', extensionName: 'happier' }, 'happier: change title', { title: 'T' }, 'mcp__happier__change_title', 'change_title'],
    [{ toolName: 'lookup', extensionName: 'docs_server' }, 'docs server: lookup', { query: 'q' }, 'mcp__docs_server__lookup', 'mcp__docs_server__lookup'],
  ] as const)('names a goose tool call from the identity goose reports (%j)', (toolCall, title, rawInput, toolName, canonicalToolName) => {
    const ctx = createCtx({ transport: new GooseTransport() });

    handleToolCall({ sessionUpdate: 'tool_call', toolCallId: 'call_goose', status: 'pending', title, rawInput, _meta: { goose: { toolCall } } }, ctx);
    // Later updates omit the identity; the call keeps its name.
    handleToolCallUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'call_goose', status: 'in_progress' }, ctx);

    const calls = ctx.emitted.filter((message) => message.type === 'tool-call' && message.callId === 'call_goose');
    expect(calls.map((call) => call.toolName)).toEqual(calls.map(() => toolName));
    const normalized = normalizeToolCallV2({ protocol: 'acp', provider: 'goose', toolName, rawInput: calls[calls.length - 1].args });
    expect(normalized.canonicalToolName).toBe(canonicalToolName);
  });

  it('keeps the generic tool identity for a goose call that reports no identity', () => {
    const ctx = createCtx({ transport: new GooseTransport() });
    handleToolCall({ sessionUpdate: 'tool_call', toolCallId: 'call_plain', status: 'in_progress', kind: 'execute', rawInput: { command: 'ls' } }, ctx);
    expect(ctx.emitted.find((message) => message.type === 'tool-call')?.toolName).toBe('execute');
  });

  it('attaches minimal _acp metadata and default locations for tool calls that omit input', () => {
    const ctx = createCtx();

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_minimal',
        status: 'in_progress',
        kind: 'execute',
      },
      ctx,
    );

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call' && m.callId === 'call_minimal');
    expect(toolCall).toBeTruthy();
    expect(toolCall.toolName).toBe('execute');
    expect(toolCall.args).toMatchObject({
      locations: [],
      _acp: { kind: 'execute' },
    });
  });

  it.each([undefined, null, ''])(
    'does not promote a user-owned deferred wrapper title when the ACP title is %s',
    (title) => {
      const ctx = createCtx();
      const rawInput = {
        toolName: 'Bash',
        params: { command: 'echo user-owned-data' },
        _acp: { title: 'DeferExecuteTool' },
      };

      handleToolCall({
        sessionUpdate: 'tool_call',
        toolCallId: 'call_user_owned_title',
        status: 'completed',
        kind: 'other',
        title,
        rawInput,
      }, ctx);

      const toolCall: AgentMessage | undefined = ctx.emitted.find((message) => message.type === 'tool-call');
      if (toolCall?.type !== 'tool-call') throw new Error('expected tool-call');
      const normalized = normalizeToolCallV2({
        protocol: 'acp',
        provider: 'codebuddy',
        toolName: toolCall.toolName,
        rawInput: toolCall.args,
      });

      expect(normalized.canonicalToolName).toBe('other');
      expect(normalized.input).toMatchObject({
        toolName: 'Bash',
        params: rawInput.params,
        _acp: { kind: 'other', rawInput },
      });
    },
  );

  it('includes _acp metadata on successful tool results even when output is a primitive', () => {
    const ctx = createCtx();

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_primitive_output',
        status: 'in_progress',
        kind: 'execute',
      },
      ctx,
    );

    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_primitive_output',
        status: 'completed',
        kind: 'execute',
        content: 'TRACE_OK\n',
        meta: {},
      },
      ctx,
    );

    const toolResult = ctx.emitted.find(
      (m) => m.type === 'tool-result' && m.callId === 'call_primitive_output',
    );
    expect(toolResult).toBeTruthy();
    expect(toolResult.toolName).toBe('execute');
    expect(toolResult.result).toMatchObject({
      _acp: { kind: 'execute' },
    });
  });

	  it('does not start an execution timeout while a tool call is waiting for permission (even if in_progress updates arrive), but arms after permission approval', () => {
	    vi.useFakeTimers();
	    const ctx = createCtx();

	    const pendingUpdate: SessionUpdate = {
	      sessionUpdate: 'tool_call',
      toolCallId: 'call_test_pending',
      status: 'pending',
      kind: 'read',
      title: 'Read /etc/hosts',
      content: { filePath: '/etc/hosts' },
    };

	    handleToolCall(pendingUpdate, ctx);
	    ctx.toolCalls.markWaitingForPermission('call_test_pending');
	    expect(ctx.toolCalls.get('call_test_pending')?.snapshot.status).toBe('pending');

	    const inProgressUpdate: SessionUpdate = {
	      sessionUpdate: 'tool_call_update',
	      toolCallId: 'call_test_pending',
	      status: 'in_progress',
      kind: 'read',
      title: 'Read /etc/hosts',
      content: { filePath: '/etc/hosts' },
	      meta: {},
	    };

	    handleToolCallUpdate(inProgressUpdate, ctx);
	    expect(ctx.toolCalls.get('call_test_pending')?.snapshot.status).toBe('pending');

	    markToolCallRunningAfterPermission('call_test_pending', ctx);
	    expect(ctx.toolCalls.get('call_test_pending')?.snapshot.status).toBe('in_progress');

	    vi.useRealTimers();
	  });

	  it('keeps tool calls waiting for permission until permission approval even if an in_progress update arrives', () => {
	    vi.useFakeTimers();
	    class ShortTimeoutTransport extends DefaultTransport {
	      getToolCallTimeout(): number {
	        return 10;
      }
    }

    const ctx = createCtx({
      transport: new ShortTimeoutTransport(defaultTransport.agentName),
    });
    ctx.toolCalls.observe({ toolCallId: 'call_waiting_1', kind: 'edit', status: 'pending' });
    ctx.toolCalls.markWaitingForPermission('call_waiting_1');

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_waiting_1',
        kind: 'edit',
        title: 'Edit file',
        content: { filePath: '/tmp/a.txt', oldText: 'a', newText: 'b' },
      },
      ctx,
    );

    expect(ctx.toolCalls.get('call_waiting_1')?.snapshot.status).toBe('pending');

    vi.advanceTimersByTime(11);
    const timedOut = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_waiting_1' && m.result?.status === 'timeout',
    );
    expect(timedOut).toHaveLength(0);

	    handleToolCallUpdate(
	      {
	        sessionUpdate: 'tool_call_update',
	        toolCallId: 'call_waiting_1',
	        status: 'in_progress',
	        kind: 'edit',
	        title: 'Edit file',
	        content: { filePath: '/tmp/a.txt', oldText: 'a', newText: 'b' },
	        meta: {},
	      },
	      ctx,
	    );

	    expect(ctx.toolCalls.get('call_waiting_1')?.snapshot.status).toBe('pending');

	    markToolCallRunningAfterPermission('call_waiting_1', ctx);
	    expect(ctx.toolCalls.get('call_waiting_1')?.snapshot.status).toBe('in_progress');

	    vi.useRealTimers();
	  });

  it('infers tool kind/name for terminal tool_call_update events when kind/start are missing (Gemini)', () => {
    vi.useFakeTimers();
    const ctx = createCtx({ transport: new GeminiTransport() });

    const failedUpdate: SessionUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'read_file-1',
      status: 'failed',
      title: 'Read /etc/hosts',
      locations: [{ path: '/etc/hosts' }],
      content: { filePath: '/etc/hosts' },
      meta: {},
    };

    handleToolCallUpdate(failedUpdate, ctx);

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call' && m.callId === 'read_file-1');
    expect(toolCall).toBeTruthy();
    expect(toolCall.toolName).toBe('read');

    const toolResult = ctx.emitted.find((m) => m.type === 'tool-result' && m.callId === 'read_file-1');
    expect(toolResult).toBeTruthy();
    expect(toolResult.toolName).toBe('read');
    expect(toolResult.isError).toBe(true);
    expect(toolResult.result?._acp?.kind).toBe('read');

    expect(ctx.toolCalls.activeSize).toBe(0);
    vi.useRealTimers();
  });

  it('emits a terminal tool-result error when an in-progress tool call times out', () => {
    vi.useFakeTimers();
    class ShortTimeoutTransport extends DefaultTransport {
      getToolCallTimeout(): number {
        return 10;
      }
    }
    const ctx = createCtx({
      transport: new ShortTimeoutTransport(defaultTransport.agentName),
    });

    const update: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_timeout_1',
      status: 'in_progress',
      kind: 'write',
      title: 'Write file',
      content: { filePath: '/tmp/a.txt', content: 'hi' },
    };

    handleToolCall(update, ctx);

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call' && m.callId === 'call_timeout_1');
    expect(toolCall).toBeTruthy();
    expect(toolCall.toolName).toBe('write');

    vi.advanceTimersByTime(11);

    const toolResult = ctx.emitted.find((m) => m.type === 'tool-result' && m.callId === 'call_timeout_1');
    expect(toolResult).toBeTruthy();
    expect(toolResult.toolName).toBe('write');
    expect(toolResult.isError).toBe(true);
    expect(toolResult.result).toMatchObject({ status: 'timeout' });

    vi.useRealTimers();
  });

  it('does not arm a synthetic timeout when the transport disables tool-call timeouts', () => {
    vi.useFakeTimers();
    class NoTimeoutTransport extends DefaultTransport {
      override getToolCallTimeout(): number | null {
        return null;
      }
    }
    const ctx = createCtx({
      transport: new NoTimeoutTransport(defaultTransport.agentName),
    });

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_no_timeout_1',
        status: 'in_progress',
        kind: 'execute',
        title: 'Run long command',
        content: { command: ['/bin/zsh', '-lc', 'sleep 600'] },
      },
      ctx,
    );

    vi.advanceTimersByTime(10 * 60 * 1000);

    const toolResult = ctx.emitted.find((m) => m.type === 'tool-result' && m.callId === 'call_no_timeout_1');
    expect(toolResult).toBeUndefined();
    expect(ctx.toolCalls.get('call_no_timeout_1')).not.toBeNull();

    vi.useRealTimers();
  });

  it('does not emit duplicate tool results if a terminal tool_call_update arrives after a timeout', () => {
    vi.useFakeTimers();
    class ShortTimeoutTransport extends DefaultTransport {
      getToolCallTimeout(): number {
        return 10;
      }
    }
    const ctx = createCtx({
      transport: new ShortTimeoutTransport(defaultTransport.agentName),
    });

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_timeout_2',
        status: 'in_progress',
        kind: 'read',
        title: 'Read /etc/hosts',
        content: { filePath: '/etc/hosts' },
      },
      ctx,
    );

    vi.advanceTimersByTime(11);

    const toolResultsAfterTimeout = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_timeout_2',
    );
    expect(toolResultsAfterTimeout).toHaveLength(1);
    expect(toolResultsAfterTimeout[0].isError).toBe(true);

    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_timeout_2',
        status: 'completed',
        kind: 'read',
        title: 'Read /etc/hosts',
        content: { ok: true },
        meta: {},
      },
      ctx,
    );

    const toolResultsAfterLateTerminal = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_timeout_2',
    );
    expect(toolResultsAfterLateTerminal).toHaveLength(1);

    vi.useRealTimers();
  });

  it('resets tool-call timeout on subsequent in_progress updates (inactivity watchdog)', () => {
    vi.useFakeTimers();
    class ShortTimeoutTransport extends DefaultTransport {
      getToolCallTimeout(): number {
        return 10;
      }
    }
    const ctx = createCtx({
      transport: new ShortTimeoutTransport(defaultTransport.agentName),
    });

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_timeout_bump_1',
        status: 'in_progress',
        kind: 'write',
        title: 'Write file',
        content: { filePath: '/tmp/a.txt', content: 'hi' },
      },
      ctx,
    );

    vi.advanceTimersByTime(6);

    // Provider emits another in_progress update while the tool is still running.
    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_timeout_bump_1',
        status: 'in_progress',
        kind: 'write',
        title: 'Write file',
        content: { filePath: '/tmp/a.txt', content: 'hi' },
        meta: {},
      },
      ctx,
    );

    // If we treat the timeout as "inactivity since last update", we should not have timed out yet.
    vi.advanceTimersByTime(6);
    const toolResultsBeforeInactivity = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_timeout_bump_1',
    );
    expect(toolResultsBeforeInactivity).toHaveLength(0);

    // Now exceed inactivity budget after the last in_progress update.
    vi.advanceTimersByTime(5);
    const toolResultsAfterInactivity = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_timeout_bump_1',
    );
    expect(toolResultsAfterInactivity).toHaveLength(1);
    expect(toolResultsAfterInactivity[0].isError).toBe(true);
    expect(toolResultsAfterInactivity[0].result).toMatchObject({ status: 'timeout' });

    vi.useRealTimers();
  });

  it('treats status-less tool_call_update events as in_progress for active tool calls (Codex)', () => {
    vi.useFakeTimers();
    class ShortTimeoutTransport extends DefaultTransport {
      getToolCallTimeout(): number {
        return 10;
      }
    }
    const ctx = createCtx({
      transport: new ShortTimeoutTransport(defaultTransport.agentName),
    });

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_timeout_bump_2',
        status: 'in_progress',
        kind: 'execute',
        title: 'Run long command',
        content: { command: ['/bin/zsh', '-lc', 'sleep 30'] },
      },
      ctx,
    );

    vi.advanceTimersByTime(6);

    // Codex ACP can emit tool_call_update events without an explicit status while a tool is running.
    // We should treat these as liveness and bump the inactivity watchdog.
    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_timeout_bump_2',
        kind: 'execute',
        title: 'Run long command',
        content: { command: ['/bin/zsh', '-lc', 'sleep 30'] },
        meta: {},
      },
      ctx,
    );

    // No timeout yet: we bumped liveness at ~t=6ms.
    vi.advanceTimersByTime(6);
    const toolResultsBeforeInactivity = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_timeout_bump_2',
    );
    expect(toolResultsBeforeInactivity).toHaveLength(0);

    // Now exceed inactivity budget after the last status-less update.
    vi.advanceTimersByTime(5);
    const toolResultsAfterInactivity = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_timeout_bump_2',
    );
    expect(toolResultsAfterInactivity).toHaveLength(1);
    expect(toolResultsAfterInactivity[0].isError).toBe(true);
    expect(toolResultsAfterInactivity[0].result).toMatchObject({ status: 'timeout' });

    vi.useRealTimers();
  });

  it('does not arm execution timeouts while a tool call is waiting_for_permission (even if provider emits in_progress)', () => {
    vi.useFakeTimers();
    class ShortTimeoutTransport extends DefaultTransport {
      getToolCallTimeout(): number {
        return 10;
      }
    }
    const ctx = createCtx({
      transport: new ShortTimeoutTransport(defaultTransport.agentName),
    });

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_perm_wait_1',
        status: 'pending',
        kind: 'execute',
        title: 'Run echo hello',
        content: { command: ['/bin/zsh', '-lc', 'echo hello'] },
      },
      ctx,
    );

	    ctx.toolCalls.markWaitingForPermission('call_perm_wait_1');
	    expect(ctx.toolCalls.get('call_perm_wait_1')?.snapshot.status).toBe('pending');

    // Some ACP agents can incorrectly emit in_progress liveness updates while still permission-gated.
    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_perm_wait_1',
        status: 'in_progress',
        kind: 'execute',
        title: 'Run echo hello',
        content: { command: ['/bin/zsh', '-lc', 'echo hello'] },
        meta: {},
      },
      ctx,
    );

	    expect(ctx.toolCalls.get('call_perm_wait_1')?.snapshot.status).toBe('pending');

    // Ensure we do not emit a timeout tool-result while waiting for a permission decision.
    vi.advanceTimersByTime(50);
    const toolResultsWhileWaiting = ctx.emitted.filter(
      (m) => m.type === 'tool-result' && m.callId === 'call_perm_wait_1',
    );
    expect(toolResultsWhileWaiting).toHaveLength(0);

    // Once permission is granted, we should transition to running and arm the execution timeout.
    markToolCallRunningAfterPermission('call_perm_wait_1', ctx);
	    expect(ctx.toolCalls.get('call_perm_wait_1')?.snapshot.status).toBe('in_progress');

    vi.useRealTimers();
  });

  it('infers tool name from title when ACP tool kind and id are opaque (Kimi)', () => {
    const ctx = createCtx({ transport: new KimiTransport() });

    const update: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'opaque-tool-id',
      status: 'in_progress',
      title: 'ReadFile',
      content: {},
    };

    handleToolCall(update, ctx);

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call' && m.callId === 'opaque-tool-id');
    expect(toolCall).toBeTruthy();
    expect(toolCall.toolName).toBe('read');
    expect(ctx.toolCalls.get('opaque-tool-id')?.toolName).toBe('read');
  });

  it('extracts tool output from update.result when output/rawOutput/content are absent', () => {
    const ctx = createCtx();

    const completedUpdate: SessionUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'read_file-1',
      status: 'completed',
      kind: 'read',
      title: 'Read /tmp/a.txt',
      // Gemini-style: result may be carried in a non-standard field.
      result: { content: 'hello' },
    };

    handleToolCallUpdate(completedUpdate, ctx);

    const toolResult = ctx.emitted.find((m) => m.type === 'tool-result' && m.callId === 'read_file-1');
    expect(toolResult).toBeTruthy();
    expect(toolResult.result).toMatchObject({ content: 'hello' });
  });

  it('merges existing _acp metadata when attaching ACP fields', () => {
    const ctx = createCtx();

    const update: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_test_1',
      status: 'in_progress',
      kind: 'execute',
      title: 'Run echo hello',
      content: { command: ['/bin/zsh', '-lc', 'echo hello'], _acp: { custom: true } },
    };

    handleToolCall(update, ctx);

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call');
    expect(toolCall).toBeTruthy();
    expect(toolCall.args?._acp?.custom).toBe(true);

    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_test_1',
        status: 'in_progress',
        kind: 'execute',
        title: 'Run echo hello again',
        content: { command: ['/bin/zsh', '-lc', 'echo hello'], _acp: { custom: true } },
        meta: {},
      },
      ctx,
    );

    const refreshed = ctx.emitted
      .filter((m) => m.type === 'tool-call' && m.callId === 'call_test_1')
      .slice(-1)[0];

    expect(refreshed).toBeTruthy();
    expect(refreshed.args?._acp?.custom).toBe(true);
    expect(refreshed.args?._acp?.kind).toBe('execute');
  });

  it('emits a synthetic tool-call when a terminal tool_call_update arrives first but toolCallId->name was seeded (permission flow)', () => {
    const ctx = createCtx();

    // Simulate permission handler seeding the tool name before any tool_call/tool_call_update in_progress.
    ctx.toolCalls.observe({ toolCallId: 'call_perm_1', kind: 'execute', status: 'pending' });

    const completedUpdate: SessionUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_perm_1',
      status: 'completed',
      // Some providers omit kind on terminal tool updates.
      title: 'Terminal',
      content: { output: 'ok' },
      meta: {},
    };

    handleToolCallUpdate(completedUpdate, ctx);

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call' && m.callId === 'call_perm_1');
    expect(toolCall).toBeTruthy();
    expect(toolCall.toolName).toBe('execute');

    const toolResult = ctx.emitted.find((m) => m.type === 'tool-result' && m.callId === 'call_perm_1');
    expect(toolResult).toBeTruthy();
    expect(toolResult.toolName).toBe('execute');
  });

  it('backfills tool-call args from cached input when tool_call_update lacks rawInput/content (permission flow)', () => {
    const ctx = createCtx();

    // Simulate permission request seeding real tool input before any tool_call/tool_call_update payload includes it.
    ctx.toolCalls.observe({
      toolCallId: 'call_perm_args_1',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: ['/bin/zsh', '-lc', 'echo hi'] },
    });

    const pendingUpdate: SessionUpdate = {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_perm_args_1',
      status: 'pending',
      kind: 'execute',
      title: 'Run echo hi',
      meta: {},
      // Intentionally no content/rawInput/input.
    };

    handleToolCallUpdate(pendingUpdate, ctx);

    const toolCall = ctx.emitted.find((m) => m.type === 'tool-call' && m.callId === 'call_perm_args_1');
    expect(toolCall).toBeTruthy();
    expect(toolCall.args).toMatchObject({
      command: ['/bin/zsh', '-lc', 'echo hi'],
    });
  });

  it('re-resolves unknown tool names from a completed update payload and emits the corrected tool name', () => {
    class TitleAwareUnknownTransport extends DefaultTransport {
      override determineToolName(toolName: string, _toolCallId: string, input: Record<string, unknown>): string {
        if (
          toolName === 'unknown' &&
          typeof input.title === 'string' &&
          input.title.trim().length > 0
        ) {
          return 'change_title';
        }
        return toolName;
      }
    }

    const ctx = createCtx({ transport: new TitleAwareUnknownTransport('title-aware-unknown') });

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_change_title_missing_kind',
        status: 'in_progress',
      },
      ctx,
    );

    const initialToolCall = ctx.emitted.find(
      (m) => m.type === 'tool-call' && m.callId === 'call_change_title_missing_kind',
    );
    expect(initialToolCall).toBeTruthy();
    expect(initialToolCall.toolName).toBe('unknown');

    handleToolCallUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_change_title_missing_kind',
        status: 'completed',
        content: { title: 'QA Tools Check' },
        meta: {},
      },
      ctx,
    );

    const refreshedToolCall = ctx.emitted
      .filter((m) => m.type === 'tool-call' && m.callId === 'call_change_title_missing_kind')
      .slice(-1)[0];
    expect(refreshedToolCall).toBeTruthy();
    expect(refreshedToolCall.toolName).toBe('change_title');

    const toolResult = ctx.emitted.find(
      (m) => m.type === 'tool-result' && m.callId === 'call_change_title_missing_kind',
    );
    expect(toolResult).toBeTruthy();
    expect(toolResult.toolName).toBe('change_title');
    expect(toolResult.result).toMatchObject({
      title: 'QA Tools Check',
      _acp: { kind: 'unknown' },
    });
  });

  it('keeps opaque Codex custom MCP tools out of change_title when ACP only provides a provider tool title wrapper', () => {
    const ctx = createCtx({ transport: new CodexAcpTransport(180_000, 1_000) });

    handleToolCall(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_codex_custom_mcp_1',
        status: 'in_progress',
        title: 'Tool: qa_marker_stdio_20260306/get_marker',
      },
      ctx,
    );

    const toolCall = ctx.emitted.find(
      (m) => m.type === 'tool-call' && m.callId === 'call_codex_custom_mcp_1',
    );
    expect(toolCall).toBeTruthy();
    expect(toolCall?.toolName).toBe('mcp__qa_marker_stdio_20260306__get_marker');
    expect(ctx.toolCalls.get('call_codex_custom_mcp_1')?.toolName).toBe(
      'mcp__qa_marker_stdio_20260306__get_marker',
    );
  });
});
