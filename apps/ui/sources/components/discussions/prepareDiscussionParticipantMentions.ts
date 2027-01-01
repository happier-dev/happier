import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { discussionParticipantCanAnswerV1, type DiscussionModelParticipantV1 } from '@happier-dev/protocol/discussions/participants';
import type { DiscussionExecutableParticipantInviteOutcome } from '@/sync/api/discussions/discussionActions';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import type { DiscussionComposerValue } from './DiscussionComposer';
import type { useDiscussionParticipantManagement } from './useDiscussionParticipantManagement';
import { buildDiscussionContent, readDiscussionMentionParticipant } from './discussionComposerDocument';
import { labelDiscussionAgentMentions } from './discussionParticipantPresentation';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { parseComposerStructuredInputMentionsForText } from '@/sync/domains/input/draftValues/sessionDraftValueTypes';

type Refusal = Exclude<DiscussionExecutableParticipantInviteOutcome, Readonly<{ kind: 'succeeded' }>>;
export type DiscussionParticipantMentionPreparation = Readonly<{ kind: 'ready'; content: ReturnType<typeof buildDiscussionContent>; sessions: ReadonlyMap<string, string> }>
    | Readonly<{ kind: 'refused'; outcome: Refusal }>;

/** Explicit Send only: resolve saved slots through their current ordinary invitation owner. */
export async function prepareDiscussionParticipantMentions(input: Readonly<{
    document: DiscussionComposerValue;
    discussionId: string;
    repository: DiscussionRepository;
    inviteExecutable: ReturnType<typeof useDiscussionParticipantManagement>['inviteExecutable'];
    isCurrent(): boolean;
    alreadyAskedSessionIds?: readonly string[];
    recipientSlotIds?: readonly string[];
}>): Promise<DiscussionParticipantMentionPreparation> {
    const refuse = (errorCode: string): DiscussionParticipantMentionPreparation => ({ kind: 'refused', outcome: { kind: 'failed', errorCode } });
    if (!input.isCurrent()) return refuse('canceled');
    const mentions = parseComposerStructuredInputMentionsForText(input.document.mentions, input.document.text).mentions;
    const slots = [...new Set([...(input.recipientSlotIds ?? []), ...mentions.flatMap(mention => {
        const participant = readDiscussionMentionParticipant(mention);
        return participant?.kind === 'model' ? [participant.participantSlotId] : [];
    })])];
    const buildContent = (sessions?: ReadonlyMap<string, string>) => {
        const alreadyAsked = input.alreadyAskedSessionIds;
        const addressed = alreadyAsked?.length ? mentions.filter(mention => {
            const reference = readDiscussionMentionParticipant(mention);
            const sessionId = reference?.kind === 'session' ? reference.sessionId
                : reference?.kind === 'model' ? sessions?.get(reference.participantSlotId) : undefined;
            return sessionId === undefined || !alreadyAsked.includes(sessionId);
        }) : mentions;
        return buildDiscussionContent(input.document.text, addressed, sessions);
    };
    if (slots.length === 0) return { kind: 'ready', content: buildContent(), sessions: new Map() };
    try {
        const roster = await input.repository.participants(input.discussionId);
        if (!input.isCurrent()) return refuse('canceled');
        if (roster.kind !== 'succeeded') return { kind: 'refused', outcome: roster };
        const participantBySlot = new Map<string, Extract<typeof roster.value.participants[number], { sessionId: string | null }>>();
        for (const row of roster.value.participants) {
            if ('sessionId' in row && !participantBySlot.has(row.participant.participantSlotId)) {
                participantBySlot.set(row.participant.participantSlotId, row);
            }
        }
        const sessions = new Map<string, string>();
        const toLaunch: DiscussionModelParticipantV1[] = [];
        for (const slot of slots) {
            if (!input.isCurrent()) return refuse('canceled');
            const participant = participantBySlot.get(slot);
            if (!participant) return refuse('discussion_invalid_mention');
            if (participant.sessionId) { sessions.set(slot, participant.sessionId); continue; }
            // Naming a member that only reads never starts it: it would read and stay silent.
            if (!discussionParticipantCanAnswerV1(participant.answerPolicy)) return refuse('discussion_participant_reads_only');
            if (!('launch' in participant)) return refuse(participant.launchUnavailable
                ? 'discussion_participant_launch_unavailable' : 'discussion_participant_start_requires_inviter');
            toLaunch.push(participant);
        }
        for (const { participant: { participantSlotId: slot }, launch, answerPolicy } of toLaunch) {
            const started = await input.inviteExecutable({ kind: 'model', launch }, { participantSlotId: slot, answerPolicy, ...(isDiscussionCrewParticipantLaunch(launch) ? { startNow: true } : {}) });
            if (!input.isCurrent()) return refuse('canceled');
            if (!started) return { kind: 'refused', outcome: { kind: 'checking' } };
            if (started.kind !== 'succeeded') return { kind: 'refused', outcome: started };
            const bound = 'modelParticipant' in started.value ? started.value.modelParticipant : undefined;
            if (bound?.participant.participantSlotId !== slot || !bound.sessionId) return { kind: 'refused', outcome: { kind: 'checking' } };
            sessions.set(slot, bound.sessionId);
        }
        const participants = roster.value.participants.map(row => 'sessionId' in row && row.sessionId === null
            ? { ...row, sessionId: sessions.get(row.participant.participantSlotId) ?? null }
            : row);
        return { kind: 'ready', sessions, content: labelDiscussionAgentMentions(
            buildContent(sessions), participants, input.repository.scope.serverId, readSessionRecordingVisibility(),
        ) };
    } catch {
        return input.isCurrent() ? { kind: 'refused', outcome: { kind: 'checking' } } : refuse('canceled');
    }
}
