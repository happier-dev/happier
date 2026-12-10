import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsControl = vi.hoisted(() => ({
  active: false,
  inFlight: 0,
  maxInFlight: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      if (fsControl.active && String(args[0]).endsWith('Local State')) {
        fsControl.inFlight += 1;
        if (fsControl.inFlight > fsControl.maxInFlight) fsControl.maxInFlight = fsControl.inFlight;
        await new Promise((r) => setTimeout(r, 15));
        try {
          return await actual.readFile(...args);
        } finally {
          fsControl.inFlight -= 1;
        }
      }
      return actual.readFile(...args);
    }),
  };
});

import { createBrowserExtensionService } from './service';
import { chromiumProfiles } from '../profiles/chromiumCookieSource';

const dirs: string[] = [];
afterEach(async () => {
  fsControl.active = false;
  fsControl.inFlight = 0;
  fsControl.maxInFlight = 0;
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('Daemon browser extensions service & chromiumCookieSource W75 perf cost contract', () => {
  it('browser.extensions.list queries all profiles concurrently and avoids O(E^2) directory includes', async () => {
    let listInFlight = 0;
    let maxListInFlight = 0;
    let includesCalls = 0;
    const profiles = Array.from({ length: 5 }, (_, i) => ({
      profileId: `profile-${i}`,
      displayName: `Profile ${i}`,
    }));
    const extDirs = Array.from({ length: 20 }, (_, j) => `/ext/dir-${j}`);
    const trackedDirs = new Proxy(extDirs, {
      get(target, prop, receiver) {
        if (prop === 'includes') {
          return (...args: Parameters<typeof target.includes>) => {
            includesCalls += 1;
            return target.includes(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const service = createBrowserExtensionService({
      profileStore: {
        listPersistentProfiles: async () => profiles,
        async listExtensions(profileId: string) {
          listInFlight += 1;
          if (listInFlight > maxListInFlight) maxListInFlight = listInFlight;
          await new Promise((r) => setTimeout(r, 15));
          listInFlight -= 1;
          return {
            ok: true as const,
            extensions: extDirs.map((directory, idx) => ({
              id: `${profileId}-${idx}`,
              name: `Ext ${idx}`,
              version: '1.0',
              enabled: true,
              source: { kind: 'unpacked' as const, directory },
              directory,
              permissions: [],
              hostPermissions: [],
            })),
          };
        },
      } as never,
      runtime: {
        getProfileRuntime: () => ({ active: true, extensionDirectories: trackedDirs }),
        openView: async () => ({ v: 1, commandId: 'c', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] }),
      },
    });
    const listed = await service.execute('browser.extensions.list', { machineId: 'm1' });
    expect(listed.status).toBe('ready');
    expect(maxListInFlight).toBeGreaterThanOrEqual(4);
    expect(includesCalls).toBe(0);
  });

  it('chromiumProfiles reads Local State across all 4 Chromium vendors concurrently', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-chrome-w75-'));
    dirs.push(home);
    for (const rel of [['google-chrome'], ['chromium'], ['microsoft-edge'], ['BraveSoftware', 'Brave-Browser']]) {
      const dir = join(home, '.config', ...rel);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'Local State'),
        JSON.stringify({ profile: { info_cache: { Default: { name: 'Default' } } } }),
        'utf8',
      );
    }
    fsControl.active = true;
    const found = await chromiumProfiles({ homeDirectory: home, platform: 'linux' });
    expect(found).toHaveLength(4);
    expect(fsControl.maxInFlight).toBe(4);
  });
});
