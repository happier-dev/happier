import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { discussionParticipantCanAnswerV1 } from '@happier-dev/protocol/discussions/participants';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';

import { labelDiscussionModelParticipant } from './discussionParticipantPresentation';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';

export type DiscussionCrewInvitation = Readonly<{
    id: string; createdAt: number; afterMessageSeq: number | null; inviterAccountId: string;
    crewId: string | null; pendingCount: number;
    /** In the order they were invited: who answers when addressed, and who only reads. */
    members: readonly Readonly<{ name: string; answers: boolean }>[];
}>;

export function projectDiscussionCrewInvitations(input: Readonly<{
    participants: DiscussionParticipantRoster['participants'];
    messages: readonly Pick<DiscussionOpenedMessageV1, 'createdAt' | 'seq'>[];
    hasMoreOlder: boolean;
}>): readonly DiscussionCrewInvitation[] {
    const messages = input.messages.filter(message => message.createdAt > 0)
        .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq);
    const invitations = input.participants.flatMap(row =>
        'sessionId' in row && row.crewInvitation && row.invitedByAccountId
            ? [{ row, inviterAccountId: row.invitedByAccountId }] : []);
    invitations.sort((left, right) => left.row.createdAt - right.row.createdAt
        || left.row.participant.participantSlotId.localeCompare(right.row.participant.participantSlotId));

    const groups = new Map<string, Omit<DiscussionCrewInvitation, 'members' | 'pendingCount'> & { pendingCount: number; members: { name: string; answers: boolean }[] }>();
    let messageIndex = 0;
    for (const { row, inviterAccountId } of invitations) {
        while (messageIndex < messages.length && messages[messageIndex].createdAt <= row.createdAt) messageIndex++;
        // Older messages might separate invitations before the loaded window.
        if (input.hasMoreOlder && messageIndex === 0) continue;
        const afterMessageSeq = messages[messageIndex - 1]?.seq ?? null;
        const crewId = 'launch' in row && isDiscussionCrewParticipantLaunch(row.launch) ? row.launch.crewId : null;
        const key = JSON.stringify([afterMessageSeq, inviterAccountId, crewId]);
        const pending = row.sessionId === null ? 1 : 0;
        const member = { name: labelDiscussionModelParticipant(row), answers: discussionParticipantCanAnswerV1(row.answerPolicy) };
        const group = groups.get(key);
        if (group) {
            group.members.push(member);
            group.pendingCount += pending;
        } else groups.set(key, { id: row.participant.participantSlotId, createdAt: row.createdAt, afterMessageSeq,
            inviterAccountId, crewId, members: [member], pendingCount: pending });
    }
    return [...groups.values()];
}
