// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { APP_STORE_URL, DESKTOP_PLATFORMS, DESKTOP_RELEASES_PAGE, INSTALL_COMMAND_UNIX, LINUX_APPIMAGE_REQUIREMENTS_URL, RELEASE_PUBKEY } from '../data/downloads';
import { LocaleProvider } from '../i18n';
import { R11DownloadPage } from './R11DownloadPage';

function page(alpha: boolean) {
    const html = renderToStaticMarkup(<LocaleProvider locale="en" path="/download"><R11DownloadPage alpha={alpha} /></LocaleProvider>);
    return new DOMParser().parseFromString(html, 'text/html').querySelector('#main')!;
}
const before = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('/download', () => {
    it('leads with the invitation while nobody can install 0.3, shows the way to 0.2, and offers no file and no command', () => {
        const main = page(true);
        expect(main.querySelector('header [data-open-waitlist="download-hero"]')).not.toBeNull();
        expect(main.querySelector('header a[href="https://happier.dev"]')).not.toBeNull();
        expect(main.querySelector('#cli a[href="https://happier.dev"]')).not.toBeNull();
        expect(main.textContent).not.toMatch(/curl |iwr /);
        const files = [...main.querySelectorAll('a')].filter((link) => /\/releases\/|\/install\.|apps\.apple|play\.google/.test(link.href));
        expect(files).toEqual([]);
    });

    it('leads with the desktop app after the alpha, then the stores, and ends with the command line', () => {
        const main = page(false);
        expect(main.querySelector('[data-open-waitlist]')).toBeNull();
        const platforms = main.querySelector('#platforms')!;
        for (const build of DESKTOP_PLATFORMS) expect(platforms.querySelector(`a[href="${build.href}"]`)).not.toBeNull();
        const store = platforms.querySelector(`a[href="${APP_STORE_URL}"]`)!;
        expect(before(platforms.querySelector(`a[href="${DESKTOP_PLATFORMS[0]!.href}"]`)!, store)).toBe(true);
        expect(before(store, main.querySelector('#cli')!)).toBe(true);
    });

    it('keeps checksums, signature and requirements after the alpha', () => {
        const main = page(false);
        for (const href of [DESKTOP_RELEASES_PAGE, LINUX_APPIMAGE_REQUIREMENTS_URL]) expect(main.querySelector(`a[href="${href}"]`)).not.toBeNull();
        const cli = main.querySelector('#cli')!.textContent;
        expect(cli).toContain(INSTALL_COMMAND_UNIX);
        expect(cli).toContain(RELEASE_PUBKEY);
    });
});
