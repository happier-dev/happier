import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LocaleProvider } from '../i18n';
import { DownloadStats } from '../components/DownloadStats';
import { ISLANDS } from '../entries/_islands';
import { ISLAND_ATTR } from '../islands/props';
import { Hero } from './Hero';

describe('<Hero>', () => {
    it('loads the download counter component for the prerendered island', async () => {
        const html = renderToString(
            <LocaleProvider locale="en" path="/">
                <Hero />
            </LocaleProvider>,
        );

        expect(html).toContain(`${ISLAND_ATTR}="download-stats"`);
        const entry = ISLANDS['download-stats'];
        if (!entry || !('load' in entry)) throw new Error('Missing download counter island loader');
        expect(await entry.load()).toBe(DownloadStats);
    });
});
