import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserExtensionService } from './service';
import { createBrowserExtensionRegistryUpdateTracker } from './registryUpdateTracker';
import { createRegistryUpdateCheck } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';
import { createCliRegistryUpdateCheck } from '../../../registries/updates/createCliRegistryUpdateCheck';
import { createConfiguredBrowserProfileStore } from '../profiles/configuredStore';
import { reloadConfiguration } from '@/configuration';
import type { RegistryHttpV1 } from '@happier-dev/protocol/registries';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile), readdir: vi.fn(actual.readdir) };
});

describe('browser extension updates through the registry tracker', () => {
  it('records a profile-qualified version observation without applying an update', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-extension-tracker-'));
    const source = join(root, 'source');
    await mkdir(source);
    const manifest = { manifest_version: 3, name: 'Tracker fixture', version: '1.0', permissions: ['storage'] };
    await writeFile(join(source, 'manifest.json'), JSON.stringify(manifest));
    const store = createBrowserProfileStore({ storageRootDirectory: root,
      partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    const service = createBrowserExtensionService({ profileStore: store });
    const provenance = { sourceId: 'extensions', format: 'happier-catalog' as const,
      sourceUrl: 'https://example.test/extensions.json', itemId: 'fixture', importedAt: 1,
      ref: { kind: 'content' as const, digest: 'sha256:' + 'a'.repeat(64) } };
    const unused = async (): Promise<never> => { throw new Error('Unpacked extension checks do not make HTTP requests'); };
    const http: RegistryHttpV1 = { getJson: unused, getText: unused, getBytes: unused };
    try {
      const result = await service.execute('browser.extensions.install', { machineId: 'machine', profileId: 'personal',
        source: { kind: 'unpacked', directory: source }, provenance,
        reviewedPermissions: { version: '1.0', permissions: ['storage'], hostPermissions: [] } });
      expect(result).toMatchObject({ status: 'updated' });
      const installed = await store.listExtensions('personal');
      if (!installed.ok) throw new Error('Expected installed extension');
      const extension = installed.extensions[0];
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ ...manifest, version: '2.0', permissions: ['storage', 'tabs'] }));
      const check = createRegistryUpdateCheck({ trackers: [createBrowserExtensionRegistryUpdateTracker({ profileStore: store })],
        ctx: { http }, readSources: async () => [] });
      expect(await check.checkNow({ kind: 'browserExtension' })).toMatchObject({ results: [{ kind: 'browserExtension',
        key: JSON.stringify(['personal', extension.id]), upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }] });
      expect(await store.listExtensions('personal')).toMatchObject({ ok: true, extensions: [{ id: extension.id, version: '1.0',
        upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }] });
      // Discovery leaves neither a staged package nor an unreviewed permission grant behind.
      expect(await readdir(join(store.resolveProfileDirectory('personal'), 'extensions', 'packages'))).toHaveLength(1);
      expect(await service.execute('browser.extensions.update', { machineId: 'machine', profileId: 'personal',
        extensionId: extension.id, expectedVersion: '2.0' })).toMatchObject({ status: 'needs_review',
          review: { version: '2.0', permissions: ['storage', 'tabs'], hostPermissions: [] } });
      expect(await store.listExtensions('personal')).toMatchObject({ ok: true, extensions: [{ version: '1.0' }] });
      expect(await service.execute('browser.extensions.update', { machineId: 'machine', profileId: 'personal',
        extensionId: extension.id, expectedVersion: '2.0',
        reviewedPermissions: { version: '2.0', permissions: ['storage', 'tabs'], hostPermissions: [] } }))
        .toMatchObject({ status: 'updated', entry: { extension: { version: '2.0' } } });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('checks verified Store packages only for the selected profile and retains the last good observation after an outage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-extension-store-tracker-'));
    const extensionId = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
    const bytes = await readFile(new URL('./fixtures/darkreader.crx', import.meta.url));
    let online = true;
    let downloads = 0;
    vi.stubGlobal('fetch', async (url: string | URL | Request) => {
      if (String(url).startsWith('https://googlechromelabs.github.io/')) {
        const version = '2089.2.0.1';
        const platforms = ['linux64', 'mac-arm64', 'mac-x64', 'win32', 'win64'];
        return Response.json({ channels: { Stable: { version, downloads: { chrome: platforms.map(platform => ({
          platform, url: `https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`,
        })) } } } });
      }
      downloads += 1;
      return online ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 503 });
    });
    const store = createBrowserProfileStore({ storageRootDirectory: root,
      partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    const service = createBrowserExtensionService({ profileStore: store });
    const forbidden = async (): Promise<never> => { throw new Error('A native check does not require Account registry sources'); };
    const http: RegistryHttpV1 = { getJson: forbidden, getText: forbidden, getBytes: forbidden };
    try {
      for (const profileId of ['personal', 'work']) {
        const request = { machineId: 'machine', profileId, source: { kind: 'webStore' as const, extensionId } };
        const review = await service.execute('browser.extensions.install', request);
        if (review.status !== 'needs_review') throw new Error('Expected actual Store manifest permission review');
        expect(await service.execute('browser.extensions.install', { ...request, reviewedPermissions: review.review }))
          .toMatchObject({ status: 'updated' });
      }
      const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      const recordPaths = ['personal', 'work'].map(profileId =>
        join(store.resolveProfileDirectory(profileId), 'extensions', 'records', `${extensionId}.json`));
      const started: string[] = [];
      let releaseFirstRead = () => {};
      const firstRead = new Promise<void>(resolve => { releaseFirstRead = resolve; });
      vi.mocked(readFile).mockImplementation(async (...args) => {
        const path = String(args[0]);
        if (recordPaths.includes(path)) started.push(path);
        if (path === recordPaths[0]) await firstRead;
        return actualFs.readFile(...args);
      });
      const selectedKeys = ['personal', 'work'].map(profileId => JSON.stringify([profileId, extensionId]));
      const listing = createBrowserExtensionRegistryUpdateTracker({ profileStore: store }).list(selectedKeys);
      try {
        await vi.waitFor(() => expect([...started].sort()).toEqual([...recordPaths].sort()));
      } finally {
        releaseFirstRead();
        try { await listing; } finally { vi.mocked(readFile).mockImplementation(actualFs.readFile); }
      }
      expect((await listing).map(item => item.key)).toEqual(selectedKeys);
      const work = await store.listExtensions('work');
      if (!work.ok) throw new Error('Expected installed work extension');
      const siblingId = 'a'.repeat(32);
      await store.setExtension('work', { ...work.extensions[0]!, id: siblingId,
        source: { kind: 'webStore', extensionId: siblingId } });
      downloads = 0;
      vi.mocked(readFile).mockClear();
      vi.mocked(readdir).mockClear();
      const check = createRegistryUpdateCheck({ trackers: [createBrowserExtensionRegistryUpdateTracker({ profileStore: store })],
        ctx: { http }, readSources: forbidden });
      const key = JSON.stringify(['work', extensionId]);
      expect(await check.checkNow({ kind: 'browserExtension', keys: [key] }))
        .toMatchObject({ results: [{ kind: 'browserExtension', key, upstream: { state: 'current' } }] });
      expect(downloads).toBe(1);
      expect(vi.mocked(readFile).mock.calls.filter(([path]) => String(path).startsWith(join(root, 'profiles', 'personal', 'extensions', 'records')))).toHaveLength(0);
      expect(vi.mocked(readFile).mock.calls.filter(([path]) => String(path) === join(root, 'profiles', 'work', 'extensions', 'records', `${siblingId}.json`))).toHaveLength(0);
      expect(vi.mocked(readdir).mock.calls.filter(([path]) => String(path) === join(root, 'profiles'))).toHaveLength(0);
      const current = await store.listExtensions('work');
      expect(current.ok && current.extensions.find(extension => extension.id === extensionId)).toMatchObject({ upstream: { state: 'current' } });
      const personal = await store.listExtensions('personal');
      if (!personal.ok) throw new Error('Expected other profile');
      expect(personal.extensions[0].upstream).toBeUndefined();
      online = false;
      expect(await check.checkNow({ kind: 'browserExtension', keys: [key] }))
        .toMatchObject({ results: [{ upstream: { state: 'unchecked', reason: { state: 'unreachable' } } }] });
      expect(await store.listExtensions('work')).toEqual(current);
      expect(await readdir(join(store.resolveProfileDirectory('work'), 'extensions', 'packages'))).toHaveLength(1);
      expect(await check.checkNow({ kind: 'browserExtension', keys: ['unknown'] })).toMatchObject({ results: [] });
      expect(downloads).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('records an unpacked update when the Web Store version list is unreachable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-extension-metadata-outage-'));
    const source = join(root, 'source');
    const manifest = { manifest_version: 3, name: 'Tracker fixture', version: '1.0' };
    vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', join(root, 'tools'));
    const metadata = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', metadata);
    try {
      await mkdir(source);
      await writeFile(join(source, 'manifest.json'), JSON.stringify(manifest));
      const store = createBrowserProfileStore({ storageRootDirectory: root,
        partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
      const service = createBrowserExtensionService({ profileStore: store });
      expect(await service.execute('browser.extensions.install', { machineId: 'machine', profileId: 'personal',
        source: { kind: 'unpacked', directory: source },
        reviewedPermissions: { version: '1.0', permissions: [], hostPermissions: [] } })).toMatchObject({ status: 'updated' });
      const installed = await store.listExtensions('personal');
      if (!installed.ok || !installed.extensions[0]) throw new Error('Expected installed extension');
      const unpacked = installed.extensions[0];
      const id = 'a'.repeat(32);
      const previouslyCurrent = { state: 'current' as const, latest: { kind: 'version' as const, version: '1.0' } };
      expect(await store.setExtension('personal', { ...unpacked, id, source: { kind: 'webStore', extensionId: id },
        upstream: previouslyCurrent })).toMatchObject({ ok: true });
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ ...manifest, version: '2.0' }));
      const unused = async (): Promise<never> => { throw new Error('Native extension checks do not read registry catalogs'); };
      const cancellation = new AbortController();
      const check = createRegistryUpdateCheck({
        trackers: [createBrowserExtensionRegistryUpdateTracker({ profileStore: store, signal: cancellation.signal })],
        ctx: { http: { getJson: unused, getText: unused, getBytes: unused } }, readSources: unused,
      });
      expect(await check.checkNow({ kind: 'browserExtension' })).toMatchObject({ results: expect.arrayContaining([
        { kind: 'browserExtension', key: JSON.stringify(['personal', id]), upstream: { state: 'unchecked', reason: { state: 'unreachable' } } },
        { kind: 'browserExtension', key: JSON.stringify(['personal', unpacked.id]), upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } },
      ]) });
      expect(metadata).toHaveBeenCalledWith(expect.stringContaining('last-known-good-versions-with-downloads.json'), expect.anything());
      expect(await store.listExtensions('personal')).toMatchObject({ ok: true, extensions: expect.arrayContaining([
        expect.objectContaining({ id, upstream: previouslyCurrent }),
        expect.objectContaining({ id: unpacked.id, version: '1.0',
          upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }),
      ]) });
      const cancelled = new DOMException('Request cancelled', 'AbortError');
      metadata.mockImplementationOnce(async () => {
        cancellation.abort(cancelled);
        throw cancelled;
      });
      await expect(check.checkNow({ kind: 'browserExtension' })).rejects.toBe(cancelled);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('registers native profile checks in the production CLI composition without fetching Account catalogs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-extension-composition-'));
    vi.stubEnv('HAPPIER_HOME_DIR', root);
    reloadConfiguration();
    vi.stubGlobal('fetch', async () => { throw new Error('Unpacked profile update checks must stay on the execution Machine'); });
    try {
      const source = join(root, 'source');
      await mkdir(source);
      const manifest = { manifest_version: 3, name: 'Composition fixture', version: '1.0' };
      await writeFile(join(source, 'manifest.json'), JSON.stringify(manifest));
      const store = createConfiguredBrowserProfileStore();
      const service = createBrowserExtensionService({ profileStore: store });
      expect(await service.execute('browser.extensions.install', { machineId: 'machine', profileId: 'personal',
        source: { kind: 'unpacked', directory: source },
        reviewedPermissions: { version: '1.0', permissions: [], hostPermissions: [] } }))
        .toMatchObject({ status: 'updated' });
      await writeFile(join(source, 'manifest.json'), JSON.stringify({ ...manifest, version: '2.0' }));
      const checker = createCliRegistryUpdateCheck({ credentials: { token: 'fixture-account', encryption: null },
        serverHttpBaseUrl: 'https://home.example.test' });
      expect(await checker.checkNow({ kind: 'browserExtension' })).toMatchObject({ results: [{ kind: 'browserExtension',
        upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }] });
      const reopened = createConfiguredBrowserProfileStore();
      await reopened.loadPersistentProfile('personal');
      expect(await reopened.listExtensions('personal'))
        .toMatchObject({ ok: true, extensions: [{ version: '1.0', upstream: { state: 'update_available' } }] });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      reloadConfiguration();
      await rm(root, { recursive: true, force: true });
    }
  });
});
