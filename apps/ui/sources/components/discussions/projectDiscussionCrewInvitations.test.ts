import { describe, expect, it } from 'vitest';
import { projectDiscussionCrewInvitations } from './projectDiscussionCrewInvitations';
import { projectDiscussionModelParticipantDisplayV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { DiscussionModelParticipantV1 } from '@happier-dev/protocol/discussions/participants';

function invited(id: string, createdAt: number, crewId: string, inviter = 'lead'): DiscussionModelParticipantV1 {
    return {
        participant: { kind: 'model', participantSlotId: id }, createdAt, answerPolicy: 'when_addressed',
        sessionId: id === 'started' ? 'session' : null,
        invitedByAccountId: inviter, crewInvitation: true,
        launch: { kind: 'crew_member', crewId, crewRowId: id,
            display: { name: id, agentIdentity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
    };
}

describe('Crew invitation thread projection', () => {
    it('joins same-inviter invitations between posts, retaining private Crew boundaries only for the inviter', () => {
        const earlier = invited('started', 10, 'first');
        const near = invited('pending', 11, 'first');
        const otherCrew = invited('other', 12, 'second');
        const otherInviter = invited('peer', 13, 'first', 'peer');
        const later = invited('late', 30, 'first');
        const old = { ...invited('legacy', 31, 'first'), invitedByAccountId: undefined, crewInvitation: undefined };
        const messages = [{ createdAt: 20, seq: 1 }];
        const participants = [near, earlier, otherCrew, otherInviter, later, old];
        const read = (rows: Parameters<typeof projectDiscussionCrewInvitations>[0]['participants'], hasMoreOlder = false) =>
            projectDiscussionCrewInvitations({ participants: rows, messages, hasMoreOlder })
                .map(({ members, pendingCount, crewId, afterMessageSeq }) => [members.length, pendingCount, crewId, afterMessageSeq]);
        expect(read(participants)).toEqual([
            [2, 1, 'first', null], [1, 1, 'second', null], [1, 1, 'first', null], [1, 1, 'first', 1],
        ]);
        expect(read(participants.map(({ launch, ...row }) => ({ ...row, display: projectDiscussionModelParticipantDisplayV1(launch) })))).toEqual([
            [3, 2, null, null], [1, 1, null, null], [1, 1, null, 1],
        ]);
        expect(read(participants, true)).toEqual([[1, 1, 'first', 1]]);
    });
});
