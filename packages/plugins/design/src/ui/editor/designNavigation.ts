/**
 * Moving through a generated result (Lab 1 `details:multilevel`, `details:mix`) and the turn card's density.
 *
 * One owner draws the level switch from the result's own structure: no bar for one variant, one row when a single
 * axis has a choice, a breadcrumb of dropdown crumbs for two or more axes (outer crumbs fold into `…` first). The
 * variant axis is its own short segmented control. Pure: the Details pane, the Studio and the phone read the same.
 */
import type { CanvasEditProposeInputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { designLayerLocation, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { designMixComponentKey, designPartName } from '../../artifacts/designLayerNames.js';
import { say } from '../designText.js';

export type DesignLevelOption = Readonly<{
  id: string;
  title: string;
  cases: number;
}>;
export type DesignLevel = Readonly<{
  selectedId: string;
  title: string;
  label: string;
  options: readonly DesignLevelOption[];
}>;
export type DesignVariantOption = Readonly<{
  id: string;
  index: number;
  title: string;
  frameId: string;
}>;
export type DesignLevelNav = Readonly<{
  /** none: one variant of one screen; row: one axis with a choice; crumbs: two or more. */
  shape: 'none' | 'row' | 'crumbs';
  levels: readonly DesignLevel[];
  variants: readonly DesignVariantOption[];
  variantId: string | null;
  frameId: string;
  /** This screen's position among every screen of the result ("9 of 23"). */
  position: Readonly<{ index: number; total: number }>;
}>;

const LEVEL_LABEL = [say('plugins.design.ui.flow', 'Flow'), say('plugins.design.ui.step', 'Step'), say('plugins.design.ui.state', 'State'), say('plugins.design.ui.case', 'Case')];

const parentIndexCache = new WeakMap<DesignWorkV1['nodes'], Map<string, string>>();

function parents(work: DesignWorkV1): Map<string, string> {
  const cached = parentIndexCache.get(work.nodes);
  if (cached) return cached;
  const map = new Map<string, string>();
  for (const [id, node] of Object.entries(work.nodes))
    for (const child of node.children) map.set(child, id);
  parentIndexCache.set(work.nodes, map);
  return map;
}

const isStructuralNode = (node: DesignWorkV1['nodes'][string] | undefined) =>
  node !== undefined && node.kind !== 'variant' && node.kind !== 'frame';

const structural = (work: DesignWorkV1, ids: readonly string[]) =>
  ids.filter((id) => isStructuralNode(work.nodes[id]));

function countStructural(work: DesignWorkV1, ids: readonly string[]): number {
  let count = 0;
  for (let i = 0; i < ids.length; i++) {
    if (isStructuralNode(work.nodes[ids[i]!])) count++;
  }
  return count;
}

/** The screens of a result: structural nodes with no structural children (each holds variants or frames). */
function screensUnder(work: DesignWorkV1, id: string): string[] {
  const children = structural(work, work.nodes[id]?.children ?? []);
  return children.length
    ? children.flatMap((child) => screensUnder(work, child))
    : [id];
}

function firstFrame(
  work: DesignWorkV1,
  id: string,
  variantIndex: number,
): string | null {
  const node = work.nodes[id];
  if (!node) return null;
  if (node.kind === 'frame') return id;
  const variants = node.children.filter(
    (child) => work.nodes[child]?.kind === 'variant',
  );
  if (variants.length)
    return firstFrame(
      work,
      variants[Math.min(variantIndex, variants.length - 1)]!,
      0,
    );
  for (const child of node.children) {
    const found = firstFrame(work, child, variantIndex);
    if (found) return found;
  }
  return null;
}

export function designLevelNav(
  work: DesignWorkV1,
  frameId: string,
): DesignLevelNav {
  const up = parents(work);
  const path: string[] = [];
  for (let at = up.get(frameId); at !== undefined; at = up.get(at))
    path.unshift(at);
  const variantNode =
    path.find((id) => work.nodes[id]?.kind === 'variant') ?? null;
  const structuralPath = path.filter((id) => id !== variantNode);
  const levels = structuralPath.map((id, depth): DesignLevel => {
    const parent = up.get(id);
    const siblings = structural(
      work,
      parent === undefined ? work.roots : work.nodes[parent]!.children,
    );
    return {
      selectedId: id,
      title: work.nodes[id]!.title,
      label: LEVEL_LABEL[depth] ?? say('plugins.design.ui.level', 'Level'),
      options: siblings.map((sibling) => ({
        id: sibling,
        title: work.nodes[sibling]!.title,
        cases: countStructural(work, work.nodes[sibling]!.children),
      })),
    };
  });
  const screen = structuralPath.at(-1);
  const variantIds = screen
    ? work.nodes[screen]!.children.filter(
        (id) => work.nodes[id]?.kind === 'variant',
      )
    : [];
  const variants = variantIds.map((id, index) => ({
    id,
    index: index + 1,
    title: work.nodes[id]!.title,
    frameId: firstFrame(work, id, 0) ?? '',
  }));
  const axes =
    levels.filter((level) => level.options.length > 1).length +
    (variants.length > 1 ? 1 : 0);
  const root = structuralPath[0];
  const screens = root ? screensUnder(work, root) : [];
  return {
    shape: axes === 0 ? 'none' : axes === 1 ? 'row' : 'crumbs',
    levels,
    variants,
    variantId: variantNode,
    frameId,
    position: {
      index: Math.max(0, screens.indexOf(screen ?? '')) + 1,
      total: screens.length,
    },
  };
}

/** The frame shown after picking `nodeId` at some level, keeping the current variant position. */
export function designFrameForLevel(
  work: DesignWorkV1,
  nodeId: string,
  current: DesignLevelNav,
): string | null {
  const variantIndex = Math.max(
    0,
    current.variants.findIndex((variant) => variant.id === current.variantId),
  );
  return firstFrame(work, nodeId, variantIndex);
}

/** Crumbs that fit: outer levels fold into a leading `…` first, so the levels a person steps through stay in reach. */
export function designFoldCrumbs<T>(
  levels: readonly T[],
  maxVisible: number,
): Readonly<{ folded: readonly T[]; visible: readonly T[] }> {
  if (levels.length <= maxVisible) return { folded: [], visible: levels };
  const keep = Math.max(1, maxVisible);
  return {
    folded: levels.slice(0, levels.length - keep),
    visible: levels.slice(levels.length - keep),
  };
}

export type DesignMixPinned = Readonly<{
  ref: Readonly<{ serverId: string; artifactId: string }>;
  revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
}>;
type DesignMixFrame = DesignMixPinned & Readonly<{ frameId: string; frameRevision: number }>;

/** One picked part of a variant for Targeted Mix. */
export type DesignMixPart = Readonly<{
  variantIndex: number;
  frameId: string;
  layerId: string;
  /** The part's own name ("Plans"); `label` puts the variant number in front of it. */
  name: string;
  label: string;
  source?: DesignMixFrame;
  componentKey?: string;
}>;

/** `#2 · PlanCard`: the variant number and the part's component (or layer) name. */
export function designMixPart(
  work: DesignWorkV1,
  frameId: string,
  layerId: string,
  variantIndex: number,
  pinned?: DesignMixPinned,
): DesignMixPart {
  const frame = work.frames[frameId];
  const layer = frame?.layerTree.nodes[layerId];
  const name = frame ? designPartName(frame, layerId) : say('plugins.design.ui.layer', 'Layer');
  const componentKey = designMixComponentKey(layer);
  return {
    variantIndex,
    frameId,
    layerId,
    name,
    label: `#${variantIndex} · ${name}`,
    ...(pinned && frame ? { source: { ...pinned, frameId, frameRevision: frame.frameRevision } } : {}),
    ...(componentKey === undefined ? {} : { componentKey }),
  };
}

/** Pressing a part toggles it; the Mix bar lists parts in the order they were picked. */
export function toggleDesignMixPart(
  parts: readonly DesignMixPart[],
  part: DesignMixPart,
  before?: DesignMixPart,
): readonly DesignMixPart[] {
  const key = designMixPartKey(part);
  const at = parts.findIndex(candidate => designMixPartKey(candidate) === key);
  if (at >= 0) return [...parts.slice(0, at), ...parts.slice(at + 1)];
  const position = before ? parts.indexOf(before) : -1;
  return position < 0 ? [...parts, part] : [...parts.slice(0, position), part, ...parts.slice(position)];
}

export function designMixCounts(
  parts: readonly DesignMixPart[],
): ReadonlyMap<number, number> {
  const counts = new Map<number, number>();
  for (const part of parts)
    counts.set(part.variantIndex, (counts.get(part.variantIndex) ?? 0) + 1);
  return counts;
}

/** The frame of the neighbouring screen ("‹ 9 of 23 ›"), keeping the variant position; null at either end. */
export function designStepScreen(work: DesignWorkV1, current: DesignLevelNav, delta: -1 | 1): string | null {
    const root = current.levels[0]?.selectedId;
    if (!root) return null;
    const screens = screensUnder(work, root);
    const next = screens[current.position.index - 1 + delta];
    return next ? designFrameForLevel(work, next, current) : null;
}

type MixTarget = Readonly<{ kind: 'replace'; nodeId: string }> | Readonly<{ kind: 'insert'; parentId: string | null; index: number }>;
type MixSelection = Readonly<{ nodeId: string; target: MixTarget }>;
type MixProposal = Pick<ReturnType<typeof CanvasEditProposeInputV1Schema.parse>, 'parentMessageRef' | 'localId'>;
export type DesignMixApplyInput = Readonly<{
    destination: DesignMixFrame;
    variants: readonly (DesignMixFrame & Readonly<{ selections: readonly MixSelection[] }>)[];
    instruction?: string;
    proposal?: MixProposal;
}>;

function mixWorkKey(pinned: DesignMixPinned) {
    return JSON.stringify([pinned.ref.serverId, pinned.ref.artifactId, pinned.revision.headerVersion, pinned.revision.bodyVersion]);
}

export function designMixPartKey(part: DesignMixPart) {
    return JSON.stringify([part.source && mixWorkKey(part.source), part.frameId, part.layerId]);
}

/** Targeted Mix uses the most-picked exact variant as the destination, with selection order breaking ties. */
export function designMixApplyInput(
    work: DesignWorkV1, pinned: DesignMixPinned, parts: readonly DesignMixPart[], prompt: string,
    options: Readonly<{
        workForSource?: (source: DesignMixPinned) => DesignWorkV1 | undefined;
        proposal?: MixProposal;
        proposalForDestination?: (destination: DesignMixFrame) => MixProposal | undefined;
    }> = {},
): DesignMixApplyInput | null {
    const groups = new Map<string, { source: DesignMixFrame; parts: DesignMixPart[] }>();
    for (const part of parts) {
        const frame = work.frames[part.frameId];
        const source = part.source ?? (frame && { ...pinned, frameId: part.frameId, frameRevision: frame.frameRevision });
        if (!source) return null;
        const key = JSON.stringify([mixWorkKey(source), source.frameId, source.frameRevision]);
        const group = groups.get(key);
        if (group) group.parts.push(part);
        else groups.set(key, { source, parts: [part] });
    }
    const [destinationGroup, ...sources] = [...groups.values()].sort((left, right) => right.parts.length - left.parts.length);
    if (!destinationGroup || !sources.length) return null;
    const destination = destinationGroup.source;
    const destinationWork = mixWorkKey(destination) === mixWorkKey(pinned) ? work : options.workForSource?.(destination);
    const frame = destinationWork?.frames[destination.frameId];
    if (!frame || frame.frameRevision !== destination.frameRevision) return null;
    const tree = frame.layerTree;
    const protectedLayers = new Set<string>();
    for (const { layerId } of destinationGroup.parts) {
        if (!Object.hasOwn(tree.nodes, layerId)) return null;
        protectedLayers.add(layerId);
        for (let parent = designLayerLocation(tree, layerId)?.parentId; parent; parent = designLayerLocation(tree, parent)?.parentId) {
            protectedLayers.add(parent);
        }
    }
    const byKey = new Map<string, string>();
    for (const [id, layer] of Object.entries(tree.nodes)) {
        const key = designMixComponentKey(layer);
        if (key && !byKey.has(key)) byKey.set(key, id);
    }
    for (const [key, id] of byKey) {
        if (protectedLayers.has(id)) byKey.delete(key);
    }
    let appended = frame.layerTree.roots.length;
    const variants = sources.map(({ source, parts: picked }) => ({
        ...source,
        selections: picked.map((part): MixSelection => {
            const key = part.componentKey ?? (part.source ? undefined : designMixComponentKey(work.frames[part.frameId]?.layerTree.nodes[part.layerId]));
            const match = key ? byKey.get(key) : undefined;
            if (key && match) byKey.delete(key);
            const target = match ? { kind: 'replace' as const, nodeId: match }
                : { kind: 'insert' as const, parentId: null, index: appended++ };
            return { nodeId: part.layerId, target };
        }),
    }));
    const instruction = prompt.trim();
    const proposal = options.proposalForDestination?.(destination) ?? options.proposal;
    return { destination, variants, ...(instruction ? { instruction } : {}), ...(proposal ? { proposal } : {}) };
}
