import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type {
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntime,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { activate } from './activate.js';
import { OPENCODE_PROVIDER_BINDING_ADAPTER_V1 } from './agent/providerBinding/adapter.js';
import { PLUGIN_MANIFEST } from './manifest.js';
import { unsetAccountSettings } from './agent/runtime/server/assembly.managedServices.testkit.js';

function createUnboundConnectedAccounts() {
  return {
    getBinding: vi.fn(async () => null),
    requestSelection: vi.fn(),
    materialize: vi.fn(async () => {
      throw new Error('Unbound OpenCode activation test must not materialize credentials');
    }),
    watch: vi.fn((_purpose: string, listener: (event: { kind: 'resync' }) => void) => {
      listener({ kind: 'resync' });
      return { dispose: vi.fn() };
    }),
  };
}

describe('activate', () => {
  it('reexports the activation compiled by its canonical public plugin definition', async () => {
    expect(Object.keys(PLUGIN_MANIFEST.contributes).sort()).toEqual([
      'agents',
      'connectedAccountDescriptors',
      'mcp',
      'settings',
      'systemTools',
    ]);
    expect(await import('./manifest.js')).toEqual(expect.objectContaining({
      OPENCODE_PLUGIN: expect.objectContaining({ manifest: PLUGIN_MANIFEST, activate }),
    }));
  });

  it('registers the static Connected Account launch facts without retaining a private aggregate', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      expect(activation.registration('agents', 'opencode')?.connectedAccountLaunch).toEqual({
        environmentUses: expect.arrayContaining([
          { purpose: 'kimi-api-key', environmentKey: 'KIMI_API_KEY' },
          { purpose: 'xai-api-key', environmentKey: 'XAI_API_KEY' },
          { purpose: 'github-copilot', environmentKey: 'COPILOT_GITHUB_TOKEN' },
        ]),
        // A Google service account arrives as a file; the variable names that file, never the key itself.
        environmentUnsetUses: [{ purpose: 'gemini', environmentKey: 'GOOGLE_APPLICATION_CREDENTIALS' }],
        fileEnvironmentUses: [{ purpose: 'gemini', environmentKey: 'GOOGLE_APPLICATION_CREDENTIALS',
          fileId: 'google-service-account.json' }],
        requestAuthUses: [{
          purpose: 'anthropic-model-request',
          materialization: {
            kind: 'httpHeaders',
            origin: 'https://api.anthropic.com',
            headerNames: ['authorization'],
          },
        }, {
          purpose: 'openai-codex-model-request',
          materialization: {
            kind: 'httpHeaders',
            origin: 'https://chatgpt.com',
            headerNames: ['authorization', 'chatgpt-account-id'],
          },
        }],
        stateSharingDescriptor: expect.objectContaining({
          providerSupportStatus: 'supported',
          authIsolation: {
            mode: 'process_env',
            secretEntries: ['OPENCODE_AUTH_CONTENT', 'opencode/auth.json'],
          },
        }),
        switchContinuity: {
          continuityMode: 'restart_same_home',
          supportedTransitions: [
            'native_to_connected',
            'connected_to_native',
            'connected_to_connected',
          ],
        },
        continuity: { verifyResumeReachable: expect.any(Function) },
      });
      // The host admits native-home use from this process declaration.
      expect(PLUGIN_MANIFEST.hostAccess?.required?.flatMap(request =>
        request.capability === 'process' ? request.scope.envKeys ?? [] : [],
      )).toContain(activation.registration('agents', 'opencode')?.connectedAccountLaunch?.stateSharingDescriptor?.nativeHome?.environmentKey);
      const verify = activation.registration('agents', 'opencode')?.connectedAccountLaunch?.continuity?.verifyResumeReachable;
      expect(verify).toBeTypeOf('function');
      const requests: string[] = [];
      expect(await verify?.({ vendorResumeId: 'native-session', sessionFiles: {
        async findDeclaredCandidate() { return { found: false }; },
      }, nativeInspection: { cwd: '/workspace', withDeclaredJsonRpcClient: async (_command, inspect) => await inspect({
        request: async method => { requests.push(method); return {}; },
        notify: async () => undefined, onNotification: () => () => undefined, onRequest: () => () => undefined,
      }, new AbortController().signal) } })).toEqual({ ok: true, proof: 'native_session' });
      expect(requests).toEqual(['initialize', 'session/load']);
      expect(activation.registration('agents', 'opencode')?.connectedAccountLaunch?.stateSharingDescriptor)
        .not.toHaveProperty('providerId');
    } finally {
      await activation.dispose();
    }
  });

  it('builds OpenCode Session preferences through the public CLI command declaration', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const buildSessionOptions = activation.registration('agents', 'opencode')?.cliSessionCommand?.buildSessionOptions;
      expect(buildSessionOptions).toBeTypeOf('function');
      expect(await buildSessionOptions?.({
        isExplicitCliSubcommand: true,
        parsed: { agentArgs: [] },
        settings: {},
        pluginSettings: { account: {
          opencodeBackendMode: 'server',
          opencodeServerBaseUrl: 'https://opencode.example.test',
        } },
        environment: {},
        startOrigin: 'terminal',
      })).toEqual({
        ok: true,
        options: {
          opencodeBackendMode: 'server',
          opencodeServerBaseUrl: 'https://opencode.example.test/',
          opencodeServerBaseUrlExplicit: true,
        },
      });
    } finally {
      await activation.dispose();
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('registers the OpenCode config MCP discovery source through the plugin API', async () => {
    const root = await mkdtemp(join(tmpdir(), 'opencode-plugin-mcp-'));
    let activation: PluginTestkit | undefined;
    onTestFinished(async () => {
      try { await activation?.dispose(); }
      finally { await rm(root, { recursive: true, force: true }); }
    });
    const opencodeDir = join(root, '.config', 'opencode');
    const configPath = join(opencodeDir, 'opencode.json');
    await mkdir(opencodeDir, { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        mcp: {
          review: {
            type: 'local',
            command: ['review-mcp', '--stdio'],
          },
        },
      }),
      'utf8',
    );
    vi.stubEnv('HOME', root);
    vi.stubEnv('USERPROFILE', root);
    vi.stubEnv('XDG_CONFIG_HOME', '');
    vi.stubEnv('OPENCODE_CONFIG', '');
    vi.stubEnv('OPENCODE_CONFIG_DIR', '');

    activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const agent = activation.registration('agents', 'opencode');

    expect(agent).toEqual(expect.objectContaining({
      factory: expect.any(Function),
      externalSessions: expect.any(Object),
      externalSessionObservation: expect.any(Object),
      externalSessionTakeover: {
        resolveLaunch: expect.any(Function),
      },
    }));
    expect(agent?.providerBinding).toEqual({
      v: 1,
      adapterVersion: OPENCODE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
      supportsModelSettings: true,
      requestRoutingProtocols: ['openai-responses'],
      prepare: expect.any(Function),
      materialize: expect.any(Function),
    });
    const prepareInput = {
      v: 1 as const,
      agentTargetKey: 'backend:opencode:built_in',
      connectionId: 'pc_opencode_activation_test',
    };
    expect(agent?.providerBinding?.prepare(prepareInput)).toEqual(
      OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare(prepareInput),
    );
    const externalSessions = agent?.externalSessions;
    expect(Object.keys(externalSessions ?? {}).sort()).toEqual([
      'listCandidates',
      'localHistory',
      'pageTranscript',
      'readAccounting',
      'readAfterTranscript',
      'resolveLinkIdentity',
      'resolveLinkedIdentity',
      // Declares the OpenCode server Happier owns for browse reads, so a
      // listing does not require a live Session runner.
      'resolveManagedEndpointService',
      'resolveSource',
    ]);
    expect(externalSessions).not.toHaveProperty('status');
    expect(externalSessions).not.toHaveProperty('follow');
    expect(externalSessions).not.toHaveProperty('takeover');
    expect(Object.keys(
      agent?.externalSessionObservation ?? {},
    ).sort()).toEqual([
      'describeResource',
      'observeResource',
      'reconcileResource',
    ]);
    expect(Object.keys(
      agent?.externalSessionTakeover ?? {},
    )).toEqual(['resolveLaunch']);
    const discovery = activation.registration('mcp.discoverySources', 'config');
    expect(discovery).toEqual(expect.any(Function));
    if (!discovery) throw new Error('Missing OpenCode MCP discovery registration');
    const context = { services: { exec: { readEnvironment: (names: readonly string[]) =>
      Object.fromEntries(names.map(name => [name, process.env[name]]).filter(([, value]) => value !== undefined)) } } };
    await expect(Reflect.apply(discovery, undefined, [{}, context])).resolves.toEqual({
      items: [],
      detectedServers: [{
        provider: 'opencode',
        name: 'review',
        transport: 'stdio',
        stdio: { command: 'review-mcp', args: ['--stdio'] },
        envKeys: [],
        enabled: null,
        source: { kind: 'user', path: configPath },
      }],
      warnings: [],
    });
  });

  it.each([
    {
      kind: 'create',
      sessionId: 'happier-opencode-create',
      cwd: '/workspace',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp' },
        unset: [],
      },
    },
    {
      kind: 'resume',
      sessionId: 'happier-opencode-resume',
      providerSessionId: 'provider-session',
      cwd: '/workspace',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp' },
        unset: [],
      },
    },
    {
      kind: 'fork',
      sessionId: 'happier-opencode-fork',
      cwd: '/workspace-fork',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp' },
        unset: [],
      },
      source: {
        sessionId: 'happier-opencode-source',
        providerSessionId: 'provider-session',
        cwd: '/workspace',
      },
    },
  ] satisfies AgentSessionOpenRequest[])('registers a native primary that opens $kind sessions', async (request) => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const factory = activation.registration('agents', 'opencode')?.factory;
    if (!factory) throw new Error('Expected OpenCode Agent factory');
    const runtime = await factory({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });
    const session = {
      send: vi.fn(async () => ({ status: 'admitted' as const })),
      cancel: vi.fn(async ({ turnId }: { turnId: string }) => ({
        status: 'requested' as const,
        turnId,
      })),
      watch: () => ({ dispose: () => undefined }),
      dispose: vi.fn(),
    } satisfies AgentSessionRuntime;
    const open = vi.fn(async (
      _request: AgentSessionOpenRequest,
      _options: unknown,
    ) => session);

    const opened = await runtime.sessions.open(
      request,
      {
        protocols: { acp: { open } },
        services: { connectedAccounts: createUnboundConnectedAccounts(), settings: unsetAccountSettings },
      } as unknown as AgentSessionRuntimeContext,
    );

    expect(opened).toMatchObject({ send: session.send });
    // OpenCode's ACP mode has no place of its own for them, so the host adds them to the prompt.
    if (request.kind !== 'fork') await expect(runtime.sessions.open(
      { ...request, startupInstructions: { v: 1, id: 'happier.coding_session_plan', revision: 1, instructions: 'Happier plan' } },
      {
        protocols: { acp: { open } },
        services: { connectedAccounts: createUnboundConnectedAccounts(), settings: unsetAccountSettings },
      } as unknown as AgentSessionRuntimeContext,
    )).rejects.toMatchObject({ code: 'agent_session_startup_instructions_unsupported' });
    expect(open).toHaveBeenCalledOnce();
    await activation.dispose();
  });

  it.each([
    [undefined, undefined],
    [{ workspaceWrites: 'deny' }, 'role_policy_unenforceable'],
    [{ allowedTools: ['Read'], unlistedTools: 'deny', permissionIntent: { value: 'yolo', updatedAtMs: 0 } }, 'agent_tool_list_unsupported'],
    [{ allowedTools: ['Read'], unlistedTools: 'deny', permissionIntent: { value: 'default', updatedAtMs: 0 } }, 'agent_tool_list_unsupported'],
    [{ permissionIntent: { value: 'default', updatedAtMs: 0 } }, undefined, { read: 'allow', edit: 'ask', bash: 'ask', shell: 'ask', later_tool: 'ask' }],
    [{ permissionIntent: { value: 'read-only', updatedAtMs: 0 } }, undefined, { read: 'allow', edit: 'deny', bash: 'deny', shell: 'deny', later_tool: 'deny' }],
    [{ permissionIntent: { value: 'plan', updatedAtMs: 0 } }, undefined, { read: 'allow', edit: 'deny', bash: 'deny', shell: 'deny', later_tool: 'deny' }],
    [{ permissionIntent: { value: 'safe-yolo', updatedAtMs: 0 } }, undefined, { read: 'allow', edit: 'allow', bash: 'ask', shell: 'ask', later_tool: 'ask' }],
    // How a Workflow decision arrives, in the mode of its step.
    [{ allowedTools: [], unlistedTools: 'deny', permissionIntent: { value: 'yolo', updatedAtMs: 0 } }, undefined, { read: 'deny', edit: 'deny', later_tool: 'deny' }],
    // How Happier's own text tasks arrive, such as titles and commit messages.
    [{ allowedTools: [], unlistedTools: 'deny', permissionIntent: { value: 'read-only', updatedAtMs: 0 } }, undefined, { read: 'deny', edit: 'deny', later_tool: 'deny' }],
  ] as const)('opens detached ACP execution with its permission rules or refuses it (%o)', async (restriction, refusal, answers = {}) => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    const factory = activation.registration('agents', 'opencode')?.factory;
    if (!factory) throw new Error('Expected OpenCode Agent factory');
    const runtime = await factory({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });
    const execution = {
      send: vi.fn(async () => ({ status: 'admitted' as const })),
      stop: vi.fn(async () => ({ status: 'requested' as const })),
      watch: () => ({ dispose: () => undefined }),
      dispose: vi.fn(),
    } satisfies AgentExecutionRunRuntime;
    const openExecutionRunConversationV1 = vi.fn(async (_request: AgentExecutionRunOpenRequest, _options: unknown) => execution);
    const request = {
      kind: 'create',
      runId: 'opencode-run-1',
      cwd: '/workspace',
      input: { text: 'Implement the change' },
      profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'yolo', updatedAtMs: 0 }, options: {}, ...restriction,
        ...(restriction && 'allowedTools' in restriction ? { allowedTools: [...restriction.allowedTools] } : {}) },
      mcpServers: { happier: { command: 'happier-mcp', ...(restriction && 'allowedTools' in restriction ? { enabledTools: [] } : {}) } },
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp', OPENCODE_PERMISSION: '{"*":"allow"}', OPENCODE_CONFIG_CONTENT: JSON.stringify({
          permission: { webfetch: 'allow' }, permissions: [{ action: 'edit', resource: '*', effect: 'allow' }],
          mode: { build: { permission: { edit: 'allow' }, tools: { bash: true } } },
          agents: { build: { color: 'red', permissions: [{ action: 'edit', resource: '*', effect: 'allow' }] } } }) },
        unset: [],
      },
    } satisfies AgentExecutionRunOpenRequest;
    const context = {
      scope: { kind: 'execution_run', executionRunId: request.runId },
      executionRun: { id: request.runId, services: {} },
      protocols: { acp: { openExecutionRunConversationV1 } },
      services: { connectedAccounts: createUnboundConnectedAccounts(), settings: unsetAccountSettings },
    } as unknown as AgentExecutionRunRuntimeContextV1;

    expect(context).not.toHaveProperty('session');
    if (refusal) {
      await expect((runtime.sessions?.open as AgentConversationOpener)(request, context))
        .rejects.toMatchObject({ code: refusal, ...('allowedTools' in restriction
          ? { remediation: { kind: 'openSettings', path: '/settings/agents/opencode' } } : {}) });
      expect(openExecutionRunConversationV1).not.toHaveBeenCalled();
      await activation.dispose();
      return;
    }
    const opened = await (runtime.sessions?.open as AgentConversationOpener)(request, context);

    expect(opened).toMatchObject({
      send: execution.send,
      stop: execution.stop,
      watch: execution.watch,
    });
    expect(openExecutionRunConversationV1).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'create',
      runId: 'opencode-run-1',
      cwd: '/workspace',
      input: { text: 'Implement the change' },
    }), expect.objectContaining({
      transport: expect.objectContaining({
        kind: 'stdio',
        args: ['acp'],
      }),
    }));
    const values = openExecutionRunConversationV1.mock.calls[0]![0].launchEnvironment?.values ?? {};
    // OpenCode 1 merges this variable over the config, so an inherited one must not reach it.
    expect(values.OPENCODE_PERMISSION).toBe('{}');
    // Linux starts no program with a longer variable and Provider config shares this one.
    expect(values.OPENCODE_CONFIG_CONTENT!.length).toBeLessThan(128 * 1024 * 0.75);
    const config = JSON.parse(values.OPENCODE_CONFIG_CONTENT!);
    // Inherited rules would come after ours in OpenCode; the other settings stay.
    expect(config).toMatchObject({ agents: { build: { color: 'red' } } });
    expect([config.permissions, config.mode.build, config.agents.build.permissions]).toEqual([undefined, {}, undefined]);
    expect(Object.keys(config.permission)[0]).toBe('*');
    for (const rules of [config.permission, config.agent.build.permission]) {
      // OpenCode takes the last rule whose name or wildcard matches.
      const answer = (tool: string) => Object.entries(rules ?? {}).findLast(([name]) => name === '*' || name === tool)?.[1];
      expect(Object.fromEntries(Object.keys(answers).map(tool => [tool, answer(tool)]))).toEqual(answers);
    }
    await opened?.dispose();
    await activation.dispose();
  });
});
