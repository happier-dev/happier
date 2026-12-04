import { describe, it, expect } from 'vitest';
import { getHostedWorkerRolesFromEnv, getServerRoleFromEnv } from './config/backends';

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

describe('hosted worker roles', () => {
  it.each(['all', 'worker'])('selects only Growth in the %s process', SERVER_ROLE => {
    expect(getHostedWorkerRolesFromEnv({ SERVER_ROLE, HAPPIER_WORKER_ROLES: ' growth ' }))
      .toEqual(new Set(['growth_worker']));
  });

  it('keeps the default workers and includes Growth when selection is unset', () => {
    expect(getHostedWorkerRolesFromEnv({ SERVER_ROLE: 'worker' })).toEqual(new Set([
      'connection_worker', 'runtime_worker', 'monitor_worker', 'deployment_worker', 'growth_worker',
    ]));
  });

  it('never enables a worker in an API process or on a misspelled worker name', () => {
    expect(getHostedWorkerRolesFromEnv({ SERVER_ROLE: 'api', HAPPIER_WORKER_ROLES: 'growth' }).size).toBe(0);
    expect(getHostedWorkerRolesFromEnv({ HAPPIER_WORKER_ROLES: 'groth' }).size).toBe(0);
    expect(getHostedWorkerRolesFromEnv({ HAPPIER_WORKER_ROLES: '' }).size).toBe(0);
  });

  it('accepts short and full names in the same list', () => {
    expect(getHostedWorkerRolesFromEnv({ HAPPIER_WORKER_ROLES: 'connection,runtime_worker,monitor' }))
      .toEqual(new Set(['connection_worker', 'runtime_worker', 'monitor_worker']));
  });
});
