import { mkdir, mkdtemp, realpath as actualRealpath, rm, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { directoriesAtDepth, newestChange } from './filesystem';
import { sessionFolders } from './sessionFolders';
import { caches } from './caches';
import { logs } from './logs';
import type { StorageCategoryContext } from './types';
import { createStoragePathComparator } from '../storagePath';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    readdir: vi.fn(actual.readdir),
    realpath: vi.fn(actual.realpath),
  };
});

const tempDirs: string[] = [];

async function createDir(prefix: string): Promise<string> {
  const dir = await actualRealpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

describe('W8-LOCAL-5: storage category discovery cost & bounded-parallel walk contracts', () => {
  afterEach(async () => {
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fsPromises.lstat).mockImplementation(actual.lstat);
    vi.mocked(fsPromises.readdir).mockImplementation(actual.readdir);
    vi.mocked(fsPromises.realpath).mockImplementation(actual.realpath);
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('sessionFolders skips realpath for allocations already discovered in managedRoot', async () => {
    const root = await createDir('happier-storage-w8-sessionfolders-');
    const happyHomeDir = join(root, 'home');
    const activeServerDir = join(happyHomeDir, 'servers', 'active');
    const managedRoot = join(activeServerDir, 'session-directories');
    await mkdir(managedRoot, { recursive: true });

    const allocations: StorageCategoryContext['allocations'][number][] = [];
    const sessions = [];
    for (let i = 0; i < 6; i += 1) {
      const dir = join(managedRoot, `session-dir-${i}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'file.txt'), `data-${i}`);
      allocations.push({
        allocationId: String(i).padStart(64, '0'),
        directory: dir,
        v: 1,
        origin: 'creation',
        sessionCreationTag: `creation-${i}`,
        operationId: null,
        sessionId: `session-${i}`,
      });
      sessions.push({
        sessionId: `session-${i}`,
        cwd: root,
        running: false,
        stoppedAt: 1_000,
      });
    }

    const context: StorageCategoryContext = {
      deps: {
        happyHomeDir,
        activeServerDir,
        tempRoot: join(root, 'tmp'),
      },
      now: 100_000,
      unusedBefore: 50_000,
      logRetentionDays: 7,
      inUse: { reliable: true, paths: [] },
      pathComparator: createStoragePathComparator(),
      sessions,
      projects: [],
      projectsAvailable: true,
      worktrees: [],
      allocations,
      modelPacks: [],
      recordings: [],
      temporaryFacts: [],
      isolationFacts: [],
      discoveryPaths: [managedRoot],
      discoveryIssues: [],
    };

    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const realpathCalls: string[] = [];
    vi.mocked(fsPromises.realpath).mockImplementation(async (...args) => {
      realpathCalls.push(String(args[0]));
      return actual.realpath(...args);
    });

    const items = await sessionFolders.items(context);
    expect(items).toHaveLength(6);
    // Before W8-LOCAL-5: realpath(managedRoot) was called 1 (entries) + 6 (allocations) = 7 times.
    // After W8-LOCAL-5: seenPaths deduplication runs before isCategoryPathInScope -> 1 call (entries only).
    const managedRootRealpathCalls = realpathCalls.filter((p) => p === managedRoot);
    expect(managedRootRealpathCalls).toHaveLength(1);
  });

  it('directoriesAtDepth(depth=1) avoids redundant leaf lstat and walks in parallel', async () => {
    const root = await createDir('happier-storage-w8-fs-');
    const names = ['a', 'b', 'c', 'd'];
    for (const name of names) {
      await mkdir(join(root, name), { recursive: true });
    }

    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let inFlightLstat = 0;
    let maxConcurrentLstat = 0;
    let leafLstatCount = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    vi.mocked(fsPromises.lstat).mockImplementation(async (...args) => {
      const target = String(args[0]);
      if (names.some((name) => target === join(root, name))) {
        leafLstatCount += 1;
        inFlightLstat += 1;
        maxConcurrentLstat = Math.max(maxConcurrentLstat, inFlightLstat);
        if (inFlightLstat === names.length) releaseBarrier();
        await Promise.race([barrier, new Promise<void>((resolve) => setTimeout(resolve, 40))]);
        inFlightLstat -= 1;
      }
      return actual.lstat(...args);
    });

    const dirs = await directoriesAtDepth(root, 1);
    expect(dirs).toEqual(names.map((name) => join(root, name)));
    expect(maxConcurrentLstat).toBe(names.length);
    // Before W8-LOCAL-5: 2 lstats per child (once in depth=1 loop, once in depth=0 base case) = 8.
    // After W8-LOCAL-5: 1 lstat per child = 4.
    expect(leafLstatCount).toBe(names.length);
  });

  it('newestChange walks directory children in parallel', async () => {
    const root = await createDir('happier-storage-w8-newest-');
    const names = ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt'];
    for (const name of names) {
      await writeFile(join(root, name), name);
    }

    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let inFlightLstat = 0;
    let maxConcurrentLstat = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    vi.mocked(fsPromises.lstat).mockImplementation(async (...args) => {
      const target = String(args[0]);
      if (names.some((name) => target === join(root, name))) {
        inFlightLstat += 1;
        maxConcurrentLstat = Math.max(maxConcurrentLstat, inFlightLstat);
        if (inFlightLstat === names.length) releaseBarrier();
        await Promise.race([barrier, new Promise<void>((resolve) => setTimeout(resolve, 40))]);
        inFlightLstat -= 1;
      }
      return actual.lstat(...args);
    });

    const newest = await newestChange(root);
    expect(typeof newest).toBe('number');
    expect(maxConcurrentLstat).toBe(names.length);
  });

  it('caches and logs walk independent roots/subdirectories in parallel', async () => {
    const root = await createDir('happier-storage-w8-caches-logs-');
    const happyHomeDir = join(root, 'home');
    await Promise.all([
      mkdir(join(happyHomeDir, 'cache', 'c1'), { recursive: true }),
      mkdir(join(happyHomeDir, 'tools', 't1'), { recursive: true }),
      mkdir(join(happyHomeDir, 'runtime', 'r1'), { recursive: true }),
      mkdir(join(happyHomeDir, 'logs', 'sub-a'), { recursive: true }),
      mkdir(join(happyHomeDir, 'logs', 'sub-b'), { recursive: true }),
      mkdir(join(happyHomeDir, 'logs', 'sub-c'), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(happyHomeDir, 'logs', 'sub-a', 'a.log'), 'a'),
      writeFile(join(happyHomeDir, 'logs', 'sub-b', 'b.log'), 'b'),
      writeFile(join(happyHomeDir, 'logs', 'sub-c', 'c.log'), 'c'),
    ]);

    const context: StorageCategoryContext = {
      deps: {
        happyHomeDir,
        activeServerDir: join(happyHomeDir, 'servers', 'active'),
        tempRoot: join(root, 'tmp'),
      },
      now: Date.now(),
      unusedBefore: 0,
      logRetentionDays: 7,
      inUse: { reliable: true, paths: [] },
      pathComparator: createStoragePathComparator(),
      sessions: [],
      projects: [],
      projectsAvailable: true,
      worktrees: [],
      allocations: [],
      modelPacks: [],
      recordings: [],
      temporaryFacts: [],
      isolationFacts: [],
      discoveryIssues: [],
    };

    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let inFlightLogSubdirReaddir = 0;
    let maxConcurrentLogSubdirReaddir = 0;
    let releaseLogBarrier!: () => void;
    const logBarrier = new Promise<void>((resolve) => {
      releaseLogBarrier = resolve;
    });

    vi.mocked(fsPromises.readdir).mockImplementation(async (...args) => {
      const target = String(args[0]);
      if (target.endsWith('/sub-a') || target.endsWith('/sub-b') || target.endsWith('/sub-c')) {
        inFlightLogSubdirReaddir += 1;
        maxConcurrentLogSubdirReaddir = Math.max(maxConcurrentLogSubdirReaddir, inFlightLogSubdirReaddir);
        if (inFlightLogSubdirReaddir === 3) releaseLogBarrier();
        await Promise.race([logBarrier, new Promise<void>((resolve) => setTimeout(resolve, 40))]);
        inFlightLogSubdirReaddir -= 1;
      }
      return actual.readdir(...args);
    });

    const logItems = await logs.items(context);
    expect(logItems.map((i) => i.title)).toEqual(['a.log', 'b.log', 'c.log']);
    expect(maxConcurrentLogSubdirReaddir).toBe(3);

    const cacheItems = await caches.items(context);
    expect(cacheItems.map((i) => i.title)).toEqual(['c1', 't1', 'r1']);
  });
});
