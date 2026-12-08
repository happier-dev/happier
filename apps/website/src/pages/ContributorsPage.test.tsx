// @vitest-environment jsdom

import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { act } from 'react-dom/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContributorWall } from '../components/ContributorWall';
import { CONTRIBUTORS_PAGE } from '../data/plans';
import { LocaleProvider } from '../i18n';
import { ContributorsPage } from './ContributorsPage';

/** A `contributors.json` document. Logins are test values. */
const DOC = {
    updatedAt: '2026-11-29T06:00:00Z',
    total: 4,
    contributors: [
        { login: 'mara-k', avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4', profileUrl: 'https://github.com/mara-k', contributions: 3 },
        { login: 'jonas', avatarUrl: 'https://avatars.githubusercontent.com/u/2?v=4', profileUrl: 'https://github.com/jonas', contributions: 41 },
        { login: 'sofia', avatarUrl: 'https://avatars.githubusercontent.com/u/3?v=4', profileUrl: 'https://github.com/sofia', contributions: 1 },
        // Both end up in an href or a src, so neither may point anywhere but GitHub.
        { login: 'mallory', avatarUrl: 'https://avatars.githubusercontent.com/u/4', profileUrl: 'javascript:alert(1)', contributions: 9 },
        { login: 'not a login', avatarUrl: 'https://avatars.githubusercontent.com/u/5', profileUrl: 'https://github.com/x', contributions: 2 },
    ],
};

async function mountWall(fetchImpl: () => Promise<Response>) {
    vi.stubGlobal('fetch', vi.fn(fetchImpl));
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () =>
        root.render(
            <LocaleProvider locale="en" path="/contributors">
                <ContributorWall />
            </LocaleProvider>,
        ),
    );
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return { container, unmount: () => act(() => root.unmount()) };
}

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
});

describe('the contributors page', () => {
    it('prerenders the Contributor pass note, the repository link and a way to GitHub before any data', () => {
        const html = renderToStaticMarkup(
            <LocaleProvider locale="en" path="/contributors">
                <ContributorsPage />
            </LocaleProvider>,
        );
        const page = document.createElement('div');
        page.innerHTML = html;

        expect(page.textContent).toContain('merged pull request on happier-dev/happier');
        expect(page.querySelector('a[href="https://github.com/happier-dev/happier"]')).not.toBeNull();
        expect(page.querySelector(`a[href="${CONTRIBUTORS_PAGE.fallbackUrl}"]`)).not.toBeNull();
    });

    it('lists each GitHub contributor, most contributions first, linking to their profile', async () => {
        const { container, unmount } = await mountWall(async () => new Response(JSON.stringify(DOC), { status: 200 }));

        const rows = [...container.querySelectorAll('li a')];
        expect(rows.map((row) => row.getAttribute('href'))).toEqual([
            'https://github.com/jonas',
            'https://github.com/mara-k',
            'https://github.com/sofia',
        ]);
        expect(rows[0]?.textContent).toBe('@jonas41 contributions');
        expect(rows[2]?.textContent).toBe('@sofia1 contribution');
        expect(rows[0]?.querySelector('img')?.getAttribute('src')).toBe('https://avatars.githubusercontent.com/u/2?v=4&s=80');
        expect(container.textContent).toContain('4 contributors');
        await unmount();
    });

    it('keeps the link to GitHub when contributors.json cannot be read', async () => {
        const { container, unmount } = await mountWall(async () => new Response('not found', { status: 404 }));

        expect(container.querySelectorAll('li')).toHaveLength(0);
        expect(container.querySelector(`a[href="${CONTRIBUTORS_PAGE.fallbackUrl}"]`)).not.toBeNull();
        await unmount();
    });
});
