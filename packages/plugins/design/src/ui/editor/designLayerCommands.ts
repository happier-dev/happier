import {
  collectDesignLayerCopy,
  collectDesignLayerSubtree,
  designLayerLocation,
  designLayerLockFor,
  designLayerLocks,
  remapDesignLayerCopy,
  type DesignFrameV1,
  type DesignLayerEditV1,
  type DesignLayerTreeV1,
  type DesignLayerV1,
} from '../../artifacts/designWorkV1.js';
import { inlineDesignCascade } from '../../artifacts/designCode.js';
import type { DesignStylesOf } from './designWorkProjection.js';
import { DESIGN_MASK_BOX_ATTRIBUTE } from '../../artifacts/designMaskProjection.js';
import { designLayerCanContainChildren, DesignLayerTreeV1Schema, importDesignHtml } from '../../artifacts/designMarkup.js';
import {
  designArrangeDeltas,
  designPositionPatch,
  designSelectionBounds,
  type DesignAlignment,
  type DesignBox,
  type DesignParentAxes,
  type DesignDistribution,
} from '../../render/designGestureGeometry.js';
import { designMaskGradientCss, designMaskGradientStyles } from '../../render/designGradients.js';
import { say } from '../designText.js';

/** Where an image goes: into `parentId` (the frame root when absent), or in place of image layer `replace` (`set_asset`).
 * `at` is the point of the frame it was dropped on, in design pixels. */
export type DesignLayerInsertTarget = Readonly<{ frameId: string; parentId?: string | null; replace?: string; at?: Readonly<{ x: number; y: number }> }>;
export type DesignLayerMove = Readonly<{
  frameId: string;
  nodeId: string;
  targetId: string;
  placement: 'before' | 'after' | 'inside';
}>;

export const DESIGN_LAYER_CLIPBOARD_TYPE = 'application/x-happier-design-layers';

export function selectedDesignSubtrees(tree: DesignLayerTreeV1, selected: readonly string[]): DesignLayerTreeV1 {
  const wanted = new Set(selected);
  const roots: string[] = [];
  const nodes: DesignLayerTreeV1['nodes'] = {};
  const pending = [...tree.roots].reverse();
  while (pending.length) {
    const id = pending.pop()!;
    const node = tree.nodes[id]!;
    if (wanted.has(id)) {
      roots.push(id);
      Object.assign(nodes, collectDesignLayerSubtree(tree, id).nodes);
    } else if (node.kind === 'element') {
      for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!);
    }
  }
  return { roots, nodes };
}

const DUPLICATE_OFFSET_PX = 16;
/** The copy of a freely placed layer goes a little right and down, so it can be seen; in a flow it simply follows. */
function offsetPlacedCopy(layer: DesignLayerV1 | undefined) {
  if (layer?.kind !== 'element' || !/^(?:absolute|fixed)$/u.test(layer.styles.position ?? '')) return;
  for (const side of ['left', 'top']) {
    const value = layer.styles[side] ?? '';
    if (/^-?[\d.]+(?:px)?$/u.test(value)) layer.styles[side] = `${Number.parseFloat(value) + DUPLICATE_OFFSET_PX}px`;
  }
}

export function duplicateDesignLayers(tree: DesignLayerTreeV1, selected: readonly string[]) {
  const operations: DesignLayerEditV1[] = [];
  const ids: string[] = [];
  // Insert back to front so each index still addresses its original sibling list.
  const selection = selectedDesignSubtrees(tree, selected);
  for (const id of selection.roots.reverse()) {
    const at = designLayerLocation(tree, id)!;
    const copy = remapDesignLayerCopy(collectDesignLayerCopy(tree, id), () => crypto.randomUUID());
    const rootId = copy.layerTree.roots.at(-1)!;
    offsetPlacedCopy(copy.layerTree.nodes[rootId]);
    operations.push({ op: 'insert_layers', parentId: at.parentId, index: at.index + 1, ...copy });
    ids.unshift(rootId);
  }
  return { operations, ids };
}

