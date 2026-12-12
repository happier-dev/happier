import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { expect, it } from 'vitest';

import { catalogWithPublicLimits, CLOUD_PLAN_COLUMNS, planFacts } from './cloudPlans';

it('prints the enforced cap for Pro session pins', () => {
  const pro = CLOUD_PLAN_COLUMNS.find(column => column.id === 'pro')!;
  expect(planFacts(catalog.analytics).find(fact => fact.id === 'pins')?.value(pro)).toEqual({ value: '1,000' });
});

it('uses the published Team entitlement and Vault checkout price', () => {
  const pro = catalog.config.plans.find(plan => plan.id === 'pro')!;
  const live = catalogWithPublicLimits({
    v: 1, baseLimits: catalog.free.limits, graceDays: 30, plans: [pro],
    teams: {
      ...catalog.config.teams,
      limits: { ...pro.limits, includedManagedServers: 4, voiceMinutesPerMonth: 80 },
      seatPrices: [{ interval: 'month', currency: 'usd', amountMinor: 2600 }],
    },
    addOns: { backupVault: [{ storageGb: 100, amountMinor: 600, interval: 'month', currency: 'usd' }] },
  });
  expect(live.team).toMatchObject({ includedManagedServers: 4, voiceMinutesPerMemberPerMonth: 80, seatPriceMinor: 2600 });
  expect(live.addOns.backupVault).toEqual([{ storageGb: 100, amountMinor: 600, interval: 'month', currency: 'usd' }]);
});

it('uses live Cloud limits and retains the catalog fallback when the snapshot is unavailable', () => {
  const live = catalogWithPublicLimits({
    v: 1,
    baseLimits: { ...catalog.free.limits, sessionRetentionDays: 42 },
    graceDays: 25,
    plans: catalog.config.plans.map((plan) => ({
      ...plan,
      limits: plan.id === 'plus' ? { ...plan.limits, pinnedSessions: 123 } : plan.limits,
    })),
    teams: { ...catalog.config.teams, freeSeats: 4, limits: catalog.config.plans.find(plan => plan.id === 'pro')!.limits, hostedAnalyticsEventsPerMonthPooled: 777 },
  });

  expect(live.free.limits.sessionRetentionDays).toBe(42);
  expect(live.config.plans.find((plan) => plan.id === 'plus')?.limits.pinnedSessions).toBe(123);
  expect(live.config.graceDays).toBe(25);
  expect(live.team?.freeMaxMembers).toBe(4);
  expect(live.analytics.team?.eventsPerMonthPooled).toBe(777);
  for (const snapshot of [{ v: 2 }, null]) {
    expect(catalogWithPublicLimits(snapshot)).toMatchObject({ free: catalog.free, team: null, analytics: { team: null } });
  }
});

it('preserves a published subset and an absent Team offer', () => {
  const plus = catalog.config.plans.find(plan => plan.id === 'plus')!;
  const live = catalogWithPublicLimits({ v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [{ id: 'plus', limits: { ...plus.limits, pinnedSessions: 17 } }], teams: null });
  expect(live.config.plans.map(plan => plan.id)).toEqual(['plus']);
  expect(live.config.plans[0]?.limits.pinnedSessions).toBe(17);
  expect(live.config.plans[0]?.prices).toEqual(plus.prices);
  expect(live.config.teams).toBeNull();
  expect(live.team).toBeNull();
  expect(live.analytics.team).toBeNull();
});

it('retains the USD monthly fallback when a published tier has no usable monthly USD price', () => {
  const plus = catalog.config.plans.find(plan => plan.id === 'plus')!;
  const live = catalogWithPublicLimits({
    v: 1, baseLimits: catalog.free.limits, graceDays: 30, teams: null,
    plans: [{ ...plus, prices: [
      { interval: 'year', amountMinor: 600, currency: 'usd' },
      { interval: 'month', amountMinor: -100, currency: 'usd' },
      { interval: 'month', amountMinor: 100, currency: 'chf' },
    ] }],
  });
  expect(live.config.plans[0]?.prices).toEqual(plus.prices);
});
