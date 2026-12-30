/**
 * Color grading (plan U2b.3): Levels (black, mid gamma, white) with Exposure and Tint, or Duotone (two tones), as a
 * same-document SVG `<filter>` the layer points at with `filter: url(#…)`. The effect's Opacity blends the graded
 * pixels over the original through `<feComposite operator="arithmetic">`. The filter lives in a hidden svg holder
 * beside the layer (or a `<defs>` beside an SVG layer), so it sits in the same shadow root; `projectDesignReferences`
 * gives it a unique id per frame and per export. Adding, editing and removing are each one atomic `layers/edit` batch.
 */
import {
  designLayerLocation,
  locateDesignGrade,
  type DesignLayerEditV1,
  type DesignLayerTreeV1,
  type DesignLayerV1,
} from '../../artifacts/designWorkV1.js';
import { designGradeId, designGradeReference } from '../../artifacts/designReferences.js';
import {
  parseDesignFilter,
  serializeDesignFilter,
  type DesignFilterPart,
} from './designEffects.js';

export type DesignLevels = Readonly<{
  kind: 'levels';
  /** Input black and white points, 0–255. */
  black: number;
  white: number;
  /** Mid point as gamma: 1 is neutral, above 1 lifts the mid tones. */
  mid: number;
  /** Exposure in stops (EV). */
  exposure: number;
  /** Green (−) to magenta (+), −100–100. */
  tint: number;
  /** How much of the graded result covers the original, 0–100. */
  opacity: number;
}>;
export type DesignDuotone = Readonly<{
  kind: 'duotone';
  shadows: string;
  highlights: string;
  opacity: number;
}>;
export type DesignGrading = DesignLevels | DesignDuotone;

export const DESIGN_NEUTRAL_LEVELS: DesignLevels = {
  kind: 'levels',
  black: 0,
  mid: 1,
  white: 255,
  exposure: 0,
  tint: 0,
  opacity: 100,
};
export const DESIGN_DEFAULT_DUOTONE: DesignDuotone = {
  kind: 'duotone',
  shadows: '#1e3a5f',
  highlights: '#f3b48f',
  opacity: 100,
};

type Element = Extract<DesignLayerV1, { kind: 'element' }>;
type Primitive = Readonly<{
  tag: string;
  attributes: Readonly<Record<string, string>>;
  children?: readonly Primitive[];
}>;

