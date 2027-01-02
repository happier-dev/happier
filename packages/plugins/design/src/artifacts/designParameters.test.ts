import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { placeDesignBlock } from './designBlocks.js';
import { importDesignHtml } from './designMarkup.js';
import { serializeDesignMarkup } from './designCode.js';
import { createDesignPackageAssetV1 } from './designPackageV1.js';
import { applyDesignParameters, designFillParameters, projectDesignFill, planDesignPlacementParameterEdit, planDesignPlacementParameterReset, projectDesignPlacementParameters } from './designParameters.js';
import { DesignLayerEditV1Schema, DesignWorkV1Schema, editDesignWorkLayers } from './designWorkV1.js';

const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const original = createDesignPackageAssetV1('image/png', png);
const media = { assets: new Map([[original.assetId, original]]), fontFaces: [] };

function template() {
    const makeFrame = (frameId: string) => ({
        frameId, frameRevision: 7, viewportId: frameId, styles: {}, stylesheet: '',
        layerTree: importDesignHtml(
            '<h1 data-design-param="headline" data-design-lock="content">Template <em>emphasis</em></h1>'
            + '<div data-design-lock="full"><p data-design-param="headline">Legal</p></div>'
            + '<p data-design-target="portrait">Open portrait</p>'
            + '<img data-design-param="hero" data-design-lock="content" alt="Original image">'
            + '<p data-design-param="visible" style="display:grid">Badge</p>'
            + '<span data-design-param="density">Default density</span>',
        ),
    });
    return DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['og', 'portrait'],
        nodes: { og: { kind: 'frame', title: 'OG', children: [] }, portrait: { kind: 'frame', title: 'Portrait', children: [] } },
        frames: { og: makeFrame('og'), portrait: makeFrame('portrait') },
        viewports: [{ id: 'og', name: 'OG', width: 1200, height: 630 },
            { id: 'portrait', name: 'Portrait', width: 1080, height: 1350 }],
        themeModes: [{ id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-accent': 'blue' } },
            { id: 'light', name: 'Light', kind: 'light', tokens: {} }],
        assets: [original.assetId],
        parameters: [
            { key: 'headline', kind: 'text', label: 'Headline', required: true },
            { key: 'hero', kind: 'image', label: 'Hero', defaultAssetId: original.assetId },
            { key: 'visible', kind: 'boolean', label: 'Badge', defaultValue: true },
            { key: 'accent', kind: 'color', token: '--sc-accent', label: 'Accent', defaultValue: 'red' },
            { key: 'spacing', kind: 'range', token: '--sc-spacing', label: 'Spacing', min: 0, max: 20, step: 0.1, unit: 'px', defaultValue: 4 },
            { key: 'density', kind: 'enum', label: 'Density', options: ['compact', 'comfortable'], defaultValue: 'compact' },
            { key: 'mode', kind: 'mode', label: 'Mode', defaultModeId: 'dark' },
        ],
    });
}

