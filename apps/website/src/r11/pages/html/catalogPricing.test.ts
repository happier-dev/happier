// @vitest-environment jsdom

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as CATALOG } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { expect, it, vi } from 'vitest';

import { render } from '../../../entry-server';
import { HTML as features } from './features';

const usd = (minor: number) => `$${minor % 100 === 0 ? minor / 100 : (minor / 100).toFixed(2)}`;

it('keeps handwritten prices out of public page templates and navigation', () => {
    const sources = import.meta.glob<string>([
        '../../../pages/**/*.{ts,tsx}',
        '../../navigation.ts',
        '../**/*.{js,ts,tsx}',
        '!**/*.test.*',
        '!../changelog.js',
    ], { eager: true, import: 'default', query: '?raw' });

    const literalPrices = Object.entries(sources).flatMap(([file, source]) => {
        // The Enterprise illustration reports sample credential usage, not a plan price.
        const copy = file === './enterprise.ts'
            ? source.replace(/\$\d+(?:\.\d+)? reported cost, and a week of daily usage\./, '')
            : source;
        return [...copy.matchAll(/\$\d+(?:[.,]\d+)*/g)].map(([amount]) => `${file}: ${amount}`);
    });
    expect(literalPrices).toEqual([]);
});

it('renders catalog prices in the Features teaser and in both versions of its featured link', () => {
    const monthly = (id: string) => usd(CATALOG.config.plans.find((plan) => plan.id === id)!
        .prices.find((price) => price.interval === CATALOG.billingInterval)!.amountMinor);

    const rendered = new DOMParser().parseFromString(render('/features'), 'text/html');
    const nav = rendered.querySelector('#r11-mega .r11-door[href="/features/self-hosting"]');
    const hub = rendered.querySelector('main .r11-door[href="/features/self-hosting"]');
    expect(nav?.textContent).toContain(`${monthly('lite')}/mo`);
    expect(hub?.textContent).toContain(`${monthly('lite')}/mo`);
    expect(features).toContain(`Lite (${monthly('lite')}/mo)`);
    expect(features).toContain(`Plus (${monthly('plus')}/mo)`);
});

it('prerenders published monthly prices consistently across the site', async () => {
    const litePrice = { interval: 'month', amountMinor: 349, currency: 'usd' };
    const plusPrice = { interval: 'month', amountMinor: 849, currency: 'usd' };
    vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', {
        v: 1, baseLimits: CATALOG.free.limits, graceDays: CATALOG.config.graceDays, teams: null, addOns: null,
        plans: CATALOG.config.plans.map(({ id, name, limits, prices }) => ({
            id, name, limits, prices: id === 'lite' ? [litePrice] : id === 'plus' ? [plusPrice] : prices,
        })),
    });
    vi.resetModules();
    try {
        const { render: renderWithHome } = await import('../../../entry-server');
        const page = (path: string) => new DOMParser().parseFromString(renderWithHome(path), 'text/html');
        const plans = page('/plans');
        const featuresPage = page('/features');

        expect(plans.querySelector('[data-plan-col="lite"] [data-price]')?.textContent).toBe(usd(litePrice.amountMinor));
        expect(plans.querySelector('[data-plan-col="plus"] [data-price]')?.textContent).toBe(usd(plusPrice.amountMinor));
        expect(plans.querySelector('.run__price')?.textContent).toContain(`${usd(plusPrice.amountMinor)} a month on Plus`);
        expect(featuresPage.querySelector('main .r11-door[href="/features/self-hosting"]')?.textContent)
            .toContain(`${usd(litePrice.amountMinor)}/mo`);
        expect(featuresPage.querySelector('#r11-mega .r11-door[href="/features/self-hosting"]')?.textContent)
            .toContain(`${usd(litePrice.amountMinor)}/mo`);
        expect(page('/open').querySelector('#main')?.textContent).toContain(`Plus (${usd(plusPrice.amountMinor)} a month)`);
    } finally {
        vi.unstubAllGlobals();
        vi.resetModules();
    }
});

it('shows published Team terms in both Enterprise views', async () => {
    const teams = CATALOG.config.teams!;
    const plan = CATALOG.config.plans.find(plan => plan.id === teams.limitsFromPlanId)!;
    const freeSeats = 4;
    const seatPrice = { interval: 'month', currency: 'usd', amountMinor: 2600 };
    vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', {
        ...CATALOG.config, baseLimits: CATALOG.free.limits,
        teams: { ...teams, limits: plan.limits, freeSeats, seatPrices: [seatPrice] },
    });
    vi.resetModules();
    try {
        const { HTML } = await import('./enterprise');
        const { render: renderWithHome } = await import('../../../entry-server');
        const legacy = new DOMParser().parseFromString(HTML, 'text/html');
        const card = legacy.querySelector('.price')?.textContent;
        const faq = legacy.querySelector('[data-faq]')?.getAttribute('data-plan-summary');
        const rendered = new DOMParser().parseFromString(renderWithHome('/enterprise'), 'text/html');
        const page = rendered.querySelector('main .ent-cta-box')?.textContent;

        expect(card).toContain(`Team Free for up to ${freeSeats} members`);
        expect(card).toContain(usd(seatPrice.amountMinor));
        expect(card).toContain('Guests are free');
        for (const copy of [faq, page]) {
            expect(copy).toContain(`Team Free covers up to ${freeSeats} people, including guests`);
            expect(copy).toContain(`${usd(seatPrice.amountMinor)} per active owner, admin or member per month`);
            expect(copy).toMatch(/guests are free/i);
        }
    } finally {
        vi.unstubAllGlobals();
        vi.resetModules();
    }
});

it('prerenders the plan retention limits in the badge showcase', () => {
    const rendered = new DOMParser().parseFromString(render('/badges'), 'text/html');
    const lite = CATALOG.config.plans.find((plan) => plan.id === 'lite')!;
    const plus = CATALOG.config.plans.find((plan) => plan.id === 'plus')!;
    for (const [id, days] of [
        [CATALOG.free.id, CATALOG.free.limits.sessionRetentionDays],
        [lite.id, lite.limits.sessionRetentionDays],
        [plus.id, plus.limits.sessionRetentionDays],
    ] as const) {
        const row = rendered.querySelector(`[data-phases] [data-plan="${id}"]`)?.parentElement;
        const duration = days === 365 ? '1 year' : `${days} days`;
        expect(row?.textContent).toContain(duration);
    }
});
