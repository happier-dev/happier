import { expect, it } from 'vitest';
import type {
  AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1, AgentSessionOpenRequest, AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';

import { createClaudeAgentRuntime } from './nativeRuntime.js';
import { createEventsFixture, createPluginContextFixture, createSessionHooksFixture, createTerminalHostFixture } from './engine.testkit.js';

const KEY = 'connection-secret-key';

/** Opens the real Claude runtime. Every way it can start a program is a port here that only records the start. */
async function openFixture(unifiedTerminal: boolean) {
  const starts: (readonly string[])[] = [];
  const terminal = createTerminalHostFixture();
  const boundary = createPluginContextFixture(terminal.service, createEventsFixture().service, {
    sessionHooks: createSessionHooksFixture().service, settingsValues: { claudeUnifiedTerminalEnabled: unifiedTerminal },
  });
  const refuse = (args: readonly string[] | undefined): never => { starts.push(args ?? []); throw new Error('Only the start is observed'); };
  const signal = new AbortController().signal;
  const exec = {
    readEnvironment: () => ({}),
    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'claude-cli' }, executablePath: '/managed/claude' }) },
    run: async ({ args }: { args?: readonly string[] }) => {
      if (args?.includes('--input-format')) return refuse(args);
      starts.push(args ?? []);
      return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode('--effort <level>'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
    },
    spawn: async ({ args }: { args?: readonly string[] }) => refuse(args),
    clients: { spawn: async ({ launch }: { launch: { args?: readonly string[] } }) => refuse(launch.args) },
    agentCli: { checkReadiness: async () => ({ launchable: [{ agentId: 'claude', version: '2.1.358' }] }) },
  };
  const services = { logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, exec, interactions: {} };
  const context = {
    services, signal,
    ui: { confirm: async () => ({ status: 'approved' }), askQuestions: async () => ({ status: 'cancelled' }) },
    session: { id: 'provider-session', services: {
      activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
      features: boundary.features, terminalHost: terminal.service, sessionHooks: createSessionHooksFixture().service,
      transcripts: boundary.agentRuntime.transcripts, accountUsage: boundary.agentRuntime.accountUsage,
      toolExecution: boundary.agentRuntime.toolExecution, workflowActivity: boundary.sessions.current.workflowActivity,
    } },
    workState: { publisher: () => ({ publish: async () => undefined }) },
  } as unknown as AgentSessionRuntimeContext;
  const runtime = await createClaudeAgentRuntime({ plugin: { id: 'happier.agent.claude', version: '0.0.0' }, agent: { id: 'claude' }, signal });
  const launch = {
    cwd: '/tmp/claude-project',
    launchEnvironment: { values: { ANTHROPIC_BASE_URL: 'https://vendor.example.test', ANTHROPIC_API_KEY: KEY }, unset: [] },
    configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'vendor-model', updatedAtMs: 0 },
      permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
    providerBinding: { connectionId: 'pc_vendor', model: { id: 'vendor-model', name: 'Vendor' },
      upstream: { protocol: 'anthropic', normalizedUrl: 'https://vendor.example.test', credential: 'apiKey' },
      materialization: { v: 1, kind: 'spawnEnv' } },
  };
  const openSession = async () => {
    const selected = await runtime.sessions!.resolveTerminalPresentation!({ cwd: launch.cwd,
      requestedHost: unifiedTerminal ? 'tmux' : 'herdr', launchEnvironment: launch.launchEnvironment },
    { settings: services.settings as never, features: boundary.features as never });
    return await runtime.sessions!.open({ ...launch, kind: 'resume', sessionId: 'provider-session', providerSessionId: 'provider-claude',
      runtimeDescriptorV1: selected.runtimeDescriptorV1 } as unknown as AgentSessionOpenRequest, context);
  };
  const send = { inputIds: ['input'], input: { text: 'Hello' }, delivery: { kind: 'newTurn' as const, turnId: 'turn' } };
  return { starts, terminal, services, boundary, signal, context, runtime, launch, openSession, send };
}

type Fixture = Awaited<ReturnType<typeof openFixture>>;

// Every way this Agent starts Claude belongs in this list.
const STARTS: Readonly<Record<string, Readonly<{ unified?: boolean; start(fixture: Fixture): Promise<unknown> }>>> = {
  'a Session turn': { async start({ openSession, send }) {
    const session = await openSession();
    try { await session.send(send); } finally { await session.dispose('session_closed'); }
  } },
  'a Run': { async start({ runtime, launch, services, boundary, signal, send }) {
    const run = await runtime.sessions!.open({ ...launch, kind: 'create', runId: 'run', profile: { pluginId: 'happier.agent.claude', localId: 'default' },
      input: send.input, localInputId: 'input' } as unknown as AgentExecutionRunOpenRequest, {
      scope: { kind: 'execution_run', executionRunId: 'run' }, services, signal, protocols: {},
      executionRun: { id: 'run', services: { hooks: boundary.agentRuntime.sessionHooks, fileFollow: boundary.agentRuntime.transcripts.fileFollow,
        toolExecution: boundary.agentRuntime.toolExecution } },
    } as unknown as AgentExecutionRunRuntimeContextV1);
    try { await run.send(send); } finally { await run.dispose(); }
  } },
  'the terminal of a Session': { async start({ openSession, starts }) {
    const session = await openSession();
    try {
      const prepared = await session.prepareTerminalPresentation!({ modelSelection: null });
      if (prepared.kind === 'terminal_launch') starts.push(prepared.plan.argv);
    } finally { await session.dispose('session_closed'); }
  } },
  'the shared terminal': { unified: true, async start({ openSession, starts, terminal }) {
    const session = await openSession();
    try { await session.prepareTerminalPresentation!({ modelSelection: null }); } finally { await session.dispose('session_closed'); }
    for (const [request] of (terminal.service.createOrAttachHost as unknown as { mock: { calls: [{ launch?: { args?: string[] } }][] } }).mock.calls) {
      starts.push(request.launch?.args ?? []);
    }
  } },
  'the skill list': { async start({ openSession, runtime, context }) {
    const session = await openSession();
    try {
      await runtime.sessions!.catalog!.list({ kind: 'skills' }, { services: context.services, session: { id: 'provider-session' }, signal: context.signal } as never);
    } finally { await session.dispose('session_closed'); }
  } },
  'a terminal without an open Session': { async start({ runtime, launch, starts }) {
    const plan = await runtime.surfaces!.terminal!.resolveLaunch({ sessionId: 'provider-session', cwd: launch.cwd, metadata: {},
      launchEnvironment: launch.launchEnvironment, modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: ProviderConnectionIdSchema.parse('pc_vendor'), modelId: 'vendor-model' } });
    starts.push(plan.argv);
  } },
};

// Other people on the same computer can read the command line of every program.
it.each(Object.keys(STARTS))('keeps the key of a Provider connection off the command line of %s', async name => {
  const { unified = false, start } = STARTS[name]!;
  const fixture = await openFixture(unified);
  const outcome = await start(fixture).then(() => null, (error: unknown) => error);
  expect(JSON.stringify(fixture.starts)).not.toContain(KEY);
  if (name === 'a terminal without an open Session') {
    expect(outcome).toMatchObject({ code: 'claude_provider_requires_session_terminal' });
  } else {
    expect(fixture.starts.some(args => args.includes('--settings')), String(outcome)).toBe(true);
  }
});
