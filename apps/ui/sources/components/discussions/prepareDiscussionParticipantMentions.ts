import type { DiscussionExecutableParticipantInviteOutcome } from '@/sync/api/discussions/discussionActions';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import type { DiscussionComposerValue } from './DiscussionComposer';
import type { useDiscussionParticipantManagement } from './useDiscussionParticipantManagement';
import { buildDiscussionContent, readDiscussionMentionParticipant } from './discussionComposerDocument';
import { parseComposerStructuredInputMentionsForText } from '@/sync/domains/input/draftValues/sessionDraftValueTypes';

type Refusal = Exclude<DiscussionExecutableParticipantInviteOutcome, Readonly<{ kind: 'succeeded' }>>;
export type DiscussionParticipantMentionPreparation = Readonly<{ kind: 'ready'; content: ReturnType<typeof buildDiscussionContent> }>
    | Readonly<{ kind: 'refused'; outcome: Refusal }>;

/** Explicit Send only: resolve saved slots through their current ordinary invitation owner. */
export async function prepareDiscussionParticipantMentions(input: Readonly<{
    document: DiscussionComposerValue;
    discussionId: string;
    repository: DiscussionRepository;
    inviteExecutable: ReturnType<typeof useDiscussionParticipantManagement>['inviteExecutable'];
    isCurrent(): boolean;
}>): Promise<DiscussionParticipantMentionPreparation> {
    const refuse = (errorCode: string): DiscussionParticipantMentionPreparation => ({ kind: 'refused', outcome: { kind: 'failed', errorCode } });
    if (!input.isCurrent()) return refuse('canceled');
    const mentions = parseComposerStructuredInputMentionsForText(input.document.mentions, input.document.text).mentions;
    const slots = [...new Set(mentions.flatMap(mention => {
        const participant = readDiscussionMentionParticipant(mention);
        return participant?.kind === 'model' ? [participant.participantSlotId] : [];
    }))];
    if (slots.length === 0) return { kind: 'ready', content: buildDiscussionContent(input.document.text, mentions) };
    try {
        const roster = await input.repository.participants(input.discussionId);
        if (!input.isCurrent()) return refuse('canceled');
        if (roster.kind !== 'succeeded') return { kind: 'refused', outcome: roster };
        const participantBySlot = new Map<string, typeof roster.value.participants[number]>();
        for (const row of roster.value.participants) {
            if (row.participant.kind === 'model' && !participantBySlot.has(row.participant.participantSlotId)) {
                participantBySlot.set(row.participant.participantSlotId, row);
            }
        }
        const sessions = new Map<string, string>();
        const toLaunch: Array<Readonly<{ slot: string; participant: typeof roster.value.participants[number] & { launch: NonNullable<unknown> } }>> = [];
        for (const slot of slots) {
            if (!input.isCurrent()) return refuse('canceled');
            const participant = participantBySlot.get(slot);
            if (!participant || !('launch' in participant)) return refuse('discussion_invalid_mention');
            if (participant.sessionId) { sessions.set(slot, participant.sessionId); continue; }
            toLaunch.push({ slot, participant: participant as typeof toLaunch[number]['participant'] });
        }
        if (toLaunch.length > 0) {
            const launched = await Promise.all(toLaunch.map(async ({ slot, participant }) => ({
                slot,
                started: await input.inviteExecutable({ kind: 'model', launch: participant.launch as never }, {
                    participantSlotId: slot, answerPolicy: participant.answerPolicy,
                }),
            })));
            if (!input.isCurrent()) return refuse('canceled');
            for (const { slot, started } of launched) {
                if (!started) return { kind: 'refused', outcome: { kind: 'checking' } };
                if (started.kind !== 'succeeded') return { kind: 'refused', outcome: started };
                const bound = 'modelParticipant' in started.value ? started.value.modelParticipant : undefined;
                if (bound?.participant.participantSlotId !== slot || !bound.sessionId) return { kind: 'refused', outcome: { kind: 'checking' } };
                sessions.set(slot, bound.sessionId);
            }
        }
        return { kind: 'ready', content: buildDiscussionContent(input.document.text, mentions, sessions) };
    } catch {
        return input.isCurrent() ? { kind: 'refused', outcome: { kind: 'checking' } } : refuse('canceled');
    }
}
