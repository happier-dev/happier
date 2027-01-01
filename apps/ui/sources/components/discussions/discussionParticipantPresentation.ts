import type { DiscussionTextMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import { isDiscussionCrewParticipantLaunch, projectDiscussionModelParticipantDisplayV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { resolveModelParticipantDisplay } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { readComposerSessionSuggestionDisplay } from '@/sync/domains/input/suggestionSession';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';
import { t } from '@/text';

type RosterParticipant = DiscussionParticipantRoster['participants'][number];

type ModelRosterParticipant = Extract<RosterParticipant, { sessionId: string | null }>;

export function canRequestDiscussionModelParticipantStart(participant: ModelRosterParticipant): boolean {
    return 'launch' in participant || participant.launchUnavailable === true;
}

function readModelParticipantDisplay(participant: ModelRosterParticipant) {
    if ('display' in participant) return resolveModelParticipantDisplay(participant.display);
    const { launch } = participant;
    return resolveModelParticipantDisplay(projectDiscussionModelParticipantDisplayV1(launch), null,
        isDiscussionCrewParticipantLaunch(launch) ? undefined : launch.title?.trim());
}

/** An Agent's own name, or else the model it was chosen by. */
function labelModelDisplay(display: ReturnType<typeof resolveModelParticipantDisplay>): string {
    return display.name ?? (display.modelLabel !== t('agentInput.model.useCliSettings') ? display.modelLabel : display.agentLabel);
}

/** What a participant is called before it has a Session to name it. */
export function labelDiscussionModelParticipant(participant: ModelRosterParticipant): string {
    return labelModelDisplay(readModelParticipantDisplay(participant));
}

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
        const launch = 'launch' in participant && !isDiscussionCrewParticipantLaunch(participant.launch) ? participant.launch : null;
        const modelLabel = t('session.collaboration.discussion.participants.model');
        if (privateSession) {
            return { label: sessionLabel, details: [sessionLabel], agentId: null, machineId: null, serverId, privateSession };
        }
        const display = readModelParticipantDisplay(participant);
        const namedModel = display.modelLabel !== t('agentInput.model.useCliSettings');
        return {
            label: labelModelDisplay(display),
            details: [display.name || namedModel ? display.agentLabel : modelLabel],
            agentId: display.agentId, machineId: launch?.executionTarget.machineId ?? null, serverId, privateSession,
        };
    }
    const display = address && !privateSession ? readComposerSessionSuggestionDisplay(address) : null;
    return {
        label: (privateSession ? null : sessionTitle) ?? display?.title ?? t('session.collaboration.discussion.heldParticipant'),
        details: [sessionLabel, display?.agentLabel, display?.workspaceLabel],
        agentId: display?.agentId ?? null, machineId: display?.machineId ?? null, serverId, privateSession, sessionDisplay: display,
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
        if (presentation.privateSession) return presentation;
        const earlier = presentations.filter((other, at) => !other.privateSession && other.label === presentation.label && other.agentId === presentation.agentId
            && (participants[at]!.createdAt - participants[index]!.createdAt || at - index) < 0).length;
        return earlier === 0 ? presentation : { ...presentation, label: `${presentation.label} ${earlier + 1}` };
    });
}

/** Keep the roster name with an authored mention for members who cannot read the Agent's Session. */
export function labelDiscussionAgentMentions(
    content: DiscussionTextMessageContentV1,
    participants: readonly RosterParticipant[],
    serverId: string,
    isSessionVisible: SessionRecordingVisibility,
): DiscussionTextMessageContentV1 {
    if (!content.parts.some(part => part.t === 'mention' && part.participant.kind === 'session')
        || !participants.some(row => 'sessionId' in row && row.sessionId !== null)) return content;
    const labels = new Map<string, string>();
    // Every member reads this label, so it leaves out the title an Agent was started with, as their roster does.
    const untitled = participants.map(row => 'launch' in row && !isDiscussionCrewParticipantLaunch(row.launch) ? { ...row, launch: { ...row.launch, title: undefined } } : row);
    const presentations = resolveDiscussionParticipantPresentations(untitled, serverId, [], isSessionVisible);
    for (const [index, row] of participants.entries()) {
        const presentation = presentations[index]!;
        if ('sessionId' in row && row.sessionId && !presentation.privateSession) {
            labels.set(row.sessionId, presentation.label.normalize('NFC'));
        }
    }
    return { ...content, parts: content.parts.map(part => {
        if (part.t !== 'mention' || part.participant.kind !== 'session') return part;
        const label = labels.get(part.participant.sessionId);
        return label ? { ...part, label } : part;
    }) };
}