export function moveDesignLayer(tree: DesignLayerTreeV1, move: DesignLayerMove): Extract<DesignLayerEditV1, { op: 'move' }> | undefined {
  const { nodeId, targetId, placement } = move;
  if (nodeId === targetId) return;
  if (placement === 'inside') {
    if (!designLayerCanContainChildren(tree.nodes[targetId])) return;
    return { op: 'move', nodeId, parentId: targetId };
  }
  const from = designLayerLocation(tree, nodeId);
  const to = designLayerLocation(tree, targetId);
  if (!from || !to) return;
  const index = to.index + Number(placement === 'after') - Number(from.parentId === to.parentId && from.index < to.index);
  if (from.parentId === to.parentId && from.index === index) return;
  return { op: 'move', nodeId, parentId: to.parentId, index };
}

/** The sibling a layer swaps places with when it moves one step up (-1) or down (1) its parent's list. */
export function designLayerNeighbour(tree: DesignLayerTreeV1, nodeId: string, direction: -1 | 1): string | undefined {
  const at = designLayerLocation(tree, nodeId);
  if (!at) return;
  const parent = at.parentId ? tree.nodes[at.parentId] : undefined;
  const siblings = at.parentId ? (parent?.kind === 'element' ? parent.children : []) : tree.roots;
  return siblings[at.index + direction];
}

export type DesignMaskMode = 'alpha' | 'luminance';
export type DesignLayerMask = Readonly<{ maskLayerId: string; targetId: string; mode: DesignMaskMode }>;

const MASK_PREFIX = 'mask-';
const maskReference = (id: string) => `url(#${id})`;

/** The next drawn sibling is the mask target. Definitions and formatting whitespace do not draw. */
function maskableSibling(tree: DesignLayerTreeV1, layerId: string) {
  const layer = tree.nodes[layerId];
  const at = designLayerLocation(tree, layerId);
  if (!at || !isMaskPaintLayer(layer) || resolveDesignLayerMask(tree, layerId)) return;
  const parent = at.parentId ? tree.nodes[at.parentId] : undefined;
  const insideSvg = parent?.kind === 'element' && parent.namespace === 'svg';
  const siblings = parent?.kind === 'element' ? parent.children : tree.roots;
  let targetId: string | undefined;
  for (let i = at.index + 1; i < siblings.length; i++) {
    const candidate = siblings[i]!;
    if (isMaskPaintLayer(tree.nodes[candidate])) {
      targetId = candidate;
      break;
    }
  }
  const target = targetId ? tree.nodes[targetId] : undefined;
  if (!targetId || target?.kind !== 'element' || (insideSvg && (layer.namespace !== 'svg' || target.namespace !== 'svg'))) return;
  if (target.attributes.mask || target.styles.mask || target.styles['mask-image'] || target.styles['-webkit-mask-image']) return;
  return { ...at, insideSvg, targetId };
}

function isMaskPaintLayer(layer: DesignLayerV1 | undefined): layer is Extract<DesignLayerV1, { kind: 'element' }> {
  return layer?.kind === 'element'
    && !/^(?:defs|filter|mask|clipPath|linearGradient|radialGradient|stop|fe\w+)$/u.test(layer.tag)
    && !(layer.tag === 'svg' && layer.attributes.width === '0' && layer.attributes.height === '0');
}

function resolveDesignLayerMask(tree: DesignLayerTreeV1, layerId: string) {
  const maskLayerId = designLayerLocation(tree, layerId)?.parentId;
  const mask = maskLayerId ? tree.nodes[maskLayerId] : undefined;
  if (!maskLayerId || mask?.kind !== 'element' || mask.tag !== 'mask' || !mask.attributes.id?.startsWith(MASK_PREFIX)) return;
  const defsId = designLayerLocation(tree, maskLayerId)?.parentId;
  const defs = defsId ? tree.nodes[defsId] : undefined;
  if (!defsId || defs?.kind !== 'element' || defs.tag !== 'defs') return;
  const maybeHolderId = designLayerLocation(tree, defsId)?.parentId;
  const holder = maybeHolderId ? tree.nodes[maybeHolderId] : undefined;
  const holderId = maybeHolderId && holder?.kind === 'element' && holder.tag === 'svg'
    && holder.attributes.width === '0' && holder.attributes.height === '0' ? maybeHolderId : defsId;
  const place = designLayerLocation(tree, holderId);
  if (!place) return;
  const parent = place.parentId ? tree.nodes[place.parentId] : undefined;
  const siblings = parent?.kind === 'element' ? parent.children : tree.roots;
  const reference = maskReference(mask.attributes.id);
  const css = holderId !== defsId;
  const targetId = siblings.find(id => {
    const sibling = tree.nodes[id];
    return sibling?.kind === 'element'
      && (css ? designMaskGradientCss(sibling.styles) === reference : sibling.attributes.mask === reference);
  });
  return targetId ? { maskLayerId, targetId, mode: mask.styles['mask-type'] === 'luminance' ? 'luminance' as const : 'alpha' as const,
    holderId, place, css } : undefined;
}

