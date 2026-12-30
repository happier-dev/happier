import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('renders only the paid offers published by the server', async () => {
  const plus = catalog.config.plans.find(plan => plan.id === 'plus')!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [plus], teams: null, addOns: null });
  vi.resetModules();
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).toContain('data-plan-col="plus"');
  expect(HTML).not.toContain('data-plan-col="pro"');
  expect(HTML).not.toContain('data-plan-col="team"');
  expect(HTML).not.toContain('id="teams"');
  expect(HTML).not.toContain('data-addon="extra-server"');
  expect(HTML).not.toContain('data-addon="voice-pack"');
  expect(HTML).not.toContain('data-addon="backup-vault"');
  expect(HTML).not.toContain('Voice packs top it up');
  expect(HTML).not.toContain('Voice packs and extra managed servers are separate purchases');
});

it('keeps only Free when no paid plan is published', async () => {
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [], teams: null, addOns: null });
  vi.resetModules();
  const { HTML } = await import('../pages/html/plans');
  expect([...HTML.matchAll(/data-plan-col="([^"]+)"/g)].map(([, id]) => id)).toEqual(['free']);
});

it.each([false, true])('shows the catalog’s Voice minutes on the plan ladder, whether or not the production Home runs Voice today (%s)', async (voiceLive) => {
  const plus = catalog.config.plans.find(plan => plan.id === 'plus')!;
  const pro = catalog.config.plans.find(plan => plan.id === 'pro')!;
  const limits = { ...plus.limits, voiceMinutesPerMonth: 20, voiceConcurrentSessions: 1, includedServerMonitors: 5 };
  const plans = catalog.config.plans.map(plan => plan.id === 'plus' ? { ...plan, limits } : plan);
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { ...catalog.config, baseLimits: catalog.free.limits, plans,
    teams: { ...catalog.config.teams, limits: pro.limits }, addOns: { voicePack: catalog.addOns.voicePack },
    voiceFeatures: { voice: { happierVoice: { enabled: voiceLive } } } });
  vi.resetModules();
  const { HTML } = await import('../pages/html/plans');
  const columns = [...HTML.matchAll(/data-plan-col="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)];
  expect(columns.map(([, id]) => id)).toEqual(['free', 'plus', 'pro', 'team']);
  const plusColumn = columns.find(([, id]) => id === 'plus')?.[2];
  expect(plusColumn).toMatch(/data-fact="monitors"[^>]*><dt>[^<]+<\/dt><dd>5<\/dd>/);
  for (const paid of ['plus', 'pro', 'team']) {
    const column = columns.find(([, id]) => id === paid)?.[2];
    expect(column).toMatch(/\d+ voice minutes/);
    expect(column).toMatch(/Voice sessions at once<\/dt><dd>1<\/dd>/);
  }
  const page = HTML.replace(/<[^>]+>/g, '');
  expect(page).toContain('hosted product analytics and Happier Voice');
  expect(page).toContain('Happier Voice and Always-On process');
  expect(page).toContain('Your plan includes voice minutes');
  // A pack is a purchase: it needs both the published price and a Home that runs Voice.
  expect(HTML.includes('data-addon="voice-pack"')).toBe(voiceLive);
});

it('omits voice pack copy when Pro is published without add-ons', async () => {
  const pro = catalog.config.plans.find(plan => plan.id === 'pro')!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [{ id: 'pro', limits: pro.limits }], teams: null, addOns: null,
    voiceFeatures: { voice: { happierVoice: { enabled: true } } } });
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

it.each([
  { snapshot: 'omitted allowance', allowance: {}, expected: 0 },
  { snapshot: 'null allowance', allowance: { hostedAnalyticsEventsPerMonth: null }, expected: 0 },
  { snapshot: 'zero allowance', allowance: { hostedAnalyticsEventsPerMonth: 0 }, expected: 0 },
  { snapshot: 'positive allowance', allowance: { hostedAnalyticsEventsPerMonth: 123_456 }, expected: 123_456 },
  { snapshot: 'no public snapshot', allowance: null, expected: catalog.analytics.pro.eventsPerMonth },
])('renders the effective Pro analytics allowance with $snapshot', async ({ allowance, expected }) => {
  const pro = catalog.config.plans.find(plan => plan.id === 'pro')!;
  const plus = catalog.config.plans.find(plan => plan.id === 'plus')!;
  const { hostedAnalyticsEventsPerMonth: _catalogAllowance, ...proLimits } = pro.limits;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', allowance === null ? undefined : {
    v: 1,
    baseLimits: catalog.free.limits,
    graceDays: 30,
    plans: [
      // Keep the analytics comparison row visible even when Pro has no allowance.
      { ...plus, limits: { ...plus.limits, hostedAnalyticsEventsPerMonth: 10_000 } },
      { ...pro, limits: { ...proLimits, ...allowance } },
    ],
    teams: null,
    addOns: null,
  });
  const { HTML } = await import('../pages/html/plans');
  const proColumn = HTML.match(/data-plan-col="pro"[^>]*>([\s\S]*?)<\/article>/)?.[1];
  const comparisonValue = proColumn?.match(/data-fact="analytics"[^>]*><dt>[^<]+<\/dt><dd>([^<]+)/)?.[1];
  const hostedService = HTML.match(/<div class="run" role="row">\s*<div class="run__id" role="rowheader">\s*<h3><a href="\/features\/insights"[\s\S]*?<\/div>\s*<\/div>/)?.[0];

  expect(comparisonValue).toBeDefined();
  if (expected === 0) {
    expect(comparisonValue).not.toMatch(/\d/);
    expect(hostedService).toBeUndefined();
  } else {
    const formatted = expected.toLocaleString('en-US');
    expect(comparisonValue).toContain(formatted);
    expect(hostedService).toContain(formatted);
  }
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
  const seats = HTML.match(/<div [^>]*\bdata-seats\b[^>]*>/)?.[0];
  expect(seats).toContain('data-seat-price-minor="2600"');
  expect(seats).toContain('data-free-members="4"');
  if (pooledEvents === undefined) {
    expect(HTML).not.toContain('pooled events');
  } else {
    const formatted = pooledEvents.toLocaleString('en-US');
    expect(HTML).toContain(`${formatted} pooled events / month`);
    expect(HTML).toContain(`${formatted} pooled events on Team`);
  }
});
