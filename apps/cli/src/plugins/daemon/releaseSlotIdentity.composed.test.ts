import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { createPluginCompatibilityProjectionV1, PluginManifestV2Schema } from '@happier-dev/protocol';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { expect, it } from 'vitest';

import { createTestNpmTarball, sriSha512 } from '@/plugins/distribution/testkit/npmTarball';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createDaemonArchivePluginChangePreparer } from './archiveChangePreparer';
import { createDaemonPluginChangeService } from './changeService';
import { prepareInstallationOnly } from './installationPreparation.testkit';
import { createDaemonNpmPluginChangePreparer } from './npmChangePreparer';

async function makePortableArchive(actionId: string) {
  const account = { artifactId: 'account', exportName: 'activate' };
  const execution = { target: 'account', account };
  const pluginId = 'acme.portable-slots';
  const manifest = createPluginManifestV2Fixture({
    id: pluginId,
    version: '1.0.0',
    entrypoints: {},
    contributes: {
      actions: [{ id: actionId, title: 'Read', scopes: ['global'], surfaces: ['cli'], dangerLevel: 'safe', execution }],
      resources: [{ id: 'read', source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'global', execution }],
    },
  });
  const relativePath = 'react-native/account/entry.cjs.bundle';
  const bundle = Buffer.from('exports.activate = () => {};');
  const generatedRoot = 'package/dist/happier-plugin-ui';
  const packageName = '@acme/portable-slots';
  const uiArtifacts = { version: 2, entries: [{
    artifactId: account.artifactId, tier: 'reactNative', entry: relativePath,
    files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bundle), byteSize: bundle.byteLength }],
    digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes: bundle }]),
    builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: [account.exportName] }, hostUiApiRange: '^1.0.0',
  }] } as const;
  const compatibilityProjection = createPluginCompatibilityProjectionV1({ manifest: PluginManifestV2Schema.parse(manifest), uiArtifacts });
  const archive = await createTestNpmTarball([
    { name: 'package/package.json', body: JSON.stringify({
      name: packageName, version: manifest.version, keywords: ['happier-plugin'],
      files: ['.happier-plugin', 'dist'], happier: { manifest: '.happier-plugin/plugin.json' },
    }) },
    { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(manifest) },
    { name: `${generatedRoot}/${relativePath}`, body: bundle },
    { name: `${generatedRoot}/ui-artifacts.json`, body: JSON.stringify(uiArtifacts) },
  ]);
  return { archive, packageName, pluginId, version: manifest.version, compatibilityProjection };
}

it.each([
  { distribution: 'archive', actionId: 'resources/read' },
  { distribution: 'npm', actionId: 'resources/read' },
  { distribution: 'archive', actionId: 'open' },
] as const)('resolves both portable contributions after a $distribution install with Action $actionId', async ({ distribution, actionId }) => {
  const { archive, packageName, pluginId, version, compatibilityProjection } = await makePortableArchive(actionId);
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-account-release-slots-'));
  const runtimeLifecycle = { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) };
  const prepareArchive = createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle });
  const registryOrigin = 'https://registry.npmjs.org';
  const prepareNpm = createDaemonNpmPluginChangePreparer({
    happyHomeDir, runtimeLifecycle,
    // These are the registry responses. Staging and verification consume the exact same bytes as the archive path.
    createClient: () => ({
      getJson: async () => ({
        name: packageName,
        'dist-tags': { latest: version },
        versions: { [version]: {
          name: packageName, version, happier: { compatibilityProjection },
          dist: { integrity: sriSha512(archive), tarball: `${registryOrigin}/@acme/portable-slots/-/portable-slots.tgz` },
        } },
      }),
      getBody: async () => ({ body: Readable.from([archive]), contentLength: archive.byteLength }),
    }),
  });
  const service = createDaemonPluginChangeService({
    prepare: prepareInstallationOnly(distribution === 'npm' ? prepareNpm : prepareArchive),
  });

  try {
    const locator = join(happyHomeDir, 'portable-slots.tgz');
    await writeFile(locator, archive);
    const review = await service.requestPluginChange(distribution === 'npm'
      ? { kind: 'installNpm', packageName, registryOrigin }
      : { kind: 'installArchive', locator });
    if (review.kind !== 'reviewRequired') throw new Error(`Expected review, received ${JSON.stringify(review)}`);
    await expect(service.decidePluginChange({
      pendingChangeId: review.pendingChangeId, decision: 'installAndTrust',
    })).resolves.toMatchObject({ kind: 'committed', pluginId });

    const store = createPluginRegistryStateStore({ happyHomeDir });
    const { releasePublications } = await store.readAvailabilityInventory();
    expect(releasePublications).toHaveLength(1);
    const { uiSlots, normalizedManifest } = releasePublications[0]!.facts;
    expect(normalizedManifest.contributes.actions.map(action => action.id)).toEqual([actionId]);
    expect(normalizedManifest.contributes.resources.map(resource => resource.id)).toEqual(['read']);
    expect(uiSlots).toHaveLength(6);
    for (const platform of ['web', 'ios', 'android']) {
      const ids = uiSlots.filter(slot => slot.platform === platform).map(slot => slot.contributionId);
      expect(ids).toContain(actionId);
      expect(new Set(ids).size).toBe(2);
      if (actionId === 'open') expect(ids).toContain('resources/read');
    }
    const [executable] = await store.readAccountExecutableSources([pluginId]);
    expect(executable?.artifacts[0]?.slots).toEqual(uiSlots);
  } finally {
    await service.shutdown();
    await rm(happyHomeDir, { recursive: true, force: true });
  }
});
