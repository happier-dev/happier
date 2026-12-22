import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The only boundaries faked are the asset resolver (a build output) and the page location; the module import is real.
let assetUri = '';
vi.mock('expo-asset', () => ({ Asset: { fromModule: () => ({ uri: assetUri }) } }));
vi.mock('./localeAssets.generated', () => ({ LOCALE_ASSETS: { de: 1 } }));

declare global {
    // eslint-disable-next-line no-var
    var __localeEvaluations: number | undefined;
}

const directories: string[] = [];

/** A module whose first `failures` evaluations throw, as a URL whose stored response the browser cannot use. */
function unusableThenGoodModule(failures: number): string {
    const directory = mkdtempSync(join(tmpdir(), 'locale-loader-'));
    directories.push(directory);
    const file = join(directory, 'de.web.locale.bundle.mjs');
    writeFileSync(file, `globalThis.__localeEvaluations = (globalThis.__localeEvaluations ?? 0) + 1;
if (globalThis.__localeEvaluations <= ${failures}) throw new Error('unusable response');
export const bundle = { host: { settings: 'Einstellungen' }, plugins: {} };`);
    return pathToFileURL(file).href;
}

describe('web locale bundle loader', () => {
    beforeEach(() => {
        vi.resetModules();
        globalThis.__localeEvaluations = 0;
        vi.stubGlobal('location', { href: 'https://app.example.test/settings/language' });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        delete globalThis.__localeEvaluations;
        for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
    });

    it('loads the bundle in the same acquisition when its first URL cannot be used', async () => {
        assetUri = unusableThenGoodModule(1);
        const { loadLocaleBundle } = await import('./localeBundleLoaders.web');

        const bundle = await loadLocaleBundle('de');

        expect(bundle.host).toEqual({ settings: 'Einstellungen' });
        expect(globalThis.__localeEvaluations).toBe(2);
    });

    it('fails with the import error when a fresh URL fails too, and the next acquisition uses another fresh URL', async () => {
        assetUri = unusableThenGoodModule(2);
        const { loadLocaleBundle } = await import('./localeBundleLoaders.web');

        await expect(loadLocaleBundle('de')).rejects.toThrow('unusable response');
        const bundle = await loadLocaleBundle('de');

        expect(bundle.host).toEqual({ settings: 'Einstellungen' });
        expect(globalThis.__localeEvaluations).toBe(3);
    });
});
