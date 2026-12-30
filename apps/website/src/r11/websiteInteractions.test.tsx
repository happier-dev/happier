// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { LocaleProvider } from '../i18n';
import fr from '../i18n/messages/overlays/fr.json';
import { registerOverlay } from '../i18n/siteData';
import { ChangelogPage } from '../pages/ChangelogPage';
import { R11HomePage } from '../pages/R11HomePage';
import { StorePage } from '../pages/StorePage';
import { SelfHost } from '../sections/SelfHost';
import agents from './data/agents.js';
import teams from './data/teams.js';
import workflows from './data/workflows.js';
import { renderEditorialHtml } from './editorialRenderer';

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

it.each([
    ['/', R11HomePage],
    ['/store', StorePage],
    ['/changelog', ChangelogPage],
] as const)('leaves the sky and field on %s for its page script without a second painter', (path, Page) => {
    const page = parse(renderToStaticMarkup(<LocaleProvider locale="en" path={path}><Page /></LocaleProvider>));
    for (const selector of ['[data-sky-canvas]', '[data-field]']) {
        const canvases = page.querySelectorAll(selector);
        expect(canvases).toHaveLength(1);
        expect(canvases[0].closest('[data-island="r11-world"]')).toBeNull();
    }
});

it('shows simultaneous Team limits without offering account rotation', () => {
    const page = parse(renderEditorialHtml('teams', teams));
    const limits = page.querySelector('#limits')!;
    expect(limits.querySelector('[data-bars-replay]')).toBeNull();
    expect(limits.querySelectorAll('.ed-cmp li')).toHaveLength(3);
    expect(parse(renderEditorialHtml('agents', agents)).querySelector('#rotation .sc-facts')).toBeTruthy();
});

it.each([['agents', agents], ['workflows', workflows]] as const)('exposes active ledger Copy controls on %s', (slug, data) => {
    const page = parse(renderEditorialHtml(slug, data));
    const buttons = [...page.querySelectorAll('.ed-lg__proof button[data-copy]')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button.closest('[aria-hidden="true"]')).toBeNull();

    const mobileButtons = [...page.querySelectorAll('.ed-lg__body button[data-copy]')];
    expect(mobileButtons.filter((button) => !button.closest('[inert]'))).toHaveLength(1);
});

it('draws the Personal Home without an encrypted packet', () => {
    registerOverlay('fr', fr);
    const page = parse(renderToStaticMarkup(<LocaleProvider locale="fr" path="/fr"><SelfHost /></LocaleProvider>));
    expect(page.querySelectorAll('.stackrow__icon')).toHaveLength(3);
    expect(page.querySelector('.wire__packet')).toBeNull();
});
