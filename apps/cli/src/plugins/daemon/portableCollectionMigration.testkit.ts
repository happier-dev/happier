import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  computePluginUiArtifactFileSetSha256DigestV1,
  computePluginUiArtifactSha256DigestV1,
  PluginUiArtifactsManifestV2Schema,
} from '@happier-dev/protocol/plugins/ui';

import { createTestNpmTarball } from '../distribution/testkit/npmTarball';
import { createPluginRegistryStateStore } from '../store/registry/currentState';
import { createDaemonArchivePluginChangePreparer } from './archiveChangePreparer';
import { createDaemonPluginChangeService } from './changeService';
import { prepareInstallationOnly } from './installationPreparation.testkit';

export function createPortableCollectionMigrationPackage(pluginId: string, version: string) {
  const artifactId = 'tasks-migration';
  const collectionId = 'tasks';
  const contributes = {
    accountCollections: [{
      id: collectionId,
      schemaVersion: 2,
      readableSchemaVersions: [1],
      schema: {
        type: 'object',
        properties: { id: { type: 'string', maxLength: 256 }, title: { type: 'string' } },
        required: ['id', 'title'],
        additionalProperties: false,
      },
      rowIdField: 'id',
      serverReadable: ['id', 'title'],
      indexes: [],
      uiQueries: [],
      relations: [],
      migrations: [{ id: 'tasks-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2 }],
      migrationArtifact: { artifactId, exportName: 'collectionMigrations' },
    }],
  };
  const manifest = {
    schemaVersion: 2,
    id: pluginId,
    version,
    displayName: 'Portable tasks',
    engines: { happier: '^0.3.0' },
    runtime: { apiVersion: 1 },
    entrypoints: { daemon: './dist/daemon.mjs' },
    contributes,
  };
  const entry = `react-native/${artifactId}/entry.cjs.bundle`;
  const manifestSource = JSON.stringify(manifest);
  const migrationsSource = `{ tasks: [{ id: 'tasks-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2,
    migrate: row => ({ id: row.id, title: row.label }) }] }`;
  const bytes = Buffer.from(`exports.collectionMigrations = () => ({
    manifest: ${manifestSource}, collectionMigrations: ${migrationsSource},
  });\n`);
  const generated = PluginUiArtifactsManifestV2Schema.parse({ version: 2, entries: [{
    artifactId,
    tier: 'reactNative',
    entry,
    files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
    digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]),
    builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: ['collectionMigrations'] },
    hostUiApiRange: '^1.0.0',
  }] });
  const entries = [
    { name: 'package/dist/happier-plugin-ui/ui-artifacts.json', body: JSON.stringify(generated) },
    { name: `package/dist/happier-plugin-ui/${entry}`, body: bytes },
  ];
  const daemonModule = `export const manifest = ${manifestSource};
export const collectionMigrations = ${migrationsSource};
export async function activate() {}
`;
  return { manifest, generated, graph: generated.entries[0]!, entries, bytes, collectionId, daemonModule };
}

export async function installPortableCollectionMigrationArchive(happyHomeDir: string) {
  const fixture = createPortableCollectionMigrationPackage('example.tasks', '2.0.0');
  const archivePath = join(happyHomeDir, 'tasks.tgz');
  await writeFile(archivePath, await createTestNpmTarball([
    { name: 'package/package.json', body: JSON.stringify({
      name: '@example/tasks',
      version: fixture.manifest.version,
      keywords: ['happier-plugin'],
      happier: { manifest: '.happier-plugin/plugin.json' },
      files: ['.happier-plugin', 'dist'],
    }) },
    { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(fixture.manifest) },
    { name: 'package/dist/daemon.mjs', body: fixture.daemonModule },
    ...fixture.entries,
  ]));
  const service = createDaemonPluginChangeService({
    prepare: prepareInstallationOnly(createDaemonArchivePluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: async () => ({ abort: async () => {}, adopt: async () => {} }) },
    })),
  });
  const requested = await service.requestPluginChange({ kind: 'installArchive', locator: archivePath });
  if (requested.kind !== 'reviewRequired') throw new Error(`Expected archive review, got ${JSON.stringify(requested)}`);
  const installed = await service.decidePluginChange({ pendingChangeId: requested.pendingChangeId, decision: 'installAndTrust' });
  if (installed.kind !== 'committed') throw new Error(`Expected committed archive, got ${JSON.stringify(installed)}`);
  const inventory = await createPluginRegistryStateStore({ happyHomeDir }).readAvailabilityInventory();
  return { ...fixture, inventory };
}
