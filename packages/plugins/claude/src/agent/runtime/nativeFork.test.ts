import { describe, expect, it } from 'vitest';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

import { PLUGIN_MANIFEST } from '../../manifest.js';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createSessionHooksFixture, createTerminalHostFixture } from './engine.testkit.js';
import { createClaudeAgentRuntime } from './nativeRuntime.js';

const parentId = 'claude-parent';
const childId = 'claude-child';
const cwd = '/tmp/claude-fork-project';
const forkRequest = {
  kind: 'fork', sessionId: 'happier-child', cwd,
  source: { sessionId: 'happier-parent', providerSessionId: parentId, cwd },
} as const satisfies AgentSessionOpenRequest;

function createFixture(unified = false) {
  const sdk = createSdkExecFixture({ providerExitOwnership: 'direct' });
  const terminal = createTerminalHostFixture();
  const hooks = createSessionHooksFixture();
  const host = createPluginContextFixture(terminal.service, createEventsFixture().service, {
    sessionHooks: hooks.service,
    settingsValues: { claudeUnifiedTerminalEnabled: unified },
  });
  const launches: string[][] = [];
  const exec = {
    readEnvironment: () => ({}),
    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'claude-cli' }, executablePath: '/managed/claude' }) },
    run: async () => ({
      termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
      stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
    }),
    clients: { spawn: async (spec: Parameters<ExecService['clients']['spawn']>[0]) => {
      launches.push([...(spec.launch.args ?? [])]);
      const handle = await sdk.service.spawnClient({ launch: { kind: 'agent-cli', agentId: 'claude' },
        transport: { kind: 'stdio', framing: { kind: 'strict-lf-json' } }, protocol: { kind: 'json-stream' } });
      return {
        client: {
          subscribe: (listener: (record: unknown) => void | Promise<void>) => ({ dispose: handle.client.subscribe(listener) }),
          write: (record: unknown) => handle.client.writeRecord(record),
        },
        process: { write: async () => undefined, dispose: () => handle.dispose() },
        async wait() {
          const result = await handle.process.exit;
          return { termination: { observed: { kind: 'exit', exitCode: result.exitCode ?? 0 }, requestedBy: { kind: 'none' } },
            stdout: new Uint8Array(), stderr: new TextEncoder().encode(result.stderr), stdoutTruncated: false, stderrTruncated: false };
        },
        dispose: () => handle.dispose(),
      };
    } },
  };
  const runtime = createClaudeAgentRuntime({} as never);
  function open(request: AgentSessionOpenRequest) {
    const context = {
      services: { logger: host.logger, settings: host.settings, storage: host.storage, exec },
      signal: new AbortController().signal,
      session: { id: request.sessionId, services: {
        features: { isEnabled: () => unified }, terminalHost: terminal.service, sessionHooks: hooks.service,
        transcripts: host.agentRuntime.transcripts, accountUsage: host.agentRuntime.accountUsage,
        workflowActivity: host.sessions.current.workflowActivity,
        activeInput: { bind: () => ({ dispose() {} }), publishStatus: async () => undefined },
        models: { bind: () => ({ dispose() {} }) },
      } },
      workState: { publisher: () => ({ publish: async () => undefined }) },
    } as unknown as AgentSessionRuntimeContext; // Host and Claude process ports are the fixture boundaries.
    return runtime.sessions.open(request, context);
  }
  return { open, launches, processes: sdk.processes, emitSessionHook: sdk.emitSessionHook };
}

function send(runtime: AgentSessionRuntime, turnId: string, text: string) {
  return runtime.send({ inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId } });
}

function init(sessionId: string) {
  return { type: 'system', subtype: 'init', session_id: sessionId };
}

function result(sessionId: string, success = true) {
  return { type: 'result', subtype: success ? 'success' : 'error_during_execution', is_error: !success,
    session_id: sessionId, uuid: `result-${sessionId}`, num_turns: 1, duration_ms: 10, duration_api_ms: 8,
    total_cost_usd: 0, ...(success ? { result: 'answer' } : { errors: ['native fork failed'] }) };
}

function collect(runtime: AgentSessionRuntime) {
  const events: AgentSessionRuntimeEvent[] = [];
  runtime.watch(event => events.push(event));
  return events;
}

