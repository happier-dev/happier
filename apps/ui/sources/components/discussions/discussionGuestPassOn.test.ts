import { describe, expect, it, vi } from 'vitest';
import { buildDiscussionPublicReviewDisplayV1, type DiscussionProducerV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';

import { prepareAttachmentPayloads } from '@/sync/domains/attachments/prepareAttachmentPayloads';
import { createDiscussionRepository, type DiscussionRepositoryClient } from '@/sync/ops/discussions/discussionRepository';
import { address, scope, client, message as openedPost } from '@/sync/ops/discussions/discussionRepository.testkit';
import { captureDiscussionGuestPassOn, listDiscussionGuestPassOnDestinations, prepareDiscussionGuestPassOn, type DiscussionGuestPassOnDraft } from './discussionGuestReply';

const contentVersion = 'a'.repeat(43);
const message = {
    guestPassOnContentVersion: contentVersion,
    messageRef: { kind: 'discussion' as const, discussion: { serverId: 'home-a', discussionId: 'public-review' }, messageId: 'comment' },
    producerV1: { v: 1, kind: 'public_share_guest', shareId: 'public-link' } satisfies DiscussionProducerV1,
    createdAt: 50,
    content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Keep  the original spacing.' }], publicReview: { name: 'Lea' } },
};
/** The card's own read is done: the link asked nothing, and nothing was marked. */
const read = (draft: DiscussionGuestPassOnDraft): DiscussionGuestPassOnDraft => ({ ...draft, pictures: { kind: 'ready', pictures: [] } });
const marked = ['first', 'second', 'third'].map(frameId => ({ frameId, nodeId: 'photo-node', x: 0.5, y: 0.5 }));
const markedMessage = { ...message, content: { ...message.content,
    publicReview: buildDiscussionPublicReviewDisplayV1(message.content.publicReview.name, marked) } };
const eligible = { id: 'private-discussion', capabilities: { postMessages: true } };
const audience = {
    reviewedAudience: 'reviewed',
    homeReadable: true,
    namedReaders: [{ accountId: 'reader', name: 'Noor' }],
    hasUnnamedReaders: false,
    includesFutureTeamMembers: false,
} satisfies DiscussionAudiencePreviewV1;

describe('passing on a public review comment', () => {
    it('keeps the selection separate and prepares the same post on a second press', () => {
        const draft = captureDiscussionGuestPassOn(message);
        expect(draft).not.toBeNull();
        if (!draft) throw new Error('Expected the selected guest comment');
        expect(draft).toMatchObject({ contentVersion, guestName: 'Lea', words: 'Keep  the original spacing.' });
        const selected = { serverId: 'home-a', discussion: eligible, audience };
        expect(prepareDiscussionGuestPassOn(draft, selected)).toEqual({ ok: false, error: 'discussion_guest_picture_loading' });
        const first = prepareDiscussionGuestPassOn(read(draft), selected);
        expect(first).toMatchObject({ ok: true, source: { discussionId: 'public-review', messageId: 'comment', contentVersion }, request: {
            discussionId: 'private-discussion', localId: draft.localId, reviewedAudience: 'reviewed',
            content: { v: 1, parts: [{ t: 'text', text: 'Keep  the original spacing.' }], forwardedGuest: { name: 'Lea' } },
        } });
        expect(prepareDiscussionGuestPassOn(read(draft), selected)).toEqual(first);
        expect(prepareDiscussionGuestPassOn(read(draft), { ...selected, audience: { ...audience, reviewedAudience: 'reviewed-again' } }))
            .toMatchObject({ ok: true, request: { localId: draft.localId, reviewedAudience: 'reviewed-again' } });
        expect(JSON.stringify(first)).not.toContain('public-link');
        expect(JSON.stringify(first)).not.toContain('photo-node');
    });

    it('carries only the question the signed-in person actually wrote and the guest answered', () => {
        const answered = {
            messageRef: { ...message.messageRef, messageId: 'owner-question' },
            guestPassOnContentVersion: 'b'.repeat(43),
            localId: 'own-post', authorAccountId: 'nora', producerV1: null,
            content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Which of these would you take again?' }] },
        };
        const reply = { ...message, replyTarget: { kind: 'message' as const, messageId: 'owner-question' } };
        const draft = captureDiscussionGuestPassOn(reply, answered);
        expect(draft).toMatchObject({ question: 'Which of these would you take again?' });
        if (!draft) throw new Error('Expected the selected guest comment');
        expect(prepareDiscussionGuestPassOn(draft, { serverId: 'home-a', discussion: eligible, audience }))
            .toMatchObject({ ok: true, source: { answered: { messageId: 'owner-question', contentVersion: answered.guestPassOnContentVersion } },
                request: { content: { forwardedGuest: { question: 'Which of these would you take again?' } } } });
        expect(captureDiscussionGuestPassOn(reply, { ...answered, localId: null })).toMatchObject({ question: null });
        expect(captureDiscussionGuestPassOn(reply, { ...answered, producerV1: message.producerV1 })).toMatchObject({ question: null });
        expect(captureDiscussionGuestPassOn(message, answered)).toMatchObject({ question: null });
        expect(captureDiscussionGuestPassOn(reply, { ...answered, messageRef: {
            ...answered.messageRef, discussion: { serverId: 'home-b', discussionId: 'public-review' },
        } })).toMatchObject({ question: null });
    });

    it('asks the link only about words that answer no message, and passes its question on without naming a message', () => {
        const draft = captureDiscussionGuestPassOn(message);
        if (!draft) throw new Error('Expected the selected guest comment');
        expect(draft).toMatchObject({ askedByLinkAt: 50, question: null, pictures: { kind: 'loading' } });
        const passed = prepareDiscussionGuestPassOn({ ...read(draft), question: 'Which of these would you take again?' },
            { serverId: 'home-a', discussion: eligible, audience });
        expect(passed).toMatchObject({ ok: true, request: { content: { forwardedGuest: { name: 'Lea', question: 'Which of these would you take again?' } } } });
        expect(passed.ok && passed.source).toEqual({ discussionId: 'public-review', messageId: 'comment', contentVersion });
        const reply = captureDiscussionGuestPassOn({ ...message, replyTarget: { kind: 'message', messageId: 'another-guest' } });
        expect(reply).toMatchObject({ question: null, pictures: { kind: 'ready' } });
        expect(reply?.askedByLinkAt).toBeUndefined();
    });

    it('requires an opened guest comment, a postable destination on this Home and a reviewed audience', () => {
        expect(captureDiscussionGuestPassOn({ ...message, guestPassOnContentVersion: undefined })).toBeNull();
        expect(captureDiscussionGuestPassOn({ ...message, content: null })).toBeNull();
        expect(captureDiscussionGuestPassOn({ ...message, producerV1: null })).toBeNull();
        const draft = captureDiscussionGuestPassOn(message);
        if (!draft) throw new Error('Expected the selected guest comment');
        const selected = { serverId: 'home-a', discussion: eligible, audience };
        expect(listDiscussionGuestPassOnDestinations(draft, 'home-a', [eligible,
            { id: 'readonly', capabilities: { postMessages: false } },
            { id: 'review', capabilities: { postMessages: true }, publicReviewLinkV1: null },
            { id: 'public-review', capabilities: { postMessages: true } },
        ])).toEqual([eligible]);
        expect(listDiscussionGuestPassOnDestinations(draft, 'home-b', [eligible])).toEqual([]);
        expect(prepareDiscussionGuestPassOn(draft, { ...selected, serverId: 'home-b' }))
            .toEqual({ ok: false, error: 'discussion_guest_pass_on_different_home' });
        expect(prepareDiscussionGuestPassOn(draft, { ...selected, discussion: { ...eligible, capabilities: { postMessages: false } } }))
            .toEqual({ ok: false, error: 'discussion_publication_read_only' });
        expect(prepareDiscussionGuestPassOn(draft, { ...selected, discussion: { ...eligible, publicReviewLinkV1: null } }))
            .toEqual({ ok: false, error: 'discussion_post_denied' });
        expect(prepareDiscussionGuestPassOn(draft, { ...selected, audience: { ...audience, reviewedAudience: null } }))
            .toEqual({ ok: false, error: 'discussion_audience_changed' });
    });
});

it('prepares the card without a send, then retains exactly its three photos, their order and ids across a refusal and retry', async () => {
    const draft = captureDiscussionGuestPassOn(markedMessage);
    if (!draft) throw new Error('Expected the selected guest comment');
    expect(draft).toMatchObject({ marks: marked.map(({ frameId, nodeId }) => ({ frameId, nodeId })), pictures: { kind: 'loading' } });
    expect(prepareDiscussionGuestPassOn(draft, { serverId: address.serverId, discussion: eligible, audience }))
        .toEqual({ ok: false, error: 'discussion_guest_picture_loading' });
    const pictures = await Promise.all(draft.marks.map(async ({ frameId, draftId }, index) => {
        const file = { kind: 'memory' as const, name: `${frameId}.png`, mimeType: 'image/png', bytes: Uint8Array.of(7, 8, index) };
        return { name: file.name, sizeBytes: file.bytes.byteLength, mediaType: file.mimeType, source: file,
            prepared: await prepareAttachmentPayloads({ drafts: [{ id: draftId, source: file }], maxFileBytes: 16 }) };
    }));
    const savedDraft: DiscussionGuestPassOnDraft = { ...draft, pictures: { kind: 'ready', pictures } };
    const post = vi.fn<DiscussionRepositoryClient['post']>()
        .mockResolvedValueOnce({ kind: 'failed', errorCode: 'discussion_audience_changed' })
        .mockResolvedValueOnce({ kind: 'failed', errorCode: 'outcome_unknown' })
        .mockImplementation(async input => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId,
            messageSeq: 1, message: { ...openedPost(1, input.localId, input.discussionId), content: input.content } } }));
    const repository = createDiscussionRepository({ scope, address, client: client({ post }) });
    const first = prepareDiscussionGuestPassOn(savedDraft, { serverId: address.serverId, discussion: eligible, audience });
    if (!first.ok) throw new Error(first.error);
    try {
        expect(post).not.toHaveBeenCalled();
        await expect(repository.passOnGuestComment(first)).resolves.toEqual({ ok: false, errorCode: 'discussion_audience_changed' });
        const reviewedAgain = prepareDiscussionGuestPassOn(savedDraft, { serverId: address.serverId, discussion: eligible,
            audience: { ...audience, reviewedAudience: 'fresh' } });
        if (!reviewedAgain.ok) throw new Error(reviewedAgain.error);
        await expect(repository.passOnGuestComment(reviewedAgain)).resolves.toEqual({ ok: false, errorCode: 'outcome_unknown' });
        await expect(repository.passOnGuestComment(reviewedAgain)).resolves.toEqual({ ok: true });
        expect(post.mock.calls.map(([input]) => ({ localId: input.localId, files: input.attachmentSources }))).toEqual(
            Array.from({ length: 3 }, () => ({ localId: draft.localId, files: pictures.flatMap(({ prepared }) => prepared.sources) })));
        expect(repository.readOwnPost(eligible.id, draft.localId)?.content).toMatchObject({ parts: [
            { t: 'text', text: draft.words }, ...pictures.map(({ prepared }) => ({ t: 'attachment', attachment: prepared.attachments[0] })),
        ] });
    } finally { repository.clear(); }
});
