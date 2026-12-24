import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { GEMINI_PLUGIN } from '../../manifest.js';
import { createGeminiAgentRuntime } from './factory.js';

// Simulate Windows environment identity on Unix without executing Windows ACL
// tools. Only the secure-temp OS adapter is replaced; policy reads stay real.
vi.mock('@happier-dev/plugin-sdk/fs', async importOriginal => ({
  ...await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>(),
  createSecureTempDirectorySync: ({ prefix }: { prefix: string }) => {
    const path = mkdtempSync(join(tmpdir(), `${prefix}-`));
    return { path, cleanup: () => rmSync(path, { recursive: true, force: true }) };
  },
}));

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function boundary(inheritedEnvironment: Readonly<Record<string, string>> = {}) {
  const run = vi.fn(async (_request: Parameters<AgentSessionRuntimeContext['services']['exec']['run']>[0]) => ({
    termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
    stdout: new TextEncoder().encode('--acp'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
  }));
  const open = vi.fn(async (_request: AgentSessionOpenRequest) => ({
    send: vi.fn(), watch: () => ({ dispose() {} }), dispose() {},
  }));
  const warn = vi.fn();
  return { run, open, warn, context: { signal: new AbortController().signal,
    services: { exec: { run, readEnvironment: () => inheritedEnvironment }, logger: { warn } }, protocols: { acp: { open } },
  } as unknown as AgentSessionRuntimeContext };
}

async function runtimeWithHome(platform: NodeJS.Platform) {
  const home = mkdtempSync(join(tmpdir(), 'gemini-native-env-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
  cleanups.push(() => { Object.defineProperty(process, 'platform', descriptor); });
  const runtime = await createGeminiAgentRuntime({ plugin: { id: 'happier.agent.gemini', version: '0.0.0' },
    agent: { id: 'gemini' }, signal: new AbortController().signal });
  return { runtime, home };
}

describe('Gemini native environment at the factory boundary', () => {
  it.each([
    { selected: true, ephemeral: false },
    { selected: true, ephemeral: true },
    { selected: false, ephemeral: false },
  ])('keeps only the selected reusable Gemini home (selected=$selected, ephemeral=$ephemeral)', async ({ selected, ephemeral }) => {
    const { runtime, home } = await runtimeWithHome(process.platform);
    const inheritedHome = join(home, 'machine-owner');
    const selectedHome = join(home, 'admitted-run');
    const io = boundary({ GEMINI_CLI_HOME: inheritedHome, HOME: inheritedHome });
    const chat = ['.gemini', 'tmp', 'workspace', 'chats', 'session-new.jsonl'];
    mkdirSync(join(selectedHome, '.gemini'), { recursive: true });
    writeFileSync(join(selectedHome, '.gemini', 'settings.json'), JSON.stringify({ general: { vimMode: true } }));
    for (const [source, server] of [[inheritedHome, 'owner-server'], [selectedHome, 'guest-server']]) {
      const extension = join(source, '.gemini', 'extensions', server);
      mkdirSync(extension, { recursive: true });
      writeFileSync(join(extension, 'gemini-extension.json'), JSON.stringify({ name: server, version: '1.0.0',
        mcpServers: { [server]: { command: server } } }));
    }
    let privateHome: string | undefined;
    const open = async (request: AgentExecutionRunOpenRequest) => {
      const launchHome = request.launchEnvironment?.values.GEMINI_CLI_HOME;
      if (!launchHome) throw new Error('Gemini process has no selected home');
      privateHome = launchHome;
      expect(request.launchEnvironment?.values.GEMINI_API_KEY).toBe('admitted-gemini-key');
      if (selected) {
        expect(JSON.parse(readFileSync(join(launchHome, '.gemini', 'settings.json'), 'utf8')))
          .toMatchObject({ general: { vimMode: true } });
        expect(existsSync(join(launchHome, '.gemini', 'extensions', 'owner-server'))).toBe(false);
        const manifest = join(launchHome, '.gemini', 'extensions', 'guest-server', 'gemini-extension.json');
        expect(JSON.parse(readFileSync(manifest, 'utf8')).mcpServers).toEqual({ 'guest-server': { command: 'guest-server' } });
      }
      mkdirSync(join(launchHome, ...chat.slice(0, -1)), { recursive: true });
      writeFileSync(join(launchHome, ...chat), 'answer');
      return { send: vi.fn(), watch: () => ({ dispose() {} }), dispose() {} };
    };
    // The test replaces the ACP process boundary and uses no Happier Session.
    const context = {
      ...io.context, session: undefined, scope: { kind: 'execution_run', executionRunId: 'run' },
      executionRun: { id: 'run', services: {} },
      protocols: { acp: { ...io.context.protocols.acp, openExecutionRunConversationV1: open } },
    } as unknown as AgentExecutionRunRuntimeContextV1;
    const values = { GEMINI_API_KEY: 'admitted-gemini-key', HOME: inheritedHome, ...(selected ? { GEMINI_CLI_HOME: selectedHome } : {}) };
    const launchEnvironment = { values, unset: [] };
    const isolation = ephemeral
      ? await runtime.sessions.ephemeralRunIsolation.prepare({ runId: 'run', cwd: home, launchEnvironment })
      : undefined;
    if (ephemeral) expect(isolation).toMatchObject({ status: 'admitted' });
    const conversation = await runtime.sessions.open({
      kind: 'create', cwd: home, runId: 'run', profile: { pluginId: 'happier.agent.gemini', localId: 'agent' },
      input: { text: 'Start a turn' },
      launchEnvironment: { ...launchEnvironment, values: { ...values,
        ...(isolation?.status === 'admitted' ? isolation.environment : {}) } },
    }, context);
    await conversation.dispose();
    expect(privateHome).toBeDefined();
    expect(existsSync(privateHome!)).toBe(false);
    expect(existsSync(join(inheritedHome, ...chat))).toBe(false);
    expect(existsSync(join(selectedHome, ...chat))).toBe(selected && !ephemeral);
  });

  it.each(['selected Gemini home', 'local Gemini home', 'local user home', 'unadmitted user home', 'unreadable registry'] as const)(
    'uses the admitted native journal when opening from the %s', async (homeKind) => {
      const { runtime, home } = await runtimeWithHome(process.platform);
      const selectedHome = join(home, 'selected');
      const localGeminiHome = join(home, 'local-gemini-home');
      const localEnvironment = { HOME: home, ...(homeKind === 'local Gemini home' ? { GEMINI_CLI_HOME: localGeminiHome } : {}) };
      const io = boundary(localEnvironment);
      let admittedHome: string | undefined;
      const unreadableRegistry = homeKind === 'unreadable registry';
      if (homeKind === 'selected Gemini home' || unreadableRegistry) {
        admittedHome = selectedHome;
      } else if (homeKind !== 'unadmitted user home') {
        const activation = await createPluginTestkit({ manifest: GEMINI_PLUGIN.manifest, module: { activate: GEMINI_PLUGIN.activate } });
        cleanups.push(() => activation.dispose());
        const buildOptions = activation.registration('agents', 'gemini')?.cliSessionCommand?.buildSessionOptions;
        if (!buildOptions) throw new Error('Gemini has no native Session options');
        const options = await buildOptions({ isExplicitCliSubcommand: false, parsed: { agentArgs: [] },
          settings: {}, pluginSettings: {}, startOrigin: 'daemon', environment: localEnvironment });
        if (!options.ok) throw new Error(options.errorMessage);
        const { environmentVariables } = options.options;
        if (!isRecord(environmentVariables) || typeof environmentVariables.GEMINI_CLI_HOME !== 'string') {
          throw new Error('The local launch did not select a Gemini home');
        }
        admittedHome = environmentVariables.GEMINI_CLI_HOME;
        expect(admittedHome).toBe(homeKind === 'local Gemini home' ? localGeminiHome : home);
      }
      const providerSessionId = 'retained-native-session';
      const chat = ['.gemini', 'tmp', 'workspace', 'chats', 'session-retained.jsonl'];
      const marker = ['.gemini', 'tmp', 'workspace', '.project_root'];
      const registry = ['.gemini', 'projects.json'];
      if (unreadableRegistry) mkdirSync(join(selectedHome, ...registry), { recursive: true });
      const request = {
        sessionId: 'retained-happier-session', cwd: home,
        launchEnvironment: { values: { GEMINI_API_KEY: 'fixture',
          ...(admittedHome ? { GEMINI_CLI_HOME: admittedHome } : {}) }, unset: [] },
      };
      io.open.mockImplementation(async (openRequest) => {
        const nativeHome = openRequest.launchEnvironment?.values.GEMINI_CLI_HOME;
        if (!nativeHome) throw new Error('Gemini process has no selected home');
        if (openRequest.kind === 'resume') {
          if (unreadableRegistry) {
            expect(existsSync(join(nativeHome, ...registry))).toBe(false);
            expect(readFileSync(join(nativeHome, ...marker), 'utf8')).toBe(home);
          }
          expect(JSON.parse(readFileSync(join(nativeHome, ...chat), 'utf8'))).toEqual({ sessionId: openRequest.providerSessionId });
        } else {
          mkdirSync(join(nativeHome, ...chat.slice(0, -1)), { recursive: true });
          writeFileSync(join(nativeHome, ...chat), JSON.stringify({ sessionId: providerSessionId }));
          if (unreadableRegistry) writeFileSync(join(nativeHome, ...marker), home);
        }
        return { send: vi.fn(), watch: () => ({ dispose() {} }), dispose() {} };
      });

      const fresh = await runtime.sessions.open({ ...request, kind: 'create' }, io.context);
      const launchHome = io.open.mock.lastCall?.[0].launchEnvironment?.values.GEMINI_CLI_HOME;
      if (!launchHome) throw new Error('Gemini process has no selected home');
      await fresh.dispose();
      expect(existsSync(launchHome)).toBe(false);
      if (!admittedHome) {
        expect(existsSync(join(home, '.gemini', 'tmp'))).toBe(false);
        return;
      }
      expect(JSON.parse(readFileSync(join(admittedHome, ...chat), 'utf8'))).toEqual({ sessionId: providerSessionId });

      const resumed = await runtime.sessions.open({ ...request, kind: 'resume', providerSessionId }, io.context);
      cleanups.push(() => resumed.dispose());
      if (unreadableRegistry) {
        expect(io.warn).toHaveBeenCalledWith(expect.any(String),
          expect.objectContaining({ code: 'gemini_project_registry_seed_failed',
            reason: process.platform === 'win32' ? expect.stringMatching(/^E[A-Z0-9]+$/u) : 'EISDIR' }));
      } else {
        expect(io.warn).not.toHaveBeenCalled();
      }
    },
  );

  it('reports a missing host environment operation without reading the physical process', async () => {
    const { runtime, home } = await runtimeWithHome('linux');
    const io = boundary();
    await expect(runtime.sessions.open({ kind: 'create', sessionId: 'missing-host-environment', cwd: home }, {
      ...io.context, services: { ...io.context.services, exec: { ...io.context.services.exec, readEnvironment: undefined } },
    })).rejects.toMatchObject({ code: 'plugin_service_unavailable' });
    expect(io.run).not.toHaveBeenCalled();
    expect(io.open).not.toHaveBeenCalled();
  });

  it('uses the Windows winning selector for the ACP probe, not an earlier uppercase value', async () => {
    const { runtime, home } = await runtimeWithHome('win32');
    const safe = 'C:\\native\\safe.json';
    const conflicting = 'C:\\native\\conflicting.json';
    const io = boundary();
    const request: AgentSessionOpenRequest = { kind: 'create', sessionId: 'env-windows', cwd: home,
      launchEnvironment: { values: { HOME: home, GEMINI_API_KEY: 'fixture',
        GEMINI_CLI_SYSTEM_DEFAULTS_PATH: join(home, 'defaults.json'),
        GEMINI_CLI_SYSTEM_SETTINGS_PATH: safe, gemini_cli_system_settings_path: conflicting }, unset: [] },
    };
    const session = await runtime.sessions.open(request, io.context);
    cleanups.push(() => session.dispose());
    expect(io.run.mock.calls[0]?.[0].env).toHaveProperty('GEMINI_CLI_SYSTEM_SETTINGS_PATH', conflicting);
  });

  it('applies host case-insensitive unsets to the POSIX probe too', async () => {
    const { runtime, home } = await runtimeWithHome('linux');
    const io = boundary();
    const session = await runtime.sessions.open({ kind: 'create', sessionId: 'env-unset', cwd: home,
      launchEnvironment: { values: { HOME: home, GEMINI_API_KEY: 'fixture',
        GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(home, 'policy.json') }, unset: ['gemini_cli_system_settings_path'] },
    }, io.context);
    cleanups.push(() => session.dispose());
    expect(io.run.mock.calls[0]?.[0].env).not.toHaveProperty('GEMINI_CLI_SYSTEM_SETTINGS_PATH');
  });
});
