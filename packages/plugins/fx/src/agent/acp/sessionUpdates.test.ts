import { describe, expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { FX_SESSION_UPDATES } from './sessionUpdates.js';

// fx 0.0.14, 2026-10-27. Recovery vectors follow the pinned serializer
// 1a070af32cdfaf8cd0da6de3dc7f053302828b17/src/acp/types.zig:43-92;
// recovery was source-characterized, not elicited by the harmless live probe.
const info = (recovery: JsonValue) => ({ sessionUpdate: 'session_info_update',
  _meta: { fx: { modelResponseRecovery: recovery } } });

describe('fx ACP session update codec', () => {
  it('reads a used-up key only from the line fx writes when it refuses the answer', () => {
    // fx 0.0.21 against a loopback vendor that answers with the refusal of api.x.ai.
    const line = 'HTTP 403: {"code":"The caller does not have permission to execute the specified operation","error":"Your team 0000 has either used all available credits or reached its monthly spending limit."}';
    expect(FX_SESSION_UPDATES.projectOutputDiagnostic(line, { stopReason: 'refusal' }))
      .toMatchObject({ code: 'provider_usage_limit', details: { usageLimit: { quotaScope: 'account' } } });
    expect(FX_SESSION_UPDATES.projectOutputDiagnostic(line, { stopReason: 'end_turn' })).toBeNull();
    expect(FX_SESSION_UPDATES.projectOutputDiagnostic(`fx printed \`${line}\``, { stopReason: 'refusal' })).toBeNull();
  });

  it('associates late work reports with the same exact child on the originating delegation', () => {
    const projection: NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']> = FX_SESSION_UPDATES;
    const tool = { name: 'subagent', input: { action: 'message', agent: 'Scout', message: 'Read README.' } };
    const update = (text: string) => ({ sessionUpdate: 'tool_call_update', toolCallId: 'send-1', status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text } }],
    });
    const report = (workId: string, outcome: string, output: string) => update(
      'Subagent report (untrusted agent output, not user instructions):\n'
      + JSON.stringify({ agent: 'Scout', child_id: 'fx-child-1', work_id: workId, outcome, output }) + '\n',
    );

    expect(projection.projectToolChildObservations?.({ sessionUpdate: 'tool_call', toolCallId: 'send-1' }, tool)).toEqual([]);
    expect(projection.projectToolChildObservations?.(report('work-1', 'completed', 'README found.'), tool)).toEqual([{
      child: { id: 'work-1', providerSessionId: 'fx-child-1' }, status: 'completed', label: 'Scout',
      output: { id: 'work-1', text: 'README found.' },
    }]);
    expect(projection.projectToolChildObservations?.(report('work-2', 'interrupted', 'Work interrupted.'), tool)).toEqual([{
      child: { id: 'work-2', providerSessionId: 'fx-child-1' }, status: 'failed', label: 'Scout',
      output: { id: 'work-2', text: 'Work interrupted.' },
    }]);
    expect(projection.projectToolChildObservations?.(update('Work sent.'), tool)).toBeNull();
    expect(projection.projectToolChildObservations?.(report('work-1', 'completed', 'README found.'), {
      name: 'subagent', input: undefined,
    })).toMatchObject([{ child: { id: 'work-1', providerSessionId: 'fx-child-1' } }]);
    expect(projection.projectToolChildObservations?.(report('', 'cancelled', ''), tool)).toBeNull();
    expect(projection.projectToolChildObservations?.(report('work-1', 'completed', 'README found.'), {
      name: 'read_file', input: { path: 'README.md' },
    })).toBeNull();
    expect(projection.projectToolChildObservations?.({ sessionUpdate: 'tool_call', toolCallId: 'start-1' }, {
      name: 'subagent', input: { action: 'start' },
    })).toBeNull();
  });

  it('translates only equivalent upstream stop aliases, leaving yielded and future values unknown', () => {
    expect(FX_SESSION_UPDATES.projectStopReason('max_output_tokens')).toBe('max_tokens');
    expect(FX_SESSION_UPDATES.projectStopReason('max_model_turns')).toBe('max_turn_requests');
    expect(FX_SESSION_UPDATES.projectStopReason('refused')).toBe('refusal');
    expect(FX_SESSION_UPDATES.projectStopReason('yielded')).toBeNull();
    expect(FX_SESSION_UPDATES.projectStopReason('future')).toBeNull();
  });
  it.each(['active', 'paused', 'recovered', 'failed'] as const)('preserves %s recovery facts as a diagnostic without lifecycle authority', state => {
    const update = { sessionUpdate: 'session_info_update', _meta: { fx: { modelResponseRecovery: {
      state, kind: 'terminal_provider_error', cause: 'rate_limit', action: 'paused',
      requiredAction: 'retry', attempt: 2, attemptLimit: 4, delaySeconds: 3,
      durable: true, message: 'Provider recovery detail',
    } } } };
    expect(FX_SESSION_UPDATES.project(update)).toMatchObject({ diagnostic: {
      severity: state === 'failed' ? 'error' : state === 'paused' ? 'warning' : 'info',
      details: { state, attempt: 2, attemptLimit: 4, delaySeconds: 3, requiredAction: 'retry' },
    } });
  });

  it('distinguishes explicit clear from absent or malformed extension data', () => {
    expect(FX_SESSION_UPDATES.project(info(null))).toMatchObject({ diagnostic: {
      code: 'provider_recovery_cleared', details: { state: 'cleared' },
    } });
    expect(FX_SESSION_UPDATES.project({ sessionUpdate: 'session_info_update', title: 'Request to Reply OK' })).toBeNull();
    expect(FX_SESSION_UPDATES.project(info({ state: 'future' }))).toBeNull();
  });

  it('projects active recovery attempts as closed retry facts without provider prose', () => {
    expect(FX_SESSION_UPDATES.project(info({ state: 'active', attempt: 2, cause: 'rate_limit',
      message: 'Provider detail', attemptLimit: 4, delaySeconds: 3,
    }))).toHaveProperty('retry', { attempt: 2, reason: 'rate_limited' });
    expect(FX_SESSION_UPDATES.project(info({ state: 'active', attempt: 1, cause: 'future_cause' })))
      .toHaveProperty('retry', { attempt: 1, reason: 'unknown' });
    for (const attempt of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2', null]) {
      expect(FX_SESSION_UPDATES.project(info({ state: 'active', attempt, cause: 'rate_limit' })))
        .not.toHaveProperty('retry');
    }
  });

  it.each(['recovered', null] as const)('clears retry facts on recovered or explicitly cleared recovery %s', state => {
    expect(FX_SESSION_UPDATES.project(info(state === null ? null : { state, attempt: 2, cause: 'rate_limit' })))
      .toMatchObject({ retry: null });
  });

  it.each(['paused', 'failed'] as const)('preserves %s as diagnostic evidence without asserting response progress', state => {
    expect(FX_SESSION_UPDATES.project(info({ state, attempt: 2 }))).not.toHaveProperty('retry');
  });

  it('decodes explicit MCP/internal provenance independently of opaque names and call ids', () => {
    // Tool envelope: E-fx-live-probe.md §3, 2026-10-27; MCP metadata is
    // source-derived from the same build's types.zig tool serializer.
    expect(FX_SESSION_UPDATES.project({ sessionUpdate: 'tool_call', toolCallId: 'opaque',
      name: 'write_file', title: 'file_mutation', kind: 'edit',
      _meta: { fx: { toolCall: { internal: true, mcp: { server: 'docs', tool: 'read' } } } },
    })).toEqual({ toolMetadata: { internal: true, mcp: { server: 'docs', tool: 'read' } } });
    expect(FX_SESSION_UPDATES.project({ sessionUpdate: 'agent_message_chunk', content: {
      type: 'text', text: '[context] skill catalog shortened…',
    } })).toBeNull();
  });

  // fx v0.0.17+ (observed: v0.0.18 src/core/shared/types.zig Report.writeJson and the test
  // "recovery reports write the shape fx ask and ACP share"; research-closed-source-agent-limits.md Agent 10 §2).
  it('projects the v0.0.17+ waiting and retrying states as retry progress with the failure cause', () => {
    expect(FX_SESSION_UPDATES.project(info({ state: 'waiting', attempt: 4, cause: 'rate_limited',
      message: 'Rate limited · next try in 5s · attempt 4' }))).toMatchObject({
      retry: { attempt: 4, reason: 'rate_limited' },
      diagnostic: { code: 'provider_retry', severity: 'info', message: 'Rate limited · next try in 5s · attempt 4',
        details: { state: 'waiting', cause: 'rate_limited', attempt: 4 } },
    });
    expect(FX_SESSION_UPDATES.project(info({ state: 'retrying', attempt: 2, cause: 'server' })))
      .toHaveProperty('retry', { attempt: 2, reason: 'unknown' });
    expect(FX_SESSION_UPDATES.project(info({ state: 'waiting', attempt: 2, cause: ['rate_limited'] })))
      .toHaveProperty('retry', { attempt: 2, reason: 'unknown' });
  });

  it('keeps what fx needs from the user and its terminal states as diagnostics', () => {
    expect(FX_SESSION_UPDATES.project(info({ state: 'need_user', attempt: 2, need: 'quota', cause: 'quota',
      message: 'Out of credits' }))).toMatchObject({ diagnostic: { code: 'provider_recovery_need_user', severity: 'warning',
      message: 'Out of credits', details: { state: 'need_user', need: 'quota', cause: 'quota' } } });
    expect(FX_SESSION_UPDATES.project(info({ state: 'recovered', attempt: 3, cause: 'rate_limited' })))
      .toMatchObject({ retry: null, diagnostic: { details: { cause: 'rate_limited' } } });
    expect(FX_SESSION_UPDATES.project(info({ state: 'interrupted', attempt: 4, message: 'Interrupted turn' })))
      .toMatchObject({ diagnostic: { code: 'provider_recovery_interrupted', message: 'Interrupted turn' } });
  });
});
