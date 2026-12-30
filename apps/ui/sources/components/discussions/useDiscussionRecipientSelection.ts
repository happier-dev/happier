import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import * as React from 'react';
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
import { prepareDiscussionContentForRecipients, readDiscussionMentionParticipant } from './discussionComposerDocument';
import type { ComposerStructuredInputMention } from '@/components/sessions/agentInput/structuredInputMentions';

export function discussionRecipientKey(participant: DiscussionParticipantRefV1): string {
    return participant.kind === 'account' ? `account:${participant.accountId}` : `session:${participant.sessionId}`;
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

export type DiscussionRecipientSelection = RecipientMultiSelectModel<DiscussionParticipantRefV1> & Readonly<{
    withMentions(mentions: readonly ComposerStructuredInputMention[]): RecipientMultiSelectModel<DiscussionParticipantRefV1>;
    /** Null retains the draft while the admitted roster needed by its defaults is unavailable. */
    prepareContent(content: DiscussionMessageContentV1, options?: DiscussionDraftContentOptions): DiscussionMessageContentV1 | null | Promise<DiscussionMessageContentV1 | null>;
}>;

/** A demanded, admitted roster supplies choices; display labels never admit a recipient. */
function admittedRecipients(roster: DiscussionParticipantRoster): readonly DiscussionParticipantRefV1[] {
    const participants = new Map<string, DiscussionParticipantRefV1>();
    const add = (participant: DiscussionParticipantRefV1) => participants.set(discussionRecipientKey(participant), participant);
    add({ kind: 'account', accountId: roster.ownerAccountId });
    for (const grant of roster.grants) if (grant.principal.kind === 'account') add(grant.principal);
    for (const row of roster.participants) {
        if (row.participant.kind === 'session') add(row.participant);
        else if ('sessionId' in row && row.sessionId) add({ kind: 'session', sessionId: row.sessionId });
    }
    return [...participants.values()];
}

export function useDiscussionRecipientSelection(input: Readonly<{
    draft: Pick<DiscussionDraft, 'recipients' | 'setRecipients' | 'replyTarget' | 'prepareContent'>;
    roster: DiscussionParticipantRoster | null;
    ensureRoster?: () => Promise<DiscussionParticipantRoster | null>;
    label(participant: DiscussionParticipantRefV1): string;
    /** The participant's mark in the To list's leading slot: an Agent's own mark or a person's face (lab §3b). */
    icon?(participant: DiscussionParticipantRefV1): React.ReactNode;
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
        const participants = input.roster ? admittedRecipients(input.roster) : [];
        const selection = buildRecipientMultiSelectModel({
            targets: participants.map(recipient => ({ id: discussionRecipientKey(recipient), recipient, label: input.label(recipient),
                ...(input.icon ? { icon: input.icon(recipient) } : {}),
                ...(recipient.kind === 'session' ? { agent: true as const } : {}),
                ...(recipient.kind === 'session' && recipient.sessionId === input.answerChoice?.defaultResponder?.sessionId
                    ? { subtitle: t('session.collaboration.discussion.controls.defaultResponder') } : {}) })),
            recipients: input.draft.recipients, key: discussionRecipientKey, onChange: input.draft.setRecipients,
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
            if (saved.length > 0) return { checkedIds: saved.map(discussionRecipientKey).filter(id => id !== viewerId), ...nameRecipients(saved.map(input.label)) };
            if (choice?.unresolved) return pending(choice.unresolved);
            if (inherited && inheritedId) return { ...everyone, checkedIds: [inheritedId],
                summaryDetail: t('session.collaboration.discussion.controls.asks', { name: input.label(inherited) }) };
            return answers.answers ? { ...everyone, checkedIds: [RECIPIENT_NOBODY_ID] } : everyone;
        })();
        const base = { ...model, ...ordinary };
        return {
            ...base,
            withMentions(mentions) {
                const named = new Map<string, string>();
                for (const mention of mentions) {
                    const participant = readDiscussionMentionParticipant(mention);
                    if (!participant || !('ref' in mention) || !mention.ref) continue;
                    const bound = participant.kind === 'model' ? input.roster?.participants.find(row =>
                        row.participant.kind === 'model' && row.participant.participantSlotId === participant.participantSlotId) : undefined;
                    const sessionId = bound && 'sessionId' in bound ? bound.sessionId : null;
                    const id = participant.kind !== 'model' ? discussionRecipientKey(participant)
                        : sessionId ? discussionRecipientKey({ kind: 'session', sessionId }) : participant.participantSlotId;
                    const label = readComposerReferenceChipLabelV1({ ref: mention.ref, token: mention.tokenText,
                        label: 'label' in mention ? mention.label : undefined })?.trim().replace(/^@/, '');
                    if (label) named.set(id, label);
                }
                if (named.size === 0) return base;
                if (reply && !named.has(discussionRecipientKey(reply))) named.set(discussionRecipientKey(reply), input.label(reply));
                return { ...model, toggle: toggleSaved, checkedIds: [...named.keys()], ...nameRecipients([...named.values()]) };
            },
            // An unavailable roster is not evidence that participants were removed.
            removedRecipients: input.roster ? selection.removedRecipients : [],
            prepareContent(content, options) {
                if (askNobody) return input.draft.prepareContent(content, { ...options, recipients: [] });
                if (!input.roster && prepareDiscussionContentForRecipients({ content, recipients: input.draft.recipients,
                    replyTarget: options?.replyTarget ?? input.draft.replyTarget ?? undefined }) !== content) {
                    return input.ensureRoster?.().then(roster => {
                        if (!roster) return null;
                        const keys = new Set(admittedRecipients(roster).map(discussionRecipientKey));
                        return input.draft.prepareContent(content, { ...options,
                            recipients: input.draft.recipients.filter(recipient => keys.has(discussionRecipientKey(recipient))) });
                    }) ?? null;
                }
                return input.draft.prepareContent(content, { ...options, recipients: selection.selectedRecipients });
            },
        };
    }, [input.answerChoice, input.replyingTo, input.rosterFailed, input.archivedSessionIds, input.viewerAccountId, input.roster, input.ensureRoster, input.label, input.icon, input.draft.recipients, input.draft.setRecipients, input.draft.replyTarget, input.draft.prepareContent]);
}