describe('Claude native conversation fork', () => {
  it('forks a busy parent, publishes the child on init, and resumes it after a process exit', async () => {
    const fixture = createFixture();
    const parent = await fixture.open({ kind: 'resume', sessionId: 'happier-parent', cwd, providerSessionId: parentId });
    const parentEvents = collect(parent);
    const child = await fixture.open(forkRequest);
    const childEvents = collect(child);
    try {
      await expect(send(parent, 'parent-turn', 'Continue the main task')).resolves.toMatchObject({ status: 'admitted' });
      await fixture.processes[0]!.emit(init(parentId));
      await expect(send(child, 'child-turn', 'Ask a side question')).resolves.toMatchObject({ status: 'admitted' });
      expect(fixture.launches[1]).toEqual(expect.arrayContaining(['--resume', parentId, '--fork-session']));
      expect(childEvents.some(event => event.kind === 'provider-session-id')).toBe(false);
      await fixture.processes[1]!.emit(init(childId));
      await expect.poll(() => childEvents).toContainEqual(expect.objectContaining({ kind: 'provider-session-id', providerSessionId: childId }));
      await fixture.emitSessionHook(parentId, { hook_event_name: 'SessionStart', source: 'resume' });
      await fixture.processes[1]!.emit(result(childId));
      await expect.poll(() => childEvents).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'child-turn' }));
      expect(parentEvents.some(event => event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')).toBe(false);
      expect(fixture.processes[0]!.written).not.toContainEqual(expect.objectContaining({ message: { role: 'user', content: 'Ask a side question' } }));
      await fixture.processes[1]!.exitWith({ exitCode: 0, signal: null });
      await expect(send(child, 'follow-up', 'Follow up in the child')).resolves.toMatchObject({ status: 'admitted' });
      expect(fixture.launches[2]).toEqual(expect.arrayContaining(['--resume', childId]));
      expect(fixture.launches[2]).not.toContain('--fork-session');
      expect(fixture.launches[2]).not.toContain(parentId);
      expect(childEvents.filter(event => event.kind === 'provider-session-id'))
        .toEqual([expect.objectContaining({ providerSessionId: childId })]);
      await fixture.processes[0]!.emit(result(parentId));
      await expect.poll(() => parentEvents).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'parent-turn' }));
    } finally {
      await child.dispose();
      await parent.dispose();
    }
  });

  it.each(['stop', 'error result', 'parent init'] as const)('does not adopt or publish the source after %s before child init', async scenario => {
    const fixture = createFixture();
    const child = await fixture.open(forkRequest);
    const events = collect(child);
    try {
      await expect(send(child, 'child-turn', 'Ask a side question')).resolves.toMatchObject({ status: 'admitted' });
      expect(fixture.launches[0]).toContain('--fork-session');
      const process = fixture.processes[0]!;
      await fixture.emitSessionHook(parentId, { hook_event_name: 'SessionStart', source: 'resume' });
      if (scenario === 'stop') {
        await expect(child.cancel({ turnId: 'child-turn' })).resolves.toMatchObject({ status: 'requested' });
        await process.emit(result(parentId));
      } else {
        await process.emit(scenario === 'parent init' ? init(parentId) : result(parentId, false));
        await expect.poll(() => events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', turnId: 'child-turn' }));
      }
      await child.dispose();
      expect(events.some(event => event.kind === 'provider-session-id')).toBe(false);
    } finally { await child.dispose(); }
  });

  it('rejects a successful result for a different conversation from the fork init', async () => {
    const fixture = createFixture();
    const child = await fixture.open(forkRequest);
    const events = collect(child);
    try {
      await expect(send(child, 'child-turn', 'Ask a side question')).resolves.toMatchObject({ status: 'admitted' });
      await fixture.processes[0]!.emit(init(childId));
      await fixture.processes[0]!.emit(result('unrelated-session'));
      await expect.poll(() => events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', turnId: 'child-turn' }));
    } finally {
      await child.dispose();
    }
  });

  it('refuses exact-message and Unified Terminal forks before spawning Claude', async () => {
    const sdk = createFixture();
    await expect(sdk.open({ ...forkRequest, source: { ...forkRequest.source,
      target: { turnId: 'exact-turn', providerCheckpoint: 'checkpoint' },
    } })).rejects.toMatchObject({ code: 'claude_native_point_fork_unsupported' });
    const unified = createFixture(true);
    await expect(unified.open(forkRequest)).rejects.toThrow('Claude Unified Terminal native fork opening is not yet available');
    expect([...sdk.launches, ...unified.launches]).toEqual([]);
  });

  it('publishes fork as a Session open operation', () => {
    const agent = PLUGIN_MANIFEST.contributes.agents.find(agent => agent.id === 'claude');
    expect(agent?.capabilities.sessions?.open).toContain('fork');
  });
});
