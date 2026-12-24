import { expect, it } from 'vitest';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { DESIGN_FRAME_PRESETS } from './designFramePresets.js';
import type { RenderGeometryObservationV1 } from '@happier-dev/plugin-sdk/ui/client';
import { lintDesignGeometry } from './designLint.js';
import { importDesignHtml } from './designMarkup.js';
import { DesignWorkV1Schema } from './designWorkV1.js';
import { applyDesignParameters, inspectDesignParameterBindings } from './designParameters.js';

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

const bounds = { x: 100, y: 440, width: 100, height: 50 };
const solidText = { color: '#111', fontSize: 14, fontWeight: '400', backgrounds: ['#fff'] };
const lint = (nodes: RenderGeometryObservationV1['nodes'], parameterBindings?: RenderGeometryObservationV1['parameterBindings']) =>
    lintDesignGeometry('story', story, { kind: 'lint/geometry', nodes, parameterBindings });

it.each([
    ['font_size_too_small', { bounds, text: { ...solidText, fontSize: 13 } }, 'warning'],
    ['safe_zone_overflow', { bounds: { ...bounds, y: 50 } }, 'warning'],
    ['outside_frame', { bounds: { ...bounds, x: story.width } }, 'error'],
    ['missing_alt', { bounds, missingAlt: true }, 'error'],
] as const)('reports %s in the measured frame', (code, node, severity) => {
    const result = lint([{ nodeId: 'node', ...node }]);
    // Overflow may include a second safe-zone warning when the viewport has horizontal margins.
    expect(result.issues).toContainEqual(expect.objectContaining({ frameId: 'story', nodeId: 'node', code, severity }));
    expect(result.summary[severity === 'error' ? 'errors' : 'warnings']).toBe(1);
});

it('reports low contrast for normal text and marks an unmeasured backdrop', () => {
    const measured = { ...solidText, color: '#888', fontWeight: '700' };
    const result = lint([
        { nodeId: 'large', bounds, text: { ...measured, fontSize: 19 } },
        { nodeId: 'normal', bounds, text: { ...measured, fontSize: 18 } },
        { nodeId: 'unmeasured', bounds, text: { ...solidText, backgrounds: [] } },
        { nodeId: 'readable', bounds, text: solidText },
        { nodeId: 'on the bare frame', bounds, text: { ...solidText, backgrounds: ['rgba(0, 0, 0, 0)'] } },
    ]);
    expect(result.issues.map(({ code, nodeId }) => [code, nodeId])).toEqual([
        ['low_contrast', 'normal'],
        ['contrast_not_checked', 'unmeasured'],
    ]);
});

it('checks a retained parameter binding against the same layer rule as Fill', () => {
    const scene = DesignWorkV1Schema.parse({
        ...work('<img alt="Logo" data-design-param="headline"><p data-design-param="headline">Headline</p>'),
        parameters: [{ key: 'headline', label: 'Headline', kind: 'text' }],
    });
    expect(() => applyDesignParameters(scene, undefined, { rows: [{ values: { headline: 'Replacement' } }], frameIds: ['story'] }))
        .toThrow(expect.objectContaining({ code: 'design_template_invalid_values' }));
    const [image] = scene.frames.story!.layerTree.roots;
    expect(lint([], inspectDesignParameterBindings(scene, scene.frames.story!))).toMatchObject({
        issues: [{ code: 'invalid_parameter_binding', severity: 'warning', frameId: 'story', nodeId: image }],
        summary: { errors: 0, warnings: 1 },
    });
});

it('warns when the measured image is displayed above its native resolution allowance', () => {
    const image = { width: 100, height: 50, hasAlt: true };
    expect(lint([{ nodeId: 'logo', bounds: { ...bounds, width: 150 }, image }]).issues).toEqual([]);
    expect(lint([{ nodeId: 'logo', bounds: { ...bounds, width: 151 }, image }]).issues.map(issue => issue.code))
        .toEqual(['low_resolution_image']);
});

it('reports which checks were measured without turning missing evidence into a pass', () => {
    const result = lint([
        { nodeId: 'readable', bounds, text: solidText },
        { nodeId: 'unmeasured', bounds, text: { ...solidText, backgrounds: [] } },
        { nodeId: 'missing-image', bounds: { ...bounds, y: 1 }, missingAlt: true },
    ]);
    expect(result).toMatchObject({ checks: {
        contrast: 'not_checked',
        safeZone: 'issues',
        imageResolution: 'not_checked',
        altText: 'issues',
    } });
    expect(lint([{ nodeId: 'readable', bounds, text: solidText }])).toMatchObject({ checks: {
        contrast: 'passed',
        safeZone: 'passed',
        imageResolution: 'not_checked',
        altText: 'not_checked',
    } });
});
