/**
 * What the canvas editor shows, read from one `DesignWorkV1` (the scene owner, `artifacts/designWorkV1.ts`).
 *
 * Pure: no DOM, no React. Each function answers one question the chrome asks (which pages, where each frame sits on
 * the page, which rows the Layers body draws, which colours and styles the selection carries), so the Studio, the
 * Details pane and the phone sheets read the same answers.
 */
import { designElementName, designElementText, designLayerName } from '../../artifacts/designLayerNames.js';
export { designLayerName } from '../../artifacts/designLayerNames.js';
import type { DesignLayerTreeV1, DesignLayerV1 } from '../../artifacts/designMarkup.js';
import { DEFAULT_DESIGN_BREAKPOINTS, type DesignBreakpointProjection } from '../../artifacts/designSystemV1.js';
import {
  designLayerLocation,
  isUntouchedDesignStarterFrame,
  type DesignFrameV1,
  type DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { designLayerMask } from './designLayerCommands.js';
import { say } from '../designText.js';

type ElementLayer = Extract<DesignLayerV1, { kind: 'element' }>;
/** A layer's effective styles; callers pass the cascade (`inlineDesignCascade`) to read class rules too. */
export type DesignStylesOf = (layerId: string, layer: ElementLayer) => Readonly<Record<string, string>>;
const inlineStyles: DesignStylesOf = (_id, layer) => layer.styles;
export type DesignViewport = Readonly<{
  id: string;
  name: string;
  width: number;
  height: number;
  /** Came with one frame, so only that frame draws at it. */
  frameOnly?: true | undefined;
}>;

export type DesignPageSummary = Readonly<{
  id: string;
  title: string;
  frameCount: number;
}>;

/** Root scene nodes are the Work's pages. */
export function designPages(work: DesignWorkV1): readonly DesignPageSummary[] {
  return work.roots.map((id) => ({
    id,
    title: work.nodes[id]?.title ?? '',
    frameCount: frameIdsUnder(work, id).length,
  }));
}

export function frameIdsUnder(
  work: DesignWorkV1,
  nodeId: string,
): readonly string[] {
  const out: string[] = [];
  const visit = (id: string) => {
    const node = work.nodes[id];
    if (!node) return;
    if (node.kind === 'frame') out.push(id);
    for (const child of node.children) visit(child);
  };
  visit(nodeId);
  return out;
}

export type DesignReviewAlbumPhoto = Readonly<{ frameId: string; nodeId: string; title: string }>;

/** A set of photos: every frame is a single bound picture. The frame a new design starts with doesn't count while nobody has used it. */
export function readDesignReviewAlbum(work: DesignWorkV1): readonly DesignReviewAlbumPhoto[] | undefined {
  const frameIds = work.roots.flatMap(id => frameIdsUnder(work, id)).filter(id => !isUntouchedDesignStarterFrame(work.frames[id]!));
  if (frameIds.length < 2) return undefined;
  const photos: DesignReviewAlbumPhoto[] = [];
  for (const frameId of frameIds) {
    const { roots, nodes } = work.frames[frameId]!.layerTree;
    const nodeId = roots[0];
    if (roots.length !== 1 || nodeId === undefined) return undefined;
    const layer = nodes[nodeId];
    if (layer?.kind !== 'element' || layer.namespace !== 'html' || layer.tag !== 'img'
      || layer.assetId === undefined || layer.children.length !== 0) return undefined;
    photos.push({ frameId, nodeId, title: work.nodes[frameId]!.title });
  }
  return photos;
}

function breakpointViewport(width: number, id = `bp-${width}`): DesignViewport {
  return {
    id,
    name: width >= 1024 ? say('plugins.design.ui.desktop', 'Desktop') : width >= 600 ? say('plugins.design.ui.tablet', 'Tablet') : say('plugins.design.ui.mobile', 'Mobile'),
    width,
    height: width >= 1024 ? 900 : width >= 600 ? 1024 : 844,
  };
}

/** Use explicit viewports when available, or draw at the inherited breakpoints. Personal widths are view-only. */
export function designViewports(work: DesignWorkV1, projection?: DesignBreakpointProjection): readonly DesignViewport[] {
  const viewports = work.viewports.length
    ? [...work.viewports]
    : (projection?.breakpoints ?? work.breakpoints ?? DEFAULT_DESIGN_BREAKPOINTS).map(width => breakpointViewport(width));
  for (const width of projection?.personalBreakpoints ?? []) {
    if (viewports.some(viewport => viewport.width === width)) continue;
    let id = `bp-${width}`;
    for (let suffix = 2; viewports.some(viewport => viewport.id === id); suffix++) id = `bp-${width}-${suffix}`;
    viewports.push(breakpointViewport(width, id));
  }
  return viewports;
}

/** The sizes one frame draws at: its own, or every size of the Work that did not come with another frame. */
export function designFrameViewports(
  work: DesignWorkV1, frameId: string, viewports: readonly DesignViewport[] = designViewports(work),
): readonly DesignViewport[] {
  const id = work.frames[frameId]?.viewportId;
  const own = id === undefined ? undefined : viewports.find(viewport => viewport.id === id);
  if (own) return [own];
  const shared = viewports.filter(viewport => !viewport.frameOnly);
  return shared.length ? shared : viewports;
}

/** The size itself, for every frame. */
export function designViewportSize({ frameOnly: _, ...size }: DesignWorkV1['viewports'][number]): DesignWorkV1['viewports'][number] {
  return size;
}

/** Add a size for one new frame: frames that follow the Work's sizes keep theirs. The first size is the Work's own. */
export function designWithFrameViewport(viewports: DesignWorkV1['viewports'],
  viewport: DesignWorkV1['viewports'][number]): DesignWorkV1['viewports'] {
  return designWithFrameViewports(viewports, [viewport]);
}

export function designWithFrameViewports(viewports: DesignWorkV1['viewports'],
  additions: readonly DesignWorkV1['viewports'][number][]): DesignWorkV1['viewports'] {
  return [...viewports, ...additions.map((viewport, index) => ({
    ...designViewportSize(viewport), ...(viewports.length + index ? { frameOnly: true as const } : {}),
  }))];
}

/** Materialize viewer widths for each consumer of the same opened Work. */
export function designWorkWithEffectiveViewports(work: DesignWorkV1, projection?: DesignBreakpointProjection): DesignWorkV1 {
  if (!projection) return work;
  const viewports = designViewports(work, projection);
  if (viewports.length === work.viewports.length && viewports.every((viewport, index) => viewport === work.viewports[index])) {
    return work;
  }
  return { ...work, viewports: [...viewports] };
}

/** One frame drawn at one viewport, placed on the page in design pixels. */
export type DesignFramePlacement = Readonly<{
  key: string;
  frameId: string;
  title: string;
  viewport: DesignViewport;
  /** Drawn at every viewport of the Work (one layer tree, edits land in each); false for an independent scene. */
  linked: boolean;
  /** The first placement of a linked frame (its label names the frame; its twins name only the viewport). */
  primary: boolean;
  x: number;
  y: number;
}>;

/** Page layout: linked viewports of one frame sit side by side, then each independent scene, left to right. */
export const DESIGN_PAGE_LAYOUT = Object.freeze({ twinGap: 40, sceneGap: 120, slotWidth: 300, slotHeight: 340 });

/** The `+ Add viewport` slot after a linked group (design pixels). */
export type DesignAddViewportSlot = Readonly<{ frameId: string; x: number; y: number; width: number; height: number }>;

export function designFramePlacements(
  work: DesignWorkV1,
  pageId: string,
  projection?: DesignBreakpointProjection,
): readonly DesignFramePlacement[] {
  const viewports = designViewports(work, projection);
  const placements: DesignFramePlacement[] = [];
  let x = 0;
  for (const frameId of frameIdsUnder(work, pageId)) {
    const frame = work.frames[frameId];
    if (!frame) continue;
    const title = work.nodes[frameId]?.title ?? frameId;
    const at = designFrameViewports(work, frameId, viewports);
    const fixed = frame.viewportId !== undefined && at[0]?.id === frame.viewportId;
    at.forEach((viewport, index) => {
      if (index > 0) x += DESIGN_PAGE_LAYOUT.twinGap;
      placements.push({
        key: `${frameId}:${viewport.id}`,
        frameId,
        title,
        viewport,
        linked: !fixed && at.length > 1,
        primary: index === 0,
        x,
        y: 0,
      });
      x += viewport.width;
    });
    if (!fixed && at.length > 1) x += DESIGN_PAGE_LAYOUT.twinGap + DESIGN_PAGE_LAYOUT.slotWidth;
    x += DESIGN_PAGE_LAYOUT.sceneGap;
  }
  return placements;
}

/** Where each linked group's `+ Add viewport` slot sits: right after its last viewport. */
export function designAddViewportSlots(placements: readonly DesignFramePlacement[]): readonly DesignAddViewportSlot[] {
  const last = new Map<string, DesignFramePlacement>();
  for (const placement of placements) if (placement.linked) last.set(placement.frameId, placement);
  return [...last.values()].map((placement) => ({
    frameId: placement.frameId,
    x: placement.x + placement.viewport.width + DESIGN_PAGE_LAYOUT.twinGap,
    y: 0,
    width: DESIGN_PAGE_LAYOUT.slotWidth,
    height: DESIGN_PAGE_LAYOUT.slotHeight,
  }));
}

export type DesignLayerGlyph =
  | 'frame'
  | 'text'
  | 'autoV'
  | 'autoH'
  | 'component'
  | 'image'
  | 'vector'
  | 'box';
export type DesignLayerRow = Readonly<{
  id: string;
  depth: number;
  name: string;
  glyph: DesignLayerGlyph;
  expandable: boolean;
  expanded: boolean;
  /** Drawn through the mask in the row above it. */
  masked?: true;
}>;

function elementChildren(
  frame: DesignFrameV1,
  layer: ElementLayer,
): readonly string[] {
  return layer.children.filter(
    (id) => frame.layerTree.nodes[id]?.kind === 'element',
  );
}

function hasElementChild(frame: DesignFrameV1, layer: ElementLayer): boolean {
  const { nodes } = frame.layerTree;
  for (let i = 0; i < layer.children.length; i += 1) {
    if (nodes[layer.children[i]!]?.kind === 'element') return true;
  }
  return false;
}

/** Name a changed layer independently of the text that changed. */
export function designLayerRoleName(tree: DesignLayerTreeV1, layerId: string): string {
  const layer = tree.nodes[layerId];
  return layer?.kind === 'element' ? designElementName(layer, null) : say('plugins.design.ui.text', 'Text');
}

function glyphOfElement(
  layerId: string,
  layer: ElementLayer,
  hasText: boolean,
  stylesOf: DesignStylesOf,
): DesignLayerGlyph {
  if (layer.attributes['data-component']) return 'component';
  if (layer.tag === 'img') return 'image';
  if (layer.namespace === 'svg') return 'vector';
  if (hasText) return 'text';
  const styles = stylesOf(layerId, layer);
  if (styles.display === 'flex' || styles.display === 'inline-flex') {
    return styles['flex-direction']?.startsWith('column')
      ? 'autoV'
      : 'autoH';
  }
  return 'box';
}

export function designLayerGlyph(
  frame: DesignFrameV1,
  layerId: string,
  layer: ElementLayer,
  stylesOf: DesignStylesOf = inlineStyles,
): DesignLayerGlyph {
  return glyphOfElement(layerId, layer, designElementText(frame, layer) !== null, stylesOf);
}

const GLYPH_KIND: Readonly<Record<DesignLayerGlyph, string>> = {
  frame: say('plugins.design.ui.frame', 'Frame'),
  box: say('plugins.design.ui.frame', 'Frame'),
  autoV: say('plugins.design.ui.frame', 'Frame'),
  autoH: say('plugins.design.ui.frame', 'Frame'),
  text: say('plugins.design.ui.text', 'Text'),
  image: say('plugins.design.ui.image', 'Image'),
  vector: say('plugins.design.ui.vector', 'Vector'),
  component: say('plugins.design.ui.component', 'Component'),
};

/**
 * The Inspector header's line under a layer's name: what the layer is, then how it lays out its children or where it
 * sits ("Text · in Hero", "Frame · vertical auto layout", a top layer by its frame's title).
 */
export function designLayerFacts(
  frame: DesignFrameV1,
  layerId: string,
  frameTitle: string,
  stylesOf: DesignStylesOf = inlineStyles,
): Readonly<{ glyph: DesignLayerGlyph; text: string }> | null {
  const layer = frame.layerTree.nodes[layerId];
  if (layer?.kind !== 'element') return null;
  const glyph = designLayerGlyph(frame, layerId, layer, stylesOf);
  const parentId = designLayerLocation(frame.layerTree, layerId)?.parentId ?? null;
  const where = glyph === 'autoV' ? say('plugins.design.ui.verticalAutoLayout', 'vertical auto layout')
    : glyph === 'autoH' ? say('plugins.design.ui.horizontalAutoLayout', 'horizontal auto layout')
      : parentId === null ? frameTitle : say('plugins.design.ui.in2', 'in {value}', { value: designLayerName(frame, parentId) });
  return { glyph, text: `${GLYPH_KIND[glyph]} · ${where}` };
}

/**
 * A hidden svg that only holds `<defs>` (the Color grading filter holder) draws nothing and is edited from the layer it
 * grades, so it is not a row people arrange.
 */
function definitionsHolder(frame: DesignFrameV1, layer: ElementLayer) {
  return (
    layer.namespace === 'svg' &&
    layer.tag === 'svg' &&
    layer.attributes['aria-hidden'] === 'true' &&
    layer.children.length > 0 &&
    layer.children.every((id) => {
      const child = frame.layerTree.nodes[id];
      return child?.kind !== 'element' || child.tag === 'defs';
    })
  );
}

/** Paint servers and filters are edited from the layer that uses them. */
const DEFINITION_TAGS = /^(?:filter|clipPath|linearGradient|radialGradient)$/u;

/** The Layers body's rows for one frame: element layers in tree order, collapsed subtrees left out. */
export function designLayerRows(
  frame: DesignFrameV1,
  expanded: ReadonlySet<string>,
  stylesOf: DesignStylesOf = inlineStyles,
): readonly DesignLayerRow[] {
  const rows: DesignLayerRow[] = [];
  const masked = new Set<string>();
  const visit = (id: string, depth: number) => {
    const layer = frame.layerTree.nodes[id];
    if (layer?.kind !== 'element') return;
    // Of the definitions, only a mask's own layer is something people arrange: it sits above the layer it masks.
    if (layer.tag === 'defs' || definitionsHolder(frame, layer)) {
      for (const child of layer.children) visit(child, depth);
      return;
    }
    if (layer.tag === 'mask') {
      for (const sourceId of layer.children) {
        const mask = designLayerMask(frame.layerTree, sourceId);
        if (!mask) continue;
        masked.add(mask.targetId);
        visit(sourceId, depth);
      }
      return;
    }
    if (DEFINITION_TAGS.test(layer.tag)) return;
    if (masked.has(id)) depth += 1;
    const text = designElementText(frame, layer);
    const open = expanded.has(id);
    const children = text === null && open ? elementChildren(frame, layer) : null;
    const expandable = text === null && (children !== null ? children.length > 0 : hasElementChild(frame, layer));
    rows.push({
      id,
      depth,
      name: designElementName(layer, text),
      glyph: glyphOfElement(id, layer, text !== null, stylesOf),
      expandable,
      expanded: open,
      ...(masked.has(id) ? { masked: true } : {}),
    });
    if (children !== null) for (const child of children) visit(child, depth + 1);
  };
  for (const id of frame.layerTree.roots) visit(id, 0);
  return rows;
}

/** The ids from a root down to a layer (to open its ancestors when it is selected on the canvas). */
export function designLayerPath(
  frame: DesignFrameV1,
  layerId: string,
): readonly string[] {
  const path = [layerId];
  const seen = new Set<string>([layerId]);
  let at = designLayerLocation(frame.layerTree, layerId)?.parentId ?? null;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    path.push(at);
    at = designLayerLocation(frame.layerTree, at)?.parentId ?? null;
  }
  path.reverse();
  return path;
}

