// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildDesignCommentParts, DesignCommentsList, DesignDiscussionDemand, type DesignCommentExpressionHost } from './designCollaboration.js';
import {
    DesignPreviousLinkReviews,
    loadPreviousLinkReviewHistory,
    projectHistoricalLinkReviewMessages,
    type HistoricalReviewMessageInput,
} from './designLinkReviewHistory.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

async function mountComponent(element: React.ReactElement) {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(element);
    });
    return { container, unmount: () => act(async () => root.unmount()) };
}

describe('designLinkReviewHistory', () => {
    it('projects historical link review discussion messages into read-only threaded comments', () => {
        const messages: HistoricalReviewMessageInput[] = [
            {
                id: 'm1',
                createdAt: 1_700_000_000_000,
                replyTo: null,
                producer: { v: 1, kind: 'public_share_guest', shareId: 'old-share-1' },
                content: {
                    parts: [{ t: 'text', text: 'Increase contrast on the hero CTA.' }],
                    publicReview: { name: 'Jules Roche' },
                },
            },
            {
                id: 'm2',
                createdAt: 1_700_000_060_000,
                replyTo: 'm1',
                content: {
                    parts: [{ t: 'text', text: 'Updated in v2!' }],
                    publicReview: { name: 'Lee Brun' },
                },
            },
            {
                id: 'm3',
                createdAt: 1_700_000_120_000,
                replyTo: null,
                producer: { v: 1, kind: 'public_share_guest', shareId: 'old-share-1' },
                content: null,
            },
        ];

        const threads = projectHistoricalLinkReviewMessages('disc-old-1', messages);
        expect(threads).toHaveLength(2);
        expect(threads[0]!.messages).toHaveLength(2);
        expect(threads[0]!.messages[0]!.author.name).toBe('Jules Roche');
        expect(threads[0]!.messages[0]!.author.relation).toBe('Guest (unverified)');
        expect(threads[0]!.messages[1]!.author.relation).toBe('Owner');
        expect(threads[0]!.parent).toBeNull();
        expect(threads[1]!.messages[0]!.text).toBe('Unreadable guest comment');
    });

    it('names the sticker a guest left on a previous link', () => {
        const [text, sticker] = buildDesignCommentParts({ text: 'Look', expressions: [
            { kind: 'pack_asset', packId: 'party', version: '1', assetId: 'cat', label: 'Party cat' },
        ] });
        const [thread] = projectHistoricalLinkReviewMessages('disc-old-1', [{
            id: 'm1', createdAt: 1_700_000_000_000, replyTo: null,
            producer: { v: 1, kind: 'public_share_guest', shareId: 'old-share-1' },
            content: { parts: [text!, sticker!], publicReview: { name: 'Jules Roche' } },
        }]);
        expect(thread!.messages[0]!.text).toBe('Look :Party cat:');
    });

    it('opens historical GIF replies with the posted consent, attribution and unavailable states', async () => {
        const gif = { kind: 'linked_gif', providerId: 'klipy', vendorId: 'cheers', label: 'Cheers', attribution: 'via KLIPY' } as const;
        const unavailable = { ...gif, vendorId: 'withdrawn', label: 'Withdrawn' };
        const sticker = { kind: 'pack_asset', packId: 'party', version: '1', assetId: 'cat', label: 'Party cat' } as const;
        const url = 'https://media.example.test/cheers.gif';
        const stickerUrl = 'data:image/png;base64,AA==';
        const openPack = vi.fn();
        const resolveLinkedGif = vi.fn<NonNullable<DesignCommentExpressionHost['resolveLinkedGif']>>()
            .mockImplementation(async (ref, { consent }) => {
                if (ref.vendorId === unavailable.vendorId) return { kind: 'unavailable', label: ref.label };
                if (!consent) return { kind: 'consent_required', label: ref.label };
                return { kind: 'linked', url, label: ref.label, attribution: ref.attribution };
            });
        const page = await loadPreviousLinkReviewHistory({
            artifactId: 'preview-1',
            fetchHistory: async () => ({ discussions: [{ id: 'old-review' }], next: null }),
            readDiscussion: async () => ({ messages: [
                { id: 'guest', createdAt: 1, producer: { v: 1, kind: 'public_share_guest', shareId: 'old-share' },
                    content: { parts: [{ t: 'text', text: 'Can you share an example?' }], publicReview: { name: 'Samira' } } },
                { id: 'owner-withdrawn', createdAt: 2, replyTo: 'guest',
                    content: { parts: buildDesignCommentParts({ text: '', expressions: [unavailable] }), publicReview: { name: 'Owner' } } },
                { id: 'owner-mixed', createdAt: 3, replyTo: 'guest',
                    content: { parts: buildDesignCommentParts({ text: 'Here it is.', expressions: [sticker, gif] }), publicReview: { name: 'Owner' } } },
            ] }),
        });
        const mounted = await mountComponent(
            <DesignDiscussionDemand.Provider value={{ openThread: () => undefined, previousLinkReviews: {
                entries: page.entries, hasMore: false, loading: false,
                expressionHost: { resolveLinkedGif, resolvePackAsset: async () => ({ dataUrl: stickerUrl, openPack }) },
            } }}>
                <DesignCommentsList threads={[]} onOpen={() => undefined} />
            </DesignDiscussionDemand.Provider>,
        );
        try {
            expect(resolveLinkedGif).not.toHaveBeenCalled();
            await act(async () => mounted.container.querySelector<HTMLButtonElement>('[data-previous-link-thread]')!.click());
            const stickerButton = mounted.container.querySelector<HTMLButtonElement>('button[aria-label=":Party cat:"]');
            expect(stickerButton?.querySelector('img')?.getAttribute('src')).toBe(stickerUrl);
            await act(async () => stickerButton!.click());
            expect(openPack).toHaveBeenCalledWith(stickerButton);
            expect(mounted.container.textContent).toContain('GIF unavailable');
            expect(mounted.container.querySelector('img.dce-expr-gif')).toBeNull();
            const load = mounted.container.querySelector<HTMLButtonElement>('button[data-action="load-gif"]');
            expect(load).not.toBeNull();
            expect(resolveLinkedGif).toHaveBeenCalledWith(gif, { consent: false, signal: expect.any(AbortSignal) });
            expect(resolveLinkedGif.mock.calls.some(([, options]) => options.consent)).toBe(false);
            await act(async () => load!.click());
            expect(resolveLinkedGif).toHaveBeenCalledWith(gif, { consent: true, signal: expect.any(AbortSignal) });
            expect(mounted.container.querySelector('img[alt="Cheers"]')?.getAttribute('src')).toBe(url);
            expect(mounted.container.textContent).toContain('via KLIPY');
        } finally {
            await mounted.unmount();
        }
    });

    it('loads previous link reviews via public-review-discussions while skipping active discussion IDs', async () => {
        const fetchHistory = vi.fn(async () => ({
            discussions: [{ id: 'disc-active' }, { id: 'disc-revoked-1' }],
            next: 'disc-revoked-1',
        }));
        const readDiscussion = vi.fn(async (discussionId: string) => ({
            messages: [
                {
                    id: `${discussionId}-m1`,
                    createdAt: 1_700_000_000_000,
                    replyTo: null,
                    producer: { v: 1, kind: 'public_share_guest' as const, shareId: 'share-old' },
                    content: {
                        parts: [{ t: 'text', text: 'Feedback from rotated link.' }],
                        publicReview: { name: 'Samira' },
                    },
                },
            ],
        }));

        const page = await loadPreviousLinkReviewHistory({
            artifactId: 'preview-1',
            activeDiscussionIds: new Set(['disc-active']),
            fetchHistory,
            readDiscussion,
        });

        expect(fetchHistory).toHaveBeenCalledWith({ artifactId: 'preview-1', after: undefined, limit: undefined });
        expect(readDiscussion).toHaveBeenCalledTimes(1);
        expect(readDiscussion).toHaveBeenCalledWith('disc-revoked-1');
        expect(page.entries).toHaveLength(1);
        expect(page.entries[0]!.discussionId).toBe('disc-revoked-1');
        expect(page.entries[0]!.threads[0]!.messages[0]!.text).toBe('Feedback from rotated link.');
        expect(page.next).toBe('disc-revoked-1');
    });

    it('renders Previous link reviews section with expandable read-only threads and pagination', async () => {
        const onLoadMore = vi.fn();
        const threads = projectHistoricalLinkReviewMessages('disc-revoked-1', [
            {
                id: 'm1',
                createdAt: 1_700_000_000_000,
                replyTo: null,
                producer: { v: 1, kind: 'public_share_guest', shareId: 'share-old' },
                content: {
                    parts: [{ t: 'text', text: 'Earlier review note from revoked link.' }],
                    publicReview: { name: 'Samira' },
                },
            },
            {
                id: 'm2',
                createdAt: 1_700_000_060_000,
                replyTo: 'm1',
                content: {
                    parts: [{ t: 'text', text: 'Thanks, folded into the new draft.' }],
                    publicReview: { name: 'Owner' },
                },
            },
        ]);

        const mounted = await mountComponent(
            <DesignPreviousLinkReviews
                entries={[{ discussionId: 'disc-revoked-1', threads }]}
                hasMore={true}
                loading={false}
                onLoadMore={onLoadMore}
            />,
        );

        expect(mounted.container.textContent).toContain('Previous link reviews');
        expect(mounted.container.textContent).toContain('Earlier review note from revoked link.');
        expect(mounted.container.textContent).toContain('Guest (unverified)');

        // Clicking a historical thread expands its replies in read-only mode (no reply input).
        const threadButton = mounted.container.querySelector<HTMLButtonElement>('[data-previous-link-thread]')!;
        await act(async () => threadButton.click());
        expect(mounted.container.textContent).toContain('Thanks, folded into the new draft.');
        expect(mounted.container.querySelector('input, textarea')).toBeNull();

        const loadMore = [...mounted.container.querySelectorAll('button')].find(btn => btn.textContent?.includes('Load older link reviews'))!;
        await act(async () => loadMore.click());
        expect(onLoadMore).toHaveBeenCalledTimes(1);

        await mounted.unmount();
    });

    it('loads rotated-link review history on demand via Studio link-review loader and renders historical threads', async () => {
        const { loadDesignStudioPreviousLinkReviews } = await import('./designLinkReviewHistory.js');
        const fetchHistory = vi.fn(async ({ after }: Readonly<{ artifactId: string; after?: string; limit?: number }>) => {
            if (!after) {
                return {
                    discussions: [{ id: 'disc-active' }, { id: 'disc-rotated-1' }],
                    next: 'disc-rotated-1',
                };
            }
            return {
                discussions: [{ id: 'disc-rotated-2' }],
                next: null,
            };
        });
        const executeAction = vi.fn(async (actionId: string, input: Record<string, unknown>) => {
            if (actionId === 'discussion.read') {
                const discussionId = String(input.discussionId);
                return {
                    v: 1,
                    serverId: 'home',
                    discussionId,
                    messageSeq: 1,
                    hasMoreOlder: false,
                    incomplete: false,
                    messages: [
                        {
                            id: `${discussionId}-m1`,
                            discussionId,
                            seq: 1,
                            localId: null,
                            authorAccountId: null,
                            accountActor: null,
                            mentionedAccountIds: [],
                            createdAt: 1_700_000_000_000,
                            messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId }, messageId: `${discussionId}-m1` },
                            producerV1: { v: 1, kind: 'public_share_guest', shareId: 'old-share' },
                            content: {
                                v: 1,
                                parts: [{ t: 'text', text: `Historical note from ${discussionId}` }],
                                publicReview: { name: 'Samira' },
                            },
                        },
                    ],
                };
            }
            throw new Error(`Unexpected action ${actionId}`);
        });

        const firstPage = await loadDesignStudioPreviousLinkReviews({
            artifactId: 'preview-1',
            activeDiscussionIds: new Set(['disc-active']),
            fetchHistory,
            executeAction,
            signal: new AbortController().signal,
        });

        expect(fetchHistory).toHaveBeenCalledWith({ artifactId: 'preview-1', after: undefined, limit: undefined });
        expect(executeAction).toHaveBeenCalledTimes(1);
        expect(executeAction).toHaveBeenCalledWith('discussion.read', { discussionId: 'disc-rotated-1' }, expect.anything());
        expect(firstPage.entries).toHaveLength(1);
        expect(firstPage.next).toBe('disc-rotated-1');

        const mounted = await mountComponent(
            <DesignPreviousLinkReviews
                entries={firstPage.entries}
                hasMore={firstPage.next !== null}
                loading={false}
            />,
        );
        expect(mounted.container.textContent).toContain('Previous link reviews (1)');
        expect(mounted.container.textContent).toContain('Historical note from disc-rotated-1');
        await mounted.unmount();
    });

    it('groups canonical replyTarget replies across multi-page discussion.read continuations', async () => {
        const { loadDesignStudioPreviousLinkReviews } = await import('./designLinkReviewHistory.js');
        const fetchHistory = vi.fn(async () => ({
            discussions: [{ id: 'disc-paged' }],
            next: null,
        }));
        const executeAction = vi.fn(async (actionId: string, input: Record<string, unknown>) => {
            if (actionId !== 'discussion.read') throw new Error(`Unexpected action ${actionId}`);
            if (input.beforeSeq === undefined) {
                return {
                    v: 1,
                    serverId: 'home',
                    discussionId: 'disc-paged',
                    messageSeq: 2,
                    hasMoreOlder: true,
                    incomplete: false,
                    messages: [{
                        id: 'm-reply',
                        discussionId: 'disc-paged',
                        seq: 2,
                        localId: null,
                        authorAccountId: 'owner-1',
                        accountActor: null,
                        mentionedAccountIds: [],
                        createdAt: 1_700_000_060_000,
                        replyTarget: { kind: 'message', messageId: 'm-root' },
                        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'disc-paged' }, messageId: 'm-reply' },
                        producerV1: null,
                        content: {
                            v: 1,
                            parts: [{ t: 'text', text: 'Owner reply on page 1' }],
                            publicReview: { name: 'Owner' },
                        },
                    }],
                };
            }
            expect(input).toEqual({ discussionId: 'disc-paged', beforeSeq: 2, throughSeq: 2 });
            return {
                v: 1,
                serverId: 'home',
                discussionId: 'disc-paged',
                messageSeq: 2,
                hasMoreOlder: false,
                incomplete: false,
                messages: [{
                    id: 'm-root',
                    discussionId: 'disc-paged',
                    seq: 1,
                    localId: null,
                    authorAccountId: null,
                    accountActor: null,
                    mentionedAccountIds: [],
                    createdAt: 1_700_000_000_000,
                    messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'disc-paged' }, messageId: 'm-root' },
                    producerV1: { v: 1, kind: 'public_share_guest', shareId: 'old-share' },
                    content: {
                        v: 1,
                        parts: [{ t: 'text', text: 'Guest root on page 2' }],
                        publicReview: { name: 'Samira' },
                    },
                }],
            };
        });

        const result = await loadDesignStudioPreviousLinkReviews({
            artifactId: 'preview-1',
            fetchHistory,
            executeAction,
            signal: new AbortController().signal,
        });

        expect(executeAction).toHaveBeenCalledTimes(2);
        expect(result.entries).toHaveLength(1);
        expect(result.entries[0]!.threads).toHaveLength(1);
        expect(result.entries[0]!.threads[0]!.messages.map((m) => m.text)).toEqual([
            'Guest root on page 2',
            'Owner reply on page 1',
        ]);
    });
});
