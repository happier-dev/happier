import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { renderScreen } from '@/dev/testkit';

describe('the page of one experiment', () => {
    it('says that a faster try broke paying, and what still works', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const screen = await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="ended" open="try-3" /></AppPaneProvider>);
        const text = screen.getTextContent();
        expect(text).toContain('Paying doesn’t work any more');
        expect(text).toContain('Two of five test payments were refused.');
        expect(text).toContain('Customers can still write to you');
    });

    it('names the best version and what measuring it again said', async () => {
        const { ExperimentPageSpecimen } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const text = (await renderScreen(<AppPaneProvider><ExperimentPageSpecimen scene="ended" /></AppPaneProvider>)).getTextContent();
        expect(text).toContain('1.8 instead of 3.4 seconds');
        expect(text).toContain('Under 2 s');
        expect(text).toContain('measured twice');
    });

    it('opens the window with its options, and refuses a number that is already reached', async () => {
        const { ExperimentStartSpecimen } = await import('@/components/dev/experiments/ExperimentStartSpecimen');
        const screen = await renderScreen(<ExperimentStartSpecimen window="already" options />);
        expect(screen.getTextContent()).toContain('It’s at 3.4 seconds already.');
    });

    it('asks for everything where nothing is known yet', async () => {
        const { ExperimentStartSpecimen } = await import('@/components/dev/experiments/ExperimentStartSpecimen');
        const text = (await renderScreen(<ExperimentStartSpecimen window="open" />)).getTextContent();
        expect(text).toContain('What should get better?');
        expect(text).toContain('How it’s measured');
    });

    it('shows a proposal as its number, what is good enough, what must stay and how it is measured', async () => {
        const { ExperimentProposalSpecimen } = await import('@/components/dev/experiments/ExperimentStartSpecimen');
        const text = (await renderScreen(<ExperimentProposalSpecimen measured />)).getTextContent();
        for (const part of ['3.4', 'seconds', 'Under 2 seconds', 'All 214 tests pass']) expect(text).toContain(part);
        expect((await renderScreen(<ExperimentProposalSpecimen measured={false} />)).getTextContent()).toContain('is good enough');
    });

    it('puts the newest try first in the list of a phone, with what was measured so far', async () => {
        const { ExperimentTryList } = await import('./ExperimentTryList');
        const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
        const rows = async (compact: boolean) => (await renderScreen(<ExperimentTryList view={EXPERIMENT_SCENES.running!} openId={null} compact={compact} onOpen={() => {}} />)).getTextContent();
        const [phone, wide] = [await rows(true), await rows(false)];
        expect(phone.indexOf('Make every page in advance')).toBeLessThan(phone.indexOf('Send smaller pictures'));
        expect(wide.indexOf('Make every page in advance')).toBeGreaterThan(wide.indexOf('Send smaller pictures'));
        expect(phone).toContain('2.0 s');
    });
});
