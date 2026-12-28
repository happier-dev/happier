import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AgentExecutionRunRuntimeContextV1, AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createKimiConnectedAccountRuntime } from '../../../../../kimi/src/connectedAccounts/runtime.js';
import { xaiConnectedAccountRuntime } from '../../../../../grok/src/connectedAccounts/runtime.js';
import { museAccountRuntimeDefinition } from '../../../../../muse/src/connectedAccounts/museAccountRuntime.js';
import { geminiConnectedAccountRuntime } from '../../../../../gemini/src/connectedAccounts/runtime.js';
import { anthropicConnectedAccountRuntime } from '../../../../../claude/src/connectedAccounts/anthropicRuntime.js';
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { openAiConnectedAccountRuntime } from '../../../../../openai/src/auth/connectedAccountRuntime.js';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '../../../../../openai/src/auth/service.js';
import { materializeGithubCredential } from '../../../../../scm-github/src/auth/credentialMaterialization.js';
import { prepareOpenCodeQualifiedConnectedAccounts } from './qualifiedPurposeLaunch.js';
import { createOpenCodeAgentRuntime } from '../../runtime/nativeRuntime.js';
import { createContextFixture, unsetAccountSettings } from '../../runtime/server/assembly.managedServices.testkit.js';
import { OPEN_CODE_REQUEST_AUTH_CAPABILITY_PATH_ENV } from './requestAuth/env.js';
import { OPEN_CODE_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID, OPEN_CODE_REQUEST_AUTH_DESCRIPTORS } from './purposes.js';

// Genuine filesystem boundaries; account materialization and cleanup stay real.
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdir: vi.fn(fs.mkdir) };
});
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, rmSync: vi.fn(fs.rmSync) };
});

type Materialize = ConnectedAccountRuntime['materialize'];
function producerContext(values: Record<string, string>, modeId = 'api-key'): Parameters<Materialize>[1] {
  // Credential custody is the host boundary; vendor parsing/materialization stays real.
  return { invokedAtMs: 1000, signal: new AbortController().signal,
    configuration: { target: { modeId }, values: {} },
    credentials: { async get(key: string) { return values[key] ?? null; } },
    services: { http: { async request() { throw new Error('Launch must not call a vendor'); } } },
  } as Parameters<Materialize>[1];
}
const cases = [
  { purpose: 'kimi-api-key', service: { pluginId: 'happier.agent.kimi', localId: 'kimi-code' }, provider: 'kimi-code-plan-global', model: 'kimi-for-coding',
    materialize: createKimiConnectedAccountRuntime().materialize,
    context: producerContext({ accessToken: 'fake-kimi-selected', credentialKind: 'token', apiKind: 'code', apiBase: 'https://api.kimi.ai/coding/v1' }),
    key: 'fake-kimi-selected', baseURL: 'https://api.kimi.ai/coding/v1' },
  { purpose: 'xai-api-key', service: { pluginId: 'happier.agent.grok', localId: 'xai' }, provider: 'xai', model: 'grok-4',
    materialize: xaiConnectedAccountRuntime.materialize,
    context: producerContext({ xaiCredential: JSON.stringify({ mode: 'api-key', accessToken: 'fake-xai-selected' }) }), key: 'fake-xai-selected' },
  { purpose: 'gemini', service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' }, provider: 'google', model: 'gemini-2.5-pro',
    materialize: geminiConnectedAccountRuntime.materialize,
    context: producerContext({ apiKey: 'fake-google-selected' }), key: 'fake-google-selected' },
  { purpose: 'github-copilot', service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, provider: 'github-copilot', model: 'gpt-4o',
    materialize: materializeGithubCredential, context: producerContext({ token: 'gho_fake_selected' }), key: 'gho_fake_selected' },
  { purpose: 'openai-api-key', service: OPENAI_CONNECTED_ACCOUNT_SERVICE, provider: 'openai', model: 'gpt-4.1-mini',
    materialize: openAiConnectedAccountRuntime.materialize,
    context: producerContext({ token: 'fake-openai-selected' }), key: 'fake-openai-selected' },
  { purpose: 'anthropic-api-key', service: ANTHROPIC_CONNECTED_ACCOUNT_SERVICE, provider: 'anthropic', model: 'claude-sonnet-4-6',
    materialize: anthropicConnectedAccountRuntime.materialize,
    context: producerContext({ token: 'fake-anthropic-selected' }), key: 'fake-anthropic-selected' },
] as const;
const kimiChina = { ...cases[0], provider: 'kimi-code-plan-cn',
  context: producerContext({ accessToken: 'fake-kimi-selected', credentialKind: 'token', apiKind: 'code', apiBase: 'https://api.kimi.com/coding/v1' }),
  baseURL: 'https://api.kimi.com/coding/v1' } as const;
