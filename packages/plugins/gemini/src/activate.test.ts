import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { GEMINI_ACP_RUNTIME_DEFINITION } from './agent/acp/definition.js';
import { activate } from './activate.js';
import { PLUGIN_MANIFEST } from './manifest.js';

function disconnectedConnectedAccounts() {
  return {
    getBinding: vi.fn(async () => null),
    materialize: vi.fn(),
    requestSelection: vi.fn(),
    watch: vi.fn(() => ({ dispose() {} })),
  };
}

async function createGeminiRuntime() {
  const activation = await createPluginTestkit({
    manifest: PLUGIN_MANIFEST,
    module: { activate },
  });
  const factory = activation.registration('agents', 'gemini')?.factory;
  if (!factory) throw new Error('Expected Gemini Agent factory');
  const runtime = await factory({
    plugin: { id: 'happier.agent.gemini', version: '0.0.0' },
    agent: { id: 'gemini' },
    signal: new AbortController().signal,
  });
  await activation.dispose();
  return runtime;
}

describe('Gemini native runtime migration', () => {
  it.each([true, false])('applies normalized no-tools restrictions before ACP launch (restricted=%s)', async restricted => {
    const runtime = await createGeminiRuntime();
    const run = vi.fn(async () => ({
      termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
      stdout: new TextEncoder().encode('--acp'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
    }));
    const open = vi.fn(async (_request: AgentExecutionRunOpenRequest) => ({
      send: vi.fn(), stop: vi.fn(), watch: () => ({ dispose() {} }), dispose: vi.fn(),
    }));
    const conversation = (runtime.sessions?.open as AgentConversationOpener | undefined);
    if (!conversation) throw new Error('Gemini cannot open an execution run');
    const session = await conversation({
      kind: 'create', runId: 'gemini-tools', cwd: '/workspace', input: { text: 'answer' },
      profile: { pluginId: 'happier.agent.gemini', localId: 'gemini' },
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {},
        ...(restricted ? { allowedTools: [], unlistedTools: 'deny' as const } : {}) },
      mcpServers: { docs: { command: 'docs-server' } },
      launchEnvironment: { values: { GEMINI_API_KEY: 'fixture-key' }, unset: [] },
    }, { signal: new AbortController().signal, services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts: disconnectedConnectedAccounts() },
      protocols: { acp: { openExecutionRunConversationV1: open } } } as unknown as AgentExecutionRunRuntimeContextV1);
    const prepared = open.mock.calls[0]![0];
    const systemSettingsPath = prepared.launchEnvironment?.values.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
    try {
      if (restricted) {
        expect(prepared.mcpServers).toEqual({});
        expect(systemSettingsPath).toEqual(expect.any(String));
        expect(JSON.parse(readFileSync(systemSettingsPath!, 'utf8'))).toMatchObject({
          tools: { core: [] }, admin: { mcp: { enabled: false }, extensions: { enabled: false } },
        });
      } else {
        expect(prepared.mcpServers).toEqual({ docs: { command: 'docs-server' } });
        expect(systemSettingsPath).toBeUndefined();
      }
    } finally { await session.dispose(); }
    if (systemSettingsPath) expect(existsSync(systemSettingsPath)).toBe(false);
  });
  it.each([
    { noTools: true, nativeSandbox: undefined, explicitDefaults: false },
    { noTools: true, nativeSandbox: 'off', explicitDefaults: false },
    { noTools: false, nativeSandbox: 'off', explicitDefaults: false },
    { noTools: false, nativeSandbox: 'off', explicitDefaults: true },
  ] as const)('preserves the System files selected for a child ($noTools, $nativeSandbox, $explicitDefaults)', async ({
    noTools, nativeSandbox, explicitDefaults,
  }) => {
    const home = mkdtempSync(join(tmpdir(), 'gemini-system-settings-'));
    const systemPath = join(home, 'system.json');
    const defaultsPath = join(home, explicitDefaults ? 'selected-defaults.json' : 'system-defaults.json');
    const settings = { general: { vimMode: true }, tools: { sandbox: true },
      security: { toolSandboxing: true, auth: { selectedType: 'oauth-personal' } } };
    const defaults = { general: { preferredEditor: 'vim' } };
    try {
      writeFileSync(systemPath, JSON.stringify(settings));
      writeFileSync(defaultsPath, JSON.stringify(defaults));
      const runtime = await createGeminiRuntime();
      const run = vi.fn(async () => ({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
        stdout: new TextEncoder().encode('--acp'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      }));
      const open = vi.fn(async (_request: AgentSessionOpenRequest) => ({
        send: vi.fn(), stop: vi.fn(), watch: () => ({ dispose() {} }), dispose: vi.fn(),
      }));
      const session = await runtime.sessions.open({
        kind: 'create', sessionId: 'native-settings', cwd: home,
        configuration: {
          mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {},
          ...(noTools ? { allowedTools: [], unlistedTools: 'deny' } : {}),
          ...(nativeSandbox ? { nativeSandbox } : {}),
        },
        launchEnvironment: { values: { HOME: home, GEMINI_API_KEY: 'fixture-key', GEMINI_CLI_SYSTEM_SETTINGS_PATH: systemPath,
          ...(explicitDefaults ? { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: defaultsPath } : {}) }, unset: [] },
      }, {
        signal: new AbortController().signal,
        services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts: disconnectedConnectedAccounts() },
        protocols: { acp: { open } },
      } as unknown as AgentSessionRuntimeContext);
      try {
        const env = open.mock.lastCall?.[0].launchEnvironment?.values;
        const childSystemPath = env?.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
        const childDefaultsPath = env?.GEMINI_CLI_SYSTEM_DEFAULTS_PATH;
        if (!childSystemPath) throw new Error('Gemini child has no System settings');
        expect(childSystemPath).not.toBe(systemPath);
        expect(JSON.parse(readFileSync(childSystemPath, 'utf8'))).toEqual({
          ...settings, tools: { sandbox: nativeSandbox === undefined, ...(noTools ? { core: [] } : {}) },
          security: { ...settings.security, toolSandboxing: nativeSandbox === undefined },
          ...(noTools ? { admin: { mcp: { enabled: false }, extensions: { enabled: false } } } : {}),
        });
        expect(childDefaultsPath).toBe(defaultsPath);
        expect(JSON.parse(readFileSync(childDefaultsPath!, 'utf8'))).toEqual(defaults);
        expect(env?.GEMINI_SANDBOX).toBe(nativeSandbox === 'off' ? 'false' : undefined);
        expect(JSON.parse(readFileSync(systemPath, 'utf8'))).toEqual(settings);
      } finally {
        await session.dispose();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('reexports the activation compiled by its canonical public plugin definition', async () => {
    expect(Object.keys(PLUGIN_MANIFEST.contributes).sort()).toEqual([
      'agents',
      'connectedAccountDescriptors',
      'hooks',
      'resources',
      'systemTools',
      'ui',
    ]);
    expect(await import('./manifest.js')).toEqual(expect.objectContaining({
      GEMINI_PLUGIN: expect.objectContaining({ manifest: PLUGIN_MANIFEST, activate }),
    }));
  });

  it('declares only the raw Connected Account materialization kinds consumed by session launch', () => {
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.connectedAccounts).toEqual([{
      purpose: 'model_upstream',
      service: 'gemini-account',
      required: false,
      credentialKinds: ['token'],
      materializationKinds: ['files', 'environment'],
    }]);
  });

  it('registers only the focused data-only Connected Account launch facts before open', async () => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const launch = fixture.registration('agents', 'gemini')?.connectedAccountLaunch;

      expect(Object.keys(launch ?? {}).sort()).toEqual([
        'continuity',
        'environmentUnsetUses',
        'environmentUses',
        'fileEnvironmentUses',
        'stateSharingDescriptor',
        'switchContinuity',
      ]);
      expect(launch?.fileEnvironmentUses).toEqual([{
        purpose: 'model_upstream',
        fileId: 'google-service-account.json',
        environmentKey: 'GOOGLE_APPLICATION_CREDENTIALS',
      }]);
      expect(launch?.environmentUses).toEqual([
        { purpose: 'model_upstream', environmentKey: 'GEMINI_API_KEY' },
        { purpose: 'model_upstream', environmentKey: 'GOOGLE_API_KEY' },
        { purpose: 'model_upstream', environmentKey: 'GOOGLE_GENAI_USE_VERTEXAI' },
        { purpose: 'model_upstream', environmentKey: 'GOOGLE_CLOUD_PROJECT' },
        { purpose: 'model_upstream', environmentKey: 'GOOGLE_CLOUD_LOCATION' },
      ]);
      // A picked account's key must not go to an address set elsewhere; the model stays the person's choice.
      const unsetKeys = launch?.environmentUnsetUses?.map(({ environmentKey }) => environmentKey);
      expect(unsetKeys).toEqual(expect.arrayContaining(['GOOGLE_GEMINI_BASE_URL', 'GOOGLE_VERTEX_BASE_URL', 'GEMINI_CLI_CUSTOM_HEADERS']));
      expect(unsetKeys).not.toContain('GEMINI_MODEL');
      expect(launch?.continuity?.runtimeAuthAdapter).toMatchObject({
        classifyRuntimeAuthFailure: expect.any(Function),
        verifyProviderOutcome: expect.any(Function),
      });
      expect(launch?.continuity?.verifyResumeReachable).toBeTypeOf('function');
      const requests: Array<{ method: string; params: unknown }> = [];
      expect(await launch?.continuity?.verifyResumeReachable?.({ vendorResumeId: 'native-session', sessionFiles: {
        async verifyDeclaredPaths() { return { found: false }; },
        async findDeclaredCandidate() { return { found: false }; },
      }, nativeInspection: { cwd: '/real/gemini/workspace', withDeclaredJsonRpcClient: async (_command, inspect) => await inspect({
        request: async (method, params) => { requests.push({ method, params }); return {}; },
        notify: async () => undefined, onNotification: () => () => undefined, onRequest: () => () => undefined,
      }, new AbortController().signal) } })).toEqual({ ok: true, proof: 'native_session' });
      expect(requests.map(request => request.method)).toEqual(['initialize', 'session/load']);
      expect(requests[1]?.params).toMatchObject({ sessionId: 'native-session', cwd: '/real/gemini/workspace' });
      expect(launch?.stateSharingDescriptor).toEqual({
        nativeHome: { environmentKey: 'GEMINI_CLI_HOME', defaultRelativePath: '.',
          sourceEnvironmentKey: 'HAPPIER_GEMINI_NATIVE_CONFIG_SOURCE' },
        providerSupportStatus: 'supported',
        config: {
          supported: false,
          modes: ['isolated'],
          entries: [],
          unavailableReason: 'not_implemented',
        },
        state: {
          supported: true,
          modes: ['isolated', 'shared'],
          entries: [
            { path: '.gemini/tmp', mode: 'linked', createIfMissing: 'directory' },
            { path: '.gemini/projects.json', mode: 'linked' },
          ],
          sharedStatePrivacyRiskAcknowledgementRequired: true,
          symlinkUnavailableDegradePolicy: 'block_continuity',
        },
        authIsolation: {
          mode: 'process_env',
          secretEntries: [
            'GEMINI_API_KEY',
            'GOOGLE_API_KEY',
            'GOOGLE_GENAI_USE_VERTEXAI',
            'GOOGLE_CLOUD_PROJECT',
            'GOOGLE_CLOUD_LOCATION',
          ],
        },
      });
    } finally {
      await fixture.dispose();
    }
  });

  it('does not leak ambient daemon environment into the bounded native launch projection', async () => {
    const ambientKey = 'HAPPIER_GEMINI_UNDECLARED_SECRET';
    const previous = process.env[ambientKey];
    process.env[ambientKey] = 'must-not-reach-gemini';
    try {
      const runtime = await createGeminiRuntime();
      const run = vi.fn(async () => ({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
        stdout: new TextEncoder().encode('--acp'),
        stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      }));
      const open = vi.fn(async () => ({
        send: vi.fn(), watch: () => ({ dispose: () => undefined }), dispose: vi.fn(),
      }));

      const session = await runtime.sessions.open({
        kind: 'create', sessionId: 'gemini-bounded-env', cwd: '/workspace',
        launchEnvironment: { values: { GEMINI_API_KEY: 'AIzaPluginScopedKey' }, unset: [] },
      }, {
        signal: new AbortController().signal,
        services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts: disconnectedConnectedAccounts() },
        protocols: { acp: { open } },
      } as unknown as AgentSessionRuntimeContext);
      await session.dispose();

      const probeEnvironment = run.mock.calls[0]?.[0].env;
      expect(probeEnvironment).not.toHaveProperty(ambientKey);
      expect(probeEnvironment).toMatchObject({ GEMINI_API_KEY: 'AIzaPluginScopedKey' });
    } finally {
      if (previous === undefined) delete process.env[ambientKey];
      else process.env[ambientKey] = previous;
    }
  });

  it('uses the same isolated Gemini home for the ACP probe and launched child', async () => {
    const runtime = await createGeminiRuntime();
    const run = vi.fn(async () => ({
      termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
      stdout: new TextEncoder().encode('--acp'),
      stderr: new Uint8Array(),
      stdoutTruncated: false,
      stderrTruncated: false,
    }));
    const open = vi.fn(async () => ({
      send: vi.fn(), watch: () => ({ dispose: () => undefined }), dispose: vi.fn(),
    }));

    const callerHome = mkdtempSync(join(tmpdir(), 'happier-gemini-caller-'));
    try {
      const session = await runtime.sessions.open({
        kind: 'create',
        sessionId: 'gemini-isolated-home',
        cwd: '/workspace',
        launchEnvironment: {
          values: {
            GEMINI_API_KEY: 'AIzaPluginScopedKey',
            GEMINI_CLI_HOME: callerHome,
            HOME: join(callerHome, 'home'),
            XDG_CONFIG_HOME: join(callerHome, 'xdg'),
          },
          unset: [],
        },
      }, {
        signal: new AbortController().signal,
        services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts: disconnectedConnectedAccounts() },
        protocols: { acp: { open } },
      } as unknown as AgentSessionRuntimeContext);

      const probeEnvironment = run.mock.calls[0]?.[0].env;
      const childEnvironment = open.mock.calls[0]?.[0].launchEnvironment?.values;
      await session.dispose();

      expect(probeEnvironment?.GEMINI_CLI_HOME).toContain('happier-gemini-mcp-home-');
      expect(childEnvironment).toMatchObject({
        GEMINI_CLI_HOME: probeEnvironment?.GEMINI_CLI_HOME,
        HOME: probeEnvironment?.HOME,
        XDG_CONFIG_HOME: probeEnvironment?.XDG_CONFIG_HOME,
      });
    } finally {
      rmSync(callerHome, { recursive: true, force: true });
    }
  });

  it('opens Gemini through the native ACP composer instead of the V1 compatibility envelope', async () => {
    const runtime = await createGeminiRuntime();
    const session = {
      send: vi.fn(async () => ({ status: 'admitted' as const })),
      watch: () => ({ dispose: () => undefined }),
      dispose: vi.fn(),
    };
    const open = vi.fn(async () => session);
    const run = vi.fn(async () => ({
      termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
      stdout: new TextEncoder().encode('Usage: gemini --experimental-acp'),
      stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
    }));

    await expect(runtime.sessions.open({
      kind: 'create',
      sessionId: 'gemini-native-session',
      cwd: '/workspace',
      launchEnvironment: {
        values: { GEMINI_API_KEY: 'AIzaPluginScopedKey' },
        unset: [],
      },
      configuration: {
        mode: { value: null, updatedAtMs: 10 },
        model: { value: 'gemini-2.5-pro', updatedAtMs: 11 },
        permissionIntent: { value: 'plan', updatedAtMs: 12 },
        options: {},
      },
    }, {
      signal: new AbortController().signal,
      services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts: disconnectedConnectedAccounts() },
      protocols: { acp: { open } },
    } as unknown as AgentSessionRuntimeContext)).resolves.toMatchObject({ dispose: expect.any(Function) });

    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      executable: { kind: 'systemTool', id: 'gemini-cli' },
      args: ['--help'],
      env: expect.objectContaining({ GEMINI_API_KEY: 'AIzaPluginScopedKey' }),
    }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({
      launchEnvironment: expect.objectContaining({ values: expect.objectContaining({ GEMINI_API_KEY: 'AIzaPluginScopedKey' }) }),
    }), expect.objectContaining({
      transport: expect.objectContaining({
        kind: 'stdio',
        executable: { kind: 'systemTool', id: 'gemini-cli' },
        args: ['--experimental-acp'],
      }),
      definition: expect.objectContaining({
        mcp: { policy: 'pass_through' },
        toolNameInference: GEMINI_ACP_RUNTIME_DEFINITION.toolNameInference,
        stderrRules: GEMINI_ACP_RUNTIME_DEFINITION.stderrRules,
      }),
    }));
  });

  it('opens the native ACP Session owner and admits input for host-derived finite Runs', async () => {
    const runtime = await createGeminiRuntime();

    let publishSessionEvent: ((event: never) => void) | null = null;
    const send = vi.fn(async () => ({ status: 'admitted' as const }));
    const cancel = vi.fn(async ({ turnId }: { turnId: string }) => ({
      status: 'requested' as const,
      turnId,
    }));
    const disposeSession = vi.fn();
    const disposeSubscription = vi.fn();
    const open = vi.fn(async () => ({
      send,
      cancel,
      watch(listener: (event: never) => void) {
        publishSessionEvent = listener;
        return { dispose: disposeSubscription };
      },
      dispose: disposeSession,
    }));
    const run = vi.fn(async () => ({
      termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
      stdout: new TextEncoder().encode('--acp'),
      stderr: new Uint8Array(),
      stdoutTruncated: false,
      stderrTruncated: false,
    }));
    const openedSession = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'gemini-native-run',
      cwd: '/workspace',
      launchEnvironment: {
        values: { GEMINI_API_KEY: 'AIzaPluginScopedKey' },
        unset: [],
      },
    }, {
      signal: new AbortController().signal,
      services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts: disconnectedConnectedAccounts() },
      protocols: { acp: { open } },
    } as unknown as AgentSessionRuntimeContext);

    expect(open).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'create',
      sessionId: 'gemini-native-run',
      cwd: '/workspace',
    }), expect.anything());
    await expect(openedSession.send({
      inputIds: ['gemini-input-1'],
      input: { text: 'Review this change' },
      delivery: { kind: 'newTurn', turnId: 'gemini-turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    const events: Array<Record<string, unknown>> = [];
    const eventSubscription = openedSession.watch((event) => events.push(event));
    publishSessionEvent?.({
      kind: 'provider-session-id',
      providerSessionId: 'gemini-checkpoint-1',
      emittedAtMs: 10,
    } as never);
    publishSessionEvent?.({
      kind: 'message-delta',
      turnId: 'gemini-turn-1',
      channel: 'assistant',
      text: 'Looks good',
      emittedAtMs: 11,
    } as never);

    await expect(openedSession.cancel?.({ turnId: 'gemini-turn-1', reason: 'user' })).resolves.toEqual({
      status: 'requested',
      turnId: 'gemini-turn-1',
    });
    expect(cancel).toHaveBeenCalledWith({
      turnId: 'gemini-turn-1',
      reason: 'user',
    });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'provider-session-id', providerSessionId: 'gemini-checkpoint-1' }),
      expect.objectContaining({ kind: 'message-delta', channel: 'assistant', text: 'Looks good' }),
    ]));

    eventSubscription.dispose();
    await openedSession.dispose();
    expect(disposeSubscription).toHaveBeenCalledOnce();
    expect(disposeSession).toHaveBeenCalledOnce();
  });

  it('cleans the isolated Gemini home when the host disposes the native session', async () => {
    const runtime = await createGeminiRuntime();
    const dispose = vi.fn();
    const open = vi.fn(async () => ({ send: vi.fn(), watch: () => ({ dispose: () => undefined }), dispose }));
    const context = {
      signal: new AbortController().signal,
      services: { exec: { readEnvironment: () => ({}), run: vi.fn(async () => ({
        termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
        stdout: new TextEncoder().encode('--acp'), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      })) }, connectedAccounts: disconnectedConnectedAccounts() },
      protocols: { acp: { open } },
    } as unknown as AgentSessionRuntimeContext;
    const nativeSession = await runtime.sessions.open({
      kind: 'create', sessionId: 'gemini-native-cleanup', cwd: '/workspace',
      launchEnvironment: { values: { GEMINI_API_KEY: 'AIzaPluginScopedKey' }, unset: [] },
    }, context);

    await nativeSession.dispose();
    await nativeSession.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('retains the provider-owned spawn prerequisite hook', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    expect(activation.registration('hooks', 'resolve-prerequisites')).toEqual(expect.any(Function));
    await activation.dispose();
  });

  it('consumes the host-materialized Gemini API-key environment without recustodying the account', async () => {
    const runtime = await createGeminiRuntime();
    const connectedAccounts = {
      getBinding: vi.fn(async () => ({
        purpose: 'model_upstream',
        service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' },
        target: { kind: 'account' as const, displayName: 'Gemini API key' },
      })),
      materialize: vi.fn(async (_purpose: string, request: { kind: string }) => (
        request.kind === 'files'
          ? { kind: 'files' as const, files: {} }
          : {
              kind: 'environment' as const,
              env: { GEMINI_API_KEY: 'selected-gemini-key', GOOGLE_API_KEY: 'selected-gemini-key' },
            }
      )),
      requestSelection: vi.fn(),
      watch: vi.fn(() => ({ dispose() {} })),
    };
    const run = vi.fn(async () => ({
      termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
      stdout: new TextEncoder().encode('--acp'),
      stderr: new Uint8Array(),
      stdoutTruncated: false,
      stderrTruncated: false,
    }));
    const open = vi.fn(async () => ({
      send: vi.fn(),
      watch: () => ({ dispose() {} }),
      dispose: vi.fn(),
    }));

    await runtime.sessions.open({
      kind: 'create',
      sessionId: 'gemini-connected-account',
      cwd: '/workspace',
      launchEnvironment: {
        values: {
          GEMINI_API_KEY: 'selected-gemini-key',
          GOOGLE_API_KEY: 'selected-gemini-key',
        },
        unset: [],
      },
    }, {
      signal: new AbortController().signal,
      services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts },
      protocols: { acp: { open } },
    } as unknown as AgentSessionRuntimeContext);

    expect(connectedAccounts.getBinding).not.toHaveBeenCalled();
    expect(connectedAccounts.materialize).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(expect.objectContaining({
      launchEnvironment: {
        values: expect.objectContaining({
          GEMINI_API_KEY: 'selected-gemini-key',
          GOOGLE_API_KEY: 'selected-gemini-key',
        }),
        unset: [],
      },
    }), expect.anything());
  });

  it('consumes the host-owned service-account path and Vertex environment without filesystem custody', async () => {
    const runtime = await createGeminiRuntime();
    const serviceAccount = JSON.stringify({
      type: 'service_account',
      client_email: 'worker@example.iam.gserviceaccount.com',
      project_id: 'project-one',
      private_key: 'secret-private-key',
    });
    const connectedAccounts = {
      getBinding: vi.fn(async () => ({
        purpose: 'model_upstream',
        service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' },
        target: { kind: 'account' as const, displayName: 'Gemini service account' },
      })),
      materialize: vi.fn(async (_purpose: string, request: { kind: string }) => (
        request.kind === 'files'
          ? {
              kind: 'files' as const,
              files: { 'google-service-account.json': new TextEncoder().encode(serviceAccount) },
            }
          : {
              kind: 'environment' as const,
              env: {
                GOOGLE_GENAI_USE_VERTEXAI: '1',
                GOOGLE_CLOUD_PROJECT: 'project-one',
                GOOGLE_CLOUD_LOCATION: 'global',
              },
            }
      )),
      requestSelection: vi.fn(),
      watch: vi.fn(() => ({ dispose() {} })),
    };
    const run = vi.fn(async () => ({
      termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
      stdout: new TextEncoder().encode('--acp'),
      stderr: new Uint8Array(),
      stdoutTruncated: false,
      stderrTruncated: false,
    }));
    const open = vi.fn(async () => ({
      send: vi.fn(),
      watch: () => ({ dispose() {} }),
      dispose: vi.fn(),
    }));

    const session = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'gemini-service-account',
      cwd: '/workspace',
      launchEnvironment: {
        values: {
          GOOGLE_APPLICATION_CREDENTIALS: '/host/materialized/google-service-account.json',
          GOOGLE_GENAI_USE_VERTEXAI: '1',
          GOOGLE_CLOUD_PROJECT: 'project-one',
          GOOGLE_CLOUD_LOCATION: 'global',
        },
        unset: [],
      },
    }, {
      signal: new AbortController().signal,
      services: { exec: { run, readEnvironment: () => ({}) }, connectedAccounts },
      protocols: { acp: { open } },
    } as unknown as AgentSessionRuntimeContext);

    const launchEnvironment = open.mock.calls[0]?.[0].launchEnvironment;
    const credentialPath = launchEnvironment?.values.GOOGLE_APPLICATION_CREDENTIALS;
    expect(credentialPath).toBe('/host/materialized/google-service-account.json');
    expect(launchEnvironment?.values).toMatchObject({
      GOOGLE_GENAI_USE_VERTEXAI: '1',
      GOOGLE_CLOUD_PROJECT: 'project-one',
      GOOGLE_CLOUD_LOCATION: 'global',
    });
    expect(connectedAccounts.getBinding).not.toHaveBeenCalled();
    expect(connectedAccounts.materialize).not.toHaveBeenCalled();

    await session.dispose();
  });
});
