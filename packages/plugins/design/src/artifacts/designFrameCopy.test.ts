import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { expect, it } from 'vitest';

import { prepareDesignFrameCopy } from './designFrameCopy.js';
import { createDesignPackageAssetV1 } from './designPackageV1.js';
import { freezeDesignPreview } from './freezeDesignPreview.js';
import { importDesignHtml } from './designMarkup.js';
import { DesignWorkV1Schema } from './designWorkV1.js';
import { designFramePlacements } from '../ui/editor/designWorkProjection.js';

const work = (title: string) => DesignWorkV1Schema.parse({
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'], nodes: { frame: { kind: 'frame', title, children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree: importDesignHtml(`<p>${title}</p>`), stylesheet: '', styles: {} } },
    themeModes: [], assets: [], viewports: [],
});

it('adds a template beside the frame of a design that has no page of its own', () => {
    const copied = prepareDesignFrameCopy({ work: work('Launch week') }, { parentId: 'frame', frameRevision: 2 }).copyTo(work('Ship faster'));
    expect(copied.work.roots).toEqual(['frame']);
    expect(copied.work.nodes.frame!.children).toEqual(copied.frameIds);
    expect(copied.work.nodes[copied.frameIds[0]!]!.title).toBe('Launch week');
    expect(() => prepareDesignFrameCopy({ work: work('Launch week') }, { parentId: 'gone', frameRevision: 2 }).copyTo(work('Ship faster'))).toThrow('missing');
});

it('keeps the one size a template was drawn in, and lets one drawn at several widths follow the design', () => {
    const square = { id: 'square', name: 'Square', width: 1080, height: 1080 };
    const wide = { id: 'desktop', name: 'Desktop', width: 1440, height: 900 };
    const target = { ...work('Ship faster'), viewports: [wide] };
    const placed = (viewports: typeof wide[]) => {
        const { work: result, frameIds } = prepareDesignFrameCopy({ work: { ...work('Launch week'), viewports } }, { frameRevision: 2 }).copyTo(target);
        return result.viewports.find(({ id }) => id === result.frames[frameIds[0]!]!.viewportId);
    };
    expect(placed([square])).toMatchObject({ width: 1080, height: 1080 });
    expect(placed([wide, square])).toBeUndefined();
});

it('gives the size a template brings to that template alone', () => {
    const square = { id: 'square', name: 'Square', width: 1080, height: 1080 };
    const wide = { id: 'desktop', name: 'Desktop', width: 1440, height: 900 };
    const target = { ...work('Ship faster'), viewports: [wide] };
    const drawn = (value: typeof target) => value.roots.flatMap(id => designFramePlacements(value, id));
    const { work: result, frameIds: [added] } = prepareDesignFrameCopy({ work: { ...work('Launch week'), viewports: [square] } }, { frameRevision: 2 }).copyTo(target);
    expect(drawn(result).map(({ frameId, viewport }) => [frameId, viewport.width])).toEqual([['frame', 1440], [added, 1080]]);
    // Copied on from there, the template still draws in its one size.
    const onwards = prepareDesignFrameCopy({ work: result }, { frameRevision: 2, frameIds: [added!] }).copyTo(target);
    expect(drawn(onwards.work).map(({ viewport }) => viewport.width)).toEqual([1440, 1080]);
    // An empty design takes the sizes its first frames follow, and still keeps the template's to itself.
    const empty = { ...work('Empty'), roots: [], nodes: {}, frames: {} };
    const phone = { id: 'phone', name: 'Phone', width: 390, height: 844 };
    const whole = prepareDesignFrameCopy({ work: { ...result, viewports: [wide, phone, ...result.viewports.slice(1)] } }, { frameRevision: 2 }).copyTo(empty);
    expect(drawn(whole.work).map(({ viewport }) => viewport.width)).toEqual([1440, 390, 1080]);
});

it.each([
    { 'font-family': 'Review Sans!important' },
    { 'font-family': 'Review Sans !IMPORTANT' },
    { font: 'italic xxx-large Review Sans !IMPORTANT' },
])('keeps the used face in a frozen preview and a reusable copy (%j)', styles => {
    const source = work('Launch week');
    const frame = source.frames.frame!;
    const used = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 1));
    const unused = createDesignPackageAssetV1('font/woff2', Uint8Array.of(119, 79, 70, 50, 2));
    const fontFaces = [{ family: 'Review Sans', assetId: used.assetId }, { family: 'Unused', assetId: unused.assetId }];
    const media = { assets: new Map([[used.assetId, used], [unused.assetId, unused]]), fontFaces };
    const design = { ...source, frames: { frame: { ...frame, styles: styles as Record<string, string> } }, assets: [used.assetId, unused.assetId] };
    const frozen = freezeDesignPreview(design, media);
    const copied = prepareDesignFrameCopy({ work: design, media }, { frameRevision: 2 }).copyTo(work('Destination'));
    expect.soft(frozen.media?.fontFaces).toEqual([fontFaces[0]]);
    expect(copied.media?.fontFaces).toEqual([fontFaces[0]]);
});
