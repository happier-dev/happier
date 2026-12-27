import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LOCALES, LocaleProvider, type Locale } from '../i18n';
import { registerAllOverlays } from '../i18n/overlays.server';
import { OpenPage } from '../pages/OpenPage';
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

describe('Teams before their release', () => {
    // Except “sales team” (ca, pt) and “with one command” (ru), which share the word.
    const TEAM_WORDS: Record<Locale, RegExp> = {
        en: /\bteams?\b/i, ca: /\bequips?\b(?! comercial)/i, es: /\bequipos?\b/i, fr: /équipes?/i, it: /\bteam\b/i, ja: /チーム/,
        pl: /zesp[oó]ł/i, pt: /\bequipes?\b(?! de vendas)/i, ru: /команд(?!ой)/i, 'zh-Hans': /团队/, 'zh-Hant': /團隊/,
    };

    it.each(LOCALES)('says nothing about Teams on the plans and open pages in %s', (locale) => {
        expect(plansRelease.teamsLive).toBe(false);
        registerAllOverlays();
        for (const [path, page] of [['/plans', <PlansPage />], ['/open', <OpenPage />]] as const) {
            const html = renderToStaticMarkup(<LocaleProvider locale={locale} path={path}>{page}</LocaleProvider>);
            expect(html.length).toBeGreaterThan(3000);
            // The shared footer links to self-hosting for a company, which isn't the Teams feature.
            const content = html.replace(/<(header|footer|nav)\b.*?<\/\1>/gs, ' ').replace(/<[^>]+>/g, ' ');
            expect(content, path).not.toMatch(TEAM_WORDS[locale]);
            expect(html).not.toContain('id="teams"');
        }
    });
});
