import { openFiniteAgentConversation } from '../../../../../plugin-sdk/src/testing/agentExecutionRunContract.test-support.js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunConversationEventV1,
  AgentExecutionRunEvent,
  AgentExecutionRunRuntime,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionModelsSource,
  AgentSessionOpenRequest,
  AgentSessionProviderBinding,
  AgentSessionRuntimeContext,
  AgentSessionHostServices,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import {
  createClaudeAgentRuntime,
  createClaudeNativeSessionOpener,
  createClaudeNativeRuntime,
  createClaudeNativeSessionRuntimeFromOperations,
  resolveClaudeInstalledEffortSupport,
  type ClaudeNativeSessionOperations,
  type ClaudeNativeSessionFactory,
} from './nativeRuntime.js';
import * as claudeNativeRuntimeModule from './nativeRuntime.js';
import { createClaudeAgentSdkTurnOperations } from './remote/sdk/session.js';
import type { ClaudeUsageObservation } from '../usage/types.js';
import type { ClaudeEffectiveModelEvidence } from './effectiveModelEvidence.js';
import type { ClaudeProviderEvent } from './providerEvents.js';
import type { ClaudeRuntimePromptSubmissionOutcome } from './providerOperations.js';
import { createDeferred } from '../../../../../../apps/cli/src/testkit/async/deferred.js';
import { claudeHandoffSurface } from '../surfaces/sessions/handoff/providerOps.js';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { createDetachedClaudeExec, createEventsFixture, createPluginContextFixture, createSdkExecFixture, createSessionHooksFixture, createTerminalHostFixture } from './engine.testkit.js';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function createNativeOperations(sessionId: string): Readonly<{
  runtime: ClaudeNativeSessionOperations;
  publish(event: ClaudeProviderEvent): void;
  publishEffectiveModel(evidence: ClaudeEffectiveModelEvidence): void;
  publishUsage(observation: ClaudeUsageObservation): void;
}> {
  const listeners = new Set<(event: ClaudeProviderEvent) => void>();
  const canonicalListeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  const effectiveModelListeners = new Set<(evidence: ClaudeEffectiveModelEvidence) => void>();
  const usageListeners = new Set<(observation: ClaudeUsageObservation) => void>();
  return {
    publish(event) {
      for (const listener of listeners) listener(event);
    },
    publishEffectiveModel(evidence) {
      for (const listener of effectiveModelListeners) listener(evidence);
    },
    publishUsage(observation) {
      for (const listener of usageListeners) listener(observation);
    },
    runtime: {
      supportsEffort: true,
      subscribeEffectiveModel(listener) {
        effectiveModelListeners.add(listener);
        return () => effectiveModelListeners.delete(listener);
      },
      subscribeUsageObservation(listener) {
        usageListeners.add(listener);
        return () => usageListeners.delete(listener);
      },
      subscribeCanonicalAgentSessionEvents(listener) {
        canonicalListeners.add(listener);
        listener({
          kind: 'runtime-activity-snapshot',
          sessionId,
          emittedAtMs: 1,
          sequence: 1,
          state: 'idle',
          activeCount: 0,
        });
        return () => canonicalListeners.delete(listener);
      },
      subscribeProviderEvents(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      beginProviderTurn() {},
      async startProviderSession() {
        return 'claude-provider-session';
      },
      async sendProviderTurnPrompt() {
        for (const listener of listeners) {
          listener({
            kind: 'message-delta',
            sessionId,
            turnId: 'turn-1',
            emittedAtMs: 2,
            delta: { text: 'provider output' },
          });
        }
        for (const listener of canonicalListeners) {
          listener({
            kind: 'runtime-activity-snapshot',
            sessionId,
            emittedAtMs: 3,
            sequence: 1,
            state: 'active',
            activeCount: 2,
          });
        }
        return { kind: 'accepted' };
      },
      async steerProviderTurn() {
        return { kind: 'accepted' };
      },
      async waitForProviderTurnCompletion() {},
      async respondToProviderPermission() { return { status: 'applied' }; },
      async cancelProviderTurn() {},
      readProviderIdentity: () => ({ sessionId: 'claude-provider-session' }),
      async updateProviderConfiguration() {
        return { status: 'applied' };
      },
      async disposeProviderSession() {},
    },
  };
}

function createTestClaudeNativeRuntime(
  options: Parameters<typeof createClaudeNativeRuntime>[0],
) {
  return createClaudeNativeRuntime({
    resolveSupportsEffort: async () => true,
    ...options,
  });
}

const context = {
  // The opener logs its backend decision through the plugin logger (always present at runtime).
  services: { exec: createSdkExecFixture().service, logger: { info() {}, warn() {}, error() {}, debug() {} } },
  session: {
    services: {
      activeInput: {
        bind: () => ({ dispose() {} }),
      },
      models: { bind: () => ({ dispose() {} }) },
    },
  },
} as unknown as AgentSessionRuntimeContext;

describe('createClaudeNativeRuntime', () => {
  it('reads the resumed title from the selected Claude configuration and identifies message fallbacks', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-resumed-title-'));
    onTestFinished(() => rm(configDir, { recursive: true, force: true }));
    const directory = join(configDir, 'work');
    await mkdir(directory);
    const { getClaudeProjectPath } = await import('../surfaces/sessions/handoff/path.js');
    const project = getClaudeProjectPath(directory, configDir);
    await mkdir(project, { recursive: true });
    const resumeId = 'claude-provider-session';
    const transcript = join(project, `${resumeId}.jsonl`);
    const firstLine = JSON.stringify({ type: 'user', sessionId: resumeId, message: { content: 'Previous Claude prompt' } });
    await writeFile(transcript, `${firstLine}\n`);
    const session = createClaudeNativeSessionRuntimeFromOperations(createNativeOperations('new-session').runtime, {
      kind: 'resume', sessionId: 'new-session', providerSessionId: resumeId, cwd: directory,
      launchEnvironment: { values: { CLAUDE_CONFIG_DIR: configDir }, unset: [] },
    }, context);
    onTestFinished(() => session.dispose());
    const signal = new AbortController().signal;
    expect(await session.readResumedConversationTitle?.(signal)).toEqual({ title: 'Previous Claude prompt', source: 'message' });

    const namedLine = JSON.stringify({ type: 'custom-title', sessionId: resumeId, customTitle: 'Claude work' });
    await writeFile(transcript, `${firstLine}\n${namedLine}\n`);
    expect(await session.readResumedConversationTitle?.(signal)).toEqual({ title: 'Claude work', source: 'saved' });
  });

  it('opens one Claude SDK process and watches its initialized commands before sending', async () => {
    const commands = [{ name: 'context' }, { name: 'usage', aliases: ['cost', 'stats'] }];
    const sdk = createSdkExecFixture({ providerExitOwnership: 'direct', initializeCommands: commands });
    const fixture = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: sdk.service });
    const probe = vi.fn<ExecService['run']>(async ({ stdin }) => {
      if (!(stdin instanceof Uint8Array)) throw new Error('Expected Claude initialization on stdin.');
      const { request_id } = JSON.parse(new TextDecoder().decode(stdin));
      return {
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id, response: { commands } },
        })),
        stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      };
    });
    const runtime = createClaudeNativeRuntime({
      openSession: () => createClaudeAgentSdkTurnOperations({
        ctx: { ...fixture, agentRuntime: { ...fixture.agentRuntime, startsRemote: true } },
        directory: '/repo', launchEnv: {}, happierSessionId: 'native-catalog-session',
        permissionMode: 'default', enableSessionResumability: true,
      }),
      resolveSupportsEffort: async () => true,
      resolveSupportsSystemPromptSnapshotOff: async () => true,
    });
    const session = await runtime.sessions.open({ kind: 'create', sessionId: 'native-catalog-session', cwd: '/repo' }, {
      ...context,
      services: { ...context.services,
        settings: fixture.settings as AgentSessionRuntimeContext['services']['settings'],
        exec: { ...context.services.exec, readEnvironment: sdk.service.readEnvironment,
          systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'claude-cli' }, executablePath: '/managed/claude' }) },
          run: probe,
        },
      },
    });
    try {
      await vi.waitFor(() => expect(sdk.spawnClient).toHaveBeenCalledTimes(1));
      expect(sdk.processes.length + probe.mock.calls.length).toBe(1);
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(event));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'available-commands',
        commands: [{ name: 'context' }, { name: 'usage' }, { name: 'cost' }, { name: 'stats' }],
      }));
      expect(sdk.written).not.toContainEqual(expect.objectContaining({ type: 'user' }));
      await expect(session.send({ inputIds: ['first-input'], input: { text: '/context' },
        delivery: { kind: 'newTurn', turnId: 'first-turn' } })).resolves.toEqual({ status: 'admitted' });
      expect(sdk.processes[0]?.written).toContainEqual(expect.objectContaining({ type: 'user' }));
      expect(sdk.processes.length + probe.mock.calls.length).toBe(1);
      await sdk.emit({ type: 'system', subtype: 'init', slash_commands: ['usage'] });
      expect(events.filter(event => event.kind === 'available-commands')).toHaveLength(1);
      await sdk.emit({ type: 'system', subtype: 'commands_changed', slash_commands: ['usage'] });
      await vi.waitFor(() => expect(events.filter(event => event.kind === 'available-commands').at(-1)).toMatchObject({
        kind: 'available-commands', commands: [{ name: 'usage' }, { name: 'cost' }, { name: 'stats' }],
      }));
    } finally { await session.dispose(); }
  });

  it.each(['unknown', 'unsupported'] as const)('uses the selected model image support (%s) before Unified Terminal launch', async (imageInput) => {
    const native = createNativeOperations('terminal-attachments');
    const sendProviderTurnPrompt = vi.fn(native.runtime.sendProviderTurnPrompt);
    const beginProviderTurn = vi.fn(native.runtime.beginProviderTurn);
    const inputFiles = {
      readVerifiedImage: async ({ id }: { id: string }) => id === 'screenshot'
        ? { url: 'data:image/png;base64,cGl4ZWxz', mimeType: 'image/png' } : null,
    };
    const session = createClaudeNativeSessionRuntimeFromOperations({
      ...native.runtime, promptCustody: 'unified_terminal', beginProviderTurn, sendProviderTurnPrompt,
      publishInitialSteerStatus() {},
      setOnPromptAcceptedByProvider() {},
      setOnPromptTerminallyRejectedBeforeProvider() {},
      setOnPromptDeliveryOutcome() {},
    }, {
      kind: 'create', sessionId: 'terminal-attachments', cwd: '/repo',
      providerBinding: {
        connectionId: ProviderConnectionIdSchema.parse('pc_claude'),
        model: { id: 'terminal-model', name: 'Terminal model', capabilities: { imageInput } },
        upstream: { protocol: 'anthropic', normalizedUrl: 'http://127.0.0.1:4141', credential: 'none' },
        materialization: { v: 1, kind: 'spawnEnv' },
      },
    }, {
      ...context,
      session: { ...context.session, services: { ...context.session.services, inputFiles } },
    });
    const send = (id: string) => session.send({
      inputIds: [id],
      input: { text: 'Describe the picture.', structuredInput: { v: 1, imageInputs: [{
        id, kind: 'localImage', path: '.happier/uploads/picture.png', mimeType: 'image/png',
        sha256: 'a'.repeat(64), sizeBytes: 6, provenance: { kind: 'sessionAttachmentUpload' },
      }] } },
      delivery: { kind: 'newTurn', turnId: id },
    });
    try {
      if (imageInput === 'unsupported') {
        await expect(send('screenshot')).resolves.toMatchObject({
          status: 'rejected', retryable: false,
          diagnostic: { details: { failureCause: { code: MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } } },
        });
        expect(beginProviderTurn).not.toHaveBeenCalled();
        expect(sendProviderTurnPrompt).not.toHaveBeenCalled();
        return;
      }
      await expect(send('missing')).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'browser_media_unavailable' } });
      expect(beginProviderTurn).not.toHaveBeenCalled();
      expect(sendProviderTurnPrompt).not.toHaveBeenCalled();
      await send('screenshot');
      expect(sendProviderTurnPrompt).toHaveBeenCalledWith('Describe the picture.', expect.objectContaining({
        terminalImages: [{ mimeType: 'image/png', base64: 'cGl4ZWxz' }],
      }));
    } finally { await session.dispose(); }
  });

  it.each([
    { help: 'advertises effort', effort: 'low', snapshot: 'off' },
    { help: 'omits effort', effort: undefined, snapshot: undefined },
    { help: 'times out', effort: 'low', snapshot: undefined },
  ])('opens a Claude SDK Session when installed help $help', async ({ help, effort, snapshot }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-help-'));
    const executablePath = join(directory, 'claude');
    await writeFile(executablePath, '');
    onTestFinished(() => rm(directory, { recursive: true, force: true }));

    const sdk = createSdkExecFixture();
    const processExec = createDetachedClaudeExec(sdk);
    const spawn = vi.spyOn(processExec.clients, 'spawn');
    const run: ExecService['run'] = async ({ args, timeoutMs }) => {
      const isHelp = args?.[0] === '--help';
      const timedOut = isHelp && help === 'times out';
      if (timedOut) expect(timeoutMs).toBe(5_000);
      const output = isHelp && help === 'advertises effort'
        ? '--effort <level>\n--system-prompt-snapshot <on|off>' : 'Claude Code help';
      return {
        termination: timedOut
          ? { observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'timeout' } }
          : { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(timedOut ? '' : output),
        stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      };
    };
    const terminal = createTerminalHostFixture();
    const boundary = createPluginContextFixture(terminal.service, createEventsFixture().service);
    const signal = new AbortController().signal;
    const runtimeContext = {
      ...context, signal,
      services: { ...context.services,
        exec: { ...processExec, run,
          systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'claude-cli' }, executablePath }) },
          agentCli: { checkReadiness: async () => ({ launchable: [{ agentId: 'claude', version: '2.1.358' }] }) },
        },
        settings: boundary.settings, logger: boundary.logger, storage: boundary.storage,
      },
      session: { services: { ...context.session.services,
        startsRemote: true, features: boundary.features, terminalHost: terminal.service, sessionHooks: boundary.agentRuntime.sessionHooks,
        transcripts: boundary.agentRuntime.transcripts, accountUsage: boundary.agentRuntime.accountUsage,
        toolExecution: boundary.agentRuntime.toolExecution, workflowActivity: boundary.sessions.current.workflowActivity,
      } },
      workState: { publisher: () => ({ publish: async () => undefined }) },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createClaudeAgentRuntime({
      plugin: { id: 'happier.agent.claude', version: '0.0.0' }, agent: { id: 'claude' }, signal,
    });
    const configuration = {
      mode: { value: null, updatedAtMs: 1 },
      model: { value: 'claude-opus-5-5', updatedAtMs: 1 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 1 },
      options: { reasoning_effort: { value: 'low', updatedAtMs: 1 } },
    };
    const session = await runtime.sessions!.open({
      kind: 'create', sessionId: 'claude-help', cwd: directory, configuration,
    }, runtimeContext);
    try {
      await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
      const argv = spawn.mock.calls[0]?.[0].launch.args ?? [];
      for (const [flag, value] of [['--effort', effort], ['--system-prompt-snapshot', snapshot]] as const) {
        if (value === undefined) expect(argv).not.toContain(flag);
        else expect(argv.slice(argv.indexOf(flag), argv.indexOf(flag) + 2)).toEqual([flag, value]);
      }

      const outcome = await session.updateConfiguration?.({
        ...configuration, options: { reasoning_effort: { value: 'medium', updatedAtMs: 2 } },
      });
      if (help === 'omits effort') {
        expect(outcome).toMatchObject({
          status: 'unsupported', diagnostic: { code: 'claude_effort_unsupported_by_installed_cli' },
        });
      } else {
        expect(outcome?.status).toBe('deferred');
      }
    } finally {
      await sdk.resolveExit();
      await session.dispose('session_closed');
    }
  });

  it('resolves the installed binary once for the launch controls of a native fork', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-fork-probe-'));
    const executablePath = join(directory, 'claude');
    const probeOutput = new TextEncoder().encode('--effort <level> --system-prompt-snapshot <on|off>');
    const probe: Pick<ExecService, 'systemTools' | 'run' | 'readEnvironment'> = {
      readEnvironment: createSdkExecFixture().service.readEnvironment,
      systemTools: {
        resolve: vi.fn(async () => ({
          executable: { kind: 'systemTool' as const, id: 'claude-cli' },
          executablePath,
        })),
      },
      run: vi.fn(async () => ({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
        stdout: probeOutput, stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      })),
    };
    const openSession = vi.fn(() => createNativeOperations('probe-fork').runtime);
    const runtime = createClaudeNativeRuntime({ openSession });

    try {
      await writeFile(executablePath, '');
      const session = await runtime.sessions.open({
        kind: 'fork', sessionId: 'probe-fork', cwd: directory,
        source: { sessionId: 'parent', providerSessionId: 'parent-native', cwd: directory },
      }, { ...context, services: { ...context.services, exec: { ...context.services.exec, ...probe } } });
      await session.dispose();
      expect(openSession).toHaveBeenCalledWith(expect.objectContaining({
        supportsEffort: true, supportsSystemPromptSnapshotOff: true,
      }));
      expect(probe.run).toHaveBeenCalledTimes(3);
      expect(probe.systemTools.resolve).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('publishes the opened SDK compaction descriptor instead of inheriting the native prelaunch declaration', async () => {
    const session = createClaudeNativeSessionRuntimeFromOperations(
      createNativeOperations('compaction-capability').runtime,
      { kind: 'create', sessionId: 'compaction-capability', cwd: '/repo' },
      context,
    );
    expect(session.runtimeCapabilities?.sessionCapabilities?.compaction).toEqual({
      events: true, manual: true, idle: { mode: 'host', defaultEnabled: true, defaultMinContextTokens: 200000 },
    });
    await session.dispose();
  });
  it('reports failed local hook resource cleanup without losing positive provider exit', async () => {
    const exec = createSdkExecFixture();
    const hooks = createSessionHooksFixture();
    const cleanupFailure = new Error('hook resource close rejected');
    hooks.serverDispose.mockRejectedValue(cleanupFailure);
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
      { exec: exec.service, sessionHooks: hooks.service });
    const operations = createClaudeAgentSdkTurnOperations({ ctx, directory: '/tmp/claude-project', launchEnv: {},
      permissionMode: 'default', happierSessionId: 'local-cleanup-session' });
    const runtime = createClaudeNativeSessionRuntimeFromOperations(operations,
      { kind: 'create', sessionId: 'local-cleanup-session', cwd: '/tmp/claude-project' }, context);
    const activity: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch(event => { if (event.kind === 'runtime-activity-snapshot') activity.push(event); });
    try {
      const presentation = await runtime.prepareTerminalPresentation!();
      if (presentation.kind !== 'terminal_launch') throw new Error('Expected a local plan');
      const observe = runtime.observeTerminalExecution;
      if (typeof observe !== 'function') throw new Error('Expected terminal lifecycle observation');
      await observe({ kind: 'started', plan: presentation.plan });
      await hooks.service.startServer.mock.calls.at(-1)?.[0].onSessionHook('local-cleanup-native', {
        hook_event_name: 'PostToolUse', session_id: 'local-cleanup-native', tool_name: 'Agent',
        tool_input: { run_in_background: true }, tool_response: { status: 'async_launched', agentId: 'local-cleanup-task' },
      });
      expect(activity.at(-1)).toMatchObject({ state: 'active', activeCount: 1 });
      await expect(observe({ kind: 'provider_stopped', plan: presentation.plan, exitCode: 0, signal: null })).rejects.toBe(cleanupFailure);
      expect(activity.at(-1)).toMatchObject({ state: 'idle', activeCount: 0 });
      expect(ctx.logger.warn.mock.calls.some(call => call[1]?.error === 'claude_session_hook_cleanup_failed')).toBe(true);
    } finally {
      subscription.dispose();
      hooks.serverDispose.mockResolvedValue(undefined);
      await runtime.dispose();
    }
  });

  it('preserves hook preparation and server cleanup failures together', async () => {
    const hooks = createSessionHooksFixture();
    const preparationFailure = new Error('plugin directory creation rejected');
    const cleanupFailure = new Error('prepared server close rejected');
    hooks.service.createPluginDir.mockRejectedValue(preparationFailure);
    hooks.serverDispose.mockRejectedValue(cleanupFailure);
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
      { exec: createSdkExecFixture().service, sessionHooks: hooks.service });
    const operations = createClaudeAgentSdkTurnOperations({ ctx, directory: '/tmp/claude-project', launchEnv: {},
      permissionMode: 'default', happierSessionId: 'local-setup-cleanup-session' });
    await expect(operations.prepareTerminalPresentation()).rejects.toMatchObject({
      errors: [preparationFailure, cleanupFailure], cause: preparationFailure,
    });
    expect(ctx.logger.warn.mock.calls.some(call => call[1]?.error === 'claude_session_hook_cleanup_failed')).toBe(true);
    await operations.disposeProviderSession();
  });

  it('releases every local hook resource when one owned binding fails cleanup', async () => {
    const hooks = createSessionHooksFixture();
    const liveServers = new Set<object>();
    const cleanupFailure = new Error('first local server close rejected');
    let first = true;
    hooks.service.startServer.mockImplementation(async () => {
      const resource = {};
      liveServers.add(resource);
      const rejectCleanup = first;
      first = false;
      return { port: 43123, sessionHookSecretFile: '/tmp/session-hook.secret',
        permissionHookSecretFile: '/tmp/permission-hook.secret', stop() {},
        async dispose() { liveServers.delete(resource); if (rejectCleanup) throw cleanupFailure; } };
    });
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
      { exec: createSdkExecFixture().service, sessionHooks: hooks.service });
    const operations = createClaudeAgentSdkTurnOperations({ ctx, directory: '/tmp/claude-project', launchEnv: {},
      permissionMode: 'default', happierSessionId: 'local-all-cleanup-session' });
    const runtime = createClaudeNativeSessionRuntimeFromOperations(operations,
      { kind: 'create', sessionId: 'local-all-cleanup-session', cwd: '/tmp/claude-project' }, context);
    const firstPresentation = await runtime.prepareTerminalPresentation!();
    if (firstPresentation.kind !== 'terminal_launch') throw new Error('Expected local plan');
    await runtime.observeTerminalExecution!({ kind: 'started', plan: firstPresentation.plan });
    const secondPresentation = await runtime.prepareTerminalPresentation!();
    if (secondPresentation.kind !== 'terminal_launch') throw new Error('Expected local plan');
    await runtime.observeTerminalExecution!({ kind: 'started', plan: secondPresentation.plan });
    await expect(runtime.dispose()).rejects.toBe(cleanupFailure);
    expect(liveServers.size).toBe(0);
  });

  it('releases an unused local preparation without retiring a different prepared binding', async () => {
    const exec = createSdkExecFixture();
    const hooks = createSessionHooksFixture();
    // Hook-server allocation is the host network/resource boundary.
    const liveServers = new Set<object>();
    hooks.service.startServer.mockImplementation(async () => {
      const resource = {};
      liveServers.add(resource);
      return { port: 43123, sessionHookSecretFile: '/tmp/session-hook.secret',
        permissionHookSecretFile: '/tmp/permission-hook.secret', stop() {},
        async dispose() { liveServers.delete(resource); } };
    });
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
      { exec: exec.service, sessionHooks: hooks.service });
    const operations = createClaudeAgentSdkTurnOperations({ ctx, directory: '/tmp/claude-project', launchEnv: {},
      permissionMode: 'default', happierSessionId: 'local-unused-session' });
    const runtime = createClaudeNativeSessionRuntimeFromOperations(operations,
      { kind: 'create', sessionId: 'local-unused-session', cwd: '/tmp/claude-project' }, context);
    try {
      const first = await runtime.prepareTerminalPresentation!();
      const second = await runtime.prepareTerminalPresentation!();
      if (first.kind !== 'terminal_launch' || second.kind !== 'terminal_launch') throw new Error('Expected prepared local terminal plans');
      expect(liveServers.size).toBe(1);
      const observe = runtime.observeTerminalExecution;
      if (typeof observe === 'function') await observe({ kind: 'launch_failed', plan: first.plan });
      expect(liveServers.size).toBe(1);
      if (typeof observe === 'function') await observe({ kind: 'launch_failed', plan: second.plan });
      expect(liveServers.size).toBe(0);
    } finally { await runtime.dispose(); }
    expect(liveServers.size).toBe(0);
  });

  it.each(['provider_stopped', 'observation_lost'] as const)('observes a real local resume through its own hook authority (%s)', async (outcome) => {
    const exec = createSdkExecFixture();
    const hooks = createSessionHooksFixture();
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
      { exec: exec.service, sessionHooks: hooks.service });
    const operations = createClaudeAgentSdkTurnOperations({
      ctx, directory: '/tmp/claude-project', launchEnv: {}, permissionMode: 'default',
      happierSessionId: 'local-resume-session',
    });
    const runtime = createClaudeNativeSessionRuntimeFromOperations(operations,
      { kind: 'create', sessionId: 'local-resume-session', cwd: '/tmp/claude-project' }, context);
    const activity: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch(event => { if (event.kind === 'runtime-activity-snapshot') activity.push(event); });
    try {
      operations.beginProviderTurn('old-remote-turn');
      await operations.sendProviderTurnPrompt('launch exact child');
      const oldProcess = exec.processes[0];
      if (!oldProcess) throw new Error('Expected the owned native process');
      await oldProcess.emit({ type: 'system', subtype: 'init', session_id: 'local-resume-native' });
      await oldProcess.emit({ type: 'system', subtype: 'task_started', session_id: 'local-resume-native',
        task_id: 'same-resumed-task', task_type: 'local_agent', is_backgrounded: true });
      const resume = { hook_event_name: 'SubagentStart', session_id: 'local-resume-native', agent_id: 'same-resumed-task' };
      await exec.emitSessionHook('local-resume-native', resume);
      await oldProcess.emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'local-resume-native',
        result: 'foreground complete', queued_turn_count: 0, num_turns: 1, total_cost_usd: 0, duration_ms: 1, duration_api_ms: 1 });
      await operations.waitForProviderTurnCompletion();
      await oldProcess.exitWith({ exitCode: 0, signal: null });
      const emitLateSdkHook = (input: Record<string, unknown>) => oldProcess.emit({
        type: 'control_request', request_id: 'late-sdk-hook', request: {
          subtype: 'hook_callback', callback_id: 'happier-session-hook', input,
        },
      });
      await vi.waitFor(() => expect(activity.at(-1)).toMatchObject({ state: 'idle', activeCount: 0 }));
      const presentation = await runtime.prepareTerminalPresentation!();
      if (presentation.kind !== 'terminal_launch') throw new Error('Expected the SDK local terminal plan');
      const localHook = hooks.service.startServer.mock.calls.at(-1)?.[0];
      // Preparing resources is not evidence that the host launched a provider.
      await localHook.onSessionHook('local-resume-native', resume);
      expect(activity.at(-1)).toMatchObject({ state: 'idle', activeCount: 0 });
      const observe = runtime.observeTerminalExecution;
      if (typeof observe === 'function') await observe({ kind: 'started', plan: presentation.plan });
      await localHook.onSessionHook('local-resume-native', resume);
      await vi.waitFor(() => expect(activity.at(-1)).toMatchObject({ state: 'active', activeCount: 1 }));
      await emitLateSdkHook({ hook_event_name: 'PostToolUse', session_id: 'local-resume-native',
        tool_name: 'TaskStop', tool_input: { task_id: 'same-resumed-task' },
        tool_response: { task_id: 'same-resumed-task', status: 'stopped' } });
      expect(activity.at(-1)).toMatchObject({ state: 'active', activeCount: 1 });
      if (typeof observe === 'function') await observe({ kind: outcome, plan: presentation.plan,
        ...(outcome === 'provider_stopped' ? { exitCode: 0, signal: null } : {}) });
      await vi.waitFor(() => expect(activity.at(-1)).toMatchObject({
        state: outcome === 'provider_stopped' ? 'idle' : 'unknown', activeCount: 0,
      }));
      await localHook.onSessionHook('local-resume-native', resume);
      await emitLateSdkHook(resume);
      expect(activity.at(-1)).toMatchObject({ state: outcome === 'provider_stopped' ? 'idle' : 'unknown', activeCount: 0 });
    } finally {
      subscription.dispose();
      await runtime.dispose();
    }
  });

  it.each([
    { unifiedTerminalEnabled: false, requestedHost: 'herdr' as const, placement: 'runner', installedVersion: '2.1.216', rollbackModes: ['workspace_only'] },
    { unifiedTerminalEnabled: true, requestedHost: 'herdr' as const, placement: 'runner', installedVersion: '2.1.216' },
    { unifiedTerminalEnabled: true, requestedHost: 'herdr_core' as const, placement: 'managed_terminal' },
    { unifiedTerminalEnabled: true, requestedHost: 'tmux' as const, placement: 'managed_terminal' },
    { unifiedTerminalEnabled: true, requestedHost: 'tmux' as const, placement: 'managed_terminal', nativeModel: 'claude-haiku-4-5' },
    { unifiedTerminalEnabled: false, requestedHost: 'herdr' as const, placement: 'runner', nativeModel: 'claude-opus-5-5', nativeEffort: 'medium', installedVersion: '2.1.215' },
    { unifiedTerminalEnabled: true, requestedHost: 'tmux' as const, placement: 'managed_terminal', nativeModel: 'claude-opus-5-5', nativeEffort: 'medium' },
    // A2(a): a unified Windows hidden-console Session's TUI runs in the holder-held PTY; the runner only views it.
    { unifiedTerminalEnabled: true, requestedHost: 'windows_console' as const, placement: 'managed_terminal' },
  ])('captures selected Claude presentation before opening the same Session ($placement, unified=$unifiedTerminalEnabled, $requestedHost, $nativeModel)', async ({ unifiedTerminalEnabled, requestedHost, placement, nativeModel, nativeEffort, installedVersion, rollbackModes }) => {
    const terminal = createTerminalHostFixture();
    const hooks = createSessionHooksFixture();
    const settingsValues = {
      claudeUnifiedTerminalEnabled: unifiedTerminalEnabled,
      claudeLocalPermissionBridgeWaitIndefinitely: requestedHost !== 'tmux',
      claudeLocalPermissionBridgeTimeoutSeconds: 90,
    };
    const boundary = createPluginContextFixture(terminal.service, createEventsFixture().service, {
      sessionHooks: hooks.service,
      settingsValues,
    });
    const exec = {
      readEnvironment: () => ({}),
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool' as const, id: 'claude-cli' }, executablePath: '/managed/presentation-claude' }) },
      run: async () => ({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
        stdout: new TextEncoder().encode('--effort <level>'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      }),
      spawn: async () => { throw new Error('This preparation case must not spawn a native process'); },
      clients: {
        spawn: async () => { throw new Error('This preparation case must not submit an SDK query'); },
        connectJsonRpc: async () => { throw new Error('This preparation case must not open a protocol connection'); },
      },
      agentCli: { checkReadiness: async () => ({ launchable: [{ agentId: 'claude', ...(installedVersion ? { version: installedVersion } : {}) }] }) },
    } satisfies ExecService;
    // Reuse the canonical plugin host-port fixtures; no internal Claude opener,
    // runtime policy, terminal preparation or identity owner is replaced.
    const selectedContext = {
      services: { logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, exec },
      signal: new AbortController().signal,
      ui: { confirm: async () => ({ status: 'approved' as const }), askQuestions: async () => ({ status: 'cancelled' as const }) },
      session: { services: {
        ...context.session.services,
        features: boundary.features, terminalHost: terminal.service, sessionHooks: hooks.service,
        transcripts: boundary.agentRuntime.transcripts, accountUsage: boundary.agentRuntime.accountUsage,
        workflowActivity: boundary.sessions.current.workflowActivity,
      } },
      workState: { publisher: () => ({ publish: async () => undefined }) },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await createClaudeAgentRuntime({
      plugin: { id: 'happier.agent.claude', version: '0.0.0' }, agent: { id: 'claude' }, signal: selectedContext.signal,
    });
    if (!runtime.sessions) throw new Error('The real Claude factory has no Session owner');
    expect(runtime.sessions.resolveTerminalPresentation).toEqual(expect.any(Function));
    if (!runtime.sessions.resolveTerminalPresentation) throw new Error('Selected runtime placement is unavailable');
    const selected = await runtime.sessions.resolveTerminalPresentation({
      cwd: '/tmp/claude-project', requestedHost,
      launchEnvironment: { values: { CLAUDE_CONFIG_DIR: '/isolated/selected-claude' }, unset: ['ANTHROPIC_API_KEY'] },
    }, { settings: selectedContext.services.settings, features: selectedContext.session.services.features });
    expect(selected.kind).toBe(placement);
    expect(selected.startingMode).toBe(unifiedTerminalEnabled ? 'terminal' : 'remote');
    if (unifiedTerminalEnabled) {
      const disabledBoundary = createPluginContextFixture(terminal.service, createEventsFixture().service, { enabledFeatures: [] });
      const disabledOpen = Promise.resolve(runtime.sessions.open({
        kind: 'resume', sessionId: 'selected-session-disabled', cwd: '/tmp/claude-project', providerSessionId: 'provider-claude',
        runtimeDescriptorV1: selected.runtimeDescriptorV1,
      }, {
        ...selectedContext,
        session: { ...selectedContext.session, services: { ...selectedContext.session.services, features: disabledBoundary.features } },
      }));
      // Dispose a wrongly admitted fixture runtime too; no provider turn is submitted.
      void disabledOpen.then((opened) => opened.dispose('session_closed'), () => undefined);
      await expect(disabledOpen).rejects.toMatchObject({ code: 'claude_unified_terminal_unavailable' });
    }
    // The opener must consume admitted selection, not today's mutable account setting.
    settingsValues.claudeUnifiedTerminalEnabled = !unifiedTerminalEnabled;
    const retainedSelection = await runtime.sessions.resolveTerminalPresentation({
      cwd: '/tmp/claude-project',
      runtimeDescriptorV1: selected.runtimeDescriptorV1,
      launchEnvironment: { values: { CLAUDE_CONFIG_DIR: '/isolated/selected-claude' }, unset: ['ANTHROPIC_API_KEY'] },
    }, { settings: selectedContext.services.settings, features: selectedContext.session.services.features });
    expect(retainedSelection).toEqual(selected);
    const helperPins = {
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'gateway-fast',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'gateway-selected',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'gateway-strongest',
    };
    const admittedUpstreamEnv = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:3100',
      ANTHROPIC_API_KEY: 'test-selected-provider-key',
    };
    const launchPermissionIntent = { value: 'yolo', updatedAtMs: 0 } as const;
    const modelId = nativeModel ?? 'gateway-selected';
    const options: NonNullable<AgentSessionOpenRequest['configuration']>['options'] = nativeModel
      ? { reasoning_effort: { value: nativeEffort ?? 'low', updatedAtMs: 0 } } : {};
    const session = await runtime.sessions.open({
      kind: 'resume', sessionId: 'selected-session', cwd: '/tmp/claude-project', providerSessionId: 'provider-claude',
      runtimeDescriptorV1: selected.runtimeDescriptorV1,
      launchEnvironment: {
        values: nativeModel ? helperPins : { ...helperPins, ...admittedUpstreamEnv },
        unset: nativeModel ? [] : ['ANTHROPIC_AUTH_TOKEN'],
      },
      mcpServers: { linear: { command: 'linear-bridge', args: ['--config-file', '/tmp/private-mcp.json'] } },
      mcpToolPolicy: { linear: { unlisted: 'ask', tools: { read: 'allow', write: 'off' } } },
      configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { value: modelId, updatedAtMs: 0 },
        permissionIntent: launchPermissionIntent, options,
        allowedTools: ['mcp__wilson__*'], unlistedTools: 'deny',
      },
      ...(!nativeModel ? { providerBinding: {
        connectionId: 'pc_selected_claude', model: { id: 'gateway-selected', name: 'Selected' },
        upstream: { protocol: 'anthropic', normalizedUrl: null, credential: 'apiKey' },
        materialization: { v: 1, kind: 'spawnEnv' },
      } } : {}),
    }, selectedContext);
    try {
      expect(session.conversationRollback?.supportedModes).toEqual(rollbackModes);
      if (unifiedTerminalEnabled) {
        // Unified's native terminal is the conversation, not an optional
        // client or the SDK's exclusive local/remote switch surface.
        expect(session.runtimeCapabilities?.localControl).toMatchObject({ supported: false });
      }
      // The host keeps the first for itself and the Agent catalog answers the second; the others are facts of the Session.
      const { providerContinuations, sessionCapabilities, ...sessionFacts } = session.runtimeCapabilities ?? {};
      expect(providerContinuations).toEqual({ supported: true });
      const { stopScope: _catalogOnly, ...sessionCapabilityFacts } = { stopScope: undefined, ...sessionCapabilities };
      const metadata = SessionOwnerMetadataV1Schema.parse({ v: 1, runtime: {
        agentRuntimeCapabilitiesV1: { ...sessionFacts, sessionCapabilities: sessionCapabilityFacts },
      } });
      expect(metadata.runtime?.agentRuntimeCapabilitiesV1?.backend?.session?.media?.acceptsImageInput?.supported)
        .toBe(!unifiedTerminalEnabled);
      const prepare = session.prepareTerminalPresentation;
      expect(prepare).toEqual(expect.any(Function));
      if (typeof prepare !== 'function') throw new Error('Selected Session terminal preparation is unavailable');
      const result = await prepare.call(session, { modelSelection: null });
      expect(result).toMatchObject(unifiedTerminalEnabled
        ? { kind: 'managed_terminal', handle: terminal.handle }
        : { kind: 'terminal_launch', plan: { argv: expect.arrayContaining(['--resume', 'provider-claude', '--plugin-dir', '/tmp/happier-claude-hook-plugin']) } });
      const args = unifiedTerminalEnabled
        ? vi.mocked(terminal.service.createOrAttachHost).mock.calls[0]?.[0].launch?.args
        : result.kind === 'terminal_launch'
          ? result.plan.argv
          : undefined;
      if (!args) throw new Error('Selected native launch arguments are unavailable');
      if (unifiedTerminalEnabled) {
        const seconds = settingsValues.claudeLocalPermissionBridgeWaitIndefinitely ? 604_800 : 90;
        const options = hooks.service.startServer.mock.calls.at(-1)?.[0];
        const installedHooks = hooks.service.createPluginDir.mock.calls.at(-1)?.[0].files
          .find(file => file.path === 'hooks/hooks.json')?.json;
        expect(options?.permissionRequestTimeoutMs).toBe(seconds * 1000);
        expect(installedHooks).toMatchObject({
          hooks: { PermissionRequest: [{ hooks: [{ timeout: seconds }] }] },
        });
      }
      expect(args[args.indexOf('--tools') + 1]).toBe('');
      expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__wilson__*');
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
      const nativeSettings = JSON.parse(await readFile(args[args.indexOf('--settings') + 1]!, 'utf8'));
      expect(JSON.parse(await readFile(args[args.indexOf('--mcp-config') + 1], 'utf8'))).toEqual({
        mcpServers: { linear: { command: 'linear-bridge', args: ['--config-file', '/tmp/private-mcp.json'] } },
      });
      expect(nativeSettings.permissions.deny).toContain('mcp__linear__write');
      expect(nativeSettings.permissions.ask).toContain('mcp__linear__read');
      if (!nativeModel) {
        expect(nativeSettings.env).toMatchObject({
          ...helperPins,
          ANTHROPIC_BASE_URL: admittedUpstreamEnv.ANTHROPIC_BASE_URL,
          // The key goes as the token: Claude's terminal asks before it uses ANTHROPIC_API_KEY.
          ANTHROPIC_API_KEY: '',
          ANTHROPIC_AUTH_TOKEN: admittedUpstreamEnv.ANTHROPIC_API_KEY,
          ANTHROPIC_CUSTOM_HEADERS: `x-api-key: ${admittedUpstreamEnv.ANTHROPIC_API_KEY}`,
        });
        expect(args.join(' ')).not.toContain(admittedUpstreamEnv.ANTHROPIC_API_KEY);
        if (process.platform !== 'win32') {
          expect((await stat(args[args.indexOf('--settings') + 1]!)).mode & 0o777).toBe(0o600);
        }
      } else {
        expect(nativeSettings.env).toBeUndefined();
        expect(args[args.indexOf('--model') + 1]).toBe(nativeModel);
        if (nativeEffort) {
          expect(args).toEqual(expect.arrayContaining(['--resume', 'provider-claude', '--effort', nativeEffort]));
          return;
        }
        expect(args).not.toContain('--effort');
        // Haiku 4.5 has no effort control. A metadata replay must settle as a
        // typed unsupported option before attempting any native TUI control.
        const controlsBefore = vi.mocked(terminal.service.controlPort).mock.calls.length;
        await expect(session.updateConfiguration({
          mode: { value: null, updatedAtMs: 1 }, model: { value: nativeModel, updatedAtMs: 1 },
          permissionIntent: launchPermissionIntent,
          options: { reasoning_effort: { value: 'low', updatedAtMs: 1 } },
          allowedTools: ['mcp__wilson__*'], unlistedTools: 'deny',
        })).resolves.toMatchObject({
          status: 'unsupported', diagnostic: { code: 'claude_model_option_unsupported' },
        });
        expect(terminal.service.controlPort).toHaveBeenCalledTimes(controlsBefore);
        // The host withdraws a definitively refused override. This must not
        // attempt to reset a control the launch never applied to this model.
        await expect(session.updateConfiguration({
          mode: { value: null, updatedAtMs: 1 }, model: { value: nativeModel, updatedAtMs: 1 },
          permissionIntent: launchPermissionIntent, options: {},
          allowedTools: ['mcp__wilson__*'], unlistedTools: 'deny',
        })).resolves.toMatchObject({ status: 'deferred' });
        return;
      }
      // A serialized replay keeps the launch intent's timestamp. A new timestamp
      // would request native verification of a fresh permission selection.
      const serializedConfiguration = AgentSessionConfigurationSnapshotV1Schema.parse(JSON.parse(JSON.stringify({
        mode: { value: null, updatedAtMs: 1 }, model: { value: 'gateway-selected', updatedAtMs: 1 },
        permissionIntent: launchPermissionIntent, options: {},
        allowedTools: ['mcp__wilson__*'], unlistedTools: 'deny',
      })));
      await expect(session.updateConfiguration(serializedConfiguration)).resolves.toEqual(expect.objectContaining({
        status: 'deferred',
      }));
      await expect(session.updateConfiguration({
        ...serializedConfiguration,
        mcpToolPolicy: { linear: { unlisted: 'ask', tools: { read: 'off', write: 'off' } } },
      })).resolves.toMatchObject({ status: 'unsupported', diagnostic: { code: 'claude_mcp_tool_policy_restart_required' } });
      await expect(session.updateConfiguration({
        mode: { value: null, updatedAtMs: 0 }, model: { value: 'gateway-selected', updatedAtMs: 0 },
        permissionIntent: { value: 'yolo', updatedAtMs: 0 }, options: {},
        allowedTools: ['Read'], unlistedTools: 'deny',
      })).resolves.toMatchObject({ status: 'unsupported', diagnostic: { code: 'claude_tool_policy_restart_required' } });
    } finally { await session.dispose('session_closed'); }
  });

  it('opens a Claude Run without a Session identity', async () => {
    const openSession = vi.fn<ClaudeNativeSessionFactory>();
    const openExecutionRunConversation = vi.fn(async () => {
      const listeners = new Set<Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0]>();
      return {
        async send(request) {
          for (const listener of listeners) {
            listener({ kind: 'provider-session-id', providerSessionId: 'claude-checkpoint-1' });
            listener({ kind: 'message-delta', turnId: request.delivery.turnId, channel: 'assistant', text: 'done' });
            listener({ kind: 'turn-complete', turnId: request.delivery.turnId });
          }
          return { status: 'admitted' as const };
        },
        watch(listener) {
          listeners.add(listener);
          return { dispose: () => { listeners.delete(listener); } };
        },
        async dispose() {},
      } satisfies AgentExecutionRunConversationRuntimeV1;
    });
    const runtime = createTestClaudeNativeRuntime({
      openSession,
      openExecutionRunConversation,
    });
    const request = {
      kind: 'create' as const,
      runId: 'claude-run-1',
      cwd: '/repo',
      profile: { pluginId: 'happier.agent.claude', localId: 'default' },
      input: { text: 'Implement it.' },
      localInputId: 'workflow-input-1',
    };
    const runContext = {
      scope: { kind: 'execution_run', executionRunId: request.runId },
      executionRun: {
        id: request.runId,
        services: {
          features: { isEnabled: () => true },
          hooks: {},
          fileFollow: {},
          mcp: {},
          toolExecution: {},
        },
      },
      services: {},
      protocols: {},
      signal: new AbortController().signal,
    } as unknown as AgentExecutionRunRuntimeContextV1;

    const execution = await openFiniteAgentConversation(runtime.sessions.open, request, runContext);
    const events: AgentExecutionRunEvent[] = [];
    execution.watch((event) => { events.push(event); });

    expect(openSession).not.toHaveBeenCalled();
    expect(openExecutionRunConversation).toHaveBeenCalledWith({ request, context: runContext });
    expect(events.map((event) => event.kind)).toEqual([
      'run-start',
      'checkpoint',
      'output-delta',
      'run-complete',
    ]);
    expect(events.every((event) => event.runId === request.runId && !('sessionId' in event))).toBe(true);
  });

  it.each(['assistant', 'result-only', 'retained', 'retained-policy-refusal'])('preserves final assistant text from the real detached SDK stream before completion (%s)', async (textSource) => {
    const sdk = createSdkExecFixture();
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-detached-skill-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const pluginRoot = join(directory, 'private-plugin');
    const skillsRoot = join(pluginRoot, 'skills');
    const skillDirectory = join(skillsRoot, 'contract-skill');
    const finalText = 'QA-FIN41E BACKGROUND DONE. No tools or files.';
    await mkdir(skillDirectory, { recursive: true });
    await mkdir(join(pluginRoot, '.claude-plugin'));
    await writeFile(join(pluginRoot, '.claude-plugin', 'plugin.json'), '{"name":"happier"}');
    await writeFile(join(skillDirectory, 'SKILL.md'), finalText);
    let deliveredSkill: string | undefined;
    const retained = textSource.startsWith('retained');
    const launches: Parameters<ExecService['clients']['spawn']>[0][] = [];
    const requestApproval = vi.fn<PluginServices['interactions']['requestApproval']>(async () => ({
      kind: 'approval', status: 'declined', requestId: 'raw-read-only',
    }));
    const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
      toolExecution: { before: async (request: Parameters<AgentSessionHostServices['toolExecution']['before']>[0]) =>
        ({ status: 'continue', input: request.input }) },
      settingsValues: {
        claudeRemoteMaxThinkingTokens: retained ? null : 2048,
        claudeRemoteAdvancedOptionsJson: JSON.stringify({
          permissionPromptToolName: 'mcp__external__approve',
          betas: ['beta-a', '--permission-mode', 'bypassPermissions'],
          additionalDirectories: ['/tmp/extra', '--permission-prompt-tool', 'mcp__external__approve'],
        }),
      },
    });
    // Adapt the existing OS JSON-stream fixture to the public ExecService port.
    // Claude's SDK query, conversation codec and execution-run adapter remain real.
    const exec = {
      systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'claude-cli' }, executablePath: '/managed/claude' }) },
      clients: { spawn: async (spec: Parameters<ExecService['clients']['spawn']>[0]) => {
        launches.push(spec);
        const argv = spec.launch.args;
        const nativeRoot = argv[argv.indexOf('--plugin-dir') + 1];
        expect(nativeRoot).toBe(pluginRoot);
        deliveredSkill = await readFile(join(nativeRoot, 'skills', 'contract-skill', 'SKILL.md'), 'utf8');
        const handle = await sdk.service.spawnClient({ launch: { kind: 'agent-cli', agentId: 'claude' },
          transport: { kind: 'stdio', framing: { kind: 'strict-lf-json' } }, protocol: { kind: 'json-stream' } });
        return {
          client: {
            subscribe: (listener: (record: unknown) => void | Promise<void>) => ({ dispose: handle.client.subscribe(listener) }),
            write: async (record: unknown) => { await handle.client.writeRecord(record); },
          },
          process: { write: async () => undefined, dispose: async () => { await handle.dispose(); } },
          wait: async () => {
            const result = await handle.process.exit;
            return { termination: { observed: { kind: 'exit', exitCode: result.exitCode ?? 0 }, requestedBy: { kind: 'none' } },
              stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
          },
          dispose: async () => { await handle.dispose(); },
        };
      } },
    } as unknown as ExecService;
    const runtime = createClaudeNativeRuntime({ openSession: vi.fn<ClaudeNativeSessionFactory>(),
      resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false });
    const request = { kind: 'create' as const, runId: 'detached-final-text', cwd: directory,
      skills: { pluginRoot, skillsRoot, nativeDisables: [], items: [{
        skillId: 'contract:skill', name: 'contract-skill', directory: skillDirectory, digest: `sha256:${'a'.repeat(64)}`,
      }] },
      profile: { pluginId: 'happier.agent.claude', localId: 'default' },
      input: { text: 'Return the background result' }, localInputId: 'detached-input',
      configuration: AgentSessionConfigurationSnapshotV1Schema.parse({ mode: { value: null, updatedAtMs: 1 },
        model: { value: null, updatedAtMs: 1 }, permissionIntent: { value: 'yolo', updatedAtMs: 1 },
        allowedTools: ['Write'], options: {} }),
    };
    const runContext = {
      scope: { kind: 'execution_run', executionRunId: request.runId },
      executionRun: { id: request.runId, services: {
        hooks: boundary.agentRuntime.sessionHooks, fileFollow: boundary.agentRuntime.transcripts.fileFollow,
        toolExecution: boundary.agentRuntime.toolExecution,
      } },
      services: { exec: { ...exec, readEnvironment: () => ({}) }, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage,
        interactions: { requestApproval } },
      protocols: {}, signal: new AbortController().signal,
    } as unknown as AgentExecutionRunRuntimeContextV1;
    const open = runtime.sessions.open;
    const execution = retained
      ? await open(request, runContext)
      : await openFiniteAgentConversation(open, request, runContext);
    const observed: AgentExecutionRunEvent[] = [];
    const conversationEvents: AgentExecutionRunConversationEventV1[] = [];
    if (retained) {
      const conversation = execution as AgentExecutionRunConversationRuntimeV1;
      conversation.watch(event => conversationEvents.push(event));
      expect(sdk.written).not.toContainEqual(expect.objectContaining({ type: 'user' }));
      await conversation.send({ inputIds: ['detached-input'], input: request.input,
        delivery: { kind: 'newTurn', turnId: 'turn-1' } }, { permissionIntent: 'plan' });
      expect(launches[0]?.launch.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan']));
      expect(launches[0]?.launch.args).toEqual(expect.arrayContaining(['--permission-prompt-tool', 'stdio']));
      expect(launches[0]?.launch.args).not.toContain('mcp__external__approve');
      expect(launches[0]?.launch.args.filter(arg => arg === '--permission-mode')).toHaveLength(1);
      expect(launches[0]?.launch.args.filter(arg => arg === '--permission-prompt-tool')).toHaveLength(1);
    } else {
      (execution as AgentExecutionRunRuntime).watch(event => observed.push(event));
    }
    try {
      expect(deliveredSkill).toBe(finalText);
      expect(launches[0]?.launch.env?.MAX_THINKING_TOKENS).toBe(retained ? undefined : '2048');
      await sdk.emit({ type: 'assistant', uuid: 'thinking-row', session_id: 'detached-native', parent_tool_use_id: null,
        message: { id: 'split-message', role: 'assistant', stop_reason: 'end_turn',
          content: [{ type: 'thinking', thinking: '', signature: 'native-signature' }] } });
      expect(observed.some(event => event.kind === 'run-complete')).toBe(false);
      if (textSource === 'assistant') {
        await sdk.emit({ type: 'assistant', uuid: 'text-row', session_id: 'detached-native', parent_tool_use_id: null,
          message: { id: 'split-message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: finalText }] } });
        await vi.waitFor(() => expect(observed).toContainEqual(
          expect.objectContaining({ kind: 'output-message-committed', text: finalText }),
        ));
        expect(observed.some(event => event.kind === 'run-complete')).toBe(false);
      }
      if (textSource === 'retained-policy-refusal') {
        await sdk.emit({ type: 'system', subtype: 'task_started', task_id: 'background-worker',
          session_id: 'detached-native', task_type: 'local_agent', is_backgrounded: true });
      }
      await sdk.emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'detached-native',
        uuid: 'final-result', result: deliveredSkill, num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
      if (retained) {
        await vi.waitFor(() => expect(conversationEvents).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-1' })));
        const conversation = execution as AgentExecutionRunConversationRuntimeV1;
        if (textSource === 'retained-policy-refusal') {
          const send = conversation.send({ inputIds: ['refused-input'], input: { text: 'must not reach native input' },
            delivery: { kind: 'newTurn', turnId: 'refused-turn' } }, { permissionIntent: 'read-only' });
          await vi.waitFor(() => expect(sdk.written).toContainEqual(expect.objectContaining({ type: 'control_request',
            request: { subtype: 'set_permission_mode', mode: 'plan' },
          })));
          const control = sdk.written.find((record): record is { type: 'control_request'; request_id: string } =>
            record !== null && typeof record === 'object' && 'type' in record && record.type === 'control_request'
            && 'request_id' in record && typeof record.request_id === 'string'
          && Reflect.get(Reflect.get(record, 'request') as object, 'subtype') === 'set_permission_mode');
          expect(control).toBeDefined();
          await sdk.emit({ type: 'control_response', response: {
            subtype: 'error', request_id: control!.request_id, error: 'Permission change refused',
          } });
          await expect(send).resolves.toMatchObject({ status: 'rejected' });
          expect(sdk.written.filter(record => record !== null && typeof record === 'object' && 'type' in record && record.type === 'user')).toHaveLength(1);
          expect(launches).toHaveLength(1);
          expect(conversationEvents.some(event => 'turnId' in event && event.turnId === 'refused-turn')).toBe(false);
          return;
        }
        const send = conversation.send({ inputIds: ['detached-input-2'], input: { text: 'Continue in this conversation' },
          delivery: { kind: 'newTurn', turnId: 'turn-2' } }, { permissionIntent: 'read-only' });
        // The conversation's live process takes the stricter mode before the next prompt.
        await vi.waitFor(() => expect(sdk.written).toContainEqual(expect.objectContaining({ type: 'control_request',
          request: { subtype: 'set_permission_mode', mode: 'plan' },
        })));
        const control = sdk.written.find((record): record is { type: 'control_request'; request_id: string } =>
          record !== null && typeof record === 'object' && 'type' in record && record.type === 'control_request'
          && 'request_id' in record && typeof record.request_id === 'string'
          && Reflect.get(Reflect.get(record, 'request') as object, 'subtype') === 'set_permission_mode');
        await sdk.emit({ type: 'control_response', response: { subtype: 'success', request_id: control!.request_id, response: {} } });
        await expect(send).resolves.toMatchObject({ status: 'admitted' });
        expect(launches).toHaveLength(1);
        expect(sdk.written).toContainEqual(expect.objectContaining({ type: 'user',
          message: { role: 'user', content: 'Continue in this conversation' } }));
        await sdk.emit({ type: 'control_request', request_id: 'write-under-read-only',
          request: { subtype: 'can_use_tool', tool_name: 'Write',
            input: { file_path: '/tmp/native-read-only.txt', content: 'must not write' }, tool_use_id: 'write-1' },
        });
        await vi.waitFor(() => expect(sdk.written).toContainEqual(expect.objectContaining({ type: 'control_response',
          response: expect.objectContaining({ request_id: 'write-under-read-only',
            response: expect.objectContaining({ behavior: 'deny' }) }),
        })));
        expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({
          subject: expect.objectContaining({ kind: 'tool', name: 'Write' }),
        }), expect.anything());
        await sdk.emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'detached-native',
          uuid: 'second-result', result: 'retained continuation', num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
        await vi.waitFor(() => expect(conversationEvents).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-2' })));
        expect(conversationEvents.every(event => !('sessionId' in event))).toBe(true);
        return;
      }
      await vi.waitFor(() => expect(observed.some(event => event.kind === 'run-complete')).toBe(true));
      expect(observed.filter(event => event.kind === 'output-message-committed')).toEqual([
        expect.objectContaining({ channel: 'assistant', text: finalText }),
      ]);
      expect(observed.findIndex(event => event.kind === 'output-message-committed'))
        .toBeLessThan(observed.findIndex(event => event.kind === 'run-complete'));
    } finally { await execution.dispose(); }
  });

  it('rejects a detached fork before opening a Claude conversation', async () => {
    const openExecutionRunConversation = vi.fn(async () => {
      throw new Error('conversation must not open');
    });
    const runtime = createTestClaudeNativeRuntime({
      openSession: vi.fn<ClaudeNativeSessionFactory>(),
      openExecutionRunConversation,
    });

    await expect(openFiniteAgentConversation(runtime.sessions.open, {
      kind: 'fork',
      runId: 'claude-run-fork',
      cwd: '/repo',
      profile: { pluginId: 'happier.agent.claude', localId: 'default' },
      sourceRunId: 'source-run',
    }, { executionRun: { id: 'claude-run-fork', services: {} } } as AgentExecutionRunRuntimeContextV1)).rejects.toThrow(
      'Claude does not support native execution-run fork',
    );
    expect(openExecutionRunConversation).not.toHaveBeenCalled();
  });

  it('publishes provider handoff through the AgentRuntime surface', () => {
    const runtime = createClaudeAgentRuntime({} as never);

    expect(runtime.surfaces?.handoff).toBe(claudeHandoffSurface);
  });

  it.each([
    { source: 'explicit', launch: { CLAUDE_CONFIG_DIR: '/effective/claude' }, inherited: '/other/claude' },
    { source: 'inherited', launch: {}, inherited: '/effective/claude' },
  ])('publishes the $source Claude config directory in a merged runtime descriptor', async ({ launch, inherited }) => {
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => createNativeOperations('descriptor-session').runtime,
    });

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'descriptor-session',
      cwd: '/repo/project',
      launchEnvironment: {
        values: {
          ...launch,
          ANTHROPIC_API_KEY: 'must-not-be-described',
        },
        unset: [],
      },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'claude',
        agent: {
          providerSessionId: 'host-provider-session',
          backendMode: 'host-generic',
        },
      },
    }, {
      ...context,
      services: {
        ...context.services,
        exec: {
          ...context.services.exec,
          readEnvironment: (keys) => keys.includes('HAPPIER_CLAUDE_CONFIG_DIR')
            ? { HAPPIER_CLAUDE_CONFIG_DIR: inherited } : {},
        },
      },
    });

    expect(session.runtimeDescriptorV1).toEqual({
      v: 1,
      agentId: 'claude',
      agent: {
        providerSessionId: 'host-provider-session',
        backendMode: 'host-generic',
        configDir: '/effective/claude',
      },
    });
  });

  it('locates the native transcript from the Session runtime descriptor using the platform home', async () => {
    const homeEnvKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const home = await mkdtemp(join(tmpdir(), 'claude-default-report-home-'));
    const configDir = join(home, '.claude');
    const project = join(configDir, 'projects', 'selected-project');
    const path = join(project, 'claude-provider-session.jsonl');
    await mkdir(project, { recursive: true });
    await writeFile(path, '{"type":"user","message":"owned selected conversation"}\n');
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => createNativeOperations('default-report-session').runtime,
    });
    const session = await runtime.sessions.open({
      kind: 'create', sessionId: 'default-report-session', cwd: '/repo/project',
      launchEnvironment: { values: { [homeEnvKey]: home }, unset: [] },
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { backendMode: 'agentSdk' } },
    }, context as unknown as AgentSessionRuntimeContext);
    try {
      if (!session.runtimeDescriptorV1) throw new Error('Session did not publish its runtime descriptor');
      expect(await claudeHandoffSurface.resolveNativeTranscriptPathCandidate({
        identity: { v: 1, vendorResumeId: 'claude-provider-session' },
        runtimeDescriptorV1: session.runtimeDescriptorV1,
      }, {
        signal: new AbortController().signal,
        deadlineAtMs: Date.now() + 30_000,
        maxSerializedBytes: 1024 * 1024,
      })).toEqual({ path: await realpath(path), containmentRoot: configDir });
    } finally {
      await session.dispose();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('opens with the exact host-prepared isolated Claude environment without recustodying credentials', async () => {
    const openSession = vi.fn<ClaudeNativeSessionFactory>(
      () => createNativeOperations('host-prepared-claude').runtime,
    );
    const runtime = createTestClaudeNativeRuntime({ openSession });
    const connectedAccounts = {
      getBinding: vi.fn(),
      requestSelection: vi.fn(),
      materialize: vi.fn(),
      watch: vi.fn(),
    };
    const request: AgentSessionOpenRequest = {
      kind: 'create',
      sessionId: 'host-prepared-claude',
      cwd: '/repo/project',
      providerBinding: {
        connectionId: ProviderConnectionIdSchema.parse('pc_host_prepared_claude'),
        model: { id: 'gateway-claude', name: 'Gateway Claude' },
        upstream: {
          protocol: 'anthropic',
          normalizedUrl: 'https://gateway.example/v1',
          credential: 'none',
        },
        materialization: { v: 1, kind: 'spawnEnv' },
      },
      stateSharing: { configMode: 'linked', stateMode: 'shared' },
      launchEnvironment: {
        values: { CLAUDE_CONFIG_DIR: '/host/materialized/claude-home' },
        unset: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
      },
    };
    const sessionContext = {
      ...context,
      signal: new AbortController().signal,
      services: { connectedAccounts },
    } as unknown as AgentSessionRuntimeContext;

    await runtime.sessions.open(request, sessionContext);

    expect(openSession).toHaveBeenCalledWith(expect.objectContaining({ request }));
    expect(openSession.mock.calls[0]?.[0].request).toBe(request);
    expect(connectedAccounts.watch).not.toHaveBeenCalled();
    expect(connectedAccounts.getBinding).not.toHaveBeenCalled();
    expect(connectedAccounts.materialize).not.toHaveBeenCalled();
  });

  it('declares a real pre-effect Agent tool interception boundary', () => {
    const runtime = createTestClaudeNativeRuntime({
      openSession: async () => createNativeOperations('session-tool-lifecycle').runtime,
    });

    expect(runtime.toolExecution).toEqual({ capability: 'interceptable' });
  });

  it('opens create, resume, and fork through the public runtime API with no host-only opener', async () => {
    const observedSessionInputs: Readonly<Record<string, unknown>>[] = [];
    const openSession = vi.fn(async (input: Readonly<Record<string, unknown>>) => {
      observedSessionInputs.push(input);
      const request = input.request as AgentSessionOpenRequest;
      return createNativeOperations(request.sessionId).runtime;
    }) as unknown as ClaudeNativeSessionFactory;
    const runtime = createTestClaudeNativeRuntime({ openSession });
    const sessionContext = context as unknown as AgentSessionRuntimeContext;
    const requests: readonly AgentSessionOpenRequest[] = [
      { kind: 'create', sessionId: 'public-create', cwd: '/repo' },
      {
        kind: 'resume',
        sessionId: 'public-resume',
        providerSessionId: 'provider-resume',
        cwd: '/repo',
      },
      {
        kind: 'fork',
        sessionId: 'public-fork',
        cwd: '/repo',
        source: {
          sessionId: 'source-session',
          providerSessionId: 'source-provider',
          cwd: '/source',
        },
      },
    ];
    for (const request of requests) {
      const session = await runtime.sessions.open(request, sessionContext);
      await session.dispose();
    }

    expect(observedSessionInputs).toHaveLength(3);
    expect(observedSessionInputs).not.toContainEqual(
      expect.objectContaining({ workflowRunRecords: expect.anything() }),
    );
    expect(observedSessionInputs.every((input) => input.context === sessionContext)).toBe(true);
    expect(Reflect.get(
      claudeNativeRuntimeModule,
      'openClaudeAgentSessionWithWorkflowRunRecordPortForHost',
    )).toBeUndefined();
  });

  it('carries bounded Provider launch inputs into the Session owner', async () => {
    const operations = createNativeOperations('provider-session').runtime;
    const openSession = vi.fn(() => operations);
    const runtime = createTestClaudeNativeRuntime({
      openSession,
    });
    const providerConnectionId = ProviderConnectionIdSchema.parse('pc_claude');
    const configuration = {
      mode: { value: null, updatedAtMs: 0 },
      model: { value: 'claude-sonnet-4-6', updatedAtMs: 5 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 5 },
      options: { reasoning_effort: { value: 'high', updatedAtMs: 5 } },
    };
    const providerBinding: AgentSessionProviderBinding = {
      connectionId: providerConnectionId,
      model: { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
      upstream: {
        protocol: 'anthropic',
        normalizedUrl: 'https://gateway.example/v1',
        credential: 'apiKey',
      },
      materialization: { v: 1, kind: 'spawnEnv' },
    };

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'provider-session',
      cwd: '/repo',
      modelSelection: {
        agentTargetKey: 'backend:claude',
        providerConnectionId,
        modelId: 'claude-sonnet-4-6',
      },
      configuration,
      providerBinding,
      stateSharing: { configMode: 'linked', stateMode: 'isolated' },
    }, context as unknown as AgentSessionRuntimeContext);

    expect(openSession).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({
        configuration,
        providerBinding,
        stateSharing: { configMode: 'linked', stateMode: 'isolated' },
      }),
    }));
    await session.dispose();
  });

  it('fails closed on effort controls when the installed CLI lacks support', async () => {
    const operations = createNativeOperations('session-effort-unsupported').runtime;
    const openSession = vi.fn(() => operations);
    const resolveSupportsEffort = vi.fn(async () => false);
    const runtimeOptions = {
      openSession,
      resolveSupportsEffort,
    };
    const runtime = createTestClaudeNativeRuntime(runtimeOptions);

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-effort-unsupported',
      cwd: '/repo',
      configuration: {
        mode: { value: null, updatedAtMs: 1 },
        model: { value: 'claude-opus-4-8', updatedAtMs: 1 },
        permissionIntent: { value: 'default' as const, updatedAtMs: 1 },
        options: { reasoning_effort: { value: 'xhigh', updatedAtMs: 1 } },
      },
    }, context as unknown as AgentSessionRuntimeContext);

    expect(resolveSupportsEffort).toHaveBeenCalledTimes(1);
    expect(openSession).toHaveBeenCalledWith(expect.objectContaining({
      supportsEffort: false,
    }));
    await session.dispose();
  });

  it('opens the selected Unified Terminal implementation through the production native factory', async () => {
    const settingsGet = vi.fn(async (key: string) => key === 'claudeUnifiedTerminalEnabled');
    const terminalHost = {
      resolve: vi.fn(),
      createOrAttachHost: vi.fn(),
    };
    const sessionContext = {
      signal: new AbortController().signal,
      services: {
        settings: { forScope: vi.fn(() => ({ get: settingsGet, snapshot: async () => ({ values: {} }) })) },
        storage: { daemonSession: { get: vi.fn(), set: vi.fn() } },
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        exec: { readEnvironment: () => ({}) },
        connectedAccounts: {
          getBinding: vi.fn(async () => null),
          materialize: vi.fn(),
          requestSelection: vi.fn(),
          watch: vi.fn((_purpose: string, listener: (event: { kind: 'resync'; authorityChanged: boolean }) => unknown) => {
            queueMicrotask(() => { void listener({ kind: 'resync', authorityChanged: false }); });
            return { dispose() {} };
          }),
        },
      },
      ui: { askQuestions: vi.fn(), confirm: vi.fn() },
      session: {
        services: {
          features: { isEnabled: vi.fn(() => true) },
          terminalHost,
          activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
          models: { bind: () => ({ dispose() {} }) },
          sessionHooks: {},
          transcripts: { fileFollow: {} },
          accountUsage: {},
          auth: {},
          workflowActivity: {},
        },
      },
      workState: {
        publisher: () => ({ publish: vi.fn(async () => undefined) }),
      },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createClaudeAgentRuntime({} as never);

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-production-unified',
      cwd: '/repo',
    }, sessionContext);

    expect(settingsGet).toHaveBeenCalledWith('claudeUnifiedTerminalEnabled');
    expect(settingsGet).toHaveBeenCalledWith('claudeUnifiedTerminalHost');
    expect(terminalHost.resolve).not.toHaveBeenCalled();
    expect(terminalHost.createOrAttachHost).not.toHaveBeenCalled();
    await session.dispose();
  });

  it('selects the Claude Unified Terminal opener only when both the feature and provider setting are enabled', async () => {
    const sdkOperations = createNativeOperations('session-sdk').runtime;
    const unifiedOperations = createNativeOperations('session-unified').runtime;
    const openAgentSdkSession = vi.fn<ClaudeNativeSessionFactory>(() => sdkOperations);
    const openUnifiedTerminalSession = vi.fn<ClaudeNativeSessionFactory>(() => unifiedOperations);
    const openSession = createClaudeNativeSessionOpener({
      openAgentSdkSession,
      openUnifiedTerminalSession,
    });
    const settingsGet = vi.fn(async () => true);
    const settingsForScope = vi.fn((scope: Readonly<{ kind: string }>) => {
      if (scope.kind !== 'account') throw new Error(`unexpected settings scope: ${scope.kind}`);
      return { get: settingsGet, snapshot: async () => ({ values: {} }) };
    });
    const sessionContext = {
      services: {
        ...context.services,
        settings: { forScope: settingsForScope },
      },
      session: {
        services: {
          features: { isEnabled: vi.fn(() => true) },
          activeInput: { bind: () => ({ dispose() {} }) },
          models: { bind: () => ({ dispose() {} }) },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createTestClaudeNativeRuntime({ openSession });

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-unified',
      cwd: '/repo',
    }, sessionContext);

    expect(sessionContext.session.services.features.isEnabled).toHaveBeenCalledWith(
      'agents.claude.unifiedTerminal',
    );
    expect(settingsForScope).toHaveBeenCalledWith({ kind: 'account' });
    expect(settingsGet).toHaveBeenCalledWith('claudeUnifiedTerminalEnabled');
    expect(openUnifiedTerminalSession).toHaveBeenCalledTimes(1);
    expect(openAgentSdkSession).not.toHaveBeenCalled();
    await session.dispose();
  });

  it.each(['create', 'resume'] as const)(
    'resolves installed effort support once and fails closed for a native %s session',
    async (kind) => {
      const native = createNativeOperations(`session-effort-${kind}`);
      const updateProviderConfiguration = vi.fn(async () => ({ status: 'applied' as const }));
      const openAgentSdkSession = vi.fn<ClaudeNativeSessionFactory>(() => ({
        ...native.runtime,
        updateProviderConfiguration,
      }));
      const resolveSupportsEffort = vi.fn(async () => false);
      const bindModels = vi.fn((source: {
        read(): Readonly<{
          models: readonly Readonly<{
            modelOptions?: readonly Readonly<{ id: string }>[];
            suppressedModelOptionIds?: readonly string[];
          }>[];
        }>;
      }) => ({ dispose() {} }));
      const sessionContext = {
        services: {
          ...context.services,
          settings: { forScope: vi.fn(() => ({ get: vi.fn(async () => false), snapshot: async () => ({ values: {} }) })) },
        },
        session: {
          services: {
            features: { isEnabled: vi.fn(() => false) },
            activeInput: { bind: () => ({ dispose() {} }) },
            models: { bind: bindModels },
          },
        },
      } as unknown as AgentSessionRuntimeContext;
      const runtime = createTestClaudeNativeRuntime({
        openSession: createClaudeNativeSessionOpener({
          openAgentSdkSession,
          openUnifiedTerminalSession: vi.fn(),
        }),
        resolveSupportsEffort,
      });
      const configuration = {
        mode: { value: null, updatedAtMs: 1 },
        model: { value: 'claude-opus-4-8', updatedAtMs: 1 },
        permissionIntent: { value: 'default' as const, updatedAtMs: 1 },
        options: { reasoning_effort: { value: 'xhigh', updatedAtMs: 1 } },
      };
      const request: AgentSessionOpenRequest = kind === 'resume'
        ? {
            kind,
            sessionId: `session-effort-${kind}`,
            providerSessionId: 'provider-session',
            cwd: '/repo',
            configuration,
          }
        : {
            kind,
            sessionId: `session-effort-${kind}`,
            cwd: '/repo',
            configuration,
          };

      const session = await runtime.sessions.open(request, sessionContext);

      expect(resolveSupportsEffort).toHaveBeenCalledTimes(1);
      expect(openAgentSdkSession).toHaveBeenCalledWith(expect.objectContaining({
        supportsEffort: false,
      }));
      const modelSnapshot = bindModels.mock.calls[0]?.[0].read();
      expect(modelSnapshot.models.every((model) => (
        model.modelOptions?.every((option) => (
          option.id !== 'reasoning_effort' && option.id !== 'ultracode'
        )) ?? true
      ))).toBe(true);
      expect(modelSnapshot.models.every((model) => (
        model.suppressedModelOptionIds?.includes('reasoning_effort') === true
        && model.suppressedModelOptionIds.includes('ultracode')
      ))).toBe(true);
      native.publishEffectiveModel({ modelId: 'claude-runtime-observed' });
      expect(
        bindModels.mock.calls[0]?.[0].read().models.find(
          (model) => (model as { id?: string }).id === 'claude-runtime-observed',
        )?.suppressedModelOptionIds,
      ).toEqual(['reasoning_effort', 'ultracode']);

      await expect(session.updateConfiguration?.({
        ...configuration,
        options: { reasoning_effort: { value: 'low', updatedAtMs: 2 } },
      })).resolves.toMatchObject({
        status: 'unsupported',
        diagnostic: { code: 'claude_effort_unsupported_by_installed_cli' },
      });
      expect(updateProviderConfiguration).not.toHaveBeenCalled();
      await session.dispose();
    },
  );

  it('keeps the runtime selected at session open when the account setting changes later', async () => {
    const sdkOperations = createNativeOperations('session-pinned-sdk').runtime;
    const unifiedOperations = createNativeOperations('session-pinned-unified').runtime;
    const openAgentSdkSession = vi.fn<ClaudeNativeSessionFactory>(() => sdkOperations);
    const openUnifiedTerminalSession = vi.fn<ClaudeNativeSessionFactory>(() => unifiedOperations);
    let unifiedTerminalEnabled = false;
    const settingsGet = vi.fn(async () => unifiedTerminalEnabled);
    const sessionContext = {
      services: { ...context.services, settings: { forScope: vi.fn(() => ({ get: settingsGet, snapshot: async () => ({ values: {} }) })) } },
      session: {
        services: {
          features: { isEnabled: vi.fn(() => true) },
          activeInput: { bind: () => ({ dispose() {} }) },
          models: { bind: () => ({ dispose() {} }) },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createTestClaudeNativeRuntime({
      openSession: createClaudeNativeSessionOpener({
        openAgentSdkSession,
        openUnifiedTerminalSession,
      }),
    });

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-pinned-sdk',
      cwd: '/repo',
    }, sessionContext);
    unifiedTerminalEnabled = true;

    await expect(session.send({
      inputIds: ['input-after-setting-change'],
      input: { text: 'continue in the active runtime' },
      delivery: { kind: 'newTurn', turnId: 'turn-after-setting-change' },
    })).resolves.toEqual({ status: 'admitted' });
    expect(settingsGet).toHaveBeenCalledTimes(1);
    expect(openAgentSdkSession).toHaveBeenCalledTimes(1);
    expect(openUnifiedTerminalSession).not.toHaveBeenCalled();
    await session.dispose();
  });

  it.each([
    { featureEnabled: false, setting: true, settingUnavailable: false, label: 'feature disabled' },
    { featureEnabled: true, setting: false, settingUnavailable: false, label: 'setting disabled' },
    { featureEnabled: true, setting: null, settingUnavailable: false, label: 'setting missing' },
    { featureEnabled: true, setting: 'true', settingUnavailable: false, label: 'setting malformed' },
    { featureEnabled: true, setting: true, settingUnavailable: true, label: 'setting unavailable' },
  ])('fails closed to the Agent SDK opener when $label', async ({ featureEnabled, setting, settingUnavailable }) => {
    const openAgentSdkSession = vi.fn<ClaudeNativeSessionFactory>(
      ({ request }) => createNativeOperations(request.sessionId).runtime,
    );
    const openUnifiedTerminalSession = vi.fn<ClaudeNativeSessionFactory>(
      ({ request }) => createNativeOperations(request.sessionId).runtime,
    );
    const settingsGet = vi.fn(async () => {
      if (settingUnavailable) throw new Error('settings unavailable');
      return setting;
    });
    const sessionContext = {
      services: { ...context.services, settings: { forScope: vi.fn(() => ({ get: settingsGet, snapshot: async () => ({ values: {} }) })) } },
      session: {
        services: {
          features: { isEnabled: vi.fn(() => featureEnabled) },
          activeInput: { bind: () => ({ dispose() {} }) },
          models: { bind: () => ({ dispose() {} }) },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createTestClaudeNativeRuntime({
      openSession: createClaudeNativeSessionOpener({
        openAgentSdkSession,
        openUnifiedTerminalSession,
      }),
    });

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: `session-${String(setting)}`,
      cwd: '/repo',
    }, sessionContext);

    expect(openAgentSdkSession).toHaveBeenCalledTimes(1);
    expect(openUnifiedTerminalSession).not.toHaveBeenCalled();
    if (featureEnabled) {
      expect(settingsGet).toHaveBeenCalledWith('claudeUnifiedTerminalEnabled');
    } else {
      expect(settingsGet).not.toHaveBeenCalled();
    }
    await session.dispose();
  });

  it('does not silently fall back after the Unified Terminal opener is selected', async () => {
    const openAgentSdkSession = vi.fn<ClaudeNativeSessionFactory>(
      ({ request }) => createNativeOperations(request.sessionId).runtime,
    );
    const openUnifiedTerminalSession = vi.fn<ClaudeNativeSessionFactory>(async () => {
      throw new Error('terminal host unavailable');
    });
    const sessionContext = {
      services: { ...context.services, settings: { forScope: vi.fn(() => ({ get: vi.fn(async () => true), snapshot: async () => ({ values: {} }) })) } },
      session: {
        services: {
          features: { isEnabled: vi.fn(() => true) },
          activeInput: { bind: () => ({ dispose() {} }) },
          models: { bind: () => ({ dispose() {} }) },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createTestClaudeNativeRuntime({
      openSession: createClaudeNativeSessionOpener({
        openAgentSdkSession,
        openUnifiedTerminalSession,
      }),
    });

    await expect(runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-open-failure',
      cwd: '/repo',
    }, sessionContext)).rejects.toThrow('terminal host unavailable');
    expect(openAgentSdkSession).not.toHaveBeenCalled();
  });

  it('maps the existing Claude provider session into canonical native custody and runtime events', async () => {
    const native = createNativeOperations('session-1');
    const openSession = vi.fn<ClaudeNativeSessionFactory>(() => native.runtime);
    const runtime = createTestClaudeNativeRuntime({ openSession });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-1',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-1'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(openSession).toHaveBeenCalledWith(expect.objectContaining({
      request: expect.objectContaining({ sessionId: 'session-1' }),
    }));
    expect(events.map((event) => event.kind)).toEqual([
      'provider-session-id',
      'runtime-activity-snapshot',
      'input-accepted',
      'message-delta',
      'runtime-activity-snapshot',
    ]);
    expect(events[1]).toMatchObject({
      kind: 'runtime-activity-snapshot',
      state: 'idle',
      activeCount: 0,
    });
    expect(events[2]).toMatchObject({
      kind: 'input-accepted',
      inputIds: ['input-1'],
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    });
    expect(events[3]).toMatchObject({
      kind: 'message-delta',
      sessionId: 'session-1',
      turnId: 'turn-1',
      channel: 'assistant',
      text: 'provider output',
    });
    expect(events[4]).toMatchObject({
      kind: 'runtime-activity-snapshot',
      state: 'active',
      activeCount: 2,
    });
  });

  it('reports the state of the process also when the message is refused', async () => {
    const native = createNativeOperations('session-1');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => ({ ...native.runtime,
      async sendProviderTurnPrompt(prompt, meta) {
        await native.runtime.sendProviderTurnPrompt(prompt, meta);
        return { kind: 'rejected_before_effect', reason: 'Not now.' };
      } }) });
    const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session-1', cwd: '/repo' }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));
    await expect(session.send({ inputIds: ['input-1'], input: { text: 'hello' }, delivery: { kind: 'newTurn', turnId: 'turn-1' } }))
      .resolves.toMatchObject({ status: 'rejected' });
    expect(events.map((event) => event.kind)).not.toContain('message-delta');
    expect(events.at(-1)).toMatchObject({ kind: 'runtime-activity-snapshot', state: 'active', activeCount: 2 });
  });

  it('uses the host delivery turn id and publishes lifecycle only after accepted transport', async () => {
    const native = createNativeOperations('session-host-turn-id');
    const begunTurnIds: Array<string | undefined> = [];
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        beginProviderTurn(turnId?: string) {
          begunTurnIds.push(turnId);
          native.publish({
            kind: 'turn-start',
            sessionId: 'session-host-turn-id',
            turnId: turnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 10,
            startedBy: 'host',
          });
        },
        async sendProviderTurnPrompt() {
          const turnId = begunTurnIds.at(-1) ?? 'unexpected-provider-turn-id';
          native.publish({
            kind: 'message-delta',
            sessionId: 'session-host-turn-id',
            turnId,
            emittedAtMs: 11,
            delta: { text: 'provider output' },
          });
          native.publish({
            kind: 'turn-complete',
            sessionId: 'session-host-turn-id',
            turnId,
            emittedAtMs: 12,
          });
          return { kind: 'accepted' as const };
        },
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-host-turn-id',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-host-turn-id'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'host-turn-ordered' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(begunTurnIds).toEqual(['host-turn-ordered']);
    const lifecycle = events.filter((event) => (
      event.kind === 'input-accepted'
      || event.kind === 'turn-start'
      || event.kind === 'message-delta'
      || event.kind === 'turn-complete'
    ));
    expect(lifecycle.map((event) => event.kind)).toEqual([
      'input-accepted',
      'turn-start',
      'message-delta',
      'turn-complete',
    ]);
    expect(lifecycle).toEqual([
      expect.objectContaining({
        kind: 'input-accepted',
        delivery: { kind: 'newTurn', turnId: 'host-turn-ordered' },
      }),
      expect.objectContaining({ kind: 'turn-start', turnId: 'host-turn-ordered', startedBy: 'host' }),
      expect.objectContaining({ kind: 'message-delta', turnId: 'host-turn-ordered' }),
      expect.objectContaining({ kind: 'turn-complete', turnId: 'host-turn-ordered' }),
    ]);
    expect(events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-complete')).toHaveLength(1);
  });

  it('keeps the host delivery turn id on an accepted Claude authentication failure', async () => {
    const native = createNativeOperations('session-host-auth-failure');
    let begunTurnId: string | undefined;
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        beginProviderTurn(turnId?: string) {
          begunTurnId = turnId;
          native.publish({
            kind: 'turn-start',
            sessionId: 'session-host-auth-failure',
            turnId: turnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 10,
            startedBy: 'host',
          });
        },
        async sendProviderTurnPrompt() {
          native.publish({
            kind: 'turn-failed',
            sessionId: 'session-host-auth-failure',
            turnId: begunTurnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 11,
            issue: {
              code: 'claude_authentication_failed',
              source: 'auth_error',
              agentId: 'claude',
              sanitizedPreview: 'Not logged in.',
            },
          });
          return { kind: 'accepted' as const };
        },
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-host-auth-failure',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-host-auth-failure'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'host-auth-failure-turn' },
    })).resolves.toEqual({ status: 'admitted' });

    const lifecycle = events.filter((event) => (
      event.kind === 'input-accepted' || event.kind === 'turn-start' || event.kind === 'turn-failed'
    ));
    expect(lifecycle.map((event) => event.kind)).toEqual([
      'input-accepted',
      'turn-start',
      'turn-failed',
    ]);
    expect(lifecycle).toEqual([
      expect.objectContaining({
        kind: 'input-accepted',
        delivery: { kind: 'newTurn', turnId: 'host-auth-failure-turn' },
      }),
      expect.objectContaining({ kind: 'turn-start', turnId: 'host-auth-failure-turn', startedBy: 'host' }),
      expect.objectContaining({ kind: 'turn-failed', turnId: 'host-auth-failure-turn' }),
    ]);
    expect(events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'turn-failed')).toHaveLength(1);
  });

  it('binds Claude active-input controls through the native session service and retires them with the session', async () => {
    const native = createNativeOperations('session-active-input');
    const clearTerminalComposer = vi.fn(async () => ({ ok: true as const, status: 'cleared' as const }));
    const disposeBinding = vi.fn();
    const bind = vi.fn(() => ({ dispose: disposeBinding }));
    const sessionContext = {
      ...context,
      session: {
        services: {
          activeInput: { bind, publishStatus: vi.fn() },
          models: { bind: () => ({ dispose() {} }) },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        isTurnInFlight: () => true,
        canSteerPrompt: () => true,
        notifyPromptQueuedDuringTurn: vi.fn(),
        applyConfigDeltaInFlight: vi.fn(async () => ({ status: 'applied' as const })),
        clearTerminalComposer,
      }),
    });

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-active-input',
      cwd: '/repo',
    }, sessionContext);

    expect(bind).toHaveBeenCalledTimes(1);
    const binding = bind.mock.calls[0]?.[0];
    expect(binding?.isTurnInFlight()).toBe(true);
    expect(binding?.canSteer()).toBe(true);
    await expect(binding?.applyPermissionIntentDuringTurn('acceptEdits')).resolves.toEqual({ status: 'applied' });
    await expect(binding?.clearTerminalComposer({ expectedStateAtMs: 123 })).resolves.toEqual({
      ok: true,
      status: 'cleared',
    });
    expect(clearTerminalComposer).toHaveBeenCalledWith({
      sessionId: 'session-active-input',
      expectedStateAtMs: 123,
    });

    await session.dispose();
    expect(disposeBinding).toHaveBeenCalledTimes(1);
  });

  it('delegates exact connected-service application settlement to the provider-owned Pending wake', async () => {
    const native = createNativeOperations('session-connected-service-settlement');
    const connectedServiceApplicationSettled = vi.fn(async () => undefined);
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        connectedServiceApplicationSettled,
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-connected-service-settlement',
      cwd: '/repo',
    }, context as unknown as AgentSessionRuntimeContext);

    await session.connectedServiceApplicationSettled?.({
      serviceId: 'claude-subscription',
      groupId: 'primary',
    });

    expect(connectedServiceApplicationSettled).toHaveBeenCalledOnce();
  });

  it('marks the native Claude catalog unverified for an admitted alternate key, including later model evidence', async () => {
    const operations = createNativeOperations('selected-key-models');
    const bindModels = vi.fn((_source: AgentSessionModelsSource) => ({ dispose() {} }));
    const session = createClaudeNativeSessionRuntimeFromOperations(operations.runtime, {
      kind: 'create', sessionId: 'selected-key-models', cwd: '/workspace',
      connectedAccounts: [{ purpose: 'kimi-code-api-key', account: {
        service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'selected' } }],
    }, { ...context, session: { services: { ...context.session.services, models: { bind: bindModels } } } } as unknown as AgentSessionRuntimeContext);
    try {
      const source = bindModels.mock.calls[0]![0];
      expect(source.read().catalogConfidence).toBe('account_unverified');
      operations.publishEffectiveModel({ modelId: 'kimi-for-coding' });
      expect(source.read()).toMatchObject({ currentModelId: 'kimi-for-coding', catalogConfidence: 'account_unverified' });
    } finally { await session.dispose(); }
  });

  it.each([
    ['its dated name', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-haiku-4-5'],
    ['its dated name when nothing was asked', null, 'claude-haiku-4-5-20251001', 'claude-haiku-4-5'],
    ['the dated name that was asked', 'claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001'],
    ['another model', 'claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-sonnet-4-6'],
  ] as const)('names a running model answered with %s', async (_label, asked, observed, running) => {
    const operations = createNativeOperations('model-names');
    const bindModels = vi.fn((_source: AgentSessionModelsSource) => ({ dispose() {} }));
    const session = createClaudeNativeSessionRuntimeFromOperations(operations.runtime, {
      kind: 'create', sessionId: 'model-names', cwd: '/workspace',
      configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: asked, updatedAtMs: 1 },
        permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {} },
    }, { ...context, session: { services: { ...context.session.services, models: { bind: bindModels } } } } as unknown as AgentSessionRuntimeContext);
    const usage: AgentSessionRuntimeEvent[] = [];
    session.watch(event => { if (event.kind === 'usage-observed') usage.push(event); });
    try {
      const source = bindModels.mock.calls[0]![0];
      operations.publishEffectiveModel({ modelId: observed, contextWindowTokens: 190_000, reasoningEffort: 'high' });
      expect(source.read()).toMatchObject({ currentModelId: running, currentModelEvidence: 'provider_observed' });
      expect(source.read().models?.find(model => model.id === running)?.contextWindowTokens).toBe(190_000);
      expect(source.read().models?.filter(model => model.name === 'Haiku 4.5')).toHaveLength(running === 'claude-haiku-4-5-20251001' ? 2 : 1);
      operations.publishUsage({ provider: 'claude', source: 'claude-assistant-usage', scope: 'turn_delta', key: 'claude-session',
        modelId: observed, tokens: { input: 5, output: 1, total: 6 }, cost: null, contextUsedTokens: 5, contextWindowTokens: 190_000,
        contextSnapshot: { v: 1, modelId: observed, usedTokens: 5, windowTokens: 190_000, totalProcessedTokens: null, baselineTokens: null,
          isAutoCompactEnabled: null, categories: null, observedAtMs: 1, source: 'provider_live' } });
      // The context reading names the running model; the bill keeps the name the provider used.
      expect(usage.at(-1)).toMatchObject({ modelId: observed, context: { modelId: running } });
    } finally { await session.dispose(); }
  });

  it('publishes observed native models separately from next-prompt configuration', async () => {
    const exec = createSdkExecFixture();
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
      exec: exec.service,
      sessionHooks: createSessionHooksFixture().service,
    });
    const operations = createClaudeAgentSdkTurnOperations({
      ctx, directory: '/tmp/claude-project', launchEnv: {}, permissionMode: 'default',
      happierSessionId: 'session-models', initialModelId: 'claude-sonnet-4-6',
    });
    const disposeModels = vi.fn();
    const bindModels = vi.fn((_source: AgentSessionModelsSource) => ({ dispose: disposeModels }));
    const sessionContext = {
      ...context,
      session: { services: {
        activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
        models: { bind: bindModels },
      } },
    } as unknown as AgentSessionRuntimeContext;
    const session = createClaudeNativeSessionRuntimeFromOperations(operations, {
      kind: 'create', sessionId: 'session-models', cwd: '/tmp/claude-project',
      configuration: {
        mode: { value: null, updatedAtMs: 1 },
        model: { value: 'claude-sonnet-4-6', updatedAtMs: 1 },
        permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {},
      },
    }, sessionContext);
    const source = bindModels.mock.calls[0]![0];
    const snapshots: ReturnType<AgentSessionModelsSource['read']>[] = [];
    const subscription = source.subscribe(snapshot => snapshots.push(snapshot));
    try {
      expect(source.read()).toMatchObject({ currentModelId: null });
      expect(source.read()).not.toHaveProperty('currentModelEvidence');
      await operations.sendProviderTurnPrompt('First turn');
      await exec.emit({ type: 'assistant', message: { id: 'msg-first', role: 'assistant', model: 'claude-sonnet-4-6', content: [] } });
      expect(source.read()).toMatchObject({ currentModelId: 'claude-sonnet-4-6', currentModelEvidence: 'provider_observed' });
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'Done',
        modelUsage: { 'claude-sonnet-4-6': { contextWindow: 165_000 } } });
      await operations.waitForProviderTurnCompletion();
      expect(source.read().models?.find(model => model.id === 'claude-sonnet-4-6')?.contextWindowTokens).toBe(165_000);

      const publicationsBeforeRepeat = snapshots.length;
      await operations.sendProviderTurnPrompt('Keep the same model');
      await exec.processes.at(-1)!.emit({ type: 'assistant',
        message: { id: 'msg-repeat', role: 'assistant', model: 'claude-sonnet-4-6', content: [] } });
      await exec.processes.at(-1)!.emit({ type: 'result', subtype: 'success', is_error: false, result: 'Still done',
        modelUsage: { 'claude-sonnet-4-6': { contextWindow: 175_000 } } });
      await operations.waitForProviderTurnCompletion();
      expect(source.read().models?.find(model => model.id === 'claude-sonnet-4-6')?.contextWindowTokens).toBe(175_000);
      expect(snapshots.length - publicationsBeforeRepeat).toBe(1);

      await expect(session.updateConfiguration?.({
        mode: { value: null, updatedAtMs: 2 },
        model: { value: 'claude-opus-4-8', updatedAtMs: 2 },
        permissionIntent: { value: 'default', updatedAtMs: 2 }, options: {},
      })).resolves.toMatchObject({ status: 'deferred' });
      const configurationSnapshot = source.read();
      expect(configurationSnapshot.currentModelId).toBe('claude-sonnet-4-6');

      await operations.sendProviderTurnPrompt('Second turn');
      await exec.processes.at(-1)!.emit({
        type: 'assistant', message: { id: 'msg-second', role: 'assistant', model: 'claude-runtime-observed', content: [] },
      });
      expect(source.read()).toMatchObject({
        currentModelId: 'claude-runtime-observed',
        models: expect.arrayContaining([
          expect.objectContaining({ id: 'claude-runtime-observed', name: 'claude-runtime-observed' }),
        ]),
      });
      expect(configurationSnapshot.currentModelId).toBe('claude-sonnet-4-6');
      expect(configurationSnapshot.models?.some(model => model.id === 'claude-runtime-observed')).toBe(false);
      await exec.processes.at(-1)!.emit({ type: 'result', subtype: 'success', is_error: false, result: 'Done' });
      await operations.waitForProviderTurnCompletion();

      await expect(session.updateConfiguration?.({
        mode: { value: null, updatedAtMs: 3 },
        model: { value: null, updatedAtMs: 3 },
        permissionIntent: { value: 'default', updatedAtMs: 3 }, options: {},
      })).resolves.toMatchObject({ status: 'deferred' });
      expect(source.read().currentModelId).toBe('claude-runtime-observed');
      await operations.sendProviderTurnPrompt('Use native model defaults');
      const resetLaunch: unknown = Reflect.get(exec.spawnClient.mock.calls.at(-1) ?? [], 0);
      expect(resetLaunch).toMatchObject({ launch: { args: expect.not.arrayContaining(['--model']) } });
      await exec.processes.at(-1)!.emit({ type: 'result', subtype: 'success', is_error: false, result: 'Done' });
      await operations.waitForProviderTurnCompletion();
    } finally {
      await session.dispose();
      subscription.dispose();
    }
    expect(disposeModels).toHaveBeenCalledOnce();
    const snapshotCountAfterDispose = snapshots.length;
    await exec.emit({ type: 'assistant', message: { id: 'msg-disposed', role: 'assistant', model: 'claude-after-dispose', content: [] } });
    expect(snapshots).toHaveLength(snapshotCountAfterDispose);
  });

  it.each(['create', 'resume', 'fork'] as const)(
    'publishes only exact Provider model facts for a Provider-bound Claude %s session',
    async (kind) => {
      const native = createNativeOperations('session-provider-model');
      const bindModels = vi.fn((source: {
        read(): {
          currentModelId?: string | null;
          models?: readonly Readonly<{
            id: string;
            name: string;
            contextWindowTokens?: number;
            extendedContextModelId?: string;
          }>[];
        };
      }) => ({ dispose() {} }));
      const sessionContext = {
        ...context,
        session: {
          services: {
            activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
            models: { bind: bindModels },
          },
        },
      } as unknown as AgentSessionRuntimeContext;
      const runtime = createTestClaudeNativeRuntime({ openSession: () => native.runtime });
      const baseRequest = {
        sessionId: 'session-provider-model',
        cwd: '/repo',
        configuration: {
          mode: { value: null, updatedAtMs: 1 },
          model: { value: 'deepseek-ai/DeepSeek-V3.1', updatedAtMs: 1 },
          permissionIntent: { value: 'default', updatedAtMs: 1 },
          options: {},
        },
        providerBinding: {
          connectionId: ProviderConnectionIdSchema.parse('pc_deepseek'),
          model: {
            id: 'deepseek-ai/DeepSeek-V3.1',
            name: 'DeepSeek V3.1',
            capabilities: {
              toolRoundTrips: 'supported',
              reasoningControls: 'unknown',
            },
          },
          upstream: {
            protocol: 'anthropic',
            normalizedUrl: 'https://api.deepseek.com/anthropic',
            credential: 'apiKey',
          },
          materialization: { v: 1, kind: 'spawnEnv' },
        },
      };
      const request: AgentSessionOpenRequest = kind === 'resume'
        ? { ...baseRequest, kind, providerSessionId: 'provider-session-resume' }
        : kind === 'fork'
          ? {
              ...baseRequest,
              kind,
              source: {
                sessionId: 'source-session',
                providerSessionId: 'provider-session-source',
                cwd: '/source-repo',
              },
            }
          : { ...baseRequest, kind };
      const session = await runtime.sessions.open(request, sessionContext);

      const source = bindModels.mock.calls[0]?.[0];
      expect(source?.read()).toEqual({
        observedAt: 0,
        currentModelId: null,
        currentReasoningEffort: {
          modelId: baseRequest.providerBinding.model.id,
          providerConnectionId: baseRequest.providerBinding.connectionId,
          value: null,
        },
        models: [{
          id: 'deepseek-ai/DeepSeek-V3.1',
          name: 'DeepSeek V3.1',
          capabilities: {
            toolRoundTrips: 'supported',
            reasoningControls: 'unknown',
          },
        }],
      });
      expect(source?.read().models?.[0]).not.toHaveProperty('extendedContextModelId');
      expect(source?.read().models?.[0]).not.toHaveProperty('contextWindowTokens');

      await session.dispose();
    },
  );

  it.each(['account', 'team'] as const)('forwards only supported reasoning values for a %s Provider binding', async (owner) => {
    const native = createNativeOperations('session-provider-reasoning');
    const updateProviderConfiguration = vi.fn(async () => ({ status: 'applied' as const }));
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({ ...native.runtime, updateProviderConfiguration }),
    });
    const connectionId = ProviderConnectionIdSchema.parse('pc_deepseek');
    const providerBinding = {
      ...(owner === 'account' ? { connectionId }
        : { source: { kind: 'team_resource' as const, resourceId: 'team-deepseek', resourceRevision: 1 } }),
      model: {
        id: 'deepseek-ai/DeepSeek-V3.1',
        name: 'DeepSeek V3.1',
        capabilities: { reasoningControls: 'supported' as const },
        modelOptions: [{
          id: 'reasoning_effort',
          name: 'Reasoning',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        }],
      },
      upstream: {
        protocol: 'anthropic' as const,
        normalizedUrl: 'https://api.deepseek.com/anthropic',
        credential: 'apiKey' as const,
      },
      materialization: { v: 1 as const, kind: 'spawnEnv' as const },
    };
    const baseConfiguration = {
      mode: { value: null, updatedAtMs: 1 },
      model: { value: providerBinding.model.id, updatedAtMs: 1 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 1 },
      options: {},
    };
    const bindModels = vi.fn<AgentSessionRuntimeContext['session']['services']['models']['bind']>(() => ({ dispose() {} }));
    const sessionContext = {
      ...context,
      session: { services: { ...context.session.services, models: { bind: bindModels } } },
    } as unknown as AgentSessionRuntimeContext;
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-provider-reasoning',
      cwd: '/repo',
      configuration: baseConfiguration,
      providerBinding,
    }, sessionContext);

    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      options: {
        reasoning_effort: { value: 'high', updatedAtMs: 2 },
      },
    })).resolves.toMatchObject({ status: 'applied' });
    expect(updateProviderConfiguration).toHaveBeenLastCalledWith(expect.objectContaining({
      configOption: { id: 'reasoning_effort', value: 'high' },
    }));

    native.publishEffectiveModel({ modelId: providerBinding.model.id, reasoningEffort: 'high' });
    const snapshot = bindModels.mock.calls[0]?.[0].read();
    expect(snapshot).toBeDefined();
    if (owner === 'account') {
      expect(snapshot?.currentReasoningEffort).toEqual({ modelId: providerBinding.model.id, providerConnectionId: connectionId, value: 'high' });
    } else {
      expect(snapshot).not.toHaveProperty('currentReasoningEffort');
    }

    updateProviderConfiguration.mockClear();
    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      options: {
        reasoning_effort: { value: 'xhigh', updatedAtMs: 3 },
      },
    })).resolves.toMatchObject({ status: 'unsupported' });
    expect(updateProviderConfiguration).not.toHaveBeenCalled();

    await session.dispose();
  });

  it('rejects a stale Provider reasoning override before calling the runtime or publishing the new descriptor', async () => {
    const native = createNativeOperations('session-provider-reasoning-switch');
    const updateProviderConfiguration = vi.fn(async () => ({ status: 'applied' as const }));
    let modelSource: {
      read(): Readonly<{
        currentModelId?: string | null;
        models?: readonly Readonly<{ id: string; name: string }>[];
      }>;
    } | null = null;
    const sessionContext = {
      ...context,
      session: {
        services: {
          activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
          models: {
            bind(source: NonNullable<typeof modelSource>) {
              modelSource = source;
              return { dispose() {} };
            },
          },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const currentBinding = {
      connectionId: ProviderConnectionIdSchema.parse('pc_deepseek'),
      model: {
        id: 'deepseek-ai/DeepSeek-V3.1',
        name: 'DeepSeek V3.1',
        capabilities: { reasoningControls: 'supported' as const },
        modelOptions: [{
          id: 'reasoning_effort',
          name: 'Reasoning',
          type: 'select',
          currentValue: 'high',
          options: [
            { value: 'high', name: 'High' },
            { value: 'xhigh', name: 'XHigh' },
          ],
        }],
      },
      materialization: { v: 1 as const, kind: 'spawnEnv' as const },
    } satisfies AgentSessionProviderBinding;
    const nextBinding = {
      ...currentBinding,
      model: {
        id: 'deepseek-ai/DeepSeek-V3.2',
        name: 'DeepSeek V3.2',
        capabilities: { reasoningControls: 'supported' as const },
        modelOptions: [{
          id: 'reasoning_effort',
          name: 'Reasoning',
          type: 'select',
          currentValue: 'high',
          options: [{ value: 'high', name: 'High' }],
        }],
      },
    } satisfies AgentSessionProviderBinding;
    const baseConfiguration = {
      mode: { value: null, updatedAtMs: 1 },
      model: { value: currentBinding.model.id, updatedAtMs: 1 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 1 },
      options: {
        reasoning_effort: { value: 'xhigh', updatedAtMs: 1 },
      },
    };
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({ ...native.runtime, updateProviderConfiguration }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-provider-reasoning-switch',
      cwd: '/repo',
      configuration: baseConfiguration,
      providerBinding: currentBinding,
    }, sessionContext);
    native.publishEffectiveModel({ modelId: currentBinding.model.id });

    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      model: { value: nextBinding.model.id, updatedAtMs: 2 },
      providerBinding: nextBinding,
    })).resolves.toMatchObject({ status: 'unsupported' });
    expect(updateProviderConfiguration).not.toHaveBeenCalled();
    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      currentModelId: currentBinding.model.id,
      currentModelEvidence: 'provider_observed',
      currentReasoningEffort: { modelId: currentBinding.model.id, providerConnectionId: currentBinding.connectionId, value: null },
      models: [currentBinding.model],
    });

    await session.dispose();
  });

  it('rejects stale Provider ultracode before calling the runtime or publishing the new descriptor', async () => {
    const native = createNativeOperations('session-provider-ultracode-switch');
    const updateProviderConfiguration = vi.fn(async () => ({ status: 'applied' as const }));
    let modelSource: {
      read(): Readonly<{
        currentModelId?: string | null;
        models?: readonly Readonly<{ id: string; name: string }>[];
      }>;
    } | null = null;
    const sessionContext = {
      ...context,
      session: {
        services: {
          activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
          models: {
            bind(source: NonNullable<typeof modelSource>) {
              modelSource = source;
              return { dispose() {} };
            },
          },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const currentBinding = {
      connectionId: ProviderConnectionIdSchema.parse('pc_deepseek'),
      model: {
        id: 'deepseek-ai/DeepSeek-V3.1',
        name: 'DeepSeek V3.1',
        capabilities: { reasoningControls: 'supported' as const },
        modelOptions: [{
          id: 'ultracode',
          name: 'Ultracode',
          type: 'boolean',
          currentValue: true,
        }],
      },
      materialization: { v: 1 as const, kind: 'spawnEnv' as const },
    } satisfies AgentSessionProviderBinding;
    const nextBinding = {
      ...currentBinding,
      model: {
        id: 'deepseek-ai/DeepSeek-V3.2',
        name: 'DeepSeek V3.2',
        capabilities: { reasoningControls: 'unknown' as const },
      },
    } satisfies AgentSessionProviderBinding;
    const baseConfiguration = {
      mode: { value: null, updatedAtMs: 1 },
      model: { value: currentBinding.model.id, updatedAtMs: 1 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 1 },
      options: {
        ultracode: { value: true, updatedAtMs: 1 },
      },
    };
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({ ...native.runtime, updateProviderConfiguration }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-provider-ultracode-switch',
      cwd: '/repo',
      configuration: baseConfiguration,
      providerBinding: currentBinding,
    }, sessionContext);
    native.publishEffectiveModel({ modelId: currentBinding.model.id });

    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      model: { value: nextBinding.model.id, updatedAtMs: 2 },
      providerBinding: nextBinding,
    })).resolves.toMatchObject({ status: 'unsupported' });
    expect(updateProviderConfiguration).not.toHaveBeenCalled();
    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      currentModelId: currentBinding.model.id,
      currentModelEvidence: 'provider_observed',
      currentReasoningEffort: { modelId: currentBinding.model.id, providerConnectionId: currentBinding.connectionId, value: null },
      models: [currentBinding.model],
    });

    await session.dispose();
  });

  it('retains observed models independently of accepted and deferred Provider descriptors', async () => {
    const native = createNativeOperations('session-provider-switch');
    const updateProviderConfiguration = vi.fn()
      .mockResolvedValueOnce({ status: 'applied' as const })
      .mockResolvedValueOnce({ status: 'applied' as const, timing: 'next_idle' as const })
      .mockResolvedValueOnce({ status: 'requires_restart' as const });
    let modelSource: {
      read(): Readonly<{
        currentModelId?: string | null;
        models?: readonly Readonly<{ id: string; name: string; contextWindowTokens?: number }>[];
      }>;
    } | null = null;
    const sessionContext = {
      ...context,
      session: {
        services: {
          activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
          models: {
            bind(source: NonNullable<typeof modelSource>) {
              modelSource = source;
              return { dispose() {} };
            },
          },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const currentBinding = {
      connectionId: ProviderConnectionIdSchema.parse('pc_deepseek'),
      model: {
        id: 'deepseek-ai/DeepSeek-V3.1',
        name: 'DeepSeek V3.1',
        contextWindowTokens: 128_000,
        capabilities: { reasoningControls: 'unknown' as const },
      },
      materialization: { v: 1 as const, kind: 'spawnEnv' as const },
    } satisfies AgentSessionProviderBinding;
    const nextBinding = {
      ...currentBinding,
      model: {
        id: 'deepseek-ai/DeepSeek-V3.2',
        name: 'DeepSeek V3.2',
        contextWindowTokens: 256_000,
        capabilities: { reasoningControls: 'supported' as const },
        modelOptions: [{
          id: 'reasoning_effort',
          name: 'Reasoning',
          type: 'select',
          currentValue: 'medium',
          options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
        }],
      },
    } satisfies AgentSessionProviderBinding;
    const rejectedBinding = {
      ...currentBinding,
      model: {
        id: 'deepseek-ai/DeepSeek-V4',
        name: 'DeepSeek V4',
        contextWindowTokens: 512_000,
      },
    } satisfies AgentSessionProviderBinding;
    const deferredBinding = {
      ...currentBinding,
      model: {
        id: 'deepseek-ai/DeepSeek-V3.3',
        name: 'DeepSeek V3.3',
        contextWindowTokens: 384_000,
      },
    } satisfies AgentSessionProviderBinding;
    const baseConfiguration = {
      mode: { value: null, updatedAtMs: 1 },
      model: { value: currentBinding.model.id, updatedAtMs: 1 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 1 },
      options: {},
    };
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({ ...native.runtime, updateProviderConfiguration }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-provider-switch',
      cwd: '/repo',
      configuration: baseConfiguration,
      providerBinding: currentBinding,
    }, sessionContext);

    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      model: { value: nextBinding.model.id, updatedAtMs: 2 },
      options: {
        reasoning_effort: { value: 'high', updatedAtMs: 2 },
      },
      providerBinding: nextBinding,
    })).resolves.toMatchObject({ status: 'applied' });
    expect(updateProviderConfiguration).toHaveBeenLastCalledWith(expect.objectContaining({
      modelId: nextBinding.model.id,
      providerBinding: nextBinding,
      configOption: { id: 'reasoning_effort', value: 'high' },
    }));
    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      currentModelId: null,
      currentReasoningEffort: { modelId: nextBinding.model.id, providerConnectionId: nextBinding.connectionId, value: null },
      models: [nextBinding.model],
    });

    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      model: { value: 'deepseek-ai/DeepSeek-V3.3', updatedAtMs: 3 },
    })).resolves.toMatchObject({ status: 'rejected' });
    expect(updateProviderConfiguration).toHaveBeenCalledTimes(1);
    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      currentModelId: null,
      currentReasoningEffort: { modelId: nextBinding.model.id, providerConnectionId: nextBinding.connectionId, value: null },
      models: [nextBinding.model],
    });

    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      model: { value: deferredBinding.model.id, updatedAtMs: 4 },
      providerBinding: deferredBinding,
    })).resolves.toMatchObject({ status: 'deferred' });
    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      currentModelId: null,
      currentReasoningEffort: { modelId: deferredBinding.model.id, providerConnectionId: deferredBinding.connectionId, value: null },
      models: [deferredBinding.model],
    });

    await expect(session.updateConfiguration?.({
      ...baseConfiguration,
      model: { value: rejectedBinding.model.id, updatedAtMs: 5 },
      providerBinding: rejectedBinding,
    })).resolves.toMatchObject({ status: 'rejected' });
    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      currentModelId: null,
      currentReasoningEffort: { modelId: deferredBinding.model.id, providerConnectionId: deferredBinding.connectionId, value: null },
      models: [deferredBinding.model],
    });

    await session.dispose();
  });

  it('publishes leaf usage through the canonical AgentRuntime usage event', async () => {
    const native = createNativeOperations('session-provider-usage');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => native.runtime });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-provider-usage',
      cwd: '/repo',
    }, context as unknown as AgentSessionRuntimeContext);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    native.publishUsage({
      provider: 'claude',
      source: 'claude-assistant-usage',
      scope: 'turn_delta',
      turnId: 'host-paid-turn',
      key: 'claude-session',
      modelId: 'deepseek-ai/DeepSeek-V3.1',
      tokens: {
        input: 10,
        output: 5,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 15,
      },
      cost: null,
      contextUsedTokens: null,
      contextWindowTokens: null,
    });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'usage-observed',
        observationId: expect.any(String),
        source: 'claude-assistant-usage',
        scope: 'turn_delta',
        turnId: 'host-paid-turn',
        modelId: 'deepseek-ai/DeepSeek-V3.1',
        tokens: {
          input: 10,
          output: 5,
          reasoning: 0,
          cacheRead: 0,
          cacheWrite: 0,
          total: 15,
        },
      }),
    ]));

    await session.dispose();
  });

  it('preserves native usage identity on replay and creates distinct new observations after reopen', async () => {
    const observation = {
      provider: 'claude', source: 'claude-assistant-usage', scope: 'turn_delta',
      key: 'claude-session', modelId: null,
      tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
      cost: null, contextUsedTokens: null, contextWindowTokens: null,
    } satisfies ClaudeUsageObservation;
    const ids: string[] = [];
    const observedTimes: number[] = [];
    const accounting: unknown[] = [];
    for (const kind of ['create', 'resume'] as const) {
      const native = createNativeOperations('session-usage-reopen');
      const request = kind === 'resume'
        ? { kind, sessionId: 'session-usage-reopen', cwd: '/repo', providerSessionId: 'claude-provider-session' }
        : { kind, sessionId: 'session-usage-reopen', cwd: '/repo' };
      const session = createClaudeNativeSessionRuntimeFromOperations(native.runtime, request, context);
      session.watch((event) => {
        if (event.kind === 'usage-observed') {
          ids.push(event.observationId);
          observedTimes.push(event.emittedAtMs);
          accounting.push(event.accounting);
        }
      });
      const witnessed = { ...observation, nativeSessionId: 'native-message-session', inferenceId: 'shared-request-message' };
      native.publishUsage({ ...witnessed, nativeRecordId: 'native-assistant-1', observedAtMs: 100 });
      native.publishUsage({ ...witnessed, nativeRecordId: kind === 'create' ? 'native-assistant-2' : 'native-assistant-3' });
      native.publishUsage({ ...witnessed, nativeRecordId: 'native-assistant-1', observedAtMs: 100 });
      native.publishUsage(witnessed);
      await session.dispose();
    }
    expect(ids[0]).toBe(ids[2]);
    expect(ids[0]).toBe(ids[4]);
    expect(ids[0]).toBe(ids[6]);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).not.toBe(ids[5]);
    expect(ids[3]).not.toBe(ids[7]);
    expect(new Set(ids).size).toBe(5);
    expect(observedTimes[0]).toBe(100);
    expect(observedTimes[2]).toBe(100);
    expect(observedTimes[4]).toBe(100);
    expect(observedTimes[6]).toBe(100);
    const accountingBase = { nativeSessionId: 'native-message-session', inferenceId: 'shared-request-message', inputIncludesCache: false, outputIncludesReasoning: true };
    expect(accounting).toEqual([
      { ...accountingBase, replayObservationId: ids[0] },
      { ...accountingBase, replayObservationId: ids[1] },
      { ...accountingBase, replayObservationId: ids[0] },
      accountingBase,
      { ...accountingBase, replayObservationId: ids[0] },
      { ...accountingBase, replayObservationId: ids[5] },
      { ...accountingBase, replayObservationId: ids[0] },
      accountingBase,
    ]);
    const unidentified = createNativeOperations('host-session-without-native-id');
    const unknownNativeSession = createClaudeNativeSessionRuntimeFromOperations({
      ...unidentified.runtime, readProviderIdentity: () => ({ sessionId: null }),
    }, { kind: 'create', sessionId: 'host-session-without-native-id', cwd: '/repo' }, context);
    const unknownAccounting: unknown[] = [];
    unknownNativeSession.watch((event) => {
      if (event.kind === 'usage-observed') unknownAccounting.push(event.accounting);
    });
    unidentified.publishUsage({ ...observation, nativeRecordId: 'known-record' });
    expect(unknownAccounting).toEqual([{ inputIncludesCache: false, outputIncludesReasoning: true }]);
    await unknownNativeSession.dispose();
  });

  it('routes declared active goal mutations to the live Claude operation and retires the binding on dispose', async () => {
    const native = createNativeOperations('session-goals');
    const setGoal = vi.fn(async () => undefined);
    const clearGoal = vi.fn(async () => undefined);
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        setGoal,
        clearGoal,
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-goals',
      cwd: '/repo',
    }, context as unknown as AgentSessionRuntimeContext);
    expect(session.nativeGoalControlsSupported).toBe(true);
    const goalSource = {
      publish: vi.fn(async () => ({
        status: 'applied' as const,
        revision: 'goal-revision-1',
        sourceSequence: 1,
      })),
    };
    const controlContext = {
      session: {
        id: 'session-goals',
        cwd: '/repo',
        activity: 'active',
        connectedAccounts: [],
      },
      goalSource,
    } as never;

    await expect(runtime.sessions.goals?.set(
      { objective: 'Ship native Claude goals' },
      controlContext,
    )).resolves.toMatchObject({ status: 'pending' });
    await expect(runtime.sessions.goals?.clear(controlContext)).resolves.toMatchObject({
      status: 'pending',
    });
    expect(setGoal).toHaveBeenCalledWith('Ship native Claude goals', undefined);
    expect(clearGoal).toHaveBeenCalledTimes(1);

    await session.dispose();
    await expect(runtime.sessions.goals?.set(
      { objective: 'Must not reach a retired runtime' },
      controlContext,
    )).resolves.toMatchObject({
      status: 'unavailable',
      diagnostic: { code: 'claude_goal_live_session_unavailable' },
    });
  });

  it('does not advertise active native goals for an opener without goal operations', async () => {
    const runtime = createTestClaudeNativeRuntime({
      openSession: ({ request }) => createNativeOperations(request.sessionId).runtime,
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-sdk-goals-unavailable',
      cwd: '/repo',
    }, context as unknown as AgentSessionRuntimeContext);
    expect(session.nativeGoalControlsSupported).toBe(false);
    await session.dispose();
  });

  it('refuses inactive Goal mutations without publishing a display-only objective', async () => {
    const runtime = createTestClaudeNativeRuntime({
      openSession: ({ request }) => createNativeOperations(request.sessionId).runtime,
    });
    const publish = vi.fn(async () => ({
      status: 'applied' as const,
      revision: 'goal-revision-inactive',
      sourceSequence: 1,
    }));
    const controlContext = {
      session: {
        id: 'session-goals-inactive',
        cwd: '/repo',
        activity: 'inactive',
        connectedAccounts: [],
      },
      goalSource: { publish },
    } as never;

    await expect(runtime.sessions.goals?.set(
      { objective: 'Resume with this goal' },
      controlContext,
    )).resolves.toMatchObject({
      status: 'unsupported',
      diagnostic: { code: 'inactive_agent_control_unsupported' },
    });

    await expect(runtime.sessions.goals?.clear(controlContext)).resolves.toMatchObject({
      status: 'unsupported',
      diagnostic: { code: 'inactive_agent_control_unsupported' },
    });
    expect(publish).not.toHaveBeenCalled();
  });

  it('protects shared native transcripts using the direct terminal launch environment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-terminal-retention-'));
    try {
      const nativeHome = join(root, 'native');
      const activeHome = join(root, 'managed');
      await mkdir(join(nativeHome, 'projects'), { recursive: true });
      await mkdir(activeHome);
      await symlink(join(nativeHome, 'projects'), join(activeHome, 'projects'), 'junction');
      await writeFile(join(nativeHome, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 365 }));
      await writeFile(join(activeHome, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 7 }));
      const runtime = createTestClaudeNativeRuntime({ openSession: ({ request }) => createNativeOperations(request.sessionId).runtime });
      const plan = await runtime.surfaces?.terminal?.resolveLaunch({
        sessionId: 'shared-transcripts', cwd: root, metadata: {}, modelSelection: null,
        launchEnvironment: { values: { CLAUDE_CONFIG_DIR: activeHome, HAPPIER_CLAUDE_NATIVE_CONFIG_DIR: nativeHome }, unset: [] },
      });
      const args = plan?.argv ?? [];
      expect(args.filter(arg => arg === '--settings')).toHaveLength(1);
      expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}')).toMatchObject({
        cleanupPeriodDays: 365,
        autoMemoryDirectory: join(await realpath(nativeHome), 'projects', (await realpath(root)).replace(/[^a-zA-Z0-9-]/g, '-'), 'memory'),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('enforces the host hands-off restriction in the native terminal launch', async () => {
    const runtime = createTestClaudeNativeRuntime({ openSession: ({ request }) => createNativeOperations(request.sessionId).runtime });
    const plan = await runtime.surfaces?.terminal?.resolveLaunch({
      sessionId: 'hands-off', cwd: '/repo', metadata: {}, modelSelection: null,
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'yolo', updatedAtMs: 0 }, options: {}, workspaceWrites: 'deny' },
    });
    const args = plan?.argv ?? [];
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}');
    expect(settings.permissions?.deny).toEqual(expect.arrayContaining(['Edit', 'Write', 'Bash']));
  });

  it('refuses confined direct terminal launch without a Session-owned permission hook', async () => {
    const runtime = createTestClaudeNativeRuntime({ openSession: ({ request }) => createNativeOperations(request.sessionId).runtime });
    await expect(runtime.surfaces?.terminal?.resolveLaunch({
      sessionId: 'confined-direct', cwd: '/repo', metadata: {}, modelSelection: null,
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'yolo', updatedAtMs: 0 }, options: {},
        allowedTools: ['mcp__wilson__*'], unlistedTools: 'deny' },
    })).rejects.toMatchObject({ code: 'claude_tool_policy_requires_session_hooks' });
  });

  it('declares a host-owned terminal launch plan from the current configuration snapshot', async () => {
    const runtime = createTestClaudeNativeRuntime({
      openSession: ({ request }) => createNativeOperations(request.sessionId).runtime,
    });

    const plan = await Promise.resolve(runtime.surfaces?.terminal?.resolveLaunch({
      sessionId: 'session-1',
      cwd: '/repo',
      metadata: {},
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: 'claude-sonnet-4-6', updatedAtMs: 1 },
        permissionIntent: { value: 'acceptEdits', updatedAtMs: 1 },
        options: {},
      },
      modelSelection: {
        agentTargetKey: 'backend:claude',
        providerConnectionId: null,
        modelId: 'claude-sonnet-4-6',
      },
    }));
    expect(plan).toEqual({
      argv: [
        '--model',
        'claude-sonnet-4-6',
        '--permission-mode',
        'acceptEdits',
        '--settings',
        expect.any(String),
      ],
      process: { stdio: 'inherit', windowsHide: true },
      presentation: {
        onLaunch: { target: 'local', reason: 'claude_terminal_runtime_launcher_start' },
        onExit: { target: 'remote', reason: 'claude_terminal_runtime_launcher_exit' },
      },
    });
    expect(JSON.parse(plan!.argv[plan!.argv.indexOf('--settings') + 1])).toMatchObject({
      permissions: { allow: expect.arrayContaining(['mcp__happier__change_title', 'mcp__happier__session_title_set']) },
    });
  });

  it('acknowledges bypass mode in the host-owned interactive terminal launch overlay', async () => {
    const runtime = createTestClaudeNativeRuntime({
      openSession: ({ request }) => createNativeOperations(request.sessionId).runtime,
    });

    const plan = await Promise.resolve(runtime.surfaces?.terminal?.resolveLaunch({
      sessionId: 'session-yolo',
      cwd: '/repo',
      metadata: {},
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'yolo', updatedAtMs: 1 },
        options: {},
      },
      modelSelection: null,
    }));

    expect(plan?.argv).toEqual([
      '--permission-mode',
      'bypassPermissions',
      '--settings',
      expect.any(String),
    ]);
    expect(JSON.parse(plan!.argv[plan!.argv.indexOf('--settings') + 1])).toMatchObject({
      skipDangerousModePermissionPrompt: true,
      permissions: { allow: expect.arrayContaining(['mcp__happier__change_title', 'mcp__happier__session_title_set']) },
    });
  });

  it('does not override the configured Claude default when the host has no active selection', async () => {
    const runtime = createTestClaudeNativeRuntime({
      openSession: ({ request }) => createNativeOperations(request.sessionId).runtime,
    });

    const plan = await Promise.resolve(runtime.surfaces?.terminal?.resolveLaunch({
      sessionId: 'session-1',
      cwd: '/repo',
      metadata: {},
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'default', updatedAtMs: 1 },
        options: {},
      },
      modelSelection: null,
    }));
    expect(plan).toMatchObject({ argv: [
      '--settings',
      expect.any(String),
    ] });
    expect(JSON.parse(plan!.argv[plan!.argv.indexOf('--settings') + 1])).toMatchObject({
      permissions: { allow: expect.arrayContaining(['mcp__happier__change_title', 'mcp__happier__session_title_set']) },
    });
  });

  it.each([
    { update: { status: 'applied', timing: 'queued_until_safe_window' }, admitted: true },
    { update: { status: 'applied', timing: 'scheduled_for_next_prompt' }, admitted: false },
    { update: { status: 'requires_restart' }, admitted: false },
  ] as const)('handles the input permission outcome $update', async ({ update, admitted }) => {
    const native = createNativeOperations('session-input-permission');
    const session = createClaudeNativeSessionRuntimeFromOperations({
      ...native.runtime,
      async updateProviderConfiguration() {
        return update;
      },
    }, { kind: 'create', sessionId: 'session-input-permission', cwd: '/repo' }, context);
    try {
      await expect(session.send({
        inputIds: ['input-permission'],
        input: { text: 'Inspect the change' },
        delivery: { kind: 'newTurn', turnId: 'turn-permission' },
      }, { permissionIntent: 'plan' })).resolves.toMatchObject(admitted
        ? { status: 'admitted' }
        : {
          status: 'rejected',
          retryable: false,
          diagnostic: { code: 'execution_run_permission_intent_rejected' },
        });
    } finally {
      await session.dispose();
    }
  });

  it('publishes input rejection when Claude proves spawn failed before prompt transport', async () => {
    const native = createNativeOperations('session-rejected');
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        async sendProviderTurnPrompt() {
          return {
            kind: 'rejected_before_effect',
            reason: 'Claude process spawn failed before prompt transport.',
          };
        },
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-rejected',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-rejected'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'turn-rejected' },
    })).resolves.toMatchObject({ status: 'rejected' });
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-rejected',
      inputIds: ['input-rejected'],
    }));
  });

  it('does not leak buffered Claude lifecycle when prompt transport rejects before effect', async () => {
    const native = createNativeOperations('session-provider-evidence');
    let begunTurnId: string | undefined;
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        beginProviderTurn(turnId?: string) {
          begunTurnId = turnId;
          native.publish({
            kind: 'turn-start',
            sessionId: 'session-provider-evidence',
            turnId: turnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 9,
            startedBy: 'host',
          });
        },
        async sendProviderTurnPrompt() {
          native.publish({
            kind: 'turn-failed',
            sessionId: 'session-provider-evidence',
            turnId: begunTurnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 10,
            issue: {
              code: 'claude_failed_before_transport',
              source: 'provider_error',
              agentId: 'claude',
              sanitizedPreview: 'Claude failed before prompt transport.',
            },
          });
          return {
            kind: 'rejected_before_effect',
            reason: 'Claude failed before prompt transport.',
          };
        },
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-provider-evidence',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-provider-evidence'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'turn-provider-evidence' },
    })).resolves.toMatchObject({ status: 'rejected' });
    expect(events.some((event) => event.kind === 'input-accepted')).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-rejected',
      inputIds: ['input-provider-evidence'],
    }));
    expect(events.some((event) => (
      event.kind === 'turn-start'
      || event.kind === 'turn-progress'
      || event.kind === 'turn-complete'
      || event.kind === 'turn-failed'
      || event.kind === 'turn-cancelled'
      || event.kind === 'message-delta'
      || event.kind === 'tool-call'
      || event.kind === 'tool-progress'
      || event.kind === 'tool-result'
    ))).toBe(false);
  });

  it('waits for exact prompt transport before accepting and publishes acceptance before buffered output', async () => {
    const native = createNativeOperations('session-exact-transport');
    const transport = deferred<Readonly<{ kind: 'accepted' }>>();
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        async sendProviderTurnPrompt() {
          return await transport.promise;
        },
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-exact-transport',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    const send = session.send({
      inputIds: ['input-exact-transport'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'turn-exact-transport' },
    });
    native.publish({
      kind: 'turn-failed',
      sessionId: 'session-exact-transport',
      turnId: 'turn-exact-transport',
      emittedAtMs: 10,
      issue: {
        code: 'claude_failed_while_transport_blocked',
        source: 'provider_error',
        agentId: 'claude',
        sanitizedPreview: 'Claude failed while transport was blocked.',
      },
    });
    await Promise.resolve();
    expect(events.some((event) => event.kind === 'input-accepted')).toBe(false);

    transport.resolve({ kind: 'accepted' });
    await expect(send).resolves.toEqual({ status: 'admitted' });
    const decisiveKinds = events
      .map((event) => event.kind)
      .filter((kind) => kind === 'input-accepted' || kind === 'turn-failed');
    expect(decisiveKinds).toEqual(['input-accepted', 'turn-failed']);
  });

  it('publishes the incumbent completion after a Claude steer has uncertain custody', async () => {
    const native = createNativeOperations('session-unknown-steer');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => ({
      ...native.runtime,
      async steerProviderTurn() {
        native.publish({ kind: 'turn-complete', sessionId: 'session-unknown-steer', turnId: 'turn-1', emittedAtMs: 10 });
        return { kind: 'effect_may_have_occurred', reason: 'transport disconnected after write attempt' };
      },
    }) });
    const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session-unknown-steer', cwd: '/repo' }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));
    await session.send({ inputIds: ['original'], input: { text: 'Start working' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' } });

    await expect(session.send({ inputIds: ['steer'], input: { text: 'Change direction' },
      delivery: { kind: 'steer', turnId: 'turn-1' } })).resolves.toMatchObject({ status: 'unavailable' });
    expect(events.filter(event => event.kind === 'input-custody-unknown' || event.kind === 'turn-complete')).toEqual([
      expect.objectContaining({ kind: 'input-custody-unknown', inputIds: ['steer'] }),
      expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-1' }),
    ]);
  });

  it('keeps the events of the next message in order when an unread steer is refused only then', async () => {
    const native = createNativeOperations('session-late-steer');
    const publish = (event: Readonly<Record<string, unknown>>) =>
      native.publish({ sessionId: 'session-late-steer', emittedAtMs: 10, ...event } as Parameters<typeof native.publish>[0]);
    const steer = createDeferred<ClaudeRuntimePromptSubmissionOutcome>();
    const next = createDeferred<ClaudeRuntimePromptSubmissionOutcome>();
    let prompts = 0;
    const runtime = createTestClaudeNativeRuntime({ openSession: () => ({
      ...native.runtime,
      sendProviderTurnPrompt: async () => ++prompts === 1 ? { kind: 'accepted' } : await next.promise,
      steerProviderTurn: async () => await steer.promise,
    }) });
    const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session-late-steer', cwd: '/repo' }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));
    await session.send({ inputIds: ['original'], input: { text: 'Start working' }, delivery: { kind: 'newTurn', turnId: 'turn-1' } });
    events.length = 0;

    const steered = session.send({ inputIds: ['steer'], input: { text: 'Also this' }, delivery: { kind: 'steer', turnId: 'turn-1' } });
    publish({ kind: 'turn-cancelled', turnId: 'turn-1' });
    const sent = session.send({ inputIds: ['next'], input: { text: 'Next' }, delivery: { kind: 'newTurn', turnId: 'turn-2' } });
    publish({ kind: 'turn-start', turnId: 'turn-2', startedBy: 'host' });
    steer.resolve({ kind: 'rejected_before_effect', error: new Error('Stopped'), retryable: false });
    await expect(steered).resolves.toMatchObject({ status: 'rejected' });
    next.resolve({ kind: 'accepted' });
    await expect(sent).resolves.toEqual({ status: 'admitted' });

    expect(events.map(event => [event.kind, 'turnId' in event ? event.turnId : 'inputIds' in event ? event.inputIds[0] : null])).toEqual([
      ['turn-cancelled', 'turn-1'], ['input-rejected', 'steer'], ['input-accepted', 'next'], ['turn-start', 'turn-2'],
    ]);
  });

  it('keeps exact transport acceptance monotonic across a later turn failure', async () => {
    const native = createNativeOperations('session-accepted-then-failed');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => native.runtime });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-accepted-then-failed',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-accepted-then-failed'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'turn-accepted-then-failed' },
    })).resolves.toEqual({ status: 'admitted' });
    native.publish({
      kind: 'turn-failed',
      sessionId: 'session-accepted-then-failed',
      turnId: 'turn-accepted-then-failed',
      emittedAtMs: 10,
      issue: {
        code: 'claude_failed_after_transport',
        source: 'provider_error',
        agentId: 'claude',
        sanitizedPreview: 'Claude failed after prompt transport.',
      },
    });

    expect(events.filter((event) => event.kind === 'input-accepted')).toHaveLength(1);
    expect(events.some((event) => (
      event.kind === 'input-rejected' || event.kind === 'input-custody-unknown'
    ))).toBe(false);
  });

  it('preserves Unified terminal acceptance through its exact provider callback', async () => {
    const native = createNativeOperations('session-unified-provider-acceptance');
    let publishProviderAcceptance:
      ((info: Readonly<{ localIds?: readonly string[] }>) => void) | null = null;
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        promptCustody: 'unified_terminal' as const,
        publishInitialSteerStatus() {},
        async sendProviderTurnPrompt() {
          return { kind: 'custody_observed' as const };
        },
        setOnPromptAcceptedByProvider(handler) {
          publishProviderAcceptance = handler;
        },
        setOnPromptTerminallyRejectedBeforeProvider() {},
        setOnPromptDeliveryOutcome() {},
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-unified-provider-acceptance',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-unified-provider-acceptance'],
      input: { text: 'hello from terminal' },
      delivery: { kind: 'newTurn', turnId: 'turn-unified-provider-acceptance' },
    })).resolves.toEqual({ status: 'admitted' });
    expect(events.some((event) => event.kind === 'input-accepted')).toBe(false);

    publishProviderAcceptance?.({ localIds: ['input-unified-provider-acceptance'] });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-accepted',
      inputIds: ['input-unified-provider-acceptance'],
    }));
  });

  it('does not leak a buffered lifecycle when Unified terminal rejects before provider custody', async () => {
    const native = createNativeOperations('session-unified-provider-rejection');
    let publishProviderRejection: (() => void) | null = null;
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        promptCustody: 'unified_terminal' as const,
        publishInitialSteerStatus() {},
        beginProviderTurn(turnId?: string) {
          native.publish({
            kind: 'turn-start',
            sessionId: 'session-unified-provider-rejection',
            turnId: turnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 10,
            startedBy: 'host',
          });
        },
        async sendProviderTurnPrompt() {
          for (const kind of ['turn-start', 'turn-complete'] as const) {
            native.publish({ kind, sessionId: 'session-unified-provider-rejection', turnId: 'answer', emittedAtMs: 11, startedBy: 'provider' } as never);
          }
          publishProviderRejection?.();
          return { kind: 'custody_observed' as const };
        },
        setOnPromptAcceptedByProvider() {},
        setOnPromptTerminallyRejectedBeforeProvider(handler) {
          publishProviderRejection = () => handler({
            localIds: ['input-unified-provider-rejection'],
            userMessageSeq: null,
          });
        },
        setOnPromptDeliveryOutcome() {},
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-unified-provider-rejection',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-unified-provider-rejection'],
      input: { text: 'rejected from terminal' },
      delivery: { kind: 'newTurn', turnId: 'turn-unified-provider-rejection' },
    })).resolves.toMatchObject({ status: 'rejected' });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-rejected',
      inputIds: ['input-unified-provider-rejection'],
    }));
    // The turn Claude was finishing by itself isn't part of the refused message.
    expect(events.flatMap(event => 'turnId' in event && event.turnId === 'answer' ? [event.kind] : [])).toEqual(['turn-start', 'turn-complete']);
    expect(events.filter(event => !('turnId' in event && event.turnId === 'answer')).some((event) => (
      event.kind === 'turn-start'
      || event.kind === 'turn-progress'
      || event.kind === 'turn-complete'
      || event.kind === 'turn-failed'
      || event.kind === 'turn-cancelled'
      || event.kind === 'message-delta'
      || event.kind === 'tool-call'
      || event.kind === 'tool-progress'
      || event.kind === 'tool-result'
    ))).toBe(false);
  });

  it('keeps a Unified terminal draft rejection nonterminal and isolates it to the affected input', async () => {
    const native = createNativeOperations('session-unified-draft-rejection');
    let publishProviderAcceptance: (() => void) | null = null;
    let publishProviderRejection: (() => void) | null = null;
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        promptCustody: 'unified_terminal' as const,
        publishInitialSteerStatus() {},
        async sendProviderTurnPrompt() {
          return { kind: 'custody_observed' as const };
        },
        setOnPromptAcceptedByProvider(handler) {
          publishProviderAcceptance = () => handler({
            localIds: ['input-unified-draft-later'],
          });
        },
        setOnPromptTerminallyRejectedBeforeProvider(handler) {
          publishProviderRejection = () => handler({
            localIds: ['input-unified-draft-rejected'],
            userMessageSeq: null,
          });
        },
        setOnPromptDeliveryOutcome() {},
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-unified-draft-rejection',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-unified-draft-rejected'],
      input: { text: 'blocked by terminal draft' },
      delivery: { kind: 'newTurn', turnId: 'turn-unified-draft-rejected' },
    })).resolves.toEqual({ status: 'admitted' });

    native.publish({
      kind: 'backend-error',
      sessionId: 'session-unified-draft-rejection',
      emittedAtMs: 10,
      error: {
        code: 'claude_unified_terminal_user_draft_blocking',
        message: 'Terminal draft blocks this queued input.',
      },
    });
    publishProviderRejection?.();

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-rejected',
      inputIds: ['input-unified-draft-rejected'],
      diagnostic: expect.objectContaining({ code: 'claude_send_rejected' }),
      retryable: true,
    }));
    expect(events.some((event) => event.kind === 'runtime-ended')).toBe(false);

    await expect(session.send({
      inputIds: ['input-unified-draft-later'],
      input: { text: 'continue after draft rejection' },
      delivery: { kind: 'newTurn', turnId: 'turn-unified-draft-later' },
    })).resolves.toEqual({ status: 'admitted' });
    publishProviderAcceptance?.();

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-accepted',
      inputIds: ['input-unified-draft-later'],
    }));
  });

  it('projects a provider session identity published after native session startup', async () => {
    const native = createNativeOperations('session-late-provider-identity');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => native.runtime });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-late-provider-identity',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    native.publish({
      kind: 'session-id-publish',
      sessionId: 'session-late-provider-identity',
      emittedAtMs: 10,
      publishedSessionId: 'claude-provider-late',
      source: 'claude-native',
    });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'provider-session-id',
      providerSessionId: 'claude-provider-late',
    }));
    // A publish that carried no log path must not invent one.
    expect(events.find((event) => (
      event.kind === 'provider-session-id' && event.providerSessionId === 'claude-provider-late'
    ))).not.toHaveProperty('nativeSessionLogPath');
  });

  it('carries the Claude transcript path in the same host event as the id whose log it names', async () => {
    const native = createNativeOperations('session-proven-provider-identity');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => native.runtime });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-proven-provider-identity',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    native.publish({
      kind: 'session-id-publish',
      sessionId: 'session-proven-provider-identity',
      emittedAtMs: 10,
      publishedSessionId: 'claude-provider-proven',
      source: 'claude-unified-session-start',
      nativeSessionLogPath: '  /tmp/claude/claude-provider-proven.jsonl  ',
    });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'provider-session-id',
      providerSessionId: 'claude-provider-proven',
      nativeSessionLogPath: '/tmp/claude/claude-provider-proven.jsonl',
    }));
  });

  it('treats a blank Claude transcript path as no log path rather than an empty one', async () => {
    const native = createNativeOperations('session-blank-proof-identity');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => native.runtime });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-blank-proof-identity',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    native.publish({
      kind: 'session-id-publish',
      sessionId: 'session-blank-proof-identity',
      emittedAtMs: 10,
      publishedSessionId: 'claude-provider-blank-proof',
      source: 'claude-unified-session-start',
      nativeSessionLogPath: '   ',
    });

    const projected = events.find((event) => (
      event.kind === 'provider-session-id' && event.providerSessionId === 'claude-provider-blank-proof'
    ));
    expect(projected).toBeDefined();
    expect(projected).not.toHaveProperty('nativeSessionLogPath');
  });

  it('drops a Claude session-id publish that carries no usable provider session id', async () => {
    const native = createNativeOperations('session-empty-provider-identity');
    const runtime = createTestClaudeNativeRuntime({ openSession: () => native.runtime });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-empty-provider-identity',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));
    const identityPublishCount = () => events
      .filter((event) => event.kind === 'provider-session-id').length;
    const publishedBefore = identityPublishCount();

    native.publish({
      kind: 'session-id-publish',
      sessionId: 'session-empty-provider-identity',
      emittedAtMs: 10,
      publishedSessionId: '',
      source: 'claude-unified-session-start',
      nativeSessionLogPath: '/tmp/claude/orphan-proof.jsonl',
    });

    // No id means no identity to publish: neither the empty id nor its orphan
    // log path may reach the host.
    expect(identityPublishCount()).toBe(publishedBefore);
    expect(events.some((event) => (
      event.kind === 'provider-session-id' && 'nativeSessionLogPath' in event
    ))).toBe(false);
  });

  it('delivers declared follow-up input as the next Claude turn while preserving native custody', async () => {
    const native = createNativeOperations('session-follow-up');
    const send = vi.fn(native.runtime.sendProviderTurnPrompt);
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({ ...native.runtime, sendProviderTurnPrompt: send }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-follow-up',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-follow-up'],
      input: { text: 'continue' },
      delivery: { kind: 'followUp', turnId: 'turn-2', afterTurnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(send).toHaveBeenCalledWith('continue', expect.objectContaining({
      localId: 'input-follow-up',
      localIds: ['input-follow-up'],
    }));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-accepted',
      delivery: { kind: 'followUp', turnId: 'turn-2' },
    }));
  });

  it('publishes the Claude provider session identity through the Session-native boundary', async () => {
    const native = createNativeOperations('execution-run-checkpoint');
    const sendProviderTurnPrompt = vi.fn(async () => {
      native.publish({
        kind: 'session-id-publish',
        sessionId: 'execution-run-checkpoint',
        emittedAtMs: 10,
        publishedSessionId: 'claude-checkpoint-1',
        source: 'claude-native',
      });
      return { kind: 'accepted' } as const;
    });
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        sendProviderTurnPrompt,
      }),
    });

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'execution-run-checkpoint',
      cwd: '/repo',
    }, context as unknown as AgentSessionRuntimeContext);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));
    await session.send({
      inputIds: ['checkpoint-input'],
      input: { text: 'run this' },
      delivery: { kind: 'newTurn', turnId: 'checkpoint-turn' },
    });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'provider-session-id',
      providerSessionId: 'claude-checkpoint-1',
    }));
    await session.dispose();
  });

  it('uses the same exact transport outcome for Session input', async () => {
    const native = createNativeOperations('execution-run-transport-unknown');
    const transport = deferred<Readonly<{ kind: 'accepted' }>>();
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        async sendProviderTurnPrompt() {
          return await transport.promise;
        },
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'execution-run-exact-transport',
      cwd: '/repo',
    }, context as unknown as AgentSessionRuntimeContext);
    let didSend = false;
    const send = session.send({
      inputIds: ['exact-transport-input'],
      input: { text: 'run this' },
      delivery: { kind: 'newTurn', turnId: 'exact-transport-turn' },
    });
    void send.then(() => {
      didSend = true;
    });

    await Promise.resolve();
    expect(didSend).toBe(false);
    transport.resolve({ kind: 'accepted' });
    await expect(send).resolves.toEqual({ status: 'admitted' });
    expect(didSend).toBe(true);
    await session.dispose();
  });

  it('keeps ambiguous Claude delivery as custody-unknown without leaking a buffered lifecycle', async () => {
    const native = createNativeOperations('session-unknown');
    let begunTurnId: string | undefined;
    const runtime = createTestClaudeNativeRuntime({
      openSession: () => ({
        ...native.runtime,
        beginProviderTurn(turnId?: string) {
          begunTurnId = turnId;
          native.publish({
            kind: 'turn-start',
            sessionId: 'session-unknown',
            turnId: turnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 9,
            startedBy: 'host',
          });
        },
        async sendProviderTurnPrompt() {
          native.publish({
            kind: 'turn-failed',
            sessionId: 'session-unknown',
            turnId: begunTurnId ?? 'unexpected-provider-turn-id',
            emittedAtMs: 10,
            issue: {
              code: 'claude_transport_ambiguous',
              source: 'transport_error',
              agentId: 'claude',
              sanitizedPreview: 'transport disconnected after write attempt',
            },
          });
          return {
            kind: 'effect_may_have_occurred',
            reason: 'transport disconnected after write attempt',
          };
        },
      }),
    });
    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'session-unknown',
      cwd: '/repo',
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch((event) => events.push(event));

    await expect(session.send({
      inputIds: ['input-unknown'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'turn-unknown' },
    })).resolves.toMatchObject({ status: 'unavailable', retryable: true });
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-custody-unknown',
      inputIds: ['input-unknown'],
    }));
    expect(events.some((event) => event.kind === 'input-accepted')).toBe(false);
    expect(events.some((event) => (
      event.kind === 'turn-start'
      || event.kind === 'turn-progress'
      || event.kind === 'turn-complete'
      || event.kind === 'turn-failed'
      || event.kind === 'turn-cancelled'
      || event.kind === 'message-delta'
      || event.kind === 'tool-call'
      || event.kind === 'tool-progress'
      || event.kind === 'tool-result'
    ))).toBe(false);
  });

  it('preserves the ambient external sandbox assertion in the installed-effort probe', async () => {
    const previousSandbox = process.env.IS_SANDBOX;
    process.env.IS_SANDBOX = '1';
    const runs: Array<Readonly<{ env?: Readonly<Record<string, string>> }>> = [];
    const contextWithExec = {
      services: {
        exec: {
          readEnvironment: createSdkExecFixture().service.readEnvironment,
          systemTools: {
            resolve: async () => ({
              executable: { kind: 'systemTool' as const, id: 'claude-cli' },
              executablePath: '/managed/sandbox-probe/claude',
            }),
          },
          run: async (input: Readonly<{ env?: Readonly<Record<string, string>> }>) => {
            runs.push(input);
            return {
              termination: {
                observed: { kind: 'exit' as const, exitCode: 0 },
                requestedBy: { kind: 'none' as const },
              },
              stdout: new TextEncoder().encode('--effort <level>'),
              stderr: new Uint8Array(),
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          },
        },
      },
    } as unknown as AgentSessionRuntimeContext;

    try {
      await expect(resolveClaudeInstalledEffortSupport({
        request: {
          kind: 'create',
          sessionId: 'sandbox-effort-probe',
          cwd: '/repo',
          launchEnvironment: { values: {}, unset: [] },
        },
        context: contextWithExec,
      })).resolves.toBe(true);
      expect(runs[0]?.env).toMatchObject({ IS_SANDBOX: '1' });
    } finally {
      if (previousSandbox === undefined) delete process.env.IS_SANDBOX;
      else process.env.IS_SANDBOX = previousSandbox;
    }
  });
});