const COLOR_PROPERTIES = [
  'color',
  'background',
  'background-color',
  'border-color',
  'outline',
  'fill',
  'stroke',
  'border',
  'box-shadow',
];
const TOKEN_REFERENCE = /var\(\s*(--sc-[a-zA-Z0-9_-]+)\s*(?:,[^)]*)?\)/gu;
const RAW_COLOR =
  /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^)]*\)/gu;

export type DesignSelectionColor = Readonly<{
  value: string;
  token: string | null;
  uses: number;
}>;

/**
 * The colours a selection carries (itself and everything inside it): bound tokens by name, raw colours by value, most
 * used first. A raw colour is what `Make token` turns into a token.
 */
export function designSelectionColors(
  frame: DesignFrameV1,
  layerId: string,
  stylesOf: DesignStylesOf = inlineStyles,
): readonly DesignSelectionColor[] {
  const counts = new Map<
    string,
    { value: string; token: string | null; uses: number }
  >();
  const add = (key: string, token: string | null) => {
    const entry = counts.get(key);
    if (entry) entry.uses += 1;
    else counts.set(key, { value: key, token, uses: 1 });
  };
  const visit = (id: string) => {
    const layer = frame.layerTree.nodes[id];
    if (layer?.kind !== 'element') return;
    const styles = stylesOf(id, layer);
    for (const property of COLOR_PROPERTIES) {
      const value = styles[property];
      if (!value) continue;
      let rawSource = value;
      if (value.includes('var(')) {
        for (const match of value.matchAll(TOKEN_REFERENCE))
          add(match[1]!, match[1]!);
        rawSource = value.replace(TOKEN_REFERENCE, '');
      }
      if (rawSource.includes('#') || rawSource.includes('(')) {
        for (const match of rawSource.matchAll(RAW_COLOR))
          add(match[0].toUpperCase(), null);
      }
    }
    for (const child of layer.children) visit(child);
  };
  visit(layerId);
  return [...counts.values()].sort(
    (a, b) =>
      Number(a.token === null) - Number(b.token === null) || b.uses - a.uses,
  );
}

