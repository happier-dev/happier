import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DiscussionCrewInvite } from './DiscussionCrewInvite';
import type { DiscussionCrewPickerMember } from './useDiscussionCrewPicker';

const ready = (crewRowId: string, name: string): DiscussionCrewPickerMember => ({ crewRowId, name, job: `${name} job`, agentId: 'claude', machineId: null, state: 'ready',
    launch: { kind: 'crew_member', crewId: 'crew-1', crewRowId, display: { name, agentIdentity: 'agent:claude' } } as never });
const members: readonly DiscussionCrewPickerMember[] = [
    ready('lead', 'Planner'), ready('copy', 'Copywriter'),
    { crewRowId: 'old', name: 'Reviewer', job: 'Reviews', agentId: 'claude', state: 'cannotAnswer', reason: 'background' },
    { crewRowId: 'here', name: 'Researcher', job: 'Reads', agentId: 'claude', state: 'invited' },
];
const render = (over: Partial<React.ComponentProps<typeof DiscussionCrewInvite>> = {}) => {
    const onInvite = vi.fn();
    return renderScreen(<DiscussionCrewInvite crew={{ crewId: 'crew-1', name: 'Marketing' }} members={members} pending={false} failed={false}
        onRetry={vi.fn()} chosen={null} groupStartPreviews={() => ({ runsOn: [], account: [] })} onChooseComputer={vi.fn()} onInvite={onInvite} onBack={vi.fn()} {...over} />).then(screen => ({ screen, onInvite }));
};

afterEach(standardCleanup);

describe('DiscussionCrewInvite', () => {
    it('invites the members that can answer, without the one the person unticked, and starts nobody', async () => {
        const { screen, onInvite } = await render();
        await screen.pressByTestIdAsync('discussion-crew-invite.member.copy');
        await screen.pressByTestIdAsync('discussion-crew-invite.invite');
        expect(onInvite).toHaveBeenCalledWith({ crewId: 'crew-1', crewRowIds: ['lead'], startNow: false, answerPolicies: {} });
    });

    it('keeps the button that invites out of what scrolls, so a long Crew never hides it', async () => {
        const { screen } = await render();
        const scroll = screen.findByTestId('discussion-crew-invite.scroll');
        expect(scroll?.findAll(node => node.props.testID === 'discussion-crew-invite.member.lead').length).toBeGreaterThan(0);
        expect(scroll?.findAll(node => node.props.testID === 'discussion-crew-invite.invite')).toEqual([]);
        expect(screen.findByTestId('discussion-crew-invite.invite')).toBeTruthy();
    });

    it('keeps a member that cannot answer, and one that is here already, from being chosen', async () => {
        const { screen } = await render();
        for (const id of ['old', 'here']) expect(screen.findByTestId(`discussion-crew-invite.member.${id}`)?.props.disabled).toBe(true);
    });

    it('opens a draft again with only the members it holds, and lets all of them be taken back', async () => {
        const { screen, onInvite } = await render({ chosen: ['copy'], startNow: true });
        await screen.pressByTestIdAsync('discussion-crew-invite.member.copy');
        await screen.pressByTestIdAsync('discussion-crew-invite.invite');
        expect(onInvite).toHaveBeenCalledWith({ crewId: 'crew-1', crewRowIds: [], startNow: true, answerPolicies: {} });
    });

    it('sends how each member takes part, and keeps one that only reads from being the default responder', async () => {
        const { screen, onInvite } = await render({ defaultResponder: true });
        const responder = () => screen.findByTestId('discussion-crew-invite.default-responder')?.props;
        expect(responder()).toMatchObject({ value: true, disabled: false });
        await screen.pressByTestIdAsync('discussion-crew-invite.policy.lead:reads_only');
        expect(responder()).toMatchObject({ value: false, disabled: true });
        await screen.pressByTestIdAsync('discussion-crew-invite.invite');
        expect(onInvite).toHaveBeenLastCalledWith({ crewId: 'crew-1', crewRowIds: ['lead', 'copy'], startNow: false, answerPolicies: { lead: 'reads_only' } });
        await screen.pressByTestIdAsync('discussion-crew-invite.policy.lead:when_addressed');
        await screen.pressByTestIdAsync('discussion-crew-invite.invite');
        expect(onInvite).toHaveBeenLastCalledWith({ crewId: 'crew-1', crewRowIds: ['lead', 'copy'], startNow: false,
            answerPolicies: { lead: 'when_addressed' }, defaultResponderRowId: 'lead' });
    });

    it('offers a computer where a member has none, and still invites it', async () => {
        const onChooseComputer = vi.fn();
        const { screen, onInvite } = await render({ onChooseComputer, groupStartPreviews: () => ({ account: [], runsOn: [
            { value: { kind: 'known', computerId: 'm1', computerName: 'leeroy-mbp' }, memberNames: ['Planner'] },
            { value: { kind: 'noComputerFound' }, memberNames: ['Copywriter'] }] }) });
        await screen.pressByTestIdAsync('discussion-crew-invite.choose-computer');
        expect(onChooseComputer).toHaveBeenCalledOnce();
        await screen.pressByTestIdAsync('discussion-crew-invite.invite');
        expect(onInvite.mock.lastCall?.[0].crewRowIds).toEqual(['lead', 'copy']);
    });
});
