// @vitest-environment jsdom

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as CATALOG } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { describe, expect, it } from 'vitest';

import { HTML } from './plans';

const dollars = (minor: number) =>
  `$${minor % 100 === 0 ? minor / 100 : (minor / 100).toFixed(2)}`;

function page(): Document {
  const doc = document.implementation.createHTMLDocument('plans');
  doc.body.innerHTML = HTML;
  return doc;
}

describe('/plans reads the Happier Cloud catalog', () => {
  it('shows every Cloud plan side by side, in catalog order, at its catalog price', () => {
    const doc = page();
    const columns = [...doc.querySelectorAll<HTMLElement>('[data-plan-col]')];
    const plans = CATALOG.config.plans;
    expect(columns.map((c) => c.dataset.planCol)).toEqual([
      'free',
      ...plans.map((p) => p.id),
      'team',
    ]);
    const price = (id: string) =>
      doc
        .querySelector(`[data-plan-col="${id}"] [data-price]`)
        ?.textContent?.trim();
    expect(price('free')).toBe(dollars(CATALOG.free.amountMinor));
    for (const p of plans)
      expect(price(p.id)).toBe(dollars(p.prices[0]!.amountMinor));
    expect(price('team')).toBe(dollars(CATALOG.team.seatPriceMinor));
  });

  it('gives the Team copy and the seat calculator the same catalog seat price and free members', () => {
    const doc = page();
    const seats = doc.querySelector<HTMLElement>('[data-seats]')!;
    expect(Number(seats.dataset.seatPriceMinor)).toBe(
      CATALOG.team.seatPriceMinor,
    );
    expect(Number(seats.dataset.freeMembers)).toBe(CATALOG.team.freeMaxMembers);
    const lede = doc.querySelector('#teams .lede')!.textContent!;
    expect(lede).toContain(dollars(CATALOG.team.seatPriceMinor));
    expect(lede).not.toContain('$10');
  });

  it('prices the add-ons from the catalog and offers no Hosted Home', () => {
    const doc = page();
    const addOn = (id: string) =>
      doc.querySelector(`[data-addon="${id}"]`)?.textContent ?? '';
    const { addOns } = CATALOG;
    expect(addOn('supporter')).toContain(
      dollars(addOns.supporterPack.minimumAmountMinor),
    );
    expect(addOn('supporter')).toContain(
      dollars(addOns.companySupporterPass.amountMinor),
    );
    expect(addOn('extra-server')).toContain(
      dollars(addOns.extraManagedServer.amountMinor),
    );
    expect(addOn('voice-pack')).toContain(
      dollars(addOns.voicePack.minAmountMinor),
    );
    for (const tier of addOns.backupVault)
      expect(addOn('backup-vault')).toContain(dollars(tier.amountMinor));
    expect(HTML).not.toMatch(/Hosted Home/i);
  });
});
