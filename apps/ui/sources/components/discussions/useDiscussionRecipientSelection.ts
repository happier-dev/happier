import type { DiscussionParticipantRoster } from './useDiscussionParticipantManagement';
import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { DiscussionDraftRecipientV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { isDiscussionCrewParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { DiscussionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import { readComposerReferenceChipLabelV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { RECIPIENT_NOBODY_ID, buildRecipientMultiSelectModel, type RecipientMultiSelectModel } from '@/components/sessions/agentInput/routing/recipientMultiSelectModel';
import type { DiscussionDraft, DiscussionDraftContentOptions } from './useDiscussionDraft';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionDefaultResponderRefV1 } from '@happier-dev/protocol/discussions/settings';
import { discussionParticipantCanAnswerReplyV1, discussionParticipantCanAnswerV1 } from '@happier-dev/protocol/discussions/participants';
import { joinRecipientNames, resolveRecipientNamesLabel } from '@/components/sessions/agentInput/routing/RecipientChip';
import { t } from '@/text';
import { readDiscussionMentionParticipant } from './discussionComposerDocument';
import { canRequestDiscussionModelParticipantStart, labelDiscussionModelParticipant } from './discussionParticipantPresentation';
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

/** Why a member that hasn't started can't be asked by somebody who didn't invite it, under its own name. */
export function describeUnstartedMember(inviterName: string | null): string {
    return joinHappierFacts(t('session.collaboration.discussion.controls.crewNotStarted'),
        t('session.collaboration.discussion.controls.crewInviterCanStart', { inviter: inviterName }));
}

const nameRecipients = (labels: readonly string[]) => ({ summaryLabel: resolveRecipientNamesLabel(labels), summaryNames: joinRecipientNames(labels) });

/** Who a post asks when nobody is named: the Discussion's default, unless this draft asks nobody. */
export type DiscussionAnswerChoice = Readonly<{
    defaultResponder: DiscussionDefaultResponderRefV1 | null | undefined;
    unresolved?: 'loading' | 'unavailable';
    askNobody: boolean;
    setAskNobody(value: boolean): void;
}>;

export function discussionDefaultResponderChoices(roster: DiscussionParticipantRoster | null, archivedSessionIds?: ReadonlySet<string>) {
    return (roster?.participants ?? []).flatMap((row): DiscussionDefaultResponderRefV1[] => {
        if (!discussionParticipantCanAnswerV1(row.answerPolicy)) return [];
        const sessionId = 'sessionId' in row ? row.sessionId : row.participant.sessionId;
        return sessionId && archivedSessionIds?.has(sessionId) ? [] : [row.participant];
    });
}

function readUnboundDefault(roster: DiscussionParticipantRoster | null, responder: DiscussionDefaultResponderRefV1 | null | undefined) {
    if (responder?.kind !== 'model') return undefined;
    const row = roster?.participants.find(row =>
        'sessionId' in row && row.participant.participantSlotId === responder.participantSlotId);
    return row && 'sessionId' in row && row.sessionId === null && discussionParticipantCanAnswerV1(row.answerPolicy) ? row : undefined;
}

type WaitingDefault = Readonly<{
    kind: 'startsAtSend' | 'awaitingInviter';
    participantSlotId: string;
    memberName: string;
    inviterName: string | null;
}>;

/** The one sentence for a default that hasn't started, in To before sending and in the notice after it. */
/** A Crew member asked here whose Session doesn't run: its inviter starts it with Retry, everybody else reads who can. */
export function describeStoppedMember(name: string, startedBy: 'viewer' | string | null): string {
    const stopped = t('session.collaboration.discussion.controls.crewNotRunning', { name });
    return startedBy === 'viewer' ? stopped
        : joinHappierFacts(stopped, t('session.collaboration.discussion.controls.crewInviterCanStart', { inviter: startedBy }));
}

export function describeWaitingDefault(waiting: Readonly<{ memberName: string | null; inviterName: string | null }>): string {
    return waiting.memberName ? t('session.collaboration.discussion.controls.crewWaitsForInviter', { name: waiting.memberName, inviter: waiting.inviterName })
        : t('session.collaboration.discussion.controls.crewInviterFirst');
}

export type DiscussionRecipientSelection = Omit<RecipientMultiSelectModel<DiscussionDraftRecipientV2>, 'removedRecipients'> & Readonly<{
    withMentions(mentions: readonly ComposerStructuredInputMention[]): RecipientMultiSelectModel<DiscussionDraftRecipientV2>
        & Partial<Pick<DiscussionRecipientSelection, 'toggleCrew'>>;
    /** Asks a Crew by its members' ids, or takes them all back. Absent while the message itself says whom it asks. */
    toggleCrew?(memberIds: readonly string[]): void;
    waitingDefault?: WaitingDefault;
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
    /** Slots only another person can start, with who invited them. */
    const waitingSlots = new Map<string, string | null>();
    /** Agents that read along and never answer: named with their reason, not to be chosen. */
    const readers = new Map<string, Readonly<{ recipient: DiscussionDraftRecipientV2; name: string | null }>>();
    const add = (participant: DiscussionDraftRecipientV2) => participants.set(discussionRecipientKey(participant), participant);
    if (roster) add({ kind: 'account', accountId: roster.ownerAccountId });
    for (const grant of roster?.grants ?? []) if (grant.principal.kind === 'account') add(grant.principal);
    for (const row of roster?.participants ?? []) {
        if (row.answerPolicy === 'reads_only') {
            const sessionId = 'sessionId' in row ? row.sessionId : row.participant.sessionId;
            const recipient: DiscussionDraftRecipientV2 = sessionId ? { kind: 'session', sessionId } : row.participant;
            readers.set(discussionRecipientKey(recipient), { recipient, name: 'sessionId' in row && !sessionId ? labelDiscussionModelParticipant(row) : null });
        }
        if (!discussionParticipantCanAnswerV1(row.answerPolicy)) continue;
        if (!('sessionId' in row)) add(row.participant);
        else if (row.sessionId) {
            add({ kind: 'session', sessionId: row.sessionId });
            boundSlots.set(row.participant.participantSlotId, row.sessionId);
        } else if ('launch' in row && isDiscussionCrewParticipantLaunch(row.launch)) {
            add(row.participant);
            slotNames.set(row.participant.participantSlotId, row.launch.display.name);
        } else if ('display' in row) {
            add(row.participant);
            slotNames.set(row.participant.participantSlotId, labelDiscussionModelParticipant(row));
            if (!canRequestDiscussionModelParticipantStart(row)) {
                waitingSlots.set(row.participant.participantSlotId, row.invitedByAccountId ?? null);
            }
        }
    }
    const promote = (recipient: DiscussionDraftRecipientV2): DiscussionDraftRecipientV2 => {
        const sessionId = recipient.kind === 'model' ? boundSlots.get(recipient.participantSlotId) : undefined;
        return sessionId ? { kind: 'session', sessionId } : recipient;
    };
    return { participants, readers, slotNames, waitingSlots, promote };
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
    /** Opens the page's Invite; absent for somebody who may not invite. */
    onInviteAgent?(): void;
}>): DiscussionRecipientSelection {
    return React.useMemo<DiscussionRecipientSelection>(() => {
        const { participants, readers, slotNames, waitingSlots, promote } = readRecipientRoster(input.roster);
        const labelRecipient = (recipient: DiscussionDraftRecipientV2) => recipient.kind === 'model'
            ? slotNames.get(recipient.participantSlotId) ?? t('session.collaboration.discussion.participants.session')
            : input.label(recipient);
        const describeSlot = (participantSlotId: string) => {
            const inviter = waitingSlots.get(participantSlotId);
            return inviter === undefined ? { subtitle: t('session.collaboration.discussion.controls.crewNotStarted') }
                : { subtitle: describeUnstartedMember(inviter && input.label({ kind: 'account', accountId: inviter })), disabled: true as const };
        };
        const selection = buildRecipientMultiSelectModel({
            targets: [...participants.values()].map(recipient => ({ id: discussionRecipientKey(recipient), recipient, label: labelRecipient(recipient),
                ...(input.icon ? { icon: input.icon(recipient) } : {}),
                ...(recipient.kind !== 'account' ? { agent: true as const } : {}),
                ...(input.answerChoice?.defaultResponder && discussionRecipientKey(recipient) === discussionRecipientKey(input.answerChoice.defaultResponder)
                    ? { subtitle: t('session.collaboration.discussion.controls.defaultResponder') } : {}),
                ...(recipient.kind === 'model' ? describeSlot(recipient.participantSlotId) : {}) })),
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
        const activeDefault = responder && !askNobody && replyingTo === undefined && saved.length === 0
            && discussionDefaultResponderChoices(input.roster, input.archivedSessionIds)
                .some(ref => discussionRecipientKey(ref) === discussionRecipientKey(responder)) ? responder : null;
        const pendingModel = readUnboundDefault(input.roster, activeDefault);
        const waitingDefault: WaitingDefault | undefined = pendingModel ? {
            kind: canRequestDiscussionModelParticipantStart(pendingModel) ? 'startsAtSend' : 'awaitingInviter',
            participantSlotId: pendingModel.participant.participantSlotId,
            memberName: labelDiscussionModelParticipant(pendingModel),
            inviterName: pendingModel.invitedByAccountId ? input.label({ kind: 'account', accountId: pendingModel.invitedByAccountId })
                : 'launch' in pendingModel && input.viewerAccountId ? input.label({ kind: 'account', accountId: input.viewerAccountId }) : null,
        } : undefined;
        const inherited = activeDefault && waitingDefault?.kind !== 'awaitingInviter' ? promote(activeDefault) : null;
        const inheritedId = inherited ? discussionRecipientKey(inherited) : null;
        const toggleSaved = (id: string) => {
            if (askNobody) choice?.setAskNobody(false);
            if (!askNobody || !selection.selectedIds.includes(id)) selection.toggle(id);
        };
        // Without an agent there is one answer, Nobody, and the way to invite one.
        const withoutAgents = input.roster?.participants.length === 0;
        const answers = withoutAgents ? { answers: { onNobody: () => undefined }, ...(input.onInviteAgent ? { onInviteAgent: input.onInviteAgent } : {}) }
            : choice && selection.targets.some(target => target.agent) ? {
            answers: { onNobody: () => choice.setAskNobody(!askNobody) },
            toggle(id: string) {
                if (id === inheritedId) { choice.setAskNobody(true); return; }
                toggleSaved(id);
            },
        } : {};
        const viewerId = input.viewerAccountId === undefined ? null : `account:${input.viewerAccountId}`;
        const readerTargets = [...readers].map(([id, { recipient, name }]) => ({ id, recipient, label: name ?? labelRecipient(recipient),
            ...(input.icon ? { icon: input.icon(recipient) } : {}), agent: true as const, disabled: true as const,
            subtitle: t('session.collaboration.discussion.controls.crewReadsOnly') }));
        const model = { ...selection, ...answers, targets: [...selection.targets.filter(target => target.id !== viewerId), ...readerTargets],
            selectedIds: selection.selectedIds.filter(id => id !== viewerId) };
        // Nobody is named: whoever is here reads it, and whoever is added later.
        const toEveryone: Readonly<{ summaryAudience: string; checkedIds?: readonly string[] }> = { summaryAudience: t('session.collaboration.discussion.controls.andLater') };
        const nobody = { ...toEveryone, checkedIds: [RECIPIENT_NOBODY_ID], summaryLabel: resolveRecipientNamesLabel([]),
            summaryDetail: t('session.collaboration.discussion.controls.asksNobody') };
        const pending = (state: 'loading' | 'unavailable') => ({ checkedIds: [] as readonly string[], summaryLabel: t('session.participants.to'),
            summaryDetail: state === 'loading' ? t('common.loading') : t('session.collaboration.discussion.controls.answererUnknown') });
        const ordinary = (() => {
            if (reply) return { checkedIds: [discussionRecipientKey(reply)], ...nameRecipients([input.label(reply)]) };
            if (replyingTo && !input.roster) return pending(input.rosterFailed ? 'unavailable' : 'loading');
            if (replyingTo !== undefined) return { ...nobody, summaryDetail: replyingTo !== null && readers.has(`session:${replyingTo}`)
                ? t('session.collaboration.discussion.controls.nobodyAnswers') : undefined };
            if (askNobody) return nobody;
            if (saved.length > 0) return { checkedIds: saved.map(discussionRecipientKey).filter(id => id !== viewerId), ...nameRecipients(saved.map(labelRecipient)) };
            if (choice?.unresolved) return pending(choice.unresolved);
            if (inherited && inheritedId) return { ...toEveryone, checkedIds: [inheritedId],
                summaryDetail: t('session.collaboration.discussion.controls.answers', { name: labelRecipient(inherited) }) };
            // The default waits for whoever invited it, so this message asks nobody; it says so before it is sent.
            if (waitingDefault?.kind === 'awaitingInviter') return { checkedIds: [RECIPIENT_NOBODY_ID], summaryDetail: describeWaitingDefault(waitingDefault), summaryWraps: true as const };
            return answers.answers ? { ...toEveryone, checkedIds: [RECIPIENT_NOBODY_ID] } : toEveryone;
        })();
        const defaultId = responder ? discussionRecipientKey(promote(responder)) : null;
        const toggleCrew = (memberIds: readonly string[]) => {
            const others = saved.filter(recipient => !memberIds.includes(discussionRecipientKey(recipient)));
            const holdsDefault = defaultId !== null && memberIds.includes(defaultId);
            if (ordinary.checkedIds?.some(id => memberIds.includes(id))) {
                if (others.length !== saved.length) input.draft.setRecipients(others);
                if (holdsDefault && others.length === 0) choice?.setAskNobody(true);
                return;
            }
            if (askNobody) choice?.setAskNobody(false);
            if (others.length !== saved.length || (holdsDefault && saved.length === 0)) return;
            const first = memberIds.map(id => participants.get(id)).find(recipient => recipient !== undefined);
            if (first) input.draft.setRecipients([...saved, first]);
        };
        // To: Everyone is a message that names nobody; a reply or a mention in the text says itself whom it asks.
        const everyone = { checked: !('summaryLabel' in ordinary) || 'summaryAudience' in ordinary, ...(reply ? { disabled: true as const } : {}) };
        const base = { ...model, ...ordinary, everyone, ...(replyingTo === undefined ? { toggleCrew } : {}) };
        return {
            ...base,
            waitingDefault,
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
                return { ...model, everyone: { checked: false, disabled: true }, toggle: toggleSaved, checkedIds: [...named.keys()], ...nameRecipients([...named.values()]),
                    ...([...named.keys()].every(id => readers.has(id)) ? { summaryDetail: t('session.collaboration.discussion.controls.nobodyAnswers') } : {}) };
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
                if (!input.roster && (input.draft.recipients.length > 0 || responder?.kind === 'model')) {
                    return input.ensureRoster?.().then(roster => {
                        if (!roster) return null;
                        if (input.draft.recipients.length === 0) {
                            const pending = readUnboundDefault(roster, responder);
                            return prepare(pending && canRequestDiscussionModelParticipantStart(pending) ? [pending.participant] : []);
                        }
                        const { participants, promote } = readRecipientRoster(roster);
                        return prepare(input.draft.recipients.map(promote).filter(recipient => participants.has(discussionRecipientKey(recipient))));
                    }) ?? null;
                }
                if (waitingDefault?.kind === 'startsAtSend' && inherited?.kind === 'model') {
                    return prepare([inherited]);
                }
                return prepare(selection.selectedRecipients);
            },
        };
    }, [input.answerChoice, input.onInviteAgent, input.replyingTo, input.rosterFailed, input.archivedSessionIds, input.viewerAccountId, input.roster, input.ensureRoster, input.label, input.icon, input.resolveSlots, input.draft.recipients, input.draft.setRecipients, input.draft.replyTarget, input.draft.prepareContent]);
}
