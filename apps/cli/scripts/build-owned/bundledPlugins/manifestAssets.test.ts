import { describe, expect, it } from 'vitest';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { renderCliBundledPluginManifestAssets } from './manifestAssets.ts';

function bundled(hostAccess: { required: unknown[]; optional: unknown[] }) {
  const parsed = ingestPluginManifestV2({
    schemaVersion: 2, id: 'happier.access-fixture', version: '0.0.0', displayName: 'Access fixture',
    hostAccess,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return [{
    pluginId: parsed.manifest.id, pluginPackageId: 'access-fixture',
    packageName: '@happier-dev/plugins-access-fixture', packageVersion: '0.0.0',
    manifest: parsed.manifest,
  }];
}

const account = {
  id: 'fixture.read', capability: 'storage.account', reason: 'Keep fixture checkpoints.', scope: { enabled: true },
};

describe('bundled plugin manifest assets', () => {
  it('refuses optional host access, which no installation review can grant to a bundled plugin', () => {
    expect(() => renderCliBundledPluginManifestAssets({ pluginPackages: bundled({ required: [], optional: [account] }) }))
      .toThrow(/fixture\.read.*declare it as required/u);
  });

  it('publishes the same access when it is required', () => {
    expect(renderCliBundledPluginManifestAssets({ pluginPackages: bundled({ required: [account], optional: [] }) })).toHaveLength(1);
  });
});
