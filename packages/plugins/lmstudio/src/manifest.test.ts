import { describe, expect, it } from 'vitest';

import {
  ingestPluginManifestV2,
  PLUGIN_CONTRIBUTION_CATALOG_V2,
  PluginManifestV2Schema,
} from '@happier-dev/protocol';

import { PLUGIN_MANIFEST } from './manifest.js';

describe('LM Studio plugin manifest', () => {
  it('declares a daemon entrypoint for its catalog parser without host permissions', async () => {
    await expect(import('./manifest.js').then((module) => PluginManifestV2Schema.parse(module.PLUGIN_MANIFEST))).resolves.toMatchObject({
      id: 'happier.provider.lmstudio',
      entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
      hostAccess: { required: [], optional: [] },
      contributes: { providers: [{ id: 'lmstudio' }] },
    });
  });

  it('uses only the strict data-only root and survives bundled or installed ingestion', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toEqual(ingestPluginManifestV2(JSON.stringify(PLUGIN_MANIFEST)));
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST).ok).toBe(true);
  });

  it('requires a registration for the contributed catalog parser', () => {
    const family = PLUGIN_CONTRIBUTION_CATALOG_V2.find((entry) => entry.manifestKey === 'providers');
    expect(family).toMatchObject({ identityKind: 'delegatedDomain', disposition: 'delegated', activationDemand: 'conditional', allowedRuntimeRegistration: 'providers' });
    expect(family?.projectIntrospection(PLUGIN_MANIFEST.contributes.providers[0])).toMatchObject({ localId: null, registration: 'required' });
  });
});
