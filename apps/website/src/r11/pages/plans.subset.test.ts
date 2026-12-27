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

function publicCatalogWithVoicePack(voicePack: unknown, voiceLive = true) {
  return {
    v: 1,
    baseLimits: catalog.free.limits,
    graceDays: 30,
    plans: [],
    teams: null,
    voiceFeatures: { voice: { happierVoice: { enabled: voiceLive } } },
    addOns: { voicePack },
  };
}

it.each([
  ['missing catalog', null, false],
  ['missing offer', publicCatalogWithVoicePack(null), false],
  ['incomplete offer', publicCatalogWithVoicePack({}), false],
  ['offer for a different price', publicCatalogWithVoicePack({
    ...catalog.addOns.voicePack,
    amountMinor: catalog.addOns.voicePack.amountMinor + 1,
  }), false],
  ['published offer', publicCatalogWithVoicePack(catalog.addOns.voicePack), true],
  ['published offer while hosted Voice is off', publicCatalogWithVoicePack(catalog.addOns.voicePack, false), false],
] as const)('renders the Voice Pack card for a valid publication only (%s)', async (_label, publication, offered) => {
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', publication);
  const { HTML } = await import('./html/plans');
  document.body.innerHTML = HTML;
  expect(Boolean(document.querySelector('[data-addon="voice-pack"]'))).toBe(offered);
});

it.each([
  { id: 'pro', plusPrice: null },
  { id: 'plus', plusPrice: '$43' },
] as const)('uses the published $id-only catalog in the Open and shared navigation teasers', async ({ id, plusPrice }) => {
  const plan = catalog.config.plans.find(plan => plan.id === id)!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', {
    v: 1,
    baseLimits: catalog.free.limits,
    graceDays: 30,
    plans: [{ id, limits: plan.limits, prices: [{ interval: 'month', currency: catalog.currency, amountMinor: 4300 }] }],
    teams: null,
    addOns: null,
  });
  const { renderOpen } = await import('./html/open');
  const { PLUS_PRICE } = await import('../data/cloudPlans');
  const { r11MegaDoors } = await import('../navigation');
  document.body.innerHTML = renderOpen();
  const card = document.querySelector('#funding .funding > li:first-child');
  expect(card?.querySelector('a[href="/plans"]')).not.toBeNull();
  const door = r11MegaDoors(PLUS_PRICE).find(door => door.slug === 'self-hosting');
  expect(door?.href).toBe('/features/self-hosting');
  for (const text of [card?.querySelector('p')?.textContent, door?.body]) {
    expect(text).toBeTruthy();
    if (plusPrice) expect(text).toContain(plusPrice);
    else expect(text).not.toMatch(/\$\s*\d|\bPlus\b/);
  }
});
