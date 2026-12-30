import { expect, it } from 'vitest';
import { DesignWorkV1Schema, editDesignWorkLayers, type DesignLayerEditV1 } from '../../artifacts/designWorkV1.js';
import { designHistoryOverlaps } from './designLayerHistory.js';

const box = { kind: 'element', namespace: 'html', tag: 'div', children: [], attributes: {}, styles: { color: 'red' } };
const work = DesignWorkV1Schema.parse({
    v: 1, kind: 'design_work.v1', roots: ['card'],
    nodes: { card: { kind: 'frame', title: 'Card', children: [] } },
    frames: { card: { frameId: 'card', frameRevision: 1, stylesheet: '', styles: {},
        layerTree: { roots: ['mine', 'theirs'], nodes: { mine: box, theirs: box } } } },
    viewports: [], themeModes: [], assets: [],
});

const styles = (nodeId: string, color: string): DesignLayerEditV1 => ({ op: 'set_styles', nodeId, styles: { color } });
it.each<[string, DesignLayerEditV1, DesignLayerEditV1, boolean]>([
    ['a style, when another layer changes', styles('mine', 'blue'), styles('theirs', 'green'), false],
    ['a style, when the same layer changes', styles('mine', 'blue'), styles('mine', 'green'), true],
    ['a style, when the layer is deleted', styles('mine', 'blue'), { op: 'delete', nodeId: 'mine' }, true],
    ['an attribute, when another layer changes', { op: 'set_attributes', nodeId: 'mine', attributes: { title: 'Mine' } }, styles('theirs', 'green'), false],
    ['a move, when another layer changes', { op: 'move', nodeId: 'mine', parentId: null, index: 1 }, styles('theirs', 'green'), true],
])('decides whether Undo survives for %s', (_name, own, colleague, lost) => {
    const edited = editDesignWorkLayers(work, 'card', [own], 2);
    const saved = editDesignWorkLayers(edited.work, 'card', [colleague], 3).work;
    const entry = { frameId: 'card', inverse: edited.inverse };
    expect(designHistoryOverlaps(entry, edited.work, saved)).toBe(lost);
    expect(designHistoryOverlaps({ ...entry, agentFrameRevision: 2 }, edited.work, saved)).toBe(true);
});
