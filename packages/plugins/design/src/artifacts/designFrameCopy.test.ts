import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { expect, it } from 'vitest';

import { copyDesignFrames } from './designFrameCopy.js';
import { importDesignHtml } from './designMarkup.js';
import { DesignWorkV1Schema } from './designWorkV1.js';

const work = (title: string) => DesignWorkV1Schema.parse({
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'], nodes: { frame: { kind: 'frame', title, children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree: importDesignHtml(`<p>${title}</p>`), stylesheet: '', styles: {} } },
    themeModes: [], assets: [], viewports: [],
});

it('adds a template beside the frame of a design that has no page of its own', () => {
    const copied = copyDesignFrames(work('Ship faster'), { work: work('Launch week') }, { parentId: 'frame', frameRevision: 2 });
    expect(copied.work.roots).toEqual(['frame']);
    expect(copied.work.nodes.frame!.children).toEqual(copied.frameIds);
    expect(copied.work.nodes[copied.frameIds[0]!]!.title).toBe('Launch week');
    expect(() => copyDesignFrames(work('Ship faster'), { work: work('Launch week') }, { parentId: 'gone', frameRevision: 2 })).toThrow('missing');
});

it('keeps the one size a template was drawn in, and lets one drawn at several widths follow the design', () => {
    const square = { id: 'square', name: 'Square', width: 1080, height: 1080 };
    const wide = { id: 'desktop', name: 'Desktop', width: 1440, height: 900 };
    const target = { ...work('Ship faster'), viewports: [wide] };
    const placed = (viewports: typeof wide[]) => {
        const { work: result, frameIds } = copyDesignFrames(target, { work: { ...work('Launch week'), viewports } }, { frameRevision: 2 });
        return result.viewports.find(({ id }) => id === result.frames[frameIds[0]!]!.viewportId);
    };
    expect(placed([square])).toMatchObject({ width: 1080, height: 1080 });
    expect(placed([wide, square])).toBeUndefined();
});
