import { describe, expect, it } from 'vitest';

import { createPricingWork, layerIdByName } from '../testkit/pricingWork.js';
import { isDesignLinkReviewParent, projectDesignLinkReview } from './designCommentActions.js';

const link = { artifactId: 'preview-1', shareId: 'share-1' };
const text = (value: string, name: string, pin?: Readonly<{ frameId: string; nodeId: string }>) => ({
    v: 1 as const, parts: [{ t: 'text' as const, text: value }],
    publicReview: { name, ...(pin ? { pin: { ...pin, x: 0.5, y: 0.5 } } : {}) },
});

describe('guest review comments on the Work’s preview link', () => {
    const work = createPricingWork();
    const cta = layerIdByName(work, 'pricing-page', 'Start a Team');

    it('threads replies under their guest comment, labels guests unverified and keeps the owner-only email', () => {
        const threads = projectDesignLinkReview([
            { id: 'r1', replyTo: 'c1', createdAt: 3, hidden: false, author: 'owner', content: text('Adding a toggle.', 'Mika Tanaka') },
            { id: 'r0', replyTo: 'c1', createdAt: 2, hidden: true, author: 'guest', content: text('And monthly?', 'Ben Ito') },
            { id: 'c1', createdAt: 1, hidden: false, author: 'guest', email: 'jules@example.test',
                content: text('Show the yearly price?', 'Jules Roche', { frameId: 'pricing-page', nodeId: cta }) },
        ], link, work);
        expect(threads).toHaveLength(1);
        const [thread] = threads;
        expect(thread).toMatchObject({ frameId: 'pricing-page', nodeId: cta, where: 'Pricing › Start a Team', source: 'link' });
        expect(thread!.unpinned).toBeUndefined();
        expect(thread!.messages.map(message => [message.id, message.author.name, message.author.relation, message.text, message.hidden])).toEqual([
            ['c1', 'Jules Roche', 'Guest (unverified)', 'Show the yearly price?', false],
            ['r0', 'Ben Ito', 'Guest (unverified)', 'And monthly?', true],
            ['r1', 'Mika Tanaka', 'Owner', 'Adding a toggle.', false],
        ]);
        expect(thread!.messages[0]!.email).toBe('jules@example.test');
        expect(isDesignLinkReviewParent(thread!.parent)).toBe(true);
        expect(thread!.parent).toEqual({ kind: 'link-review', ...link, commentId: 'c1' });
    });

    it('keeps comments whose layer no longer exists as earlier-version threads, and unreadable ones as text', () => {
        const threads = projectDesignLinkReview([
            { id: 'gone', createdAt: 2, hidden: false, author: 'guest', content: text('Old headline', 'Priya', { frameId: 'pricing-page', nodeId: 'removed-node' }) },
            { id: 'locked', createdAt: 1, hidden: false, author: 'guest', content: null },
        ], link, work);
        expect(threads.map(thread => [thread.messages[0]!.text, thread.earlier ?? false, thread.unpinned ?? false])).toEqual([
            ['Unreadable guest comment', false, true],
            ['Old headline', true, true],
        ]);
    });
});
