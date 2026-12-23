// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { render } from '../../../entry-server';
import { CLOUD_STATUS_BADGE_URL } from '../../engines/cloudStatus';
import { INCIDENTS_URL } from './status';

describe('/status as prerendered', () => {
    const doc = new DOMParser().parseFromString(render('/status'), 'text/html');
    const main = doc.querySelector('#main')!;

    it('shows the monitor’s own badge until the page script has read a state, and claims none itself', () => {
        expect(main.querySelector(`[data-status] img[src="${CLOUD_STATUS_BADGE_URL}"]`)).not.toBeNull();
        expect(main.querySelector('[data-status]')?.getAttribute('data-state')).toBe('static');
        expect(main.textContent).not.toMatch(/operational|is up|is down/i);
    });

    it('links past incidents and the ways to report a problem', () => {
        const hrefs = [...main.querySelectorAll('a')].map((a) => a.getAttribute('href'));
        expect(hrefs).toContain(INCIDENTS_URL);
        expect(hrefs).toContain('https://github.com/happier-dev/happier/issues/new');
        expect(hrefs.some((href) => href?.startsWith('https://discord.gg/'))).toBe(true);
    });
});
