import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

import { PLUGIN_MANIFEST } from '../../manifest.js';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createSessionHooksFixture, createTerminalHostFixture } from './engine.testkit.js';
import { createClaudeAgentRuntime } from './nativeRuntime.js';
import { getClaudeProjectPath } from '../surfaces/sessions/handoff/path.js';

const parentId = 'claude-parent';
const cwd = '/tmp/claude-fork-project';
const forkRequest = {
  kind: 'fork', sessionId: 'happier-child', cwd,
  source: { sessionId: 'happier-parent', providerSessionId: parentId, cwd },
} as const satisfies AgentSessionOpenRequest;

function createFixture(unified = false, sdkVersion?: string) {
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
    agentCli: { checkReadiness: async () => ({ launchable: [{ agentId: 'claude', ...(sdkVersion ? { version: sdkVersion } : {}) }] }) },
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
  const readTerminalArgs = () => vi.mocked(terminal.service.createOrAttachHost).mock.calls[0]?.[0].launch.args;
  return { open, launches, readTerminalArgs, processes: sdk.processes, emitSessionHook: sdk.emitSessionHook };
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

/** A Claude transcript as the vendor writes it: alternating user/assistant rows chained by `parentUuid`. */
function transcriptBytes(sessionId: string, cwd: string, texts: readonly string[]): string {
  let parentUuid: string | null = null;
  return texts.map((text, index) => {
    const uuid = randomUUID();
    const row = { type: index % 2 === 0 ? 'user' : 'assistant', uuid, parentUuid, isSidechain: false, sessionId, cwd,
      timestamp: '2026-12-19T12:00:00.000Z',
      message: index % 2 === 0 ? { role: 'user', content: text } : { role: 'assistant', content: [{ type: 'text', text }] } };
    parentUuid = uuid;
    return JSON.stringify(row);
  }).join('\n') + '\n';
}

describe('Claude reopening a conversation', () => {
  it.each([
    { name: 'names the default after a Provider answered', lastModel: 'vendor/second', settings: {}, inherited: 'default', reset: 'default' },
    { name: "names the person's own default after a Provider answered", lastModel: 'vendor/second',
      settings: { model: 'sonnet' }, inherited: 'sonnet', reset: 'sonnet' },
    { name: 'honors a configured default after a Claude model answered', lastModel: 'claude-haiku-5-5',
      settings: { model: 'sonnet' }, inherited: null, reset: 'sonnet' },
    { name: 'honors the project model over the user model', lastModel: 'claude-haiku-5-5',
      settings: { model: 'opus' }, projectModel: 'sonnet', inherited: null, reset: 'sonnet' },
    { name: 'honors the built-in default after a Claude model answered', lastModel: 'claude-haiku-5-5',
      settings: {}, inherited: null, reset: 'default' },
    { name: "keeps a name that the person's own gateway can serve", lastModel: 'vendor/second',
      settings: { env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' } }, inherited: null, reset: 'default' },
  ].flatMap(row => [false, true].flatMap(unified => [null, 'default'].map(modelId => ({ ...row, unified, modelId })))))(
    '$name (terminal: $unified, choice: $modelId)', async ({ lastModel, settings, projectModel, inherited, reset, unified, modelId }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-own-model-'));
    const project = join(directory, 'project');
    const configDir = join(directory, 'profile');
    const sourceId = randomUUID();
    const transcript = join(getClaudeProjectPath(project, configDir), `${sourceId}.jsonl`);
    const fixture = createFixture(unified);
    let runtime: AgentSessionRuntime | undefined;
    try {
      await mkdir(project);
      await mkdir(dirname(transcript), { recursive: true });
      await writeFile(join(configDir, 'settings.json'), JSON.stringify(settings));
      if (projectModel) {
        await mkdir(join(project, '.claude'));
        await writeFile(join(project, '.claude', 'settings.json'), JSON.stringify({ model: projectModel }));
      }
      await writeFile(transcript, [
        { type: 'user', uuid: 'u1', parentUuid: null, message: { role: 'user', content: 'One' } },
        { type: 'assistant', uuid: 'a1', parentUuid: 'u1', message: { role: 'assistant', model: lastModel, content: [{ type: 'text', text: 'Two' }] } },
        { type: 'assistant', uuid: 'a2', parentUuid: 'a1', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'Refused' }] } },
      ].map(row => JSON.stringify({ isSidechain: false, sessionId: sourceId, cwd: project, ...row })).join('\n') + '\n');
      runtime = await fixture.open({ kind: 'resume', sessionId: 'happier-parent', cwd: project, providerSessionId: sourceId,
        configuration: { mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {},
          model: { value: modelId, updatedAtMs: 0, ...(modelId ? { selectionSource: 'explicit' as const } : {}) } },
        launchEnvironment: { values: { CLAUDE_CONFIG_DIR: configDir }, unset: [] } });
      void send(runtime, 'turn', 'Go on');
      const readArgs = () => unified ? fixture.readTerminalArgs() : fixture.launches[0];
      await expect.poll(readArgs).toEqual(expect.arrayContaining(['--resume', sourceId]));
      const args = readArgs()!;
      expect(args.includes('--model') ? args[args.indexOf('--model') + 1] : null).toBe(modelId ? reset : inherited);
    } finally {
      await runtime?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('Claude native conversation fork', () => {
  it('forks a busy parent at its latest point into its own conversation before the child sends a prompt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-latest-fork-'));
    const project = join(directory, 'project');
    const configDir = join(directory, 'profile');
    const sourceId = randomUUID();
    const transcript = join(getClaudeProjectPath(project, configDir), `${sourceId}.jsonl`);
    const parentBytes = transcriptBytes(sourceId, project, ['Keep my first question', 'Keep the first answer',
      'Keep my latest question', 'Keep the latest answer']);
    const launchEnvironment = { values: { CLAUDE_CONFIG_DIR: configDir }, unset: [] };
    const fixture = createFixture();
    let parent: AgentSessionRuntime | undefined;
    let child: AgentSessionRuntime | undefined;
    try {
      await mkdir(project);
      await mkdir(dirname(transcript), { recursive: true });
      await writeFile(transcript, parentBytes);
      parent = await fixture.open({ kind: 'resume', sessionId: 'happier-parent', cwd: project, providerSessionId: sourceId,
        launchEnvironment });
      const parentEvents = collect(parent);
      await expect(send(parent, 'parent-turn', 'Continue the main task')).resolves.toMatchObject({ status: 'admitted' });
      await fixture.processes[0]!.emit(init(sourceId));

      child = await fixture.open({ ...forkRequest, cwd: project, launchEnvironment,
        source: { ...forkRequest.source, cwd: project, providerSessionId: sourceId } });
      const childEvents = collect(child);
      const identity = childEvents.find(event => event.kind === 'provider-session-id');
      expect(identity, 'the child publishes its own Claude identity at open').toBeDefined();
      if (!identity) throw new Error('Claude child provider identity was not published at open.');
      expect(identity.providerSessionId).not.toBe(sourceId);
      const childBytes = await readFile(join(dirname(transcript), `${identity.providerSessionId}.jsonl`), 'utf8');
      for (const text of ['Keep my first question', 'Keep the first answer', 'Keep my latest question', 'Keep the latest answer']) {
        expect(childBytes).toContain(text);
      }
      expect(await readFile(transcript, 'utf8')).toBe(parentBytes);
      expect(fixture.launches).toHaveLength(1);

      await expect(send(child, 'child-turn', 'Ask a side question')).resolves.toMatchObject({ status: 'admitted' });
      expect(fixture.launches[1]).toEqual(expect.arrayContaining(['--resume', identity.providerSessionId]));
      expect(fixture.launches[1]).not.toContain('--fork-session');
      expect(fixture.launches[1]).not.toContain(sourceId);
      expect(fixture.processes[0]!.written).not.toContainEqual(expect.objectContaining({ message: { role: 'user', content: 'Ask a side question' } }));
      await fixture.processes[1]!.emit(init(identity.providerSessionId));
      await fixture.processes[1]!.emit(result(identity.providerSessionId));
      await expect.poll(() => childEvents).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'child-turn' }));
      expect(parentEvents.some(event => event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')).toBe(false);
      await fixture.processes[0]!.emit(result(sourceId));
      await expect.poll(() => parentEvents).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'parent-turn' }));
      expect(childEvents.filter(event => event.kind === 'provider-session-id'))
        .toEqual([expect.objectContaining({ providerSessionId: identity.providerSessionId })]);
    } finally {
      await child?.dispose();
      await parent?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses a latest fork whose parent conversation Claude cannot find before spawning Claude', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-missing-fork-'));
    const launchEnvironment = { values: { CLAUDE_CONFIG_DIR: join(directory, 'profile') }, unset: [] };
    const fixture = createFixture();
    try {
      await expect(fixture.open({ ...forkRequest, launchEnvironment,
        source: { ...forkRequest.source, providerSessionId: randomUUID() } }))
        .rejects.toMatchObject({ code: 'agent_session_fork_unavailable' });
      await expect(fixture.open({ ...forkRequest, launchEnvironment }))
        .rejects.toMatchObject({ code: 'agent_session_fork_unavailable' });
      expect(fixture.launches).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('opens a persisted exact child in the admitted Claude profile before its first prompt', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-point-fork-'));
    const project = join(directory, 'project');
    const configDir = join(directory, 'profile');
    const sourceId = randomUUID();
    const selected = randomUUID();
    const transcript = join(getClaudeProjectPath(project, configDir), `${sourceId}.jsonl`);
    const parentMessages = [
      { type: 'user', uuid: randomUUID(), message: { role: 'user', content: 'Keep my question' } },
      { type: 'assistant', uuid: selected, message: { role: 'assistant', content: [{ type: 'text', text: 'Keep this answer' }] } },
      { type: 'user', uuid: randomUUID(), message: { role: 'user', content: 'Omit my later question' } },
      { type: 'assistant', uuid: randomUUID(), message: { role: 'assistant', content: [{ type: 'text', text: 'Omit the later answer' }] } },
    ];
    const parentBytes = parentMessages.map((message, index) => JSON.stringify({
      ...message, parentUuid: parentMessages[index - 1]?.uuid ?? null, isSidechain: false,
      sessionId: sourceId, cwd: project, timestamp: '2026-12-09T12:00:00.000Z',
    })).join('\n') + '\n';
    const request = {
      ...forkRequest, cwd: project,
      launchEnvironment: { values: { CLAUDE_CONFIG_DIR: configDir }, unset: [] },
      source: { ...forkRequest.source, cwd: project, providerSessionId: sourceId,
        target: { turnId: 'exact-turn', providerCheckpoint: {
          kind: 'claude_sdk_user_message_id', userMessageId: parentMessages[0]!.uuid, assistantMessageId: selected,
        } } },
    } satisfies AgentSessionOpenRequest;
    const fixture = createFixture();
    let child: AgentSessionRuntime | undefined;
    try {
      await mkdir(project);
      await mkdir(dirname(transcript), { recursive: true });
      await writeFile(transcript, parentBytes);
      const fileCheckpoint = { kind: 'claude_sdk_user_message_id', userMessageId: parentMessages[0]!.uuid };
      await expect(fixture.open({ ...request, source: { ...request.source,
        target: { ...request.source.target, providerCheckpoint: fileCheckpoint },
      } })).rejects.toMatchObject({ code: 'agent_session_fork_unavailable' });
      await expect(fixture.open({ ...request, source: { ...request.source,
        target: { ...request.source.target, providerCheckpoint: { ...fileCheckpoint, assistantMessageId: randomUUID() } },
      } })).rejects.toMatchObject({ code: 'agent_session_fork_unavailable' });
      expect(await readdir(dirname(transcript))).toEqual([`${sourceId}.jsonl`]);
      child = await fixture.open(request);
      const events = collect(child);
      const identity = events.find(event => event.kind === 'provider-session-id');
      expect(identity).toBeDefined();
      if (!identity) throw new Error('Claude child provider identity was not published.');
      expect(identity.providerSessionId).not.toBe(sourceId);
      const childBytes = await readFile(join(dirname(transcript), `${identity.providerSessionId}.jsonl`), 'utf8');
      expect(childBytes).toContain('Keep my question');
      expect(childBytes).toContain('Keep this answer');
      expect(childBytes).not.toContain('Omit my later question');
      expect(childBytes).not.toContain('Omit the later answer');
      expect(await readFile(transcript, 'utf8')).toBe(parentBytes);
      expect(fixture.launches).toEqual([]);
      await expect(send(child, 'child-turn', 'Follow up in the child')).resolves.toMatchObject({ status: 'admitted' });
      expect(fixture.launches[0]).toEqual(expect.arrayContaining(['--resume', identity.providerSessionId]));
      expect(fixture.launches[0]).not.toContain('--fork-session');
    } finally {
      await child?.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('adds the final foreground Claude UUID to the same checkpoint that supports file rewind', async () => {
    const fixture = createFixture(false, '2.1.339');
    const runtime = await fixture.open({ kind: 'resume', sessionId: 'happier-parent', cwd, providerSessionId: parentId });
    const events = collect(runtime);
    try {
      const selected = randomUUID();
      await expect(send(runtime, 'exact-turn', 'Prompt')).resolves.toMatchObject({ status: 'admitted' });
      const process = fixture.processes[0]!;
      expect(events.filter(event => event.kind === 'turn-rollback-boundary')).toEqual([]);
      await process.emit(init(parentId));
      const assistant = { type: 'assistant', uuid: selected, session_id: parentId, parent_tool_use_id: null,
        message: { id: 'native-message', role: 'assistant', model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'Answer' }] } };
      await process.emit({ ...assistant, uuid: randomUUID() });
      await process.emit(assistant);
      await process.emit({ ...assistant, uuid: randomUUID(), parent_tool_use_id: 'subagent-tool' });
      await process.emit({ ...assistant, uuid: randomUUID(), isReplay: true });
      await process.emit(result(parentId));
      await expect.poll(() => events.filter(event => event.kind === 'turn-rollback-boundary' || event.kind === 'turn-complete'))
        .toEqual([
          expect.objectContaining({ kind: 'turn-rollback-boundary', turnId: 'exact-turn', inputId: 'exact-turn', providerCheckpoint: {
            kind: 'claude_sdk_user_message_id', userMessageId: expect.any(String), assistantMessageId: selected,
          } }),
          expect.objectContaining({ kind: 'turn-complete', turnId: 'exact-turn' }),
        ]);
      const followUpMessageId = randomUUID();
      await expect(runtime.send({ inputIds: ['follow-up-input'], input: { text: 'Follow up' },
        delivery: { kind: 'followUp', turnId: 'follow-up-turn', afterTurnId: 'exact-turn' },
      })).resolves.toMatchObject({ status: 'admitted' });
      const followUpProcess = fixture.processes.at(-1)!;
      await followUpProcess.emit({ ...assistant, uuid: followUpMessageId });
      await followUpProcess.emit(result(parentId));
      await expect.poll(() => events.filter(event => event.kind === 'turn-rollback-boundary' && event.turnId === 'follow-up-turn'))
        .toEqual([expect.objectContaining({ inputId: 'follow-up-input', providerCheckpoint: {
          kind: 'claude_sdk_user_message_id', userMessageId: expect.any(String), assistantMessageId: followUpMessageId,
        } })]);
      await expect(send(runtime, 'failed-turn', 'Another prompt')).resolves.toMatchObject({ status: 'admitted' });
      const nextProcess = fixture.processes.at(-1)!;
      await nextProcess.emit({ ...assistant, uuid: randomUUID() });
      await nextProcess.emit(result(parentId, false));
      await expect.poll(() => events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', turnId: 'failed-turn' }));
      expect(events.filter(event => event.kind === 'turn-rollback-boundary' && event.turnId === 'failed-turn'))
        .toEqual([expect.objectContaining({ providerCheckpoint: { kind: 'claude_sdk_user_message_id', userMessageId: expect.any(String) } })]);
    } finally { await runtime.dispose(); }
  });

  it('refuses malformed checkpoints and Unified Terminal forks before spawning Claude', async () => {
    const sdk = createFixture();
    await expect(sdk.open({ ...forkRequest, source: { ...forkRequest.source,
      target: { turnId: 'exact-turn', providerCheckpoint: 'malformed' },
    } })).rejects.toMatchObject({ code: 'agent_session_fork_unavailable' });
    const unified = createFixture(true);
    await expect(unified.open(forkRequest)).rejects.toThrow('Claude Unified Terminal native fork opening is not yet available');
    expect([...sdk.launches, ...unified.launches]).toEqual([]);
  });

  it('publishes fork as a Session open operation', () => {
    const agent = PLUGIN_MANIFEST.contributes.agents.find(agent => agent.id === 'claude');
    expect(agent?.capabilities.sessions?.open).toContain('fork');
  });
});
