import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('renders only the paid offers published by the server', async () => {
  const lite = catalog.config.plans.find(plan => plan.id === 'lite')!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [{ id: 'lite', limits: lite.limits }], teams: null, addOns: null });
  vi.resetModules();
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).toContain('data-plan-col="lite"');
  expect(HTML).not.toContain('data-plan-col="plus"');
  expect(HTML).not.toContain('data-plan-col="pro"');
  expect(HTML).not.toContain('data-plan-col="team"');
  expect(HTML).not.toContain('id="teams"');
  expect(HTML).not.toContain('data-addon="extra-server"');
  expect(HTML).not.toContain('data-addon="voice-pack"');
  expect(HTML).not.toContain('data-addon="backup-vault"');
  expect(HTML).not.toContain('Voice packs top it up');
  expect(HTML).not.toContain('Voice packs and extra managed servers are separate purchases');
});

it('omits Lite terms when only Free is published', async () => {
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [], teams: null, addOns: null });
  vi.resetModules();
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).not.toContain('data-plan-col="lite"');
  expect(HTML).not.toContain('What’s the difference between Lite');
  expect(HTML).not.toContain('Lite keeps more on Happier Cloud');
});

it('omits voice pack copy when Pro is published without add-ons', async () => {
  const pro = catalog.config.plans.find(plan => plan.id === 'pro')!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [{ id: 'pro', limits: pro.limits }], teams: null, addOns: null });
  vi.resetModules();
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).toContain('Happier Voice');
  expect(HTML).not.toContain('data-addon="voice-pack"');
  expect(HTML).not.toMatch(/voice packs/i);
});

it('omits all paid Team claims when the public offer contains only Pro', async () => {
  const pro = catalog.config.plans.find(plan => plan.id === 'pro')!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [{ ...pro, prices: [{ interval: 'month', currency: 'usd', amountMinor: 2500 }] }],
    teams: null, addOns: null });
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).toContain('Hosted product analytics');
  expect(HTML).toContain(`>${pro.limits.hostedAnalyticsEventsPerMonth!.toLocaleString('en-US')} events / month`);
  expect(HTML).not.toMatch(/pooled events|Team seats|Paid Teams|Team Free|Set up a Team/i);
  expect(HTML).not.toContain('data-plan-col="team"');
  expect(HTML).not.toContain('data-seats');
});

it('keeps unpublished Team offers off Plans when no public snapshot is available', async () => {
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', null);
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).not.toContain('data-plan-col="team"');
  expect(HTML).not.toContain('data-seats');
  expect(HTML).not.toMatch(/pooled events|Team seats|Paid Teams|Team Free/i);
});

it.each([undefined, 700_123])('renders only the Team allowance published by Home (%s)', async (pooledEvents) => {
  const teams = catalog.config.teams!;
  const pro = catalog.config.plans.find(plan => plan.id === teams.limitsFromPlanId)!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [pro], teams: {
      ...teams, freeSeats: 4, limits: pro.limits,
      seatPrices: [{ interval: 'month', currency: 'usd', amountMinor: 2600 }],
      hostedAnalyticsEventsPerMonthPooled: pooledEvents,
    }, addOns: null });
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).toContain('data-seats data-seat-price-minor="2600" data-free-members="4"');
  if (pooledEvents === undefined) {
    expect(HTML).not.toContain('pooled events');
  } else {
    const formatted = pooledEvents.toLocaleString('en-US');
    expect(HTML).toContain(`${formatted} pooled events / month`);
    expect(HTML).toContain(`${formatted} pooled events on Team`);
  }
});
