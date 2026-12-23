import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { readdirMock } = vi.hoisted(() => ({ readdirMock: vi.fn() }));
// Directory enumeration is an OS boundary; preserve the discovery owner.
vi.mock('node:fs/promises', async (importOriginal) => ({ ...await importOriginal<typeof import('node:fs/promises')>(), readdir: readdirMock }));
import { listKnownServiceDefinitionFiles } from './listKnownServiceDefinitionFiles.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeFileEntry(name: string) {
  return { name, isFile: () => true };
}

describe('service definition inventory enumeration', () => {
  beforeEach(() => {
    readdirMock.mockReset();
  });

  it('treats only missing directories as empty and propagates unreadable inventory', async () => {
    const params = { roots: [{ path: '/test', scope: 'user' }] } as const;
    for (const code of ['EACCES', 'EIO']) {
      const error = Object.assign(new Error(code), { code });
      readdirMock.mockRejectedValue(error);
      await expect(listKnownServiceDefinitionFiles(params)).rejects.toBe(error);
    }
    readdirMock.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
    await expect(listKnownServiceDefinitionFiles(params)).resolves.toEqual([]);
  });

  it('reads multiple discovery roots concurrently and preserves deterministic path ordering', async () => {
    let released = false;
    let inFlight = 0;
    let peakInFlight = 0;
    const gates = new Map<string, ReturnType<typeof createDeferred<void>>>();

    readdirMock.mockImplementation(async (rootPath: string) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        if (!released) {
          const gate = createDeferred<void>();
          gates.set(rootPath, gate);
          await gate.promise;
        }
        return rootPath === '/z-root'
          ? [fakeFileEntry('happier-daemon.z.service')]
          : [fakeFileEntry('happier-daemon.a.service')];
      } finally {
        inFlight -= 1;
      }
    });

    const listPromise = listKnownServiceDefinitionFiles({
      roots: [
        { path: '/z-root', scope: 'user' },
        { path: '/a-root', scope: 'system' },
      ],
    });

    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    const observedPeak = peakInFlight;
    released = true;
    // Resolve /z-root before /a-root to prove output ordering does not depend on completion order.
    gates.get('/z-root')?.resolve();
    gates.get('/a-root')?.resolve();

    const files = await listPromise;
    expect(files).toEqual([
      {
        path: join('/a-root', 'happier-daemon.a.service'),
        scope: 'system',
        kind: 'systemd-unit',
        label: 'happier-daemon.a',
      },
      {
        path: join('/z-root', 'happier-daemon.z.service'),
        scope: 'user',
        kind: 'systemd-unit',
        label: 'happier-daemon.z',
      },
    ]);
    expect(observedPeak).toBe(2);
  });

  it('propagates non-ENOENT partial root errors cleanly while ignoring ENOENT sibling roots', async () => {
    readdirMock.mockImplementation(async (rootPath: string) => {
      if (rootPath === '/missing') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (rootPath === '/present') return [fakeFileEntry('happier-daemon.default.service')];
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    });

    const withMissing = await listKnownServiceDefinitionFiles({
      roots: [
        { path: '/missing', scope: 'system' },
        { path: '/present', scope: 'user' },
      ],
    });
    expect(withMissing.map((file) => file.label)).toEqual(['happier-daemon.default']);

    await expect(listKnownServiceDefinitionFiles({
      roots: [
        { path: '/present', scope: 'user' },
        { path: '/denied', scope: 'system' },
      ],
    })).rejects.toMatchObject({ code: 'EACCES' });
  });
});
