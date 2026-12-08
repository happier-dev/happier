// @vitest-environment jsdom

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as CATALOG } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { describe, expect, it } from 'vitest';

import { catalogWithPublicLimits } from '../../data/cloudPlans';
import { HTML, renderPlans } from './plans';

const dollars = (minor: number) =>
  `$${minor % 100 === 0 ? minor / 100 : (minor / 100).toFixed(2)}`;

function page(html = HTML): Document {
  const doc = document.implementation.createHTMLDocument('plans');
  doc.body.innerHTML = html;
  return doc;
}

describe('/plans reads the Happier Cloud catalog', () => {
  it('shows the monitor pack price and quantity from the catalog', () => {
    const offer = CATALOG.addOns.extraServerMonitors;
    const addOn = page().querySelector('[data-addon="extra-monitors"]');
    expect(addOn?.textContent).toContain(dollars(offer.amountMinor));
    expect(addOn?.textContent).toContain(`${offer.unitsPerPack} extra monitors`);
  });

  it('requires a published monitor offer when a live Plans response is available', () => {
    const publicPlans = { ...CATALOG.config, baseLimits: CATALOG.free.limits };
    expect(catalogWithPublicLimits(publicPlans))
      .toMatchObject({ publishedAddOns: { extraServerMonitors: false } });
    expect(catalogWithPublicLimits({ ...publicPlans, addOns: { extraServerMonitors: CATALOG.addOns.extraServerMonitors } }))
      .toMatchObject({ publishedAddOns: { extraServerMonitors: true } });
  });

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
    expect(lede).toContain('guests are free');
    expect(doc.querySelector('[data-seat-less]')?.getAttribute('aria-label')).toContain('billable member');
    expect(doc.querySelector('[data-seat-more]')?.getAttribute('aria-label')).toContain('billable member');
  });

  it('shows catalog allowances and retention in one hosted analytics comparison row', () => {
    const doc = page();
    const analytics = CATALOG.analytics;
    const cells = (page: Document, id: string) => {
      const rows = page.querySelectorAll(
        `[data-plan-col="${id}"] [data-fact="analytics"][data-extra]`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.querySelector('dt')?.textContent).toBe('Hosted analytics (Preview)');
      const value = rows[0]!.querySelector('dd')!;
      return [value.firstChild?.textContent, value.querySelector('small')?.textContent];
    };
    const events = (count: number) => count.toLocaleString('en-US');
    expect(doc.querySelectorAll('.cc--labels [data-fact="analytics"][data-extra]')).toHaveLength(1);
    for (const id of ['free', 'lite', 'plus'] as const) {
      expect(cells(doc, id)).toEqual(['—', undefined]);
    }
    expect(cells(doc, 'pro')).toEqual([
      `${events(analytics.pro.eventsPerMonth)} events / month`,
      `${analytics.pro.retentionDays} days retention`,
    ]);
    expect(cells(doc, 'team')).toEqual([
      `${events(analytics.team.eventsPerMonthPooled)} pooled events / month`,
      `${analytics.team.retentionDays} days retention · Team Free —`,
    ]);

    const changed = {
      ...analytics,
      free: { eventsPerMonth: 5_000, retentionDays: 14 },
      pro: { eventsPerMonth: 432_100, retentionDays: 42 },
      team: { eventsPerMonthPooled: 900_001, retentionDays: 56 },
      teamFree: { eventsPerMonth: 6_000, retentionDays: 10 },
    };
    const changedPage = page(renderPlans(changed));
    expect(cells(changedPage, 'free')).toEqual(['5,000 events / month', '14 days retention']);
    expect(cells(changedPage, 'pro')).toEqual(['432,100 events / month', '42 days retention']);
    expect(cells(changedPage, 'team')).toEqual([
      '900,001 pooled events / month',
      '56 days retention · Team Free 6,000 events / month, 10 days retention',
    ]);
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
      dollars(addOns.voicePack.amountMinor),
    );
    for (const tier of addOns.backupVault)
      expect(addOn('backup-vault')).toContain(dollars(tier.amountMinor));
    expect(HTML).not.toMatch(/Hosted Home/i);
  });
});
