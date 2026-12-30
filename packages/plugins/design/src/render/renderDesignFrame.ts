/**
 * The isolated preview boundary for one design frame (plan M2).
 *
 * A renderer draws one `DesignFrameV1` into an open shadow root on its host element. The frame is the person's (or an
 * agent's) design, so it keeps its own type, tokens and CSS and inherits none of Happier's: `:host` resets every
 * inherited property, contains layout and paint, and is a size container so the design's container queries read the
 * frame, not the page around it. Tokens are the Work's `--sc-*` custom properties, declared on the frame root.
 *
 * Trust: the layer tree arrives parsed by `DesignLayerTreeV1Schema` (`artifacts/designMarkup.ts`), which owns the tag,
 * attribute and CSS allowlist. The renderer creates exactly what that tree names through `createElement` and
 * `setAttribute`, never through markup parsing, so nothing it draws can run script.
 *
 * Drawing is imperative and keyed: each layer id owns one DOM node for as long as it keeps its parent and tag. The
 * reducer returns structured clones, so every node is compared by value; DOM work is O(changed layers).
 */
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { designStylesheetDataUri } from './stylesheetDataUri.js';
import { DESIGN_FRAME_ATTRIBUTE, DESIGN_FRAME_BOX_SIZING_CSS } from './designFrameSizing.js';
import type { DesignLayerV1 } from '../artifacts/designMarkup.js';
import type { DesignPackageAssetV1 } from '../artifacts/designPackageV1.js';
import { DESIGN_BLOCK_BASE_ATTRIBUTE, DESIGN_LAYER_ATTRIBUTE, DESIGN_TARGET_ATTRIBUTE } from '../artifacts/designMarkup.js';
import {
  DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, designMediaAttributionChanged, designMediaCreditParts, readDesignUnsplashPhoto,
} from '../artifacts/designUnsplashPhoto.js';
import type { DesignFrameV1 } from '../artifacts/designWorkV1.js';
import { projectDesignFrameReferences, serializeDesignInlineStyles } from '../artifacts/designCode.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export { DESIGN_LAYER_ATTRIBUTE } from '../artifacts/designMarkup.js';

/** One offline font face of the Work: WOFF2 bytes from the Work's package, or an already-resolved blob URL. */
export type DesignFontFace = Readonly<{
  family: string;
  weight?: string;
  style?: string;
  unicodeRange?: string;
  bytes?: Uint8Array;
  url?: string;
}>;

export type DesignRenderInput = Readonly<{
  frame: DesignFrameV1;
  /** The viewport the frame is drawn at. */
  width: number;
  height: number;
  /** The active mode's tokens (`--sc-*` → value). */
  tokens?: Readonly<Record<string, string>>;
  fonts?: readonly DesignFontFace[];
  /** A mounted media snapshot can replace bytes while keeping the same layer and asset IDs. */
  assets?: ReadonlyMap<string, DesignPackageAssetV1>;
}>;

export type DesignRenderOptions = Readonly<{
  /** The element being edited inline: it and its content stay as the person is typing them until the edit ends. */
  skipLayerId?: string | null;
}>;

/** The frame's declarations take precedence over mode tokens and viewport defaults. */
export function designFrameRootStyles({ width, height, tokens, frame }: DesignRenderInput) {
  return { width: `${width}px`, height: `${height}px`, ...tokens, ...frame.styles };
}

/** The document's font registry (platform boundary: `document.fonts` and the `FontFace` constructor). */
export type DesignFontRegistry = Readonly<{
  set: Pick<FontFaceSet, 'add' | 'delete'>;
  FontFace: typeof FontFace;
}>;

export type DesignFrameRendererOptions = Readonly<{
  fonts?: DesignFontRegistry | null;
  /** The URL of a packaged image asset (a blob URL over the opened package), or `null` while it is unavailable. */
  resolveAsset?: (assetId: string) => string | null;
  useLinkedPhotoHotlinks?: boolean;
}>;

export type DesignFrameRenderer = Readonly<{
  render: (input: DesignRenderInput, options?: DesignRenderOptions) => void;
  /** The element drawn for an element layer, or `null` when it is not drawn. */
  layerElement: (layerId: string) => HTMLElement | SVGElement | null;
  /** The innermost drawn element layer on an event's composed path (hit-testing through the shadow root). */
  layerIdAt: (event: Event) => string | null;
  /** The closest prototype link on a drawn layer, if its destination exists in the current Work. */
  prototypeTargetAt: (event: Event, frames: Readonly<Record<string, DesignFrameV1>>) => string | null;
  /** The frame root inside the shadow root: the coordinate space of every layer. */
  frameRoot: () => HTMLElement;
  whenStylesReady: (signal: AbortSignal) => Promise<void>;
  dispose: () => void;
}>;

