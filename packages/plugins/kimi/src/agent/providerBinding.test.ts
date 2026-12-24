import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentProviderBindingMaterializationV1Schema, mergeProviderCatalogV1 } from '@happier-dev/protocol';
import { resolveProviderBindingCompatibilityFromSourceFactsV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { describe, expect, it } from 'vitest';

import { activate } from '../activate.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { KIMI_PROVIDER_SECRET_ENV } from './providerBinding.js';

function input(adapter: NonNullable<Awaited<ReturnType<typeof registeredAgent>>['adapter']>): AgentProviderBindingMaterializeInput {
  const transport = { id: 'bearer', protocols: ['openai-chat'], uses: ['runtime'],
    destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
  return {
    v: 1,
    prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent:happier.agent.kimi/kimi', connectionId: 'pc_gateway' }),
    binding: { v: 1, agentTargetKey: 'agent:happier.agent.kimi/kimi', contributionKey: 'happier.provider.vercel-ai-gateway/vercel-ai-gateway',
      selection: { connectionId: 'pc_gateway', model: { id: 'openai/gpt-5', name: 'GPT 5', contextWindowTokens: 128000 } },
      endpoint: { endpointTemplateId: 'chat', normalizedUrl: 'https://gateway.example/v1', protocol: 'openai-chat', publicHeaders: { 'X-Title': 'Happier' } },
      runtimeCredentialTransport: transport, compatibilityFingerprint: 'pcf1:kimi-fixture' },
    credential: { kind: 'apiKey', transport, value: 'selected-secret' },
  };
}

async function registeredAgent() {
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  const agent = activation.registration('agents', 'kimi');
  if (!agent?.providerBinding) throw new Error('Kimi must register its Provider binding adapter');
  return { activation, adapter: agent.providerBinding };
}

describe('registered Kimi Provider binding', () => {
  it.each([undefined, 32768])('admits a custom Chat model only with its declared context window (%s)', async (contextWindowTokens) => {
    const { activation, adapter } = await registeredAgent();
    try {
      const fixture = input(adapter);
      const { rows } = mergeProviderCatalogV1({ staticModels: [],
        manualModels: [{ id: 'custom-chat-model', addedAt: 1, ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }) }],
        probeState: { snapshot: null, staleProbeModels: [] },
      });
      const model = rows[0]!.descriptor;
      const { result } = resolveProviderBindingCompatibilityFromSourceFactsV1({
        agentTargetKey: fixture.binding.agentTargetKey,
        agent: PLUGIN_MANIFEST.contributes.agents[0].providerRequirements!,
        endpoints: [{ id: 'chat', protocol: 'openai-chat', capabilities: {
          streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'unknown',
        } }],
        credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [fixture.binding.runtimeCredentialTransport!] },
        adapterVersion: adapter.adapterVersion, model,
      });
      if (contextWindowTokens === undefined) {
        expect(result).toEqual({ status: 'incompatible', reasons: ['model_context_window_required'] });
        return;
      }
      expect(result).toMatchObject({ status: 'experimental', selectedProtocol: 'openai-chat' });
      const materialized = await adapter.materialize({ ...fixture, binding: { ...fixture.binding,
        selection: { ...fixture.binding.selection, model },
      } });
      expect(materialized).toMatchObject({ kind: 'configFile', files: [expect.objectContaining({
        utf8: expect.stringContaining(`max_context_size = ${contextWindowTokens}`),
      })] });
    } finally { await activation.dispose(); }
  });

  it('materializes a streaming OpenAI-compatible provider without persisting the key', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const fixture = input(adapter);
      const materialized = await adapter.materialize(fixture);
      expect(AgentProviderBindingMaterializationV1Schema.parse(materialized)).toEqual(materialized);
      expect(materialized).toMatchObject({ kind: 'configFile', nativeHome: true });
      if (materialized.kind !== 'configFile') throw new Error('Expected native config');
      expect(materialized.files).toHaveLength(1);
      const config = materialized.files[0]!.utf8;
      expect(config).toContain('type = "openai"');
      expect(config).toContain('base_url = "https://gateway.example/v1"');
      expect(config).toContain('api_key_env = "HAPPIER_KIMI_PROVIDER_API_KEY"');
      expect(config).toContain('[models."openai/gpt-5"]');
      expect(config).toContain('provider = "happier-provider"');
      expect(config).toContain('model = "openai/gpt-5"');
      expect(config).toContain('custom_headers');
      expect(config).not.toContain('selected-secret');
      expect(Object.fromEntries(materialized.env.map(row => [row.name, row.value]))).toMatchObject({ HAPPIER_KIMI_PROVIDER_API_KEY: 'selected-secret' });
      // The key stands in no other variable: one the program also signs in to its own service with would take it there.
      expect(materialized.env.filter(row => row.value?.includes('selected-secret')).map(row => row.name)).toEqual(['HAPPIER_KIMI_PROVIDER_API_KEY']);
    } finally { await activation.dispose(); }
  });

  it('materializes a direct OpenAI-compatible API-key Provider without a gateway contribution', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const base = input(adapter);
      const materialized = await adapter.materialize({ ...base,
        binding: { ...base.binding, contributionKey: null,
          endpoint: { ...base.binding.endpoint, normalizedUrl: 'https://api.example.test/v1', publicHeaders: {} } },
      });
      expect(materialized.kind).toBe('configFile');
      if (materialized.kind !== 'configFile') throw new Error('Expected native config');
      expect(materialized.files[0]!.utf8).toContain('base_url = "https://api.example.test/v1"');
      expect(materialized.env).toContainEqual({ name: KIMI_PROVIDER_SECRET_ENV, value: 'selected-secret', source: 'provider' });
    } finally { await activation.dispose(); }
  });

  it('supports Anthropic and Responses wire protocols and refuses auth-header collisions', async () => {
    const { activation, adapter } = await registeredAgent();
    try {
      const base = input(adapter);
      for (const protocol of ['openai-responses', 'anthropic'] as const) {
        const transport = { id: protocol, protocols: [protocol], uses: ['runtime'], destination: {
          kind: 'httpHeader', name: protocol === 'anthropic' ? 'x-api-key' : 'authorization', format: protocol === 'anthropic' ? 'raw' : 'bearer',
        } } as const;
        const result = await adapter.materialize({ ...base,
          binding: { ...base.binding, endpoint: { ...base.binding.endpoint, protocol }, runtimeCredentialTransport: transport },
          credential: { kind: 'apiKey', transport, value: 'selected-secret' },
        });
        expect(result.kind).toBe('configFile');
        if (result.kind === 'configFile') expect(result.files[0]!.utf8).toContain(`type = "${protocol === 'anthropic' ? 'anthropic' : 'openai_responses'}"`);
      }
      await expect(Promise.resolve().then(() => adapter.materialize({ ...base, binding: { ...base.binding, endpoint: { ...base.binding.endpoint, publicHeaders: { Authorization: 'spoof' } } } }))).rejects.toThrow(/public header/i);
    } finally { await activation.dispose(); }
  });
});
