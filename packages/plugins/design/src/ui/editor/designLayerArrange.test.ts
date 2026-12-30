import { describe, expect, it } from 'vitest';

import { serializeDesignMarkup } from '../../artifacts/designCode.js';
import {
  DesignLayerTreeV1Schema,
  importDesignHtml,
} from '../../artifacts/designMarkup.js';
import {
  editDesignWorkLayers,
  type DesignLayerEditV1,
  type DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { createPricingWork, layerIdByName } from '../../testkit/pricingWork.js';
import {
  designArrangeEdits,
  designHiddenEdits,
  designLayerOrderEdits,
  designLockEdits,
  designNudgeEdits,
  designShapeLayer,
  groupDesignLayers,
  ungroupDesignLayers,
  type DesignMeasuredLayer,
} from './designLayerCommands.js';

const frameId = 'welcome';
/** A frame of three absolutely placed step chips and an in-flow pair inside a vertical stack. */
function stepsWork(): DesignWorkV1 {
  const work = createPricingWork();
  const layerTree =
    importDesignHtml(`<div data-name="Steps" style="position: relative; width: 600px; height: 400px">
    <span data-name="Step 1" style="position: absolute; left: 20px; top: 100px">Open a pull request</span>
    <span data-name="Step 2" style="position: absolute; left: 140px; top: 190px">Get a live preview</span>
    <span data-name="Step 3" style="position: absolute; left: 60px; top: 300px">Merge with confidence</span>
  </div><div data-name="Stack" style="display: flex; flex-direction: column; gap: 12px"><p data-name="One">One</p><p data-name="Two">Two</p></div>`);
  return editDesignWorkLayers(
    work,
    frameId,
    [{ op: 'insert_layers', parentId: null, layerTree }],
    2,
  ).work;
}
const id = (work: DesignWorkV1, name: string) =>
  layerIdByName(work, frameId, name);
const styles = (work: DesignWorkV1, name: string) => {
  const layer = work.frames[frameId]!.layerTree.nodes[id(work, name)]!;
  if (layer.kind !== 'element') throw new Error('element');
  return layer.styles;
};
/** What the canvas measures for each chip: its drawn box in design pixels and its position styles. */
function measured(work: DesignWorkV1): DesignMeasuredLayer[] {
  const boxes = [
    { x: 20, y: 100, width: 160, height: 32 },
    { x: 140, y: 190, width: 150, height: 32 },
    { x: 60, y: 300, width: 190, height: 32 },
  ];
  return ['Step 1', 'Step 2', 'Step 3'].map((name, index) => ({
    layerId: id(work, name),
    box: boxes[index]!,
    styles: styles(work, name),
  }));
}
/** One batch through the canvas edit owner, then its inverse: one Undo restores the frame exactly. */
function roundTrip(work: DesignWorkV1, operations: DesignLayerEditV1[]) {
  const applied = editDesignWorkLayers(work, frameId, operations, 3);
  const undone = editDesignWorkLayers(
    applied.work,
    frameId,
    applied.inverse,
    4,
  );
  expect(undone.work.frames[frameId]!.layerTree).toEqual(
    work.frames[frameId]!.layerTree,
  );
  return applied.work;
}

describe('Align & Distribute', () => {
  it('aligns a multi-selection in one layers/edit batch whose inverse is one Undo', () => {
    const work = stepsWork();
    const operations = designArrangeEdits(measured(work), 'left');
    expect(operations).toHaveLength(2);
    expect(operations.every((operation) => operation.op === 'set_styles')).toBe(
      true,
    );
    const next = roundTrip(work, operations);
    expect(
      ['Step 1', 'Step 2', 'Step 3'].map((name) => styles(next, name).left),
    ).toEqual(['20px', '20px', '20px']);
  });

  it('distributes vertically with equal gaps, keeping the first and last in place', () => {
    const work = stepsWork();
    const next = roundTrip(
      work,
      designArrangeEdits(measured(work), 'vertical'),
    );
    expect(
      ['Step 1', 'Step 2', 'Step 3'].map((name) => styles(next, name).top),
    ).toEqual(['100px', '200px', '300px']);
  });
});

describe('keyboard layer commands', () => {
  it('nudges by a pixel, or by ten with Shift, as one batch', () => {
    const work = stepsWork();
    const next = roundTrip(
      work,
      designNudgeEdits(measured(work).slice(0, 2), 10, 0),
    );
    expect(styles(next, 'Step 1').left).toBe('30px');
    expect(styles(next, 'Step 2').left).toBe('150px');
    expect(
      designNudgeEdits(
        [
          {
            layerId: 'x',
            box: { x: 0, y: 0, width: 1, height: 1 },
            styles: {},
          },
        ],
        0,
        -1,
      ),
    ).toEqual([
      { op: 'set_styles', nodeId: 'x', styles: { translate: '0px -1px' } },
    ]);
  });

  it('groups absolutely placed siblings into one group at their bounds without moving them, and ungroups back', () => {
    const work = stepsWork();
    const grouped = groupDesignLayers(
      work.frames[frameId]!.layerTree,
      measured(work).map((layer) => layer.layerId),
      measured(work),
      () => 'group',
    );
    expect(grouped?.groupId).toBe('group');
    const next = roundTrip(work, grouped!.operations);
    const tree = next.frames[frameId]!.layerTree;
    expect(tree.nodes.group).toMatchObject({
      tag: 'div',
      attributes: { 'data-name': 'Group' },
      styles: {
        position: 'absolute',
        left: '20px',
        top: '100px',
        width: '270px',
        height: '232px',
      },
    });
    expect(
      tree.nodes.group?.kind === 'element' && tree.nodes.group.children,
    ).toEqual(['Step 1', 'Step 2', 'Step 3'].map((name) => id(work, name)));
    expect(
      ['Step 1', 'Step 2', 'Step 3'].map((name) => [
        styles(next, name).left,
        styles(next, name).top,
      ]),
    ).toEqual([
      ['0px', '0px'],
      ['120px', '90px'],
      ['40px', '200px'],
    ]);
    const ungrouped = ungroupDesignLayers(tree, 'group', (layerId) => {
      const layer = tree.nodes[layerId]!;
      // The three boxes all move 20px left and 100px up when lifted to the parent.
      return layer.kind === 'element' ? { layerId, styles: layer.styles, dx: 20, dy: 100 } : undefined;
    });
    const restored = editDesignWorkLayers(next, frameId, ungrouped!, 4).work;
    expect(
      ['Step 1', 'Step 2', 'Step 3'].map((name) => [
        styles(restored, name).left,
        styles(restored, name).top,
      ]),
    ).toEqual([
      ['20px', '100px'],
      ['140px', '190px'],
      ['60px', '300px'],
    ]);
    expect(restored.frames[frameId]!.layerTree.nodes.group).toBeUndefined();
  });

  it('groups in-flow siblings in a group that keeps their parent layout, and refuses layers of different parents', () => {
    const work = stepsWork();
    const tree = work.frames[frameId]!.layerTree;
    const grouped = groupDesignLayers(
      tree,
      [id(work, 'Two'), id(work, 'One')],
      undefined,
      () => 'pair',
    );
    const next = roundTrip(work, grouped!.operations);
    expect(next.frames[frameId]!.layerTree.nodes.pair).toMatchObject({
      styles: { display: 'flex', 'flex-direction': 'column', gap: '12px' },
      children: [id(work, 'One'), id(work, 'Two')],
    });
    expect(
      groupDesignLayers(tree, [id(work, 'One'), id(work, 'Step 1')]),
    ).toBeUndefined();
  });

  it('sends backward and brings forward one step among siblings', () => {
    const work = stepsWork();
    const tree = work.frames[frameId]!.layerTree;
    const forward = roundTrip(
      work,
      designLayerOrderEdits(tree, [id(work, 'Step 1')], 1),
    );
    // Whitespace between the chips is not a layer step: order moves past it to the next drawn sibling.
    const layersIn = (next: DesignWorkV1) => {
      const { nodes } = next.frames[frameId]!.layerTree;
      const steps = nodes[id(work, 'Steps')]!;
      return steps.kind === 'element' ? steps.children.filter(child => nodes[child]?.kind === 'element') : [];
    };
    expect(layersIn(forward)).toEqual(
      ['Step 2', 'Step 1', 'Step 3'].map((name) => id(work, name)),
    );
    expect(designLayerOrderEdits(tree, [id(work, 'Step 1')], -1)).toEqual([]);
    const both = roundTrip(
      work,
      designLayerOrderEdits(tree, [id(work, 'Step 2'), id(work, 'Step 3')], -1),
    );
    expect(layersIn(both)).toEqual(
      ['Step 2', 'Step 3', 'Step 1'].map((name) => id(work, name)),
    );
  });

  it('locks and hides the selection in one batch, and shows it again when every layer is hidden', () => {
    const work = stepsWork();
    const tree = work.frames[frameId]!.layerTree;
    const ids = [id(work, 'Step 1'), id(work, 'Step 2')];
    const locked = editDesignWorkLayers(work, frameId, designLockEdits(ids, 'full'), 3);
    expect(locked.work.frames[frameId]!.layerTree.nodes[ids[0]!]).toMatchObject({
      attributes: { 'data-design-lock': 'full' },
    });
    // The lock owner refuses its own Undo until the person confirms the unlock (`allowLocked`).
    expect(() => editDesignWorkLayers(locked.work, frameId, locked.inverse, 4)).toThrow(/locked/u);
    expect(editDesignWorkLayers(locked.work, frameId, locked.inverse, 4, { allowLocked: true }).work.frames[frameId]!.layerTree)
      .toEqual(tree);
    const hidden = roundTrip(work, designHiddenEdits(work.frames[frameId]!, ids, (_id, layer) => layer.styles));
    expect(styles(hidden, 'Step 2').visibility).toBe('hidden');
    expect(designHiddenEdits(hidden.frames[frameId]!, ids, (_id, layer) => layer.styles)).toEqual(
      ids.map((nodeId) => ({
        op: 'set_styles',
        nodeId,
        styles: { visibility: null },
      })),
    );
  });
});

describe('SVG primitives', () => {
  it.each(['line', 'arrow', 'star', 'badge'] as const)(
    'inserts a %s as an editable SVG vector the markup sanitizer keeps',
    (kind) => {
      const { layerId, layerTree } = designShapeLayer(kind, { x: 40, y: 60 });
      expect(DesignLayerTreeV1Schema.parse(layerTree)).toEqual(layerTree);
      const root = layerTree.nodes[layerId]!;
      expect(root).toMatchObject({
        namespace: 'svg',
        tag: 'svg',
        styles: { position: 'absolute', left: '40px', top: '60px' },
      });
      // The served markup survives the strict import a paste or imported file goes through, path data included.
      const reimported = importDesignHtml(serializeDesignMarkup(layerTree), {
        rejectUnsafe: true,
      });
      const path = Object.values(reimported.nodes).find(
        (node) => node.kind === 'element' && node.tag === 'path',
      );
      expect(path?.kind === 'element' && path.attributes.d).toBeTruthy();
      const work = stepsWork();
      roundTrip(work, [{ op: 'insert_layers', parentId: null, layerTree }]);
    },
  );
});
