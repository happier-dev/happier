import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { PluginError } from '@happier-dev/plugin-sdk';
import type {
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionConfigurationSnapshot,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { buildOpenCodeRequestAuthMarker } from '../auth/services/requestAuth/source.js';
import { OPEN_CODE_NATIVE_CONNECTED_ACCOUNT_PURPOSE_IDS } from '../auth/services/purposes.js';

const { openOpenCodeServerSession } = vi.hoisted(() => ({
  openOpenCodeServerSession: vi.fn(),
}));

const { openOpenCodeServerExecutionRunConversation } = vi.hoisted(() => ({
  openOpenCodeServerExecutionRunConversation: vi.fn(),
}));

vi.mock('./server/nativeConversation.js', () => ({
  openOpenCodeServerConversation: (request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest, ...rest: unknown[]) =>
    'runId' in request ? openOpenCodeServerExecutionRunConversation(request, ...rest)
      : openOpenCodeServerSession(request, ...rest),
}));

import { buildOpenCodeAgentRuntimeDescriptorV1 } from '../identity/runtimeDescriptor.js';
import { createOpenCodeAgentRuntime } from './nativeRuntime.js';
import { unsetAccountSettings } from './server/assembly.managedServices.testkit.js';

function createSession(): AgentSessionRuntime {
  return {
    send: vi.fn(async () => ({ status: 'admitted' as const })),
    cancel: vi.fn(async ({ turnId }) => ({
      status: 'requested' as const,
      turnId,
    })),
    watch: () => ({ dispose: () => undefined }),
    dispose: vi.fn(async () => undefined),
  };
}

function createExecutionRun(): AgentExecutionRunConversationRuntimeV1 {
  return {
    send: vi.fn(async () => ({ status: 'admitted' as const })),
    cancel: vi.fn(async () => ({ status: 'requested' as const })),
    watch: () => ({ dispose: () => undefined }),
    dispose: vi.fn(async () => undefined),
  };
}

function explicitNativeConfiguration(modelId = 'openai/gpt-5'): AgentSessionConfigurationSnapshot {
  return { mode: { value: null, updatedAtMs: 0 }, model: { value: modelId, selectionSource: 'explicit', updatedAtMs: 1 },
    permissionIntent: { value: null, updatedAtMs: 0 }, options: {} };
}

const OPEN_CODE_CONNECTED_ACCOUNT_PURPOSES = OPEN_CODE_NATIVE_CONNECTED_ACCOUNT_PURPOSE_IDS;

type OpenCodePurpose = typeof OPEN_CODE_CONNECTED_ACCOUNT_PURPOSES[number];

function createConnectedAccountsHarness(input: Readonly<{
  bindings?: Readonly<Partial<Record<OpenCodePurpose, Readonly<{
    pluginId: string;
    localId: string;
  }>>>>;
  materialize?: (
    purpose: string,
    request: Readonly<Record<string, unknown>>,
  ) => unknown | Promise<unknown>;
  emitInitial?: boolean;
}> = {}) {
  const listeners = new Map<string, (event: { kind: 'resync'; authorityChanged: boolean }) => unknown>();
  const watcherDisposals = new Map<string, ReturnType<typeof vi.fn>>();
  const connectedAccounts = {
    getBinding: vi.fn(async (purpose: string) => {
      const service = input.bindings?.[purpose as OpenCodePurpose];
      return service
        ? {
            purpose,
            service,
            account: { service, accountId: `${service.localId}-account` },
            target: { kind: 'account' as const, displayName: `${service.localId} account` },
          }
        : null;
    }),
    requestSelection: vi.fn(),
    materialize: vi.fn(async (purpose: string, request: Readonly<Record<string, unknown>>) => {
      if (!input.materialize) throw new Error(`Unexpected materialization for ${purpose}`);
      return await input.materialize(purpose, request);
    }),
    watch: vi.fn((purpose: string, listener: (event: { kind: 'resync'; authorityChanged: boolean }) => unknown) => {
      listeners.set(purpose, listener);
      const dispose = vi.fn();
      watcherDisposals.set(purpose, dispose);
      if (input.emitInitial !== false) listener({ kind: 'resync', authorityChanged: false });
      return { dispose };
    }),
  };
  return { connectedAccounts, listeners, watcherDisposals };
}

describe('createOpenCodeAgentRuntime server dispatch', () => {
  it('publishes handoff and replay leaves through AgentRuntime surfaces', async () => {
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    expect(runtime.surfaces?.handoff).toEqual({
      evaluateAvailability: expect.any(Function),
      exportBundle: expect.any(Function),
      importBundle: expect.any(Function),
      extractMediaScannableRecords: expect.any(Function),
    });
    await expect(runtime.surfaces?.fork?.resolveReplayChildLaunch?.({
      parentSessionId: 'parent-session',
      parentMetadata: {
        opencodeBackendMode: 'server',
        opencodeServerBaseUrl: 'http://127.0.0.1:49196',
        opencodeServerBaseUrlExplicit: true,
      },
      directory: '/repo',
      forkPoint: { kind: 'latest' },
    }, {} as never)).resolves.toEqual({
      environmentVariables: {
        HAPPIER_OPENCODE_BACKEND_MODE: 'server',
        HAPPIER_OPENCODE_SERVER_URL: 'http://127.0.0.1:49196/',
        HAPPIER_OPENCODE_SERVER_URL_EXPLICIT: '1',
      },
    });
  });

  it('declares its externally executed Agent tools as observable', () => {
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    expect(runtime.toolExecution).toEqual({ capability: 'observable' });
  });

  it('opens detached server execution through the run facet without fabricating a Session', async () => {
    const execution = createExecutionRun();
    openOpenCodeServerExecutionRunConversation.mockResolvedValueOnce(execution);
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });
    const request = {
      kind: 'create' as const,
      runId: 'opencode-run-1',
      cwd: '/repo',
      input: { text: 'Implement the change' },
      profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' },
        unset: [],
      },
    };
    const context = {
      scope: { kind: 'execution_run' as const, executionRunId: request.runId },
      executionRun: { id: request.runId, services: {} },
      services: { settings: unsetAccountSettings, connectedAccounts: createConnectedAccountsHarness().connectedAccounts },
    } as unknown as AgentExecutionRunRuntimeContextV1;

    expect(context).not.toHaveProperty('session');
    await expect((runtime.sessions?.open as AgentConversationOpener)(request, context))
      .resolves.toMatchObject({
        send: execution.send,
        cancel: execution.cancel,
        watch: execution.watch,
      });
    expect(openOpenCodeServerExecutionRunConversation).toHaveBeenCalledWith(
      expect.objectContaining({ runId: request.runId }),
      context,
      expect.objectContaining({ hasSelectedAccount: false }),
    );
    expect(openOpenCodeServerSession).not.toHaveBeenCalled();
  });

  it.each(['supported', 'unsupported'] as const)('keeps negotiated ACP latest fork %s and historical fork unavailable', async (conversation) => {
    const session = {
      ...createSession(),
      runtimeCapabilities: {
        sessionCapabilities: {
          sessionListing: 'unsupported' as const,
          sessionFork: {
            conversation,
            fromMessage: 'unsupported' as const,
            protocol: 'acp' as const,
          },
          sessionRollback: { conversation: 'unsupported' as const },
          usageLimitRecovery: { checkNow: 'unsupported' as const },
        },
      },
    };
    const openAcp = vi.fn(async () => session);
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });
    const request: AgentSessionOpenRequest = {
      kind: 'create',
      sessionId: 'happier-acp',
      cwd: '/repo',
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: {
          opencodeBackendMode: { value: 'acp', updatedAtMs: 1 },
          opencodeCliGeneration: { value: 'v2', updatedAtMs: 1 },
        },
      },
      mcpServers: {
        happier: {
          command: '/opt/happier/bin/happier-mcp',
          args: ['--stdio'],
        },
      },
    };
    const context = {
      protocols: {
        acp: { open: openAcp },
      },
      services: { settings: unsetAccountSettings, connectedAccounts: createConnectedAccountsHarness().connectedAccounts },
    } as unknown as AgentSessionRuntimeContext;

    const opened = await runtime.sessions.open(request, context);

    expect(opened).toMatchObject({
      send: session.send,
      runtimeCapabilities: {
        localControl: null,
        tools: {
          delivery: 'native_mcp',
          support: 'supported',
        },
        sessionCapabilities: {
          compaction: null,
          sessionFork: {
            conversation,
            fromMessage: 'unsupported',
            protocol: 'acp',
          },
        },
      },
    });
    await expect(opened.compact?.({
      compactionId: 'compact-acp',
      trigger: 'manual',
    })).resolves.toMatchObject({
      status: 'unsupported',
      diagnostic: { code: 'opencode_acp_compaction_unsupported' },
      retryable: false,
    });
    expect(openAcp).toHaveBeenCalledWith(
      expect.objectContaining({
        mcpServers: request.mcpServers,
      }),
      expect.objectContaining({
      transport: expect.objectContaining({
        kind: 'stdio',
        executable: { kind: 'systemTool', id: 'opencode-cli-v2' },
        args: ['acp'],
      }),
      definition: expect.objectContaining({
        mcp: { policy: 'pass_through' },
      }),
    }));
    expect(openOpenCodeServerSession).not.toHaveBeenCalled();
  });

  it('opens a conversation on the OpenCode version its Account chose, and stops when that choice cannot be read', async () => {
    const open = async (read: () => Promise<unknown>, options: NonNullable<AgentSessionOpenRequest['configuration']>['options'] = {},
      runtimeDescriptorV1?: AgentSessionOpenRequest['runtimeDescriptorV1']) => {
      const openAcp = vi.fn(async (_request: AgentSessionOpenRequest, _options: unknown) => createSession());
      const runtime = createOpenCodeAgentRuntime({
        plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
        agent: { id: 'opencode' },
        signal: new AbortController().signal,
      });
      await runtime.sessions.open({ kind: 'create', sessionId: 'happier-version', cwd: '/repo', runtimeDescriptorV1,
        configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: null, updatedAtMs: 0 },
          options: { opencodeBackendMode: { value: 'acp', updatedAtMs: 1 }, ...options } } }, {
        protocols: { acp: { open: openAcp } },
        services: { connectedAccounts: createConnectedAccountsHarness().connectedAccounts, settings: { forScope: () => ({ get: read }) } },
      } as unknown as AgentSessionRuntimeContext);
      return openAcp.mock.calls[0]?.[1];
    };
    const on = (id: string) => ({ transport: { executable: { kind: 'systemTool', id } } });
    await expect(open(async () => 'v2')).resolves.toMatchObject(on('opencode-cli-v2'));
    await expect(open(async () => 'auto')).resolves.toMatchObject(on('opencode-cli'));
    await expect(open(async () => 'v2', { opencodeCliGeneration: { value: 'stable', updatedAtMs: 1 } })).resolves.toMatchObject(on('opencode-cli-stable'));
    const refuse = (code: string) => async () => { throw new PluginError({ code, message: code }); };
    await expect(open(refuse('plugin_settings_scope_unavailable'))).resolves.toMatchObject(on('opencode-cli'));
    await expect(open(refuse('plugin_settings_persistence_unavailable'))).rejects.toMatchObject({ code: 'plugin_settings_persistence_unavailable' });
    // "Stable" picks the command Happier launches. A server the person runs is asked which version it is; "V2" can still be required of it.
    const own = async (choice: string, moved?: AgentSessionOpenRequest['runtimeDescriptorV1']) => {
      openOpenCodeServerSession.mockReset().mockResolvedValue(createSession());
      await open(async () => choice, { opencodeBackendMode: { value: 'server', updatedAtMs: 1 }, opencodeServerBaseUrl: { value: 'http://127.0.0.1:4096', updatedAtMs: 1 } }, moved);
      return openOpenCodeServerSession.mock.calls[0]?.[0]?.configuration?.options.opencodeCliGeneration?.value;
    };
    await expect(own('stable')).resolves.toBeUndefined();
    await expect(own('v2')).resolves.toBe('v2');
    // A moved Session keeps its version for Happier's own server only, not for one the person points it at later.
    const moved = buildOpenCodeAgentRuntimeDescriptorV1({ backendMode: 'server', cliGeneration: 'stable', providerSessionId: 'ses_moved' }) ?? undefined;
    await expect(own('auto', moved)).resolves.toBeUndefined();
  });

  it('preserves the host-prepared Provider config in the ACP launch environment', async () => {
    const configContent = '{"model":"happier_test/gateway-model"}';

    const session = createSession();
    const openAcp = vi.fn(async () => session);
    const connectedAccounts = createConnectedAccountsHarness({
      bindings: {
        'openai-api-key': { pluginId: 'happier.voice.openai', localId: 'openai' },
      },
      materialize: async () => ({
        kind: 'environment',
        env: { OPENAI_API_KEY: 'must-not-be-projected' },
      }),
    });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });
    const request: AgentSessionOpenRequest = {
      kind: 'create',
      sessionId: 'happier-acp-provider',
      cwd: '/repo',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_PROVIDER_API_KEY: 'provider-secret', OPENCODE_CONFIG_CONTENT: configContent },
        unset: [],
      },
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: 'gateway-model', updatedAtMs: 1 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: {
          opencodeBackendMode: { value: 'acp', updatedAtMs: 1 },
        },
      },
      providerBinding: {
        connectionId: ProviderConnectionIdSchema.parse('pc_openrouter_work'),
        model: { id: 'gateway-model', name: 'Gateway model' },
        materialization: { v: 1, kind: 'spawnEnv' },
      },
    };

    await expect(runtime.sessions.open(request, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: connectedAccounts.connectedAccounts },
    } as unknown as AgentSessionRuntimeContext)).resolves.toMatchObject({
      send: session.send,
    });

    expect(openAcp).toHaveBeenCalledWith(
      expect.objectContaining({
        launchEnvironment: {
          values: {
            HAPPIER_OPENCODE_PROVIDER_API_KEY: 'provider-secret',
            // The permission rules follow the unchanged Provider config.
            OPENCODE_CONFIG_CONTENT: expect.stringContaining(`,${configContent.slice(1, -1)},"permission":`),
            OPENCODE_PERMISSION: expect.any(String),
          },
          unset: [],
        },
      }),
      expect.any(Object),
    );
    expect(openOpenCodeServerSession).not.toHaveBeenCalled();
    expect(connectedAccounts.connectedAccounts.watch).not.toHaveBeenCalled();
    expect(connectedAccounts.connectedAccounts.getBinding).not.toHaveBeenCalled();
    expect(connectedAccounts.connectedAccounts.materialize).not.toHaveBeenCalled();
  });

  it.each([
    ['without a config of their own', undefined, true, ['OPENCODE_CONFIG_CONTENT']],
    ['with a config that ends the turn', '{"experimental":{"continue_loop_on_deny":false}}', false, undefined],
  ] as const)('lets an ACP turn go on after a person rejects a call %s', async (_case, own, continues, hostPolicyEnvKeys) => {
    const openAcp = vi.fn(async (_request: AgentSessionOpenRequest, _options: unknown) => createSession());
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' }, signal: new AbortController().signal,
    });
    await runtime.sessions.open({
      kind: 'create', sessionId: 'happier-acp-reject', cwd: '/repo', configuration: explicitNativeConfiguration(),
      launchEnvironment: { values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp', ...(own ? { OPENCODE_CONFIG_CONTENT: own } : {}) }, unset: [] },
    }, {
      protocols: { acp: { open: openAcp } }, services: { settings: unsetAccountSettings, connectedAccounts: createConnectedAccountsHarness().connectedAccounts },
    } as unknown as AgentSessionRuntimeContext);
    const [opened, options] = openAcp.mock.calls[0]!;
    expect(JSON.parse(opened.launchEnvironment!.values.OPENCODE_CONFIG_CONTENT!).experimental).toEqual({ continue_loop_on_deny: continues });
    expect((options as { hostPolicyEnvKeys?: readonly string[] }).hostPolicyEnvKeys).toEqual(hostPolicyEnvKeys);
  });

  it('materializes a direct OpenAI purpose before ACP open with the exact binding and signal', async () => {
    const session = createSession();
    const openAcp = vi.fn(async () => session);
    const signal = new AbortController().signal;
    const harness = createConnectedAccountsHarness({
      bindings: {
        'openai-api-key': { pluginId: 'happier.voice.openai', localId: 'openai' },
      },
      materialize: async (purpose, request) => {
        expect(purpose).toBe('openai-api-key');
        expect(request).toEqual({ kind: 'environment', keys: ['OPENAI_API_KEY'] });
        return { kind: 'environment', env: { OPENAI_API_KEY: '  sk-openai-public\n' } };
      },
    });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal,
    });
    const request: AgentSessionOpenRequest = {
      kind: 'create',
      sessionId: 'happier-acp-openai',
      cwd: '/repo',
      configuration: explicitNativeConfiguration(),
      launchEnvironment: {
        values: {
          HAPPIER_OPENCODE_BACKEND_MODE: 'acp',
          HAPPIER_OPENCODE_PROVIDER_API_KEY: 'provider-secret',
          XDG_CONFIG_HOME: '/private/opencode',
          OPENCODE_CONFIG_CONTENT: '{"provider":"gateway"}',
          OPENCODE_AUTH_CONTENT: '{}',
          OPENAI_API_KEY: '',
          ANTHROPIC_API_KEY: '',
        },
        unset: [],
      },
    };

    await runtime.sessions.open(request, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
      signal,
    } as unknown as AgentSessionRuntimeContext);

    expect(harness.connectedAccounts.materialize).toHaveBeenCalledWith(
      'openai-api-key',
      { kind: 'environment', keys: ['OPENAI_API_KEY'] },
      {
        signal,
        expectedAccount: {
          service: { pluginId: 'happier.voice.openai', localId: 'openai' },
          accountId: 'openai-account',
        },
      },
    );
    expect(openAcp).toHaveBeenCalledWith(
      expect.objectContaining({
        launchEnvironment: expect.objectContaining({
          values: expect.objectContaining({
            OPENCODE_AUTH_CONTENT: JSON.stringify({
              openai: { type: 'api', key: '  sk-openai-public\n' },
            }),
            HAPPIER_OPENCODE_PROVIDER_API_KEY: 'provider-secret',
            OPENCODE_CONFIG_CONTENT: expect.stringContaining('"enabled_providers":["openai"]'),
            OPENAI_API_KEY: '',
            ANTHROPIC_API_KEY: '',
          }),
        }),
      }),
      expect.any(Object),
    );
  });

  it.each([
    { changedPurpose: 'openai-api-key', invalidates: true },
    { changedPurpose: 'anthropic-api-key', invalidates: false },
  ] as const)('checks OpenCode launch admission after $changedPurpose changes between materialization and ACP open', async ({ changedPurpose, invalidates }) => {
    const session = createSession();
    const openAcp = vi.fn(async () => session);
    let harness!: ReturnType<typeof createConnectedAccountsHarness>;
    harness = createConnectedAccountsHarness({
      bindings: {
        'openai-api-key': { pluginId: 'happier.voice.openai', localId: 'openai' },
      },
      materialize: async () => {
        const listener = harness.listeners.get(changedPurpose);
        if (!listener) throw new Error(`Missing watch for ${changedPurpose}`);
        await listener({ kind: 'resync', authorityChanged: true });
        return { kind: 'environment', env: { OPENAI_API_KEY: 'sk-openai-public' } };
      },
    });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    const opening = runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-invalidated-before-open',
      cwd: '/repo',
      configuration: explicitNativeConfiguration(),
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp', OPENCODE_AUTH_CONTENT: '{}' },
        unset: [],
      },
    }, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
    } as unknown as AgentSessionRuntimeContext);

    if (invalidates) {
      await expect(opening).rejects.toMatchObject({ code: 'credential_unavailable' });
      expect(openAcp).not.toHaveBeenCalled();
    } else {
      const bound = await opening;
      await bound.dispose();
      expect(openAcp).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        launchEnvironment: expect.objectContaining({
          values: expect.objectContaining({ OPENCODE_AUTH_CONTENT: JSON.stringify({ openai: { type: 'api', key: 'sk-openai-public' } }) }),
        }),
      }), expect.any(Object));
    }

    expect(harness.connectedAccounts.materialize).toHaveBeenCalledWith(
      'openai-api-key',
      { kind: 'environment', keys: ['OPENAI_API_KEY'] },
      expect.objectContaining({
        expectedAccount: {
          service: { pluginId: 'happier.voice.openai', localId: 'openai' },
          accountId: 'openai-account',
        },
      }),
    );
  });

  it('preserves admitted ACP when a qualified account changes while the opener settles', async () => {
    const session = createSession();
    let harness!: ReturnType<typeof createConnectedAccountsHarness>;
    const openAcp = vi.fn(async () => {
      await harness.listeners.get('openai-api-key')?.({ kind: 'resync', authorityChanged: true });
      return session;
    });
    harness = createConnectedAccountsHarness({
      bindings: {
        'openai-api-key': { pluginId: 'happier.voice.openai', localId: 'openai' },
      },
      materialize: async () => ({
        kind: 'environment',
        env: { OPENAI_API_KEY: 'sk-openai-public' },
      }),
    });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    const bound = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-invalidated-during-open',
      cwd: '/repo',
      configuration: explicitNativeConfiguration(),
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp', OPENCODE_AUTH_CONTENT: '{}' },
        unset: [],
      },
    }, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
    } as unknown as AgentSessionRuntimeContext);

    expect(openAcp).toHaveBeenCalledTimes(1);
    expect(session.dispose).not.toHaveBeenCalled();
    await bound.dispose();
    expect(session.dispose).toHaveBeenCalledOnce();
  });

  it('preserves the other provider request-auth marker when direct and OAuth purposes are mixed', async () => {
    const session = {
      ...createSession(),
      runtimeCapabilities: {
        sessionCapabilities: {
          sessionListing: 'supported' as const,
          sessionFork: {
            conversation: 'unsupported' as const,
            fromMessage: 'unsupported' as const,
          },
          sessionRollback: { conversation: 'unsupported' as const },
          usageLimitRecovery: { checkNow: 'unsupported' as const },
        },
      },
    };
    const harness = createConnectedAccountsHarness({
      bindings: {
        'anthropic-model-request': {
          pluginId: 'happier.agent.claude',
          localId: 'claude-subscription',
        },
        'openai-api-key': { pluginId: 'happier.voice.openai', localId: 'openai' },
      },
      materialize: async (purpose) => {
        if (purpose === 'anthropic-model-request') {
          throw new PluginError({
            code: 'plugin_connected_account_claude_subscription_oauth_request_auth_required',
          });
        }
        return { kind: 'environment', env: { OPENAI_API_KEY: 'sk-openai-mixed' } };
      },
    });
    openOpenCodeServerSession.mockResolvedValueOnce(session);
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    const opened = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-mixed-auth',
      cwd: '/repo',
      configuration: explicitNativeConfiguration(),
      launchEnvironment: {
        values: {
          HAPPIER_OPENCODE_BACKEND_MODE: 'server',
          HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH: join(tmpdir(), 'opencode-mixed-capability.json'),
          OPENAI_API_KEY: '',
          ANTHROPIC_API_KEY: '',
        },
        unset: [],
      },
    }, {
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
      workState: { publish: vi.fn() },
    } as unknown as AgentSessionRuntimeContext);

    expect(opened.runtimeCapabilities).toEqual({
      localControl: {
        supported: true,
        topology: 'shared',
        attachStrategy: 'provider_attach',
        remoteWritable: true,
      },
      sessionCapabilities: {
        sessionListing: 'supported',
        sessionFork: {
          conversation: 'unsupported',
          fromMessage: 'unsupported',
        },
        sessionRollback: { conversation: 'unsupported' },
        usageLimitRecovery: { checkNow: 'unsupported' },
      },
    });

    expect(openOpenCodeServerSession).toHaveBeenCalledWith(
      expect.objectContaining({
        launchEnvironment: expect.objectContaining({
          values: expect.objectContaining({
            OPENCODE_AUTH_CONTENT: JSON.stringify({
              anthropic: {
                type: 'api',
                key: buildOpenCodeRequestAuthMarker('anthropic'),
              },
              openai: { type: 'api', key: 'sk-openai-mixed' },
            }),
          }),
        }),
      }),
      expect.any(Object),
      expect.objectContaining({ catalogConfidence: 'account_unverified', hasSelectedAccount: true }),
    );
    await opened.dispose();
  });

  it('does not reinterpret an unselected Claude materialization refusal as request auth', async () => {
    openOpenCodeServerSession.mockClear();
    const openAcp = vi.fn(async () => createSession());
    const harness = createConnectedAccountsHarness({
      bindings: {
        'anthropic-model-request': {
          pluginId: 'happier.agent.claude',
          localId: 'claude-subscription',
        },
      },
      materialize: async () => {
        throw new PluginError({
          code: 'plugin_connected_account_claude_subscription_environment_request_unsupported',
        });
      },
    });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    await expect(runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-unselected-claude-refusal',
      cwd: '/repo',
      configuration: explicitNativeConfiguration('anthropic/claude-sonnet-4-5'),
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp', OPENCODE_AUTH_CONTENT: '{}' },
        unset: [],
      },
    }, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
    } as unknown as AgentSessionRuntimeContext)).rejects.toMatchObject({
      code: 'plugin_connected_account_claude_subscription_environment_request_unsupported',
    });

    expect(openAcp).not.toHaveBeenCalled();
    expect(openOpenCodeServerSession).not.toHaveBeenCalled();
    for (const dispose of harness.watcherDisposals.values()) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });

  it('maps a Claude setup-token environment materialization to direct Anthropic OpenCode auth', async () => {
    const session = createSession();
    const harness = createConnectedAccountsHarness({
      bindings: {
        'anthropic-model-request': {
          pluginId: 'happier.agent.claude',
          localId: 'claude-subscription',
        },
      },
      materialize: async () => ({
        kind: 'environment',
        env: { CLAUDE_CODE_OAUTH_TOKEN: '  sk-ant-oat01-public-setup\n' },
      }),
    });
    openOpenCodeServerSession.mockResolvedValueOnce(session);
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    await runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-setup-token',
      cwd: '/repo',
      configuration: explicitNativeConfiguration('anthropic/claude-sonnet-4-5'),
      launchEnvironment: {
        values: {
          HAPPIER_OPENCODE_BACKEND_MODE: 'server',
          OPENCODE_AUTH_CONTENT: '{}',
          OPENAI_API_KEY: '',
          ANTHROPIC_API_KEY: '',
        },
        unset: [],
      },
    }, {
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
      workState: { publish: vi.fn() },
    } as unknown as AgentSessionRuntimeContext);

    expect(harness.connectedAccounts.materialize).toHaveBeenCalledWith(
      'anthropic-model-request',
      { kind: 'environment', keys: ['CLAUDE_CODE_OAUTH_TOKEN'] },
      expect.objectContaining({
        expectedAccount: {
          service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
          accountId: 'claude-subscription-account',
        },
      }),
    );
    expect(openOpenCodeServerSession).toHaveBeenCalledWith(
      expect.objectContaining({
        launchEnvironment: expect.objectContaining({
          values: expect.objectContaining({
            OPENCODE_AUTH_CONTENT: JSON.stringify({
              anthropic: { type: 'api', key: '  sk-ant-oat01-public-setup\n' },
            }),
          }),
        }),
      }),
      expect.any(Object),
      expect.objectContaining({ catalogConfidence: 'account_unverified', hasSelectedAccount: true }),
    );
  });

  it('fails before ACP or server effects when a public materialization is malformed', async () => {
    openOpenCodeServerSession.mockClear();
    const session = createSession();
    const openAcp = vi.fn(async () => session);
    const harness = createConnectedAccountsHarness({
      bindings: {
        'anthropic-api-key': { pluginId: 'happier.agent.claude', localId: 'anthropic' },
      },
      materialize: async () => ({
        kind: 'environment',
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-public',
          UNDECLARED_SECRET: 'must-reject',
        },
      }),
    });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    await expect(runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-malformed-auth',
      cwd: '/repo',
      configuration: explicitNativeConfiguration('anthropic/claude-sonnet-4-5'),
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp', OPENCODE_AUTH_CONTENT: '{}' },
        unset: [],
      },
    }, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
    } as unknown as AgentSessionRuntimeContext)).rejects.toThrow(/materialization/i);

    expect(harness.connectedAccounts.materialize).toHaveBeenCalledWith(
      'anthropic-api-key',
      { kind: 'environment', keys: ['ANTHROPIC_API_KEY'] },
      expect.objectContaining({
        expectedAccount: {
          service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
          accountId: 'anthropic-account',
        },
      }),
    );
    expect(openAcp).not.toHaveBeenCalled();
    expect(openOpenCodeServerSession).not.toHaveBeenCalled();
    for (const dispose of harness.watcherDisposals.values()) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });

  it.each(['create', 'resume'] as const)('keeps the admitted %s Session usable after account resync', async (kind) => {
    let disposed = false;
    // ACP and Connected Accounts are the external host boundaries; launch preparation stays real.
    const session = {
      ...createSession(),
      send: vi.fn(async () => disposed
        ? { status: 'unavailable' as const, diagnostic: { code: 'acp_runtime_unavailable', message: 'Session disposed.' }, retryable: false }
        : { status: 'admitted' as const }),
      dispose: vi.fn(async () => { disposed = true; }),
    } satisfies AgentSessionRuntime;
    const openAcp = vi.fn(async () => session);
    const harness = createConnectedAccountsHarness();
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    const opened = await runtime.sessions.open({
      kind,
      ...(kind === 'resume' ? { providerSessionId: 'retained-native-session' } : {}),
      sessionId: 'happier-watch-auth',
      cwd: '/repo',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp' },
        unset: [],
      },
    }, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
    } as unknown as AgentSessionRuntimeContext);

    expect(harness.connectedAccounts.watch.mock.calls.map(([purpose]) => purpose)).toEqual(
      OPEN_CODE_CONNECTED_ACCOUNT_PURPOSES,
    );
    expect(harness.connectedAccounts.materialize).not.toHaveBeenCalled();
    for (const dispose of harness.watcherDisposals.values()) expect(dispose).not.toHaveBeenCalled();
    try {
      await expect(opened.send({ inputIds: ['first'], input: { text: 'First turn.' },
        delivery: { kind: 'newTurn', turnId: 'first' } })).resolves.toMatchObject({ status: 'admitted' });
      await harness.listeners.get('openai-api-key')?.({ kind: 'resync', authorityChanged: true });
      await expect(opened.send({ inputIds: ['next'], input: { text: 'Next turn.' },
        delivery: { kind: 'newTurn', turnId: 'next' } })).resolves.toMatchObject({ status: 'admitted' });
      expect(session.dispose).not.toHaveBeenCalled();
    } finally { await opened.dispose(); }
    for (const dispose of harness.watcherDisposals.values()) {
      expect(dispose).toHaveBeenCalledTimes(1);
    }
    expect(session.dispose).toHaveBeenCalledTimes(1);
  });

  it('observes every initial purpose resync before reading the launch bindings', async () => {
    const session = createSession();
    const openAcp = vi.fn(async () => session);
    const harness = createConnectedAccountsHarness({ emitInitial: false });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });

    const opening = runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-watch-initial-auth',
      cwd: '/repo',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'acp' },
        unset: [],
      },
    }, {
      protocols: { acp: { open: openAcp } },
      services: { settings: unsetAccountSettings, connectedAccounts: harness.connectedAccounts },
    } as unknown as AgentSessionRuntimeContext);

    expect(harness.connectedAccounts.watch).toHaveBeenCalledTimes(OPEN_CODE_CONNECTED_ACCOUNT_PURPOSES.length);
    expect(harness.connectedAccounts.getBinding).not.toHaveBeenCalled();
    expect(openAcp).not.toHaveBeenCalled();

    for (const purpose of OPEN_CODE_CONNECTED_ACCOUNT_PURPOSES) {
      await harness.listeners.get(purpose)?.({ kind: 'resync', authorityChanged: true });
    }
    const opened = await opening;

    expect(harness.connectedAccounts.getBinding).toHaveBeenCalledTimes(OPEN_CODE_CONNECTED_ACCOUNT_PURPOSES.length);
    expect(openAcp).toHaveBeenCalledTimes(1);
    await opened.dispose();
  });

  it('exposes mode-aware native catalog, recovery, and continuation controls', async () => {
    const session = createSession();
    const readSkills = vi.fn(async () => [{
      name: 'reviewer',
      displayName: 'reviewer',
      description: 'Review code',
      path: '/repo/.agents/skills/reviewer/SKILL.md',
      enabled: true,
    }]);
    openOpenCodeServerSession.mockImplementationOnce(async (
      _request, _context, { bindActiveSkillsReader }: NonNullable<Parameters<typeof import('./server/nativeConversation.js').openOpenCodeServerConversation>[2]>,
    ) => {
      if (!bindActiveSkillsReader) {
        throw new Error('expected explicit OpenCode active skills reader binding');
      }
      const binding = bindActiveSkillsReader('happier-session', readSkills);
      vi.mocked(session.dispose).mockImplementationOnce(async () => binding.dispose());
      return session;
    });
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });
    await runtime.sessions.open({
      kind: 'create',
      sessionId: 'happier-session',
      cwd: '/repo',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' },
        unset: [],
      },
    }, {
      services: { settings: unsetAccountSettings, connectedAccounts: createConnectedAccountsHarness().connectedAccounts },
      workState: { publish: vi.fn() },
    } as unknown as AgentSessionRuntimeContext);
    const activeContext = {
      session: {
        id: 'happier-session',
        cwd: '/repo',
        activity: 'active',
        providerSessionId: 'provider-session',
        connectedAccounts: [],
      },
    } as unknown as Parameters<
      NonNullable<typeof runtime.sessions.catalog>['list']
    >[1];
    expect(activeContext.session).not.toHaveProperty('requestExtension');

    await expect(runtime.sessions.catalog?.list(
      { kind: 'skills' },
      activeContext,
    )).resolves.toEqual({
      status: 'ok',
      kind: 'skills',
      items: [{
        v: 1,
        origin: 'vendor',
        id: 'reviewer',
        name: 'reviewer',
        displayName: 'reviewer',
        description: 'Review code',
        path: '/repo/.agents/skills/reviewer/SKILL.md',
        enabled: true,
      }],
    });
    await expect(runtime.sessions.catalog?.list(
      { kind: 'skills' },
      {
        ...activeContext,
        session: {
          ...activeContext.session,
          activity: 'inactive',
        },
      },
    )).resolves.toMatchObject({
      status: 'unsupported',
      diagnostic: { code: 'opencode_catalog_inactive_unsupported' },
    });
    await session.dispose();
    await expect(runtime.sessions.catalog?.list(
      { kind: 'skills' },
      activeContext,
    )).resolves.toMatchObject({
      status: 'unsupported',
      diagnostic: { code: 'opencode_catalog_inactive_unsupported' },
    });
    expect(runtime.sessions.usageLimitRecovery).toBeUndefined();
    await expect(runtime.sessions.continuation?.verify(
      {
        kind: 'resume',
        sessionId: 'happier-session',
        providerSessionId: 'provider-session',
        cwd: '/repo',
      },
      activeContext,
    )).resolves.toMatchObject({
      status: 'unsupported',
      diagnostic: { code: 'opencode_continuation_probe_unsupported' },
    });
  });

  it.each([
    {
      kind: 'create',
      sessionId: 'happier-create',
      cwd: '/repo',
    },
    {
      kind: 'resume',
      sessionId: 'happier-resume',
      providerSessionId: 'provider-resume',
      cwd: '/repo',
    },
    {
      kind: 'fork',
      sessionId: 'happier-fork',
      cwd: '/repo-child',
      source: {
        sessionId: 'happier-parent',
        providerSessionId: 'provider-parent',
        cwd: '/repo',
        target: {
          turnId: 'turn-parent',
          providerCheckpoint: {
            kind: 'opencode_exclusive_message_id',
            messageId: 'provider-next-user',
          },
        },
      },
    },
  ] satisfies AgentSessionOpenRequest[])(
    'routes native $kind through the server session owner without a compatibility runtime',
    async (request) => {
      const session = createSession();
      openOpenCodeServerSession.mockResolvedValueOnce(session);
      const runtime = createOpenCodeAgentRuntime({
        plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
        agent: { id: 'opencode' },
        signal: new AbortController().signal,
      });
      const context = {
        services: { settings: unsetAccountSettings, connectedAccounts: createConnectedAccountsHarness().connectedAccounts },
        workState: { publish: vi.fn() },
      } as unknown as AgentSessionRuntimeContext;

      await expect(runtime.sessions.open({
        ...request,
        launchEnvironment: {
          values: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' },
          unset: [],
        },
      }, context)).resolves.toMatchObject({
        send: session.send,
      });

      expect(openOpenCodeServerSession).toHaveBeenCalledWith(
        expect.objectContaining(request),
        context,
        expect.objectContaining({ bindActiveSkillsReader: expect.any(Function), hasSelectedAccount: false }),
      );
    },
  );

  it('carries bounded Provider launch inputs into the server session owner', async () => {
    const session = createSession();
    openOpenCodeServerSession.mockResolvedValueOnce(session);
    const runtime = createOpenCodeAgentRuntime({
      plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' },
      signal: new AbortController().signal,
    });
    const context = {
      services: { settings: unsetAccountSettings, connectedAccounts: createConnectedAccountsHarness().connectedAccounts },
    } as unknown as AgentSessionRuntimeContext;
    const providerConnectionId = ProviderConnectionIdSchema.parse('pc_opencode');
    const configuration = {
      mode: { value: null, updatedAtMs: 0 },
      model: { value: 'openai/gpt-5.1', updatedAtMs: 5 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 5 },
      options: { reasoning_effort: { value: 'high', updatedAtMs: 5 } },
    };
    const providerBinding = {
      connectionId: providerConnectionId,
      model: { id: 'openai/gpt-5.1', name: 'GPT-5.1' },
      materialization: {
        v: 1 as const,
        kind: 'spawnEnv' as const,
      },
    };

    const openedSession = await runtime.sessions.open({
      kind: 'create',
      sessionId: 'run-provider-opencode',
      cwd: '/repo',
      launchEnvironment: {
        values: { HAPPIER_OPENCODE_BACKEND_MODE: 'server' },
        unset: [],
      },
      configuration,
      providerBinding,
    }, context);

    expect(openOpenCodeServerSession).toHaveBeenCalledWith(
      expect.objectContaining({ configuration, providerBinding }),
      context,
      expect.objectContaining({ hasSelectedAccount: false }),
    );
    await openedSession.dispose();
  });
});
