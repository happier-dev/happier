/**
 * The one effect/reference projection every serializer applies (plan U2b.2/U2b.3).
 *
 * Masks, filters, clip paths and gradients are referenced by same-document fragment URLs (`url(#id)`, the only URL
 * `isDesignCssValue` admits). Authored ids are not unique: two copies of one library block, a duplicated layer, or two
 * frames written into one export all repeat them. This projection gives every referenced definition a namespaced id
 * derived from the caller's scope (the frame, the export) and its own layer id, and rewrites each reference to the
 * definition nearest to it in the tree, so each copy keeps pointing at its own definitions.
 *
 * Unreferenced ids stay as authored (stylesheets may select them). Layers the projection does not change keep their
 * object identity, so the keyed frame renderer patches only the rewritten nodes.
 */
import valueParser from 'postcss-value-parser';
import { AttributeAction, parse, SelectorType, stringify, type Selector } from 'css-what';
import {
  designReferenceId,
  designSvgPresentationAttributes,
  parseDesignStylesheet,
  type DesignLayerTreeV1,
  type DesignLayerV1,
  type DesignStylesV1,
} from './designMarkup.js';
import type { DesignFrameV1 } from './designWorkV1.js';
import { projectDesignMaskLayers } from './designMaskProjection.js';

type ElementLayer = Extract<DesignLayerV1, { kind: 'element' }>;
type Reference = Readonly<{
  layerId: string;
  where: 'attribute' | 'style';
  name: string;
  value: string;
}>;

