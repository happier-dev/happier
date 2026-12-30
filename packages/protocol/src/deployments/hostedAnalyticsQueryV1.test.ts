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

  it('limits version way operands to the hosted query and the ordinary funnel step shape', () => {
    const input = {
      serverId: base.serverId, environmentId: base.environmentId, testId: 'checkout', round: 1, allocationRevision: 1,
      enrollmentStartsAt: 1000, enrollmentEndsAt: 2000, evidenceEndsAt: 3000,
      state: 'stopped', mode: 'concurrent', gaps: [],
      versions: [{ version: 'a', share: 5000, needed: null }, { version: 'b', share: 5000, needed: null }],
      goal: { id: 'signup', kind: 'rate', direction: 'higher', unit: 'rate', windowMs: 1000, step: { event: 'signup' } },
      furtherGoals: [], limits: [],
    };
    const hosted = (detail: object) => ({ operation: 'versionComparison', input: { ...input, detail } });
    for (const detail of [{ kind: 'way' }, { kind: 'way', steps: null }, { kind: 'way', steps }]) {
      expect(HostedAnalyticsQueryInputV1Schema.safeParse(hosted(detail))).toMatchObject({ success: true, data: hosted(detail) });
    }
    for (const detail of [
      { kind: 'way', steps: [steps[0]] },
      { kind: 'way', steps: [...steps, { event: 'finish', label: 'Private label' }] },
      { kind: 'way', steps, funnelId: 'private' },
      { kind: 'breakdown', dimension: 'device', steps },
    ]) {
      expect(HostedAnalyticsQueryInputV1Schema.safeParse(hosted(detail)).success).toBe(false);
    }
    expect(TELEMETRY_ANALYTICS_SCHEMAS_V1.versionComparison.input.safeParse({ ...input, detail: { kind: 'way' } }).success).toBe(true);
    expect(TELEMETRY_ANALYTICS_SCHEMAS_V1.versionComparison.input.safeParse({ ...input, detail: { kind: 'way', steps } }).success).toBe(false);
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
