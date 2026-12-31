import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { freezePublishedDesignTemplateV1 } from '@happier-dev/plugins-design/published-content';

import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { loadDiscussionGuestPassOnPictures } from './discussionGuestPassOnPhoto';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const artifactId = 'reviewed-design';
const accountId = 'review-author';
const draftId = '4c0b9f1e-6d2a-4c57-9f3e-1f1d5a6b7c80';
const blobId = '82b84c66-28d0-41bd-b5ac-e64ccfb7d2bb';
const blobPath = `/v1/artifacts/${artifactId}/blobs/${blobId}`;
const mime = 'image/png';
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

function imageAsset(lastByte: number) {
    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, lastByte);
    return { assetId: `asset-${sha256(`${mime}:${sha256(bytes)}`)}`, mime, bytes };
}

const first = imageAsset(1);
const selected = imageAsset(2);
const work: Parameters<typeof freezePublishedDesignTemplateV1>[0] = {
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
    nodes: { frame: { kind: 'frame', title: 'Review', children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: {}, layerTree: {
        roots: ['first', 'selected', 'text'], nodes: {
            first: { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId: first.assetId },
            selected: { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId: selected.assetId },
            text: { kind: 'text', text: 'A text mark has no picture.' },
        },
    } } },
    viewports: [], themeModes: [], assets: [first.assetId, selected.assetId],
};
const packaged = freezePublishedDesignTemplateV1(work, {
    assets: new Map([[first.assetId, first], [selected.assetId, selected]]), fontFaces: [],
});

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; });

