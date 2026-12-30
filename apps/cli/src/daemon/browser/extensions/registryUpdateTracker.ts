import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { RegistryUpstreamCheckV1 } from '@happier-dev/protocol/registries';
import type { RegistryUpdateTrackerV1 } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';
import type { BrowserProfileStore } from '../profiles/store';
import { createConfiguredBrowserProfileStore } from '../profiles/configuredStore';
import { acquireBrowserExtension } from './acquisition';
import { resolveChromeForTestingVersionForExtension } from '@/packagedRuntime/installables/sourceAdapters/chromiumForTesting';

/** Profile inventory and native source versions participate in the Store's existing update lifecycle. */
export function createBrowserExtensionRegistryUpdateTracker(input: Readonly<{
  signal?: AbortSignal; profileStore?: BrowserProfileStore;
}> = {}): RegistryUpdateTrackerV1 {
  const store = input.profileStore ?? createConfiguredBrowserProfileStore();
  return {
    kind: 'browserExtension',
    async list(keys) {
      const items: Awaited<ReturnType<RegistryUpdateTrackerV1['list']>>[number][] = [];
      const selected = keys ? new Map<string, string[]>() : undefined;
      for (const key of keys ?? []) {
        let value: unknown;
        try { value = JSON.parse(key); } catch { continue; }
        if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || typeof value[1] !== 'string'
          || JSON.stringify(value) !== key) continue;
        // Use the profile owner's path decision before reaching its filesystem.
        try { store.resolveProfileDirectory(value[0]); } catch { continue; }
        const extensions = selected!.get(value[0]) ?? [];
        extensions.push(value[1]); selected!.set(value[0], extensions);
      }
      const profiles = selected ? (await Promise.all([...selected.keys()].map(id => store.loadPersistentProfile(id))))
        .filter(profile => profile !== null) : await store.listPersistentProfiles();
      input.signal?.throwIfAborted();
      const reports = await Promise.allSettled(profiles.map(async ({ profileId }) => ({
        profileId,
        result: await store.listExtensions(profileId, selected?.get(profileId)),
      })));
      input.signal?.throwIfAborted();
      for (const report of reports) {
        if (report.status === 'rejected') throw report.reason;
        const { profileId, result } = report.value;
        if (!result.ok) continue;
        const selectedForProfile = selected ? new Set(selected.get(profileId)) : undefined;
        items.push(...result.extensions.filter(extension => !selectedForProfile || selectedForProfile.has(extension.id)).map(extension => ({ key: JSON.stringify([profileId, extension.id]),
          installedVersion: extension.version,
          ...(extension.provenance ? { provenance: extension.provenance } : {}),
          ...(extension.upstream ? { upstream: extension.upstream } : {}) })));
      }
      return items;
    },
    async check(items) {
      const observations = new Map<string, RegistryUpstreamCheckV1>();
      const selected = new Map<string, string[]>();
      const parsedItems = items.map(item => {
        // Keys originate in list(), not from external input.
        const [profileId, extensionId] = JSON.parse(item.key) as [string, string];
        const ids = selected.get(profileId) ?? [];
        ids.push(extensionId);
        selected.set(profileId, ids);
        return { item, profileId, extensionId };
      });
      input.signal?.throwIfAborted();
      const profileEntries = await Promise.all([...selected.entries()].map(async ([profileId, ids]) => {
        const listed = await store.listExtensions(profileId, ids);
        const byId = listed.ok ? new Map(listed.extensions.map(value => [value.id, value])) : null;
        return [profileId, byId] as const;
      }));
      input.signal?.throwIfAborted();
      const extensionsByProfile = new Map(profileEntries);
      let chromeVersionPromise: Promise<string | null> | undefined;
      const getChromeVersion = (): Promise<string | null> => {
        chromeVersionPromise ??= resolveChromeForTestingVersionForExtension(input.signal).catch(error => {
          input.signal?.throwIfAborted();
          if (error instanceof Error && error.name === 'AbortError') throw error;
          return null;
        });
        return chromeVersionPromise;
      };
      const results = await Promise.all(parsedItems.map(async ({ item, profileId, extensionId }): Promise<readonly [string, RegistryUpstreamCheckV1]> => {
        input.signal?.throwIfAborted();
        const extension = extensionsByProfile.get(profileId)?.get(extensionId);
        if (!extension) {
          return [item.key, { state: 'unchecked', reason: { state: 'unreachable' } }];
        }
        let chromeVersion: string | undefined;
        if (extension.source.kind === 'webStore') {
          const resolved = await getChromeVersion();
          if (!resolved) {
            return [item.key, { state: 'unchecked', reason: { state: 'unreachable' } }];
          }
          chromeVersion = resolved;
        }
        const acquired = await acquireBrowserExtension({ source: extension.source,
          storageDirectory: join(store.resolveProfileDirectory(profileId), 'extensions', 'packages'),
          chromeVersion, existingDirectory: extension.directory, signal: input.signal });
        if (!acquired.ok) {
          input.signal?.throwIfAborted();
          return [item.key, { state: 'unchecked', reason: {
            state: acquired.errorCode === 'extension_acquisition_failed' ? 'unreachable' : 'invalid_source' } }];
        }
        try {
          input.signal?.throwIfAborted();
          return [item.key, acquired.extension.id !== extension.id
            ? { state: 'unchecked', reason: { state: 'invalid_source' } }
            : { state: acquired.extension.version === item.installedVersion ? 'current' : 'update_available',
              latest: { kind: 'version', version: acquired.extension.version } }];
        } finally {
          await rm(acquired.extension.directory, { recursive: true, force: true });
        }
      }));
      for (const [key, observation] of results) observations.set(key, observation);
      return observations;
    },
    async record(changes) {
      input.signal?.throwIfAborted();
      const parsed = changes.map(change => {
        const [profileId, extensionId] = JSON.parse(change.key) as [string, string];
        if (change.installedVersion === undefined) throw new Error('browser_extension_baseline_missing');
        return { profileId, extensionId, installedVersion: change.installedVersion, upstream: change.upstream };
      });
      await Promise.all(parsed.map(({ profileId, extensionId, installedVersion, upstream }) => (
        store.recordExtensionUpstream(profileId, extensionId, installedVersion, upstream)
      )));
    },
  };
}