export function designLayerMask(tree: DesignLayerTreeV1, layerId: string): DesignLayerMask | undefined {
  const mask = resolveDesignLayerMask(tree, layerId);
  return mask && { maskLayerId: mask.maskLayerId, targetId: mask.targetId, mode: mask.mode };
}

const authoredPixels = (value: string | undefined) => value && /^-?(?:\d+\.?\d*|\.\d+)(?:px)?$/u.test(value) ? parseFloat(value) : undefined;

/** Where a mask's paint sits over its target (`x y width height`), measured on the canvas or read from its styles. */
function maskSourceBox(tree: DesignLayerTreeV1, layerId: string, targetId: string,
  measure?: (ids: readonly string[]) => readonly DesignMeasuredLayer[]): string | undefined {
  const source = tree.nodes[layerId];
  if (source?.kind !== 'element') return;
  const measured = measure?.([layerId, targetId]);
  const box = measured?.find(item => item.layerId === layerId);
  const target = measured?.find(item => item.layerId === targetId);
  const width = box?.box.width || authoredPixels(source.styles.width ?? source.attributes.width);
  const height = box?.box.height || authoredPixels(source.styles.height ?? source.attributes.height);
  if (!width || !height) return;
  const position = box?.styles.position ?? source.styles.position;
  const positioned = position === 'absolute' || position === 'fixed';
  const dx = positioned && box && target ? box.box.x - target.box.x : 0;
  const dy = positioned && box && target ? box.box.y - target.box.y : 0;
  return [dx, dy, width, height].map(value => Number(value.toFixed(3))).join(' ');
}

/** The layers that can be this mask: the one it is now, then its target's siblings. */
export function designMaskSourceIds(tree: DesignLayerTreeV1, layerId: string): readonly string[] {
  const mask = resolveDesignLayerMask(tree, layerId);
  if (!mask) return [];
  const parent = mask.place.parentId ? tree.nodes[mask.place.parentId] : undefined;
  const siblings = parent?.kind === 'element' ? parent.children : tree.roots;
  return [layerId, ...siblings.filter(id => {
    const sibling = tree.nodes[id];
    return id !== mask.targetId && isMaskPaintLayer(sibling) && (mask.css || sibling.namespace === 'svg');
  })];
}

/** Mask with another layer: the old one becomes a layer again, in one layers/edit batch. */
export function replaceDesignMaskSource(tree: DesignLayerTreeV1, layerId: string, sourceId: string,
  measure?: (ids: readonly string[]) => readonly DesignMeasuredLayer[]): DesignLayerEditV1[] | undefined {
  const mask = resolveDesignLayerMask(tree, layerId);
  if (!mask || sourceId === layerId || !designMaskSourceIds(tree, layerId).includes(sourceId)) return;
  const box = mask.css ? maskSourceBox(tree, sourceId, mask.targetId, measure) : undefined;
  if (mask.css && !box) return;
  return [
    { op: 'move', nodeId: layerId, parentId: mask.place.parentId, index: mask.place.index },
    { op: 'move', nodeId: sourceId, parentId: mask.maskLayerId, index: 0 },
    ...(box ? [{ op: 'set_attributes' as const, nodeId: mask.maskLayerId, attributes: { [DESIGN_MASK_BOX_ATTRIBUTE]: box } }] : []),
  ];
}

