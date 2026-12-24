import { expect, it } from 'vitest';
import { HealthCheckSourceConfigV1Schema } from './healthCheckSourceV1.js';

it('refuses a health check that asks for the retired automatic investigation', () => {
  const config = (mode: string) => ({
    v: 1,
    subject: { kind: 'machineService', machineId: 'm1', serviceId: 'web' },
    investigation: { mode },
    checks: [{
      checkId: 'tcp',
      kind: { pluginId: 'happier.machine.services', localId: 'tcp' },
      binding: { kind: 'healthCheck' },
      config: { host: '127.0.0.1', port: 8080 },
      periodMs: 60_000,
      consecutiveFailuresBeforeAlerting: 1,
    }],
  });
  expect(HealthCheckSourceConfigV1Schema.safeParse(config('inbox')).success).toBe(true);
  expect(HealthCheckSourceConfigV1Schema.safeParse(config('auto_start')).success).toBe(false);
});
