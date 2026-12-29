// @vitest-environment jsdom

import { act } from 'react-dom/test-utils';
import { describe, expect, it, vi } from 'vitest';

import { INSTALL_COMMAND_UNIX, INSTALL_COMMAND_WINDOWS, INSTALL_SCRIPT_PS1_URL, INSTALL_SCRIPT_URL } from './data/downloads';
import { ALPHA_MODE } from './r11/engines/alpha-shim.js';
import { SECURITY_KEYS } from './data/security';
import { render, routeManifest } from './entry-server';
import { ISLANDS } from './entries/_islands';
import { DEFAULT_LOCALE, LOCALE_META } from './i18n/locales';
import { ISLAND_ATTR } from './islands/props';
import { mountIslands } from './islands';

const routes = routeManifest();

function renderedPage(path: string) {
    return new DOMParser().parseFromString(render(path), 'text/html');
}

describe('public page output', () => {
    it.runIf(ALPHA_MODE)('shows no install command on /download while nobody can install 0.3', () => {
        const main = renderedPage('/download').querySelector('#main')!;
        expect(main.querySelector(`[${ISLAND_ATTR}="install-command"]`)).toBeNull();
        for (const command of [INSTALL_COMMAND_UNIX, INSTALL_COMMAND_WINDOWS]) expect(main.textContent).not.toContain(command);
    });

    it.skipIf(ALPHA_MODE).each([
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', INSTALL_COMMAND_WINDOWS, INSTALL_SCRIPT_PS1_URL, 'notepad'],
        ['Mozilla/5.0 (X11; Linux x86_64)', INSTALL_COMMAND_UNIX, INSTALL_SCRIPT_URL, 'less'],
    ])('offers the same installer to run and inspect on %s', async (userAgent, command, script, reader) => {
        vi.stubGlobal('navigator', { userAgent });
        const section = renderedPage('/download').querySelector('#cli')!;
        section.querySelectorAll(`[${ISLAND_ATTR}]:not([${ISLAND_ATTR}="install-command"])`).forEach(
            (island) => island.removeAttribute(ISLAND_ATTR),
        );
        document.body.append(section);

        try {
            await act(async () => mountIslands(DEFAULT_LOCALE, ISLANDS));
            expect(section.querySelector(`[${ISLAND_ATTR}="install-command"] code`)?.textContent).toBe(command);

            const disclosure = section.querySelector<HTMLDetailsElement>('.dl-cli-box details')!;
            disclosure.open = true;
            expect(disclosure.querySelector(`a[href="${script}"]`)).not.toBeNull();
            const commands = Array.from(disclosure.querySelectorAll('pre code'), (block) => block.textContent);
            expect(commands.find((block) => block?.includes(script))).toContain(reader);
        } finally {
            section.remove();
            vi.unstubAllGlobals();
        }
    });

    it.each(routes.filter(route => route.routePath === '/' && route.locale !== DEFAULT_LOCALE))(
        'keeps the self-host commands and translates the terminal guidance on $path', ({ path }) => {
            const terminal = renderedPage(path).querySelector('[data-section="self-host"]');
            const transcript = terminal?.textContent;
            expect(transcript).toContain('happier home create');
            expect(transcript).toContain('happier home pair-device');
            for (const english of ['Server installed', 'Personal Home created', 'Iroh reachability published', 'Next:']) {
                expect(transcript).not.toContain(english);
            }
        },
    );

    it('links every localized home header to published pages in the same language', () => {
        for (const home of routes.filter((route) => route.routePath === '/' && route.locale !== DEFAULT_LOCALE)) {
            const header = renderedPage(home.path).querySelector('header[data-cta-location="hero-nav"]')!;
            for (const routePath of ['/open', '/plans']) {
                const expected = routes.find((route) => route.locale === home.locale && route.routePath === routePath)!;
                const link = header.querySelector(`a[href="${expected.path}"]`);
                expect(link, `${home.path} → ${expected.path}`).not.toBeNull();
                expect(link?.getAttribute('hreflang')).not.toBe('en');
            }
        }
    });

    it('renders both distinct key disclosures without an English fallback on localized security pages', () => {
        for (const route of routes.filter((entry) => entry.routePath === '/security' && entry.locale !== DEFAULT_LOCALE)) {
            expect(route.path).toBe(`${LOCALE_META[route.locale].pathPrefix}/security`);
            const paragraphs = renderedPage(route.path).querySelectorAll('[data-section="security-keys"] p');
            expect(paragraphs).toHaveLength(SECURITY_KEYS.length);
            const disclosures = [...paragraphs].slice(-2).map((paragraph) => paragraph.textContent);
            expect(new Set(disclosures).size).toBe(2);
            for (const english of SECURITY_KEYS.slice(-2)) {
                expect(disclosures, route.path).not.toContain(english);
            }
        }
    });
});
