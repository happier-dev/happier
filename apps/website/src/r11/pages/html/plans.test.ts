// @vitest-environment jsdom

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as CATALOG } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { planCompareFactIds, planPrintFactIds } from '@happier-dev/protocol/plans/planFactIds';

import { PLANS_COPY } from '../../../data/plansCopy';

let cloudPlans: typeof import('../../data/cloudPlans');
let plansPage: typeof import('./plans');

beforeAll(async () => {
  const teams = CATALOG.config.teams!;
  const seatPlan = CATALOG.config.plans.find(plan => plan.id === teams.limitsFromPlanId)!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', {
    ...CATALOG.config,
    baseLimits: CATALOG.free.limits,
    teams: { ...teams, limits: seatPlan.limits },
    voiceFeatures: { voice: { happierVoice: { enabled: true } } },
    addOns: { ...CATALOG.addOns, extraManagedServer: { ...CATALOG.addOns.extraManagedServer, amountMinor: 417 } },
  });
  cloudPlans = await import('../../data/cloudPlans');
  plansPage = await import('./plans');
  vi.unstubAllGlobals();
});

const dollars = (minor: number) =>
  `$${minor % 100 === 0 ? minor / 100 : (minor / 100).toFixed(2)}`;

function page(html = plansPage.HTML): Document {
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
    expect(cloudPlans.catalogWithPublicLimits(publicPlans))
      .toMatchObject({ publishedAddOns: { extraServerMonitors: false } });
    expect(cloudPlans.catalogWithPublicLimits({ ...publicPlans, addOns: { extraServerMonitors: CATALOG.addOns.extraServerMonitors } }))
      .toMatchObject({ publishedAddOns: { extraServerMonitors: true } });
  });

  it('shows no price of an extra that is not sold, or not sold in dollars', async () => {
    const seatPlan = CATALOG.config.plans.find(plan => plan.id === CATALOG.config.teams!.limitsFromPlanId)!;
    const euro = (offer: object) => ({ ...offer, currency: 'eur' });
    for (const addOns of [null, { extraManagedServer: euro(CATALOG.addOns.extraManagedServer), extraServerMonitors: euro(CATALOG.addOns.extraServerMonitors) }]) {
      vi.resetModules();
      vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { ...CATALOG.config, baseLimits: CATALOG.free.limits,
        teams: { ...CATALOG.config.teams!, limits: seatPlan.limits }, addOns });
      const { HTML } = await import('./plans');
      vi.unstubAllGlobals();
      const doc = page(HTML);
      expect(doc.querySelector('[data-addon="extra-server"], [data-addon="extra-monitors"]')).toBeNull();
      expect(doc.body.textContent).not.toContain('a month each');
    }
  });

  it('shows every Cloud plan side by side, in catalog order, at its catalog price', () => {
    const doc = page();
    const columns = [...doc.querySelectorAll<HTMLElement>('[data-plan-col]')];
    const plans = CATALOG.config.plans.filter((plan) => plan.id === 'plus' || plan.id === 'pro');
    expect(columns.map((c) => c.dataset.planCol)).toEqual([
      'free',
      'plus',
      'pro',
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

  it('says that what a paid seat adds is shared by the Team', () => {
    const doc = page();
    const sub = (plan: string, fact: string) => doc.querySelector(`[data-plan-col="${plan}"] [data-fact="${fact}"] small`)?.textContent;
    for (const fact of ['files', 'machines', 'agents', 'alwaysOnEvents', 'automationRuns']) {
      expect(sub('team', fact), fact).toBe(PLANS_COPY.perMember);
      expect(sub('pro', fact), fact).toBeUndefined();
    }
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
    expect(lede).toMatch(/guests are free/i);
    expect(doc.querySelector('[data-seat-less]')?.getAttribute('aria-label')).toContain('billable member');
    expect(doc.querySelector('[data-seat-more]')?.getAttribute('aria-label')).toContain('billable member');
  });

  it('lists Teams with what every plan includes when a Team offer is published', () => {
    const html = plansPage.renderPlans(CATALOG.analytics, { ...PLANS_COPY, teamsItem: 'Équipes' }, 'fr');
    const included = [...page(html).querySelectorAll('.roof__list li')].map((item) => item.textContent);
    expect(included).toContain('Équipes');
    expect(html).not.toContain('${');
  });

  it('gives a paid Team seat the Team limits rather than the limits of the plan it takes features from', () => {
    const seatPlan = CATALOG.config.plans.find((plan) => plan.id === CATALOG.config.teams!.limitsFromPlanId)!;
    const lede = page().querySelector('#teams .lede')!.textContent!;
    expect(lede).toContain(seatPlan.name);
    expect(lede).toContain('Team limits');
  });

  it('shows catalog allowances and retention in one hosted analytics comparison row', () => {
    const doc = page();
    const analytics = CATALOG.analytics;
    const cells = (page: Document, id: string) => {
      const rows = page.querySelectorAll(
        `[data-plan-col="${id}"] [data-fact="analytics"][data-extra]`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.querySelector('dt')?.textContent).toBe('Hosted product analytics');
      const value = rows[0]!.querySelector('dd')!;
      return [value.firstChild?.textContent, value.querySelector('small')?.textContent];
    };
    const events = (count: number) => count.toLocaleString('en-US');
    expect(doc.querySelectorAll('.cc--labels [data-fact="analytics"][data-extra]')).toHaveLength(1);
    for (const id of ['free', 'plus'] as const) {
      expect(cells(doc, id)).toEqual(['Self-host', undefined]);
    }
    expect(cells(doc, 'pro')).toEqual([
      `${events(analytics.pro.eventsPerMonth)} events / month`,
      `${analytics.pro.retentionDays} days retention`,
    ]);
    expect(cells(doc, 'team')).toEqual([
      `${events(analytics.team.eventsPerMonthPooled)} pooled events / month`,
      `${analytics.team.retentionDays} days retention`,
    ]);

    const changed = {
      ...analytics,
      free: { eventsPerMonth: 5_000, retentionDays: 14 },
      pro: { eventsPerMonth: 432_100, retentionDays: 42 },
      team: { eventsPerMonthPooled: 900_001, retentionDays: 56 },
      teamFree: { eventsPerMonth: 6_000, retentionDays: 10 },
    };
    const changedPage = page(plansPage.renderPlans(changed));
    expect(cells(changedPage, 'free')).toEqual(['5,000 events / month', '14 days retention']);
    expect(cells(changedPage, 'pro')).toEqual(['432,100 events / month', '42 days retention']);
    expect(cells(changedPage, 'team')).toEqual([
      '900,001 pooled events / month',
      '56 days retention · Team Free 6,000 events / month, 10 days retention',
    ]);
  });

  it.each([0, 900_001])('advertises only the available hosted analytics with zero Pro events and %s Team events', (pooled) => {
    const analytics = {
      ...CATALOG.analytics,
      pro: { ...CATALOG.analytics.pro, eventsPerMonth: 0 },
      team: { ...CATALOG.analytics.team, eventsPerMonthPooled: pooled },
    };
    const doc = page(plansPage.renderPlans(analytics));
    const summary = [...doc.querySelectorAll('.run')].find((run) => run.textContent?.includes(PLANS_COPY.hostedProductAnalytics));
    expect.soft(doc.querySelector('[data-plan-col="pro"] [data-fact="analytics"][data-extra] dd')?.textContent).toBe(PLANS_COPY.selfHost);
    if (pooled) {
      expect(summary?.textContent).toContain('900,001 pooled events');
      expect(summary?.textContent).not.toContain('on Pro');
    } else {
      expect(summary).toBeUndefined();
    }
  });

  it('gives cloud computer hours to Pro and each Team seat only, and says the number may change', () => {
    const doc = page();
    const fact = (plan: string) => doc.querySelector(`[data-plan-col="${plan}"] [data-fact="cloudComputers"] dd`)?.textContent;
    expect(fact('free')).toBe('None included');
    expect(fact('plus')).toBe('None included');
    expect(fact('pro')).toBe('30 hours / monthPreview, may change');
    if (CATALOG.team) expect(fact('team')).toBe('30 hours / monthPer paid member · Preview, may change');
  });

  it('compares every limit the protocol plan-fact owner lists, the printed ones first', () => {
    const limits = cloudPlans.CLOUD_PLAN_COLUMNS.map((column) => column.limits);
    const printed = planPrintFactIds(limits);
    const expected = [...printed, ...planCompareFactIds(limits).filter((id) => !printed.includes(id))];
    const doc = page();
    const labelled = [...doc.querySelectorAll('.cc--labels [data-fact]')].map((row) => row.getAttribute('data-fact'));
    expect(labelled).toEqual(expected);
    // The six the app compares and the site once left out.
    expect(labelled).toEqual(expect.arrayContaining(['machines', 'agents', 'alwaysOnEvents', 'crawl', 'searchConsole', 'social']));
    // Every plan column carries every row, and a plan that runs none of a hosted allowance says so the same way.
    for (const column of doc.querySelectorAll('[data-plan-col]')) {
      expect([...column.querySelectorAll('[data-fact]')].map((row) => row.getAttribute('data-fact'))).toEqual(expected);
    }
    expect(doc.querySelector('[data-plan-col="free"] [data-fact="voiceSessions"] dd')?.textContent).toBe('Self-host');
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
      dollars(417),
    );
    expect(addOn('voice-pack')).toContain(
      dollars(addOns.voicePack.amountMinor),
    );
    for (const tier of addOns.backupVault)
      expect(addOn('backup-vault')).toContain(dollars(tier.amountMinor));
    expect(plansPage.HTML).not.toMatch(/Hosted Home/i);
  });

  it('promises no public monthly figures while no finance month is published', () => {
    const dusk = page().querySelector('#dusk')!;
    expect(dusk.textContent).not.toContain(PLANS_COPY.whereTheMoneyGoesIs);
    expect(dusk.textContent).not.toContain(PLANS_COPY.everyMonth);
    expect(dusk.querySelector('h2')?.textContent).toBe(PLANS_COPY.theGoalIsForHappier);
    expect(dusk.querySelector('a[href$="/open"]')).not.toBeNull();

    const published = page(plansPage.renderPlans(cloudPlans.CATALOG.analytics, PLANS_COPY, 'en', true)).querySelector('#dusk')!;
    expect(published.textContent).toContain(PLANS_COPY.everyMonth);
  });
});

it('promises a logo on the finances page only once finances are published', () => {
    const plans = (published: boolean) => page(plansPage.renderPlans(cloudPlans.CATALOG.analytics, PLANS_COPY, 'en', published)).body.textContent;
    expect(plans(false)).toContain('Your logo on the README and the supporters page.');
    expect(plans(false)).not.toContain('open finances page');
    expect(plans(true)).toContain('Your logo on the README, the supporters page and the open finances page.');
});

it('shows the English scenes on the English page only, and every plan and price on both', () => {
    const sceneNames = (locale: 'en' | 'fr') => [...page(plansPage.renderPlans(cloudPlans.CATALOG.analytics, PLANS_COPY, locale)).querySelectorAll<HTMLElement>('[data-plans-scene]')].map((el) => el.dataset.plansScene);
    expect(sceneNames('en')).toEqual(['beach', 'keep']);
    expect(sceneNames('fr')).toEqual([]);
    const prices = (locale: 'en' | 'fr') => page(plansPage.renderPlans(cloudPlans.CATALOG.analytics, PLANS_COPY, locale)).querySelectorAll('[data-price]').length;
    expect(prices('en')).toBe(prices('fr'));
});
