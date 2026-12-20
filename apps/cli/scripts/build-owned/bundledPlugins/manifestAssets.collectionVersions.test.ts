import { describe, expect, it } from 'vitest';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { renderCliBundledPluginManifestAssets } from './manifestAssets.ts';

function collectionPlugin(schemaVersion: number, maxLength: number) {
  const parsed = ingestPluginManifestV2({
    schemaVersion: 2, id: 'happier.collection-fixture', version: '0.0.0', displayName: 'Collection fixture',
    hostAccess: { required: [{ id: 'fixture.rows', capability: 'storage.account', reason: 'Keep fixture rows.', scope: { enabled: true } }], optional: [] },
    contributes: { accountCollections: [{
      id: 'rows', schemaVersion, serverReadable: ['id'], identityFields: [], indexes: [],
      readableSchemaVersions: schemaVersion > 1 ? [1] : [],
      migrations: schemaVersion > 1 ? [{ id: 'rows-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2 }] : [],
      schema: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string', maxLength } } },
    }] },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return [{
    pluginId: parsed.manifest.id, pluginPackageId: 'collection-fixture',
    packageName: '@happier-dev/plugins-collection-fixture', packageVersion: '0.0.0',
    manifest: parsed.manifest,
  }];
}

describe('bundled plugin manifest assets: Account Collection versions', () => {
  // The committed asset is the published contract an Account may already hold.
  const [published] = renderCliBundledPluginManifestAssets({ pluginPackages: collectionPlugin(1, 64), readPublishedAsset: () => null });
  const readPublishedAsset = () => Buffer.from(published!.out);

  it('refuses a changed contract at its published schemaVersion and names the fix', () => {
    expect(() => renderCliBundledPluginManifestAssets({ pluginPackages: collectionPlugin(1, 128), readPublishedAsset }))
      .toThrow(/'rows' at its published schemaVersion 1.*Bump its schemaVersion and add a migration from 1/u);
  });

  it('publishes an unchanged contract and a bumped one', () => {
    expect(renderCliBundledPluginManifestAssets({ pluginPackages: collectionPlugin(1, 64), readPublishedAsset })).toHaveLength(1);
    expect(renderCliBundledPluginManifestAssets({ pluginPackages: collectionPlugin(2, 128), readPublishedAsset })).toHaveLength(1);
  });
});