/** Properties a Style control owns (Layout, Fill, Border, Radius · Effects); everything else is shown as CSS. */
const OWNED_STYLE = new Set([
  'display',
  'flex-direction',
  'flex-wrap',
  'align-items',
  'justify-content',
  'gap',
  'row-gap',
  'column-gap',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'padding-block',
  'padding-inline',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'background',
  'background-color',
  'border',
  'border-color',
  'border-width',
  'border-style',
  'border-radius',
  'box-shadow',
  'opacity',
  'color',
]);

/** Agent-written CSS no Style control owns, kept as CSS so nothing an agent wrote is invisible. */
export function designOtherStyles(
  frame: DesignFrameV1,
  layerId: string,
  stylesOf: DesignStylesOf = inlineStyles,
  /** The properties further Style controls show for these values (the Effects model's `designEffectStyleProperties`). */
  shownElsewhere: (styles: Readonly<Record<string, string>>) => ReadonlySet<string> = () => new Set(),
): readonly Readonly<{ property: string; value: string }>[] {
  const layer = frame.layerTree.nodes[layerId];
  if (layer?.kind !== 'element') return [];
  const styles = stylesOf(layerId, layer);
  const shown = shownElsewhere(styles);
  return Object.entries(styles)
    .filter(([property]) => !OWNED_STYLE.has(property) && !shown.has(property))
    .map(([property, value]) => ({ property, value }));
}

