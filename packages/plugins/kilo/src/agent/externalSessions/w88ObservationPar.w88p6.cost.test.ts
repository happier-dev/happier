import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  familyDirs: new Set<string>(),
  lstatPaths: [] as string[],
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      const target = String(args[0]);
      if (state.familyDirs.has(target)) {
        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        await new Promise((r) => setTimeout(r, 20));
        state.inFlight -= 1;
      }
      return await (actual.readdir as (...a: unknown[]) => Promise<unknown>)(...args);
    }),
    lstat: vi.fn(async (...args: Parameters<typeof actual.lstat>) => {
      state.lstatPaths.push(String(args[0]));
      return await actual.lstat(...args);
    }),
  };
});

import { findSession, observationFiles, resolveKiloStore } from './source.js';

const roots: string[] = [];
afterEach(async () => {
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.familyDirs.clear();
  state.lstatPaths.length = 0;
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Kilo observationFiles & findSession cost contract (W88-P6 W2)', () => {
  it('walks session, message, and part families concurrently and skips non-directory entries in findSession', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-kilo-'));
    roots.push(root);
    const dataDir = join(root, 'storage');
    for (const family of ['session', 'message', 'part']) {
      await mkdir(join(dataDir, family, 'proj1'), { recursive: true });
      await writeFile(join(dataDir, family, 'proj1', 'ses_target1.json'), JSON.stringify({
        id: 'ses_target1',
        version: '1.0.0',
        title: 'Test',
        directory: '/repo',
        time: { created: 1000, updated: 2000 },
      }));
    }
    for (let i = 0; i < 6; i += 1) {
      await writeFile(join(dataDir, 'session', `strayfile${i}`), 'not a dir');
    }

    const physicalRoot = await realpath(dataDir);
    for (const family of ['session', 'message', 'part']) {
      state.familyDirs.add(join(physicalRoot, family));
    }

    const store = await resolveKiloStore({ kind: 'kiloStorage', storageRoot: dataDir }, {});
    const signal = new AbortController().signal;

    const files = await observationFiles(store, signal);
    expect(files).toHaveLength(3);
    expect(state.maxInFlight).toBeGreaterThanOrEqual(3);

    state.lstatPaths.length = 0;
    const found = await findSession(store, 'ses_target1', signal);
    expect(found.id).toBe('ses_target1');
    const strayLstats = state.lstatPaths.filter((p) => p.includes('strayfile'));
    expect(strayLstats).toHaveLength(0);
  });
});
