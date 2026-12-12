import { expect, it } from 'vitest';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { DESIGN_FRAME_PRESETS } from './designFramePresets.js';
import { lintDesignWork } from './designLint.js';
import { importDesignHtml } from './designMarkup.js';
import { DesignWorkV1Schema } from './designWorkV1.js';
import { applyDesignParameters } from './designParameters.js';

const { id, width, height, name } = DESIGN_FRAME_PRESETS.find(preset => preset.id === 'social-story-reel')!;
const story = { id, width, height, name };
function work(html: string) {
    return DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['story', 'other'], assets: [], themeModes: [], viewports: [story],
        nodes: { story: { kind: 'frame', title: 'Story', children: [] }, other: { kind: 'frame', title: 'Other', children: [] } },
        frames: {
            story: { frameId: 'story', frameRevision: 1, viewportId: story.id, stylesheet: '',
                styles: { background: 'hsl(0 0% 100%)' }, layerTree: importDesignHtml(html) },
            other: { frameId: 'other', frameRevision: 1, stylesheet: '', styles: {}, layerTree: importDesignHtml('<img>') },
        },
    });
}

it.each([
    ['font_size_too_small', '<p style="font-size:13px;color:#111">Caption</p>', 'warning'],
    ['safe_zone_overflow', '<p style="position:absolute;left:10px;bottom:40px;width:100px;height:100px">Caption</p>', 'warning'],
    ['outside_frame', '<div style="position:absolute;left:1050px;top:500px;width:40px;height:50px"></div>', 'error'],
    ['missing_alt', '<img alt=" ">', 'error'],
] as const)('reports %s in the selected frame', (code, html, severity) => {
    const result = lintDesignWork(work(html), { frameId: 'story' });
    expect(result.issues).toEqual([expect.objectContaining({ frameId: 'story', code, severity })]);
    expect(result.summary.errors + result.summary.warnings).toBe(1);
});

it('reports low_contrast with the applicable large-text AA threshold', () => {
    const result = lintDesignWork(work(`
        <p style="font-size:19px;font-weight:700;color:#888">Large</p>
        <p style="font-size:18px;font-weight:700;color:#888">Normal</p>
        <div style="background:linear-gradient(#fff,#000)"><p style="font-size:18px;color:#ddd">Gradient</p></div>
        <p style="font-size:14px;color:#111">Readable</p>
    `), { frameId: 'story' });
    expect(result.issues.map(issue => issue.code)).toEqual(['low_contrast']);
});

it('checks a retained parameter binding against the same layer rule as Fill', () => {
    const scene = DesignWorkV1Schema.parse({
        ...work('<img alt="Logo" data-design-param="headline"><p data-design-param="headline">Headline</p>'),
        parameters: [{ key: 'headline', label: 'Headline', kind: 'text' }],
    });
    expect(() => applyDesignParameters(scene, undefined, { rows: [{ values: { headline: 'Replacement' } }], frameIds: ['story'] }))
        .toThrow(expect.objectContaining({ code: 'design_template_invalid_values' }));
    const [image] = scene.frames.story!.layerTree.roots;
    expect(lintDesignWork(scene, { frameId: 'story' })).toMatchObject({
        issues: [{ code: 'invalid_parameter_binding', severity: 'warning', frameId: 'story', nodeId: image }],
        summary: { errors: 0, warnings: 1 },
    });
});

it('reports low_resolution_image at target export scale', () => {
    const scene = work('<p style="font-size:11px">UI label</p><img alt="Logo" style="width:100px;height:50px">');
    const frame = scene.frames.story!;
    const img = Object.values(frame.layerTree.nodes).find(node => node.kind === 'element' && node.tag === 'img');
    if (img?.kind !== 'element') throw new Error('Missing fixture image');
    img.assetId = 'logo';
    scene.assets.push('logo');
    const options = { frameId: 'story', platform: 'ui', assetDimensions: { logo: { width: 100, height: 50 } } };
    expect(lintDesignWork(scene, { ...options, scale: 1.5 }).issues).toEqual([]);
    expect(lintDesignWork(scene, { ...options, scale: 2 }).issues.map(issue => issue.code)).toEqual(['low_resolution_image']);
});
