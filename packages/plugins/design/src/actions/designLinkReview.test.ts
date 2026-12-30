import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { describe, expect, it } from 'vitest';

import { readDesignReviewAlbum } from '../ui/editor/designWorkProjection.js';
import { DesignWorkV1Schema, type DesignFrameV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';

import { createStarterDesignWork } from '../ui/native/designNativeActions.js';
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

const photoIds = ['c', 'a', 'b'] as const;
function photoWork(
    order: readonly (typeof photoIds)[number][] = photoIds,
    overrides: Partial<Record<(typeof photoIds)[number], DesignFrameV1['layerTree']>> = {},
): DesignWorkV1 {
    const present = [...order].sort();
    return DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['page'],
        nodes: {
            page: { kind: 'screen', title: 'Proofs', children: order },
            ...Object.fromEntries(present.map(frameId => [frameId, { kind: 'frame', title: `Photo ${frameId}`, children: [] }])),
        },
        frames: Object.fromEntries(present.map(frameId => [frameId, {
            frameId, frameRevision: 1, stylesheet: '', styles: {},
            layerTree: overrides[frameId] ?? { roots: [`image-${frameId}`], nodes: {
                [`image-${frameId}`]: {
                    kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId: `asset-${frameId}`,
                },
            } },
        }])),
        viewports: [], themeModes: [], assets: present.map(frameId => `asset-${frameId}`),
    });
}

const photoPin = (frameId: string) => ({ frameId, nodeId: `image-${frameId}`, x: 0.3, y: 0.7 });

function multiPhotoComment(frameIds: readonly string[]) {
    const pins = frameIds.map(photoPin);
    return {
        id: 'guest-photos', createdAt: 1, hidden: false, author: 'guest' as const,
        content: { ...text('Use these proofs', 'Jules'), publicReview: { name: 'Jules', pin: pins[0]!, pins } },
    };
}

describe('photo Design review', () => {
    it('classifies the photos in scene order only when every frame has exactly one picture', () => {
        const { frames } = photoWork();
        const withText = {
            roots: ['image-b', 'caption'],
            nodes: { ...frames.b!.layerTree.nodes, caption: { kind: 'text' as const, text: 'Proof B' } },
        };
        expect(readDesignReviewAlbum(photoWork())).toEqual(photoIds.map(frameId => ({
            frameId, nodeId: `image-${frameId}`, title: `Photo ${frameId}`,
        })));
        expect(readDesignReviewAlbum(photoWork(['a']))).toBeUndefined();
        expect(readDesignReviewAlbum(photoWork(photoIds, { b: { roots: [], nodes: {} } }))).toBeUndefined();
        expect(readDesignReviewAlbum(photoWork(photoIds, { b: withText }))).toBeUndefined();
    });

    it('leaves out the frame a new design starts with until somebody draws in it or names it', () => {
        const starter = createStarterDesignWork();
        const photos = photoWork();
        const dropped = (frameRevision: number): DesignWorkV1 => ({
            ...photos, roots: [...starter.roots, ...photos.roots], nodes: { ...starter.nodes, ...photos.nodes },
            frames: { ...Object.fromEntries(Object.entries(starter.frames).map(([id, frame]) => [id, { ...frame, frameRevision }])), ...photos.frames },
        });
        expect(readDesignReviewAlbum(dropped(1))?.map(photo => photo.frameId)).toEqual(photoIds);
        expect(readDesignReviewAlbum(dropped(2))).toBeUndefined();
    });

    it('projects one comment for three marks in photo order and preserves surviving marks after a photo disappears', () => {
        const comment = multiPhotoComment(['a', 'b', 'c']);
        const initial = projectDesignLinkReview([comment], link, photoWork());
        expect(initial).toHaveLength(1);
        expect(initial[0]!.where).toBe('Photo c, Photo a, Photo b');
        expect(initial[0]!.messages).toHaveLength(1);
        expect(initial[0]!.messages[0]).toMatchObject({
            id: comment.id,
            marks: photoIds.map(frameId => ({ kind: 'photo', ...photoPin(frameId), title: `Photo ${frameId}` })),
        });
        const reopened = projectDesignLinkReview([comment], link, photoWork(['c', 'b']));
        expect(reopened[0]!.messages[0]!.marks).toEqual([
            { kind: 'photo', ...photoPin('c'), title: 'Photo c' },
            { kind: 'photo', ...photoPin('b'), title: 'Photo b' },
            { kind: 'earlier' },
        ]);
        expect(reopened[0]!.earlier).toBeUndefined();
        expect(reopened[0]!.frameId).toBe('c');
        expect(reopened[0]!.where).toBe('Photo c, Photo b');
        const [gone] = projectDesignLinkReview([multiPhotoComment(['a'])], link, photoWork(['c', 'b']));
        expect(gone).toMatchObject({ earlier: true, unpinned: true, where: '' });
    });

    it('keeps marks as points after the Work stops being an album and discards a foreign mark as a target', () => {
        const comment = multiPhotoComment(['foreign', 'b', 'c']);
        const work = photoWork(photoIds, { a: { roots: [], nodes: {} } });
        const [thread] = projectDesignLinkReview([comment], link, work);
        expect(thread).toMatchObject({ frameId: 'b', nodeId: 'image-b' });
        expect(thread!.messages[0]!.marks).toEqual([
            { kind: 'point', ...photoPin('b') },
            { kind: 'point', ...photoPin('c') },
            { kind: 'earlier' },
        ]);
        const [unresolved] = projectDesignLinkReview([comment], link, photoWork(['a']));
        expect(unresolved).toMatchObject({ frameId: '', nodeId: '', earlier: true, unpinned: true });
    });
});