describe('applyDesignParameters', () => {
    it.each([false, true])('projects every field from the canvas and preserves it when omitted (in place: %s)', inPlace => {
        const source = template();
        const frame = source.frames.og!;
        frame.modeId = 'light';
        frame.styles = { '--sc-accent': '#123456', '--sc-spacing': '0px' };
        frame.layerTree = importDesignHtml('<h1 data-design-param="headline"><em>Rich text</em></h1>'
            + '<h2 data-design-param="headline">Different text</h2>'
            + '<span data-design-param="density">comfortable</span>'
            + '<span data-design-param="visible" style="display:none">Badge</span>'
            + '<img data-design-param="hero" alt="Current picture">');
        // A canvas reorder moves roots; the order of the stored node records stays the same.
        const [rich, other, ...rest] = frame.layerTree.roots;
        frame.layerTree.roots = [other!, rich!, ...rest];
        const image = Object.values(frame.layerTree.nodes).find(node => node.kind === 'element' && node.tag === 'img');
        if (image?.kind !== 'element') throw new Error('Expected the picture placement');
        const picture = createDesignPackageAssetV1('image/png', Uint8Array.from([...png, 2]));
        image.assetId = picture.assetId;
        source.assets.push(picture.assetId);
        source.parameters!.push({ kind: 'text', key: 'note', label: 'Note', showWhen: 'visible', defaultValue: 'Hidden note' });
        source.parameters!.push({ kind: 'text', key: 'credit', label: 'Credit', defaultValue: 'Default credit' });
        const credit = importDesignHtml('<p data-design-param="credit"></p>');
        frame.layerTree.roots.push(...credit.roots);
        Object.assign(frame.layerTree.nodes, credit.nodes);

        expect(Object.fromEntries(projectDesignFill(source, ['og']).values)).toMatchObject({
            headline: 'Different text', density: 'comfortable', visible: false, mode: 'light', accent: '#123456', spacing: 0,
            hero: { kind: 'asset', assetId: picture.assetId }, credit: 'Default credit',
        });
        const [filled] = applyDesignParameters(source, { ...media, assets: new Map([...media.assets, [picture.assetId, picture]]) },
            { frameIds: ['og'], rows: [{ values: {} }] }, undefined, undefined, { inPlace });
        const result = filled!.work.frames[filled!.frames[0]!.frameId]!;
        expect(result).toMatchObject({ modeId: 'light', styles: frame.styles });
        const nodes = Object.values(result.layerTree.nodes);
        expect(nodes).toEqual(expect.arrayContaining([
            { kind: 'text', text: 'Rich text' }, { kind: 'text', text: 'Different text' }, { kind: 'text', text: 'comfortable' },
            { kind: 'text', text: 'Default credit' },
            expect.objectContaining({ assetId: picture.assetId, attributes: expect.objectContaining({ alt: 'Current picture' }) }),
            expect.objectContaining({ styles: { display: 'none' } }),
        ]));
        expect(nodes).not.toContainEqual({ kind: 'text', text: 'Hidden note' });
    });

    it('keeps the filled values as the defaults of a new Work made from one row', () => {
        const added = Uint8Array.from([...png, 1]);
        const values = { headline: 'Ship faster', hero: { kind: 'base64', mime: 'image/png', data: encodeBase64(added) }, visible: false,
            accent: 'green', spacing: 0.3, density: 'comfortable', mode: 'light' };
        const [{ work }] = applyDesignParameters(template(), media, { rows: [{ values }] });
        expect(DesignWorkV1Schema.safeParse(work).success).toBe(true);
        const { hero: _, mode: __, ...plain } = values;
        const defaults = Object.fromEntries(work.parameters!.map(field => [field.key, field]));
        for (const [key, defaultValue] of Object.entries(plain)) expect(defaults[key]).toMatchObject({ defaultValue });
        expect(defaults.hero).toMatchObject({ defaultAssetId: createDesignPackageAssetV1('image/png', added).assetId });
        expect(defaults.mode).toMatchObject({ defaultModeId: 'light' });
        // Several rows in one Work share one declaration, so it keeps the template's own defaults.
        const [{ work: slides }] = applyDesignParameters(template(), media, { rows: [{ values }, { values }] });
        expect(slides.parameters).toEqual(template().parameters);
    });

    it('creates one variant per row across every viewport and preserves locked content and Play links', () => {
        const source = template();
        const before = structuredClone(source);
        const [{ work, frames }] = applyDesignParameters(source, media, { rows: [
            { title: 'Launch', values: { headline: 'Launch <now>', visible: false, spacing: 0.3 } },
            { values: { headline: 'Follow up', accent: 'green', mode: 'light' } },
        ] });
        expect(source).toEqual(before);
        expect(DesignWorkV1Schema.safeParse(work).success).toBe(true);
        expect(work.roots.map(id => work.nodes[id])).toEqual([
            { kind: 'variant', title: 'Launch', children: frames.slice(0, 2).map(frame => frame.frameId) },
            { kind: 'variant', title: 'Item 2', children: frames.slice(2).map(frame => frame.frameId) },
        ]);
        expect(new Set(frames.map(frame => frame.frameId)).size).toBe(4);
        for (const [index, frame] of frames.entries()) {
            const row = index < 2 ? 0 : 1;
            const viewportId = index % 2 === 0 ? 'og' : 'portrait';
            expect(frame).toMatchObject({ rowIndex: row, sourceFrameId: viewportId, viewportId, frameRevision: 1, modeId: row ? 'light' : 'dark' });
            expect(frame.frameId).toMatch(/^[a-f0-9-]{36}$/u);
            const output = work.frames[frame.frameId]!;
            expect(output.styles).toEqual({ ...(row ? { '--sc-accent': 'green' } : {}), '--sc-spacing': row ? '4px' : '0.3px' });
            const layers = Object.values(output.layerTree.nodes);
            expect(layers).toEqual(expect.arrayContaining([
                expect.objectContaining({ text: row ? 'Follow up' : 'Launch <now>' }),
                expect.objectContaining({ text: 'emphasis' }),
                expect.objectContaining({ text: 'Legal' }),
                expect.objectContaining({ text: 'Default density' }),
                expect.objectContaining({ attributes: { 'data-design-target': frames[row * 2 + 1]!.frameId } }),
                expect.objectContaining({ attributes: expect.objectContaining({ 'data-design-param': 'visible' }), styles: { display: row ? 'grid' : 'none' } }),
                expect.objectContaining({ assetId: original.assetId, attributes: expect.objectContaining({ alt: 'Original image' }) }),
            ]));
        }
    });

    it('keeps links within a generated row and clears links to excluded frames', () => {
        const [{ work, frames }] = applyDesignParameters(template(), media, {
            frameIds: ['og'], rows: [{ values: { headline: 'Launch' } }],
        });
        expect(Object.values(work.frames[frames[0]!.frameId]!.layerTree.nodes))
            .not.toContainEqual(expect.objectContaining({ attributes: expect.objectContaining({ 'data-design-target': 'portrait' }) }));
    });

    it.each(['grid', 'flex', undefined])('restores display %s when a later Fill shows a hidden layer', display => {
        let work = template();
        work.parameters = work.parameters!.filter(parameter => parameter.key === 'visible');
        let frameId = 'og';
        work.frames[frameId]!.layerTree = importDesignHtml(
            `<section data-design-param="visible"${display ? ` style="display:${display}"` : ''}><p>Badge</p></section>`,
        );
        for (const [visible, expected] of [[false, 'none'], [true, display]] as const) {
            const [filled] = applyDesignParameters(work, media, { frameIds: [frameId], rows: [{ values: { visible } }] });
            frameId = filled!.frames[0]!.frameId;
            work = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(filled!.work)));
            const { layerTree } = work.frames[frameId]!;
            const layer = layerTree.nodes[layerTree.roots[0]!];
            if (layer?.kind !== 'element') throw new Error('Expected the visibility target');
            expect(layer.styles.display).toBe(expected);
        }
    });

    it('uses packaged image bytes and alt text on explicitly selected frames', () => {
        const results = applyDesignParameters(template(), media, { output: 'per-row', frameIds: ['portrait'], rows: [
            { modeId: 'light', values: { headline: 'First', hero: { kind: 'asset', assetId: original.assetId, alt: 'New artwork' } } },
            { values: { headline: 'Second' } },
        ] });
        expect(results).toHaveLength(2);
        for (const [index, result] of results.entries()) {
            expect(result.frames).toEqual([expect.objectContaining({ rowIndex: index, viewportId: 'portrait',
                modeId: index === 0 ? 'light' : 'dark' })]);
            expect(result.media?.assets.get(original.assetId)?.bytes).toEqual(png);
            expect(Object.values(Object.values(result.work.frames)[0]!.layerTree.nodes)).toContainEqual(
                expect.objectContaining({ assetId: original.assetId,
                    attributes: expect.objectContaining({ alt: index === 0 ? 'New artwork' : 'Original image' }) }),
            );
        }
    });

    it('keeps new inline raster media local to its row', () => {
        const data = encodeBase64(Uint8Array.from([...png, 1]));
        const results = applyDesignParameters(template(), media, { output: 'per-row', frameIds: ['portrait'], rows: [
            { modeId: 'light', values: { headline: 'With upload', hero: { kind: 'base64', mime: 'image/png', data, alt: 'New artwork' } } },
            { values: { headline: 'With existing', hero: { kind: 'asset', assetId: original.assetId } } },
        ] });
        expect(results).toHaveLength(2);
        const [uploaded, existing] = results;
        expect(uploaded!.frames).toEqual([expect.objectContaining({ viewportId: 'portrait', modeId: 'light' })]);
        const addedId = uploaded!.work.assets.find(id => id !== original.assetId)!;
        expect(uploaded!.media?.assets.get(addedId)?.bytes).toEqual(Uint8Array.from([...png, 1]));
        expect(Object.values(Object.values(uploaded!.work.frames)[0]!.layerTree.nodes)).toContainEqual(
            expect.objectContaining({ assetId: addedId, attributes: expect.objectContaining({ alt: 'New artwork' }) }),
        );
        expect(existing!.work.assets).toEqual([original.assetId]);
    });

    it('preserves implicit parameter custom properties and their authored references', () => {
        const source = template();
        source.parameters = [{ key: 'accent', kind: 'color', label: 'Accent' }];
        const parsed = DesignWorkV1Schema.parse({ ...source, frames: { ...source.frames, og: {
            ...source.frames.og, stylesheet: 'h1 {color: var(--param-accent)}',
        } } });
        const [result] = applyDesignParameters(parsed, media, { frameIds: ['og'], rows: [{ values: { accent: 'red' } }] });
        const frame = Object.values(result.work.frames)[0]!;
        expect(frame.styles).toMatchObject({ '--param-accent': 'red' });
        expect(frame.stylesheet).toContain('var(--param-accent)');
    });

    it.each([
        ['headline', {}],
        ['headline', { headline: 14 }],
        // Required means Fill and Bulk refuse an empty value, not only an absent one.
        ['headline', { headline: '  ' }],
        ['visible', { headline: 'Valid', visible: 'false' }],
        ['accent', { headline: 'Valid', accent: 'url(https://example.test/)' }],
        ['accent', { headline: 'Valid', accent: 'obviously-not-a-color' }],
        ['accent', { headline: 'Valid', accent: 'url(#local)' }],
        ['accent', { headline: 'Valid', accent: '#12345' }],
        ['spacing', { headline: 'Valid', spacing: 5.05 }],
        ['density', { headline: 'Valid', density: 'huge' }],
        ['mode', { headline: 'Valid', mode: 'unknown' }],
        ['hero', { headline: 'Valid', hero: { kind: 'asset', assetId: 'missing' } }],
        ['hero', { headline: 'Valid', hero: { kind: 'base64', mime: 'image/png', data: 'dGV4dA==' } }],
        ['typo', { headline: 'Valid', typo: true }],
    ] as const)('reports row index and key %s for invalid inputs', (key, values) => {
        const work = template();
        if (!Object.hasOwn(values, 'headline')) {
            for (const frame of Object.values(work.frames)) {
                frame.layerTree = importDesignHtml('<h1 data-design-param="headline"></h1>');
            }
        }
        expect(() => applyDesignParameters(work, media, {
            rows: [{ values: { headline: 'First row' } }, { values }],
        })).toThrow(expect.objectContaining({ code: 'design_template_invalid_values',
            // The reason travels typed beside the row and key, so Fill and Bulk present it without reading the message.
            details: { rowIndex: 1, key, reason: expect.any(String) } }));
    });
});


