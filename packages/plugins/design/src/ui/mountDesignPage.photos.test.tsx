// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { ResourceSubscriptionEvent } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { DiscussionCreateInputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { blockSandboxedFormSubmission } from '../testkit/sandboxedFormSubmission.js';
import { publishedDiscussions } from '../testkit/publishedDiscussions.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';

const image = createDesignPackageAssetV1('image/png', Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]));

function album(titles: readonly string[], drawn?: string) {
    const work = DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [...titles], viewports: [{ id: 'photo', name: 'Photo', width: 400, height: 400 }], themeModes: [], assets: [image.assetId],
        nodes: Object.fromEntries(titles.map(id => [id, { kind: 'frame', title: id, children: [] }])),
        frames: Object.fromEntries(titles.map(id => [id, { frameId: id, frameRevision: 1, stylesheet: '', styles: {}, viewportId: 'photo',
            layerTree: { roots: ['layer'], nodes: { layer: id === drawn
                ? { kind: 'element', namespace: 'html', tag: 'section', children: [], attributes: {}, styles: {} }
                : { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId: image.assetId } } } }])),
    });
    return encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [image], fontFaces: [] });
}

const SHARE = { id: 'share', subject: { kind: 'artifact', id: 'preview' }, expiresAt: null, maxUses: null, useCount: 1,
    isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' };

type Way = Readonly<{ access?: string; context?: Record<string, unknown>; answers?: readonly unknown[];
    question?: string; people?: { name: string; id: string }[]; linkQuestion?: () => string | undefined; profile?: Record<string, unknown> }>;

async function openDesign(first: Uint8Array, { access = 'owner', context, answers, question, people = [], linkQuestion, profile }: Way = {}) {
    const home = publishedDiscussions('home', 'lea');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:photo', revokeObjectURL: () => {} }));
    const root = document.createElement('main');
    root.innerHTML = '<p id="status" role="status"></p><button id="retry" hidden></button><button id="more" hidden></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    const lifetime = new AbortController();
    onTestFinished(async () => {
        await act(async () => lifetime.abort());
        root.remove();
        vi.unstubAllGlobals();
    });
    let bytes = first;
    let bodyVersion = 1;
    let changed: ((event: ResourceSubscriptionEvent) => void) | undefined;
    const openResource = vi.fn(async () => {});
    const published = vi.fn();
    const revision = () => ({ headerVersion: 1, bodyVersion });
    await act(() => mountDesignPageFixture({
        surface: createSurfaceContextFixture({ mount: { kind: 'page' }, target: { kind: 'app' }, accountScope: { serverId: 'home', accountId: 'nora' }, colorScheme: 'light' }),
        subPath: 'work/photos', signal: lifetime.signal, ...context,
        [Symbol.for('happier.pluginUi.privateHostedWebAccountDataTransport.v1')]: { kind: 'available',
            acquireTransport: async () => ({ request: async (operation: { operation: string }) => ({ kind: 'data', value: operation.operation === 'artifact.blob.read' ? encodeBase64(bytes) : null }) }) },
        hostApi: {
            version: () => ({ methods: ['readResource', 'watchResource'] }),
            publishCurrentUiContext: published, openResource,
            async replacePageLocation(subPath: string) { return { subPath }; },
            async executeAction(id: string, input: unknown) {
                if (id === 'artifact.get') return { artifact: { artifactId: 'photos', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Photos for the shop', ...(question ? { reviewQuestion: question } : {}) },
                    ownerAccountId: 'nora', ownerDisplayName: 'Nora', access, body: { mime: DESIGN_PACKAGE_MIME_V1,
                        blobId: 'f99bbb17-f144-49b6-9aa3-f7d8f490a0cf', sizeBytes: bytes.length, sha256: computeSha256HexDigest(bytes) }, revision: revision(), seq: 1, createdAt: 1, updatedAt: 1 } };
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return home.list('photos');
                if (id === 'discussion.create') return home.create(DiscussionCreateInputV1Schema.parse(input), null);
                if (id === 'account.profile.get') return profile ?? { name: 'Lea', username: 'lea' };
                if (id === 'artifact.access.grants.list') return { artifactId: 'photos', access,
                    grants: people.map(({ id: accountId, name }) => ({ principal: { kind: 'account', accountId }, accessLevel: 'view', createdByAccountId: 'nora', createdAt: 1, display: { name } })) };
                const text = linkQuestion?.();
                if (id === DESIGN_ACTION_IDS.previewList) return { previews: answers ? [{ artifactId: 'preview', frozenAt: 1, ...(text ? { question: { text, at: 1 } } : {}) }] : [] };
                if (id === 'artifact.public_link.list') return { publicShares: [SHARE], unsplashPhotoDelivery: 'embedded', frozen: { at: 1 } };
                if (id === 'artifact.public_link.comments.list') return { discussionId: 'review', nextBeforeSeq: null, comments: answers };
                throw new Error(id);
            },
            async watchResource(resource: { hostRead: string; input: { artifactId?: string } }, listener: (event: ResourceSubscriptionEvent) => void) {
                if (resource.hostRead === 'artifact.get' && resource.input.artifactId === 'photos') changed = listener;
                return { dispose() {} };
            },
            async readResource() { return { bytes: new TextEncoder().encode(JSON.stringify(revision())) }; },
        },
    }));
    const button = (name: string) => [...root.querySelectorAll('button')].find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === name);
    return {
        root, button, openResource, published, home,
        canvas: () => root.querySelector('[aria-label="Design canvas"]'),
        photos: () => [...root.querySelectorAll('.dph li')].map(photo => photo.getAttribute('aria-label')),
        async save(next: Uint8Array) {
            bytes = next;
            bodyVersion += 1;
            await act(async () => changed!({ version: 1, subscriptionId: 'photos', kind: 'invalidated', digest: `sha256:${'a'.repeat(64)}` }));
        },
    };
}

