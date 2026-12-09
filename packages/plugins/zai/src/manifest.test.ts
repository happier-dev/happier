import { describe, expect, it } from 'vitest';

import {
  ingestPluginManifestV2,
  PLUGIN_CONTRIBUTION_CATALOG_V2,
  PluginManifestV2Schema,
} from '@happier-dev/protocol';
import { readProviderReasoningEffortOption } from '@happier-dev/plugin-sdk/providers';

import { PLUGIN_MANIFEST } from './manifest.js';

describe('Z.AI plugin manifest', () => {
  it('is a declarative first-party provider plugin with no runtime permissions', async () => {
    await expect(import('./manifest.js').then((module) => PluginManifestV2Schema.parse(module.PLUGIN_MANIFEST))).resolves.toMatchObject({
      id: 'happier.provider.zai',
      hostAccess: { required: [], optional: [] },
      contributes: { providers: [{ id: 'zai' }] },
    });
  });

  it('uses only the strict data-only root and survives bundled or installed ingestion', () => {
    const bundled = ingestPluginManifestV2(PLUGIN_MANIFEST);
    expect(bundled.ok).toBe(true);
    expect(ingestPluginManifestV2(JSON.stringify(PLUGIN_MANIFEST))).toEqual(bundled);
    expect(ingestPluginManifestV2({ ...PLUGIN_MANIFEST, runtimeRegistration: {} }).ok).toBe(false);
  });

  it('keeps providers delegated to the first-class provider domain without runtime registration', () => {
    const family = PLUGIN_CONTRIBUTION_CATALOG_V2.find((entry) => entry.manifestKey === 'providers');
    expect(family).toMatchObject({ identityKind: 'delegatedDomain', disposition: 'delegated', activationDemand: 'conditional', allowedRuntimeRegistration: 'providers' });
    expect(family?.projectIntrospection(PLUGIN_MANIFEST.contributes.providers[0])).toMatchObject({ localId: null, registration: 'notRequired' });
  });

  it('offers the exact Chat effort tiers for the current always-thinking Coding Plan models', () => {
    const manifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
    const provider = manifest.contributes.providers?.[0];
    if (provider?.catalog.source !== 'static') throw new Error('Expected the Coding Plan catalog');
    const selected = provider.catalog.staticModels.filter(model => ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'].includes(model.id));
    expect(selected.map(model => {
      const effort = readProviderReasoningEffortOption(model);
      return [model.id, effort?.options?.map(option => option.value), effort?.currentValue];
    })).toEqual([
      ['glm-5.4', ['low', 'high', 'max'], 'max'],
      ['glm-5.3', ['low', 'high', 'max'], 'max'],
      ['glm-5.3-flash', ['low', 'high', 'max'], 'max'],
    ]);
    expect(provider.endpointTemplates.find(endpoint => endpoint.protocol === 'openai-chat')?.capabilities.reasoningControls).toBe('supported');
  });
});
