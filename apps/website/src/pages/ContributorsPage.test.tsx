// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LocaleProvider } from '../i18n';
import { CONTRIBUTORS_GRAPH_URL } from '../r11/engines/publicWalls';
import { ContributorsPage } from './ContributorsPage';

describe('the contributors page', () => {
    it('prerenders the credit, the Contributor pass claim, both actions and a way to GitHub before any data', () => {
        const page = document.createElement('div');
        page.innerHTML = renderToStaticMarkup(
            <LocaleProvider locale="en" path="/contributors">
                <ContributorsPage />
            </LocaleProvider>,
        );

        expect(page.querySelector('h1')?.textContent).toBe('Everyone whose code is in Happier');
        expect(page.textContent).toContain('Happier grew out of Happy');
        expect(page.textContent).toContain('merged pull request on happier-dev/happier');
        expect(page.querySelector('#main a[href="https://github.com/happier-dev/happier"]')?.textContent).toBe('Contribute on GitHub');
        expect(page.querySelector('#main a[href="/supporters"]')?.textContent).toBe('Supporters');
        expect(page.querySelector(`#main a[href="${CONTRIBUTORS_GRAPH_URL}"]`)?.textContent).toBe('See every contributor on GitHub');
    });
});
