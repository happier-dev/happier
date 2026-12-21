import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

import { SessionAboutResources, SessionAboutResourcesItem } from './SessionAboutResources';

afterEach(standardCleanup);

it.each([
    ['answering', false, true],
    ['no longer answering', true, false],
] as const)('says nothing is running only while the Machine is %s', async (_name, held, claimsEmpty) => {
    const screen = await renderScreen(<SessionAboutResourcesItem machineName="build-box" onPress={() => {}}
        resources={{ reading: { state: 'empty' }, held, offline: false, failure: undefined, refused: false }} />);
    try {
        const text = screen.getTextContent();
        if (claimsEmpty) expect(text).toContain('Nothing is running for this session');
        else {
            expect(text).not.toContain('Nothing is running');
            expect(text).toContain('Couldn’t be measured');
        }
    } finally { await screen.unmount(); }
});

// One message per state (DESIGN-ACCEPT-1219 info-about): with no figure, the reason is the row's answer, so no "—"
// stands beside or under the label as a second way of saying the same thing. A refused read keeps its "—".
it.each([
    ['offline', { reading: undefined, held: false, offline: true, failure: undefined, refused: false }, 'build-box is offline', false],
    ['refused', { reading: undefined, held: false, offline: false, failure: undefined, refused: true }, null, true],
    // The first reading has not arrived yet (lab r3b info-states "Measuring…").
    ['not yet read', { reading: undefined, held: false, offline: false, failure: undefined, refused: false }, 'Measuring…', false],
] as const)('says why a %s row has no figure without a dash for the same thing', async (_name, resources, reason, dash) => {
    const screen = await renderScreen(<SessionAboutResourcesItem machineName="build-box" onPress={() => {}} resources={resources} />);
    try {
        const text = screen.getTextContent();
        if (reason) expect(text).toContain(reason);
        expect(text.includes('—')).toBe(dash);
    } finally { await screen.unmount(); }
});

// DESIGN-ACCEPT-1221 S9: while the Session's Machine is still being worked out, About has no answer yet, not a "—".
it('shows no dash while the Session\'s Machine is still being resolved', async () => {
    const screen = await renderScreen(<SessionAboutResources serverId="about-resources-home" sessionId="not-yet-listed" />);
    try {
        expect(screen.findByTestId('session-info-resources')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('—');
    } finally { await screen.unmount(); }
});