const num = (value: number) => String(Number(value.toFixed(4)));
const channels = ['R', 'G', 'B'] as const;
const hex = (values: readonly number[]) =>
  `#${values
    .map((value) =>
      Math.round(Math.min(1, Math.max(0, value)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

/** The primitives a grading draws, in order; the last always blends the result over the original. */
function primitives(grading: DesignGrading): Primitive[] {
  const opacity = Math.min(100, Math.max(0, grading.opacity)) / 100;
  const blend: Primitive = {
    tag: 'feComposite',
    attributes: {
      in: 'graded',
      in2: 'SourceGraphic',
      operator: 'arithmetic',
      k1: '0',
      k2: num(opacity),
      k3: num(1 - opacity),
      k4: '0',
    },
  };
  if (grading.kind === 'duotone') {
    // Use luminance as a mask for the two CSS paints, then restore the source alpha.
    // Flood colors read the frame's live CSS tokens in every renderer and in exported markup.
    return [
      {
        tag: 'feColorMatrix',
        attributes: {
          in: 'SourceGraphic',
          type: 'matrix',
          values: '0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.2126 0.7152 0.0722 0 0',
          result: 'luma',
        },
      },
      { tag: 'feFlood', attributes: { 'flood-color': grading.shadows, result: 'shadows' } },
      { tag: 'feComposite', attributes: { in: 'shadows', in2: 'luma', operator: 'out', result: 'dark' } },
      { tag: 'feFlood', attributes: { 'flood-color': grading.highlights, result: 'highlights' } },
      { tag: 'feComposite', attributes: { in: 'highlights', in2: 'luma', operator: 'in', result: 'light' } },
      {
        tag: 'feComposite',
        attributes: { in: 'dark', in2: 'light', operator: 'arithmetic', k1: '0', k2: '1', k3: '1', k4: '0', result: 'duotone' },
      },
      { tag: 'feComposite', attributes: { in: 'duotone', in2: 'SourceGraphic', operator: 'in', result: 'graded' } },
      blend,
    ];
  }
  const black = Math.min(254, Math.max(0, grading.black));
  const white = Math.min(255, Math.max(black + 1, grading.white));
  const slope = 255 / (white - black);
  const green = 1 - grading.tint / 200;
  return [
    {
      tag: 'feComponentTransfer',
      attributes: { in: 'SourceGraphic', result: 'levels' },
      children: channels.map((channel) => ({
        tag: `feFunc${channel}`,
        attributes: {
          type: 'linear',
          slope: num(slope),
          intercept: num(-black / (white - black)),
        },
      })),
    },
    {
      tag: 'feComponentTransfer',
      attributes: { in: 'levels', result: 'tone' },
      children: channels.map((channel) => ({
        tag: `feFunc${channel}`,
        attributes: {
          type: 'gamma',
          amplitude: num(2 ** grading.exposure),
          exponent: num(1 / Math.max(0.01, grading.mid)),
          offset: '0',
        },
      })),
    },
    {
      tag: 'feColorMatrix',
      attributes: {
        in: 'tone',
        type: 'matrix',
        values: `1 0 0 0 0 0 ${num(green)} 0 0 0 0 0 1 0 0 0 0 0 1 0`,
        result: 'graded',
      },
    },
    blend,
  ];
}

function element(
  tag: string,
  attributes: Record<string, string>,
  children: string[] = [],
  styles: Record<string, string> = {},
): Element {
  return {
    kind: 'element',
    namespace: 'svg',
    tag,
    attributes,
    styles,
    children,
  };
}

/** The primitives as layers under `parentIds`' roots, with fresh ids. */
function primitiveNodes(list: readonly Primitive[], newId: () => string) {
  const nodes: Record<string, Element> = {};
  const add = (primitive: Primitive): string => {
    const id = newId();
    nodes[id] = element(
      primitive.tag,
      { ...primitive.attributes },
      (primitive.children ?? []).map(add),
    );
    return id;
  };
  return { roots: list.map(add), nodes };
}

function readGrading(
  tree: DesignLayerTreeV1,
  filterId: string,
): DesignGrading | undefined {
  const filter = tree.nodes[filterId] as Element;
  const kids = filter.children
    .map((id) => tree.nodes[id])
    .filter((node): node is Element => node?.kind === 'element');
  const funcs = (node: Element | undefined) =>
    (node?.children ?? [])
      .map((id) => tree.nodes[id])
      .filter((child): child is Element => child?.kind === 'element')
      .map((child) => child.attributes);
  const composite = kids.at(-1);
  const opacity =
    composite?.tag === 'feComposite'
      ? Math.round(Number(composite.attributes.k2) * 100)
      : 100;
  const tones = new Map(kids.filter(node => node.tag === 'feFlood')
    .map(node => [node.attributes.result, node.attributes['flood-color']] as const));
  const shadows = tones.get('shadows');
  const highlights = tones.get('highlights');
  if (shadows && highlights) return { kind: 'duotone', shadows, highlights, opacity };

  // Previously authored literal Duotone filters remain readable until their next edit.
  const table = kids.find(
    (node) =>
      node.tag === 'feComponentTransfer' && funcs(node)[0]?.type === 'table',
  );
  if (table) {
    const tones = funcs(table).map((attributes) =>
      (attributes.tableValues ?? '0 1').split(/\s+/u).map(Number),
    );
    if (tones.length !== 3) return undefined;
    return {
      kind: 'duotone',
      shadows: hex(tones.map((tone) => tone[0]!)),
      highlights: hex(tones.map((tone) => tone.at(-1)!)),
      opacity,
    };
  }
  const linear = funcs(
    kids.find((node) => funcs(node)[0]?.type === 'linear'),
  )[0];
  const gamma = funcs(kids.find((node) => funcs(node)[0]?.type === 'gamma'))[0];
  const matrix = kids
    .find((node) => node.tag === 'feColorMatrix')
    ?.attributes.values?.split(/\s+/u)
    .map(Number);
  if (!linear || !gamma) return undefined;
  const slope = Number(linear.slope ?? 1);
  const black = (-Number(linear.intercept ?? 0) / slope) * 255;
  // `+ 0` folds the -0 a neutral intercept reads as.
  return {
    kind: 'levels',
    black: Math.round(black) + 0,
    white: Math.round(black + 255 / slope) + 0,
    mid: Number((1 / Number(gamma.exponent ?? 1)).toFixed(2)),
    exposure: Number(Math.log2(Number(gamma.amplitude ?? 1)).toFixed(2)) + 0,
    tint: Math.round((1 - (matrix?.[6] ?? 1)) * 200) + 0,
    opacity,
  };
}

export function designGradingOf(
  tree: DesignLayerTreeV1,
  layerId: string,
): DesignGrading | undefined {
  const located = locateDesignGrade(tree, layerId);
  return located && readGrading(tree, located.filterId);
}

/** Grading is offered on a drawn element: an HTML layer, an inline svg, or a shape inside one. */
export function canGradeDesignLayer(
  tree: DesignLayerTreeV1,
  layerId: string,
): boolean {
  const layer = tree.nodes[layerId];
  return (
    layer?.kind === 'element' &&
    !/^(?:defs|filter|mask|clipPath|linearGradient|radialGradient|stop|fe\w+)$/u.test(
      layer.tag,
    ) &&
    !locateDesignGrade(tree, layerId)
  );
}

export function addDesignGrading(
  tree: DesignLayerTreeV1,
  layerId: string,
  grading: DesignGrading,
  newId: () => string = () => crypto.randomUUID(),
  effectiveFilter?: readonly DesignFilterPart[],
): DesignLayerEditV1[] | undefined {
  const layer = tree.nodes[layerId];
  const at = designLayerLocation(tree, layerId);
  if (!at || layer?.kind !== 'element' || !canGradeDesignLayer(tree, layerId)) return undefined;
  const filter = effectiveFilter ?? parseDesignFilter(layer.styles.filter);
  if (!filter) return undefined;
  const insideSvg =
    layer.namespace === 'svg' && layer.tag !== 'svg';
  const holderId = newId();
  const defsId = insideSvg ? holderId : newId();
  const filterId = newId();
  const id = designGradeId(filterId);
  const body = primitiveNodes(primitives(grading), newId);
  const nodes: Record<string, Element> = {
    ...body.nodes,
    [defsId]: element('defs', {}, [filterId]),
    [filterId]: element(
      'filter',
      {
        id,
        x: '0',
        y: '0',
        width: '1',
        height: '1',
        'color-interpolation-filters': 'sRGB',
        'data-name': 'Color grading',
      },
      body.roots,
    ),
  };
  if (!insideSvg) {
    // Hidden but rendered: a filter inside a `display: none` svg does not apply in every engine.
    nodes[holderId] = element(
      'svg',
      {
        width: '0',
        height: '0',
        'aria-hidden': 'true',
        'data-name': 'Color grading',
      },
      [defsId],
      { position: 'absolute', width: '0', height: '0', overflow: 'hidden' },
    );
  }
  return [
    {
      op: 'insert_layers',
      parentId: at.parentId,
      index: at.index,
      layerTree: { roots: [holderId], nodes },
    },
    {
      op: 'set_styles',
      nodeId: layerId,
      styles: {
        filter: serializeDesignFilter([
          { name: 'url', args: `#${id}` },
          ...filter,
        ]),
      },
    },
  ];
}

