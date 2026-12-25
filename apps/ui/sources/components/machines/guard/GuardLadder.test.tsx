import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { MachineGuardLadderV1 } from '@happier-dev/protocol/machines/guard/guardViewV1';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { GuardLadder } from './GuardLadder';

afterEach(standardCleanup);

it('keeps the rows of two Sessions apart when one warm host process runs both', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
        const candidate = (sessionId: string, label: string) =>
            ({ ref: 'host-process', kind: 'session' as const, label, qualifier: 'idle', sessionId, footprintBytes: 1024 });
        const ladder: MachineGuardLadderV1 = {
            steps: [{ rung: 'idleSessions', enabled: true, status: 'next', freesAboutBytes: 2048,
                candidates: [candidate('one', 'Tidy the pantry'), candidate('two', 'Count the flour')] }],
            excluded: [],
            summary: { candidatesBytes: 2048, inUseBytes: 4096, workingBytes: 0, workingSessions: 0, notHappiersBytes: 0, leftAloneSessions: 0 },
        };
        const screen = await renderScreen(<GuardLadder ladder={ladder} lead="" stepSwitches={null} othersWorkCount={0} />);
        expect(screen.getTextContent()).toMatch(/Tidy the pantry.*Count the flour/s);
        expect(errors.mock.calls.filter(([message]) => /same key/.test(String(message)))).toEqual([]);
    } finally { errors.mockRestore(); }
});

it('says that a candidate is idle in the person\u2019s language, not in the daemon\u2019s English', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    try {
        const ladder: MachineGuardLadderV1 = {
            steps: [{ rung: 'browsers', enabled: true, status: 'next', freesAboutBytes: 1024,
                candidates: [{ ref: 'browser', kind: 'browser', label: 'Vorschau', qualifier: 'idle', sessionId: null, footprintBytes: 1024 }] }],
            excluded: [],
            summary: { candidatesBytes: 1024, inUseBytes: 4096, workingBytes: 0, workingSessions: 0, notHappiersBytes: 0, leftAloneSessions: 0 },
        };
        const screen = await renderScreen(<GuardLadder ladder={ladder} lead="" stepSwitches={null} othersWorkCount={0} />);
        expect(screen.getTextContent()).toContain(`Vorschau ${t('machineGuard.idle.idleNow')}`);
        expect(screen.getTextContent()).not.toMatch(/\bidle\b/);
    } finally { setPreferredLanguageFromSettings('en'); }
});