/** Use as mask and Release mask are each a single layers/edit batch. */
export function useDesignLayerAsMask(tree: DesignLayerTreeV1, layerId: string, mode: DesignMaskMode | undefined,
  newId: () => string = () => crypto.randomUUID(), measure?: (ids: readonly string[]) => readonly DesignMeasuredLayer[]): DesignLayerEditV1[] | undefined {
  const place = maskableSibling(tree, layerId);
  const source = tree.nodes[layerId];
  if (!place || source?.kind !== 'element') return;
  const maskMode = mode ?? (source.tag === 'img' || source.tag === 'image' ? 'luminance' : 'alpha');
  const maskLayerId = newId();
  const defsId = `${maskLayerId}-defs`;
  const holderId = place.insideSvg ? defsId : `${maskLayerId}-svg`;
  const id = MASK_PREFIX + maskLayerId.replace(/[^\w-]/gu, '_');
  const attributes: Record<string, string> = { id, 'data-name': 'Mask' };
  const nodes: DesignLayerTreeV1['nodes'] = {
    [defsId]: { kind: 'element', namespace: 'svg', tag: 'defs', attributes: {}, styles: {}, children: [maskLayerId] },
    [maskLayerId]: { kind: 'element', namespace: 'svg', tag: 'mask', attributes, styles: { 'mask-type': maskMode }, children: [] },
  };
  if (!place.insideSvg) {
    const box = maskSourceBox(tree, layerId, place.targetId, measure);
    if (!box) return;
    attributes[DESIGN_MASK_BOX_ATTRIBUTE] = box;
    nodes[holderId] = { kind: 'element', namespace: 'svg', tag: 'svg',
      attributes: { width: '0', height: '0', 'aria-hidden': 'true', 'data-name': 'Mask' },
      styles: { position: 'absolute', width: '0', height: '0', overflow: 'hidden' }, children: [defsId] };
  }
  return [
    { op: 'insert_layers', parentId: place.parentId, index: place.index, layerTree: { roots: [holderId], nodes } },
    { op: 'move', nodeId: layerId, parentId: maskLayerId, index: 0 },
    place.insideSvg
      ? { op: 'set_attributes', nodeId: place.targetId, attributes: { mask: maskReference(id) } }
      : { op: 'set_styles', nodeId: place.targetId, styles: designMaskGradientStyles(maskReference(id)) },
  ];
}

export function releaseDesignLayerMask(tree: DesignLayerTreeV1, layerId: string): DesignLayerEditV1[] | undefined {
  const mask = resolveDesignLayerMask(tree, layerId);
  if (!mask) return;
  return [
    { op: 'move', nodeId: layerId, parentId: mask.place.parentId, index: mask.place.index },
    { op: 'delete', nodeId: mask.holderId },
    mask.css
      ? { op: 'set_styles', nodeId: mask.targetId, styles: designMaskGradientStyles(null) }
      : { op: 'set_attributes', nodeId: mask.targetId, attributes: { mask: null } },
  ];
}

export function setDesignMaskMode(tree: DesignLayerTreeV1, layerId: string, mode: DesignMaskMode): DesignLayerEditV1[] | undefined {
  const mask = resolveDesignLayerMask(tree, layerId);
  return mask && mask.mode !== mode ? [{ op: 'set_styles', nodeId: mask.maskLayerId, styles: { 'mask-type': mode } }] : undefined;
}

export function canUseDesignLayerAsMask(tree: DesignLayerTreeV1, layerId: string): boolean {
  return maskableSibling(tree, layerId) !== undefined;
}