async function openHome(kind: typeof DESIGN_PREVIEW_ARTIFACT_KIND_V1 | typeof DESIGN_WORK_ARTIFACT_KIND_V1, options?: { refuseBlob?: boolean; inlineWork?: boolean; asked?: Readonly<{ reviewQuestion: string; frozenAt?: number }> }) {
    const fixture = home = await createPlainArtifactHomeFixture('https://pass-on-picture.test', {
        accountId, currentAccount: true,
        handleRequest: async path => path !== blobPath ? null : options?.refuseBlob
            ? Response.json({ error: 'artifact_access_forbidden' }, { status: 403 })
            : Response.json({ blobId, content: { t: 'plain', v: Buffer.from(packaged).toString('base64') } }),
    });
    fixture.boundary.replaceStoredRow(createPlainArtifactHttpFixture({
        id: artifactId, title: 'Review', header: { title: 'Review', kind, ...options?.asked }, isDecrypted: true,
        rawHeader: { title: 'Review', kind, ...options?.asked },
        body: options?.inlineWork ? JSON.stringify(work)
            : { blobId, mime: 'application/vnd.happier.design-package.v1', sha256: sha256(packaged), sizeBytes: packaged.length },
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, accountId));
    return { fixture, input: { scope: { serverId: fixture.home.id, accountId }, artifactId, maxFileBytes: selected.bytes.length } };
}

it.each([DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1] as const)('locally prepares just the pinned image of %s', async kind => {
    const { fixture, input } = await openHome(kind);
    const result = await loadDiscussionGuestPassOnPictures({ ...input, marks: [{ frameId: 'frame', nodeId: 'selected', draftId }] });
    const name = 'photo-1.png';
    const source = { kind: 'memory', bytes: selected.bytes, name, mimeType: mime };
    const reference = { blobId: draftId, mime, sizeBytes: selected.bytes.length, sha256: sha256(selected.bytes) };
    expect(result).toEqual({ kind: 'ready', pictures: [{
        source, name, mediaType: mime, sizeBytes: selected.bytes.length,
        prepared: { attachments: [{ kind: 'file', id: draftId, name, file: reference }], sources: [{ reference, source }] },
    }] });
    expect(fixture.requests.filter(({ path }) => path.includes('/blobs/'))).toEqual([{ path: blobPath, method: 'GET' }]);
    expect(fixture.requests.some(({ method, path }) => method !== 'GET' && /(?:attachments|discussions)/u.test(path))).toBe(false);
});

it.each([{ frameId: 'frame', nodeId: 'text' }, { frameId: 'other-frame', nodeId: 'selected' }])('prepares no picture for %j', async pin => {
    const { input } = await openHome(DESIGN_PREVIEW_ARTIFACT_KIND_V1);
    await expect(loadDiscussionGuestPassOnPictures({ ...input, marks: [{ ...pin, draftId }] })).resolves.toEqual({ kind: 'ready', pictures: [] });
});

it('prepares every marked image in the guest’s order and leaves out a mark without one', async () => {
    const { fixture, input } = await openHome(DESIGN_PREVIEW_ARTIFACT_KIND_V1);
    const otherDraftId = '9a1b7c22-0f43-4b1e-8d52-6c7e8f901a2b';
    const result = await loadDiscussionGuestPassOnPictures({ ...input, marks: [{ frameId: 'frame', nodeId: 'selected', draftId },
        { frameId: 'frame', nodeId: 'text', draftId: 'unused' }, { frameId: 'frame', nodeId: 'first', draftId: otherDraftId }] });
    expect(result).toMatchObject({ kind: 'ready', pictures: [
        { name: 'photo-1.png', source: { bytes: selected.bytes }, prepared: { attachments: [{ id: draftId }] } },
        { name: 'photo-2.png', source: { bytes: first.bytes }, prepared: { attachments: [{ id: otherDraftId }] } }] });
    expect(result.kind === 'ready' ? result.pictures.length : 0).toBe(2);
    expect(fixture.requests.filter(({ path }) => path.includes('/blobs/'))).toHaveLength(1);
});

it('returns the canonical file-size refusal', async () => {
    const { input } = await openHome(DESIGN_PREVIEW_ARTIFACT_KIND_V1);
    await expect(loadDiscussionGuestPassOnPictures({ ...input, marks: [{ frameId: 'frame', nodeId: 'selected', draftId }], maxFileBytes: selected.bytes.length - 1 }))
        .resolves.toEqual({ kind: 'unavailable', errorCode: 'attachment_too_large' });
});

it('leaves the pictures out when the reviewed Design is deleted', async () => {
    const { input } = await openHome(DESIGN_WORK_ARTIFACT_KIND_V1);
    await expect(loadDiscussionGuestPassOnPictures({ ...input, artifactId: 'deleted-design', marks: [{ frameId: 'frame', nodeId: 'selected', draftId }] }))
        .resolves.toEqual({ kind: 'ready', pictures: [] });
});

it('preserves the signed-in Artifact read refusal', async () => {
    const { input } = await openHome(DESIGN_PREVIEW_ARTIFACT_KIND_V1, { refuseBlob: true });
    await expect(loadDiscussionGuestPassOnPictures({ ...input, marks: [{ frameId: 'frame', nodeId: 'selected', draftId }] }))
        .resolves.toEqual({ kind: 'unavailable', errorCode: 'artifact_access_forbidden' });
});

it('continues without a picture when a readable Work refers to an image without bundled bytes', async () => {
    const { fixture, input } = await openHome(DESIGN_WORK_ARTIFACT_KIND_V1, { inlineWork: true });
    await expect(loadDiscussionGuestPassOnPictures({ ...input, marks: [{ frameId: 'frame', nodeId: 'selected', draftId }] }))
        .resolves.toEqual({ kind: 'ready', pictures: [] });
    expect(fixture.requests.some(({ path }) => path.includes('/blobs/'))).toBe(false);
});

const asked = { reviewQuestion: 'Which of these would you take again?', frozenAt: 100 };
it('reads the question the link asked when the words were written, without loading a photo nobody marked', async () => {
    const { fixture, input } = await openHome(DESIGN_PREVIEW_ARTIFACT_KIND_V1, { asked });
    await expect(loadDiscussionGuestPassOnPictures({ ...input, marks: [], askedByLinkAt: 100 }))
        .resolves.toEqual({ kind: 'ready', pictures: [], question: asked.reviewQuestion });
    expect(fixture.requests.some(({ path }) => path.includes('/blobs/'))).toBe(false);
    await expect(loadDiscussionGuestPassOnPictures({ ...input, marks: [{ frameId: 'frame', nodeId: 'selected', draftId }], askedByLinkAt: 101 }))
        .resolves.toMatchObject({ kind: 'ready', pictures: [{ name: 'photo-1.png' }], question: asked.reviewQuestion });
});

it.each([
    ['the link was updated after the words were written', asked, 99],
    ['the words answer a message', asked, undefined],
    ['the question is empty', { ...asked, reviewQuestion: ' ' }, 100],
    ['the copy doesn’t say when it was frozen', { reviewQuestion: asked.reviewQuestion }, 100],
] as const)('quotes no question when %s', async (_when, header, askedByLinkAt) => {
    const { input } = await openHome(DESIGN_PREVIEW_ARTIFACT_KIND_V1, { asked: header });
    await expect(loadDiscussionGuestPassOnPictures({ ...input, marks: [], askedByLinkAt })).resolves.toEqual({ kind: 'ready', pictures: [] });
});
