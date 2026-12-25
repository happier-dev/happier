import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type {
  AgentAcpRuntimeOptions,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentProviderBindingAdapter,
  AgentProviderBindingMaterializeInput,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import {
  AgentProviderBindingMaterializationV1Schema,
  resolveProviderBindingCompatibilityWithFingerprintV1,
  selectProviderRuntimeCredentialTransportV1,
} from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

async function registeredAgent() {
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  const agent = activation.registration('agents', 'kilo');
  if (!agent?.providerBinding) throw new Error('Kilo must register its Provider binding adapter');
  return { activation, agent, adapter: agent.providerBinding };
}

function materializeInput(adapter: AgentProviderBindingAdapter, protocol: 'openai-chat' | 'openai-responses' | 'anthropic' = 'openai-chat'): AgentProviderBindingMaterializeInput {
  const transport = {
    id: 'runtime-key', protocols: [protocol], uses: ['runtime'],
    destination: { kind: 'httpHeader', name: protocol === 'anthropic' ? 'x-api-key' : 'Authorization',
      format: protocol === 'anthropic' ? 'raw' : 'bearer' },
  } as const;
  return {
    v: 1,
    prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent:happier.agent.kilo/kilo', connectionId: 'pc_custom' }),
    binding: {
      v: 1, agentTargetKey: 'agent:happier.agent.kilo/kilo',
      selection: { connectionId: 'pc_custom', model: { id: 'vendor/model', name: 'Custom model' } },
      contributionKey: null,
      endpoint: { endpointTemplateId: 'custom', normalizedUrl: 'https://provider.example/v1', protocol,
        publicHeaders: { 'X-App-Title': 'Happier' } },
      runtimeCredentialTransport: transport, compatibilityFingerprint: 'pcf1:kilo-fixture',
    },
    credential: { kind: 'apiKey', transport, value: 'selected-secret' },
  };
}

describe('registered Kilo Provider binding', () => {
  it('selects only the admitted origin and key when the user environment names another origin and key', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const base = materializeInput(adapter);
      const admittedUrl = 'http://127.0.0.1:18701/v1';
      const result = await adapter.materialize({ ...base, binding: { ...base.binding,
        endpoint: { ...base.binding.endpoint, normalizedUrl: admittedUrl, publicHeaders: {} } } });
      if (result.kind !== 'spawnEnv') throw new Error('Expected Kilo environment materialization');
      // The user's ambient environment carries competing keys, a saved auth store and a user config.
      const launch: Record<string, string> = { OPENAI_API_KEY: 'user-dummy-key', ANTHROPIC_API_KEY: 'user-dummy-key',
        CLAUDE_CODE_OAUTH_TOKEN: 'user-dummy-key', KILO_AUTH_CONTENT: JSON.stringify({ user: { key: 'user-dummy-key' } }),
        KILO_CONFIG_CONTENT: JSON.stringify({ provider: { user: { options: { baseURL: 'http://127.0.0.1:18702/v1' } } }, model: 'user/x' }) };
      for (const row of result.env) {
        if (row.value === null) delete launch[row.name]; else launch[row.name] = row.value;
      }
      const key = base.prepared.adapterBindingKey!;
      // Inline config is the highest user-reachable layer; it enables and selects only the admitted route.
      const config = JSON.parse(launch.KILO_CONFIG_CONTENT!) as { enabled_providers: string[]; model: string;
        provider: Record<string, { options: { baseURL: string; apiKey: string } }> };
      expect(config.enabled_providers).toEqual([key]);
      expect(config.model).toBe(`${key}/vendor/model`);
      expect(Object.keys(config.provider)).toEqual([key]);
      expect(config.provider[key]!.options).toMatchObject({ baseURL: admittedUrl, apiKey: '{env:HAPPIER_KILO_PROVIDER_API_KEY}' });
      expect(launch.HAPPIER_KILO_PROVIDER_API_KEY).toBe('selected-secret');
      expect(launch.KILO_AUTH_CONTENT).toBe('{}');
      expect(JSON.stringify(launch)).not.toMatch(/user-dummy-key|18702/u);
    } finally { await activation.dispose(); }
  });

  it.each([
    ['https://api.anthropic.com/', 'https://api.anthropic.com/v1'],
    ['https://provider.example/api', 'https://provider.example/api/v1'],
    ['https://provider.example/api/v1', 'https://provider.example/api/v1'],
  ])('names the /v1 its Anthropic client does not add for %s', async (normalizedUrl, baseURL) => {
    const { activation, adapter } = await registeredAgent();
    try {
      const base = materializeInput(adapter, 'anthropic');
      const result = await adapter.materialize({ ...base, binding: { ...base.binding, endpoint: { ...base.binding.endpoint, normalizedUrl } } });
      const config = JSON.parse(result.env.find(row => row.name === 'KILO_CONFIG_CONTENT')!.value!);
      expect(config.provider[base.prepared.adapterBindingKey!].options.baseURL).toBe(baseURL);
    } finally { await activation.dispose(); }
  });

  it.each([
    ['openai-chat', '@ai-sdk/openai-compatible'],
    ['openai-responses', '@ai-sdk/openai'],
    ['anthropic', '@ai-sdk/anthropic'],
  ] as const)('launches %s with session-only config and a separate credential', async (protocol, npm) => {
    const { activation, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter, protocol);
      const result = await adapter.materialize(input);
      expect(AgentProviderBindingMaterializationV1Schema.parse(result)).toEqual(result);
      expect(result.kind).toBe('spawnEnv');
      const env = Object.fromEntries(result.env.map(entry => [entry.name, entry.value]));
      const configText = env.KILO_CONFIG_CONTENT!;
      expect(configText).not.toContain('selected-secret');
      expect(env.HAPPIER_KILO_PROVIDER_API_KEY).toBe('selected-secret');
      const key = input.prepared.adapterBindingKey!;
      expect(JSON.parse(configText)).toEqual({
        enabled_providers: [key], model: `${key}/vendor/model`,
        provider: { [key]: { npm, name: 'Happier provider',
          options: { baseURL: 'https://provider.example/v1', apiKey: '{env:HAPPIER_KILO_PROVIDER_API_KEY}', headers: { 'X-App-Title': 'Happier' } },
          models: { 'vendor/model': { name: 'Custom model' } } } },
      });
      const requirements = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
      expect(requirements).toMatchObject({ materialization: 'spawnEnv', applyPolicy: 'restart_session' });
      expect(result.env.map(entry => entry.name).sort()).toEqual([...requirements.authIsolation.ownedEnvKeys].sort());
      expect(env.KILO_AUTH_CONTENT).toBe('{}');
      expect(Object.entries(env).filter(([name]) => !['KILO_CONFIG_CONTENT', 'KILO_AUTH_CONTENT', 'HAPPIER_KILO_PROVIDER_API_KEY'].includes(name))
        .every(([, value]) => value === null)).toBe(true);
    } finally { await activation.dispose(); }
  });

  it('uses the admitted companion bearer as the Responses SDK key', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter, 'openai-responses');
      if (input.credential.kind !== 'apiKey') throw new Error('Expected the Responses credential fixture');
      const transport = {
        ...input.credential.transport,
        destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' },
        additionalCredentials: [{
          slotId: 'nativeKey',
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
        }],
      } as const;
      const admitted = selectProviderRuntimeCredentialTransportV1({
        agent: PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!,
        protocol: 'openai-responses',
        transports: [transport],
      });
      expect(admitted).toEqual(transport);
      if (!admitted) throw new Error('Expected the core to admit the companion bearer key');
      const result = await adapter.materialize({ ...input,
        binding: { ...input.binding, runtimeCredentialTransport: admitted },
        credential: { kind: 'apiKey', transport: admitted, value: 'gateway-token', additionalCredentials: [{ slotId: 'nativeKey', value: 'upstream-token' }] },
      });
      if (result.kind !== 'spawnEnv') throw new Error('Expected Kilo environment materialization');
      const env = Object.fromEntries(result.env.map(entry => [entry.name, entry.value]));
      const options = JSON.parse(env.KILO_CONFIG_CONTENT!).provider[input.prepared.adapterBindingKey!].options;
      expect(options).toEqual({
        baseURL: 'https://provider.example/v1',
        apiKey: '{env:HAPPIER_KILO_PROVIDER_ANTHROPIC_API_KEY}',
        headers: { 'X-App-Title': 'Happier', 'cf-aig-authorization': 'Bearer {env:HAPPIER_KILO_PROVIDER_API_KEY}' },
      });
      expect(env.HAPPIER_KILO_PROVIDER_API_KEY).toBe('gateway-token');
      expect(env.HAPPIER_KILO_PROVIDER_ANTHROPIC_API_KEY).toBe('upstream-token');
      expect(env.OPENAI_API_KEY).toBeNull();

      expect(selectProviderRuntimeCredentialTransportV1({
        agent: PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!,
        protocol: 'openai-responses',
        transports: [{
          ...transport,
          additionalCredentials: [...transport.additionalCredentials, {
            slotId: 'tenantKey',
            destination: { kind: 'httpHeader', name: 'x-tenant-key', format: 'raw' },
          }],
        }],
      })).toBeNull();
    } finally { await activation.dispose(); }
  });

  it.each(['primary', 'companion'] as const)('refuses a %s credential changed by native JSON substitution', async (slot) => {
    const { activation, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter, 'openai-chat');
      if (input.credential.kind !== 'apiKey') throw new Error('Expected the Chat credential fixture');
      const transport = {
        ...input.credential.transport,
        additionalCredentials: [{
          slotId: 'nativeKey',
          destination: { kind: 'httpHeader', name: 'x-upstream-key', format: 'raw' },
        }],
      } as const;
      const nonLiteral = String.raw`credential\tending`;
      await expect(async () => adapter.materialize({
        ...input,
        binding: { ...input.binding, runtimeCredentialTransport: transport },
        credential: {
          kind: 'apiKey',
          transport,
          value: slot === 'primary' ? nonLiteral : 'primary-token',
          additionalCredentials: [{ slotId: 'nativeKey', value: slot === 'companion' ? nonLiteral : 'companion-token' }],
        },
      })).rejects.toThrow(/credential cannot be passed literally through native config/u);
    } finally { await activation.dispose(); }
  });

  it('requires native Anthropic authentication and uses the independent upstream key', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter, 'anthropic');
      if (input.credential.kind !== 'apiKey') throw new Error('Expected the Anthropic credential fixture');
      const gatewayOnly = {
        ...input.credential.transport,
        id: 'cloudflare-anthropic-gateway',
        destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' },
      } as const;
      const agent = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
      expect(selectProviderRuntimeCredentialTransportV1({ agent, protocol: 'anthropic', transports: [gatewayOnly] })).toBeNull();
      const transport = {
        ...gatewayOnly,
        additionalCredentials: [{
          slotId: 'anthropicApiKey',
          destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
        }],
      } as const;
      expect(selectProviderRuntimeCredentialTransportV1({ agent, protocol: 'anthropic', transports: [transport] })).toEqual(transport);
      const result = await adapter.materialize({ ...input,
        binding: { ...input.binding, runtimeCredentialTransport: transport },
        credential: { kind: 'apiKey', transport, value: 'gateway-token', additionalCredentials: [{ slotId: 'anthropicApiKey', value: 'upstream-key' }] },
      });
      const env = Object.fromEntries(result.env.map(entry => [entry.name, entry.value]));
      const options = JSON.parse(env.KILO_CONFIG_CONTENT!).provider[input.prepared.adapterBindingKey!].options;
      expect(options).toEqual({
        baseURL: 'https://provider.example/v1',
        apiKey: '{env:HAPPIER_KILO_PROVIDER_ANTHROPIC_API_KEY}',
        headers: { 'X-App-Title': 'Happier', 'cf-aig-authorization': 'Bearer {env:HAPPIER_KILO_PROVIDER_API_KEY}' },
      });
      expect(env.HAPPIER_KILO_PROVIDER_API_KEY).toBe('gateway-token');
      expect(env.HAPPIER_KILO_PROVIDER_ANTHROPIC_API_KEY).toBe('upstream-key');
    } finally { await activation.dispose(); }
  });

  it('passes a standard Anthropic bearer through the native authToken option', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter, 'anthropic');
      if (input.credential.kind !== 'apiKey') throw new Error('Expected the Anthropic credential fixture');
      const transport = { ...input.credential.transport,
        destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } } as const;
      const agent = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
      expect(selectProviderRuntimeCredentialTransportV1({ agent, protocol: 'anthropic', transports: [transport] })).toEqual(transport);
      const result = await adapter.materialize({ ...input,
        binding: { ...input.binding, runtimeCredentialTransport: transport },
        credential: { kind: 'apiKey', transport, value: 'anthropic-gateway-key' },
      });
      const env = Object.fromEntries(result.env.map(entry => [entry.name, entry.value]));
      const options = JSON.parse(env.KILO_CONFIG_CONTENT!).provider[input.prepared.adapterBindingKey!].options;
      expect(options).toEqual({
        baseURL: 'https://provider.example/v1',
        authToken: '{env:HAPPIER_KILO_PROVIDER_API_KEY}',
        headers: { 'X-App-Title': 'Happier' },
      });
    } finally { await activation.dispose(); }
  });

  it('preserves credential-free local Chat and refuses incompatible protocols/auth with typed reasons', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter);
      const result = await adapter.materialize({ ...input, credential: { kind: 'none' },
        binding: { ...input.binding, runtimeCredentialTransport: null } });
      const env = Object.fromEntries(result.env.map(entry => [entry.name, entry.value]));
      expect(env.HAPPIER_KILO_PROVIDER_API_KEY).toBeNull();
      expect(env.KILO_CONFIG_CONTENT).not.toContain('apiKey');
      const agent = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
      const compatibility = (protocol: 'openai-chat' | 'openai-responses' | 'gemini-generate-content') => resolveProviderBindingCompatibilityWithFingerprintV1({
        agentTargetKey: input.binding.agentTargetKey, adapterVersion: adapter.adapterVersion, agent,
        endpoints: [{ id: protocol, protocol, baseUrl: 'http://127.0.0.1:1234/v1',
          capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        credential: undefined, model: { id: 'local', name: 'Local' },
      }).result;
      expect(compatibility('openai-chat')).toMatchObject({ selectedProtocol: 'openai-chat' });
      expect(compatibility('openai-responses')).toMatchObject({ status: 'incompatible', reasons: ['no_auth_unsupported'] });
      expect(compatibility('gemini-generate-content')).toMatchObject({ status: 'incompatible', reasons: ['no_compatible_protocol'] });
      const wrongTransport = { ...input.credential, transport: { id: 'probe-only', protocols: ['openai-chat'], uses: ['probe'],
        destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' } } } as const;
      expect(resolveProviderBindingCompatibilityWithFingerprintV1({
        agentTargetKey: input.binding.agentTargetKey, adapterVersion: adapter.adapterVersion, agent,
        endpoints: [{ id: 'chat', protocol: 'openai-chat', baseUrl: input.binding.endpoint.normalizedUrl,
          capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
        credential: { slotId: 'apiKey', kind: 'apiKey', required: true, transports: [wrongTransport.transport] }, model: input.binding.selection.model,
      }).result).toMatchObject({ status: 'incompatible', reasons: ['credential_transport_unavailable'] });
      const responses = materializeInput(adapter, 'openai-responses');
      await expect(Promise.resolve().then(() => adapter.materialize({ ...responses, credential: { kind: 'none' },
        binding: { ...responses.binding, runtimeCredentialTransport: null } }))).rejects.toThrow(/without a credential/u);
    } finally { await activation.dispose(); }
  });

  it.each(['create', 'resume'] as const)('opens a bound %s through registered ACP startup with the qualified model', async kind => {
    const { activation, agent, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter);
      const materialized = await adapter.materialize(input);
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const session = { send: vi.fn(async () => ({ status: 'admitted' as const })),
        cancel: vi.fn(async ({ turnId }: { turnId: string }) => ({ status: 'requested' as const, turnId })),
        watch: () => ({ dispose() {} }), dispose() {} } satisfies AgentSessionRuntime;
      const open = vi.fn(async (_request: AgentSessionOpenRequest, _options: AgentAcpRuntimeOptions) => session);
      const request: AgentSessionOpenRequest = {
        ...(kind === 'create' ? { kind } : { kind, providerSessionId: 'native-session' }),
        sessionId: 'session-kilo', cwd: '/workspace',
        launchEnvironment: { values: Object.fromEntries(materialized.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])),
          unset: materialized.env.filter(entry => entry.value === null).map(entry => entry.name) },
        providerBinding: { connectionId: 'pc_custom', upstream: { protocol: 'openai-chat', normalizedUrl: input.binding.endpoint.normalizedUrl, credential: 'apiKey' },
          model: input.binding.selection.model, materialization: { v: 1, kind: 'spawnEnv' } },
        configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: 'vendor/model', updatedAtMs: 2 },
          permissionIntent: { value: 'read-only', updatedAtMs: 3 }, options: {} },
      };
      await runtime.sessions.open(request, { protocols: { acp: { open } } } as AgentSessionRuntimeContext);
      expect(open.mock.calls[0]![0].configuration?.model).toEqual(request.configuration?.model);
      const controls = open.mock.calls[0]![1].definition?.models;
      const nativeId = `${input.prepared.adapterBindingKey}/vendor/model`;
      expect(controls?.resolveModelUpdate?.({ modelId: 'vendor/model', modelState: null })).toEqual({ modelId: nativeId });
      expect(controls?.projectModelState?.({ normalizedModelState: { currentModelId: nativeId,
        availableModels: [{ id: nativeId, name: `Happier provider/${input.binding.selection.model.name}` }] } })).toEqual({ currentModelId: 'vendor/model',
          // Kilo puts the source's configured name before the model's; the launch chose the model's own.
          availableModels: [{ id: 'vendor/model', name: input.binding.selection.model.name }] });
      expect(() => controls?.resolveModelUpdate?.({ modelId: 'another-model', modelState: null })).toThrow(/does not match/u);
      const transport = open.mock.calls[0]![1].transport;
      expect(transport).toMatchObject({ kind: 'stdio', args: ['acp'], env: { KILO_PERMISSION: expect.any(String) } });
      if (transport.kind !== 'stdio') throw new Error('Expected native stdio');
      // The Provider's config stays whole; the rules of this launch join it, because this variable wins over the transport's.
      const { KILO_CONFIG_CONTENT: opened, ...values } = open.mock.calls[0]![0].launchEnvironment!.values;
      const { KILO_CONFIG_CONTENT: provided, ...rest } = request.launchEnvironment!.values;
      expect(values).toEqual(rest);
      expect(JSON.parse(opened!)).toEqual({ ...JSON.parse(provided!), experimental: { continue_loop_on_deny: true },
        agent: { code: { permission: JSON.parse(transport.env!.KILO_PERMISSION!) } } });
      expect(transport.env).not.toHaveProperty('KILO_CONFIG_CONTENT');
      expect(open.mock.calls[0]![1].hostPolicyEnvKeys).toBeUndefined();
    } finally { await activation.dispose(); }
  });

  it('refuses native substitutions in Provider catalog/config data before the child can read secrets or files', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter);
      await expect(Promise.resolve().then(() => adapter.materialize({ ...input, binding: { ...input.binding,
        selection: { ...input.binding.selection, model: { id: 'vendor/model', name: '{env:HAPPIER_KILO_PROVIDER_API_KEY}' } },
      } }))).rejects.toThrow(/substitution/u);
      await expect(Promise.resolve().then(() => adapter.materialize({ ...input, binding: { ...input.binding,
        endpoint: { ...input.binding.endpoint, publicHeaders: { 'X-Model': '{file:/private/config}' } },
      } }))).rejects.toThrow(/substitution/u);
    } finally { await activation.dispose(); }
  });

  it('applies bound native models in detached Runs', async () => {
    const { activation, agent, adapter } = await registeredAgent();
    try {
      const input = materializeInput(adapter);
      const materialized = await adapter.materialize(input);
      const runtime = await agent.factory!({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version }, agent: { id: 'kilo' }, signal: new AbortController().signal });
      const conversation = {
        send: async () => ({ status: 'admitted' as const }),
        cancel: async () => ({ status: 'requested' as const }),
        watch: () => ({ dispose() {} }), dispose() {},
      } satisfies AgentExecutionRunConversationRuntimeV1;
      const openRun = vi.fn(async (_request: AgentExecutionRunOpenRequest, _options: AgentAcpRuntimeOptions) => conversation);
      const request: AgentExecutionRunOpenRequest = {
        kind: 'create', runId: 'kilo-run', cwd: '/workspace', profile: { pluginId: PLUGIN_MANIFEST.id, localId: 'default' }, input: { text: 'Run' },
        launchEnvironment: { values: Object.fromEntries(materialized.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])),
          unset: materialized.env.filter(entry => entry.value === null).map(entry => entry.name) },
        providerBinding: { connectionId: 'pc_custom', upstream: { protocol: 'openai-chat', normalizedUrl: input.binding.endpoint.normalizedUrl, credential: 'apiKey' },
          model: input.binding.selection.model, materialization: { v: 1, kind: 'spawnEnv' } },
        configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: 'vendor/model', updatedAtMs: 2 },
          permissionIntent: { value: 'read-only', updatedAtMs: 3 }, options: {} },
      };
      const context = { protocols: { acp: { openExecutionRunConversationV1: openRun } } } as unknown as AgentExecutionRunRuntimeContextV1;
      await (runtime.sessions?.open as AgentConversationOpener)(request, context);
      const options = openRun.mock.calls[0]![1];
      expect(options.definition?.models?.resolveModelUpdate?.({ modelId: 'vendor/model', modelState: null }))
        .toEqual({ modelId: `${input.prepared.adapterBindingKey}/vendor/model` });
    } finally { await activation.dispose(); }
  });
});
