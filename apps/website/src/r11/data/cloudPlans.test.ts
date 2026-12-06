import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { expect, it } from 'vitest';

import { catalogWithPublicLimits } from './cloudPlans';

it('uses live Cloud limits while keeping catalog prices and the catalog fallback', () => {
  const lite = catalog.config.plans.find((plan) => plan.id === 'lite')!;
  const live = catalogWithPublicLimits({
    v: 1,
    baseLimits: { ...catalog.free.limits, sessionRetentionDays: 42 },
    graceDays: 25,
    plans: catalog.config.plans.map((plan) => ({
      ...plan,
      limits: plan.id === 'lite' ? { ...plan.limits, pinnedSessions: 123 } : plan.limits,
      prices: [{ interval: 'month', amountMinor: 1, currency: 'usd' }],
    })),
    teams: { ...catalog.config.teams, freeSeats: 4, hostedAnalyticsEventsPerMonthPooled: 777 },
  });

  expect(live.free.limits.sessionRetentionDays).toBe(42);
  expect(live.config.plans.find((plan) => plan.id === 'lite')?.limits.pinnedSessions).toBe(123);
  expect(live.config.plans.find((plan) => plan.id === 'lite')?.prices).toEqual(lite.prices);
  expect(live.config.graceDays).toBe(25);
  expect(live.team.freeMaxMembers).toBe(4);
  expect(live.analytics.team.eventsPerMonthPooled).toBe(777);
  expect(catalogWithPublicLimits({ v: 2 })).toBe(catalog);
  expect(catalogWithPublicLimits(null)).toBe(catalog);
});
