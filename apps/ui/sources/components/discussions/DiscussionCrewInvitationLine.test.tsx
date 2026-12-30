import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DiscussionCrewInvitationLine } from './DiscussionCrewInvitationLine';

const members = [{ name: 'Lead', answers: true }, { name: 'Copywriter', answers: true }, { name: 'Reviewer', answers: false }];
const read = async (over: Partial<React.ComponentProps<typeof DiscussionCrewInvitationLine>> = {}, invitation: Partial<React.ComponentProps<typeof DiscussionCrewInvitationLine>['invitation']> = {}) => {
    const screen = await renderScreen(<DiscussionCrewInvitationLine inviterName={null} crew={{ name: 'Marketing crew', mark: () => null }}
        invitation={{ id: 'one', createdAt: 1, afterMessageSeq: null, inviterAccountId: 'me', crewId: 'crew', pendingCount: 3, members, ...invitation }} {...over} />);
    return screen.getTextContent();
};

afterEach(standardCleanup);

describe('DiscussionCrewInvitationLine', () => {
    it('names the Crew to its inviter, and who answers and who only reads', async () => {
        const text = await read();
        for (const part of ['You invited Marketing crew · 3 agents.', 'None started.', 'Lead and Copywriter answer when addressed; Reviewer reads only.']) expect(text).toContain(part);
    });

    it('follows how they stand now, and tells others only who invited how many', async () => {
        const text = await read({ inviterName: 'Sarah', crew: undefined }, { pendingCount: 0, crewId: null, members: members.slice(0, 2) });
        expect(text).toContain('Sarah invited 2 agents.');
        expect(text).toContain('All answer when addressed.');
        expect(text).not.toContain('started');
    });
});
