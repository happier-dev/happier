import { describe, expect, it } from 'vitest';
import {
  AgentProviderBindingMaterializationV1Schema,
  ProviderConnectionIdSchema,
  resolveProviderBindingCompatibilityWithFingerprintV1,
} from '@happier-dev/protocol';
import { buildProviderReasoningModelOptions } from '@happier-dev/plugin-sdk/providers';
import { PLUGIN_MANIFEST } from '../../manifest.js';
import { OPENCODE_CONFIG_CONTENT_ENV_KEY, OPENCODE_PROVIDER_BINDING_ADAPTER_V1, OPENCODE_PROVIDER_OWNED_ENV_KEYS } from './adapter.js';
import { OPEN_CODE_CONNECTED_ACCOUNT_SERVICE_IDS } from '../auth/services/purposes.js';
import { buildOpenCodeManagedLaunchEnvironment } from '../runtime/server/spawnSpec.js';
import { inlineConfig, inlineConfigText, materializeInput, prepareInput } from './adapter.test-support.js';

const bearerTransport = {
  id: 'runtime-bearer',
  protocols: ['openai-chat'],
  uses: ['runtime'],
  destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
} as const;

describe('OpenCode provider-binding adapter V1', () => {
  it.each(['modelId', 'modelName', 'publicHeader', 'endpoint'] as const)(
    'refuses native substitutions in Provider %s data before the native loader can expand them', async field => {
      const input = materializeInput();
      const interpolation = '{env:HAPPIER_OPENCODE_PROVIDER_API_KEY}';
      const binding = {
        ...input.binding,
        selection: { ...input.binding.selection, model: {
          id: field === 'modelId' ? interpolation : input.binding.selection.model.id,
          name: field === 'modelName' ? '{file:private.txt}' : input.binding.selection.model.name,
        } },
        endpoint: { ...input.binding.endpoint,
          normalizedUrl: field === 'endpoint' ? `https://gateway.example.test/${interpolation}` : input.binding.endpoint.normalizedUrl,
          publicHeaders: field === 'publicHeader' ? { 'x-route': interpolation } : {},
        },
      };
      await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({ ...input, binding })).rejects.toThrow(/substitution/u);
    },
  );

  it('materializes selected-model generation settings at the native consumed fields', async () => {
    const input = materializeInput();
    const model = { ...input.binding.selection.model, contextWindowTokens: 1_048_576 };
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input,
      binding: {
        ...input.binding,
        selection: { ...input.binding.selection, model },
        modelSettings: { temperature: 0, maxTokens: 2048 },
      },
    });
    const key = input.prepared.adapterBindingKey!;
    expect(inlineConfig(output)).toMatchObject({
      agent: { build: { temperature: 0 }, plan: { temperature: 0 } },
      provider: { [key]: { models: { 'vendor/model': {
        name: 'Vendor model', temperature: true, limit: { context: 1_048_576, output: 2048 },
      } } } },
    });
  });

  it('configures the selected Provider model to use its declared native effort variants', async () => {
    const input = materializeInput();
    const model = {
      ...input.binding.selection.model,
      capabilities: { reasoningControls: 'supported' as const },
      modelOptions: [...buildProviderReasoningModelOptions({ supportedLevels: ['low', 'high'] })],
    };
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input,
      binding: { ...input.binding, selection: { ...input.binding.selection, model } },
    });

    expect(inlineConfig(output)).toMatchObject({
      provider: {
        [input.prepared.adapterBindingKey!]: {
          models: {
            'vendor/model': {
              variants: { low: { reasoningEffort: 'low' }, high: { reasoningEffort: 'high' } },
            },
          },
        },
      },
    });
  });

  it.each([0, -1])('refuses a retained maxTokens=%s that native generation cannot preserve', async maxTokens => {
    const input = materializeInput();
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input, binding: { ...input.binding, modelSettings: { maxTokens } },
    })).rejects.toThrow('non-positive maxTokens');
  });

  it('leaves native generation defaults intact for unset settings', async () => {
    const input = materializeInput();
    expect(inlineConfig(await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input, binding: { ...input.binding, modelSettings: { temperature: null, maxTokens: null } },
    }))).toEqual(inlineConfig(await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(input)));
  });

  it('declares exact Chat/Responses support that agrees with the executable adapter', () => {
    const support = PLUGIN_MANIFEST.contributes.agents[0]?.providerRequirements;

    expect({ ...support, authIsolation: {
      ...support?.authIsolation,
      suppressConnectedServiceIds: [...(support?.authIsolation.suppressConnectedServiceIds ?? [])].sort(),
      ownedEnvKeys: [...(support?.authIsolation.ownedEnvKeys ?? [])].sort(),
    } }).toEqual({
      acceptsProtocols: ['openai-responses', 'openai-chat'],
      required: { streaming: true, toolRoundTrips: true },
      credentialSupport: {
        supportsNoAuth: true,
        noAuthProtocols: ['openai-chat', 'openai-responses'],
        supportsAdditionalCredentials: 1,
        apiKeyTransports: [
          {
            protocol: 'openai-responses',
            destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] },
          },
          {
            protocol: 'openai-chat',
            destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['raw', 'bearer'] },
          },
        ],
      },
      authIsolation: {
        suppressConnectedServiceIds: [...OPEN_CODE_CONNECTED_ACCOUNT_SERVICE_IDS].sort(),
        ownedEnvKeys: [...OPENCODE_PROVIDER_OWNED_ENV_KEYS].sort(),
      },
      materialization: 'spawnEnv',
      applyPolicy: 'restart_session',
      supportsFreeformModelIds: true,
      supportsReasoningEffort: true,
      supportsThinkingControl: true,
    });
    expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare(prepareInput())).toEqual({
      v: 1,
      materialization: support?.materialization,
      adapterBindingKey: expect.stringMatching(/^happier_[a-f0-9]{32}$/u),
    });
  });

  it('materializes the exact static owned environment set so native credentials cannot bypass the selected Provider', async () => {
    const support = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput());

    expect(output.env.map((entry) => entry.name).sort()).toEqual(
      [...support.authIsolation.ownedEnvKeys].sort(),
    );
    expect(output.env).toContainEqual({ name: 'META_API_KEY', value: null, source: 'provider' });
  });

  it('keeps an unproven OpenCode provider binding experimental until lifecycle evidence exists', () => {
    const support = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
    const resolution = resolveProviderBindingCompatibilityWithFingerprintV1({
      agentTargetKey: 'backend:opencode:built_in',
      adapterVersion: OPENCODE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
      agent: support,
      endpoints: [{
        id: 'responses',
        protocol: 'openai-responses',
        baseUrl: 'https://gateway.example.test/v1',
        capabilities: {
          streaming: 'supported',
          toolRoundTrips: 'unknown',
          statefulResponses: 'unknown',
          reasoningControls: 'unknown',
        },
      }],
      credential: {
        kind: 'apiKey',
        required: true,
        transports: [{
          id: 'bearer',
          protocols: ['openai-responses'],
          uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
        }],
      },
      model: { id: 'gateway-model', name: 'Gateway model' },
    });

    expect(resolution.result).toMatchObject({
      status: 'experimental',
      selectedProtocol: 'openai-responses',
      confirmationScope: { kind: 'model', modelId: 'gateway-model' },
    });
  });

  const gatewayEndpoint = (protocol: 'openai-responses' | 'openai-chat') => ({
    id: protocol,
    protocol,
    baseUrl: 'https://gateway.example.test/v1',
    capabilities: {
      streaming: 'supported' as const,
      toolRoundTrips: 'unknown' as const,
      statefulResponses: 'unknown' as const,
      reasoningControls: 'unknown' as const,
    },
  });

  it('prefers Chat for a keyless Provider that offers both OpenAI protocols', () => {
    const support = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
    const resolution = resolveProviderBindingCompatibilityWithFingerprintV1({
      agentTargetKey: 'backend:opencode:built_in',
      adapterVersion: OPENCODE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
      agent: support,
      endpoints: [gatewayEndpoint('openai-responses'), gatewayEndpoint('openai-chat')],
      credential: undefined,
      model: { id: 'gateway-model', name: 'Gateway model' },
    });

    expect(resolution.result).toMatchObject({ selectedProtocol: 'openai-chat' });
  });

  it('keeps the normal protocol preference for a configured API key', () => {
    const support = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
    const resolution = resolveProviderBindingCompatibilityWithFingerprintV1({
      agentTargetKey: 'backend:opencode:built_in',
      adapterVersion: OPENCODE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
      agent: support,
      endpoints: [gatewayEndpoint('openai-responses'), gatewayEndpoint('openai-chat')],
      credential: {
        kind: 'apiKey',
        required: false,
        transports: [{
          id: 'bearer',
          protocols: ['openai-responses', 'openai-chat'],
          uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' },
        }],
      },
      runtimeCredentialConfigured: true,
      model: { id: 'gateway-model', name: 'Gateway model' },
    });

    expect(resolution.result).toMatchObject({ selectedProtocol: 'openai-responses' });
  });

  it('admits a credential-free Responses-only Provider', () => {
    const support = PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!;
    const resolution = resolveProviderBindingCompatibilityWithFingerprintV1({
      agentTargetKey: 'backend:opencode:built_in',
      adapterVersion: OPENCODE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
      agent: support,
      endpoints: [gatewayEndpoint('openai-responses')],
      credential: undefined,
      model: { id: 'gateway-model', name: 'Gateway model' },
    });

    expect(resolution.result).toMatchObject({
      status: 'experimental',
      selectedProtocol: 'openai-responses',
    });
  });

  it.each([
    ['openai-chat', '@ai-sdk/openai-compatible', {}],
    ['openai-responses', '@ai-sdk/openai', { apiKey: 'happier-keyless' }],
  ] as const)('owns the verified %s driver mapping and a session-only selected-model config', async (
    protocol,
    npm,
    noAuthOptions,
  ) => {
    const base = materializeInput();
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput({
      binding: {
        ...base.binding,
        endpoint: { ...base.binding.endpoint, protocol },
      },
    }));
    expect(AgentProviderBindingMaterializationV1Schema.parse(output)).toEqual(output);
    const bindingKey = materializeInput().prepared.adapterBindingKey!;

    expect({ ...output, env: [...output.env].sort((a, b) => a.name.localeCompare(b.name)) }).toMatchObject({
      v: 1,
      kind: 'spawnEnv',
      env: OPENCODE_PROVIDER_OWNED_ENV_KEYS.map(name => ({
        name, value: name === OPENCODE_CONFIG_CONTENT_ENV_KEY ? inlineConfigText(output) : null, source: 'provider',
      })).sort((a, b) => a.name.localeCompare(b.name)),
    });
    expect(inlineConfig(output)).toEqual({
      $schema: 'https://opencode.ai/config.json',
      experimental: { continue_loop_on_deny: true },
      enabled_providers: [bindingKey],
      model: `${bindingKey}/vendor/model`,
      provider: {
        [bindingKey]: {
          npm,
          name: 'Happier provider',
          options: { baseURL: 'https://openrouter.ai/api/v1', ...noAuthOptions },
          models: { 'vendor/model': { name: 'Vendor model' } },
        },
      },
    });
  });

  it('keeps the raw key in child-only env and references it from config without persisting it', async () => {
    const base = materializeInput();
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput({
      binding: {
        ...base.binding,
        endpoint: {
          ...base.binding.endpoint,
          publicHeaders: { 'x-app-title': 'Happier' },
        },
        runtimeCredentialTransport: bearerTransport,
      },
      credential: { kind: 'apiKey', transport: bearerTransport, value: 'selected-secret' },
    }));
    expect(AgentProviderBindingMaterializationV1Schema.parse(output)).toEqual(output);
    const configText = inlineConfigText(output);
    const config = inlineConfig(output);
    const bindingKey = materializeInput().prepared.adapterBindingKey!;

    expect([...output.env].sort((a, b) => a.name.localeCompare(b.name))).toEqual(
      OPENCODE_PROVIDER_OWNED_ENV_KEYS.map(name => ({ name,
        value: name === OPENCODE_CONFIG_CONTENT_ENV_KEY ? configText
          : name === 'HAPPIER_OPENCODE_PROVIDER_API_KEY' ? 'selected-secret' : null,
        source: 'provider',
      })).sort((a, b) => a.name.localeCompare(b.name)),
    );
    expect(configText).not.toContain('selected-secret');
    expect(config).toMatchObject({
      provider: {
        [bindingKey]: {
          options: {
            apiKey: '{env:HAPPIER_OPENCODE_PROVIDER_API_KEY}',
            headers: { 'x-app-title': 'Happier' },
          },
        },
      },
    });
  });

  it('launches only the admitted origin and key when the user environment names another origin and key', async () => {
    const base = materializeInput();
    const admittedUrl = 'http://127.0.0.1:18701/v1';
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput({
      binding: { ...base.binding, endpoint: { ...base.binding.endpoint, normalizedUrl: admittedUrl },
        runtimeCredentialTransport: bearerTransport },
      credential: { kind: 'apiKey', transport: bearerTransport, value: 'admitted-dummy-key' },
    }));
    if (output.kind !== 'spawnEnv') throw new Error('Expected OpenCode environment materialization');
    // The ambient user environment carries a competing key, config file and data root.
    const userEnv: Record<string, string> = { OPENAI_API_KEY: 'user-dummy-key', OPENCODE_CONFIG: '/user/other-opencode.json',
      OPENCODE_CONFIG_DIR: '/user/other-config', OPENAI_BASE_URL: 'http://127.0.0.1:18702/v1' };
    for (const row of output.env) {
      if (row.value === null) delete userEnv[row.name]; else userEnv[row.name] = row.value;
    }
    const launch = buildOpenCodeManagedLaunchEnvironment(userEnv, 'default');
    const bindingKey = base.prepared.adapterBindingKey!;
    const config = JSON.parse(launch.OPENCODE_CONFIG_CONTENT!) as { enabled_providers: string[]; model: string;
      provider: Record<string, { options: { baseURL: string; apiKey: string } }> };
    // Inline config is the highest user-reachable layer; it enables and selects only the admitted route.
    expect(config.enabled_providers).toEqual([bindingKey]);
    expect(config.model).toBe(`${bindingKey}/vendor/model`);
    expect(Object.keys(config.provider)).toEqual([bindingKey]);
    expect(config.provider[bindingKey]!.options).toMatchObject({ baseURL: admittedUrl,
      apiKey: '{env:HAPPIER_OPENCODE_PROVIDER_API_KEY}' });
    expect(launch.HAPPIER_OPENCODE_PROVIDER_API_KEY).toBe('admitted-dummy-key');
    expect(JSON.stringify(launch)).not.toMatch(/user-dummy-key|18702|other-opencode|other-config/u);
  });

  it.each(['raw', 'bearer'] as const)('refuses a custom %s Responses auth header before the native driver adds unwanted Authorization', async format => {
    const base = materializeInput();
    const transport = { id: 'custom-header', protocols: ['openai-responses'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'x-generic-auth', format } } as const;
    const endpoint = { protocol: 'openai-responses', capabilities: {
      streaming: 'supported', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown',
    }, id: 'responses', baseUrl: base.binding.endpoint.normalizedUrl } as const;
    const resolved = resolveProviderBindingCompatibilityWithFingerprintV1({ agentTargetKey: base.binding.agentTargetKey,
      agent: PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!, adapterVersion: 1, endpoints: [endpoint],
      model: base.binding.selection.model, credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [transport] } });
    expect(resolved.result).toMatchObject({ status: 'incompatible', reasons: ['credential_transport_unavailable'] });
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({ ...base,
      binding: { ...base.binding, endpoint: { ...base.binding.endpoint, protocol: 'openai-responses' }, runtimeCredentialTransport: transport },
      credential: { kind: 'apiKey', transport, value: 'synthetic-key' } })).rejects.toThrow(/Responses.*Authorization/u);
  });

  it.each(['raw', 'bearer'] as const)('maps non-standard Chat %s headers through an env reference and rejects public-header collisions', async format => {
    const rawHeaderTransport = {
      id: 'runtime-x-api-key',
      protocols: ['openai-chat'],
      uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'x-api-key', format },
    } as const;
    const base = materializeInput();
    const chatBinding = {
      ...base.binding,
      endpoint: { ...base.binding.endpoint, protocol: 'openai-chat' as const },
      runtimeCredentialTransport: rawHeaderTransport,
    };
    const output = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput({
      binding: chatBinding,
      credential: { kind: 'apiKey', transport: rawHeaderTransport, value: 'selected-secret' },
    }));
    const bindingKey = materializeInput().prepared.adapterBindingKey!;
    expect(inlineConfig(output)).toMatchObject({
      provider: {
        [bindingKey]: {
          options: { headers: { 'x-api-key': `${format === 'bearer' ? 'Bearer ' : ''}{env:HAPPIER_OPENCODE_PROVIDER_API_KEY}` } },
        },
      },
    });

    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput({
      binding: {
        ...chatBinding,
        endpoint: {
          ...chatBinding.endpoint,
          publicHeaders: { 'X-API-KEY': 'public-value' },
        },
      },
      credential: { kind: 'apiKey', transport: rawHeaderTransport, value: 'selected-secret' },
    }))).rejects.toThrow(/competes/u);
  });

  it('carries one companion to the owned OpenCode child and refuses two at admission', async () => {
    const base = materializeInput();
    const transport = {
      ...bearerTransport,
      additionalCredentials: [{
        slotId: 'gatewayToken',
        destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' },
      }],
    } as const;
    const gateway = {
      id: 'gateway-chat',
      protocol: 'openai-chat',
      requiresEndpointOverride: true,
      capabilities: { streaming: 'supported', toolRoundTrips: 'unknown', statefulResponses: 'unsupported', reasoningControls: 'unknown' },
    } as const;
    const resolveGateway = (candidate: NonNullable<typeof base.binding.runtimeCredentialTransport>) =>
      resolveProviderBindingCompatibilityWithFingerprintV1({
        agentTargetKey: base.binding.agentTargetKey,
        agent: PLUGIN_MANIFEST.contributes.agents[0]!.providerRequirements!,
        adapterVersion: OPENCODE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
        endpoints: [gateway],
        model: base.binding.selection.model,
        credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [candidate] },
      });
    expect(resolveGateway(transport).result).toMatchObject({ status: 'experimental', selectedProtocol: 'openai-chat' });

    const input = {
      ...base,
      binding: {
        ...base.binding,
        endpoint: { ...base.binding.endpoint, normalizedUrl: 'https://gateway.example/v1/account/gateway/openrouter' },
        runtimeCredentialTransport: transport,
      },
      credential: {
        kind: 'apiKey' as const,
        transport,
        value: 'admitted-upstream-key',
        additionalCredentials: [{ slotId: 'gatewayToken', value: 'admitted-gateway-token' }],
      },
    };
    const materialized = await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(input);
    if (materialized.kind !== 'spawnEnv') throw new Error('Expected OpenCode environment materialization');
    const launch = buildOpenCodeManagedLaunchEnvironment(
      Object.fromEntries(materialized.env.flatMap(({ name, value }) => value === null ? [] : [[name, value]])),
      'default',
    );
    const config = launch[OPENCODE_CONFIG_CONTENT_ENV_KEY];
    if (!config) throw new Error('Expected the child launch to carry the provider config');
    const providerKey = base.prepared.adapterBindingKey!;
    const parsed: { provider: Record<string, { options: { apiKey: string; headers: Record<string, string> } }> } = JSON.parse(config);
    const options = parsed.provider[providerKey]!.options;
    const expand = (reference: string) => reference.replace(/\{env:([^}]+)\}/gu, (_, name: string) => launch[name] ?? '');
    expect(expand(options.apiKey)).toBe('admitted-upstream-key');
    expect(expand(options.headers['cf-aig-authorization'])).toBe('Bearer admitted-gateway-token');
    expect(config).not.toContain('admitted-');
    expect(materialized.additionalRedactionValues).toEqual(['admitted-gateway-token', 'Bearer admitted-gateway-token']);

    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input, credential: { ...input.credential, additionalCredentials: [] },
    })).rejects.toThrow(/companion/u);
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input, credential: { ...input.credential, additionalCredentials: [{ slotId: 'other', value: 'foreign-key' }] },
    })).rejects.toThrow(/companion/u);
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input, binding: { ...input.binding, endpoint: { ...input.binding.endpoint, publicHeaders: { 'CF-AIG-Authorization': 'conflicting' } } },
    })).rejects.toThrow(/competes/u);
    expect(resolveGateway({
      ...transport,
      additionalCredentials: [...transport.additionalCredentials, {
        slotId: 'tenantKey',
        destination: { kind: 'httpHeader', name: 'x-tenant-key', format: 'raw' },
      }],
    }).result).toEqual({ status: 'incompatible', reasons: ['credential_transport_unavailable'] });
  });

  it('uses the same literal native-config requirement for primary and companion credentials', async () => {
    const base = materializeInput();
    const transport = {
      ...bearerTransport,
      additionalCredentials: [{
        slotId: 'gatewayToken',
        destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' },
      }],
    } as const;
    const input = {
      ...base,
      binding: { ...base.binding, runtimeCredentialTransport: transport },
      credential: {
        kind: 'apiKey' as const,
        transport,
        value: 'primary-credential',
        additionalCredentials: [{ slotId: 'gatewayToken', value: 'companion-credential' }],
      },
    };
    const exactValue = String.raw`credential\tending`;
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input, credential: { ...input.credential, value: exactValue },
    })).rejects.toThrow(/credential/u);
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize({
      ...input, credential: { ...input.credential, additionalCredentials: [{ slotId: 'gatewayToken', value: exactValue }] },
    })).rejects.toThrow(/credential/u);
  });

  it('is deterministic, rejects unsupported protocols/transports, and never mutates ambient auth', async () => {
    const first = OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare(prepareInput());
    const repeated = OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare(prepareInput());
    const secondConnection = OPENCODE_PROVIDER_BINDING_ADAPTER_V1.prepare(prepareInput({
      connectionId: ProviderConnectionIdSchema.parse('pc_openrouter_personal'),
    }));
    expect(first).toEqual(repeated);
    expect(secondConnection.adapterBindingKey).not.toBe(first.adapterBindingKey);

    const ambient = {
      OPENCODE_AUTH_CONTENT: '{"native":"secret"}',
      OPENCODE_CONFIG_CONTENT: '{"provider":{"native":{}}}',
    };
    await OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput());
    expect(ambient).toEqual({
      OPENCODE_AUTH_CONTENT: '{"native":"secret"}',
      OPENCODE_CONFIG_CONTENT: '{"provider":{"native":{}}}',
    });

    const base = materializeInput();
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput({
      binding: {
        ...base.binding,
        endpoint: { ...base.binding.endpoint, protocol: 'anthropic' },
      },
    }))).rejects.toThrow(/does not support/u);
    const queryTransport = {
      id: 'query',
      protocols: ['openai-responses'],
      uses: ['runtime'],
      destination: { kind: 'queryParam', name: 'api_key', format: 'raw' },
    } as const;
    await expect(OPENCODE_PROVIDER_BINDING_ADAPTER_V1.materialize(materializeInput({
      binding: { ...base.binding, runtimeCredentialTransport: queryTransport },
      credential: { kind: 'apiKey', transport: queryTransport, value: 'secret' },
    }))).rejects.toThrow(/does not support/u);
  });
});