const URL_CALL = /url\(/iu;
const mayReference = (value: string) => value.includes('(') && URL_CALL.test(value);

function referencedIds(value: string): string[] {
  const ids: string[] = [];
  valueParser(value).walk((token) => {
    if (token.type !== 'function' || token.value.toLowerCase() !== 'url')
      return;
    const id = designReferenceId(token);
    if (id !== undefined) ids.push(id);
    return false;
  });
  return ids;
}

function rewriteReferences(
  value: string,
  resolve: (id: string) => string | Readonly<{ property: string; fallback: string }> | undefined,
): string {
  const parsed = valueParser(value);
  parsed.walk((token) => {
    if (token.type !== 'function' || token.value.toLowerCase() !== 'url')
      return;
    const id = designReferenceId(token);
    const next = id === undefined ? undefined : resolve(id);
    if (typeof next === 'string') {
      const target = token.nodes.find((node) => node.type !== 'space');
      if (target) target.value = `#${next}`;
    } else if (next) {
      token.value = 'var';
      token.nodes = valueParser(`${next.property}, url(#${next.fallback})`).nodes;
    }
    return false;
  });
  return parsed.toString();
}

/** A scope or layer id reduced to id characters, so the result matches the `url(#id)` rule. */
const idPart = (value: string) => value.replace(/[^\w-]/gu, '_');
const gradePrefix = 'grade-';

export const designGradeId = (filterLayerId: string) => gradePrefix + idPart(filterLayerId);
export const isDesignGradeId = (id: string | undefined): id is string => id?.startsWith(gradePrefix) === true;
export const designGradeReference = (value: string | undefined) =>
  value && mayReference(value) ? referencedIds(value).find(isDesignGradeId) : undefined;

export function remapDesignGradeReference(value: string, previous: string, next: string): string {
  return rewriteReferences(value, id => id === previous ? next : undefined);
}

export function projectDesignReferences(
  tree: DesignLayerTreeV1,
  scope: string,
): DesignLayerTreeV1 {
  return projectReferences(tree, scope, '').layerTree;
}

export function projectDesignFrameReferenceScene(
  frame: DesignFrameV1,
  scope: string,
  maskStylesOf?: (id: string) => DesignStylesV1 | undefined,
  selection?: DesignLayerTreeV1,
): DesignFrameV1 {
  const { layerTree, stylesheet } = projectReferences(frame.layerTree, scope, frame.stylesheet, maskStylesOf, selection);
  return layerTree === frame.layerTree && stylesheet === frame.stylesheet ? frame : { ...frame, layerTree, stylesheet };
}

function projectReferences(tree: DesignLayerTreeV1, scope: string, source: string,
  maskStylesOf?: (id: string) => DesignStylesV1 | undefined, selection?: DesignLayerTreeV1) {
  tree = projectDesignMaskLayers(tree, maskStylesOf);
  const references: Reference[] = [];
  for (const layerId in tree.nodes) {
    if (!Object.hasOwn(tree.nodes, layerId)) continue;
    const layer = tree.nodes[layerId]!;
    if (layer.kind !== 'element') continue;
    for (const name in layer.attributes) {
      if (!Object.hasOwn(layer.attributes, name)) continue;
      const value = layer.attributes[name]!;
      if (designSvgPresentationAttributes.has(name) && mayReference(value))
        references.push({ layerId, where: 'attribute', name, value });
    }
    for (const name in layer.styles) {
      if (!Object.hasOwn(layer.styles, name)) continue;
      const value = layer.styles[name]!;
      if (mayReference(value))
        references.push({ layerId, where: 'style', name, value });
    }
  }
  const wanted = new Set(
    references.flatMap((reference) => referencedIds(reference.value)),
  );
  const css = wanted.size || mayReference(source) ? parseDesignStylesheet(source) : undefined;
  css?.walkDecls(declaration => {
    if (mayReference(declaration.value)) {
      for (const id of referencedIds(declaration.value)) wanted.add(id);
    }
  });
  if (!wanted.size) return { layerTree: selection ?? tree, stylesheet: source };

  // Parents and tree order, for "the definition nearest to the reference".
  const parent = new Map<string, string | null>();
  const order: string[] = [];
  const pending = tree.roots
    .slice()
    .reverse()
    .map((id) => ({ id, parentId: null as string | null }));
  while (pending.length) {
    const { id, parentId } = pending.pop()!;
    parent.set(id, parentId);
    order.push(id);
    const layer = tree.nodes[id];
    if (layer?.kind === 'element')
      for (let index = layer.children.length - 1; index >= 0; index--)
        pending.push({ id: layer.children[index]!, parentId: id });
  }
  const ancestors = (id: string) => {
    const chain: string[] = [];
    for (let at: string | null | undefined = id; at; at = parent.get(at))
      chain.push(at);
    return chain;
  };

  const definitions = new Map<
    string,
    Array<Readonly<{ layerId: string; within: ReadonlySet<string> }>>
  >();
  const renamed = new Map<string, string>();
  const used = new Set(Object.values(tree.nodes).flatMap(node => node.kind === 'element' && node.attributes.id ? [node.attributes.id] : []));
  const prefix = `sc-${idPart(scope)}-`;
  for (const layerId of order) {
    const layer = tree.nodes[layerId]!;
    const authored = layer.kind === 'element' ? layer.attributes.id : undefined;
    if (authored === undefined || !wanted.has(authored)) continue;
    let next = prefix + idPart(layerId);
    for (let suffix = 2; used.has(next); suffix++)
      next = `${prefix}${idPart(layerId)}-${suffix}`;
    used.add(next);
    renamed.set(layerId, next);
    const list = definitions.get(authored) ?? [];
    list.push({ layerId, within: new Set(ancestors(layerId)) });
    definitions.set(authored, list);
  }
  if (!renamed.size) return { layerTree: selection ?? tree, stylesheet: source };

  const resolveFrom = (layerId: string) => {
    const chain = ancestors(layerId);
    return (id: string) => {
      const candidates = definitions.get(id);
      if (!candidates) return undefined;
      for (const ancestor of chain) {
        const nearest = candidates.find((candidate) =>
          candidate.within.has(ancestor),
        );
        if (nearest) return renamed.get(nearest.layerId);
      }
      return renamed.get(candidates[0]!.layerId);
    };
  };

  const nodes: Record<string, DesignLayerV1> = { ...tree.nodes };
  const writable = (layerId: string): ElementLayer => {
    const current = nodes[layerId] as ElementLayer;
    if (current !== tree.nodes[layerId]) return current;
    const copy: ElementLayer = {
      ...current,
      attributes: { ...current.attributes },
      styles: { ...current.styles },
    };
    nodes[layerId] = copy;
    return copy;
  };
  for (const [layerId, id] of renamed) writable(layerId).attributes.id = id;
  for (const reference of references) {
    const value = rewriteReferences(
      reference.value,
      resolveFrom(reference.layerId),
    );
    if (value === reference.value) continue;
    const layer = writable(reference.layerId);
    if (reference.where === 'attribute')
      layer.attributes[reference.name] = value;
    else layer.styles[reference.name] = value;
  }
  const projectedIds = (id: string) => definitions.get(id)?.map(candidate => renamed.get(candidate.layerId)!);
  const scopedProperties = new Map<string, { property: string; fallback: string }>();
  css?.walkDecls(declaration => {
    if (!mayReference(declaration.value)) return;
    declaration.value = rewriteReferences(declaration.value, id => {
      const candidates = definitions.get(id);
      if (!candidates) return undefined;
      const fallback = renamed.get(candidates[0]!.layerId)!;
      if (candidates.length === 1) return fallback;
      const existing = scopedProperties.get(id);
      if (existing) return existing;
      // The layer chooses the definition. Keep the stylesheet's selector and cascade intact.
      const base = `--${prefix}ref-${id}`;
      let property = base;
      for (let suffix = 2; source.includes(property) ||
        order.some(layerId => {
          const node = tree.nodes[layerId]!;
          return node.kind === 'element' && Object.hasOwn(node.styles, property);
        }); suffix++) property = `${base}-${suffix}`;
      const scoped = { property, fallback };
      scopedProperties.set(id, scoped);
      return scoped;
    });
  });
  if (scopedProperties.size) {
    const selectionRoots = new Set(selection?.roots);
    for (const [id, { property }] of scopedProperties) {
      const values = new Map<string, string>();
      for (const layerId of order) {
        if (tree.nodes[layerId]?.kind !== 'element') continue;
        const definition = resolveFrom(layerId)(id)!;
        const parentId = parent.get(layerId);
        if (!parentId || values.get(parentId) !== definition || selectionRoots.has(layerId)) {
          writable(layerId).styles[property] = `url(#${definition})`;
        }
        values.set(layerId, definition);
      }
    }
  }
  css?.walkRules(rule => {
    if (!rule.selector.includes('#') && !rule.selector.includes('id')) return;
    let selectors: Selector[][];
    try { selectors = parse(rule.selector); }
    catch { return; }
    let changed = false;
    const rewrite = (selector: Selector): Selector => {
      if (selector.type === SelectorType.Pseudo && Array.isArray(selector.data))
        return { ...selector, data: selector.data.map(group => group.map(rewrite)) };
      if (selector.type !== SelectorType.Attribute || selector.name !== 'id' || selector.action !== AttributeAction.Equals)
        return selector;
      const ids = projectedIds(selector.value);
      if (!ids?.length) return selector;
      changed = true;
      const copies = ids.map(value => ({ ...selector, value }));
      return copies.length === 1 ? copies[0]! : { type: SelectorType.Pseudo, name: 'is', data: copies.map(copy => [copy]) };
    };
    const projected = selectors.map(group => group.map(rewrite));
    if (changed) rule.selector = stringify(projected);
  });
  const stylesheet = css?.toString() ?? source;
  return {
    layerTree: selection ? selectWithDefinitions(selection, nodes, parent, renamed, stylesheet)
      : { roots: tree.roots, nodes },
    stylesheet,
  };
}

/** Slice the projected scene, keeping the exact definitions selected in the complete frame. */
function selectWithDefinitions(
  selection: DesignLayerTreeV1,
  nodes: DesignLayerTreeV1['nodes'],
    parents: ReadonlyMap<string, string | null>,
  renamed: ReadonlyMap<string, string>,
  stylesheet: string,
): DesignLayerTreeV1 {
  const selected: DesignLayerTreeV1['nodes'] = {};
  const definitions = new Map([...renamed].map(([layerId, id]) => [id, layerId]));
  const pending = [...Object.keys(selection.nodes)];
  const definitionRoots: string[] = [];
  const addDefinition = (id: string) => {
    const layerId = definitions.get(id);
    if (!layerId || Object.hasOwn(selection.nodes, layerId)) return;
    definitions.delete(id);
    definitionRoots.push(layerId);
    pending.push(layerId);
  };
  for (const id of referencedIds(stylesheet)) addDefinition(id);
  while (pending.length) {
    const id = pending.pop()!;
    if (Object.hasOwn(selected, id)) continue;
    const layer = nodes[id]!;
    selected[id] = layer;
    if (layer.kind !== 'element') continue;
    pending.push(...layer.children);
    const values = [...Object.values(layer.styles),
      ...Object.entries(layer.attributes).flatMap(([name, value]) => designSvgPresentationAttributes.has(name) ? [value] : [])];
    for (const value of values) {
      if (mayReference(value)) for (const definition of referencedIds(value)) addDefinition(definition);
    }
  }
  if (!definitionRoots.length) return { roots: selection.roots, nodes: selected };

  const unusedId = (prefix: string) => {
    let id = prefix;
    for (let suffix = 2; Object.hasOwn(nodes, id); suffix++) id = `${prefix}-${suffix}`;
    return id;
  };
  const defs = unusedId('selection-defs');
  const svg = unusedId('selection-svg');
  // A referenced definition may already be inside another definition retained by this selection.
  const roots = definitionRoots.filter(id => {
    const parent = parents.get(id);
    return !parent || !Object.hasOwn(selected, parent);
  });
  selected[defs] = { kind: 'element', namespace: 'svg', tag: 'defs', attributes: {}, styles: {}, children: roots };
  selected[svg] = { kind: 'element', namespace: 'svg', tag: 'svg', attributes: { width: '0', height: '0' },
    styles: { position: 'absolute' }, children: [defs] };
  return { roots: [svg, ...selection.roots], nodes: selected };
}