export type DesignVectorKind = 'line' | 'arrow' | 'star' | 'badge';
export type DesignShapeKind = 'rectangle' | 'ellipse' | 'button' | 'stack' | DesignVectorKind;
/** SVG primitives: one `<svg>` sized 1:1 with its viewBox around one path, so Stroke and Fill edit plain CSS on it. */
const VECTORS: Readonly<Record<DesignVectorKind, Readonly<{ name: string; width: number; height: number; d: string; closed: boolean }>>> = {
  line: { name: say('plugins.design.ui.line', 'Line'), width: 200, height: 120, d: 'M8 112L192 8', closed: false },
  arrow: { name: say('plugins.design.ui.arrow', 'Arrow'), width: 200, height: 120, d: 'M8 112L192 8M156 8L192 8L174 39', closed: false },
  star: {
    name: say('plugins.design.ui.star', 'Star'), width: 120, height: 120, closed: true,
    d: 'M60 4L74.1 40.6L113.3 42.7L82.8 67.4L92.9 105.3L60 84L27.1 105.3L37.2 67.4L6.7 42.7L45.9 40.6Z',
  },
  badge: {
    name: say('plugins.design.ui.badge', 'Badge'), width: 160, height: 156, closed: true,
    d: 'M80 3L100 19L126 15L134 40L157 53L148 78L157 103L134 116L126 141L100 137L80 153L60 137L34 141L26 116L3 103L12 78L3 53L26 40L34 15L60 19Z',
  },
};
const isVector = (kind: DesignShapeKind): kind is DesignVectorKind => Object.hasOwn(VECTORS, kind);
const SHAPES: Readonly<Record<Exclude<DesignShapeKind, DesignVectorKind>, Readonly<{ name: string; tag: string; label?: string; styles: Readonly<Record<string, string>> }>>> = {
  rectangle: { name: say('plugins.design.ui.rectangle', 'Rectangle'), tag: 'div', styles: { width: '160px', height: '100px', 'border-radius': '12px', background: '#D9D9DE' } },
  ellipse: { name: say('plugins.design.ui.ellipse', 'Ellipse'), tag: 'div', styles: { width: '96px', height: '96px', 'border-radius': '9999px', background: '#D9D9DE' } },
  button: {
    name: say('plugins.design.ui.button', 'Button'), tag: 'button', label: say('plugins.design.ui.button', 'Button'),
    styles: {
      display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center', gap: '8px', height: '40px', padding: '0 16px',
      border: '0', 'border-radius': '10px', background: '#1C1C1E', color: '#FFFFFF', 'font-size': '15px', 'line-height': '20px',
      'font-weight': '600', 'white-space': 'nowrap',
    },
  },
  stack: {
    name: say('plugins.design.ui.stackLayer', 'Stack'), tag: 'div',
    styles: { display: 'flex', 'flex-direction': 'column', gap: '12px', padding: '16px', width: '240px', 'min-height': '96px',
      'border-radius': '12px', background: 'rgba(120, 120, 128, 0.12)' },
  },
};

/**
 * A new shape layer from the Insert menu. `at` places it absolutely in its frame (a frame-root insert, beside Text);
 * inside a container it stays in the container's flow.
 */
