import { describe, expect, it } from 'vitest';
import { HostedAnalyticsQueryInputV1Schema, HostedAnalyticsQueryResultV1Schema } from './hostedAnalyticsQueryV1.js';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from './telemetryAnalyticsV1.js';

it('preserves referral coverage through the hosted response with and without a timestamp', () => {
  const attribution = { since: 1000, until: 2000, observedEntries: 1, posts: [] };
  for (const coverage of [attribution, { ...attribution, lastEntryAt: 1234 }]) {
    const response = { ok: true, result: { rows: [], attribution: coverage } };
    expect(HostedAnalyticsQueryResultV1Schema.parse(response)).toEqual(response);
  }
});

describe('HostedAnalyticsQueryInputV1Schema funnel steps contract', () => {
  const base = {
    serverId: 'srv_test',
    environmentId: 'env_test',
    since: 1000,
    until: 2000,
  };
  const steps = [
    { event: '$pageview', propertyFilter: { key: 'path', value: '/pricing' } },
    { event: 'signup' },
  ];

  it('accepts explicit steps on hosted funnel queries without exposing funnel metadata', () => {
    const parsed = HostedAnalyticsQueryInputV1Schema.safeParse({
      operation: 'funnel',
      input: { ...base, steps },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.operation === 'funnel') {
      expect(parsed.data.input.steps).toEqual(steps);
    }
  });

  it('rejects supplying both steps and funnelId on hosted funnel queries', () => {
    expect(HostedAnalyticsQueryInputV1Schema.safeParse({
      operation: 'funnel',
      input: { ...base, funnelId: 'onboarding', steps },
    }).success).toBe(false);
  });

  it('rejects extra funnel metadata fields on hosted funnel queries', () => {
    expect(HostedAnalyticsQueryInputV1Schema.safeParse({
      operation: 'funnel',
      input: { ...base, steps, name: 'Secret Onboarding Name' },
    }).success).toBe(false);
  });

  it('keeps non-hosted collector funnelRead input unchanged and rejects steps', () => {
    expect(TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.input.safeParse({
      ...base,
      steps,
    }).success).toBe(false);
  });
});
