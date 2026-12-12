import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LocaleProvider } from '../i18n';
import { PlansPage } from '../pages/PlansPage';
import { WEB_APP_URL } from './downloads';
import { PLAN_GROUPS } from './plans';
import { plansRelease } from './plansRelease';

describe('plan cards', () => {
    it('gives every card somewhere to go once purchases are live', () => {
        expect(plansRelease.purchasesLive).toBe(true);
        const cards = PLAN_GROUPS.flatMap((group) => group.cards);
        for (const card of cards) expect(card.href, card.id).not.toBeNull();
        // Paid plans are bought in the web app, where the account is.
        const plan = new URL('settings/plan', WEB_APP_URL).toString();
        expect(cards.find((card) => card.id === 'supporter')?.href).toBe(`${plan}?offer=supporter`);
        // Plus includes the Supporter Pack.
        const paid = cards.filter((candidate) => candidate.includesPack);
        expect(paid.map((card) => card.id)).toEqual(['plus']);
        for (const card of paid) expect(card.href, card.id).toBe(plan);
    });

    it('renders no disabled purchase pill on the plans page', () => {
        const html = renderToStaticMarkup(
            <LocaleProvider locale="en" path="/plans"><PlansPage /></LocaleProvider>,
        );
        expect(html).not.toContain('plan-pill--pending');
        expect(html).not.toMatch(/\bLite\b/i);
    });
});
