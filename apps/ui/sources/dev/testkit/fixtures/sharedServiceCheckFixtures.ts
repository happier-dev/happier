import { TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } from '@happier-dev/database-protocol';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { savedEnvironmentHealthResultsSchema } from '@happier-dev/plugins-machine-services/health-results';

type WatcherItem = ReturnType<typeof savedEnvironmentHealthResultsSchema.parse>['items'][number];
type Sample = NonNullable<WatcherItem['retained']>['result'];

const MINUTE = 60_000;
const DAY = 86_400_000;
const HTTP = { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' } as const;

/**
 * One saved check exactly as its watcher answers an Environment member (`happier.machine-services` read): name, kind
 * and retained observations, and nothing about what it opens, why it fails or who it alerts.
 */
export function createSharedHealthItemFixture(input: Readonly<{
  id: string; triggerId: string; now: number; name?: string; kind?: 'http' | 'keyFlow'; enabled?: boolean;
  state: 'up' | 'down' | 'never';
}>): WatcherItem {
  const measured = input.kind === 'keyFlow';
  const sample = (index: number, count: number): Sample => {
    const age = count - 1 - index;
    const failing = input.state === 'down' && age < 6;
    const observedAt = input.now - age * MINUTE;
    const value = Math.round(150 + 45 * Math.sin(index * 1.7) + 20 * Math.sin(index * 0.6));
    if (measured) return { status: failing ? 'degraded' : 'up', observedAt, latencyMs: failing ? 1420 : value * 2,
      measurements: { measure: 'p95', unit: 'ms', value: failing ? 1420 : value * 2, errorRate: failing ? 0.024 : 0.002, requestCount: 140,
        basis: 'metric_points', producers: [{ serviceName: 'billing-api' }], window: { since: observedAt - 10 * MINUTE, until: observedAt },
        completeness: 'complete', reasons: [] } };
    return { status: failing ? 'down' : 'up', observedAt, ...(failing ? {} : { latencyMs: value }) };
  };
  const recentResults = Array.from({ length: 60 }, (_, index) => sample(index, 60));
  const today = Math.floor(input.now / DAY) * DAY;
  const down = input.state === 'down';
  return {
    automationId: `shared-${input.id}`, triggerId: input.triggerId, checkId: input.id, enabled: input.enabled ?? true,
    ...(input.name ? { name: input.name } : {}), kind: measured ? TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 : HTTP,
    ...(input.state === 'never' ? {} : { retained: {
      result: recentResults.at(-1)!, recentResults, recentResultsCoverage: 'complete',
      failingSince: down ? input.now - 5 * MINUTE : null, failureStreak: down ? 6 : 0,
      history: { lastObservedAt: input.now, uptimePercent: down ? 98.7 : 99.96, days: Array.from({ length: 25 }, (_, index) => ({
        dayStartAt: today - (24 - index) * DAY, up: 1440, down: down && index > 22 ? 12 : 0, degraded: 0, unknown: 0,
        uptimePercent: down && index > 22 ? 99.2 : 100 })) },
    } }),
  };
}
