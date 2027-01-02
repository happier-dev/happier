import { describe, expect, it } from 'vitest';
import { assertDesignFrameReplacementPreservesLocks, DesignLayerEditV1Schema, DesignWorkV1Schema, editDesignWorkLayers, observeDesignParameterRenames } from './designWorkV1.js';

function workWithImages() {
    const image = {
        kind: 'element', namespace: 'html', tag: 'img', children: [],
        attributes: { alt: 'Launch artwork', 'data-design-target': 'hero', 'data-design-binding': 'campaign.artwork' },
        styles: { width: '100%', 'object-fit': 'cover' },
    };
    return DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['card'],
        nodes: { card: { kind: 'frame', title: 'Card', children: [] } },
        frames: { card: { frameId: 'card', frameRevision: 1, stylesheet: '', styles: {}, layerTree: {
            roots: ['hero', 'placeholder', 'box', 'caption', 'vector'],
            nodes: {
                hero: { ...image, assetId: 'original' },
                placeholder: image,
                box: { ...image, tag: 'div' },
                caption: { kind: 'text', text: 'Launch artwork' },
                vector: { ...image, namespace: 'svg', tag: 'svg', attributes: {} },
            },
        } } },
        viewports: [], themeModes: [], assets: ['original', 'replacement'],
    });
}

it.each(['frame', 'layer'] as const)('undoes a %s style removal in cascade order and can redo it', target => {
    const work = workWithImages();
    const orderedStyles = { color: 'red', margin: '0', 'margin-top': '8px', display: 'block' };
    const styles = (current: typeof work) => {
        const frame = current.frames.card!;
        if (target === 'frame') return frame.styles;
        const layer = frame.layerTree.nodes.box!;
        if (layer.kind !== 'element') throw new Error('Expected an element');
        return layer.styles;
    };
    const frame = work.frames.card!;
    const layer = frame.layerTree.nodes.box!;
    if (layer.kind !== 'element') throw new Error('Expected an element');
    if (target === 'frame') frame.styles = orderedStyles;
    else layer.styles = orderedStyles;
    const patch = { color: 'blue', margin: null, display: null, padding: '4px' };
    const edit = target === 'frame'
        ? { op: 'set_frame_styles' as const, styles: patch }
        : { op: 'set_styles' as const, nodeId: 'box', styles: patch };
    const before = Object.entries(styles(work));
    const after = [['color', 'blue'], ['margin-top', '8px'], ['padding', '4px']];
    const edited = editDesignWorkLayers(work, 'card', [edit], 2);
    expect(Object.entries(styles(edited.work))).toEqual(after);

    const opened = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(edited.work)));
    const undone = editDesignWorkLayers(opened, 'card', DesignLayerEditV1Schema.array().parse(edited.inverse), 3);
    expect(Object.entries(styles(undone.work))).toEqual(before);
    const redone = editDesignWorkLayers(undone.work, 'card', undone.inverse, 4);
    expect(Object.entries(styles(redone.work))).toEqual(after);
});

describe('set_asset layer edit', () => {
    it('changes only the image asset and replays its exact inverse', () => {
        const work = workWithImages();
        const originalTree = work.frames.card!.layerTree;
        const operation = DesignLayerEditV1Schema.parse({ op: 'set_asset', nodeId: 'hero', assetId: 'replacement' });
        const edited = editDesignWorkLayers(work, 'card', [operation], 2);

        expect(edited.work.frames.card!.layerTree).toEqual({ ...originalTree, nodes: {
            ...originalTree.nodes, hero: { ...originalTree.nodes.hero, assetId: 'replacement' },
        } });
        expect(edited.work.assets).toEqual(work.assets);
        expect(originalTree.nodes.hero).toMatchObject({ assetId: 'original' });
        expect(edited.inverse).toEqual([{ op: 'set_asset', nodeId: 'hero', assetId: 'original' }]);
        const undone = editDesignWorkLayers(edited.work, 'card', edited.inverse, 3);
        expect(undone.work.frames.card).toEqual({ ...work.frames.card, frameRevision: 3 });
        expect(undone.inverse).toEqual([operation]);
    });

    it.each([
        ['missing layer', 'missing', 'replacement'],
        ['text layer', 'caption', 'replacement'],
        ['HTML non-image layer', 'box', 'replacement'],
        ['SVG layer', 'vector', 'replacement'],
        ['unknown asset on blank image', 'placeholder', 'missing'],
        ['unknown asset', 'hero', 'missing'],
    ])('rejects an invalid swap (%s)', (_case, nodeId, assetId) => {
        const operation = DesignLayerEditV1Schema.parse({ op: 'set_asset', nodeId, assetId });
        expect(() => editDesignWorkLayers(workWithImages(), 'card', [operation], 2))
            .toThrow(expect.objectContaining({ code: 'design_invalid_edit' }));
    });

    it('names the frames there are when an edit asks for another', () => {
        const operation = DesignLayerEditV1Schema.parse({ op: 'set_asset', nodeId: 'hero', assetId: 'replacement' });
        expect(() => editDesignWorkLayers(workWithImages(), 'Frame 1', [operation], 2)).toThrow(/no frame "Frame 1".*card/u);
    });
});


