import * as React from 'react';
import type { DiscussionOpenedMessageV1, DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import { readDiscussionMessagePartsV1, readDiscussionPublicReviewPinsV1, type DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionPublicReviewLinkV1 } from '@happier-dev/protocol/discussions/models';
import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';
import { buildDiscussionNobodyLocalId, type DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/references';

import { randomUUID } from '@/platform/randomUUID';
import type { DiscussionGuestPassOnSubmission } from '@/sync/ops/discussions/discussionRepository';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import type { DiscussionComposerPresentation } from './DiscussionComposer';
import { buildDiscussionContent } from './discussionComposerDocument';
import { readDiscussionPublicGuest } from './discussionTimelineProjection';
import type { DiscussionGuestPassOnMark, DiscussionGuestPassOnPictures } from './discussionGuestPassOnPhoto';

/** Who reads an answer to a public link's guest; the link's own setting decides, and a closed link has no reader. */
export function describeDiscussionGuestReply(link: DiscussionPublicReviewLinkV1 | null | undefined, guestName: string): string {
    if (!link) return t('session.collaboration.discussion.guestReplyClosed');
    return link.everyoneSeesComments ? t('session.collaboration.discussion.guestReplyEveryone')
        : t('session.collaboration.discussion.guestReply', { name: guestName });
}

/** The composer's outside mode for a guest: plain text, and nobody inside is addressed. `null` keeps the ordinary composer. */
export function useDiscussionGuestComposer(input: Readonly<{
    guestName: string | null;
    disabled: boolean;
    send: (content: DiscussionMessageContentV1) => Promise<void>;
}>): DiscussionComposerPresentation['externalComment'] {
    const { guestName, disabled, send } = input;
    return React.useMemo(() => guestName === null ? undefined : { placeholder: t('agentStart.pane.replyTo', { agent: guestName }),
        sendLabel: t('common.send'), pending: false, disabled,
        // The post itself clears the draft once the Home has the answer.
        onSend: async (text: string) => { await send(buildDiscussionContent(text, [])); return false; } },
    [disabled, guestName, send]);
}

/** The selected guest's words are a card draft, independent of the Discussion composer. */
export type DiscussionGuestPassOnDraft = Readonly<{
    source: DiscussionMessageRefV1;
    contentVersion: string;
    guestName: string | null;
    words: string;
    localId: string;
    marks: readonly DiscussionGuestPassOnMark[];
    /** When words that answer no message were written: they answer the question the link's own copy asked then. */
    askedByLinkAt?: number;
    pictures: DiscussionGuestPassOnPictures | Readonly<{ kind: 'loading' }>;
}> & (Readonly<{ question: null; answered?: never }> | Readonly<{
    question: string;
    /** The person's own message it was; a link's question is no message. */
    answered?: Readonly<{ messageId: string; contentVersion: string }>;
}>);

export type PassOnDestination = Omit<Pick<DiscussionOpenedSummaryV1, 'id' | 'capabilities' | 'publicReviewLinkV1'>, 'capabilities'>
    & Readonly<{ capabilities: Pick<DiscussionOpenedSummaryV1['capabilities'], 'postMessages'> }>;

function readPassOnWords(content: DiscussionMessageContentV1): string {
    return readDiscussionMessagePartsV1(content).flatMap(part => part.t === 'text' ? [part.text] : []).join('');
}

export function captureDiscussionGuestPassOn(
    message: Pick<DiscussionOpenedMessageV1, 'messageRef' | 'content' | 'producerV1' | 'replyTarget' | 'guestPassOnContentVersion' | 'createdAt'>,
    answered?: (Pick<DiscussionOpenedMessageV1, 'content' | 'producerV1' | 'localId' | 'authorAccountId' | 'guestPassOnContentVersion'>
        & Partial<Pick<DiscussionOpenedMessageV1, 'messageRef'>>) | null,
): DiscussionGuestPassOnDraft | null {
    const { messageRef: source, content, guestPassOnContentVersion: contentVersion } = message;
    if (!content || !contentVersion) return null;
    const guest = readDiscussionPublicGuest(message);
    if (!guest) return null;
    const words = readPassOnWords(content);
    if (!words.trim()) return null;
    const marks = readDiscussionPublicReviewPinsV1('publicReview' in content ? content.publicReview : undefined)
        .map(({ frameId, nodeId }) => ({ frameId, nodeId, draftId: randomUUID() }));
    const draft = { source, contentVersion, guestName: guest.name, words, localId: buildDiscussionNobodyLocalId(randomUUID()),
        marks, pictures: marks.length > 0 || !message.replyTarget ? { kind: 'loading' } as const : { kind: 'ready', pictures: [] } as const,
        ...(message.replyTarget ? {} : { askedByLinkAt: message.createdAt }),
    };
    // The Home projects localId only to the actual Account author.
    if (answered?.messageRef && answered.content && answered.guestPassOnContentVersion && answered.localId !== null && answered.authorAccountId !== null
        && answered.producerV1 === null && message.replyTarget?.kind === 'message'
        && message.replyTarget.messageId === answered.messageRef.messageId
        && answered.messageRef.discussion.discussionId === source.discussion.discussionId
        && areServerProfileIdentifiersEquivalent(answered.messageRef.discussion.serverId, source.discussion.serverId)) {
        const question = readPassOnWords(answered.content);
        if (question.trim()) return { ...draft, question,
            answered: { messageId: answered.messageRef.messageId, contentVersion: answered.guestPassOnContentVersion } };
    }
    return { ...draft, question: null };
}

export function discussionGuestPassOnDestinationRefusal(draft: Pick<DiscussionGuestPassOnDraft, 'source'>, discussion: PassOnDestination) {
    if (discussion.id === draft.source.discussion.discussionId || discussion.publicReviewLinkV1 !== undefined) return 'discussion_post_denied' as const;
    if (!discussion.capabilities.postMessages) return 'discussion_publication_read_only' as const;
    return null;
}

/** Filter the existing picker's current page using its Home's projected posting capabilities. */
export function listDiscussionGuestPassOnDestinations<T extends PassOnDestination>(
    draft: DiscussionGuestPassOnDraft, serverId: string, discussions: readonly T[],
): T[] {
    if (!areServerProfileIdentifiersEquivalent(draft.source.discussion.serverId, serverId)) return [];
    return discussions.filter(discussion => discussionGuestPassOnDestinationRefusal(draft, discussion) === null);
}

export function prepareDiscussionGuestPassOn(draft: DiscussionGuestPassOnDraft, destination: Readonly<{
    serverId: string;
    discussion: PassOnDestination;
    audience: DiscussionAudiencePreviewV1;
}>): DiscussionGuestPassOnSubmission | Readonly<{ ok: false; error: string }> {
    if (!areServerProfileIdentifiersEquivalent(draft.source.discussion.serverId, destination.serverId)) {
        return { ok: false, error: 'discussion_guest_pass_on_different_home' } as const;
    }
    const refusal = discussionGuestPassOnDestinationRefusal(draft, destination.discussion);
    if (refusal) return { ok: false, error: refusal } as const;
    const { reviewedAudience, publicReviewReplies } = destination.audience;
    if (publicReviewReplies !== undefined) return { ok: false, error: 'discussion_post_denied' } as const;
    if (reviewedAudience === null) return { ok: false, error: 'discussion_audience_changed' } as const;
    if (draft.pictures.kind === 'loading') return { ok: false, error: 'discussion_guest_picture_loading' };
    if (draft.pictures.kind === 'unavailable') return { ok: false, error: draft.pictures.errorCode };
    const prepared = draft.pictures.pictures.map(picture => picture.prepared);
    const content: DiscussionMessageContentV1 = {
        v: 1,
        parts: [{ t: 'text', text: draft.words }, ...prepared.flatMap(({ attachments }) => attachments.map(attachment => ({ t: 'attachment' as const, attachment })))],
        forwardedGuest: { name: draft.guestName, ...(draft.question === null ? {} : { question: draft.question }) },
    };
    return { ok: true, serverId: destination.serverId, source: {
        discussionId: draft.source.discussion.discussionId, messageId: draft.source.messageId, contentVersion: draft.contentVersion,
        ...(draft.answered ? { answered: draft.answered } : {}),
    }, request: { discussionId: destination.discussion.id, localId: draft.localId, reviewedAudience, content,
        ...(prepared.length > 0 ? { attachmentSources: prepared.flatMap(({ sources }) => sources) } : {}),
    } };
}
