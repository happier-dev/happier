// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import { PLANS_COPY } from '../../data/plansCopy';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = '';
});

it('keeps the comparison interactive when the published catalog has no Teams or add-ons', async () => {
  const plus = catalog.config.plans.find(plan => plan.id === 'plus')!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', {
    v: 1,
    baseLimits: catalog.free.limits,
    graceDays: 30,
    plans: [{ id: 'plus', limits: plus.limits }],
    teams: null,
    addOns: null,
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {} }));
  const { HTML } = await import('./html/plans');
  // The page mounts this markup inside #main, which carries the localized copy plans.js reads (PlansPage.tsx).
  const main = document.createElement('div');
  main.id = 'main';
  main.dataset.pageCopy = JSON.stringify(PLANS_COPY);
  main.innerHTML = HTML;
  // The built page carries <html lang>; plans.js formats numbers and plurals in that locale.
  document.documentElement.lang = 'en';
  document.body.replaceChildren(main);
  document.querySelectorAll('canvas, [data-stage]').forEach(node => node.remove());

  await import('./plans.js');

  const compare = document.querySelector<HTMLButtonElement>('[data-compare]')!;
  compare.click();
  expect(compare.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('[data-plansheet]')?.classList.contains('is-all')).toBe(true);
});
