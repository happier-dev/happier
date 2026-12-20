import { describe, expect, it } from 'vitest';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { decodeDesignWorkContent } from './decodeDesignWorkContent.js';

import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from './designPackageV1.js';
import { stampDesignBlockProvenance } from './designBlocks.js';
import { DESIGN_BLOCK_BASE_ATTRIBUTE } from './designMarkup.js';
import type { DesignSystemV1 } from './designSystemV1.js';
import type { DesignWorkV1 } from './designWorkV1.js';
import { freezeDesignPreview } from './freezeDesignPreview.js';
import { readDesignSystemSnapshot } from './projectDesignPrompt.js';
import * as publishedDesign from './publishedDesignContentV1.js';

const { decodePublishedDesignContentV1 } = publishedDesign;

const textBytes = new TextEncoder();
const image = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
const unused = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 72));
const designSystemRef = { serverId: 'private-home', artifactId: 'private-system', bodyVersion: 1 };
const work = {
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
    nodes: { frame: { kind: 'frame', title: 'Review', children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: {},
        layerTree: { roots: ['image'], nodes: { image: { kind: 'element', namespace: 'html', tag: 'img', children: [],
            attributes: { [DESIGN_BLOCK_BASE_ATTRIBUTE]: 'private-block-source' }, styles: {}, assetId: image.assetId } } } } },
    viewports: [], themeModes: [], designSystem: designSystemRef, assets: [image.assetId, unused.assetId],
} satisfies DesignWorkV1;
const system = {
    v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: 'Use warm neutrals.', tokenModes: [],
    provenance: [], specimens: [], assets: [],
} satisfies DesignSystemV1;

describe('published Design content V1', () => {
    it('freezes placed blocks without their source System address', () => {
        const frame = work.frames.frame;
        const layerTree = stampDesignBlockProvenance(frame.layerTree, {
            systemId: designSystemRef.artifactId, blockId: 'private-block', revision: 1,
        });
        const { snapshot } = freezeDesignPreview({ ...work, frames: { frame: { ...frame, layerTree } } }, undefined);
        expect(snapshot).toContain(image.assetId);
        expect(snapshot).not.toContain(designSystemRef.artifactId);
    });

    it('admits the existing preview freeze bytes and refuses source locators or unlisted package members', () => {
        const { snapshot, media } = freezeDesignPreview(work, {
            assets: new Map([[image.assetId, image], [unused.assetId, unused]]), fontFaces: [],
        });
        const publish = (text: string, assets = [...media!.assets.values()]) =>
            decodePublishedDesignContentV1('designTemplate', encodeDesignPackageV1({ snapshot: text, assets }));
        expect(() => publish(snapshot)).not.toThrow();
        expect(() => publish(JSON.stringify({ ...JSON.parse(snapshot), designSystem: designSystemRef })))
            .toThrow(expect.objectContaining({ code: 'design_invalid_snapshot' }));
        expect(() => publish(snapshot, [image, unused])).toThrow(expect.objectContaining({ code: 'design_invalid_snapshot' }));
        expect(() => publish(snapshot, [])).toThrow(expect.objectContaining({ code: 'design_invalid_snapshot' }));
    });

    it('admits an inline published System and refuses internal provenance or the wrong selected kind', () => {
        const publish = (snapshot: unknown) => decodePublishedDesignContentV1('designSystem', textBytes.encode(JSON.stringify(snapshot)));
        expect(() => publish(system)).not.toThrow();
        expect(() => publish({ ...system, provenance: [{ source: 'workspace:home/private-repo', revision: '1', attributes: [] }] }))
            .toThrow(expect.objectContaining({ code: 'design_invalid_snapshot' }));
        expect(() => publish(work)).toThrow(expect.objectContaining({ code: 'design_invalid_snapshot' }));
    });

    it('opens selected Template bytes as the read-only viewer’s frozen preview, inline or packaged', () => {
        const packaged = publishedDesign.freezePublishedDesignTemplateV1(work, {
            assets: new Map([[image.assetId, image], [unused.assetId, unused]]), fontFaces: [],
        });
        const opened = publishedDesign.openPublishedDesignPreviewV1('designTemplate', packaged);
        expect(opened.preview?.header.kind).toBe(DESIGN_PREVIEW_ARTIFACT_KIND_V1);
        const decoded = decodeDesignWorkContent(opened.preview!, opened.preview!.bytes, { admit: 'work-or-preview' });
        expect(decoded.work.roots).toEqual(['frame']);
        expect(opened.snapshot).toBe(decoded.snapshot);

        const inline = publishedDesign.freezePublishedDesignTemplateV1({ ...work, assets: [],
            frames: { frame: { ...work.frames.frame, layerTree: { roots: [], nodes: {} } } } }, undefined);
        const text = publishedDesign.openPublishedDesignPreviewV1('designTemplate', inline);
        expect(text.preview?.body).toBe(text.snapshot);
        expect(decodeDesignWorkContent(text.preview!, undefined, { admit: 'work-or-preview' }).work.roots).toEqual(['frame']);
    });

    it('opens the same saved System from inline or packaged viewer input', () => {
        const inline = publishedDesign.openPublishedDesignPreviewV1('designSystem', textBytes.encode(JSON.stringify(system)));
        expect(inline.preview).toEqual({ header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 }, body: inline.snapshot, bytes: undefined });
        expect(readDesignSystemSnapshot(inline.snapshot).system).toEqual(system);

        const withImage = { ...system, assets: [image.assetId] };
        const bytes = publishedDesign.freezePublishedDesignSystemV1(withImage, {
            assets: new Map([[image.assetId, image]]), fontFaces: [],
        });
        const packaged = publishedDesign.openPublishedDesignPreviewV1('designSystem', bytes);
        expect(packaged.preview).toEqual({ header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 }, body: { mime: DESIGN_PACKAGE_MIME_V1 }, bytes });
        const opened = readDesignSystemSnapshot({ mime: DESIGN_PACKAGE_MIME_V1, bytes });
        expect(opened.system).toEqual(withImage);
        expect(opened.media?.assets.get(image.assetId)?.bytes).toEqual(image.bytes);
    });

    it('freezes System blocks and specimens without their private provenance', () => {
        const layerTree = work.frames.frame.layerTree;
        const bytes = publishedDesign.freezePublishedDesignSystemV1({
            ...system, v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, assets: [image.assetId],
            provenance: [{ source: 'workspace:home/private-repo', revision: '1', attributes: [] }],
            specimens: [{ id: 'hero', title: 'Hero', layerTree }],
            blocks: [{ id: 'block', title: 'Block', revision: 1, layerTree }],
        }, { assets: new Map([[image.assetId, image], [unused.assetId, unused]]), fontFaces: [] });
        const frozen = decodePublishedDesignContentV1('designSystem', bytes);
        expect(frozen.kind).toBe(DESIGN_SYSTEM_ARTIFACT_KIND_V1);
        expect(frozen.assets).toEqual([image.assetId]);
        expect(JSON.stringify(frozen)).not.toMatch(/private-block-source|private-repo/);
    });
});
