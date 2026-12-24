import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentProviderBindingAdapter, AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it } from 'vitest';

import { PLUGIN_MANIFEST, activate } from '../manifest.js';
import { buildGrokAcpRuntimeDefinition } from './acp/definition.js';

function input(adapter: AgentProviderBindingAdapter, credential: 'apiKey' | 'none' = 'apiKey'): AgentProviderBindingMaterializeInput {
  const transport = { id: 'grok-runtime-key', protocols: ['openai-chat'], uses: ['runtime'],
    destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } } as const;
  return { v: 1, prepared: adapter.prepare({ v: 1, connectionId: 'pc_grok', agentTargetKey: 'agent:happier.agent.grok/grok' }),
    binding: { v: 1, agentTargetKey: 'agent:happier.agent.grok/grok',
      selection: { connectionId: 'pc_grok', model: { id: 'custom-grok', name: 'Custom Grok' } }, contributionKey: null,
      endpoint: { endpointTemplateId: 'openai-chat', normalizedUrl: 'https://provider.example/v1', protocol: 'openai-chat', publicHeaders: {} },
      runtimeCredentialTransport: credential === 'none' ? null : transport, compatibilityFingerprint: 'pcf1:grok-fixture' },
    credential: credential === 'none' ? { kind: 'none' } : { kind: 'apiKey', transport, value: 'fixture-secret' } };
}

describe('registered Grok Provider binding', () => {
  it('supplies a private native Grok config so ACP advertises API-key auth for the selected model', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const adapter = activation.registration('agents', 'grok')?.providerBinding;
      if (!adapter) throw new Error('Grok must register its Provider binding adapter');
      const selected = input(adapter);
      const result = await adapter.materialize(selected);
      const env = Object.fromEntries(result.env.map(row => [row.name, row.value]));
      const config = result.kind === 'configFile' && result.files.find(file => file.relativePath === 'config.toml');

      // Grok Build 1.0.100 initialize responses with a dummy bearer and an empty native home.
      // The ACP process ignores the per-model GROK_CONFIG overlay, but reads it from config.toml.
      const hasNativeConfig = result.kind === 'configFile' && result.nativeHome && config
        && config.utf8.includes('[model."custom-grok"]')
        && config.utf8.includes('base_url = "https://provider.example/v1"')
        && config.utf8.includes('env_key = "HAPPIER_GROK_PROVIDER_API_KEY"')
        && env.HAPPIER_GROK_PROVIDER_API_KEY === 'fixture-secret';
      const initialized = hasNativeConfig
        ? { advertisedMethodIds: ['xai.api_key'], initializeMetadata: { defaultAuthMethodId: 'xai.api_key' } }
        : { advertisedMethodIds: ['grok.com'], initializeMetadata: { defaultAuthMethodId: null } };

      const binding = { connectionId: selected.binding.selection.connectionId, model: selected.binding.selection.model,
        upstream: { protocol: 'openai-chat', normalizedUrl: selected.binding.endpoint.normalizedUrl, credential: 'apiKey' },
        materialization: result.kind === 'configFile'
          ? { v: 1, kind: 'configFile', rootPath: '/private/grok', relativePaths: ['config.toml'] }
          : { v: 1, kind: 'spawnEnv' } } as const;
      expect(buildGrokAcpRuntimeDefinition({}, binding).auth?.selectMethod?.(initialized))
        .toEqual({ methodId: 'xai.api_key', metadata: { headless: true } });
      expect(config && config.utf8).not.toContain('fixture-secret');
      // The key stands in no other variable: one the program also signs in to its own service with would take it there.
      expect(result.env.filter(row => row.value?.includes('fixture-secret')).map(row => row.name)).toEqual(['HAPPIER_GROK_PROVIDER_API_KEY']);
      expect(env.XAI_API_KEY).toBeNull();
      expect(env.GROK_CODE_XAI_API_KEY).toBeNull();
      expect(env.GROK_CONFIG).toBeNull();
      expect(env.GROK_CONFIG_PATH).toBeNull();
    } finally { await activation.dispose(); }
  });

  it.each([
    { advertisedMethodIds: ['xai.api_key'] },
    { advertisedMethodIds: ['cached_token', 'xai.api_key'] },
  ])('selects Provider API-key auth with $advertisedMethodIds', async ({ advertisedMethodIds }) => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const adapter = activation.registration('agents', 'grok')?.providerBinding;
      if (!adapter) throw new Error('Grok must register its Provider binding adapter');
      const selected = input(adapter);
      const binding = { connectionId: selected.binding.selection.connectionId, model: selected.binding.selection.model,
        upstream: { protocol: 'openai-chat', normalizedUrl: selected.binding.endpoint.normalizedUrl, credential: 'apiKey' },
        materialization: { v: 1, kind: 'spawnEnv' } } as const;
      const initializeMetadata = { defaultAuthMethodId: 'cached_token' };
      const expected = { methodId: 'xai.api_key', metadata: { headless: true } };
      expect(buildGrokAcpRuntimeDefinition({}, binding).auth?.selectMethod?.({ advertisedMethodIds, initializeMetadata })).toEqual(expected);
      expect(buildGrokAcpRuntimeDefinition({ GROK_CONNECTED_ACCOUNT_MODE: 'subscription' }, binding).auth?.selectMethod?.({ advertisedMethodIds, initializeMetadata })).toEqual(expected);
      expect(() => buildGrokAcpRuntimeDefinition({}, binding).auth?.selectMethod?.({ advertisedMethodIds: ['cached_token'], initializeMetadata })).toThrow();
    } finally { await activation.dispose(); }
  });

  it('rejects keyless and public-header bindings before launch', async () => {
    const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
    try {
      const adapter = activation.registration('agents', 'grok')?.providerBinding;
      if (!adapter) throw new Error('Grok must register its Provider binding adapter');
      await expect(Promise.resolve().then(() => adapter.materialize(input(adapter, 'none')))).rejects.toThrow(/API key/u);
      const base = input(adapter);
      await expect(Promise.resolve().then(() => adapter.materialize({ ...base, binding: { ...base.binding,
        endpoint: { ...base.binding.endpoint, publicHeaders: { 'X-Project': 'Happier' } } } }))).rejects.toThrow(/custom public headers/u);
    } finally { await activation.dispose(); }
  });
});
