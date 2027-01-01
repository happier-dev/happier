import { expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { materializeKimiCredentials } from '../../../../kimi/src/connectedAccounts/runtime.js';
import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { CODEX_PROVIDER_SECRET_ENV_KEY } from '../providerBinding/adapter.js';
import { buildCodexAppServerArgs } from './appServer/client.js';
import { prepareCodexConnectedAccountKeyRequest, prepareCodexConnectedAccountLaunchEnvironment } from './connectedAccountKeys.js';
import { resolveCodexAcpSpawnWithOptions } from '../acp/command.js';
import type { AgentSessionModelsSource } from '@happier-dev/plugin-sdk/agents/runtime';
import { withCodexNativeAttachFixture } from './appServer/runtime.nativeAttach.test-support.js';
import { projectAgentConnectedAccountLaunchCatalogEntry } from '../../../../../../apps/cli/src/plugins/projection/registry/agentCatalogEntryHooks.js';
import { buildCodexNativeAcpRuntimeOptions } from '../acp/backend.js';
import { createCodexAgentRuntime } from './engine.js';
import { CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE, CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE } from '../../connectedAccounts/workspaceAccessToken.js';

it('prepares selected Kimi Responses configuration through the registered Codex launch', async () => {
  const credentials: Record<string, string> = { accessToken: 'fake-kimi-key', credentialKind: 'token', apiKind: 'code' };
  const material = await materializeKimiCredentials({ kind: 'environment', keys: ['KIMI_API_KEY', 'KIMI_CODE_BASE_URL'] }, {
    credentials: { get: async (key: string) => credentials[key] ?? null }, signal: new AbortController().signal, invokedAtMs: 0,
    services: { http: { request: vi.fn(async () => { throw new Error('Key launch must not log in or fetch models'); }) } },
  } as unknown as Parameters<typeof materializeKimiCredentials>[1], 'https://api.kimi.com/coding/v1');
  if (material.kind !== 'environment') throw new Error('Expected environment');
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  try {
    const agent = activation.registration('agents', 'codex')!;
    projectAgentConnectedAccountLaunchCatalogEntry({ pluginId: PLUGIN_MANIFEST.id, agentId: 'codex',
      connectedAccountLaunch: agent.connectedAccountLaunch!, hostAccess: PLUGIN_MANIFEST.hostAccess, isCurrent: () => true });
    const prepare = agent.preflightSessionControls!.prepareLaunchEnvironment;
    expect(prepare).toBeTypeOf('function');
    if (!prepare) throw new Error('Missing native key launch preparation');
    const launch = await prepare({ modelId: 'kimi-for-coding', environment: { ...material.env, OPENAI_API_KEY: 'ambient', CODEX_API_KEY: 'stored' },
      connectedAccounts: { getBinding: async purpose => purpose === 'kimi-code-api-key' ? { purpose, target: { kind: 'account' as const, displayName: 'Selected' },
        service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, account: { service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'selected' },
      } : null, materialize: vi.fn(), watch: vi.fn() }, signal: new AbortController().signal });
    expect(launch.environment.HAPPIER_CODEX_PROVIDER_API_KEY).toBe('fake-kimi-key');
    expect(launch.environment.CODEX_API_KEY).toBeUndefined();
    const args = buildCodexAppServerArgs({ env: launch.environment });
    expect(args.join('\n')).toContain('https://api.kimi.com/coding/v1');
    expect(args.join('\n')).toContain('HAPPIER_CODEX_PROVIDER_API_KEY');
    expect(args.join('\n')).not.toContain('fake-kimi-key');
    expect(launch.commandArgsSuffix?.join('\n')).toContain('https://api.kimi.com/coding/v1');
    expect(launch.commandArgsSuffix).toContain('model="kimi-for-coding"');
    expect(launch.commandArgsSuffix?.join('\n')).not.toContain('fake-kimi-key');
    const acp = resolveCodexAcpSpawnWithOptions({ env: launch.environment }, { resolveExistingManagedBinPath: () => '/fake/codex-acp' });
    expect(acp.args.join('\n')).toContain('https://api.kimi.com/coding/v1');
    for (const argv of [args, acp.args, launch.commandArgsSuffix ?? []]) {
      expect(argv).toContain('features.shell_snapshot=false');
      expect(argv).toContain(`shell_environment_policy.set.${CODEX_PROVIDER_SECRET_ENV_KEY}=""`);
    }
    await launch.dispose();
  } finally { await activation.dispose(); }
});

it.each([null, 'default'])('refuses an unresolved selected account model (%s) before native launch', model => {
  expect(() => prepareCodexConnectedAccountKeyRequest({ connectedAccounts: [{ purpose: 'kimi-code-api-key',
    account: { service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'selected' } }],
    configuration: { model: { value: model, updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
  })).toThrow(expect.objectContaining({ details: { failureCause: expect.objectContaining({ failureReason: 'model_selection_required' }) } }));
});

it('requires a model for an alternate base even when a previous launch prepared the key', () => {
  const purpose = 'kimi-code-api-key';
  const configuration = { model: { value: 'kimi-for-coding', updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 },
    permissionIntent: { value: 'default' as const, updatedAtMs: 0 }, options: {} };
  const prepared = prepareCodexConnectedAccountKeyRequest({
    runnerConnectedAccountPurposes: [purpose], configuration,
    launchEnvironment: { values: { KIMI_API_KEY: 'pool-a', KIMI_CODE_BASE_URL: 'https://api.kimi.com/coding/v1' }, unset: [] },
  });
  const retainedRequest = {
    ...prepared,
    configuration: { ...configuration, model: { value: 'default', updatedAtMs: 1 } },
    runnerConnectedAccountMaterialization: {
      v: 1, kind: 'engineConfig', engineConfig: JSON.parse(prepared.launchEnvironment.values.HAPPIER_CODEX_NATIVE_UPSTREAM_CONFIG!),
    },
  };
  expect(() => prepareCodexConnectedAccountKeyRequest(retainedRequest)).toThrow(expect.objectContaining({
    details: { failureCause: expect.objectContaining({ failureReason: 'model_selection_required' }) },
  }));
});

it.each([null, 'default'])("starts on Codex's own default model with an OpenAI key (%s)", model => {
  const request = prepareCodexConnectedAccountKeyRequest({ connectedAccounts: [{ purpose: 'openai-api-key',
    account: { service: { pluginId: 'happier.voice.openai', localId: 'openai' }, accountId: 'selected' } }],
    launchEnvironment: { values: { HAPPIER_CONNECTED_OPENAI_API_KEY: 'selected-secret' }, unset: [] },
    configuration: { model: { value: model, updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
  });
  expect(request.launchEnvironment?.values.HAPPIER_CODEX_PROVIDER_API_KEY).toBe('selected-secret');
  expect(prepareCodexConnectedAccountLaunchEnvironment({ purposes: ['openai-api-key'], modelId: model ?? undefined,
    launchEnvironment: { values: { HAPPIER_CONNECTED_OPENAI_API_KEY: 'selected-secret' }, unset: [] } }).launchEnvironment.values)
    .toMatchObject({ HAPPIER_CONNECTED_OPENAI_API_KEY: 'selected-secret' });
});

it('refuses a Run whose selected OpenAI key is unavailable even with machine sign-in', () => {
  expect(() => prepareCodexConnectedAccountKeyRequest({
    runnerConnectedAccountPurposes: ['openai-api-key'],
    launchEnvironment: { values: { OPENAI_API_KEY: 'ambient-key', CODEX_HOME: '/machine-home' }, unset: [] },
  })).toThrow(expect.objectContaining({ code: 'codex_connected_account_material_unavailable' }));
});

it.each(['available', 'missing'] as const)('reopens the retained Run with stale prepared pool credentials and the current key %s', async availability => {
  const purpose = 'openai-api-key';
  const poolA = prepareCodexConnectedAccountKeyRequest({
    runnerConnectedAccountPurposes: [purpose],
    launchEnvironment: { values: { HAPPIER_CONNECTED_OPENAI_API_KEY: 'pool-a' }, unset: [] },
  }).launchEnvironment;
  const poolB = availability === 'available' ? { HAPPIER_CONNECTED_OPENAI_API_KEY: 'pool-b' } : {};
  const runtime = createCodexAgentRuntime({
    plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
    agent: { id: 'codex' },
    signal: new AbortController().signal,
  });
  const launchedKeys: (string | undefined)[] = [];
  await withCodexNativeAttachFixture(async fixture => {
    if (availability === 'missing') {
      await expect(fixture.openConfiguredSession('fresh-thread')).rejects
        .toMatchObject({ code: 'codex_connected_account_material_unavailable' });
      expect(launchedKeys).toEqual([]);
      expect(fixture.requests).toEqual([]);
      return;
    }
    const session = await fixture.openConfiguredSession('fresh-thread');
    try {
      expect(launchedKeys).not.toContain('pool-a');
      expect(launchedKeys).toContain('pool-b');
      expect(fixture.requests.some(request => request.method === 'thread/resume')).toBe(true);
    } finally { await session.dispose(); }
  }, {
    initiallyMaterialized: true,
    sessionExecutionRunId: 'retained-run',
    processEnv: { ...poolA.values, ...poolB },
    sessionFactory: {
      open(request, context) {
        const previousPreparation = {
          runnerConnectedAccountMaterialization: {
            v: 1, kind: 'engineConfig', engineConfig: JSON.parse(poolA.values.HAPPIER_CODEX_NATIVE_UPSTREAM_CONFIG!),
          },
        };
        return runtime.sessions.open({ ...request, ...previousPreparation, runnerConnectedAccountPurposes: [purpose] }, context);
      },
    },
    observer: {
      recordAppServerRequest() {},
      recordLaunch({ env }) { launchedKeys.push(env?.HAPPIER_CODEX_PROVIDER_API_KEY); },
    },
  });
});

it('preserves ordinary native workload identity without a selected model source', () => {
  const request = { launchEnvironment: { values: {
    CODEX_HOME: '/stored-native',
    OPENAI_FEDERATION_RULE_ID: 'ordinary-rule',
    OPENAI_IDENTITY_TOKEN_FILE: '/ordinary-token-file',
  }, unset: [] } };
  expect(prepareCodexConnectedAccountKeyRequest(request)).toBe(request);
});

it.each(['openai-api-key', 'primary'])('refuses a selected Kimi key together with %s', purpose => {
  const account = { service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'selected' };
  expect(() => prepareCodexConnectedAccountKeyRequest({ connectedAccounts: [{ purpose: 'kimi-code-api-key', account }, { purpose, account }],
    launchEnvironment: { values: { KIMI_API_KEY: 'fake-key', KIMI_CODE_BASE_URL: 'https://api.kimi.com/coding/v1' }, unset: [] },
    configuration: { model: { value: 'concrete-model', updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} },
  })).toThrow(expect.objectContaining({ code: 'codex_connected_account_provider_conflict' }));
});

it('keeps native model/list inventory unverified under the prepared alternate upstream', async () => {
  const credentials: Record<string, string> = { accessToken: 'fake-kimi-key', credentialKind: 'token', apiKind: 'code' };
  const material = await materializeKimiCredentials({ kind: 'environment', keys: ['KIMI_API_KEY', 'KIMI_CODE_BASE_URL'] }, {
    credentials: { get: async (key: string) => credentials[key] ?? null }, signal: new AbortController().signal, invokedAtMs: 0,
    services: { http: { request: vi.fn(async () => { throw new Error('No account login at key delivery'); }) } },
  } as unknown as Parameters<typeof materializeKimiCredentials>[1], 'https://api.kimi.com/coding/v1');
  if (material.kind !== 'environment') throw new Error('Expected key environment');
  const request = prepareCodexConnectedAccountKeyRequest({ connectedAccounts: [{ purpose: 'kimi-code-api-key', account: {
    service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'selected' } }],
    launchEnvironment: { values: material.env, unset: [] },
    configuration: { model: { value: 'kimi-for-coding', updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default' as const, updatedAtMs: 0 }, options: {} },
  });
  let source: AgentSessionModelsSource | undefined;
  await withCodexNativeAttachFixture(async fixture => {
    const session = await fixture.openConfiguredSession();
    expect.soft(source?.read()).toMatchObject({ catalogConfidence: 'account_unverified' });
    const selectedConfig = JSON.parse(request.launchEnvironment!.values.HAPPIER_CODEX_NATIVE_UPSTREAM_CONFIG!);
    expect.soft(fixture.requests.find(row => row.method === 'thread/start')?.params).toMatchObject({
      modelProvider: selectedConfig.modelProvider, config: selectedConfig.config,
    });
    await session.dispose();
    const resumed = await fixture.openConfiguredSession('fresh-thread');
    expect.soft(fixture.requests.findLast(row => row.method === 'thread/resume')?.params).toMatchObject({
      modelProvider: selectedConfig.modelProvider, config: selectedConfig.config,
    });
    await resumed.dispose();
  }, { processEnv: request.launchEnvironment!.values,
    configuration: request.configuration, sessionConnectedAccounts: request.connectedAccounts,
    models: { bind: value => { source = value; return { dispose() {} }; } },
    modelListResponse: { data: [{ id: 'gpt-stored-native', displayName: 'Stored native catalog' }] },
  });
});

it('marks the Codex ACP catalog unverified under the prepared alternate upstream', () => {
  const request = prepareCodexConnectedAccountKeyRequest({ kind: 'create' as const, sessionId: 'acp-key', cwd: '/workspace',
    connectedAccounts: [{ purpose: 'kimi-code-api-key', account: {
      service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, accountId: 'selected' } }],
    launchEnvironment: { values: { KIMI_API_KEY: 'fake-key', KIMI_CODE_BASE_URL: 'https://api.kimi.com/coding/v1' }, unset: [] },
    configuration: { model: { value: 'kimi-for-coding', updatedAtMs: 0 }, mode: { value: null, updatedAtMs: 0 }, permissionIntent: { value: 'default' as const, updatedAtMs: 0 }, options: {} },
  });
  expect(buildCodexNativeAcpRuntimeOptions(request).definition?.models?.catalogConfidence).toBe('account_unverified');
});


it('prepares the registered runner account route through the host catalog without Machine auth fallback', async () => {
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  try {
    const agent = activation.registration('agents', 'codex')!;
    const catalog = projectAgentConnectedAccountLaunchCatalogEntry({ pluginId: PLUGIN_MANIFEST.id, agentId: 'codex',
      connectedAccountLaunch: agent.connectedAccountLaunch!, hostAccess: PLUGIN_MANIFEST.hostAccess, isCurrent: () => true });
    const prepare = catalog.prepareConnectedAccountLaunchEnvironment;
    expect(prepare).toBeTypeOf('function');
    if (!prepare) throw new Error('Runner account preparation missing');
    const prepared = await prepare({ purposes: ['openai-api-key'], modelId: 'selected-model',
      launchEnvironment: { values: { HAPPIER_CONNECTED_OPENAI_API_KEY: 'selected-secret', CODEX_API_KEY: 'ambient', KEEP_ME: 'preserved' }, unset: [] } });
    expect(prepared.purposes).toEqual(['openai-api-key']);
    expect(prepared.materialization).toMatchObject({ v: 1, kind: 'engineConfig', engineConfig: { config: expect.any(Object) } });
    if (prepared.materialization?.kind !== 'engineConfig') throw new Error('Missing engine config');
    const { config, modelProvider } = prepared.materialization.engineConfig;
    expect(config).toMatchObject({
      [`model_providers.${modelProvider}`]: { env_key: 'HAPPIER_CONNECTED_OPENAI_API_KEY' },
    });
    const nativeOpen = prepareCodexConnectedAccountKeyRequest({
      runnerConnectedAccountPurposes: prepared.purposes, launchEnvironment: prepared.launchEnvironment,
    });
    expect(nativeOpen.launchEnvironment.values.HAPPIER_CODEX_PROVIDER_API_KEY).toBe('selected-secret');
    expect(nativeOpen.launchEnvironment.values.HAPPIER_CONNECTED_OPENAI_API_KEY).toBeUndefined();
    expect(prepared.launchEnvironment.values.CODEX_API_KEY).toBeUndefined();
    expect(prepared.launchEnvironment.values.KEEP_ME).toBe('preserved');
    const native = await prepare({ purposes: [], launchEnvironment: { values: { CODEX_HOME: '/machine-home' }, unset: [] } });
    expect(native.purposes).toEqual([]);
    expect(native.materialization).toBeUndefined();
  } finally { await activation.dispose(); }
});

it('uses the selected workspace-token home through the registered runner and drops ambient logins', async () => {
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  try {
    const agent = activation.registration('agents', 'codex')!;
    const catalog = projectAgentConnectedAccountLaunchCatalogEntry({ pluginId: PLUGIN_MANIFEST.id, agentId: 'codex',
      connectedAccountLaunch: agent.connectedAccountLaunch!, hostAccess: PLUGIN_MANIFEST.hostAccess, isCurrent: () => true });
    const prepare = catalog.prepareConnectedAccountLaunchEnvironment;
    if (!prepare) throw new Error('Registered runner launch preparation is unavailable');
    const purpose = CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE;
    const environment = { CODEX_HOME: '/isolated-account-fixture', CODEX_ACCESS_TOKEN: 'ambient-access-token',
      codex_api_key: 'another-account', OPENAI_API_KEY: 'ambient-api-key', KEEP_ME: 'same-value',
      OPENAI_FEDERATION_RULE_ID: 'ambient-federation', openai_identity_token_file: '/ambient-token-file',
      OPENAI_IDENTITY_TOKEN_SOURCE: 'file', OPENAI_SPIFFE_AUDIENCE: 'ambient-audience', OPENAI_SPIFFE_ID: 'ambient-id' };
    const prepared = prepare({ purposes: [purpose], launchEnvironment: { values: environment, unset: [] } });
    expect(prepared.materialization).toEqual({ v: 1, kind: 'configFile', rootPath: environment.CODEX_HOME, relativePaths: ['auth.json'] });
    expect(prepared.launchEnvironment.values).toEqual({ CODEX_HOME: environment.CODEX_HOME, KEEP_ME: 'same-value' });
    expect(prepared.launchEnvironment.unset).toEqual(expect.arrayContaining([
      'CODEX_ACCESS_TOKEN', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_FEDERATION_RULE_ID', 'OPENAI_IDENTITY_TOKEN_FILE',
      'OPENAI_IDENTITY_TOKEN_SOURCE', 'OPENAI_SPIFFE_AUDIENCE', 'OPENAI_SPIFFE_ID',
    ]));

    const account = { service: CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE, accountId: 'workspace-account' };
    const request = { launchEnvironment: { values: environment, unset: [] }, connectedAccounts: [{ purpose, account }] };
    expect(prepareCodexConnectedAccountKeyRequest(request).launchEnvironment).toEqual(prepared.launchEnvironment);
    expect(() => prepareCodexConnectedAccountKeyRequest({ ...request, launchEnvironment: { values: {}, unset: [] } }))
      .toThrow(expect.objectContaining({ code: 'codex_connected_account_material_unavailable' }));
    expect(() => prepareCodexConnectedAccountKeyRequest({ ...request, connectedAccounts: [...request.connectedAccounts, { purpose: 'primary', account }] }))
      .toThrow(expect.objectContaining({ code: 'codex_connected_account_provider_conflict' }));
  } finally { await activation.dispose(); }
});
