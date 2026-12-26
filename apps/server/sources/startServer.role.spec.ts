import { afterEach, describe, it, expect, vi } from 'vitest';
import { getServerRoleFromEnv } from './startServer';
import * as backends from './config/backends';
import { createStartServerHarness } from '@/testkit/startServerHarness';
import { createStartServerDbMocks, installStartServerDbModuleMock } from '@/testkit/startServerMocks';

const dbMocks = createStartServerDbMocks({ getDbProviderFromEnv: () => 'pglite' });
installStartServerDbModuleMock(dbMocks);
vi.mock('@/storage/redis/redis', () => {
  const subscriber = { status: 'connecting', on: () => {}, disconnect: () => {},
    subscribe: async () => 1, unsubscribe: async () => 1 };
  return { getRedisClient: () => ({ ping: async () => 'PONG', publish: async () => 1,
    duplicate: () => subscriber }) };
});

describe('getServerRoleFromEnv', () => {
  it('defaults to all when SERVER_ROLE is unset', () => {
    expect(getServerRoleFromEnv({})).toBe('all');
  });

  it('accepts api and worker', () => {
    expect(getServerRoleFromEnv({ SERVER_ROLE: 'api' })).toBe('api');
    expect(getServerRoleFromEnv({ SERVER_ROLE: 'worker' })).toBe('worker');
  });

  it('treats unknown values as all', () => {
    expect(getServerRoleFromEnv({ SERVER_ROLE: 'nope' })).toBe('all');
  });
});

describe('Growth worker lifecycle', () => {
  const harness = createStartServerHarness({
    HAPPIER_WORKER_ROLES: 'growth',
    HAPPIER_SOCKET_ADAPTER: 'redis-streams',
    REDIS_URL: 'redis://localhost:6379',
  });

  afterEach(harness.restore);

  it('owns one Growth worker until shutdown', async () => {
    dbMocks.reset();
    const { startServer } = await harness.importStartServerModule({ SERVER_ROLE: 'worker' });
    const { startGrowthWorker } = await import('@/app/workers/growthWorker');
    const { initiateShutdown } = await import('@/utils/process/shutdown');
    const { log } = await import('@/utils/logging/log');
    const running = startServer('light');
    try {
      await Promise.race([running, vi.waitFor(() => expect(log).toHaveBeenCalledWith('Ready'))]);
      expect(() => startGrowthWorker()).toThrow('Growth worker is already running');
    } finally {
      await initiateShutdown('test');
      await running;
    }
    const replacement = startGrowthWorker();
    await replacement.stop();
  });
});

describe('loading an all-in-one Home before it takes over', () => {
  // The replaced Home is already stopped when this one starts: a module first loaded there that an edit
  // broke leaves nobody answering.
  it('includes the Iroh start-up and every background worker', async () => {
    const startupModules = [
      '@/app/iroh/startup',
      '@/app/workers/hostedPresetWorker',
      '@/app/workers/homeMonitorWorker',
      '@/app/workers/growthWorker',
      '@/app/workers/deploymentWorker',
      '@/app/plugins/webhooks/homeDiscordGateway',
    ];
    // Loading these real graphs takes most of a Home start.
    const largeGraphs = ['@/app/presence/timeout', '@/app/auth/auth', '@/app/workers/serverRoleWork', '@/app/api/api'];
    const loaded = new Set<string>();
    vi.resetModules();
    for (const path of [...largeGraphs, ...startupModules]) {
      vi.doMock(path, () => { loaded.add(path); return {}; });
    }
    try {
      const { loadAllInOneServerModules } = await import('./startServer');
      await loadAllInOneServerModules('light');
      expect([...loaded]).toEqual(expect.arrayContaining(startupModules));
    } finally {
      for (const path of [...largeGraphs, ...startupModules]) vi.doUnmock(path);
      vi.resetModules();
    }
  });
});

describe('hosted worker roles', () => {
  it.each(['all', 'worker'])('selects only Growth in the %s process', SERVER_ROLE => {
    expect(backends.getHostedWorkerRolesFromEnv({ SERVER_ROLE, HAPPIER_WORKER_ROLES: ' growth ' }))
      .toEqual(new Set(['growth_worker']));
  });

  it('keeps the default workers and includes Growth when selection is unset', () => {
    expect(backends.getHostedWorkerRolesFromEnv({ SERVER_ROLE: 'worker' })).toEqual(new Set([
      'connection_worker', 'runtime_worker', 'monitor_worker', 'deployment_worker', 'growth_worker',
    ]));
  });

  it('never enables a worker in an API process or on a misspelled worker name', () => {
    expect(backends.getHostedWorkerRolesFromEnv({ SERVER_ROLE: 'api', HAPPIER_WORKER_ROLES: 'growth' }).size).toBe(0);
    expect(backends.getHostedWorkerRolesFromEnv({ HAPPIER_WORKER_ROLES: 'groth' }).size).toBe(0);
    expect(backends.getHostedWorkerRolesFromEnv({ HAPPIER_WORKER_ROLES: '' }).size).toBe(0);
    expect(backends.getHostedWorkerRolesFromEnv({ HAPPIER_WORKER_ROLES: 'monitor, growth' }))
      .toEqual(new Set(['monitor_worker', 'growth_worker']));
  });

  it('accepts short and full names in the same list', () => {
    expect(backends.getHostedWorkerRolesFromEnv({ HAPPIER_WORKER_ROLES: 'connection,runtime_worker,monitor' }))
      .toEqual(new Set(['connection_worker', 'runtime_worker', 'monitor_worker']));
  });
});
