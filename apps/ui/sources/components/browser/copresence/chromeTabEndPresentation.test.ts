import { describe, expect, it } from 'vitest';

import { presentChromeTabEnd } from './chromeTabEndPresentation';

// Edge, Brave and other Chromium browsers run the same extension.
describe('presentChromeTabEnd', () => {
    it.each(['offline', 'tabClosed', 'takenBack', 'stopped'] as const)('never sends the person to a browser they may not use (%s)', end => {
        for (const machineName of ['MacBook Pro', null]) {
            const { title, detail } = presentChromeTabEnd({ end, machineName, phone: false });
            expect(`${title} ${detail}`).not.toContain('Chrome');
        }
    });
});
