import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import * as React from 'react';
import type { DiscussionDraftRecipientV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { DiscussionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import { readComposerReferenceChipLabelV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { buildRecipientMultiSelectModel, type RecipientMultiSelectModel } from '@/components/sessions/agentInput/routing/recipientMultiSelectModel';
import type { DiscussionDraft, DiscussionDraftContentOptions } from './useDiscussionDraft';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionSessionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import { discussionParticipantCanAnswerReplyV1, discussionParticipantCanAnswerV1 } from '@happier-dev/protocol/discussions/participants';
import { RECIPIENT_NOBODY_ID } from '@/components/sessions/agentInput/definitions/createRecipientActionChip';
import { joinRecipientNames, resolveRecipientNamesLabel } from '@/components/sessions/agentInput/routing/RecipientChip';
import { t } from '@/text';
import { readDiscussionMentionParticipant } from './discussionComposerDocument';
import type { ComposerStructuredInputMention } from '@/components/sessions/agentInput/structuredInputMentions';

export function discussionRecipientKey(participant: DiscussionDraftRecipientV2): string {
    switch (participant.kind) {
        case 'account': return `account:${participant.accountId}`;
        case 'session': return `session:${participant.sessionId}`;
        case 'model': return `model:${participant.participantSlotId}`;
    }
}

/** What the empty field and the line beside Send say, read from the same resolved recipients as To. */
export function readDiscussionAddressing(recipients: Pick<RecipientMultiSelectModel<unknown>, 'checkedIds' | 'summaryNames' | 'summaryDetail'> | undefined):
Readonly<{ namedLabel: string | null; agentDecided: boolean }> {
    const named = (recipients?.checkedIds ?? []).filter(id => id !== RECIPIENT_NOBODY_ID);
    const detail = recipients?.summaryDetail;
    return { namedLabel: recipients?.summaryNames ?? null,
        agentDecided: detail !== undefined || named.some(id => !id.startsWith('account:')) };
}

const nameRecipients = (labels: readonly string[]) => ({ summaryLabel: resolveRecipientNamesLabel(labels), summaryNames: joinRecipientNames(labels) });

/** Who a post asks when nobody is named: the Discussion's default, unless this draft asks nobody. */
export type DiscussionAnswerChoice = Readonly<{
    defaultResponder: DiscussionSessionParticipantRefV1 | null | undefined;
    unresolved?: 'loading' | 'unavailable';
    askNobody: boolean;
    setAskNobody(value: boolean): void;
}>;

/** The bound Sessions here that can answer, by id: who may be the default. */
export function answeringSessionIds(roster: DiscussionParticipantRoster | null, archivedSessionIds?: ReadonlySet<string>): readonly string[] {
    return (roster?.participants ?? []).flatMap(row => {
        const sessionId = row.participant.kind === 'session' ? row.participant.sessionId : 'sessionId' in row ? row.sessionId : null;
        return sessionId && !archivedSessionIds?.has(sessionId) && discussionParticipantCanAnswerV1(row.answerPolicy) ? [sessionId] : [];
    });
}

export type DiscussionRecipientSelection = Omit<RecipientMultiSelectModel<DiscussionDraftRecipientV2>, 'removedRecipients'> & Readonly<{
    withMentions(mentions: readonly ComposerStructuredInputMention[]): RecipientMultiSelectModel<DiscussionDraftRecipientV2>;
    labelRecipient(recipient: DiscussionDraftRecipientV2): string;
    removedRecipients: readonly DiscussionParticipantRefV1[];
    removedRecipientSlots: readonly Extract<DiscussionDraftRecipientV2, { kind: 'model' }>[];
    /** Null retains the draft while the admitted roster needed by its defaults is unavailable. */
    prepareContent(content: DiscussionMessageContentV1, options?: DiscussionDraftContentOptions): DiscussionMessageContentV1 | null | Promise<DiscussionMessageContentV1 | null>;
}>;

/** A demanded, admitted roster supplies choices; display labels never admit a recipient. */
function readRecipientRoster(roster: DiscussionParticipantRoster | null) {
    const participants = new Map<string, DiscussionDraftRecipientV2>();
    const slotNames = new Map<string, string>();
    const boundSlots = new Map<string, string>();
    const add = (participant: DiscussionDraftRecipientV2) => participants.set(discussionRecipientKey(participant), participant);
    if (roster) add({ kind: 'account', accountId: roster.ownerAccountId });
    for (const grant of roster?.grants ?? []) if (grant.principal.kind === 'account') add(grant.principal);
    for (const row of roster?.participants ?? []) {
        if (!('sessionId' in row)) add(row.participant);
        else if (row.sessionId) {
            add({ kind: 'session', sessionId: row.sessionId });
            boundSlots.set(row.participant.participantSlotId, row.sessionId);
        } else if ('launch' in row && isDiscussionCrewParticipantLaunch(row.launch) && discussionParticipantCanAnswerV1(row.answerPolicy)) {
            add(row.participant);
            slotNames.set(row.participant.participantSlotId, row.launch.display.name);
        }
    }
    const promote = (recipient: DiscussionDraftRecipientV2): DiscussionDraftRecipientV2 => {
        const sessionId = recipient.kind === 'model' ? boundSlots.get(recipient.participantSlotId) : undefined;
        return sessionId ? { kind: 'session', sessionId } : recipient;
    };
    return { participants, slotNames, promote };
}

export function useDiscussionRecipientSelection(input: Readonly<{
    draft: Pick<DiscussionDraft, 'recipients' | 'setRecipients' | 'replyTarget' | 'prepareContent'>;
    roster: DiscussionParticipantRoster | null;
    ensureRoster?: () => Promise<DiscussionParticipantRoster | null>;
    label(participant: DiscussionParticipantRefV1): string;
    /** Resolves To's inactive slots at explicit Send through the same admission as @. */
    resolveSlots?(slotIds: readonly string[]): Promise<ReadonlyMap<string, string> | null>;
    /** The participant's mark in the To list's leading slot: an Agent's own mark or a person's face (lab §3b). */
    icon?(participant: DiscussionDraftRecipientV2): React.ReactNode;
    /** A reply to a person names nobody. Absent outside a reply. */
    replyingTo?: string | null;
    /** The roster could not be read, so nobody knows yet whether the replied Agent is asked. */
    rosterFailed?: boolean;
    /** Sessions this viewer sees as archived: the Home asks none of them. */
    archivedSessionIds?: ReadonlySet<string>;
    /** The person writing: never a choice of their own To. */
    viewerAccountId?: string;
    /** Absent where the Home has no applicable default responder. */
    answerChoice?: DiscussionAnswerChoice;
}>): DiscussionRecipientSelection {
    return React.useMemo<DiscussionRecipientSelection>(() => {
        const { participants, slotNames, promote } = readRecipientRoster(input.roster);
        const labelRecipient = (recipient: DiscussionDraftRecipientV2) => recipient.kind === 'model'
            ? slotNames.get(recipient.participantSlotId) ?? t('session.collaboration.discussion.participants.session')
            : input.label(recipient);
        const selection = buildRecipientMultiSelectModel({
            targets: [...participants.values()].map(recipient => ({ id: discussionRecipientKey(recipient), recipient, label: labelRecipient(recipient),
                ...(input.icon ? { icon: input.icon(recipient) } : {}),
                ...(recipient.kind === 'model' ? { subtitle: t('session.collaboration.discussion.controls.crewNotStarted') } : {}),
                ...(recipient.kind !== 'account' ? { agent: true as const } : {}),
                ...(recipient.kind === 'session' && recipient.sessionId === input.answerChoice?.defaultResponder?.sessionId
                    ? { subtitle: t('session.collaboration.discussion.controls.defaultResponder') } : {}) })),
            recipients: input.draft.recipients.map(promote), key: discussionRecipientKey, onChange: input.draft.setRecipients,
        });
        const choice = input.answerChoice;
        const askNobody = choice?.askNobody === true;
        const responder = choice?.defaultResponder;
        const { replyingTo } = input;
        const reply = replyingTo && !input.archivedSessionIds?.has(replyingTo) && input.roster?.participants.some(row =>
            (row.participant.kind === 'session' ? row.participant.sessionId : 'sessionId' in row ? row.sessionId : null) === replyingTo
                && discussionParticipantCanAnswerReplyV1(row.answerPolicy))
            ? { kind: 'session' as const, sessionId: replyingTo } : null;
        const saved = input.roster ? selection.selectedRecipients : input.draft.recipients;
        const inherited = responder && !askNobody && replyingTo === undefined && saved.length === 0
            && answeringSessionIds(input.roster, input.archivedSessionIds).includes(responder.sessionId) ? responder : null;
        const inheritedId = inherited ? discussionRecipientKey(inherited) : null;
        const toggleSaved = (id: string) => {
            if (askNobody) choice?.setAskNobody(false);
            if (!askNobody || !selection.selectedIds.includes(id)) selection.toggle(id);
        };
        const answers = choice && selection.targets.some(target => target.agent) ? {
            answers: { onNobody: () => choice.setAskNobody(!askNobody) },
            toggle(id: string) {
                if (id === inheritedId) { choice.setAskNobody(true); return; }
                toggleSaved(id);
            },
        } : {};
        const viewerId = input.viewerAccountId === undefined ? null : `account:${input.viewerAccountId}`;
        const model = { ...selection, ...answers, targets: selection.targets.filter(target => target.id !== viewerId),
            selectedIds: selection.selectedIds.filter(id => id !== viewerId) };
        // Nobody is named: whoever is here reads it, and whoever is added later.
        const everyone = { summaryAudience: t('session.collaboration.discussion.controls.andLater') };
        const nobody = { ...everyone, checkedIds: [RECIPIENT_NOBODY_ID], summaryLabel: resolveRecipientNamesLabel([]),
            summaryDetail: t('session.collaboration.discussion.controls.asksNobody') };
        const pending = (state: 'loading' | 'unavailable') => ({ checkedIds: [], summaryLabel: t('session.participants.to'),
            summaryDetail: state === 'loading' ? t('common.loading') : t('session.collaboration.discussion.controls.answererUnknown') });
        const ordinary = (() => {
            if (reply) return { checkedIds: [discussionRecipientKey(reply)], ...nameRecipients([input.label(reply)]) };
            if (replyingTo && !input.roster) return pending(input.rosterFailed ? 'unavailable' : 'loading');
            if (replyingTo !== undefined) return { ...nobody, summaryDetail: undefined };
            if (askNobody) return nobody;
            if (saved.length > 0) return { checkedIds: saved.map(discussionRecipientKey).filter(id => id !== viewerId), ...nameRecipients(saved.map(labelRecipient)) };
            if (choice?.unresolved) return pending(choice.unresolved);
            if (inherited && inheritedId) return { ...everyone, checkedIds: [inheritedId],
                summaryDetail: t('session.collaboration.discussion.controls.asks', { name: input.label(inherited) }) };
            return answers.answers ? { ...everyone, checkedIds: [RECIPIENT_NOBODY_ID] } : everyone;
        })();
        const base = { ...model, ...ordinary };
        return {
            ...base,
            labelRecipient,
            removedRecipientSlots: input.roster ? selection.removedRecipients.filter(recipient => recipient.kind === 'model') : [],
            withMentions(mentions) {
                const named = new Map<string, string>();
                for (const mention of mentions) {
                    const participant = readDiscussionMentionParticipant(mention);
                    if (!participant || !('ref' in mention) || !mention.ref) continue;
                    const bound = participant.kind === 'model' ? input.roster?.participants.find(row =>
                        row.participant.kind === 'model' && row.participant.participantSlotId === participant.participantSlotId) : undefined;
                    const sessionId = bound && 'sessionId' in bound ? bound.sessionId : null;
                    const id = participant.kind !== 'model' ? discussionRecipientKey(participant)
                        : sessionId ? discussionRecipientKey({ kind: 'session', sessionId }) : discussionRecipientKey(participant);
                    const label = readComposerReferenceChipLabelV1({ ref: mention.ref, token: mention.tokenText,
                        label: 'label' in mention ? mention.label : undefined })?.trim().replace(/^@/, '');
                    if (label) named.set(id, label);
                }
                if (named.size === 0) return base;
                if (reply && !named.has(discussionRecipientKey(reply))) named.set(discussionRecipientKey(reply), input.label(reply));
                return { ...model, toggle: toggleSaved, checkedIds: [...named.keys()], ...nameRecipients([...named.values()]) };
            },
            // An unavailable roster is not evidence that participants were removed.
            removedRecipients: input.roster ? selection.removedRecipients.filter(recipient => recipient.kind !== 'model') : [],
            prepareContent(content, options) {
                const replyTarget = options?.replyTarget ?? input.draft.replyTarget ?? undefined;
                const post = 'kind' in content ? content.kind === 'doc_passage_comment' ? content.content : null : content;
                const prepare = (recipients: readonly DiscussionDraftRecipientV2[]) => {
                    const slots = recipients.flatMap(recipient => recipient.kind === 'model' ? [recipient.participantSlotId] : []);
                    if (slots.length === 0) return input.draft.prepareContent(content, {
                        ...options, recipients: recipients.filter(recipient => recipient.kind !== 'model'),
                    });
                    return input.resolveSlots?.(slots).then(sessions => {
                        if (!sessions) return null;
                        const addressed = new Map<string, DiscussionParticipantRefV1>();
                        for (const recipient of recipients) {
                            if (recipient.kind !== 'model') {
                                addressed.set(discussionRecipientKey(recipient), recipient);
                                continue;
                            }
                            const sessionId = sessions.get(recipient.participantSlotId);
                            if (!sessionId) return null;
                            const session = { kind: 'session' as const, sessionId };
                            addressed.set(discussionRecipientKey(session), session);
                        }
                        return input.draft.prepareContent(content, { ...options, recipients: [...addressed.values()] });
                    }) ?? null;
                };
                if (askNobody || replyTarget || !post || post.parts.some(part => part.t === 'mention')) return prepare([]);
                if (!input.roster && input.draft.recipients.length > 0) {
                    return input.ensureRoster?.().then(roster => {
                        if (!roster) return null;
                        const { participants, promote } = readRecipientRoster(roster);
                        return prepare(input.draft.recipients.map(promote).filter(recipient => participants.has(discussionRecipientKey(recipient))));
                    }) ?? null;
                }
                return prepare(selection.selectedRecipients);
            },
        };
    }, [input.answerChoice, input.replyingTo, input.rosterFailed, input.archivedSessionIds, input.viewerAccountId, input.roster, input.ensureRoster, input.label, input.icon, input.resolveSlots, input.draft.recipients, input.draft.setRecipients, input.draft.replyTarget, input.draft.prepareContent]);
}
