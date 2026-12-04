import { describe, expect, it } from 'vitest';

import { AccountPlanResponseV1Schema, PlanPriceV1Schema, PlansConfigV1Schema, SupporterOfferV1Schema } from './accountPlanV1.js';
import { SupporterRecordFactsV1Schema } from './supporterV1.js';

const legacyResponse = {
  plan: null,
  limits: {
    sessionRetentionDays: null,
    subagentRetentionDays: null,
    toolOutputRetentionDays: null,
    pinnedSessions: null,
    artifactStorageBytes: null,
  },
  usage: { pinnedSessions: 0, artifactStorageBytes: null },
  supporter: { active: false, since: null, number: null, recurringSince: null },
  supporterRing: false,
};

describe('AccountPlanResponseV1Schema', () => {
  it('preserves a positive integer Supporter number preview', () => {
    const response = { ...legacyResponse, nextSupporterNumber: 42 };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    for (const nextSupporterNumber of [0, -1, 1.5]) {
      expect(AccountPlanResponseV1Schema.safeParse({ ...response, nextSupporterNumber }).success).toBe(false);
    }
  });

  it('preserves independent contributor and Wallet projections', () => {
    const response = {
      ...legacyResponse,
      contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' },
      walletAvailable: { apple: true, google: false },
    };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    expect(AccountPlanResponseV1Schema.parse({ ...response, contributor: null }).contributor).toBeNull();
  });

  it('preserves Discord availability while accepting legacy responses without it', () => {
    expect(AccountPlanResponseV1Schema.parse(legacyResponse)).toEqual(legacyResponse);
    for (const discordAvailable of [false, true]) {
      const response = { ...legacyResponse, discordAvailable };
      expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    }
  });


  it('preserves the Contributor edition and the backward-compatible detached-code facts', () => {
    const response = { ...legacyResponse, supporterKind: 'contributor' };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual(response);
    const facts = { number: 42, kind: null, grantedAt: 1, recurringActive: false, revokedAt: null };
    expect(SupporterRecordFactsV1Schema.parse(facts)).toEqual(facts);
    expect(SupporterRecordFactsV1Schema.parse({ ...facts, contributor: true })).toEqual({ ...facts, contributor: true });
  });
});

describe('Polar checkout product configuration', () => {
  it('accepts distinct monthly Always-On add-ons and rejects ambiguous product or plan configuration', () => {
    const managedProduct = '897b5f06-d925-45a8-8de7-af2815372d02';
    const monitorProduct = '2a5a58fd-7573-4f20-a071-fddaee55789e';
    const alwaysOn = {
      planId: 'pro',
      managedServers: { polarProductId: managedProduct, amountMinor: 417 },
      serverMonitors: { polarProductId: monitorProduct, amountMinor: 911 },
    };
    const config = {
      v: 1, graceDays: 0, teams: null, supporter: null, alwaysOn,
      plans: [{ id: 'pro', name: 'Pro', limits: legacyResponse.limits,
        prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
    };
    expect(PlansConfigV1Schema.parse(config).alwaysOn).toEqual(alwaysOn);
    expect(PlansConfigV1Schema.safeParse({ ...config, plans: [] }).success).toBe(false);
    expect(PlansConfigV1Schema.safeParse({ ...config, alwaysOn: { ...alwaysOn, serverMonitors: alwaysOn.managedServers } }).success).toBe(false);
  });

  it('accepts product IDs in server config and strips them from client offers', () => {
    const polarProductId = '897b5f06-d925-45a8-8de7-af2815372d02';
    const price = { interval: 'month', amountMinor: 500, currency: 'usd' };
    const supporter = {
      suggestedMonthlyMinor: 500, minimumMinor: 300, currency: 'usd',
      presets: { monthly: [500], once: [500] },
    };
    const config = PlansConfigV1Schema.parse({
      v: 1, graceDays: 0, teams: null,
      plans: [{ id: 'lite', name: 'Lite', limits: legacyResponse.limits, prices: [{ ...price, polarProductId }] }],
      supporter: { ...supporter, polarProductIds: { once: polarProductId } },
    });
    expect(config.plans[0]?.prices[0]?.polarProductId).toBe(polarProductId);
    expect(config.supporter?.polarProductIds?.once).toBe(polarProductId);
    expect(PlanPriceV1Schema.parse(config.plans[0]?.prices[0])).toEqual(price);
    expect(SupporterOfferV1Schema.parse(config.supporter)).toEqual(supporter);
  });

  it('accepts finite hosted-service Pro caps, aligns canonical $19 Pro / $24 Team pricing, and rejects null (unlimited) or negative values on spend-bearing limits', () => {
    const proLimits = {
      ...legacyResponse.limits,
      concurrentInteractiveRuns: 250,
      hostedIngressEventsPerMonth: 25_000,
      voiceMinutesPerMonth: 60,
      voiceConcurrentSessions: 2,
      includedManagedServers: 3,
      includedServerMonitors: 25,
      serverMonitorProbesPerMonth: 100_000,
      automationConcurrentRuns: 10,
      webhookDeliveriesPerMonth: 50_000,
      hostedHomesMax: 1,
      hostedAnalyticsCrawlPagesPerMonth: 1_000,
      hostedAnalyticsEventsPerMonth: 100_000,
    };
    const config = PlansConfigV1Schema.parse({
      v: 1, graceDays: 30, supporter: null,
      plans: [{ id: 'pro', name: 'Pro', limits: proLimits, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
      teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
    });
    expect(config.plans[0]?.limits).toEqual(proLimits);
    expect(config.plans[0]?.prices[0]?.amountMinor).toBe(1900);
    expect(config.teams?.freeSeats).toBe(0);
    expect(config.teams?.seatPrices[0]?.amountMinor).toBe(2400);

    // Negative values rejected
    expect(PlansConfigV1Schema.safeParse({
      v: 1, graceDays: 30, teams: null, supporter: null,
      plans: [{ id: 'bad', name: 'Bad', limits: { ...legacyResponse.limits, hostedHomesMax: -1 }, prices: [] }],
    }).success).toBe(false);

    // Spend-bearing hosted limits MUST reject null (unlimited) in hosted plan catalogs
    for (const key of [
      'concurrentInteractiveRuns',
      'hostedIngressEventsPerMonth',
      'voiceMinutesPerMonth',
      'voiceConcurrentSessions',
      'serverMonitorProbesPerMonth',
      'webhookDeliveriesPerMonth',
      'hostedAnalyticsCrawlPagesPerMonth',
      'hostedAnalyticsEventsPerMonth',
    ] as const) {
      expect(PlansConfigV1Schema.safeParse({
        v: 1, graceDays: 30, teams: null, supporter: null,
        plans: [{ id: 'bad-null', name: 'Bad Null', limits: { ...legacyResponse.limits, [key]: null }, prices: [] }],
      }).success).toBe(false);
    }
  });
});
