import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createRegistryHostV1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { createRegistryUpdateCheck } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';
import { createPluginRegistryUpdateTracker } from './pluginUpdateTracker';
import { pluginUpdateNpmMetadata, seedPluginUpdateChannels } from './pluginUpdateTracker.testkit';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
it('resolves N installed channels once per check and projects changed and current versions for Store review', async () => {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'plugin-tracker-')); roots.push(happyHomeDir);
  const ids = ['acme.one', 'acme.two', 'acme.three'];
  const store = await seedPluginUpdateChannels(happyHomeDir, ids.map((pluginId, index) => ({
    pluginId, version: index === 0 ? '1.1.0' : '1.0.0',
  })));
  let requests = 0;
  const tracker = createPluginRegistryUpdateTracker({ happyHomeDir, createNpmClient: () => ({ getJson: async ({ url }) => {
    requests++;
    return pluginUpdateNpmMetadata(url);
  } }) });
  const before = await store.read();
  const listed = await tracker.list();
  expect(requests).toBe(0);
  const checked = await tracker.check!(listed);
  expect(requests).toBe(ids.length);
  expect(checked.get(ids[0])).toEqual({ state: 'current', latest: { kind: 'version', version: '1.1.0' } });
  expect(checked.get(ids[1])).toEqual({ state: 'update_available', latest: { kind: 'version', version: '1.1.0' } });
  await tracker.record([]);
  expect(await store.read()).toEqual(before);
  await tracker.check!(await tracker.list([ids[1]]));
  expect(requests).toBe(ids.length + 1);
});

it('Check now returns the healthy update when an installed archive was deleted', async () => {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'plugin-tracker-archive-'));
  roots.push(happyHomeDir);
  const archive = join(happyHomeDir, 'installer.tgz');
  await writeFile(archive, 'original installer');
  await seedPluginUpdateChannels(happyHomeDir, [
    { pluginId: 'acme.archive', distribution: { kind: 'archive', source: { kind: 'localFile', canonicalPath: archive },
      integrity: `sha256-${Buffer.alloc(32).toString('base64')}` } },
    { pluginId: 'acme.healthy' },
  ]);
  await rm(archive);
  const tracker = createPluginRegistryUpdateTracker({ happyHomeDir,
    createNpmClient: () => ({ getJson: async ({ url }) => pluginUpdateNpmMetadata(url) }) });
  const unexpected = async () => { throw new Error('Unexpected catalog request'); };
  const http = { getJson: unexpected, getText: unexpected, getBytes: unexpected };
  const check = createRegistryUpdateCheck({ trackers: [tracker], ctx: { http }, readSources: async () => [] });
  const host = createRegistryHostV1({ host: 'node', http, readSources: async () => [], updates: check.checkNow });
  expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(await host.execute('registries.updates.check', {})).results)
    .toEqual([
      { kind: 'plugin', key: 'acme.archive', upstream: { state: 'unchecked', reason: { state: 'invalid_source' } } },
      { kind: 'plugin', key: 'acme.healthy', upstream: { state: 'update_available', latest: { kind: 'version', version: '1.1.0' } } },
    ]);
});