describe('Work parameters and brand locks', () => {
    it('reads legacy Works and rejects duplicate parameter keys and dangling defaults', () => {
        const work = workWithImages();
        const image = { kind: 'image', key: 'hero', label: 'Hero', defaultAssetId: 'original' };
        const mode = { kind: 'mode', key: 'appearance', label: 'Appearance', defaultModeId: 'dark' };
        const template = { ...work, themeModes: [{ id: 'dark', kind: 'dark', name: 'Dark', tokens: {} }] };
        expect(DesignWorkV1Schema.parse(work).parameters).toBeUndefined();
        expect(DesignWorkV1Schema.parse({ ...template, parameters: [image, mode] }).parameters).toEqual([image, mode]);
        for (const parameters of [[image, { ...mode, key: 'hero' }], [{ ...image, defaultAssetId: 'missing' }],
            [{ ...mode, defaultModeId: 'missing' }]]) {
            expect(DesignWorkV1Schema.safeParse({ ...template, parameters }).success).toBe(false);
        }
    });

    function lockedWork(lock: 'full' | 'content') {
        const work = workWithImages();
        const tree = work.frames.card!.layerTree;
        const box = tree.nodes.box!;
        if (box.kind !== 'element') throw new Error('Expected a box');
        box.attributes['data-design-lock'] = lock;
        box.children = ['hero', 'caption'];
        tree.roots = tree.roots.filter(id => !box.children.includes(id));
        return work;
    }

    it.each([
        { op: 'set_text', nodeId: 'caption', text: 'Changed' },
        { op: 'set_asset', nodeId: 'hero', assetId: 'replacement' },
        { op: 'clear_asset', nodeId: 'hero' },
        { op: 'set_attributes', nodeId: 'hero', attributes: { alt: 'Updated alt' } },
        { op: 'set_styles', nodeId: 'box', styles: { width: '10px' } },
        { op: 'move', nodeId: 'box', parentId: null, index: 0 },
        { op: 'delete', nodeId: 'box' },
        { op: 'replace_html', nodeId: 'box', html: '<div>Replacement</div>' },
    ])('refuses $op on a fully locked subtree', edit => {
        expect(() => editDesignWorkLayers(lockedWork('full'), 'card', [DesignLayerEditV1Schema.parse(edit)], 2))
            .toThrow(expect.objectContaining({ code: 'design_layer_locked' }));
    });

    it('reads a style written the script way as the CSS property, when it changes one and when it removes one', () => {
        const work = workWithImages();
        const styles = (names: Record<string, string | null>, from = work) => editDesignWorkLayers(from, 'card',
            [{ op: 'set_styles', nodeId: 'box', styles: names }], 2).work;
        const larger = styles({ fontSize: '20px', maxWidth: '10rem', '--param-myGap': '4px' });
        expect(larger.frames.card!.layerTree.nodes.box).toMatchObject({ styles: { 'font-size': '20px', 'max-width': '10rem', '--param-myGap': '4px' } });
        expect(styles({ fontSize: null }, larger).frames.card!.layerTree.nodes.box).not.toHaveProperty(['styles', 'font-size']);
    });

    it('allows content changes and blocks changes to layout, metadata and structure', () => {
        const work = lockedWork('content');
        const result = editDesignWorkLayers(work, 'card', [
            { op: 'set_text', nodeId: 'caption', text: 'Changed' },
            { op: 'set_asset', nodeId: 'hero', assetId: 'replacement' },
            { op: 'set_attributes', nodeId: 'hero', attributes: { alt: 'Changed' } },
        ], 2);
        expect(result.work.frames.card!.layerTree.nodes).toMatchObject({
            caption: { text: 'Changed' }, hero: { assetId: 'replacement', attributes: { alt: 'Changed' } },
        });
        for (const edit of [
            { op: 'set_styles', nodeId: 'hero', styles: { width: '10px' } },
            { op: 'set_attributes', nodeId: 'box', attributes: { 'data-design-lock': null } },
            { op: 'move', nodeId: 'placeholder', parentId: 'box' },
            { op: 'delete', nodeId: 'hero' },
            { op: 'replace_html', nodeId: 'box', html: '<div>Replacement</div>' },
        ]) {
            expect(() => editDesignWorkLayers(work, 'card', [DesignLayerEditV1Schema.parse(edit)], 2))
                .toThrow(expect.objectContaining({ code: 'design_layer_locked' }));
        }
    });

    it('keeps the order of locked layers when a whole frame is replaced, while unlocked layers may move and join', () => {
        const before = lockedWork('full').frames.card!.layerTree;
        const layer = before.nodes.placeholder!;
        if (layer.kind !== 'element') throw new Error('Expected an element');
        const tree = (roots: string[]) => ({ roots, nodes: { ...before.nodes, added: layer,
            second: { ...layer, attributes: { 'data-design-lock': 'content' } } } });
        const original = tree(['box', 'placeholder', 'second']);
        expect(() => assertDesignFrameReplacementPreservesLocks(original, tree(['second', 'placeholder', 'box'])))
            .toThrow(expect.objectContaining({ code: 'design_layer_locked' }));
        expect(() => assertDesignFrameReplacementPreservesLocks(original, tree(['added', 'box', 'second', 'placeholder']))).not.toThrow();
    });

    it('protects a locked descendant when removing its parent and supports an explicit override', () => {
        const work = lockedWork('full');
        const tree = work.frames.card!.layerTree;
        tree.nodes.wrapper = { kind: 'element', namespace: 'html', tag: 'section', attributes: {}, styles: {}, children: ['box'] };
        tree.roots = tree.roots.map(id => id === 'box' ? 'wrapper' : id);
        const edits = [{ op: 'delete', nodeId: 'wrapper' }] as const;
        expect(() => editDesignWorkLayers(work, 'card', edits, 2))
            .toThrow(expect.objectContaining({ code: 'design_layer_locked' }));
        const edited = editDesignWorkLayers(work, 'card', edits, 2, { allowLocked: true });
        expect(edited.work.frames.card!.layerTree.nodes.box).toBeUndefined();
    });
});