/** A media condition made only of width/height features, optionally after `screen` or `all`. */
const SIZE_MEDIA = /@media\s+(?:(?:only\s+)?(?:screen|all)\s+and\s+)?((?:\(\s*(?:(?:min-|max-)?(?:width|height)\s*[:<>=][^()]*|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[a-z]+|%)?\s*[<>]=?\s*(?:width|height)(?:\s*[<>]=?[^()]*)?)\s*\)\s*(?:and\s*)?)+)\{/giu;

/**
 * A frame's width queries mean the frame's width. The frame is drawn inside a page (the canvas, a card, the render
 * document), so a `@media (max-width: …)` rule would read that page; size media queries become container queries
 * against the frame host (a size container). Other media features (colour scheme, print, pointer) stay media.
 */
export function designFrameQueryCss(stylesheet: string): string {
  return stylesheet.replace(SIZE_MEDIA, (_rule, condition: string) => `@container ${condition.trim()} {`);
}

// `all: initial` leaves `color-scheme: normal`, which follows the app's `light dark` meta: in a dark app a design's
// uncoloured text would inherit white ink on the white paper. The paper is light in either appearance, so is its ink.
export const DESIGN_FRAME_ISOLATION_CSS = [
  ':host { all: initial; color-scheme: light; display: block; position: relative; contain: strict; overflow: clip; container-type: size; }',
  `[${DESIGN_FRAME_ATTRIBUTE}] { position: relative; overflow: clip; }`,
  DESIGN_FRAME_BOX_SIZING_CSS,
].join('\n');

type Drawn =
  | {
      kind: 'element';
      layer: Extract<DesignLayerV1, { kind: 'element' }>;
      node: HTMLElement | SVGElement;
      figure?: HTMLElement;
      parent: Node;
    }
  | {
      kind: 'text';
      layer: Extract<DesignLayerV1, { kind: 'text' }>;
      node: Text;
      parent: Node;
    };

function patchRecord(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
  remove: (key: string) => void,
  set: (key: string, value: string) => void,
) {
  if (before === after) return;
  for (const key in before)
    if (Object.hasOwn(before, key) && !Object.hasOwn(after, key)) remove(key);
  for (const key in after)
    if (Object.hasOwn(after, key) && before[key] !== after[key]) set(key, after[key]!);
}

function patchInlineStyles(node: HTMLElement | SVGElement, before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>) {
  if (before === after) return;
  const keys = Object.keys(after);
  const previous = Object.keys(before);
  if (previous.length === keys.length
    && previous.every((key, index) => keys[index] === key && before[key] === after[key])) return;
  // Replay the declaration list in authored order so a shorthand cannot overwrite a later longhand.
  // Written through cssText: the hosted page's policy refuses a style attribute set from a string.
  if (keys.length) node.style.cssText = serializeDesignInlineStyles(after);
  else node.removeAttribute('style');
}

const fontDigests = new WeakMap<Uint8Array, string>();

function fontKey(face: DesignFontFace): string {
  const { bytes } = face;
  let digest = bytes && fontDigests.get(bytes);
  if (bytes && digest === undefined) {
    digest = computeSha256HexDigest(bytes);
    fontDigests.set(bytes, digest);
  }
  return JSON.stringify([
    face.family,
    face.weight ?? '',
    face.style ?? '',
    face.unicodeRange ?? '',
    digest ?? face.url ?? '',
  ]);
}

type RegisteredDesignFont = { face: FontFace; users: number };
// FontFaceSet is document-scoped. The same font can serve several viewport renderers.
const registeredFonts = new WeakMap<DesignFontRegistry['set'], Map<string, RegisteredDesignFont>>();

/** Each consumer holds a reference to its faces for as long as it displays them. */
export function createDesignFontRegistration(doc: Document, fontRegistry: DesignFontRegistry | null =
  typeof FontFace === 'function' && doc.fonts ? { set: doc.fonts, FontFace } : null,
) {
  let fontKeys = new Set<string>();
  function updateFonts(faces: readonly DesignFontFace[] = []) {
    if (!fontRegistry) return;
    let registry = registeredFonts.get(fontRegistry.set);
    if (!registry) {
      if (faces.length === 0) return;
      registeredFonts.set(fontRegistry.set, registry = new Map());
    }
    const next = new Set<string>();
    for (const face of faces) {
      if (!face.bytes && !face.url) continue;
      const key = fontKey(face);
      if (next.has(key)) continue;
      next.add(key);
      if (fontKeys.has(key)) continue;
      const registered = registry.get(key);
      if (registered) {
        registered.users++;
        fontKeys.add(key);
        continue;
      }
      const source = face.bytes ? face.bytes.slice().buffer : `url(${JSON.stringify(face.url)})`;
      const descriptors: FontFaceDescriptors = {};
      if (face.weight) descriptors.weight = face.weight;
      if (face.style) descriptors.style = face.style;
      if (face.unicodeRange) descriptors.unicodeRange = face.unicodeRange;
      const fontFace = new fontRegistry.FontFace(
        face.family,
        source,
        descriptors,
      );
      fontRegistry.set.add(fontFace);
      registry.set(key, { face: fontFace, users: 1 });
      fontKeys.add(key);
      void fontFace.load().catch(() => undefined);
    }
    for (const key of fontKeys) {
      if (next.has(key)) continue;
      const registered = registry.get(key)!;
      if (--registered.users === 0) {
        fontRegistry.set.delete(registered.face);
        registry.delete(key);
      }
    }
    fontKeys = next;
  }
  return updateFonts;
}

/** The paper every frame is drawn on, in either appearance: a design's own tokens decide the rest. */
export const DESIGN_FRAME_PAPER = '#fff';

export function attachDesignFrameRenderer(
  host: HTMLElement,
  options: DesignFrameRendererOptions = {},
): DesignFrameRenderer {
  const doc = host.ownerDocument;
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const updateFonts = createDesignFontRegistration(doc, options.fonts);
  const resolveAsset = options.resolveAsset ?? (() => null);

  const isolation = doc.createElement('link');
  isolation.rel = 'stylesheet';
  isolation.setAttribute('data-sc-isolation', '');
  isolation.href = designStylesheetDataUri(DESIGN_FRAME_ISOLATION_CSS);
  const frameCss = doc.createElement('link');
  frameCss.rel = 'stylesheet';
  frameCss.setAttribute('data-sc-frame-css', '');
  frameCss.href = designStylesheetDataUri('');
  const root = doc.createElement('div');
  root.setAttribute(DESIGN_FRAME_ATTRIBUTE, '');
  shadow.replaceChildren(isolation, frameCss, root);

  const drawn = new Map<string, Drawn>();
  let previous: DesignRenderInput | null = null;
  let drawnTree: DesignFrameV1['layerTree'] | null = null;
  let rootStyles: Readonly<Record<string, string>> = {};
  let skip: string | null = null;
  // The element skipped in the last render: its subtree is redrawn from the tree once the inline edit ends.
  let skippedLast: string | null = null;

  function drawnLayerAt(event: Event, attribute: string): string | null {
    for (const target of event.composedPath()) {
      if (target === root || target === host) break;
      if (!(target instanceof Element)) continue;
      const id = target.getAttribute(DESIGN_LAYER_ATTRIBUTE);
      if (id === null || drawn.get(id)?.node !== target) continue;
      const value = attribute === DESIGN_LAYER_ATTRIBUTE ? id : target.getAttribute(attribute);
      if (value !== null) return value;
    }
    return null;
  }

  function setAssetSource(node: Element, assetId: string | undefined, imageUrl?: string) {
    const attribute = node.namespaceURI === SVG_NS && node.localName === 'image' ? 'href' : 'src';
    const url = imageUrl ?? (assetId === undefined ? null : resolveAsset(assetId));
    if (url === null) node.removeAttribute(attribute);
    else {
      if (node.getAttribute(attribute) !== url) node.setAttribute(attribute, url);
      if (imageUrl === undefined && assetId !== undefined && attribute === 'src' && node.localName === 'img') {
        (resolveAsset as { registerImage?: (id: string, image: HTMLImageElement) => void }).registerImage?.(
          assetId,
          node as HTMLImageElement,
        );
      }
    }
  }

  function create(id: string, layer: DesignLayerV1, parent: Node): Drawn {
    if (layer.kind === 'text') {
      const entry: Drawn = {
        kind: 'text',
        layer,
        node: doc.createTextNode(layer.text),
        parent,
      };
      drawn.set(id, entry);
      return entry;
    }
    const node =
      layer.namespace === 'svg'
        ? (doc.createElementNS(SVG_NS, layer.tag) as SVGElement)
        : doc.createElement(layer.tag);
    for (const [name, value] of Object.entries(layer.attributes)) {
      if (name !== DESIGN_BLOCK_BASE_ATTRIBUTE && name !== DESIGN_UNSPLASH_PHOTO_ATTRIBUTE) node.setAttribute(name, value);
    }
    node.setAttribute(DESIGN_LAYER_ATTRIBUTE, id);
    if (Object.keys(layer.styles).length) node.style.cssText = serializeDesignInlineStyles(layer.styles);
    const photo = readDesignUnsplashPhoto(layer);
    let figure: HTMLElement | undefined;
    // Keep editable SVG layers inside their SVG tree. The surrounding HTML can caption an entire image or SVG.
    const credit = (parent instanceof Element && parent.namespaceURI === SVG_NS) ? [] : designMediaCreditParts(layer, photo);
    if (credit.length > 0) {
      figure = doc.createElement('figure');
      figure.style.margin = '0';
      const caption = doc.createElement('figcaption');
      for (const { text, href } of credit) {
        if (href === undefined) caption.append(text);
        else {
          const link = doc.createElement('a');
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = text;
          caption.append(link);
        }
      }
      figure.append(node, caption);
    }
    const imageUrl = options.useLinkedPhotoHotlinks ? photo?.imageUrl : undefined;
    if (imageUrl) node.setAttribute('referrerpolicy', 'no-referrer');
    if (layer.assetId !== undefined) setAssetSource(node, layer.assetId, imageUrl);
    const entry: Drawn = { kind: 'element', layer, node, parent, ...(figure ? { figure } : {}) };
    drawn.set(id, entry);
    return entry;
  }

  function forget(id: string, parent?: Node) {
    const entry = drawn.get(id);
    if (!entry || (parent && entry.parent !== parent)) return;
    drawn.delete(id);
    if (entry.kind === 'element')
      for (const child of entry.layer.children) forget(child, entry.node);
  }

  /** Patch one drawn layer to `next`; returns false when the node cannot be reused (another kind, tag or namespace). */
  function patch(entry: Drawn, next: DesignLayerV1): boolean {
    if (entry.layer === next) return true;
    if (entry.kind === 'text') {
      if (next.kind !== 'text') return false;
      if (entry.layer.text !== next.text) entry.node.data = next.text;
      entry.layer = next;
      return true;
    }
    if (
      next.kind !== 'element' ||
      next.tag !== entry.layer.tag ||
      next.namespace !== entry.layer.namespace
    )
      return false;
    const before = entry.layer;
    if (designMediaAttributionChanged(before, next)) return false;
    const node = entry.node;
    patchRecord(
      before.attributes,
      next.attributes,
      (name) => { if (name !== DESIGN_LAYER_ATTRIBUTE && name !== DESIGN_BLOCK_BASE_ATTRIBUTE) node.removeAttribute(name); },
      (name, value) => { if (name !== DESIGN_LAYER_ATTRIBUTE && name !== DESIGN_BLOCK_BASE_ATTRIBUTE) node.setAttribute(name, value); },
    );
    patchInlineStyles(node, before.styles, next.styles);
    if (before.assetId !== next.assetId) setAssetSource(node, next.assetId);
    entry.layer = next;
    return true;
  }

  function reconcile(
    parent: Node,
    childIds: readonly string[],
    nodes: Readonly<Record<string, DesignLayerV1>>,
  ) {
    // Each child goes right after the one placed before it, read from the live DOM: a nested reconcile can move a later
    // sibling into an earlier child's subtree (Use as mask, a drop "inside"), so a saved cursor could be detached.
    let placed: ChildNode | null = null;
    const slot = () => (placed ? placed.nextSibling : parent.firstChild);
    for (const id of childIds) {
      const next = nodes[id];
      if (!next) continue;
      let entry = drawn.get(id);
      if (entry && id === skip && entry.parent === parent) {
        // The person is typing into this element: keep it exactly as it is, in its place.
        const placedNode = entry.kind === 'element' ? entry.figure ?? entry.node : entry.node;
        if (placedNode !== slot()) parent.insertBefore(placedNode, slot());
        placed = placedNode;
        continue;
      }
      if (entry && (entry.parent !== parent || !patch(entry, next))) {
        (entry.kind === 'element' ? entry.figure ?? entry.node : entry.node).remove();
        forget(id);
        entry = undefined;
      } else if (entry?.kind === 'element' && id === skippedLast) {
        // The inline edit ended: the browser rewrote this element's content, so its children are drawn again.
        for (const child of entry.layer.children) forget(child, entry.node);
        entry.node.replaceChildren();
      }
      if (!entry) entry = create(id, next, parent);
      const placedNode = entry.kind === 'element' ? entry.figure ?? entry.node : entry.node;
      if (placedNode !== slot()) parent.insertBefore(placedNode, slot());
      placed = placedNode;
      if (entry.kind === 'element' && next.kind === 'element')
        reconcile(entry.node, next.children, nodes);
    }
    // Anything after the last placed child is no longer a child here.
    for (let stale = slot(); stale; ) {
      const following: ChildNode | null = stale.nextSibling;
      stale.remove();
      stale = following;
    }
  }

  function dropRemoved(
    before: Readonly<Record<string, DesignLayerV1>>,
    after: Readonly<Record<string, DesignLayerV1>>,
  ) {
    for (const id of Object.keys(before))
      if (!Object.hasOwn(after, id)) forget(id);
  }



  return {
    render(input, renderOptions = {}) {
      skip = renderOptions.skipLayerId ?? null;
      const before = previous;
      if (before?.width !== input.width || before.height !== input.height
        || before.tokens !== input.tokens || before.frame.styles !== input.frame.styles) {
        const next = designFrameRootStyles(input);
        patchInlineStyles(root, rootStyles, next);
        rootStyles = next;
      }
      if (before?.fonts !== input.fonts) updateFonts(input.fonts);
      if (before?.frame.layerTree !== input.frame.layerTree || before?.frame.stylesheet !== input.frame.stylesheet
        || before?.frame.frameId !== input.frame.frameId) {
        // Same-document mask/filter/gradient references resolve inside this shadow root; one projection names them.
        const projected = projectDesignFrameReferences(input.frame);
        const css = designStylesheetDataUri(designFrameQueryCss(projected.stylesheet));
        if (frameCss.href !== css) frameCss.href = css;
        if (drawnTree) dropRemoved(drawnTree.nodes, projected.layerTree.nodes);
        drawnTree = projected.layerTree;
        reconcile(root, drawnTree.roots, drawnTree.nodes);
      } else if (drawnTree && skippedLast !== skip) {
        reconcile(root, drawnTree.roots, drawnTree.nodes);
      }
      if (before && before.assets !== input.assets) {
        for (const entry of drawn.values()) {
          if (entry.kind !== 'element' || entry.layer.assetId === undefined) continue;
          const { assetId } = entry.layer;
          if (before.assets?.get(assetId) === input.assets?.get(assetId)) continue;
          const imageUrl = options.useLinkedPhotoHotlinks ? readDesignUnsplashPhoto(entry.layer)?.imageUrl : undefined;
          setAssetSource(entry.node, assetId, imageUrl);
        }
      }
      skippedLast = skip;
      previous = input;
    },
    layerElement(layerId) {
      const entry = drawn.get(layerId);
      return entry?.kind === 'element' ? entry.node : null;
    },
    layerIdAt(event) {
      return drawnLayerAt(event, DESIGN_LAYER_ATTRIBUTE);
    },
    prototypeTargetAt(event, frames) {
      const destination = drawnLayerAt(event, DESIGN_TARGET_ATTRIBUTE);
      return destination !== null && Object.hasOwn(frames, destination) ? destination : null;
    },
    frameRoot: () => root,
    async whenStylesReady(signal) {
      signal.throwIfAborted();
      await Promise.all([isolation, frameCss].map(link => link.sheet ? undefined : new Promise<void>((resolve, reject) => {
        const listening = new AbortController();
        const finish = (error?: unknown) => {
          listening.abort();
          signal.removeEventListener('abort', abort);
          if (error === undefined) resolve();
          else reject(error);
        };
        const abort = () => finish(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        link.addEventListener('load', () => finish(), { signal: listening.signal });
        link.addEventListener('error', () => finish(new Error('The Design stylesheet could not be loaded.')), { signal: listening.signal });
      })));
    },
    dispose() {
      updateFonts();
      drawn.clear();
      previous = null;
      shadow.replaceChildren();
    },
  };
}
