import { describe, expect, it } from 'vitest';
import { createLumeNativeClient } from './nativeClient.js';
import { createLumeProvider } from './provider.js';

const unusedCommand = {
  exec: {
    run: async () => { throw new Error('unexpected command exec'); },
  },
  executable: { id: 'lume', version: '0.6.1', resolvedPath: '/usr/local/bin/lume' },
} as const;

describe('machine-lume performance cost contracts', () => {
  it('options() fetches the GHCR OCI manifest for the selected catalog image once instead of twice', async () => {
    const manifestFetches = new Map<string, number>();

    const native = createLumeNativeClient({
      baseUrl: 'http://127.0.0.1:7777',
      command: unusedCommand,
      fetch: async (input) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (url.hostname === 'ghcr.io' && url.pathname === '/token') {
          return Response.json({ token: 'public-pull-token' });
        }
        if (url.hostname === 'ghcr.io' && url.pathname === '/v2/trycua/macos/tags/list') {
          return Response.json({ name: 'trycua/macos', tags: ['26', '26-slim'] });
        }
        if (url.hostname === 'ghcr.io' && url.pathname === '/v2/trycua/macos-tahoe-cua/tags/list') {
          return Response.json({ name: 'trycua/macos-tahoe-cua', tags: [] });
        }
        if (url.hostname === 'ghcr.io' && url.pathname.includes('/manifests/')) {
          const key = url.pathname;
          manifestFetches.set(key, (manifestFetches.get(key) ?? 0) + 1);
          return Response.json({ annotations: { 'org.trycua.lume.disk-size': String(50 * 1024 ** 3) } });
        }
        if (url.pathname === '/lume/config/locations') {
          return Response.json([{ name: 'home' }]);
        }
        if (url.pathname === '/lume/vms') {
          return Response.json([]);
        }
        throw new Error(`Unexpected fetch: ${url.href}`);
      },
    });

    const provider = createLumeProvider({ native, observedAt: 1000 });
    await provider.options({
      cpu: 4,
      memoryBytes: 8 * 1024 ** 3,
      storage: 'home',
      image: { kind: 'catalog', id: 'ghcr.io/trycua/macos:26-slim' },
    });

    expect(manifestFetches.get('/v2/trycua/macos/manifests/26-slim')).toBe(1);
  });

  it('acquire() overlaps all 5 read-only preflight HTTP calls in one parallel wave', async () => {
    let inFlight = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const waitWave = () => new Promise<void>(resolve => {
      gates.push(resolve);
      if (gates.length === 5) {
        for (const release of gates.splice(0)) release();
      }
    });

    const preflightPaths = new Set([
      '/lume/host/status',
      '/lume/config/locations',
      '/lume/config',
      '/v2/trycua/macos/tags/list',
      '/v2/trycua/macos/manifests/26-slim',
    ]);

    const native = createLumeNativeClient({
      baseUrl: 'http://127.0.0.1:7777',
      command: unusedCommand,
      fetch: async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        const method = init?.method ?? 'GET';
        if (url.hostname === 'ghcr.io' && url.pathname === '/token') {
          return Response.json({ token: 'public-pull-token' });
        }
        if (method === 'GET' && preflightPaths.has(url.pathname)) {
          inFlight++;
          peak = Math.max(peak, inFlight);
          try {
            await Promise.race([waitWave(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
            if (url.pathname === '/lume/host/status') return Response.json({ version: '0.6.1' });
            if (url.pathname === '/lume/config/locations') return Response.json([{ name: 'home' }]);
            if (url.pathname === '/lume/config') return Response.json({ cachingEnabled: true });
            if (url.pathname === '/v2/trycua/macos/tags/list') return Response.json({ name: 'trycua/macos', tags: ['26-slim'] });
            if (url.pathname === '/v2/trycua/macos/manifests/26-slim') {
              return Response.json({ annotations: { 'org.trycua.lume.disk-size': String(50 * 1024 ** 3) } });
            }
          } finally {
            inFlight--;
          }
        }
        if (method === 'POST' && url.pathname === '/lume/pull') {
          return Response.json({ name: 'happier-managed-1', image: 'macos:26-slim' });
        }
        if (method === 'GET' && url.pathname === '/lume/vms/happier-managed-1') {
          return Response.json({
            name: 'happier-managed-1',
            locationName: 'home',
            status: 'stopped',
            os: 'macOS',
            cpuCount: 4,
            memorySize: 8 * 1024 ** 3,
            diskSize: { total: 50 * 1024 ** 3, allocated: 10 * 1024 ** 3 },
          });
        }
        if (method === 'GET' && url.pathname === '/lume/vms') {
          return Response.json([]);
        }
        if (method === 'POST' && url.pathname === '/lume/vms/happier-managed-1/run') {
          return new Response(null, { status: 202 });
        }
        throw new Error(`Unexpected fetch: ${method} ${url.href}`);
      },
    });

    const provider = createLumeProvider({ native, observedAt: 1000 });
    const result = await provider.acquire({
      cpu: 4,
      memoryBytes: 8 * 1024 ** 3,
      diskBytes: 50 * 1024 ** 3,
      storage: 'home',
      image: { kind: 'catalog', id: 'ghcr.io/trycua/macos:26-slim' },
    }, 'managed-1');

    expect(result).toMatchObject({ kind: 'bound' });
    expect(peak).toBe(5);
  });
});
