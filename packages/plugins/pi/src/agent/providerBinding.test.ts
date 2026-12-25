import { describe, expect, it, onTestFinished } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';
import { resolveProviderBindingDeclarationCompatibilityV1 } from '@happier-dev/protocol/providers/compatibility/resolve';
import { activate, PLUGIN_MANIFEST } from '../index.js';

// The models.json file is the native configuration boundary. Registration and
// materialization use the real admitted plugin contribution.
describe('Pi selected Provider binding', () => {
  const museProvider = { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' };
  it.each([
    {
      source: { bindingKey: 'connected_account:' + JSON.stringify({ consumer: museProvider, purpose: 'meta-upstream' }) },
      contributionKey: 'happier.provider.cliproxyapi/cliproxyapi',
      modelId: 'muse-spark-1.3-contributor',
      imageInput: undefined,
    },
    {
      source: { connectionId: 'pc_fixture' },
      contributionKey: null,
      modelId: 'meta/muse-spark-1.3-contributor',
      imageInput: 'supported' as const,
    },
  ])('serializes the exact selected Responses model $modelId', async ({ source, contributionKey, modelId, imageInput }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => fixture.dispose());
    const adapter = fixture.registration('agents', 'pi')?.providerBinding;
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.connectedAccounts?.map(row => row.purpose)).not.toContain('meta-inference');
    expect(adapter, 'selected Provider binding must be registered').toBeDefined();
    if (!adapter) throw new Error('selected Provider binding is missing');
    const transport = { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
    const input: AgentProviderBindingMaterializeInput = {
      v: 1,
      prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', ...source,
        model: { id: modelId, name: 'Selected model' } }),
      binding: { v: 1, agentTargetKey: 'agent-target', contributionKey,
        selection: { ...source, model: { id: modelId, name: 'Selected model',
          capabilities: { reasoningControls: 'supported', ...(imageInput ? { imageInput } : {}) }, contextWindowTokens: 65536 } },
        endpoint: { endpointTemplateId: 'responses', normalizedUrl: 'http://127.0.0.1:7777/v1',
          protocol: 'openai-responses', publicHeaders: { 'x-source': 'selected', 'x-literal': '!do-not-execute $HOME' } },
        runtimeCredentialTransport: transport, compatibilityFingerprint: 'admitted' },
      credential: { kind: 'apiKey', transport, value: 'fake-downstream-only' },
    };
    const materialized = await adapter.materialize(input);
    expect(materialized).toMatchObject({ kind: 'configFile', nativeHome: true });
    if (materialized.kind !== 'configFile') throw new Error('Expected private extension');
    expect(materialized.files).toHaveLength(1);
    const modelsJson = materialized.files[0]!.utf8;
    expect(modelsJson).not.toContain('fake-downstream-only');
    expect(materialized.files[0]!.relativePath).toBe('models.json');
    expect(JSON.parse(modelsJson)).toEqual({ providers: { 'happier-provider': {
      api: 'openai-responses', baseUrl: input.binding.endpoint.normalizedUrl,
      apiKey: '${HAPPIER_PI_PROVIDER_API_KEY}', headers: { 'x-source': 'selected', 'x-literal': '$!do-not-execute $$HOME' },
      models: [{ id: modelId, name: 'Selected model', reasoning: true, contextWindow: 65536,
        ...(imageInput ? { input: ['text', 'image'] } : {}) }],
    } } });
    expect(materialized.env).toContainEqual({ name: 'HAPPIER_PI_PROVIDER_API_KEY', value: 'fake-downstream-only', source: 'provider' });
    // The key stands in no other variable: one the program also signs in to its own service with would take it there.
    expect(materialized.env.filter(row => row.value?.includes('fake-downstream-only')).map(row => row.name)).toEqual(['HAPPIER_PI_PROVIDER_API_KEY']);
    expect(materialized.env).toContainEqual({ name: 'META_API_KEY', value: null, source: 'provider' });
    const nativeConfig = JSON.parse(modelsJson) as { providers: Record<string, { apiKey: string; headers: Record<string, string> }> };
    const provider = nativeConfig.providers['happier-provider']!;
    // The retained native parser is an external boundary. Loading it executes no CLI.
    for (const artifact of ['pi-coding-agent-0810', 'pi-coding-agent-0811', 'pi-coding-agent-0820', 'pi-coding-agent-0821', 'pi-coding-agent-180']) {
      const native: { resolveConfigValue(value: string, env?: Record<string, string>): string | undefined } =
        await import(/* @vite-ignore */ new URL(`../../../../../node_modules/${artifact}/dist/core/resolve-config-value.js`, import.meta.url).href);
      expect(native.resolveConfigValue(provider.apiKey, { HAPPIER_PI_PROVIDER_API_KEY: 'fake-downstream-only' })).toBe('fake-downstream-only');
      expect(native.resolveConfigValue(provider.headers['x-literal']!)).toBe('!do-not-execute $HOME');
    }
  });

  it.each([
    { url: 'https://api.anthropic.com/', baseUrl: 'https://api.anthropic.com', name: 'x-api-key', format: 'raw', authHeader: undefined, efforts: ['low', 'high', 'max'] },
    { url: 'http://127.0.0.1:7777/gateway/v1', baseUrl: 'http://127.0.0.1:7777/gateway', name: 'authorization', format: 'bearer', authHeader: true, efforts: ['low', 'high'] },
  ] as const)('hands an Anthropic connection with a $name key to Pi', async ({ url, baseUrl, name, format, authHeader, efforts }) => {
    const fixture = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    onTestFinished(() => fixture.dispose());
    const adapter = fixture.registration('agents', 'pi')?.providerBinding;
    if (!adapter) throw new Error('selected Provider binding is missing');
    const transport = { id: 'key', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name, format } } as const;
    expect(resolveProviderBindingDeclarationCompatibilityV1({ agentTargetKey: 'agent:happier.agent.pi/pi',
      endpoints: [{ id: 'claude', protocol: 'anthropic', baseUrl: url,
        capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'supported' } }],
      credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [transport] },
      agent: AgentProviderRequirementsV1Schema.parse(PLUGIN_MANIFEST.contributes.agents[0]?.providerRequirements),
        model: { id: 'claude-selected', name: 'Selected model', capabilities: { toolRoundTrips: 'supported' } } }).result).toMatchObject({ status: 'experimental', selectedProtocol: 'anthropic' });
    const model = { id: 'claude-selected', name: 'Selected model', capabilities: { reasoningControls: 'supported' as const },
      modelOptions: [{ id: 'reasoning_effort', name: 'Effort', type: 'select' as const, currentValue: 'high',
        options: efforts.map(value => ({ value, name: value })) }] };
    const materialized = await adapter.materialize({
      v: 1, prepared: adapter.prepare({ v: 1, agentTargetKey: 'agent-target', connectionId: 'pc_claude', model }),
      binding: { v: 1, agentTargetKey: 'agent-target', contributionKey: null, selection: { connectionId: 'pc_claude', model },
        endpoint: { endpointTemplateId: 'claude', normalizedUrl: url, protocol: 'anthropic', publicHeaders: {} },
        runtimeCredentialTransport: transport, compatibilityFingerprint: 'admitted' },
      credential: { kind: 'apiKey', transport, value: 'fake-downstream-only' },
    });
    if (materialized.kind !== 'configFile') throw new Error('Expected private configuration');
    // Pi 1.11.0 api/anthropic-messages.js appends /v1/messages; its models refuse a thinking budget where "max" effort exists.
    expect(JSON.parse(materialized.files[0]!.utf8)).toEqual({ providers: { 'happier-provider': {
      api: 'anthropic-messages', baseUrl, apiKey: '${HAPPIER_PI_PROVIDER_API_KEY}', ...(authHeader ? { authHeader } : {}), headers: {},
      models: [{ id: 'claude-selected', name: 'Selected model', reasoning: true,
        ...(efforts.length === 3 ? { compat: { forceAdaptiveThinking: true } } : {}) }],
    } } });
  });
});
