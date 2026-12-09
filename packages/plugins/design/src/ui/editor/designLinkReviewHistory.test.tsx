import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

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
});
