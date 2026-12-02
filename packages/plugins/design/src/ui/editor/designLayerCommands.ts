import {
  collectDesignLayerSubtree,
  designLayerLocation,
  remapDesignLayerIds,
  type DesignLayerEditV1,
  type DesignLayerTreeV1,
} from '../../artifacts/designWorkV1.js';
import { DesignLayerTreeV1Schema, importDesignHtml } from '../../artifacts/designMarkup.js';

export type DesignLayerInsertTarget = Readonly<{ frameId: string; parentId?: string | null }>;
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

export function duplicateDesignLayers(tree: DesignLayerTreeV1, selected: readonly string[]) {
  const operations: DesignLayerEditV1[] = [];
  const ids: string[] = [];
  // Insert back to front so each index still addresses its original sibling list.
  const selection = selectedDesignSubtrees(tree, selected);
  for (const id of selection.roots.reverse()) {
    const at = designLayerLocation(tree, id)!;
    const layerTree = remapDesignLayerIds(collectDesignLayerSubtree(selection, id), () => crypto.randomUUID());
    operations.push({ op: 'insert_layers', parentId: at.parentId, index: at.index + 1, layerTree });
    ids.unshift(...layerTree.roots);
  }
  return { operations, ids };
}

export function moveDesignLayer(tree: DesignLayerTreeV1, move: DesignLayerMove): DesignLayerEditV1 | undefined {
  const { nodeId, targetId, placement } = move;
  if (nodeId === targetId) return;
  if (placement === 'inside') return { op: 'move', nodeId, parentId: targetId };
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

export type DesignShapeKind = 'rectangle' | 'ellipse' | 'button' | 'stack';
const SHAPES: Readonly<Record<DesignShapeKind, Readonly<{ name: string; tag: string; label?: string; styles: Readonly<Record<string, string>> }>>> = {
  rectangle: { name: 'Rectangle', tag: 'div', styles: { width: '160px', height: '100px', 'border-radius': '12px', background: '#D9D9DE' } },
  ellipse: { name: 'Ellipse', tag: 'div', styles: { width: '96px', height: '96px', 'border-radius': '9999px', background: '#D9D9DE' } },
  button: {
    name: 'Button', tag: 'button', label: 'Button',
    styles: {
      display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center', gap: '8px', height: '40px', padding: '0 16px',
      border: '0', 'border-radius': '10px', background: '#1C1C1E', color: '#FFFFFF', 'font-size': '15px', 'line-height': '20px',
      'font-weight': '600', 'white-space': 'nowrap',
    },
  },
  stack: {
    name: 'Stack', tag: 'div',
    styles: { display: 'flex', 'flex-direction': 'column', gap: '12px', padding: '16px', width: '240px', 'min-height': '96px',
      'border-radius': '12px', background: 'rgba(120, 120, 128, 0.12)' },
  },
};

/**
 * A new shape layer from the Insert menu. `at` places it absolutely in its frame (a frame-root insert, beside Text);
 * inside a container it stays in the container's flow.
 */
export function designShapeLayer(kind: DesignShapeKind, at?: Readonly<{ x: number; y: number }>): { layerId: string; layerTree: DesignLayerTreeV1 } {
  const shape = SHAPES[kind];
  const layerId = crypto.randomUUID();
  const labelId = shape.label ? crypto.randomUUID() : undefined;
  const position: Record<string, string> = at ? { position: 'absolute', left: `${Math.round(at.x)}px`, top: `${Math.round(at.y)}px` } : {};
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

export function designInsertionParent(tree: DesignLayerTreeV1, id?: string): string | null {
  const layer = id ? tree.nodes[id] : undefined;
  return id && layer?.kind === 'element' && layer.namespace === 'html'
    && !['br', 'hr', 'img', 'button', 'label', 'p', 'span', 'pre', 'code', 'b', 'i', 'em', 'strong', 'small', 'sub', 'sup', 'u'].includes(layer.tag)
    && !/^h[1-6]$/u.test(layer.tag) ? id : null;
}

export function readDesignLayerClipboard(data: DataTransfer, assets: readonly string[]): DesignLayerTreeV1 | undefined {
  const copied = data.getData(DESIGN_LAYER_CLIPBOARD_TYPE);
  if (copied) {
    const tree = DesignLayerTreeV1Schema.parse(JSON.parse(copied));
    if (Object.values(tree.nodes).some(layer => layer.kind === 'element' && layer.assetId && !assets.includes(layer.assetId))) {
      throw new Error('The copied layers use images that are outside this Design Work.');
    }
    return remapDesignLayerIds(tree, () => crypto.randomUUID());
  }
  const text = data.getData('text/plain');
  const html = data.getData('text/html') || (/^\s*(?:<\?xml[^?]*\?>\s*)?<svg[\s>]/iu.test(text) ? text : '');
  if (html) {
    const tree = importDesignHtml(html, { rejectUnsafe: true });
    if (tree.roots.some(id => {
      const node = tree.nodes[id]!;
      return node.kind === 'element' || node.text.trim();
    })) return tree;
    throw new Error('Paste a supported layer, HTML fragment, or SVG.');
  }
  if (!text) return;
  const id = crypto.randomUUID();
  const child = crypto.randomUUID();
  return { roots: [id], nodes: {
    [id]: { kind: 'element', namespace: 'html', tag: 'p', attributes: {}, styles: { 'white-space': 'pre-wrap' }, children: [child] },
    [child]: { kind: 'text', text },
  } };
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
