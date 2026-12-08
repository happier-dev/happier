import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createProductBrowserSidecarControlAdapterFactory } from '../sidecar/productSource';
import { createBrowserProfileStore } from './store';

// Delay only the OS disk boundary; parsing, storage, and restoration remain real.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});
const disk = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
let root: string;
const createStore = () => createBrowserProfileStore({ storageRootDirectory: root,
  partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
beforeEach(async () => { root = await disk.mkdtemp(join(tmpdir(), 'browser-profile-reads-')); });
afterEach(async () => { vi.mocked(fs.readFile).mockImplementation(disk.readFile); await disk.rm(root, { recursive: true, force: true }); });
const saved = (profileId: string) => ({ profileId, storageMode: 'user' as const,
  owner: { kind: 'user' as const, id: 'person' } });
const page = (browserSessionId: string, profileId?: string) => BrowserOpenViewCommandV1Schema.parse({
  kind: 'openView', commandId: `open-${browserSessionId}`, browserSessionId, viewId: `view-${browserSessionId}`,
  target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test/' }, platform: 'web', focus: true, ...(profileId ? { profileId } : {}),
});
function delayRead(file: string, profileId: string) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reads: string[] = [];
  vi.mocked(fs.readFile).mockImplementation(async (...args) => {
    const path = String(args[0]);
    if (basename(path) === file) {
      const id = basename(dirname(path));
      reads.push(id);
      if (id === profileId) await gate;
    }
    return Reflect.apply(disk.readFile, undefined, args);
  });
  return { release, reads };
}

describe('browser profile disk read overlap', () => {
  it('starts sibling profile reads before the first finishes, retaining directory and warm insertion order', async () => {
    const previous = createStore();
    for (const id of ['a', 'b', 'warm']) await previous.registerPersistentProfile(saved(id));
    await disk.mkdir(previous.resolveProfileDirectory('missing'));
    const store = createStore();
    await store.loadPersistentProfile('warm');
    const delayed = delayRead('profile.json', 'a');
    const listing = store.listPersistentProfiles();
    try {
      await vi.waitFor(() => expect(delayed.reads).toContain('b'));
    } finally { delayed.release(); }
    expect((await listing).map(profile => profile.profileId)).toEqual(['warm', 'a', 'b']);
    expect(store.listProfiles().map(profile => profile.profileId)).toEqual(['warm', 'a', 'b']);
    expect(delayed.reads).not.toContain('warm');
    delayed.reads.length = 0;
    await store.listPersistentProfiles();
    expect(delayed.reads).toEqual(['missing']);
  });

  it('overlaps retained-page reads and preserves directory order, missing files, empty files and skipped links', async () => {
    const previous = createStore();
    const pages = [page('one'), page('two')];
    for (const command of pages) await previous.retainSessionPage(command);
    await disk.mkdir(previous.resolveProfileDirectory('missing'));
    await disk.mkdir(previous.resolveProfileDirectory('empty'));
    await disk.writeFile(join(previous.resolveProfileDirectory('empty'), 'session-page.json'), '');
    await disk.symlink(previous.resolveProfileDirectory('empty'), previous.resolveProfileDirectory('link'), 'junction');
    const directories = (await disk.readdir(join(root, 'profiles'), { withFileTypes: true })).filter(e => e.isDirectory());
    // Read the actual directory order rather than relying on platform sorting.
    const ordered = [];
    for (const entry of directories) {
      const text = await disk.readFile(join(root, 'profiles', entry.name, 'session-page.json'), 'utf8').catch(() => '');
      if (text) ordered.push(JSON.parse(text));
    }
    const delayed = delayRead('session-page.json', directories[0].name);
    const reading = createStore().readRetainedSessionPages();
    try { await vi.waitFor(() => expect(delayed.reads.length).toBe(directories.length)); }
    finally { delayed.release(); }
    expect(await reading).toEqual(ordered);
    expect(delayed.reads).not.toContain('link');
  });

  it('retains parse failures and directory/link validation without caching later profiles on failure', async () => {
    const previous = createStore();
    for (const id of ['a', 'b', 'c']) await previous.registerPersistentProfile(saved(id));
    await disk.writeFile(join(previous.resolveProfileDirectory('b'), 'profile.json'), '{');
    const store = createStore();
    await expect(store.listPersistentProfiles()).rejects.toBeInstanceOf(SyntaxError);
    expect(store.listProfiles().map(p => p.profileId)).toEqual(['a']);
    await disk.symlink(previous.resolveProfileDirectory('a'), previous.resolveProfileDirectory('link'), 'junction');
    await expect(store.loadPersistentProfile('link')).rejects.toBeInstanceOf(TypeError);
    await expect(store.loadPersistentProfile('../escape')).rejects.toBeInstanceOf(TypeError);
    await disk.writeFile(join(previous.resolveProfileDirectory('a'), 'session-page.json'), '{');
    await expect(store.readRetainedSessionPages()).rejects.toBeInstanceOf(SyntaxError);
    await disk.rm(join(root, 'profiles'), { recursive: true });
    expect(await createStore().listPersistentProfiles()).toEqual([]);
    expect(await createStore().readRetainedSessionPages()).toEqual([]);
  });

  it('overlaps restart profile reads and coalesces shared IDs before restoring retained views', async () => {
    const previous = createStore();
    for (const id of ['a', 'b']) await previous.registerPersistentProfile(saved(id));
    for (const command of [page('one', 'a'), page('two', 'a'), page('three', 'b')]) await previous.retainSessionPage(command);
    const delayed = delayRead('profile.json', 'a');
    const factory = createProductBrowserSidecarControlAdapterFactory({ platform: 'linux', profileStore: createStore(),
      resolveManagedCandidate: async () => ({ source: 'managedBrowserPackage', executablePath: '/fixture/chrome',
        discoveryKind: 'managedRuntime', available: true, provenance: { origin: 'managed_package',
          pinnedVersion: '127.0.6533.88', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } }),
    });
    const restoring = factory({ machineId: 'machine' });
    try { await vi.waitFor(() => expect(delayed.reads).toContain('b')); }
    finally { delayed.release(); }
    const result = await restoring;
    expect(delayed.reads.filter(id => id === 'a')).toHaveLength(1);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected restored adapter');
    for (const session of ['one', 'two', 'three']) {
      expect(result.adapter.listTerminalViews?.(session)).toMatchObject([{ browserSessionId: session,
        events: [{ reasonCode: 'daemon_restarted' }] }]);
    }
    await result.dispose?.();
  });
});