const EIGHT = ['Vase', 'Pot', 'Teapot', 'Mug', 'Jug', 'Bowl', 'Fruit bowl', 'Candle'];
const DETAILS = { subPath: undefined, launchInput: { artifactId: 'photos' } };

it.each<[string, Way]>([
    ['the list or a link', {}],
    ['a card in a Session or a Discussion', { context: DETAILS }],
])('opens a set of photos as its page from %s, and Edit leads to the canvas', async (_from, way) => {
    const page = await openDesign(album(EIGHT), way);
    expect(page.photos()).toEqual(EIGHT);
    expect(page.canvas()).toBeNull();
    expect(page.published).toHaveBeenLastCalledWith(expect.objectContaining({ recordRef: expect.objectContaining({ id: 'photos' }) }));
    await act(async () => page.button('Edit')!.click());
    expect(page.canvas()?.hasAttribute('data-readonly')).toBe(false);
    expect(page.photos()).toEqual([]);
});

it.each<[string, Uint8Array, Way]>([
    ['one photo', album(['Vase']), {}],
    ['photos beside a drawn frame', album(['Vase', 'Pot', 'Price list'], 'Price list'), {}],
    ['one photo of the set by name', album(EIGHT), { context: { ...DETAILS, launchInput: { artifactId: 'photos', frameId: 'Pot' } } }],
    ['an earlier version', album(EIGHT), { context: { ...DETAILS, launchInput: { artifactId: 'photos', revision: { headerVersion: 1, bodyVersion: 1 } } } }],
])('opens the canvas for %s', async (_what, bytes, way) => {
    const page = await openDesign(bytes, way);
    expect(page.canvas()).not.toBeNull();
    expect(page.photos()).toEqual([]);
});

it.each<[string, Way]>([
    ['view', { access: 'view' }],
    ['comment', { access: 'comment' }],
    ['edit', { access: 'edit' }],
    ['view from a signed-in link', { access: 'view', context: { launchInput: { signedInLink: true } } }],
])('takes one answer about the ticked photos from somebody who has the set with %s', async (_with, way) => {
    onTestFinished(blockSandboxedFormSubmission().dispose);
    const page = await openDesign(album(EIGHT), { ...way, question: 'Which of these would you take again?' });
    expect(page.root.querySelector('h1')?.textContent).toBe('Which of these would you take again?');
    expect(page.root.textContent).toContain('Nora asks you');
    await vi.waitFor(() => expect(page.root.textContent).toContain('You’re signed in as Lea.'));
    expect(page.button('Edit') !== undefined).toBe(way.access === 'edit');
    expect(page.button('Share')).toBeUndefined();
    const field = page.root.querySelector('textarea')!;
    await act(async () => { page.button('Vase')!.click(); page.button('Mug')!.click(); });
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'These two.');
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => page.button('Send to Nora')!.click());
    await vi.waitFor(() => expect(page.home.list('photos').discussions).toMatchObject([{ firstMessage: { content: {
        parts: [{ t: 'text', text: 'These two.' }], publicReview: { name: 'Lea', pins: [{ frameId: 'Vase' }, { frameId: 'Mug' }] },
    } } }]));
    expect(field.value).toBe('');
    expect(page.root.querySelectorAll('[aria-pressed=true]')).toHaveLength(0);
    expect(page.root.querySelector('q')?.textContent).toBe('These two.');
    expect(page.root.querySelector('.dpa-said small')?.textContent).toBe('Vase, Mug');
    if (way.access !== 'edit') return;
    await act(async () => page.button('Edit')!.click());
    expect(page.canvas()?.hasAttribute('data-readonly')).toBe(false);
});