/** How many layers bind the token, a frame's own surface among them, and on how many frames. */
export function designTokenUse(work: DesignWorkV1, token: string, stylesOf: (frameId: string) => DesignStylesOf = () => inlineStyles): Readonly<{ layers: number; frames: number }> {
  const binds = (values: Readonly<Record<string, string>>) => Object.values(values).some((value) =>
    [...value.matchAll(TOKEN_REFERENCE)].some((match) => match[1] === token));
  const perFrame = Object.entries(work.frames).map(([frameId, frame]) => {
    const layerStyles = stylesOf(frameId);
    return Number(binds(frame.styles)) + Object.entries(frame.layerTree.nodes).filter(([layerId, layer]) =>
      layer.kind === 'element' && (binds(layerStyles(layerId, layer)) || binds(layer.attributes))).length;
  });
  return { layers: perFrame.reduce((sum, uses) => sum + uses, 0), frames: perFrame.filter((uses) => uses > 0).length };
}

/** `--sc-primary` → `--primary`: tokens read in the shadcn names people and agents use. */
export function designTokenLabel(token: string): string {
  return token.replace(/^--sc-/u, '--');
}

/** A value as the Inspector shows it: every bound token (`var(--sc-card)`) reads by its name (`--card`). */
export function designTokenText(value: string): string {
  return value.replace(/var\(\s*--sc-([a-zA-Z0-9_-]+)\s*\)/gu, '--$1');
}