describe('placed Design parameters', () => {
    it.each([
        { kind: 'enum' as const, options: ['compact', 'wide'], defaultValue: 'compact', value: 'wide' },
        { kind: 'range' as const, min: 0, max: 10, defaultValue: 2, value: 5 },
    ])('shares the binding lock for a tokenless $kind in Fill and Library', ({ value, ...field }) => {
        for (const lock of ['content', 'full']) {
            const source = template();
            const placed = placeDesignBlock({ id: 'badge', title: 'Badge', revision: 1,
                layerTree: importDesignHtml(`<h2 data-design-param="badge" data-design-lock="${lock}">${field.defaultValue}</h2>`),
                parameters: [{ key: 'badge', label: 'Badge', ...field }],
            }, 'library', id => `placed-${id}`);
            const work = DesignWorkV1Schema.parse({ ...source, parameters: placed.parameters,
                frames: { ...source.frames, og: { ...source.frames.og, layerTree: placed.layerTree } } });
            const key = placed.parameters[0]!.key;
            const root = placed.layerTree.roots[0]!;
            const canFill = designFillParameters(work, ['og']).some(parameter => parameter.key === key);
            const canEditInLibrary = projectDesignPlacementParameters(work, 'og', root).some(({ parameter }) => parameter.key === key);
            expect(canEditInLibrary, lock).toBe(lock === 'content');
            expect(canFill, lock).toBe(canEditInLibrary);
            const [filled] = applyDesignParameters(work, media, { frameIds: ['og'], rows: [{ values: { [key]: value } }] });
            const frame = filled!.work.frames[filled!.frames[0]!.frameId]!;
            const text = Object.values(frame.layerTree.nodes).find(node => node.kind === 'text');
            expect(text).toMatchObject({ text: String(canFill ? value : field.defaultValue) });
        }
    });

    it.each([
        { kind: 'enum' as const, options: ['compact', 'wide'], initial: 'compact', answer: 'wide' },
        { kind: 'range' as const, min: 0, max: 10, initial: 2, answer: 5 },
    ])('fills the formatted canvas value for a tokenless $kind', ({ initial, answer, ...parameter }) => {
        const work = template();
        work.parameters = [{ key: 'badge', label: 'Badge', ...parameter }];
        work.frames.og!.layerTree = importDesignHtml(`<h2 data-design-param="badge"><em>${initial}</em></h2>`);
        expect(projectDesignFill(work, ['og']).values.get('badge')).toBe(initial);
        const [filled] = applyDesignParameters(work, media, { frameIds: ['og'], rows: [{ values: { badge: answer } }] });
        const frame = filled!.work.frames[filled!.frames[0]!.frameId]!;
        expect(serializeDesignMarkup(frame.layerTree)).toBe(`<h2 data-design-param="badge"><em>${answer}</em></h2>`);
    });

    it.each(['flex', 'grid', undefined])('restores the placed display %s after toggling visibility', display => {
        const source = template();
        const layerTree = importDesignHtml(`<section data-design-param="visible"${display ? ` style="display:${display}"` : ''}>Badge</section>`);
        const placed = placeDesignBlock({ id: 'badge', title: 'Badge', revision: 1, layerTree,
            parameters: [{ key: 'visible', kind: 'boolean', label: 'Badge' }] }, 'library', id => `placed-${id}`);
        const root = placed.layerTree.roots[0]!;
        let work = DesignWorkV1Schema.parse({ ...source, parameters: placed.parameters,
            frames: { ...source.frames, og: { ...source.frames.og, layerTree: placed.layerTree } } });
        const currentDisplay = () => {
            const layer = work.frames.og!.layerTree.nodes[root];
            return layer?.kind === 'element' ? layer.styles.display : undefined;
        };
        const key = placed.parameters[0]!.key;
        expect(currentDisplay()).toBe(display);
        for (const [visible, expected] of [[false, 'none'], [true, display]] as const) {
            const revision = work.frames.og!.frameRevision;
            const { operations } = planDesignPlacementParameterEdit(work, 'og', root, key, visible);
            work = editDesignWorkLayers(work, 'og', operations, revision + 1).work;
            expect(currentDisplay()).toBe(expected);
            if (!visible) {
                const restored = applyDesignParameters(DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(work))), media, {
                    frameIds: ['og'], rows: [{ values: { [key]: true } }],
                })[0]!;
                const placedLayer = restored.work.frames[restored.frames[0]!.frameId]!.layerTree.nodes[root];
                expect(placedLayer?.kind === 'element' && placedLayer.styles.display).toBe(display);
            }
        }
    });
});