describe('fields somebody else saved under another name', () => {
    const text = (key: string, label: string) => ({ key, kind: 'text', label, required: false, defaultValue: '' });
    const colour = (key: string, label: string) => ({ key, kind: 'color', label, required: false, token: `--param-${key}`, defaultValue: '#ff0000' });
    const work = (parameters: unknown[], caption?: string) => {
        const source = structuredClone(workWithImages()) as ReturnType<typeof workWithImages>;
        const box = source.frames.card!.layerTree.nodes.box!;
        if (caption && box.kind === 'element') box.attributes['data-design-param'] = caption;
        return DesignWorkV1Schema.parse({ ...source, parameters });
    };

    it.each([
        ['a text whose layer has the new field', work([text('title', 'Title')], 'title'), work([text('launch', 'Launch')], 'launch'), [['title', 'launch']]],
        ['a colour, which no layer names, by its label', work([colour('ink', 'Ink')]), work([colour('accent', 'Ink')]), [['ink', 'accent']]],
        ['a field replaced by one of another kind', work([text('title', 'Title')], 'title'), work([colour('title2', 'Title')], 'title2'), []],
        ['a field removed beside an unrelated new one', work([text('title', 'Title')], 'title'), work([text('strapline', 'Strapline')]), []],
        ['a layer moved to a field that was there before', work([text('title', 'Title'), text('caption', 'Caption')], 'title'), work([text('caption', 'Caption')], 'caption'), []],
    ] as const)('follows or leaves %s', (_name, previous, next, expected) => {
        expect(observeDesignParameterRenames(previous, next).map(edit => edit.op === 'rename_parameter' ? [edit.from, edit.to] : edit)).toEqual(expected);
    });
});
