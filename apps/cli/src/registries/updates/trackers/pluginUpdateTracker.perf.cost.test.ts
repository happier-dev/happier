import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { persistInstallationStateRevision, type PluginInstallationStateRecord } from '@/plugins/store/registry/generationStore';
import { readPluginRegistryCommitRecord, replacePluginRegistryCommitRecord } from '@/plugins/store/registry/commitRecord';
import type { PluginStateFileV1, PluginStateRecord } from '@/plugins/store/state';
import * as currentStateMod from '@/plugins/store/registry/currentState';
import { createPluginRegistryUpdateTracker } from './pluginUpdateTracker';
import { createRegistryUpdateCheck } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('W27-F CLI plugin & registry update tracker cost contracts', () => {
  it('checks N installed plugins concurrently without re-reading the plugin state store twice', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'w27f-plugin-tracker-'));
    roots.push(happyHomeDir);
    const realStore = currentStateMod.createPluginRegistryStateStore({ happyHomeDir });
    const ids = Array.from({ length: 6 }, (_, index) => `acme.plugin-${index}`);
    await realStore.initialize();

    const catalog: PluginStateFileV1 = {
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: Object.fromEntries(ids.map((pluginId): [string, PluginStateRecord] => [pluginId, {
        source: { kind: 'package', locator: pluginId, trustPolicy: 'prompt', installPolicy: 'managed_install', resolvedPath: '/installed', manifestPath: '/installed/plugin.json' },
        install: {
          mode: 'managed_install',
          manifestVersion: '1.0.0',
          updatePolicy: 'allowed',
          trust: { pluginId, state: 'trusted', approvedAtMs: 1, distribution: { kind: 'npm', packageName: pluginId, registryOrigin: 'https://registry.npmjs.org' } },
        },
        state: { enabled: true },
        compatibility: { status: 'compatible', diagnostics: [] },
      }])),
    };

    const current = (await readPluginRegistryCommitRecord(realStore.paths))!;
    const installationState = await persistInstallationStateRevision({
      paths: realStore.paths,
      state: {
        t: 'happier_plugin_installations_v1',
        schemaVersion: 1,
        revisionId: 'w27f-tracker-fixture',
        createdAtMs: 1,
        rollbackRetention: [],
        runtimeCatalog: catalog,
        plugins: Object.fromEntries(Object.entries(catalog.plugins).map(([id, entry]) => [id, {
          enabled: true,
          trust: entry.install.trust,
          source: { distribution: entry.install.trust!.distribution },
          updatePolicy: 'allowed',
          optionalAccess: [],
        } satisfies PluginInstallationStateRecord])),
      },
    });
    await replacePluginRegistryCommitRecord({
      paths: realStore.paths,
      expectedCurrent: current,
      next: { ...current, revision: current.revision + 1, baseRevision: current.revision, installationState },
    });

    let storeReads = 0;
    const origCreate = currentStateMod.createPluginRegistryStateStore;
    const storeSpy = vi.spyOn(currentStateMod, 'createPluginRegistryStateStore').mockImplementation((opts) => {
      const store = origCreate(opts);
      const origRead = store.read.bind(store);
      return {
        ...store,
        read: async () => {
          storeReads += 1;
          return origRead();
        },
      };
    });

    let inFlight = 0;
    let peakInFlight = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>(resolve => { releaseBarrier = resolve; });
    try {
      const tracker = createPluginRegistryUpdateTracker({
        happyHomeDir,
        createNpmClient: () => ({
          getJson: async ({ url }) => {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            if (inFlight >= ids.length) {
              releaseBarrier();
            } else {
              await Promise.race([barrier, new Promise(resolve => setTimeout(resolve, 150))]);
            }
            try {
              const pluginId = decodeURIComponent(new URL(url).pathname.slice(1));
              return {
                name: pluginId,
                versions: {
                  '1.1.0': {
                    name: pluginId,
                    version: '1.1.0',
                    happier: {
                      compatibilityProjection: {
                        version: 1,
                        manifest: {
                          schemaVersion: 2,
                          id: pluginId,
                          version: '1.1.0',
                          displayName: pluginId,
                          engines: { happier: '>=0.0.0' },
                          runtime: { apiVersion: 1 },
                          contributes: {},
                        },
                        uiArtifacts: { version: 2, entries: [] },
                      },
                    },
                    dist: {
                      integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
                      tarball: 'https://registry.npmjs.org/plugin.tgz',
                    },
                  },
                },
              };
            } finally {
              inFlight -= 1;
            }
          },
        }),
      });

      const listed = await tracker.list();
      const checked = await tracker.check!(listed);
      expect(checked.size).toBe(ids.length);
      for (const id of ids) {
        expect(checked.get(id)).toEqual({ state: 'update_available', latest: { kind: 'version', version: '1.1.0' } });
      }
      // Cost contracts: single store read across list()+check(), and overlapped npm checks instead of serial loop.
      expect(storeReads).toBe(1);
      expect(peakInFlight).toBe(ids.length);
    } finally {
      storeSpy.mockRestore();
    }
  });

  it('indexes projected sources in O(N + S) instead of scanning sources linearly per tracked item', async () => {
    let sourceIdReads = 0;
    const sources = Array.from({ length: 20 }, (_, i) => {
      const id = `src-${i}`;
      const desc = {
        title: `Source ${i}`,
        format: 'happier-catalog' as const,
        kinds: ['skill' as const],
        url: `https://example.test/s-${i}.json`,
        enabled: true,
        addedAt: 1,
        origin: { kind: 'user' as const },
        removable: true,
      };
      Object.defineProperty(desc, 'id', {
        enumerable: true,
        get() {
          sourceIdReads += 1;
          return id;
        },
      });
      return desc as unknown as import('@happier-dev/protocol/registries').RegistrySourceDescriptorV1;
    });

    const items = Array.from({ length: 40 }, (_, i) => ({
      key: `skill-${i}`,
      provenance: {
        sourceId: `src-${i % 20}`,
        format: 'happier-catalog' as const,
        sourceUrl: `https://example.test/s-${i % 20}.json`,
        itemId: `item-${i}`,
        ref: { kind: 'version' as const, version: '1.0.0' },
        importedAt: 1,
      },
      source: sources[i % 20],
    }));

    const check = createRegistryUpdateCheck({
      trackers: [{
        kind: 'skill',
        list: async () => items,
        record: async () => {},
      }],
      ctx: {
        http: {
          fetchText: async () => {
            throw new Error('offline');
          },
        },
      } as unknown as Parameters<typeof createRegistryUpdateCheck>[0]['ctx'],
      readSources: async () => sources,
    });

    const result = await check.checkNow();
    expect(result.results).toHaveLength(40);
    // O(N + S) map indexing in registryUpdateTracker eliminates the 1,200+ O(N * S) .some()/.find() scans
    // (BEFORE: 1,680 total reads including protocol's checkRegistryUpstreamV1; AFTER: 480 total reads).
    expect(sourceIdReads).toBeLessThan(600);
  });
});
