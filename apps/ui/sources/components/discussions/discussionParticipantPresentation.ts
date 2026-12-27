import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import { projectDiscussionModelParticipantDisplayV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { resolveModelParticipantDisplay } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { readComposerSessionSuggestionDisplay } from '@/sync/domains/input/suggestionSession';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';
import { t } from '@/text';

type RosterParticipant = DiscussionParticipantRoster['participants'][number];

export function discussionParticipantSessionId(row: RosterParticipant): string | null {
    return 'sessionId' in row ? row.sessionId : row.participant.sessionId;
}

/** The Agent identity the Agents panel may show to this viewer. */
export function resolveDiscussionParticipantPresentation(
    participant: RosterParticipant,
    serverId: string,
    sessionTitle: string | null,
    isSessionVisible: SessionRecordingVisibility,
) {
    const sessionId = discussionParticipantSessionId(participant);
    const address = sessionId === null ? null : { serverId, sessionId };
    const privateSession = address !== null && !isSessionVisible(address);
    const sessionLabel = t('session.collaboration.discussion.participants.session');
    if ('sessionId' in participant) {
        const launch = 'launch' in participant ? participant.launch : null;
        const modelLabel = t('session.collaboration.discussion.participants.model');
        if (privateSession) {
            return { label: sessionLabel, details: [sessionLabel], agentId: null, machineId: null, serverId, privateSession };
        }
        const display = 'display' in participant ? resolveModelParticipantDisplay(participant.display)
            : resolveModelParticipantDisplay(projectDiscussionModelParticipantDisplayV1(participant.launch), null, participant.launch.title?.trim() || null);
        const namedModel = display.modelLabel !== t('agentInput.model.useCliSettings');
        return {
            label: display.name ?? (namedModel ? display.modelLabel : display.agentLabel),
            details: [display.name || namedModel ? display.agentLabel : modelLabel],
            agentId: display.agentId, machineId: launch?.executionTarget.machineId ?? null, serverId, privateSession,
        };
    }
    const display = address && !privateSession ? readComposerSessionSuggestionDisplay(address) : null;
    return {
        label: (privateSession ? null : sessionTitle) ?? display?.title ?? t('session.collaboration.discussion.heldParticipant'),
        details: [sessionLabel, display?.agentLabel, display?.workspaceLabel],
        agentId: display?.agentId ?? null, machineId: display?.machineId ?? null, serverId, privateSession,
    };
}

/** The roster as this viewer reads it: Agents with the same name and Agent are numbered by who joined first. */
export function resolveDiscussionParticipantPresentations(
    participants: readonly RosterParticipant[],
    serverId: string,
    sessionTitles: readonly (string | null | undefined)[],
    isSessionVisible: SessionRecordingVisibility,
) {
    const presentations = participants.map((participant, index) =>
        resolveDiscussionParticipantPresentation(participant, serverId, sessionTitles[index] ?? null, isSessionVisible));
    return presentations.map((presentation, index) => {
        const earlier = presentations.filter((other, at) => other.label === presentation.label && other.agentId === presentation.agentId
            && (participants[at]!.createdAt - participants[index]!.createdAt || at - index) < 0).length;
        return earlier === 0 ? presentation : { ...presentation, label: `${presentation.label} ${earlier + 1}` };
    });
}
