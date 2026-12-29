import { basename } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';
import { createEnvKeyScope } from '@/testkit/env/envScope';

const keys = ['HAPPIER_TAILSCALE_BIN', 'HAPPIER_STACK_TAILSCALE_BIN'];
const env = createEnvKeyScope(keys);
beforeEach(() => env.patch(Object.fromEntries(keys.map(key => [key, undefined]))));
afterEach(() => {
  env.restore();
  tailscaleOs.virtualPaths = undefined;
});

const tailscaleOs = vi.hoisted(() => ({
  mode: null as string | null,
  virtualPaths: undefined as ((path: string) => number) | undefined,
}));

export { tailscaleOs };

// These suites own their native inputs, even on a worker running Tailscale.
vi.mock('@/processes/census/processCensus', async importOriginal => {
  const actual = await importOriginal<typeof import('@/processes/census/processCensus')>();
  return { ...actual, readProcessCensus: async (...args: Parameters<typeof actual.readProcessCensus>) => {
    const census = await actual.readProcessCensus(...args);
    return census.status === 'ok' ? { ...census, rows: census.rows.filter(row => row.name !== 'tailscaled') } : census;
  } };
});
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual,
    mkdtemp: vi.fn(actual.mkdtemp),
    open: vi.fn(actual.open),
    // Writable, so a journey can add its own native answers on top.
    realpath: vi.fn(async (...args: Parameters<typeof actual.realpath>) =>
      tailscaleOs.virtualPaths ? args[0] : Reflect.apply(actual.realpath, undefined, args)),
    access: async (...args: Parameters<typeof actual.access>) => {
      if (typeof args[0] === 'string' && ['tailscale', 'Tailscale'].includes(basename(args[0]))) {
        throw Object.assign(new Error('Tailscale CLI not installed'), { code: 'ENOENT' });
      }
      return Reflect.apply(actual.access, undefined, args);
    },
    lstat: vi.fn(async (...args: Parameters<typeof actual.lstat>) => {
      if (args[0] !== '/run/tailscale/tailscaled.sock') {
        return tailscaleOs.virtualPaths && typeof args[0] === 'string'
          ? Object.assign(await actual.lstat('.'), { mode: 0o040000 | tailscaleOs.virtualPaths(args[0]) })
          : Reflect.apply(actual.lstat, undefined, args);
      }
      if (tailscaleOs.mode === null || tailscaleOs.mode === 'EACCES') {
        throw Object.assign(new Error('Tailscale socket lookup failed'), { code: tailscaleOs.mode ?? 'ENOENT' });
      }
      return { isSocket: () => tailscaleOs.mode !== 'notSocket' };
    }),
  };
});
