import { afterEach, describe, it, expect, vi } from 'vitest';
import { getServerRoleFromEnv } from './startServer';
import * as backends from './config/backends';
import { createStartServerHarness } from '@/testkit/startServerHarness';
import { createStartServerDbMocks, installStartServerCommonWiringMocks, installStartServerDbModuleMock } from '@/testkit/startServerMocks';

installStartServerCommonWiringMocks();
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

  it('accepts crawl submissions only while the growth worker is running', async () => {
    dbMocks.reset();
    const { startServer } = await harness.importStartServerModule({ SERVER_ROLE: 'worker' });
    const { runHostedGrowthSeoCrawl } = await import('@/app/workers/growthWorker');
    const { initiateShutdown } = await import('@/utils/process/shutdown');
    const { log } = await import('@/utils/logging/log');
    const job = {
      requesterAccountId: 'owner', siteId: 'site', crawlId: 'crawl', maxPages: 0,
      baseUrl: 'https://example.com', signal: new AbortController().signal,
    };

    await expect(runHostedGrowthSeoCrawl(job)).resolves.toEqual({ ok: false, error: 'growth_worker_unavailable' });
    const running = startServer('light');
    try {
      await Promise.race([running, vi.waitFor(() => expect(log).toHaveBeenCalledWith('Ready'))]);
      await expect(runHostedGrowthSeoCrawl(job)).resolves.toEqual({ ok: false, error: 'invalid_input' });
    } finally {
      await initiateShutdown('test');
      await running;
    }
    await expect(runHostedGrowthSeoCrawl(job)).resolves.toEqual({ ok: false, error: 'growth_worker_unavailable' });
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