it('fills an empty placement, undoing, redoing and resetting its image through reopened Works', () => {
    const source = template();
    const placed = placeDesignBlock({ id: 'hero', title: 'Hero', revision: 1,
        layerTree: importDesignHtml('<img data-design-param="hero" alt="">'),
        parameters: [{ key: 'hero', kind: 'image', label: 'Hero' }] }, 'library', id => `placed-${id}`);
    const root = placed.layerTree.roots[0]!;
    const reopen = (work: unknown) => DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(work)));
    const frameId = 'og';
    const unfilled = reopen({ ...source, parameters: placed.parameters,
        frames: { ...source.frames, og: { ...source.frames.og, layerTree: placed.layerTree } } });
    const key = placed.parameters[0]!.key;
    const value = { kind: 'asset', assetId: original.assetId, alt: 'New artwork' };
    const plan = planDesignPlacementParameterEdit(unfilled, frameId, root, key, value, media);
    const commit = (work: typeof unfilled, operations: typeof plan.operations) =>
        editDesignWorkLayers(work, frameId, DesignLayerEditV1Schema.array().parse(JSON.parse(JSON.stringify(operations))),
            work.frames[frameId]!.frameRevision + 1);
    const filled = commit(unfilled, plan.operations);
    const opened = reopen(filled.work);
    expect(projectDesignPlacementParameters(opened, frameId, root)).toMatchObject([
        { value: { kind: 'asset', assetId: original.assetId }, edited: true },
    ]);
    const image = (work: typeof unfilled) => work.frames[frameId]!.layerTree.nodes[root];
    const undone = commit(opened, filled.inverse);
    expect(image(reopen(undone.work))).toEqual(image(unfilled));
    const redone = commit(reopen(undone.work), undone.inverse);
    expect(image(reopen(redone.work))).toEqual(image(opened));
    const reset = planDesignPlacementParameterReset(redone.work, frameId, root, key);
    const resetWork = reopen(commit(redone.work, reset.operations).work);
    expect(image(resetWork)).toEqual(image(unfilled));
    expect(projectDesignPlacementParameters(resetWork, frameId, root)).toMatchObject([{ value: undefined, edited: false }]);
});

