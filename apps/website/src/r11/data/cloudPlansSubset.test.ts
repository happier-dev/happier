import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('renders only the paid offers published by the server', async () => {
  const lite = catalog.config.plans.find(plan => plan.id === 'lite')!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { v: 1, baseLimits: catalog.free.limits,
    graceDays: 30, plans: [{ id: 'lite', limits: lite.limits }], teams: null });
  vi.resetModules();
  const { HTML } = await import('../pages/html/plans');
  expect(HTML).toContain('data-plan-col="lite"');
  expect(HTML).not.toContain('data-plan-col="plus"');
  expect(HTML).not.toContain('data-plan-col="pro"');
  expect(HTML).not.toContain('data-plan-col="team"');
  expect(HTML).not.toContain('id="teams"');
});