it('names somebody without a name by the username they sign in with', async () => {
    const page = await openDesign(album(EIGHT), { access: 'comment', question: 'Which one?', profile: { name: null, username: 'lea' } });
    await vi.waitFor(() => expect(page.root.textContent).toContain('You’re signed in as lea.'));
});

it('opens an ordinary Design on its canvas for somebody who can only view it, comments included', async () => {
    const page = await openDesign(album(['Vase', 'Price list'], 'Price list'), { access: 'view', question: 'Which one?' });
    expect(page.canvas()?.hasAttribute('data-readonly')).toBe(true);
    expect(page.button('Comment')).toBeDefined();
    for (const missing of ['Edit', 'Share', 'Send to Nora']) expect(page.button(missing)).toBeUndefined();
});

it('says who has the question, and stops saying it once nobody has', async () => {
    const people = [{ id: 'lea', name: 'Lea' }];
    const page = await openDesign(album(EIGHT), { question: 'Which one?', people });
    await vi.waitFor(() => expect(page.root.textContent).toContain('Lea has your question. The answer comes here, on the photos.'));
    await act(async () => page.button('Share')!.click());
    people.length = 0;
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: null })));
    await vi.waitFor(() => expect(page.root.textContent).not.toContain('Lea has your question.'));
});

it('shows the owner their own page when they open their signed-in link', async () => {
    const page = await openDesign(album(EIGHT), { question: 'Which one?', context: { launchInput: { signedInLink: true } } });
    expect(page.photos()).toEqual(EIGHT);
    expect(page.root.textContent).not.toContain('asks you');
    for (const missing of ['Edit', 'Send to Nora']) expect(page.button(missing)).toBeUndefined();
});

it.each([undefined, 'Which one last year?'])('says that a link shows the photos while its copy asks something else (%s)', async (before) => {
    let onLink = before;
    const page = await openDesign(album(EIGHT), { question: 'Which one?', answers: [], linkQuestion: () => onLink });
    await vi.waitFor(() => expect(page.root.textContent).toContain('Whoever has the link can see the photos now.'));
    expect(page.root.textContent).not.toContain('sees your question');
    await act(async () => page.button('Share')!.click());
    onLink = 'Which one?';
    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: null })));
    await vi.waitFor(() => expect(page.root.textContent).toContain('Whoever has the link sees your question.'));
});

it('leaves whoever is on the canvas there while the photos arrive', async () => {
    const page = await openDesign(album(['Vase']));
    await page.save(album(EIGHT));
    expect(page.canvas()).not.toBeNull();
    expect(page.photos()).toEqual([]);
});

it('shows what a guest answered and ticked, and a photo that arrives later', async () => {
    const pins = ['Vase', 'Pot'].map(frameId => ({ frameId, nodeId: 'layer', x: 0.5, y: 0.5 }));
    const page = await openDesign(album(['Vase', 'Pot', 'Bowl']), { answers: [{ id: 'lea', createdAt: 1, hidden: false, author: 'guest', reactions: [],
        content: { v: 1, parts: [{ t: 'text', text: 'These two I’d take again.' }], publicReview: { name: 'Lea', pin: pins[0], pins } } }] });
    await vi.waitFor(() => expect(page.photos()).toEqual(['Vase, ticked', 'Pot, ticked', 'Bowl']));
    expect(page.root.textContent).toContain('These two I’d take again.');
    await page.save(album(['Vase', 'Pot', 'Bowl', 'Candle']));
    await vi.waitFor(() => expect(page.photos()).toEqual(['Vase, ticked', 'Pot, ticked', 'Bowl', 'Candle']));
    await act(async () => page.button('Share')!.click());
    expect(page.openResource).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ artifactId: 'photos', presentation: 'share', photoCount: 4 }), expect.anything());
});