/** The inverse for a typed value: a name of one of the Work's tokens (`--card`) writes its binding (`var(--sc-card)`). */
export function designTokenBinding(value: string, tokens: Readonly<Record<string, string>>): string {
  return value.replace(/(^|[\s,(])--([a-zA-Z0-9_-]+)(?=$|[\s,)])/gu, (match, lead: string, name: string) =>
    `--sc-${name}` in tokens ? `${lead}var(--sc-${name})` : match);
}

const RGB_COLOR = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/iu;
const hex2 = (value: number) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0').toUpperCase();

export function designRgbColor(value: string): { hex: string; opacity: number } | undefined {
  const rgb = RGB_COLOR.exec(value.trim());
  if (!rgb) return undefined;
  const [, r, g, b, alpha, percent] = rgb;
  return {
    hex: `#${hex2(Number(r))}${hex2(Number(g))}${hex2(Number(b))}`,
    opacity: alpha === undefined ? 100 : Math.round(percent ? Number(alpha) : Number(alpha) * 100),
  };
}

/** How a colour value reads in the Inspector: `#RRGGBB`, with ` · NN%` when it is see-through; other notations as written. */
export function designColorLabel(value: string): string {
  const trimmed = value.trim();
  if (/^#[0-9a-f]{3,8}$/iu.test(trimmed)) return trimmed.toUpperCase();
  const rgb = designRgbColor(trimmed);
  if (!rgb) return trimmed;
  const { hex, opacity } = rgb;
  return opacity >= 100 ? hex : `${hex} · ${opacity}%`;
}

/** The mode a work opens in: the one matching the app's appearance when the work has it, else its first mode. */
export function designDefaultModeId(work: DesignWorkV1, appearance: 'light' | 'dark' | undefined): string | null {
  const matching = appearance ? work.themeModes.find((mode) => mode.kind === appearance) : undefined;
  return (matching ?? work.themeModes[0])?.id ?? null;
}

/** The common widths Add viewport offers, in order; the first one the work is not drawn at is added. */
const NEXT_VIEWPORTS = [
  { width: 768, height: 1024, name: say('plugins.design.ui.tablet', 'Tablet') },
  { width: 1024, height: 768, name: say('plugins.design.ui.laptop', 'Laptop') },
  { width: 1280, height: 800, name: say('plugins.design.ui.desktop', 'Desktop') },
  { width: 1920, height: 1080, name: say('plugins.design.ui.wide', 'Wide') },
] as const;

/** The next common width the canvas does not already draw at. */
export function designNextViewport(work: DesignWorkV1): DesignViewport {
  const current = designViewports(work);
  const taken = new Set(current.filter((viewport) => !viewport.frameOnly).map((viewport) => viewport.width));
  const next = NEXT_VIEWPORTS.find((candidate) => !taken.has(candidate.width))
    ?? { width: Math.max(...taken) + 160, height: 1024, name: say('plugins.design.ui.custom', 'Custom') };
  let id = `vp-${next.width}`;
  for (let n = 2; current.some((viewport) => viewport.id === id); n++) id = `vp-${next.width}-${n}`;
  return { id, ...next };
}