export function designShapeLayer(kind: DesignShapeKind, at?: Readonly<{ x: number; y: number }>): { layerId: string; layerTree: DesignLayerTreeV1 } {
  const layerId = crypto.randomUUID();
  const position: Record<string, string> = at ? { position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px` } : {};
  if (isVector(kind)) {
    const vector = VECTORS[kind];
    const pathId = crypto.randomUUID();
    return {
      layerId,
      layerTree: {
        roots: [layerId],
        nodes: {
          [layerId]: {
            kind: 'element', namespace: 'svg', tag: 'svg',
            attributes: { 'data-name': vector.name, viewBox: `0 0 ${vector.width} ${vector.height}` },
            styles: {
              ...position, width: `${vector.width}px`, height: `${vector.height}px`, overflow: 'visible',
              ...(vector.closed ? { fill: '#D9D9DE', stroke: 'none' } : { fill: 'none', stroke: '#1C1C1E', 'stroke-width': '4px' }),
              'stroke-linecap': 'round', 'stroke-linejoin': 'round',
            },
            children: [pathId],
          },
          [pathId]: { kind: 'element', namespace: 'svg', tag: 'path', attributes: { d: vector.d }, styles: {}, children: [] },
        },
      },
    };
  }
  const shape = SHAPES[kind];
  const labelId = shape.label ? crypto.randomUUID() : undefined;
  return {
    layerId,
    layerTree: {
      roots: [layerId],
      nodes: {
        [layerId]: {
          kind: 'element', namespace: 'html', tag: shape.tag, attributes: { 'data-name': shape.name },
          styles: { ...position, ...shape.styles }, children: labelId ? [labelId] : [],
        },
        ...(labelId ? { [labelId]: { kind: 'text', text: shape.label! } } : {}),
      },
    },
  };
}

/** A selected layer as the canvas draws it: its box in design pixels and the position styles a move rewrites. */
export type DesignMeasuredLayer = Readonly<{ layerId: string; box: DesignBox; styles: Readonly<Record<string, string>>; axes?: DesignParentAxes }>;
type Styles = Readonly<Record<string, string>>;

export type DesignLayerDisplacement = Readonly<{
  layerId: string; styles: Styles; dx: number; dy: number; axes?: DesignParentAxes; rotate?: string;
}>;

export function positionEdits(moves: readonly DesignLayerDisplacement[]): DesignLayerEditV1[] {
  return moves.flatMap(({ layerId, styles, dx, dy, axes, rotate }) => {
    const patch = designPositionPatch(styles, dx, dy, axes);
    if (rotate) patch.rotate = rotate;
    return Object.keys(patch).length ? [{ op: 'set_styles' as const, nodeId: layerId, styles: patch }] : [];
  });
}

/** Align & Distribute the selection: each moved layer gets the position patch a drag would write, in one batch. */
export function designArrangeEdits(layers: readonly DesignMeasuredLayer[], arrange: DesignAlignment | DesignDistribution): DesignLayerEditV1[] {
  const deltas = designArrangeDeltas(layers.map(layer => layer.box), arrange);
  return positionEdits(layers.map((layer, index) => ({ ...layer, ...deltas[index]! })));
}

/** Arrow keys move the selection by a design pixel (ten with Shift). */
export function designNudgeEdits(layers: readonly DesignMeasuredLayer[], dx: number, dy: number): DesignLayerEditV1[] {
  return positionEdits(layers.map(layer => ({ ...layer, dx, dy })));
}

const positioned = (styles: Styles) => (styles.position === 'absolute' || styles.position === 'fixed')
  && /^-?\d*\.?\d+px$/u.test(styles.left ?? '') && /^-?\d*\.?\d+px$/u.test(styles.top ?? '');
/** A group of in-flow layers keeps them laid out as their parent did. */
const GROUP_LAYOUT = ['display', 'flex-direction', 'flex-wrap', 'gap', 'row-gap', 'column-gap', 'align-items', 'justify-content',
  'grid-template-columns', 'grid-template-rows'];

/** Both commands reparent the selected subtrees. A lock above or anywhere inside them prevents that move. */
export function designGroupingTarget(tree: DesignLayerTreeV1, selected: readonly string[]) {
  const single = selected.length === 1 ? tree.nodes[selected[0]!] : undefined;
  const subtrees = single ? collectDesignLayerSubtree(tree, selected[0]!) : selectedDesignSubtrees(tree, selected);
  const { roots } = subtrees;
  const at = roots.length ? designLayerLocation(tree, roots[0]!) : undefined;
  if (!at || roots.some(id => designLayerLocation(tree, id)?.parentId !== at.parentId)) return;
  if ((at.parentId && designLayerLockFor(tree, at.parentId)) || designLayerLocks(subtrees).size) return;
  const group = single?.kind === 'element' && single.children.length && (single.tag === 'div' || single.tag === 'g') ? single : undefined;
  return { roots, ...at, group };
}

/**
 * Group: siblings move, in their order, into one new `Group` layer where the first of them stood. Absolutely placed
 * layers get a group at their drawn bounds in the containing block and keep their place on the canvas; in-flow layers
 * get a group that lays them out as their parent did. Layers of different parents do not group.
 */
export function groupDesignLayers(tree: DesignLayerTreeV1, selected: readonly string[], measured?: readonly DesignMeasuredLayer[],
  newId: () => string = () => crypto.randomUUID()): { operations: DesignLayerEditV1[]; groupId: string } | undefined {
  const target = designGroupingTarget(tree, selected);
  if (!target) return;
  const { roots, parentId, index } = target;
  const groupId = newId();
  const parent = parentId ? tree.nodes[parentId] : undefined;
  const byId = new Map(measured?.map(layer => [layer.layerId, layer]));
  const layers = roots.map(id => byId.get(id));
  let styles: Record<string, string> = {};
  let shift: { x: number; y: number } | undefined;
  if (layers.every((layer): layer is DesignMeasuredLayer => layer !== undefined && positioned(layer.styles))) {
    const bounds = designSelectionBounds(layers.map(layer => layer.box));
    shift = bounds;
    styles = { position: 'absolute', left: `${shift.x}px`, top: `${shift.y}px`, width: `${bounds.width}px`, height: `${bounds.height}px` };
  } else if (parent?.kind === 'element') {
    styles = Object.fromEntries(GROUP_LAYOUT.flatMap(property => parent.styles[property] === undefined ? [] : [[property, parent.styles[property]!]]));
  }
  const operations: DesignLayerEditV1[] = [
    { op: 'insert_layers', parentId: parentId ?? null, index, layerTree: { roots: [groupId], nodes: {
      [groupId]: { kind: 'element', namespace: parent?.kind === 'element' && parent.namespace === 'svg' ? 'svg' : 'html',
        tag: parent?.kind === 'element' && parent.namespace === 'svg' ? 'g' : 'div', attributes: { 'data-name': 'Group' }, styles, children: [] },
    } } },
    ...roots.map((nodeId, at): DesignLayerEditV1 => ({ op: 'move', nodeId, parentId: groupId, index: at })),
    ...(shift ? positionEdits(layers.map(layer => ({ layerId: layer!.layerId, styles: layer!.styles, dx: -shift!.x, dy: -shift!.y }))) : []),
  ];
  return { operations, groupId };
}

/** Ungroup: the group's layers return to its place in its parent, keeping their place on the canvas, and it goes. */
export function ungroupDesignLayers(tree: DesignLayerTreeV1, groupId: string,
  measureMove: (layerId: string, parentId: string | null) => DesignLayerDisplacement | undefined): DesignLayerEditV1[] | undefined {
  const at = designGroupingTarget(tree, [groupId]);
  if (!at?.group) return;
  const { group } = at;
  const shifts = group.children.flatMap(id => measureMove(id, at.parentId) ?? []);
  return [
    ...group.children.map((nodeId, index): DesignLayerEditV1 => ({ op: 'move', nodeId, parentId: at.parentId, index: at.index + index })),
    ...positionEdits(shifts),
    { op: 'delete', nodeId: groupId },
  ];
}

const isBlankText = (tree: DesignLayerTreeV1, id: string) => {
  const node = tree.nodes[id];
  return node?.kind === 'text' && !node.text.trim();
};

/** `]` brings the selection one step forward (later among its siblings, drawn above), `[` sends it one step back. */
export function designLayerOrderEdits(tree: DesignLayerTreeV1, selected: readonly string[], direction: -1 | 1): DesignLayerEditV1[] {
  const lists = new Map<string | null, string[]>();
  const listOf = (parentId: string | null) => {
    let list = lists.get(parentId);
    if (!list) {
      const parent = parentId ? tree.nodes[parentId] : undefined;
      list = [...(parentId === null ? tree.roots : parent?.kind === 'element' ? parent.children : [])];
      lists.set(parentId, list);
    }
    return list;
  };
  const roots = selectedDesignSubtrees(tree, selected).roots;
  const rootSet = new Set(roots);
  const operations: DesignLayerEditV1[] = [];
  // The leading layer moves first, so a run of selected siblings moves together.
  for (const nodeId of direction === 1 ? [...roots].reverse() : roots) {
    const parentId = designLayerLocation(tree, nodeId)?.parentId ?? null;
    const list = listOf(parentId);
    const index = list.indexOf(nodeId);
    let next = index + direction;
    // Whitespace between layers is not a step: move past it to the next drawn sibling.
    while (next >= 0 && next < list.length && isBlankText(tree, list[next]!)) next += direction;
    if (next < 0 || next >= list.length || rootSet.has(list[next]!)) continue;
    list.splice(index, 1);
    list.splice(next, 0, nodeId);
    operations.push({ op: 'move', nodeId, parentId, index: next });
  }
  return operations;
}

export type DesignBrandLock = 'full' | 'content';
/** Brand lock: `full` protects text and style, `content` protects position and style; `null` unlocks. */
export function designLockEdits(selected: readonly string[], lock: DesignBrandLock | null): DesignLayerEditV1[] {
  return selected.map(nodeId => ({ op: 'set_attributes', nodeId, attributes: { 'data-design-lock': lock } }));
}

/** Hide the selection, or show it when every selected layer is already hidden. */
export function designHiddenEdits(frame: DesignFrameV1, selected: readonly string[], stylesOf: DesignStylesOf): DesignLayerEditV1[] {
  const tree = frame.layerTree;
  const elements = selected.flatMap(id => {
    const layer = tree.nodes[id];
    return layer?.kind === 'element' ? [[id, layer] as const] : [];
  });
  const show = elements.every(([id, layer]) => stylesOf(id, layer).visibility === 'hidden');
  if (!show) return elements.map(([nodeId]) => ({ op: 'set_styles', nodeId, styles: { visibility: 'hidden' } }));

  // Clearing an inline hide should only leave an override when the stylesheet still hides the layer.
  const cleared = !frame.stylesheet ? [] : elements.flatMap(([id, layer]) => {
    if (layer.styles.visibility === undefined) return [];
    const styles = { ...layer.styles };
    delete styles.visibility;
    return [[id, { ...layer, styles }] as const];
  });
  const withoutInline = cleared.length
    ? inlineDesignCascade({ ...frame, layerTree: { ...tree, nodes: { ...tree.nodes, ...Object.fromEntries(cleared) } } })
    : undefined;
  return elements.map(([nodeId, layer]) => ({
    op: 'set_styles', nodeId,
    styles: { visibility: layer.styles.visibility === undefined || withoutInline?.get(nodeId)?.visibility === 'hidden' ? 'visible' : null },
  }));
}

const NON_CONTAINER_HTML_TAGS = new Set([
  'br', 'hr', 'img', 'button', 'label', 'p', 'span', 'pre', 'code', 'b', 'i', 'em', 'strong', 'small', 'sub', 'sup', 'u',
]);

export function designInsertionParent(tree: DesignLayerTreeV1, id?: string): string | null {
  const layer = id ? tree.nodes[id] : undefined;
  return id && layer?.kind === 'element' && layer.namespace === 'html'
    && !NON_CONTAINER_HTML_TAGS.has(layer.tag)
    && !/^h[1-6]$/u.test(layer.tag) ? id : null;
}

export function readDesignLayerClipboard(data: DataTransfer, assets: readonly string[]): ReturnType<typeof remapDesignLayerCopy> | undefined {
  const copied = data.getData(DESIGN_LAYER_CLIPBOARD_TYPE);
  if (copied) {
    const tree = DesignLayerTreeV1Schema.parse(JSON.parse(copied));
    const assetSet = new Set(assets);
    if (Object.values(tree.nodes).some(layer => layer.kind === 'element' && layer.assetId && !assetSet.has(layer.assetId))) {
      throw new Error(say('plugins.design.ui.theCopiedLayersUseImages', 'The copied layers use images that are outside this Design Work.'));
    }
    return remapDesignLayerCopy(tree, () => crypto.randomUUID());
  }
  const text = data.getData('text/plain');
  const html = data.getData('text/html') || (/^\s*(?:<\?xml[^?]*\?>\s*)?<svg[\s>]/iu.test(text) ? text : '');
  if (html) {
    const tree = importDesignHtml(html, { rejectUnsafe: true });
    if (tree.roots.some(id => {
      const node = tree.nodes[id]!;
      return node.kind === 'element' || node.text.trim();
    })) return { layerTree: tree };
    throw new Error(say('plugins.design.ui.pasteASupportedLayerHtml', 'Paste a supported layer, HTML fragment, or SVG.'));
  }
  if (!text) return;
  const id = crypto.randomUUID();
  const child = crypto.randomUUID();
  return { layerTree: { roots: [id], nodes: {
    [id]: { kind: 'element', namespace: 'html', tag: 'p', attributes: {}, styles: { 'white-space': 'pre-wrap' }, children: [child] },
    [child]: { kind: 'text', text },
  } } };
}

/** Native events retarget shadow DOM inputs to the frame host. */
export function isDesignEditableEvent(event: Event): boolean {
  for (const target of event.composedPath()) {
    if (!(target instanceof Element)) continue;
    if (target.matches('input,textarea,select,[role="textbox"]')) return true;
    const editable = target.getAttribute('contenteditable');
    if (editable === 'false') return false;
    if (editable === '' || editable === 'true' || editable === 'plaintext-only') return true;
  }
  return false;
}