/** Edits in place (set_attributes) while the primitive graph keeps its shape; switching kind replaces the primitives. */
export function setDesignGrading(
  tree: DesignLayerTreeV1,
  layerId: string,
  grading: DesignGrading,
  newId: () => string = () => crypto.randomUUID(),
): DesignLayerEditV1[] | undefined {
  const located = locateDesignGrade(tree, layerId);
  if (!located) return undefined;
  const filter = tree.nodes[located.filterId] as Element;
  const wanted = primitives(grading);
  const operations: DesignLayerEditV1[] = [];
  const same = (ids: readonly string[], list: readonly Primitive[]): boolean =>
    ids.length === list.length &&
    list.every((primitive, i) => {
      const node = tree.nodes[ids[i]!];
      return (
        node?.kind === 'element' &&
        node.tag === primitive.tag &&
        same(node.children, primitive.children ?? [])
      );
    });
  if (same(filter.children, wanted)) {
    const patch = (ids: readonly string[], list: readonly Primitive[]) =>
      list.forEach((primitive, i) => {
        const node = tree.nodes[ids[i]!] as Element;
        const changed: Record<string, string | null> = {};
        for (const [name, value] of Object.entries(primitive.attributes))
          if (node.attributes[name] !== value) changed[name] = value;
        if (Object.keys(changed).length)
          operations.push({
            op: 'set_attributes',
            nodeId: ids[i]!,
            attributes: changed,
          });
        patch(node.children, primitive.children ?? []);
      });
    patch(filter.children, wanted);
  } else {
    for (const id of filter.children)
      operations.push({ op: 'delete', nodeId: id });
    operations.push({
      op: 'insert_layers',
      parentId: located.filterId,
      index: 0,
      layerTree: primitiveNodes(wanted, newId),
    });
  }
  return operations.length ? operations : undefined;
}

export function removeDesignGrading(
  tree: DesignLayerTreeV1,
  layerId: string,
): DesignLayerEditV1[] | undefined {
  const located = locateDesignGrade(tree, layerId);
  const layer = tree.nodes[layerId];
  if (!located || layer?.kind !== 'element') return undefined;
  const rest = (parseDesignFilter(layer.styles.filter) ?? []).filter(
    (part) => designGradeReference(serializeDesignFilter([part]) ?? undefined) !== located.url,
  );
  return [
    { op: 'delete', nodeId: located.holderId },
    {
      op: 'set_styles',
      nodeId: layerId,
      styles: { filter: serializeDesignFilter(rest) },
    },
  ];
}