const serviceAccountJson = JSON.stringify({ type: 'service_account', client_id: '123', client_email: 'fake@example.iam.gserviceaccount.com',
  project_id: 'fake-project', private_key: 'fake-private-key' });
function launchFixture(row: { purpose: string; service: { pluginId: string; localId: string }; materialize: Materialize; context: Parameters<Materialize>[1] }) {
  let acquisitions = 0;
  const context: Parameters<typeof prepareOpenCodeQualifiedConnectedAccounts>[1] = { services: { connectedAccounts: {
    async getBinding(purpose) { return purpose === row.purpose ? { purpose, service: row.service,
      account: { service: row.service, accountId: 'selected' }, target: { kind: 'account', displayName: 'Selected' } } : null; },
    async materialize(purpose, request) { if (purpose !== row.purpose) throw new Error('Unselected account acquired'); acquisitions += 1;
      return row.materialize(request, row.context); },
    watch(_purpose, listener) { void listener({ kind: 'resync', authorityChanged: false }); return { dispose() {} }; },
  } } };
  return { context, acquisitions: () => acquisitions };
}
function request(provider: string, model: string) {
  return { configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: `${provider}/${model}`, updatedAtMs: 1 },
    permissionIntent: { value: null, updatedAtMs: 0 }, options: {} },
    launchEnvironment: { values: { XAI_API_KEY: 'fake-ambient', GOOGLE_API_KEY: 'fake-ambient', KIMI_API_KEY: 'fake-ambient',
      OPENCODE_AUTH_CONTENT: JSON.stringify({ xai: { type: 'api', key: 'fake-ambient' } }),
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ enabled_providers: ['ollama'] }) } } };
}
describe('OpenCode selected native accounts', () => {
  it.each(['session', 'run'] as const)('refuses external attach with a selected direct Account for a %s', async scope => {
    const f = launchFixture(cases[4]);
    const boundary = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49213' });
    vi.mocked(boundary.managedServices.supervise).mockRejectedValue(new Error('External server was contacted'));
    const signal = new AbortController().signal;
    const context = { signal, services: {
      ...f.context.services, settings: unsetAccountSettings, exec: boundary.exec,
      logger: boundary.logger, managedServices: boundary.managedServices, storage: boundary.storage,
    } };
    const runtime = createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' }, signal });
    const launch = { kind: 'create', cwd: tmpdir(), configuration: request('openai', 'gpt-4.1-mini').configuration,
      launchEnvironment: { values: { HAPPIER_OPENCODE_SERVER_URL: 'http://127.0.0.1:49213' } } } as const;
    const opened = scope === 'session'
      ? runtime.sessions!.open({ ...launch, sessionId: 'external-account' },
        { ...context, session: { id: 'external-account' } } as unknown as AgentRuntimeContext)
      : (runtime.sessions!.open as AgentConversationOpener)({ ...launch, runId: 'external-account',
        profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, input: { text: 'Work.' } },
      { ...context, scope: { kind: 'execution_run', executionRunId: 'external-account' },
        executionRun: { id: 'external-account', services: {} } } as unknown as AgentExecutionRunRuntimeContextV1);
    await expect(opened).rejects.toThrow('OpenCode isolated authentication requires a managed server');
    expect(boundary.managedServices.supervise).not.toHaveBeenCalled();
  });

  it.each(['write_failure', 'no_diagnostic_sink', 'cleanup_only', 'session_open_failure', 'run_open_failure'] as const)(
    'preserves primary failures and keeps cleanup failures observable (%s)', async scenario => {
    const purpose = OPEN_CODE_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID;
    const service = OPEN_CODE_REQUEST_AUTH_DESCRIPTORS.find(row => row.declaration.purpose === purpose)!.declaration.service;
    const f = launchFixture({ purpose, service, context: producerContext({}),
      async materialize() { throw new Error('Request auth must keep credentials at the host'); } });
    const primary = Object.assign(new Error('credential write failed'), { code: 'EIO' });
    const cleanup = Object.assign(new Error('cleanup failed: Bearer sk-fixture-cleanup-secret'), { code: 'EBUSY' });
    const warn = vi.fn();
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const syncFs = await vi.importActual<typeof import('node:fs')>('node:fs');
    let directory: string | undefined;
    vi.mocked(mkdir).mockImplementation((path, options) => {
      if (typeof path === 'string' && path.endsWith(join('happier-v2-plugins', 'happier-request-auth-openai'))) {
        directory = dirname(dirname(dirname(path)));
        if (scenario === 'write_failure' || scenario === 'no_diagnostic_sink') throw primary;
      }
      return fs.mkdir(path, options);
    });
    vi.mocked(rmSync).mockImplementation((path, options) => {
      if (path === directory) throw cleanup;
      return syncFs.rmSync(path, options);
    });
    try {
      const context = { ...f.context, services: { ...f.context.services,
        ...(scenario === 'no_diagnostic_sink' ? {} : { logger: { warn } }) } };
      const base = request('openai', 'gpt-4.1-mini');
      const launch = { ...base, launchEnvironment: { values: { ...base.launchEnvironment.values,
        [OPEN_CODE_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(tmpdir(), 'synthetic-request-auth-capability'),
      } } };
      if (scenario === 'session_open_failure' || scenario === 'run_open_failure') {
        const signal = new AbortController().signal;
        // The native ACP process is the external boundary; launch preparation stays real.
        const native = { ...context, services: { ...context.services, settings: unsetAccountSettings }, signal, protocols: { acp: {
          open: async () => { throw primary; }, openExecutionRunConversationV1: async () => { throw primary; },
        } } };
        const runtime = createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
          agent: { id: 'opencode' }, signal });
        const configuration = { ...launch, launchEnvironment: { values: {
          ...launch.launchEnvironment.values, HAPPIER_OPENCODE_BACKEND_MODE: 'acp',
        } } };
        const opened = scenario === 'session_open_failure'
          ? runtime.sessions!.open({ ...configuration, kind: 'create', cwd: tmpdir(), sessionId: 'cleanup-failure' }, native as unknown as AgentRuntimeContext)
          : (runtime.sessions?.open as AgentConversationOpener)({ ...configuration, kind: 'create', cwd: tmpdir(),
            runId: 'cleanup-failure', profile: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, input: { text: 'Work.' } },
          { ...native, scope: { kind: 'execution_run', executionRunId: 'cleanup-failure' },
            executionRun: { id: 'cleanup-failure', services: {} } } as unknown as AgentExecutionRunRuntimeContextV1);
        await expect(opened).rejects.toBe(primary);
      } else {
        const preparation = prepareOpenCodeQualifiedConnectedAccounts(launch, context);
        if (scenario === 'cleanup_only') {
          const prepared = await preparation;
          await expect(prepared.dispose()).rejects.toBe(cleanup);
        } else {
          await expect(preparation).rejects.toBe(primary);
        }
      }
      expect(warn).toHaveBeenCalledTimes(scenario === 'no_diagnostic_sink' || scenario === 'cleanup_only' ? 0 : 1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('sk-fixture-cleanup-secret');
    } finally {
      vi.mocked(mkdir).mockImplementation(fs.mkdir);
      vi.mocked(rmSync).mockImplementation(syncFs.rmSync);
      if (directory) {
        const { removeHappierTempDir } = await import('@happier-dev/cli-common/tempDirs');
        removeHappierTempDir(directory);
      }
    }
  });
  it.each(['muse-spark-1.3-contributor', 'muse-spark-1.2-contributor'])('launches %s through the managed Provider config without raw Muse auth', async model => {
    const provider = 'happier_managed_muse';
    const config = { enabled_providers: [provider], model: `${provider}/${model}`,
      provider: { [provider]: { npm: '@ai-sdk/openai', options: { baseURL: 'http://127.0.0.1:8317/v1',
        apiKey: '{env:HAPPIER_OPENCODE_PROVIDER_API_KEY}' }, models: { [model]: { name: model } } } } };
    const f = launchFixture({ purpose: 'meta-inference',
      service: { pluginId: 'happier.agent.muse', localId: 'muse-account' },
      materialize: museAccountRuntimeDefinition.materialize,
      context: producerContext({ credentialMode: 'native', inferenceKey: 'fake-raw-muse', accountToken: 'fake-identity' }) });
    const boundary = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49213', managedServerRequest: async input => {
      const path = input.pathAndQuery.split('?')[0]!;
      if (path === '/event') return { ok: true, status: 200, headers: { 'content-type': 'text/event-stream' },
        body: new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"server.connected","properties":{}}\n\n'));
          input.signal?.addEventListener('abort', () => controller.close(), { once: true });
        } }) };
      const body = path === '/session' || path === '/session/oc-managed-muse' ? { id: 'oc-managed-muse' }
        : path === '/agent' ? [{ name: 'build', mode: 'primary' }]
          : path === '/provider' ? { all: [{ id: provider, models: { [model]: { id: model } } }], connected: [provider] }
            : path.endsWith('/message') ? [] : {};
      return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(body)).body };
    } });
    const signal = new AbortController().signal;
    const context = { signal, session: { id: 'managed-muse' }, services: {
      ...f.context.services, settings: unsetAccountSettings, exec: boundary.exec, logger: boundary.logger, managedServices: boundary.managedServices,
      storage: boundary.storage, interactions: { askQuestions: boundary.ui.askQuestions,
        requestApproval: boundary.sessions.current.permissions.requestDecision },
    } } as unknown as AgentRuntimeContext;
    const runtime = createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' }, signal });
    const session = await runtime.sessions!.open({ kind: 'create', sessionId: 'managed-muse', cwd: '/repo',
      providerBinding: { connectionId: ProviderConnectionIdSchema.parse('pc_managed_muse'), adapterBindingKey: provider,
        model: { id: model, name: model }, materialization: { v: 1, kind: 'spawnEnv' } },
      launchEnvironment: { values: { HAPPIER_OPENCODE_PROVIDER_API_KEY: 'fake-route-secret', OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }, unset: ['META_API_KEY'] },
      runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: { backendMode: 'server' } },
    }, context);
    try {
      const spec = vi.mocked(boundary.managedServices.supervise).mock.calls[0]![0];
      if (spec.mode.kind !== 'spawn') throw new Error('Expected managed native launch');
      const env = spec.mode.launch.env!;
      expect(env.HAPPIER_OPENCODE_PROVIDER_API_KEY).toBe('fake-route-secret');
      expect(env).not.toHaveProperty('META_API_KEY');
      expect(env).not.toHaveProperty('OPENCODE_AUTH_CONTENT');
      expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!).provider[provider].options).toEqual(config.provider[provider].options);
      expect(f.acquisitions()).toBe(0);
    } finally { await session.dispose(); }
  });
  it.each([...cases, kimiChina, { ...cases[2], provider: 'google-vertex',
    context: producerContext({ serviceAccountJson }, 'service-account'), serviceAccountJson }])(
    'passes the selected $purpose credential through the real Session entry to managed launch', async row => {
    const f = launchFixture(row);
    const observations: Array<() => void> = [];
    const watch = f.context.services.connectedAccounts.watch;
    const connectedAccounts: typeof f.context.services.connectedAccounts = {
      ...f.context.services.connectedAccounts,
      watch(purpose, listener) {
        observations.push(() => { void listener({ kind: 'resync', authorityChanged: true }); });
        return watch(purpose, listener);
      },
    };
    const boundary = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49213',
      managedServerRequest: async input => {
        const path = input.pathAndQuery.split('?')[0]!;
        if (path === '/session' && row.purpose === 'xai-api-key') {
          for (const observe of observations) observe();
        }
        if (path === '/event') return { ok: true, status: 200, headers: { 'content-type': 'text/event-stream' },
          body: new ReadableStream<Uint8Array>({ start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"type":"server.connected","properties":{}}\n\n'));
            input.signal?.addEventListener('abort', () => controller.close(), { once: true });
          } }) };
        // OpenCode 1.19.0 filters /provider by enabled_providers after auth loading.
        // nl1's global filter was [ollama]; a selected-account launch must enable its native provider.
        const spec = vi.mocked(boundary.managedServices.supervise).mock.calls[0]?.[0];
        const config = spec?.mode.kind === 'spawn'
          ? JSON.parse(spec.mode.launch.env?.OPENCODE_CONFIG_CONTENT ?? '{}') : {};
        const selectedProviderEnabled = Array.isArray(config.enabled_providers) && config.enabled_providers.includes(row.provider);
        const body = path === '/session' || path === '/session/oc-native-account' ? { id: 'oc-native-account' }
          : path === '/agent' ? [{ name: 'build', mode: 'primary' }]
            : path === '/provider' ? (!selectedProviderEnabled ? { all: [{ id: 'ollama', models: {} }], connected: ['ollama'] } : { all: [{ id: row.provider,
              models: { [row.model]: { id: row.model } },
              options: { apiKey: 'fake-private-provider-key' } }], connected: [row.provider] })
            : path.endsWith('/message') ? [] : {};
        return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: new Response(JSON.stringify(body)).body };
      } });
    const signal = new AbortController().signal;
    // The fake host supplies OS/service transports; every plugin owner stays real.
    const context = { signal, session: { id: 'native-account' }, services: {
      ...f.context.services, settings: unsetAccountSettings, connectedAccounts, exec: boundary.exec, logger: boundary.logger, managedServices: boundary.managedServices,
      storage: boundary.storage, interactions: { askQuestions: boundary.ui.askQuestions,
        requestApproval: boundary.sessions.current.permissions.requestDecision },
    } } as unknown as AgentRuntimeContext;
    const runtime = createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' }, agent: { id: 'opencode' }, signal });
    const root = 'serviceAccountJson' in row ? await mkdtemp(join(tmpdir(), 'opencode-native-host-adc-')) : null;
    const adcFile = root ? join(root, 'owned-by-host') : null;
    let session: Awaited<ReturnType<NonNullable<typeof runtime.sessions>['open']>> | undefined;
    try {
      const base = request(row.provider, row.model);
      const providerApiKeyEnv = row.purpose === 'openai-api-key' ? 'OPENAI_API_KEY'
        : row.purpose === 'anthropic-api-key' ? 'ANTHROPIC_API_KEY' : null;
      const usesApiKey = row.provider !== 'github-copilot' && !('serviceAccountJson' in row);
      const baseURL = 'http://127.0.0.1:49152/v1';
      if (adcFile && 'serviceAccountJson' in row) await writeFile(adcFile, row.serviceAccountJson, { mode: 0o600 });
      const launch = { ...base, launchEnvironment: { values: {
        ...base.launchEnvironment.values, ...(adcFile ? { GOOGLE_APPLICATION_CREDENTIALS: adcFile } : {}),
        ANTHROPIC_BASE_URL: 'https://exported-gateway.invalid', OPENAI_BASE_URL: 'https://exported-gateway.invalid',
        ...(providerApiKeyEnv ? { [providerApiKeyEnv]: 'fake-ambient' } : {}),
        ...(usesApiKey ? {
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            enabled_providers: ['ollama'],
            provider: { [row.provider]: { options: { baseURL } } },
            providers: { [row.provider]: { settings: { apiKey: 'fake-ambient' } } },
          }),
        } : {}),
      } } };
      session = await runtime.sessions!.open({ ...launch, kind: 'create', sessionId: 'native-account', cwd: '/repo',
        runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: { backendMode: 'server' } } }, context);
      const spec = vi.mocked(boundary.managedServices.supervise).mock.calls[0]![0];
      if (spec.mode.kind !== 'spawn') throw new Error('Expected managed native launch');
      const env = spec.mode.launch.env!;
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
      expect(config.enabled_providers).toContain(row.provider);
      if (providerApiKeyEnv) expect(env[providerApiKeyEnv]).toBe('');
      if (usesApiKey) {
        // V1 reads options. V2 also reads settings, which take precedence.
        const options = config.provider[row.provider]?.options;
        expect(options?.baseURL).toBe('baseURL' in row ? row.baseURL : baseURL);
        const envReference = /^\{env:([^}]+)\}$/u.exec(options?.apiKey);
        expect(envReference).not.toBeNull();
        expect(env[envReference![1]!]).toBe(row.key);
        expect(config.providers[row.provider].settings.apiKey).toBe(options.apiKey);
        expect(env.OPENCODE_CONFIG_CONTENT).not.toContain(row.key);
      } else {
        expect(config.provider?.[row.provider]?.options?.apiKey).toBeUndefined();
        expect(config.providers?.[row.provider]?.settings?.apiKey).toBeUndefined();
      }
      // OpenCode would send the picked key to an exported address.
      expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL');
      expect(env).not.toHaveProperty('OPENAI_BASE_URL');
      const auth = JSON.parse(env.OPENCODE_AUTH_CONTENT!);
      if ('serviceAccountJson' in row) {
        expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBe(adcFile);
        expect(await readFile(adcFile!, 'utf8')).toBe(row.serviceAccountJson);
        expect(env.GOOGLE_CLOUD_PROJECT).toBe('fake-project');
        expect(env.GOOGLE_CLOUD_LOCATION).toBe('global');
        expect(auth).toEqual({});
      } else {
        expect(auth[row.provider]).toEqual(row.provider === 'github-copilot'
          ? { type: 'oauth', refresh: row.key, access: '', expires: 0 } : { type: 'api', key: row.key });
      }
      expect(JSON.stringify(env)).not.toContain('fake-ambient');
      expect(f.acquisitions()).toBe(1);
      await session.dispose();
      session = undefined;
      if (adcFile && 'serviceAccountJson' in row) expect(await readFile(adcFile, 'utf8')).toBe(row.serviceAccountJson);
    } finally {
      await session?.dispose();
      if (root) await rm(root, { force: true, recursive: true });
    }
  });
  it.each([
    { account: cases[1], modelId: null },
    { account: cases[1], modelId: 'openai/gpt-5' },
    { account: cases[4], modelId: 'gpt-4.1-mini' },
  ])('requires a qualified selected-account model before acquiring secrets ($modelId)', async ({ account, modelId }) => {
    const f = launchFixture(account);
    const launch = request('openai', 'gpt-5');
    await expect(prepareOpenCodeQualifiedConnectedAccounts({ ...launch, configuration: {
      ...launch.configuration, model: { value: modelId, updatedAtMs: 1 },
    } }, f.context)).rejects.toMatchObject({
      code: 'agent_startup_model_reconciliation_failed',
      details: { failureCause: { code: 'opencode_connected_account_model_required', failureReason: 'model_selection_required' } },
    });
    expect(f.acquisitions()).toBe(0);
  });
  it.each([...cases, kimiChina])('delivers $purpose from the real producer without ambient credentials or unselected acquisition', async row => {
    const f = launchFixture(row);
    const prepared = await prepareOpenCodeQualifiedConnectedAccounts(request(row.provider, row.model), f.context);
    try {
      const env = prepared.request.launchEnvironment!.values;
      const auth = JSON.parse(env.OPENCODE_AUTH_CONTENT!);
      expect(auth[row.provider]).toEqual(row.provider === 'github-copilot'
        ? { type: 'oauth', refresh: row.key, access: '', expires: 0 }
        : { type: 'api', key: row.key });
      expect(JSON.stringify(env)).not.toContain('fake-ambient');
      expect(f.acquisitions()).toBe(1);
      if ('baseURL' in row) {
        const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
        expect(config.providers[row.provider].settings.baseURL).toBe(row.baseURL);
        expect(config.provider[row.provider].options.baseURL).toBe(row.baseURL);
      }
    } finally { await prepared.dispose(); }
  });
  it.each([
    { ...cases[0], context: producerContext({ accessToken: 'fake-oauth-secret', credentialKind: 'oauth', apiKind: 'code' }) },
    { ...cases[0], context: producerContext({ accessToken: 'fake-platform-secret', credentialKind: 'token', apiKind: 'platform' }) },
    { ...cases[1], context: producerContext({ xaiCredential: JSON.stringify({ mode: 'subscription', accessToken: 'fake-subscription-secret' }) }) },
    { ...cases[3], context: producerContext({ token: 'ghp_fake_classic_secret' }) },
  ])('rejects unsupported credential modes for $purpose without falling back to ambient auth', async row => {
    const f = launchFixture(row);
    await expect(prepareOpenCodeQualifiedConnectedAccounts(request(row.provider, row.model), f.context)).rejects.toThrow();
    expect(f.acquisitions()).toBe(1);
  });
  it('uses the host-owned ADC path with project and location', async () => {
    const json = JSON.stringify({ type: 'service_account', client_id: '123', client_email: 'fake@example.iam.gserviceaccount.com',
      project_id: 'fake-project', private_key: 'fake-private-key' });
    const f = launchFixture({ purpose: 'gemini', service: cases[2].service, materialize: geminiConnectedAccountRuntime.materialize,
      context: producerContext({ serviceAccountJson: json }, 'service-account') });
    const root = await mkdtemp(join(tmpdir(), 'opencode-host-adc-'));
    try {
      const file = join(root, 'owned-by-host');
      await writeFile(file, json, { mode: 0o600 });
      const open = request('google-vertex', 'gemini-2.5-pro');
      const prepared = await prepareOpenCodeQualifiedConnectedAccounts({ ...open, launchEnvironment: {
        ...open.launchEnvironment, values: { ...open.launchEnvironment.values, GOOGLE_APPLICATION_CREDENTIALS: file },
      } }, f.context);
      try {
        const env = prepared.request.launchEnvironment!.values;
        expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBe(file);
        expect(env.GOOGLE_CLOUD_PROJECT).toBe('fake-project');
        expect(env.GOOGLE_CLOUD_LOCATION).toBe('global');
        expect(JSON.stringify(env)).not.toContain('fake-ambient');
        expect(JSON.parse(env.OPENCODE_AUTH_CONTENT!)).toEqual({});
        expect(f.acquisitions()).toBe(1);
      } finally { await prepared.dispose(); }
      expect(await readFile(file, 'utf8')).toBe(json);
    } finally { await rm(root, { force: true, recursive: true }); }
  });
  it('refuses a Vertex model with an API key instead of treating it as ADC', async () => {
    const f = launchFixture(cases[2]);
    await expect(prepareOpenCodeQualifiedConnectedAccounts(request('google-vertex', 'gemini-2.5-pro'), f.context)).rejects.toMatchObject({
      code: 'agent_startup_model_reconciliation_failed',
      details: { failureCause: { failureReason: 'model_selection_required' } },
    });
    expect(f.acquisitions()).toBe(1);
  });
});
