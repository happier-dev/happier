import { describe, expect, it } from 'vitest';

import { AccountPlanResponseV1Schema, PlanPriceV1Schema, PlansConfigV1Schema, resolveAccountPlanStandingV1, SupporterOfferV1Schema } from './accountPlanV1.js';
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
const disabledGrowthLimits = {
  growthCrawlPagesPerMonth: 0,
  growthGscSyncsPerMonth: 0,
  growthSocialJobsPerMonth: 0,
};
const normalizedLegacyLimits = { ...legacyResponse.limits, ...disabledGrowthLimits };

describe('AccountPlanResponseV1Schema', () => {
  it('defaults omitted Growth limits to zero on older plan responses', () => {
    expect(AccountPlanResponseV1Schema.parse(legacyResponse).limits).toEqual(normalizedLegacyLimits);
  });

  it('preserves a positive integer Supporter number preview', () => {
    const response = { ...legacyResponse, nextSupporterNumber: 42 };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual({ ...response, limits: normalizedLegacyLimits });
    for (const nextSupporterNumber of [0, -1, 1.5]) {
      expect(AccountPlanResponseV1Schema.safeParse({ ...response, nextSupporterNumber }).success).toBe(false);
    }
  });

  it('carries a scheduled Vault size alongside its current size and period end', () => {
    const current = { storageBytes: 500_000_000_000, endsAt: 1_800_000_000_000 };
    const plan = (backupVaultSubscription: typeof current & { nextStorageLimitBytes?: number }) =>
      AccountPlanResponseV1Schema.parse({ ...legacyResponse, backupVaultSubscription }).backupVaultSubscription;

    const scheduled = { ...current, nextStorageLimitBytes: 100_000_000_000 };
    expect(plan(scheduled)).toEqual(scheduled);
    expect(plan(current)).toEqual(current);
    expect(() => plan({ ...current, nextStorageLimitBytes: 0 })).toThrow();
  });

  it('preserves independent contributor and Wallet projections', () => {
    const response = {
      ...legacyResponse,
      contributor: { number: 1, since: '2026-11-29T00:00:00.000Z' },
      walletAvailable: { apple: true, google: false },
    };
    expect(AccountPlanResponseV1Schema.parse(response)).toEqual({ ...response, limits: normalizedLegacyLimits });
    expect(AccountPlanResponseV1Schema.parse({ ...response, contributor: null }).contributor).toBeNull();
  });

  it('preserves Discord availability while accepting legacy responses without it', () => {
    expect(AccountPlanResponseV1Schema.parse(legacyResponse)).toEqual({ ...legacyResponse, limits: normalizedLegacyLimits });
    for (const discordAvailable of [false, true]) {
      const response = { ...legacyResponse, discordAvailable };
      expect(AccountPlanResponseV1Schema.parse(response)).toEqual({ ...response, limits: normalizedLegacyLimits });
    }
  });


  it('keeps the Contributor edition apart from paid support and preserves the backward-compatible detached-code facts', () => {
    const facts = { number: 42, kind: null, grantedAt: 1, recurringActive: false, revokedAt: null };
    expect(SupporterRecordFactsV1Schema.parse(facts)).toEqual(facts);
    const contributor = { number: 3, since: '2026-12-01T00:00:00.000Z' };
    expect(SupporterRecordFactsV1Schema.parse({ ...facts, contributor })).toEqual({ ...facts, contributor });
    // A 0.2 Cloud marks an old grant with `true`: accepted, and nothing to import.
    expect(SupporterRecordFactsV1Schema.parse({ ...facts, contributor: true })).toEqual(facts);
  });
});

describe('Polar checkout product configuration', () => {
  it('rejects invalid Growth allowances in the named field', () => {
    for (const key of Object.keys(disabledGrowthLimits)) {
      for (const value of [-1, 0.5, null]) {
        const parsed = PlansConfigV1Schema.safeParse({
          v: 1, graceDays: 0, teams: null, supporter: null,
          plans: [{ id: 'pro', name: 'Pro', limits: { ...legacyResponse.limits, [key]: value }, prices: [] }],
        });
        expect(parsed.success).toBe(false);
        if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['plans', 0, 'limits', key]);
      }
    }
  });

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
      plans: [{ id: 'plus', name: 'Plus', limits: legacyResponse.limits, prices: [{ ...price, polarProductId }] }],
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
      hostedAnalyticsEventsPerMonth: 100_000,
    };
    const config = PlansConfigV1Schema.parse({
      v: 1, graceDays: 30, supporter: null,
      plans: [{ id: 'pro', name: 'Pro', limits: proLimits, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
      teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
    });
    expect(config.plans[0]?.limits).toEqual({ ...proLimits, ...disabledGrowthLimits });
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
      'hostedAnalyticsEventsPerMonth',
    ] as const) {
      expect(PlansConfigV1Schema.safeParse({
        v: 1, graceDays: 30, teams: null, supporter: null,
        plans: [{ id: 'bad-null', name: 'Bad Null', limits: { ...legacyResponse.limits, [key]: null }, prices: [] }],
      }).success).toBe(false);
    }
  });
});

describe('resolveAccountPlanStandingV1', () => {
  const endsAt = Date.UTC(2026, 11, 22);
  const graceEndsAt = Date.UTC(2027, 2, 22);
  const paid = { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt, renews: true, graceEndsAt: null, overdue: false } as const;

  it.each([
    { name: 'renewing', plan: paid },
    { name: 'cancelled with paid time left', plan: { ...paid, renews: false } },
    { name: 'granted without an end', plan: { ...paid, source: 'manual', endsAt: null, renews: false } },
    // The subscription still renews and only its last payment is unconfirmed, so nothing has ended yet.
    { name: 'renewing with an unconfirmed payment', plan: { ...paid, graceEndsAt, overdue: true } },
  ])('is current while $name', ({ plan }) => {
    expect(resolveAccountPlanStandingV1(plan)).toEqual({ state: 'current', plan });
  });

  it.each([
    { name: 'an own plan', plan: { ...paid, renews: false, graceEndsAt } },
    { name: 'a Team plan', plan: { ...paid, via: 'team', source: 'team', renews: false, graceEndsAt } as const },
  ])('has ended for $name in its history grace', ({ plan }) => {
    expect(resolveAccountPlanStandingV1(plan)).toEqual({ state: 'ended', plan, historyLimitsUntil: graceEndsAt });
  });

  it('is free without a plan', () => {
    expect(resolveAccountPlanStandingV1(null)).toEqual({ state: 'free' });
  });
});