it.each(['reset', 'edit'] as const)('uses the placement caption on a later Fill after a field %s and after Undo', operation => {
    const source = template();
    const placed = placeDesignBlock({ id: 'hero', title: 'Hero', revision: 1,
        layerTree: importDesignHtml('<article><h1 data-design-param="caption">Template</h1><p data-design-param="credit">Studio</p></article>'),
        parameters: [
            { key: 'caption', kind: 'text', label: 'Caption', required: true, defaultValue: 'Template' },
            { key: 'credit', kind: 'text', label: 'Credit', defaultValue: 'Studio' },
        ] }, 'library', id => `placed-${id}`);
    const frameId = 'og';
    const root = placed.layerTree.roots[0]!;
    const [caption, credit] = placed.parameters.map(parameter => parameter.key);
    const reopen = (work: unknown) => DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(work)));
    const unfilled = reopen({ ...source, parameters: placed.parameters,
        frames: { ...source.frames, og: { ...source.frames.og, layerTree: placed.layerTree } } });
    const fill = (work: typeof unfilled, values: Record<string, string>, selected: string) =>
        reopen(applyDesignParameters(work, media, { frameIds: [selected], rows: [{ values }] })[0]!.work);
    const filled = fill(unfilled, { [caption!]: 'Personal', [credit!]: 'Designer' }, frameId);
    const sheet = filled.roots[0]!;
    const commit = (work: typeof unfilled, operations: Parameters<typeof editDesignWorkLayers>[2]) =>
        editDesignWorkLayers(work, sheet, operations, work.frames[sheet]!.frameRevision + 1);
    const plan = operation === 'reset'
        ? planDesignPlacementParameterReset(filled, sheet, root, caption!)
        : planDesignPlacementParameterEdit(filled, sheet, root, caption!, 'New headline');
    const changed = commit(filled, plan.operations);
    const expected = operation === 'reset' ? 'Template' : 'New headline';
    const captions = (work: typeof unfilled) =>
        projectDesignPlacementParameters(work, work.roots[0]!, root).map(field => field.value);
    const saved = reopen(changed.work);
    expect(captions(saved)).toEqual([expected, 'Designer']);
    expect(captions(fill(saved, {}, sheet))).toEqual([expected, 'Designer']);
    expect(captions(fill(reopen(commit(saved, changed.inverse).work), {}, sheet))).toEqual(['Personal', 'Designer']);
});
