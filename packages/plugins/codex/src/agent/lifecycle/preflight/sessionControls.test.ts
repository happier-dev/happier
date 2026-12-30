import { describe, expect, it, vi } from 'vitest';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type {
  AgentPreflightJsonRpcRequestClientV1,
  AgentPreflightSessionControlsProbeContextV1,
  AgentPreflightSessionControlsContributionV1,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { CODEX_PREFLIGHT_SESSION_CONTROLS } from './sessionControls.js';
import { AgentPassiveRealtimeSetupResultV1Schema, AgentProbeModelSchema } from '@happier-dev/protocol/capabilities';

function createPreflightContext(params: Readonly<{
  accountSettings?: Readonly<Record<string, JsonValue>> | null;
  environment?: Readonly<Record<string, boolean>>;
  nonblankEnvironment?: Readonly<Record<string, boolean>>;
  catalogs?: Awaited<ReturnType<AgentPreflightSessionControlsProbeContextV1['probeDeclaredAcpCatalogs']>>;
  runtimeDescriptorV1?: AgentPreflightSessionControlsProbeContextV1['runtimeDescriptorV1'];
  runtimeKindOverride?: string;
  request(method: string, requestParams?: JsonValue): Promise<JsonValue>;
}>) {
  const controller = new AbortController();
  const commands: Array<Parameters<AgentPreflightSessionControlsProbeContextV1['withDeclaredJsonRpcClient']>[0]> = [];
  const requests: Array<Readonly<{ method: string; params: JsonValue | undefined }>> = [];
  const notifications: Array<Readonly<{ method: string; params: JsonValue | undefined }>> = [];
  const catalogRequests: Array<Parameters<AgentPreflightSessionControlsProbeContextV1['probeDeclaredAcpCatalogs']>[0]> = [];
  const client: AgentPreflightJsonRpcRequestClientV1 = Object.freeze({
    onNotification: () => ({ dispose() {} }),
    onRequest: () => ({ dispose() {} }),
    request: async (method, requestParams) => {
      requests.push({ method, params: requestParams });
      return await params.request(method, requestParams);
    },
    notify: async (method, notificationParams) => {
      notifications.push({ method, params: notificationParams });
    },
  });
  const context: AgentPreflightSessionControlsProbeContextV1 = {
    cwd: process.cwd(),
    accountSettings: params.accountSettings ?? null,
    runtimeDescriptorV1: params.runtimeDescriptorV1,
    runtimeKindOverride: params.runtimeKindOverride,
    environment: params.environment ?? Object.freeze({}),
    nonblankEnvironment: params.nonblankEnvironment,
    signal: controller.signal,
    runDeclaredSystemToolCommand: async () => ({
      ok: false,
      stdout: '',
      stderr: '',
      exitCode: null,
    }),
    probeDeclaredAcpCatalogs: async (input) => {
      catalogRequests.push(input);
      return params.catalogs ?? { commands: null, skills: null };
    },
    resolveDeclaredSystemTool: async () => { throw new Error('Native Codex preflight owns no managed service'); },
    withDeclaredManagedService: async () => { throw new Error('Native Codex preflight owns no managed service'); },
    withDeclaredJsonRpcClient: async <TResult>(command, inspect) => {
      commands.push(command);
      return await inspect(client, controller.signal);
    },
  };
  return { context, commands, requests, notifications, catalogRequests };
}

describe('CODEX_PREFLIGHT_SESSION_CONTROLS', () => {
  it('reports runtime input capacity without probing native offered models and leaves ACP unknown', () => {
    const contribution: AgentPreflightSessionControlsContributionV1 = CODEX_PREFLIGHT_SESSION_CONTROLS;
    expect(contribution.resolveMaxInputUnicodeCharacters?.({ accountSettings: null })).toBe(1 << 20);
    expect(contribution.resolveMaxInputUnicodeCharacters?.({ accountSettings: { codexBackendMode: 'acp' } })).toBeNull();
    expect(contribution.resolveMaxInputUnicodeCharacters?.({
      accountSettings: { codexBackendMode: 'acp' },
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer' } },
    })).toBe(1 << 20);
    expect(contribution.resolveMaxInputUnicodeCharacters?.({
      accountSettings: null,
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'acp' } },
    })).toBeNull();
  });
  it('keeps runtime input capacity out of offered model facts', async () => {
    const fixture = createPreflightContext({ request: async method => method === 'initialize' ? {}
      : method === 'model/list' ? { data: [{ id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'Luna' }] } : [] });
    const models = await CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels(fixture.context);
    expect(models).toHaveLength(2);
    for (const model of models!) expect(AgentProbeModelSchema.parse(model)).not.toHaveProperty('maxInputUnicodeCharacters');
    expect(models![0]).toMatchObject({ id: 'default' });
  });
  it.each([
    { catalog: { data: [] }, expectedModel: 'configured-model' },
    { catalog: { data: [], nextCursor: 'remaining-models' }, expectedModel: undefined },
  ])('reports the configured model only alongside a complete native catalog $catalog', async ({ catalog, expectedModel }) => {
    const fixture = createPreflightContext({
      request: async method => method === 'initialize' ? {}
        : method === 'model/list' ? catalog
          : method === 'config/read' ? { config: { model: 'configured-model', privateSetting: 'private' } } : [],
    });
    const result = await CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels({
      ...fixture.context,
      includeConfiguredDefaultModel: true,
    });

    expect(fixture.requests).toContainEqual({
      method: 'config/read', params: { cwd: process.cwd(), includeLayers: false },
    });
    if (expectedModel) {
      expect(result).toEqual({
        availableModels: [],
        configuredDefaultModel: { cwd: process.cwd(), modelId: expectedModel },
      });
    } else {
      expect(result).toEqual([]);
    }
  });

  it.each([
    { model: 'configured-model', effort: 'high', configuredValue: 'high', catalogValue: 'medium' },
    { model: 'configured-model', effort: 'xhigh', configuredValue: 'medium', catalogValue: 'medium' },
    { model: null, effort: 'high', configuredValue: 'medium', catalogValue: 'high' },
  ])('projects the configured Thinking value onto the applicable model ($model, $effort)', async ({
    model, effort, configuredValue, catalogValue,
  }) => {
    const modelOptions = { supportedReasoningEfforts: ['medium', 'high'], defaultReasoningEffort: 'medium' };
    const fixture = createPreflightContext({
      request: async method => method === 'config/read' ? { config: { model, model_reasoning_effort: effort } }
        : method === 'model/list' ? { data: [
          { id: 'catalog-model', isDefault: true, ...modelOptions },
          { id: 'configured-model', ...modelOptions },
        ] } : {},
    });
    const result = await CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels({
      ...fixture.context,
      includeConfiguredDefaultModel: true,
    });
    const availableModels = Array.isArray(result) ? result : result?.availableModels;
    expect(availableModels).toEqual([
      expect.objectContaining({ id: 'default' }),
      expect.objectContaining({ id: 'catalog-model', modelOptions: [expect.objectContaining({ currentValue: catalogValue })] }),
      expect.objectContaining({ id: 'configured-model', modelOptions: [expect.objectContaining({ currentValue: configuredValue })] }),
    ]);
  });

  it('reads native skills before a first turn through the declared app-server scope', async () => {
    const fixture = createPreflightContext({
      request: async (method) => {
        if (method === 'initialize') return {};
        if (method === 'skills/list') return { data: [{ cwd: process.cwd(), skills: [{
          name: 'review', path: '/skills/review/SKILL.md', enabled: true,
          description: 'Review code',
        }] }] };
        throw new Error(`Unexpected native preflight request: ${method}`);
      },
    });
    const contribution: AgentPreflightSessionControlsContributionV1 = CODEX_PREFLIGHT_SESSION_CONTROLS;
    expect(await contribution.probeCatalogs?.(fixture.context)).toMatchObject({
      commands: null,
      skills: [{ id: 'vendor:codex:review', name: 'review', path: '/skills/review/SKILL.md', origin: 'vendor' }],
    });
    expect(fixture.requests).toEqual([
      expect.objectContaining({ method: 'initialize' }),
      { method: 'skills/list', params: { cwds: [process.cwd()] } },
    ]);
    expect(fixture.commands).toEqual([expect.objectContaining({
      toolId: 'codex-cli', args: ['app-server', '--listen', 'stdio://'],
    })]);
  });

  it('preserves an observable diagnostic when native skill listing is unsupported', async () => {
    const fixture = createPreflightContext({
      request: async (method) => {
        if (method === 'initialize') return {};
        throw Object.assign(new Error('Native method not found'), { code: -32601 });
      },
    });
    const contribution: AgentPreflightSessionControlsContributionV1 = CODEX_PREFLIGHT_SESSION_CONTROLS;
    expect(await contribution.probeCatalogs?.(fixture.context)).toMatchObject({
      commands: null, skills: null, diagnostic: expect.any(String),
    });
  });

  it.each([
    { nonblank: { OPENAI_API_KEY: true, CODEX_API_KEY: true }, methodId: 'openai-api-key' },
    { nonblank: { OPENAI_API_KEY: false, CODEX_API_KEY: true }, methodId: 'codex-api-key' },
    { nonblank: { OPENAI_API_KEY: false, CODEX_API_KEY: false }, methodId: undefined },
  ])('reads Codex ACP commands through the declared managed dependency with native auth $methodId', async ({ nonblank, methodId }) => {
    const nativeCommands = [{ name: 'review', description: 'Review code', input: { hint: 'target' } }];
    const fixture = createPreflightContext({
      accountSettings: { codexBackendMode: 'acp' },
      environment: { OPENAI_API_KEY: true, CODEX_API_KEY: true },
      nonblankEnvironment: nonblank,
      catalogs: { commands: nativeCommands, skills: null },
      request: async (method) => { throw new Error(`Unexpected app-server request: ${method}`); },
    });
    const contribution: AgentPreflightSessionControlsContributionV1 = CODEX_PREFLIGHT_SESSION_CONTROLS;
    expect(await contribution.probeCatalogs?.(fixture.context)).toEqual({ commands: nativeCommands, skills: null });
    expect(fixture.catalogRequests).toEqual([{
      executable: { kind: 'managedDependency', id: 'codex-acp' }, args: [],
    }]);
    const catalogs = contribution.catalogs;
    expect(catalogs && 'kind' in catalogs && catalogs.kind === 'acp'
      ? catalogs.selectAuthentication?.({ initializeResult: {}, probe: fixture.context }) : undefined)
      .toEqual(methodId === undefined ? null : { methodId });
    expect(fixture.requests).toEqual([]);
  });

  it.each([
    { runtimeMode: 'acp', accountMode: 'appServer', expectedModels: null },
    { runtimeMode: 'appServer', accountMode: 'acp', expectedModels: [] },
  ] as const)('uses session $runtimeMode over account $accountMode and predecessor override for the probe and cache variant', async ({ runtimeMode, accountMode, expectedModels }) => {
    const fixture = createPreflightContext({
      accountSettings: { codexBackendMode: accountMode },
      runtimeKindOverride: accountMode,
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: runtimeMode } },
      request: async (method) => method === 'initialize' ? {} : [],
    });
    expect(CODEX_PREFLIGHT_SESSION_CONTROLS.resolveProbeVariant(fixture.context)).toBe(`codex:${runtimeMode}`);
    await expect(CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels(fixture.context)).resolves.toEqual(expectedModels);
    if (runtimeMode === 'acp') expect(fixture.commands).toEqual([]);
  });

  it.each([
    { override: 'acp', accountMode: 'appServer', expectedMode: 'acp', expectedModels: null },
    { override: 'appServer', accountMode: 'acp', expectedMode: 'appServer', expectedModels: [] },
    { override: 'invalid-runtime', accountMode: 'acp', expectedMode: 'acp', expectedModels: null },
  ] as const)('interprets predecessor runtime override $override at the Codex boundary', async ({ override, accountMode, expectedMode, expectedModels }) => {
    const fixture = createPreflightContext({
      accountSettings: { codexBackendMode: accountMode },
      runtimeKindOverride: override,
      request: async (method) => method === 'initialize' ? {} : [],
    });
    expect(CODEX_PREFLIGHT_SESSION_CONTROLS.resolveProbeVariant(fixture.context)).toBe(`codex:${expectedMode}`);
    await expect(CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels(fixture.context)).resolves.toEqual(expectedModels);
    if (expectedMode === 'acp') expect(fixture.commands).toEqual([]);
  });

  it('rejects the removed MCP runtime instead of probing a different backend', async () => {
    const fixture = createPreflightContext({
      runtimeKindOverride: 'mcp',
      request: async () => ({}),
    });
    expect(() => CODEX_PREFLIGHT_SESSION_CONTROLS.resolveProbeVariant(fixture.context))
      .toThrow(expect.objectContaining({ code: 'codex_legacy_mcp_backend_mode_unsupported' }));
    await expect(CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels(fixture.context))
      .rejects.toMatchObject({ code: 'codex_legacy_mcp_backend_mode_unsupported' });
    expect(fixture.commands).toEqual([]);
  });

  it.each([
    { outcome: 'rejected', status: 429 },
    { outcome: 'rejected', status: 503 },
    { outcome: 'malformed', status: null },
    { outcome: 'empty', status: null },
  ] as const)('preserves $outcome model discovery at the host probe boundary ($status)', async ({ outcome, status }) => {
    const fixture = createPreflightContext({
      request: async (method) => {
        if (method === 'initialize') return {};
        if (method !== 'model/list') return [];
        if (outcome === 'rejected') throw Object.assign(new TypeError('private provider unavailable'), { status, code: 'private_customer_token' });
        return outcome === 'malformed' ? { unexpected: [] } : [];
      },
    });
    const result = await CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels(fixture.context);
    if (outcome === 'rejected') {
      expect(result).toMatchObject({ availableModels: [], source: 'unavailable', refreshError: true, failureCause: {
        phase: 'codex.models.list', errorClass: 'TypeError', errorCode: null, httpStatus: status,
      } });
      expect(JSON.stringify(result)).not.toMatch(/private provider|private_customer_token/);
    } else if (outcome === 'malformed') {
      expect(result).toMatchObject({ availableModels: [], source: 'unavailable', refreshError: true, failureCause: {
        phase: 'codex.models.list', errorClass: 'TypeError', errorCode: null, httpStatus: null,
      } });
    } else expect(result).toEqual([]);
  });

  it('declares exact app-server probes with host-owned diagnostics and cache policy', () => {
    expect(CODEX_PREFLIGHT_SESSION_CONTROLS.jsonRpcCommands).toEqual([
      {
        toolId: 'codex-cli',
        args: ['app-server', '--listen', 'stdio://'],
        environmentExcludeKeys: [
          'HAPPIER_CODEX_APP_SERVER_RPC_LOG_PATH',
          'HAPPIER_CODEX_APP_SERVER_RPC_LOG_MAX_BYTES',
          'HAPPIER_CODEX_APP_SERVER_RPC_LOG_ROTATE_COUNT',
        ],
      },
      {
        toolId: 'codex-cli',
        args: ['app-server', '--listen', 'stdio://', '--enable', 'realtime_conversation'],
        environmentExcludeKeys: [
          'HAPPIER_CODEX_APP_SERVER_RPC_LOG_PATH',
          'HAPPIER_CODEX_APP_SERVER_RPC_LOG_MAX_BYTES',
          'HAPPIER_CODEX_APP_SERVER_RPC_LOG_ROTATE_COUNT',
        ],
      },
    ]);
    expect(CODEX_PREFLIGHT_SESSION_CONTROLS).not.toHaveProperty('failureCacheStrategy');
    expect(CODEX_PREFLIGHT_SESSION_CONTROLS).not.toHaveProperty('connectedServiceAuth');
    expect(CODEX_PREFLIGHT_SESSION_CONTROLS).not.toHaveProperty('needsAccountSettings');
  });

  it('reads models through the host JSON-RPC scope without process or timeout controls', async () => {
    const fixture = createPreflightContext({
      environment: Object.freeze({ OPENAI_API_KEY: true }),
      request: async (method) => {
        if (method === 'initialize') return {};
        if (method === 'collaborationMode/list') {
          return { data: [{ id: 'default', name: 'Default', mode: 'default' }] };
        }
        if (method === 'model/list') {
          return {
            data: [{
              id: 'gpt-5.5',
              displayName: 'GPT-5.5',
              isDefault: true,
              supported_reasoning_efforts: [{ reasoning_effort: 'medium', description: 'Balanced' }],
              default_reasoning_effort: 'medium',
            }],
          };
        }
        throw new Error(`Unexpected request: ${method}`);
      },
    });

    await expect(CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels(fixture.context))
      .resolves.toEqual([expect.objectContaining({ id: 'default' }),
        expect.objectContaining({ id: 'gpt-5.5', name: 'GPT-5.5' })]);
    expect(fixture.commands).toEqual([{
      toolId: 'codex-cli',
      args: ['app-server', '--listen', 'stdio://'],
      environmentExcludeKeys: [
        'HAPPIER_CODEX_APP_SERVER_RPC_LOG_PATH',
        'HAPPIER_CODEX_APP_SERVER_RPC_LOG_MAX_BYTES',
        'HAPPIER_CODEX_APP_SERVER_RPC_LOG_ROTATE_COUNT',
      ],
    }]);
    expect(fixture.requests.map(({ method }) => method).sort())
      .toEqual(['initialize', 'model/list']);
    expect(fixture.notifications).toEqual([{ method: 'initialized', params: undefined }]);
  });

  it.each([
    { stalled: 'collaborationMode/list', probe: 'probeModels', expected: [{ id: 'default' }, { id: 'fixture-model' }] },
    { stalled: 'model/list', probe: 'probeModes', expected: [{ id: 'plan', name: 'Plan' }, { id: 'default', name: 'Default' }] },
  ] as const)('settles $probe while $stalled is unresponsive', async ({ stalled, probe, expected }) => {
    let release!: (response: JsonValue) => void;
    const pending = new Promise<JsonValue>(resolve => { release = resolve; });
    const fixture = createPreflightContext({ request: async method => {
      if (method === 'initialize') return {};
      if (method === stalled) return pending;
      if (method === 'model/list') return { data: [{ id: 'fixture-model' }] };
      if (method === 'collaborationMode/list') return { data: [
        { name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' },
        { name: 'Default', mode: 'default', model: null, reasoning_effort: null },
      ] };
      throw new Error(`Unexpected request: ${method}`);
    } });
    let result: Awaited<ReturnType<typeof CODEX_PREFLIGHT_SESSION_CONTROLS[typeof probe]>> | undefined;
    const task = CODEX_PREFLIGHT_SESSION_CONTROLS[probe](fixture.context).then(value => { result = value; });
    try {
      await vi.waitFor(() => expect(result).toMatchObject(expected));
      expect(fixture.requests.map(({ method }) => method)).toEqual([
        'initialize', probe === 'probeModels' ? 'model/list' : 'collaborationMode/list',
      ]);
    } finally {
      release([]);
      await task;
    }
  });

  it('checks passive realtime eligibility in the same bounded app-server scope', async () => {
    const fixture = createPreflightContext({
      request: async (method) => {
        if (method === 'initialize') return {};
        if (method === 'account/read') {
          return {
            requiresOpenaiAuth: true,
            account: { type: 'chatgpt', email: 'voice@example.test', planType: 'plus' },
          };
        }
        if (method === 'experimentalFeature/list') {
          return {
            data: [{ name: 'realtime_conversation', enabled: true }],
            nextCursor: null,
          };
        }
        throw new Error(`Unexpected request: ${method}`);
      },
    });

    await expect(CODEX_PREFLIGHT_SESSION_CONTROLS.probePassiveRealtimeSetup(fixture.context))
      .resolves.toEqual({ v: 1, status: 'ready' });
    expect(fixture.requests.map(({ method }) => method))
      .toEqual(['initialize', 'account/read', 'experimentalFeature/list']);
    expect(fixture.commands).toEqual([expect.objectContaining({
      args: ['app-server', '--listen', 'stdio://', '--enable', 'realtime_conversation'],
    })]);
    expect(fixture.notifications).toEqual([{ method: 'initialized', params: undefined }]);
  });

  it.each((['account/read', 'experimentalFeature/list'] as const).flatMap(failedMethod =>
    [false, true].map(authentication => ({ failedMethod, authentication })),
  ))('retains passive native failures from $failedMethod (authentication: $authentication)', async ({ failedMethod, authentication }) => {
    const fixture = createPreflightContext({ request: async method => {
      if (method === failedMethod) throw Object.assign(new TypeError('credential-bearing native failure'),
        authentication ? { code: 'unauthorized' } : {});
      if (method === 'initialize') return {};
      if (method === 'account/read') return { requiresOpenaiAuth: true, account: { type: 'apiKey' } };
      throw new Error(`Unexpected request: ${method}`);
    } });
    const result = await CODEX_PREFLIGHT_SESSION_CONTROLS.probePassiveRealtimeSetup(fixture.context);
    expect(result).toMatchObject({ v: 1, status: authentication ? 'authentication_required' : 'unavailable', failureCause: {
      phase: failedMethod === 'experimentalFeature/list' ? 'codex.realtime.feature_inspection' : 'capabilities.preflight.passive_realtime_setup',
      errorClass: 'TypeError', errorCode: null, httpStatus: null,
    } });
    expect(AgentPassiveRealtimeSetupResultV1Schema.parse(result)).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('credential-bearing');
  });

  it('fails closed without opening an app-server scope when settings select ACP', async () => {
    const fixture = createPreflightContext({
      accountSettings: Object.freeze({ codexBackendMode: 'acp' }),
      request: async () => ({}),
    });

    expect(CODEX_PREFLIGHT_SESSION_CONTROLS.resolveProbeVariant({
      accountSettings: fixture.context.accountSettings,
      environment: fixture.context.environment,
    })).toBe('codex:acp');
    await expect(CODEX_PREFLIGHT_SESSION_CONTROLS.probeModels(fixture.context)).resolves.toBeNull();
    expect(fixture.commands).toEqual([]);
  });
});
