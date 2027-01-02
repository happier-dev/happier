/**
 * The Session transcript card for a generated design result.
 *
 * B (Session transcript): a tab per design, named by its idea, with its one-line hypothesis; a fixed 420 px live preview, so
 * drawing, failing, selecting and a Mix preview never reflow the transcript; and one foot for what the person is doing:
 * Refine, Select parts and Implement, the two ways to use selected parts, or the Mix preview's own actions.
 * A renders a strip of live thumbnails.
 * Previews draw through the same frame renderer as the canvas, scaled, so the card and Details show the same design.
 * The card owns no data: every state arrives in its props, and every press is a callback.
 */
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type MouseEventHandler, type ReactNode } from 'react';

import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { Button, FlowSheet, ModalCardFooterActions, resolveHappierViewportClass } from '@happier-dev/plugin-ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { isHappierCoarsePrimaryPointer } from '@happier-dev/plugin-ui/environment';

import { DesignStylesheet } from './DesignStylesheet.js';
import { designLayerLockFor, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import {
  attachDesignFrameRenderer,
  DESIGN_FRAME_PAPER,
  type DesignFontFace,
  type DesignFrameRenderer,
} from '../render/renderDesignFrame.js';
import { DESIGN_EDITOR_CSS } from './editor/designEditorCss.js';
import { DESIGN_EDITOR_PARTS_CSS } from './editor/designEditorParts.js';
import { DesignMenu, DesignOverflowMenu } from './editor/DesignMenu.js';
import { DESIGN_SWITCH_CSS, DesignSwitch, moveSegmentedChoice } from './editor/designEffectControls.js';
import { readDesignImageHistogram } from './editor/designHistogram.js';
import { DesignIcon, type DesignIconName } from './editor/designIcons.js';
import {
  designMixCounts,
  designMixPart,
  designMixPartKey,
  type DesignMixPart,
  type DesignMixPinned,
} from './editor/designNavigation.js';
import { designFrameViewports, designViewports, type DesignViewport } from './editor/designWorkProjection.js';
import { resolveDesignFrameModeId, resolveDesignRenderScene, sameDesignRenderSceneView, type DesignRenderSceneView } from '../render/resolveDesignRenderScene.js';
import { say, sayCount, inSentence } from './designText.js';
import { sayNodes } from './designTextNodes.js';
import type { DesignPanelVisitorReach } from '../workflows/designPanelVisitorTest.js';
import { designPanelReviewBasisDisclosure, type DesignPanelImproveReviewBasis } from '../workflows/designPanelResults.js';

export type DesignPanelPreview = Readonly<{
  work: DesignWorkV1;
  resolveAsset?: (assetId: string) => string | null;
  fonts?: readonly DesignFontFace[];
}>;

export type DesignPanelVariant = Readonly<{
  id: string;
  index: number;
  title: string;
  /** The idea this design tests, in one line. */
  hypothesis?: string;
  frameId?: string;
  selectionPin?: DesignMixPinned;
  /** `queued` hasn't started; `unopenable` was saved, but its exact revision couldn't be read. */
  status: 'queued' | 'building' | 'ready' | 'failed' | 'unopenable' | 'history-unavailable';
  /** The step waiting for the person's approval. */
  awaitingApproval?: 'start' | 'save';
  /** Why a variant paused, failed, or couldn't be opened, as its owner said it. */
  error?: string;
  /** A failed improve round that was drawn, but not reviewed. */
  reviewFailed?: true;
  /** The model that drew it (multi-model Workflow runs only). */
  model?: string;
  /** Set once the person has a revision of their own; `showing` says which of the two the preview draws. */
  refinement?: Readonly<{ revision: number; changes?: number; showing: 'refined' | 'drawn' }>;
  /** The design review of this design, when one ran. */
  review?: DesignPanelReview;
  /** What people and their agents wrote on this design: how many, and the newest one. */
  comments?: Readonly<{ count: number; author: string; text: string }>;
}> & Partial<DesignPanelPreview>;

/** A note the review left on the design; `anchor` pins it to a part of the frame it judged. */
export type DesignPanelReviewNote = Readonly<{ id: string; text: string; anchor?: Readonly<{ frameId: string; nodeId: string }> }>;

export type DesignPanelReview = Readonly<{
  /** `structure`: nothing could render the design, so the review read its markup. */
  basis: DesignPanelImproveReviewBasis;
  /** The Machine that had no renderer. */
  machine?: string;
  /** The review's choice between rounds, in its own words. */
  verdict?: string;
  notes: readonly DesignPanelReviewNote[];
  /** The design as the Judge saw it: the drawing with its size and theme. */
  scene?: DesignRenderSceneView & Readonly<{ work: DesignWorkV1; viewportId: string }>;
}>;

/** A Keep improving run: one design, its rounds as the tabs. */
export type DesignPanelRounds = Readonly<{
  /** The design the rounds improve. */
  name: string;
  /** While a round runs: what it is doing, and Stop. Nothing else edits the design meanwhile. */
  running?: Readonly<{ text: string; onStop: () => void }>;
  paused?: string;
  /** Who started it and how, once, above the card. */
  started?: Readonly<{ text: string; detail: string }>;
  /** How it ended, once, under the card. */
  ended?: Readonly<{ tone: 'done' | 'stopped' | 'failed'; text: string; detail?: string }>;
  onStop?: () => void;
}>;

/** A Mix before anything is saved: the exact copy, drawn as its own tab. */
export type DesignPanelMix = DesignPanelPreview & Readonly<{
  frameId: string;
  /** The design the parts go into. */
  destination: string;
  /** The parts that were copied in from the other designs. */
  parts: readonly DesignMixPart[];
  busy?: boolean;
  onBack: () => void;
  outcome?: 'applied' | 'proposed';
  onApply?: () => void;
  /** In somebody else's design: ask instead of saving. */
  onPropose?: () => void;
  onImplement?: () => void;
}>;

export type DesignPanelSelecting = Readonly<{
  onToggle?: (part: DesignMixPart) => void;
  onRemove?: (part: DesignMixPart) => void;
  onCancel: () => void;
  onMix: () => void;
  onExplore: () => void;
  /** Mix checked the parts and one can't be copied exactly; the selection stays. */
  refusal?: Readonly<{ part: string; reason: string; onRemove: () => void }>;
}>;

export type DesignPanelNotice = Readonly<{ tone: 'done' | 'waiting' | 'failed'; text: string; action?: Readonly<{ label: string; onPress: () => void }> }>;

export type DesignPanelCardProps = Readonly<{
  /** A shared Work for variants authored in one document. Panel runs supply a Work per ready variant. */
  work?: DesignWorkV1;
  title: string;
  variants: readonly DesignPanelVariant[];
  density: 'A' | 'B';
  /** The variant in focus on the transcript card. */
  focusVariantId: string;
  onFocusVariant: (variantId: string) => void;
  mixParts?: readonly DesignMixPart[];
  resolveAsset?: (assetId: string) => string | null;
  onOpenInDetails: (variantId: string) => void;
  onImplement: (variantId: string) => void | Promise<void>;
  /** These designs become versions of a page that visitors try: they are built together, not one by one. */
  visitorTest?: boolean;
  /** How the designs get to visitors, and the Agent's sentence about it while its own choice stands. */
  reach?: DesignPanelVisitorReach;
  reachReason?: string;
  /** How many designs the page can take, when these are more. */
  pagePlaces?: number;
  onReach?: (reach: DesignPanelVisitorReach) => void;
  /** Builds every ready design; absent while one is still being drawn. */
  onBuildThese?: () => void | Promise<void>;
  onRefine?: (variantId: string) => void;
  /** Starts selecting, from a part when one was pressed; `selecting` is set while the preview is a picker over `mixParts`. */
  onSelectToMix?: (part?: DesignMixPart) => void;
  /** Keep a part unchanged, or let it change again. */
  onLockPart?: (variantId: string, part: DesignMixPart, locked: boolean) => void;
  /** Opens the design's comment composer at a part, addressed to the agent or to the discussion. */
  onFeedbackPart?: (variantId: string, part: DesignMixPart, audience: 'agent' | 'discussion') => void;
  partPresentation?: Pick<RenderContext, 'hostApi' | 'surface'>;
  /** Feedback on the whole design, without a new round: the same composer, about the frame the card shows. */
  onFeedback?: (variantId: string) => void;
  selecting?: DesignPanelSelecting;
  mix?: DesignPanelMix;
  onRegenerate?: () => void;
  onRestoreTurn?: () => void;
  onRetry?: (variantId: string) => void;
  onOpenAgain?: (variantId: string) => void;
  /** Stops a round that is still drawing. */
  onStop?: () => void;
  /** The round this card shows. */
  round?: Readonly<{ number: number; onOpenPrevious?: () => void }>;
  /** Keep improving the design in view: the review head's link and the first item in "…". */
  onKeepImproving?: (variantId: string) => void;
  /** This card is a Keep improving run; its variants are the design's rounds. */
  rounds?: DesignPanelRounds;
  /** Another round from here; `active` while its badge is in the composer. */
  explore?: Readonly<{ active: boolean; onOpen: () => void }>;
  onShowDrawn?: (variantId: string, drawn: boolean) => void;
  /** Refine found a newer revision than the one on screen. */
  stale?: Readonly<{ detail?: string; onRefineLatest: () => void; onCancel: () => void }>;
  /** The round's request did not fit. */
  tooLarge?: Readonly<{ editBrief: boolean; onEdit: () => void; mixed: boolean }>;
  /** What the last press did, once, under the card. */
  notice?: DesignPanelNotice;
  /** The app's appearance: previews open in the matching mode when the work has one. */
  appearance?: 'light' | 'dark';
  /** Selecting parts inside Details: the preview takes the pane's height, and nothing opens Details again. */
  inDetails?: boolean;
}>;

export type DesignImageResolver = ((assetId: string) => string | null) & Readonly<{
  clear: () => void;
  /** Registers a mounted canvas `<img>` so histogram sampling reuses its decoded bitmap without a second decode. */
  registerImage: (assetId: string, image: HTMLImageElement) => void;
  /** Samples (and memoizes for this mounted Work's lifetime) the luminance histogram for an image asset. */
  readHistogram: (assetId: string, doc: Document) => Promise<readonly number[] | null>;
}>;

/**
 * A packaged Work's images as `data:` URLs, which the hosted frame's CSP admits (`img-src data:`), each encoded once.
 * The Levels histogram samples from the same mounted media owner.
 */
export function designImageResolver(
  assets: () => ReadonlyMap<string, Readonly<{ mime: string; bytes: Uint8Array }>> | undefined,
): DesignImageResolver {
  const urls = new Map<string, string>();
  const mountedImages = new Map<string, HTMLImageElement>();
  const histograms = new Map<string, Promise<readonly number[] | null>>();
  const resolve = (assetId: string) => {
    const existing = urls.get(assetId);
    if (existing) return existing;
    const asset = assets()?.get(assetId);
    if (!asset?.mime.startsWith('image/')) return null;
    const url = `data:${asset.mime};base64,${encodeBase64(asset.bytes)}`;
    urls.set(assetId, url);
    return url;
  };
  const registerImage = (assetId: string, image: HTMLImageElement) => {
    mountedImages.set(assetId, image);
  };
  const readHistogram = (assetId: string, doc: Document) => {
    const existing = histograms.get(assetId);
    if (existing) return existing;
    const url = resolve(assetId);
    if (!url) return Promise.resolve(null);
    const pending = readDesignImageHistogram(url, doc, undefined, mountedImages.get(assetId) ?? null);
    histograms.set(assetId, pending);
    return pending;
  };
  const clear = () => {
    urls.clear();
    mountedImages.clear();
    histograms.clear();
  };
  return Object.assign(resolve, { clear, registerImage, readHistogram });
}

/** The live preview height of the B card: fixed, so nothing in the transcript moves. */
export const DESIGN_PANEL_CARD_PREVIEW_HEIGHT = 420;

/** Below this width a preview is a phone's: the card recomposes and a design with a phone size of its own draws at it. */
const NARROW_PREVIEW = 560;

export function designPreviewViewport(work: DesignWorkV1, frameId: string, narrow = false, viewportId?: string) {
  const frame = work.frames[frameId];
  const viewports = designFrameViewports(work, frameId);
  return (
    (viewportId ? designViewports(work).find((viewport) => viewport.id === viewportId) : undefined) ??
    // Only a frame that follows the Work's sizes can be drawn at another one.
    (narrow && !viewportId && !frame?.viewportId ? viewports.find((viewport) => viewport.width < 480) : undefined) ??
    viewports[0] ?? { id: 'default', name: 'Desktop', width: 1280, height: 720 }
  );
}

type DesignPreviewMark = Readonly<{ nodeId: string; label: string }>;
type MarkBox = Readonly<{ label: string; left: number; top: number; width: number; height: number }>;

/** The preview as a part picker: the layer under a press, or under the arrow keys, is selected or released. */
export type DesignPreviewPick = Readonly<{
  /** The picker's accessible name: what a person is choosing from. */
  label: string;
  selected: readonly Readonly<{ layerId: string; label: string }>[];
  onToggle: (layerId: string) => void;
  /** The menu of the part that was pressed, opened beside it. */
  menu?: Readonly<{ layerId: string; name: string; locked: boolean; onClose: () => void; children: (close: () => void) => ReactNode }>;
}>;

/** One frame drawn at its viewport and scaled down to the box's width, or centred at its own size in a wider box; `marks` outline and number layers (a proposal's changes). */
type DesignFramePreviewProps = DesignPanelPreview & {
  frameId: string;
  modeId: string | null;
  height: number | '100%';
  /** Another viewport of the same linked frame, as selected in Export. */
  viewportId?: string;
  /** A resolved viewport when the surrounding presentation also uses its dimensions. */
  viewport?: Pick<DesignViewport, 'width' | 'height'>;
  marks?: readonly DesignPreviewMark[];
  /**
   * A comparison slider covers the box left of this fraction of its width: each mark's number slides right to stay on
   * the uncovered side while its ring stays on the layer.
   */
  markFloor?: number;
  /**
   * `content`: a frame whose layers cover only part of its width (a few shapes on a blank frame) shows those layers
   * centred in the box, at most at their own size, instead of the whole frame scaled to the box's width.
   * `cover`: the frame fills the box from its middle, whatever shape either has.
   */
  fit?: 'width' | 'content' | 'contain' | 'cover';
  /** In a phone-sized box, draw the design at the Work's own phone size when it has one. */
  reflow?: boolean;
  pick?: DesignPreviewPick;
  /** One part shown with the selection ring and its name, as a review note points at it. */
  ring?: Readonly<{ layerId: string; label: string }>;
};

function useDesignPreviewBox(measureHeight: boolean, enabled = true) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!enabled || !box) return;
    const measure = ({ width, height }: Pick<DOMRectReadOnly, 'width' | 'height'>) => {
      setWidth(width);
      if (measureHeight) setHeight(height);
    };
    measure(box.getBoundingClientRect());
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [enabled, measureHeight]);
  return { boxRef, width, height };
}

function reflowDesignPreview(width: number) {
  return width > 0 && width < NARROW_PREVIEW;
}

export function DesignFramePreview(props: DesignFramePreviewProps) {
  const box = useDesignPreviewBox(props.fit === 'contain' || props.fit === 'cover');
  return <MeasuredDesignFramePreview {...props} box={box} />;
}

function MeasuredDesignFramePreview(props: DesignFramePreviewProps & { box: ReturnType<typeof useDesignPreviewBox> }) {
  const { boxRef, width, height } = props.box;
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<DesignFrameRenderer | null>(null);
  const contain = props.fit === 'contain';
  const cover = props.fit === 'cover';
  const [content, setContent] = useState<Readonly<{ x: number; y: number; scale: number }> | null>(null);
  const [markBoxes, setMarkBoxes] = useState<readonly MarkBox[]>([]);
  const viewport = props.viewport ?? designPreviewViewport(props.work, props.frameId, props.reflow && reflowDesignPreview(width), props.viewportId);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    rendererRef.current = attachDesignFrameRenderer(host, {
      resolveAsset: props.resolveAsset,
    });
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [props.resolveAsset]);
  useLayoutEffect(() => {
    const frame = props.work.frames[props.frameId];
    if (!frame || !rendererRef.current) return;
    const tokens =
      props.work.themeModes.find((mode) => mode.id === props.modeId)?.tokens ??
      props.work.themeModes[0]?.tokens ??
      {};
    rendererRef.current.render({
      frame,
      width: viewport.width,
      height: viewport.height,
      tokens,
      fonts: props.fonts,
    });
  }, [
    props.work,
    props.resolveAsset,
    props.fonts,
    props.frameId,
    props.modeId,
    viewport.width,
    viewport.height,
  ]);
  // Content fit measures the drawn root layers once per draw, in frame pixels (their rects over the frame root's).
  const fitContent = props.fit === 'content';
  useLayoutEffect(() => {
    const renderer = rendererRef.current;
    const frame = props.work.frames[props.frameId];
    const box = boxRef.current?.getBoundingClientRect();
    if (!fitContent || !renderer || !frame || !box?.width || !box.height) {
      setContent((current) => (current ? null : current));
      return;
    }
    const root = renderer.frameRoot().getBoundingClientRect();
    const unit = root.width / viewport.width || 1;
    const rects = frame.layerTree.roots.flatMap((id) => {
      const rect = renderer.layerElement(id)?.getBoundingClientRect();
      return rect && (rect.width || rect.height) ? [rect] : [];
    });
    const left = Math.min(...rects.map((rect) => rect.left));
    const right = Math.max(...rects.map((rect) => rect.right));
    const top = Math.min(...rects.map((rect) => rect.top));
    const bottom = Math.max(...rects.map((rect) => rect.bottom));
    const bounds = { x: (left - root.left) / unit, y: (top - root.top) / unit, width: (right - left) / unit, height: (bottom - top) / unit };
    // A frame drawn edge to edge (a page) keeps the width fit; only a sparse frame is fitted to its layers.
    if (!rects.length || bounds.width >= viewport.width * 0.9) {
      setContent((current) => (current ? null : current));
      return;
    }
    const inset = 16;
    const scale = Math.min(1, (box.width - inset * 2) / bounds.width, (box.height - inset * 2) / bounds.height);
    const next = {
      scale,
      x: Math.round((box.width - bounds.width * scale) / 2 - bounds.x * scale),
      y: Math.round((box.height - bounds.height * scale) / 2 - bounds.y * scale),
    };
    setContent((current) => (current && current.x === next.x && current.y === next.y && current.scale === next.scale ? current : next));
  }, [fitContent, props.work, props.frameId, props.modeId, props.resolveAsset, width, viewport.width]);
  // Marks sit over the drawn layers in the box's own pixels, so a ring and its number keep their size at any scale.
  const { marks } = props;
  useLayoutEffect(() => {
    const renderer = rendererRef.current;
    const box = boxRef.current?.getBoundingClientRect();
    if (!marks?.length || !renderer || !box) {
      setMarkBoxes((current) => (current.length ? [] : current));
      return;
    }
    setMarkBoxes(marks.flatMap(({ nodeId, label }) => {
      const node = renderer.layerElement(nodeId);
      if (!node) return [];
      const rect = node.getBoundingClientRect();
      return [{ label, left: rect.left - box.left, top: rect.top - box.top, width: rect.width, height: rect.height }];
    }));
  }, [marks, props.work, props.frameId, props.modeId, width]);
  // Picking: one layer at a time is under the pointer or the arrow keys; picked layers keep a ring and a name.
  const { pick } = props;
  const [atLayer, setAtLayer] = useState<string | null>(null);
  const [pickBoxes, setPickBoxes] = useState<readonly (MarkBox & Readonly<{ id: string; picked: boolean }>)[]>([]);
  const [keyboard, setKeyboard] = useState(false);
  const picked = pick?.selected;
  const { ring } = props;
  const ringLayer = ring?.layerId;
  const ringLabel = ring?.label;
  // Keyed on the part, not the object: a caller's fresh object each render must not redraw the rings.
  const ringed = useMemo(() => (ringLayer ? [...(picked ?? []), { layerId: ringLayer, label: ringLabel ?? '' }] : picked),
    [picked, ringLayer, ringLabel]);
  const menuLayer = pick?.menu?.layerId;
  useLayoutEffect(() => {
    const renderer = rendererRef.current;
    const box = boxRef.current?.getBoundingClientRect();
    if (!ringed || !renderer || !box) {
      setPickBoxes((current) => (current.length ? [] : current));
      return;
    }
    const ids = new Map(ringed.map(({ layerId, label }) => [layerId, label]));
    const drawn = [...ids];
    for (const id of new Set([atLayer, menuLayer])) if (id && !ids.has(id)) drawn.push([id, '']);
    setPickBoxes(drawn.flatMap(([id, label]) => {
      const rect = renderer.layerElement(id)?.getBoundingClientRect();
      return rect ? [{ id, label, picked: ids.has(id), left: rect.left - box.left, top: rect.top - box.top, width: rect.width, height: rect.height }] : [];
    }));
  }, [ringed, atLayer, menuLayer, props.work, props.frameId, props.modeId, width]);
  // Closing a part's menu leaves the keyboard on the design it came from.
  const hadMenu = useRef(false);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (hadMenu.current && !menuLayer && box?.ownerDocument.activeElement === box?.ownerDocument.body) box?.focus({ preventScroll: true });
    hadMenu.current = Boolean(menuLayer);
  }, [menuLayer]);
  const layerTree = props.work.frames[props.frameId]?.layerTree;
  /** Arrow keys walk the drawn layers: in and out with Down and Up, along with Right and Left. */
  const walk = (event: KeyboardEvent) => {
    const renderer = rendererRef.current;
    if (!pick || !layerTree || !renderer || event.target !== event.currentTarget) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (atLayer) pick.onToggle(atLayer);
      return;
    }
    if (!event.key.startsWith('Arrow')) return;
    event.preventDefault();
    setKeyboard(true);
    const shown = (ids: readonly string[]) => ids.filter((id) => renderer.layerElement(id));
    const childrenOf = (id: string) => {
      const layer = layerTree.nodes[id];
      return layer?.kind === 'element' ? shown(layer.children) : [];
    };
    if (!atLayer || !renderer.layerElement(atLayer)) return setAtLayer(shown(layerTree.roots)[0] ?? null);
    const parent = Object.keys(layerTree.nodes).find((id) => childrenOf(id).includes(atLayer));
    const siblings = parent ? childrenOf(parent) : shown(layerTree.roots);
    const next = event.key === 'ArrowUp' ? parent
      : event.key === 'ArrowDown' ? childrenOf(atLayer)[0]
        : siblings[siblings.indexOf(atLayer) + (event.key === 'ArrowRight' ? 1 : -1)];
    if (next) setAtLayer(next);
  };
  const atName = pick && keyboard && atLayer && layerTree?.nodes[atLayer]
    ? `${designMixPart(props.work, props.frameId, atLayer, 0).name}${picked?.some(({ layerId }) => layerId === atLayer) ? say('plugins.design.ui.selected', ', selected') : ''}` : '';
  const scale = content?.scale ?? (cover ? Math.max(width / viewport.width, height / viewport.height)
    : Math.min(1, width / viewport.width, contain ? height / viewport.height : 1));
  const middle = Math.round((width - viewport.width * scale) / 2);
  const left = content ? 0 : cover ? middle : Math.max(0, middle);
  // Structural layout is the preview's own, so it draws the same in the card, Details and a proposal review.
  return (
    <div
      ref={boxRef}
      className={`dpc-preview${pick ? ' picking' : ''}`}
      style={{ position: 'relative', overflow: 'hidden', width: '100%', height: props.height }}
      {...(pick ? {
        role: 'application',
        tabIndex: 0,
        'aria-label': pick.label,
        onKeyDown: walk,
        onPointerMove: (event) => {
          if (event.pointerType === 'touch') return;
          setKeyboard(false);
          setAtLayer(rendererRef.current?.layerIdAt(event.nativeEvent) ?? null);
        },
        onPointerLeave: () => setAtLayer(null),
        onBlur: () => setAtLayer(null),
        onClick: (event) => {
          // A press inside the open part menu is the menu's own.
          if ((event.target as Element).closest('.dpc-pick')) return;
          event.preventDefault();
          const layerId = rendererRef.current?.layerIdAt(event.nativeEvent);
          if (layerId) pick.onToggle(layerId);
        },
      } satisfies HTMLAttributes<HTMLDivElement> : {})}
    >
      <div
        className="dpc-stage"
        style={{
          position: 'absolute',
          left,
          top: cover ? Math.round((height - viewport.height * scale) / 2) : 0,
          transformOrigin: '0 0',
          width: viewport.width,
          height: viewport.height,
          transform: content ? `translate(${content.x}px, ${content.y}px) scale(${scale})` : `scale(${scale})`,
          visibility: scale ? 'visible' : 'hidden',
        }}
      >
        <div
          ref={hostRef}
          className="dpc-host"
          style={{ width: viewport.width, height: viewport.height }}
        />
      </div>
      {pickBoxes.map((box) => box.id === menuLayer && pick?.menu ? (
        <span key={`menu-${box.id}`} className="dpc-pick on" style={{ left: box.left, top: box.top, width: box.width, height: box.height }}>
          <DesignMenu label={pick.menu.name} side="right" openOnMount onClose={pick.menu.onClose} triggerClassName="dpc-part" menuClassName="dpc-pmenu"
            trigger={<>
              <b style={box.top < 24 ? { top: 4 } : undefined}>{pick.menu.name}</b>
              {pick.menu.locked ? <em style={box.top < 24 ? { top: 4 } : undefined}><DesignIcon name="lock" size={11} />{say('plugins.design.ui.keptUnchanged', 'Kept unchanged')}</em> : null}
            </>}>
            {pick.menu.children}
          </DesignMenu>
        </span>
      ) : (
        <span key={box.id} className={box.id === ringLayer ? 'dpc-pick ring' : box.picked ? 'dpc-pick' : 'dpc-pick at'}
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}>
          {box.label ? (
            <b style={box.top < (box.id === ringLayer ? 26 : 12) ? { top: 4 } : undefined}>
              {box.id === ringLayer ? null : <DesignIcon name="check" size={11} />}<span>{box.label}</span>
            </b>
          ) : null}
        </span>
      ))}
      {pick ? <span className="dpc-sr" aria-live="polite">{atName}</span> : null}
      {markBoxes.map((mark) => {
        const left = mark.left - 3;
        const top = mark.top - 3;
        // The 18 px number straddles the ring's corner (CSS `.dpc-mark b`); at the design's edge it moves in to stay whole.
        const inset = { ...(left < 11 ? { left: 2 - left } : {}), ...(top < 11 ? { top: 2 - top } : {}) };
        // Under a comparison it slides until all of it clears the cover.
        const shift = props.markFloor ? Math.round(Math.max(0, Math.min(mark.width + 6, props.markFloor * width - left - (inset.left ?? -9)))) : 0;
        return (
          <span key={mark.label} className="dpc-mark" style={{ left, top, width: mark.width + 6, height: mark.height + 6 }}>
            <b style={{ ...inset, ...(shift ? { transform: `translateX(${shift}px)` } : {}) }}>{mark.label}</b>
          </span>
        );
      })}
    </div>
  );
}

const NOTHING_PICKED: DesignPreviewPick['selected'] = [];

/** A note's part on the design in view, numbered in the review's order; a note on a part it doesn't draw stays a plain note. */
function designReviewNotes(review: DesignPanelReview, work: DesignWorkV1 | undefined, variant: DesignPanelVariant) {
  let pins = 0;
  return review.notes.map((note) => {
    const at = note.anchor;
    if (!at || !work || !variant.frameId || at.frameId !== variant.frameId || !work.frames[at.frameId]?.layerTree.nodes[at.nodeId]) {
      return { note, part: null };
    }
    pins += 1;
    return { note, part: { layerId: at.nodeId, name: designMixPart(work, at.frameId, at.nodeId, variant.index).name, number: pins } };
  });
}

function VariantState({
  variant,
  onRetry,
  onOpenAgain,
  keepFrom,
  children,
}: {
  variant: DesignPanelVariant;
  children?: ReactNode;
  onRetry?: DesignPanelCardProps['onRetry'];
  onOpenAgain?: DesignPanelCardProps['onOpenAgain'];
  /** A failed round: improving goes on from the round before it. */
  keepFrom?: Readonly<{ title: string; onPress: () => void }>;
}) {
  if (variant.status === 'queued') return <div className="dpc-state"><span>{say('plugins.design.ui.thisDesignIsNext', 'This design is next')}</span></div>;
  if (variant.status === 'building' && variant.awaitingApproval === 'start')
    return <div className="dpc-state"><span role="status">{say('plugins.design.ui.approveTheNewDesignPanel', 'Approve the new Design panel to start it.')}</span></div>;
  if (variant.status === 'building' && variant.awaitingApproval === 'save')
    return <div className="dpc-state"><span role="status">{say('plugins.design.ui.thisDesignIsDrawnApprove', 'This design is drawn. Approve saving it to see it here.')}</span></div>;
  if (variant.status === 'building' && variant.error)
    return <div className="dpc-state"><span role="status">{variant.error}</span></div>;
  if (variant.status === 'building')
    return (
      <div className="dpc-state building" aria-busy="true">
        <span role="status"><i className="dce-spin" />{say('plugins.design.ui.drawing', 'Drawing…')}</span>
      </div>
    );
  const saved = variant.status === 'unopenable';
  const again = saved ? onOpenAgain : onRetry;
  return (
    <div className="dpc-state failed" role="alert">
      <DesignIcon name="alert" size={22} />
      <b>{saved ? say('plugins.design.ui.wasSavedButCouldntBe', '{title} was saved but couldn’t be opened', { title: variant.title }) : variant.reviewFailed ? say('plugins.design.ui.couldntBeReviewed', '{title} couldn’t be reviewed', { title: variant.title }) : say('plugins.design.ui.couldntBeDrawn', '{title} couldn’t be drawn', { title: variant.title })}</b>
      {variant.error ? <span>{variant.error}</span> : null}
      {keepFrom && !saved ? (
        <button type="button" className="dce-btn secondary" onClick={keepFrom.onPress}>
          <DesignIcon name="improve" />
          {say('plugins.design.ui.keepImprovingFrom', 'Keep improving from {title}', { title: inSentence(keepFrom.title) })}
        </button>
      ) : again ? (
        <button type="button" className="dce-btn secondary" onClick={() => again(variant.id)}>
          <DesignIcon name="refresh" />
          {saved ? say('plugins.design.ui.openAgain', 'Open {title} again', { title: variant.title }) : say('plugins.design.ui.tryAgain', 'Try {title} again', { title: variant.title })}
        </button>
      ) : null}
      {children}
    </div>
  );
}

/** "the Header from Three plans and the Price from Dark band" */
function mixSentence(parts: readonly DesignMixPart[], variants: readonly DesignPanelVariant[]): string {
  const named = parts.map(({ name, variantIndex }) =>
    say('plugins.design.ui.theFrom', 'the {part} from {title}', { part: name, title: variants.find(({ index }) => index === variantIndex)?.title ?? `#${variantIndex}` }));
  return named.length < 2 ? named.join('') : say('plugins.design.ui.and', '{list} and {last}', { list: named.slice(0, -1).join(', '), last: named.at(-1)! });
}

/** How the designs get to visitors: over the live page, or built into the app. */
const REACH = {
  page: { icon: 'bolt', goes: () => say('plugins.design.ui.goesOntoThePage', 'Goes onto your page. No release needed.'), title: () => say('plugins.design.ui.reachPage', 'Right away, on the page'), body: () => say('plugins.design.ui.reachPageBody', 'No release. What the page sends has to stay the same.') },
  release: { icon: 'rocket', goes: () => say('plugins.design.ui.goesWithNextRelease', 'Goes out with your next release.'), title: () => say('plugins.design.ui.reachRelease', 'With your next release'), body: () => say('plugins.design.ui.reachReleaseBody', 'Built into your app. Everything can change.') },
} as const;

function CardMenu({ items }: {
  items: readonly (Readonly<{ icon: DesignIconName; text: string; detail?: string; onPress: () => void; narrow?: boolean }> | null)[];
}) {
  const shown = items.filter((item) => item !== null);
  if (!shown.length) return null;
  return (
    <span className={shown.every((item) => item.narrow) ? 'dpc-narrow' : undefined}>
      <DesignOverflowMenu items={shown.map(({ narrow, ...item }) => (narrow ? { ...item, className: 'dpc-narrow' } : item))} />
    </span>
  );
}

const panelCardStylesheet = () => DESIGN_EDITOR_CSS + DESIGN_EDITOR_PARTS_CSS + DESIGN_SWITCH_CSS + DESIGN_PANEL_CARD_CSS;

/** The card before it has variants to show: still loading its run, or why it can't show one. */
export function DesignPanelCardStatus(props: Readonly<{
  title: string;
  appearance?: 'light' | 'dark';
  tone: 'loading' | 'failed';
  text: string;
  heading?: string;
  children?: ReactNode;
  notice?: ReactNode;
}>) {
  return (
    <section className="dce dpc dpc-b norun" data-appearance={props.appearance} aria-label={props.title}>
      <DesignStylesheet css={panelCardStylesheet()} />
      {props.tone === 'loading' ? (
        <div className="dpc-state building" aria-busy="true">
          <span role="status"><i className="dce-spin" />{props.text}</span>
        </div>
      ) : (
        <div className="dpc-state failed" role="alert">
          <DesignIcon name="alert" size={22} />
          {props.heading ? <b>{props.heading}</b> : null}
          <span>{props.text}</span>
          {props.children}
        </div>
      )}
      {props.notice}
    </section>
  );
}

export function DesignPanelCard(props: DesignPanelCardProps) {
  const [modeKind, setModeKind] = useState<'light' | 'dark' | null>(null);
  const focus =
    props.variants.find((variant) => variant.id === props.focusVariantId) ??
    props.variants[0];
  const counts = designMixCounts(props.mixParts ?? []);
  // A design that was still being drawn when the card first showed it fades in once, where its wait was.
  const waited = useRef(new Set<string>());
  for (const { id, status } of props.variants) if (status === 'queued' || status === 'building') waited.current.add(id);
  const arrived = Boolean(focus?.status === 'ready' && waited.current.has(focus.id));
  const baseId = useId();
  const focusWork = focus?.work ?? props.work;
  const previewWork = props.mix?.work ?? focusWork;
  const previewFrameId = props.mix?.frameId ?? focus?.frameId;
  const light = previewWork?.themeModes.find((mode) => mode.kind === 'light');
  const dark = previewWork?.themeModes.find((mode) => mode.kind === 'dark');
  const modeId = (work: DesignWorkV1, frameId: string | undefined) => resolveDesignFrameModeId(
    frameId ? work.frames[frameId]?.modeId : undefined,
    work.themeModes.find(mode => mode.kind === modeKind)?.id,
    work.themeModes.find(mode => mode.kind === props.appearance)?.id ?? work.themeModes[0]?.id,
  ) ?? null;
  const selectedMode = previewWork ? modeId(previewWork, previewFrameId) : null;
  const showPreview = Boolean(focus?.frameId && focusWork && (focus.status === 'ready'
    || (focus.status === 'history-unavailable' && focus.work)));
  const previewBox = useDesignPreviewBox(!props.inDetails, props.density === 'B' && !props.mix && showPreview
    && !(props.tooLarge && !props.tooLarge.mixed));
  const previewModes = light && dark ? [[light, 'sun', 'light'], [dark, 'moon', 'dark']] as const : null;
  const { pickedHere, previousPicks } = useMemo(() => {
    const pickedHere: { layerId: string; label: string }[] = [];
    const previousPicks: DesignMixPart[] = [];
    if (!focus || !focusWork || !focus.frameId) return { pickedHere, previousPicks };
    for (const part of props.mixParts ?? []) {
      if (part.variantIndex !== focus.index) continue;
      const displayed = designMixPart(focusWork, focus.frameId, part.layerId, focus.index, focus.selectionPin);
      if (designMixPartKey(part) === designMixPartKey(displayed)) {
        pickedHere.push({ layerId: part.layerId, label: `${part.name} · ${focus.title}` });
      } else {
        previousPicks.push(part);
      }
    }
    return { pickedHere, previousPicks };
  }, [props.mixParts, focus, focusWork]);
  // A press that swaps the foot keeps the keyboard where the person is working: the picker, the preview's tab, or back.
  const [part, setPart] = useState<Readonly<{ variantId: string; part: DesignMixPart; sheet: boolean }> | null>(null);
  // The review note whose part is shown, and whether a phone shows all the notes.
  const [shownNote, setShownNote] = useState<Readonly<{ variantId: string; noteId: string }> | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  // The design whose preview shows the size and theme the review judged, instead of the person's own.
  const [reviewedViewOf, setReviewedViewOf] = useState<string | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const phase = props.mix ? 'mix' : props.selecting ? 'selecting' : 'ready';
  const shownPhase = useRef(phase);
  useLayoutEffect(() => {
    if (shownPhase.current === phase) return;
    shownPhase.current = phase;
    const card = cardRef.current;
    if (!card?.ownerDocument.hasFocus()) return;
    card.querySelector<HTMLElement>(phase === 'mix' ? '.dpc-tabs .on' : phase === 'selecting' ? '.dpc-preview' : '.dpc-acts .parts')
      ?.focus({ preventScroll: true });
  }, [phase]);
  // On a phone the tabs scroll; the one in view is always the one on show.
  const tabInView = props.mix ? 'mix' : focus?.id;
  useLayoutEffect(() => {
    const tab = cardRef.current?.querySelector<HTMLElement>('.dpc-tabs .on');
    const strip = tab?.parentElement;
    if (!tab || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const from = tab.offsetLeft - strip.offsetLeft;
    if (from < strip.scrollLeft) strip.scrollLeft = from;
    else if (from + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = from + tab.offsetWidth - strip.clientWidth;
  }, [tabInView, props.mixParts]);
  const stylesheet = <DesignStylesheet css={panelCardStylesheet()} />;
  const notice = props.notice ? (
    <div className="dce dpc-below" role={props.notice.tone === 'failed' ? 'alert' : 'status'}>
      {props.notice.tone !== 'waiting' ? (
        <DesignIcon name={props.notice.tone === 'failed' ? 'alert' : 'checkCircle'} size={14} className={props.notice.tone} />
      ) : null}
      <span>{props.notice.text}</span>
      {props.notice.action ? (
        <button type="button" className="dpc-link" onClick={props.notice.action.onPress}>{props.notice.action.label}</button>
      ) : null}
    </div>
  ) : null;
  const tooLarge = props.tooLarge;
  const recovery = tooLarge ? (
    <button type="button" className="dce-btn secondary" onClick={tooLarge.onEdit}>
      <DesignIcon name={tooLarge.editBrief ? 'pen' : 'parts'} />
      {tooLarge.editBrief ? say('plugins.design.ui.edit', 'Edit {name}', { name: say('plugins.design.text.brief', 'Brief') }) : say('plugins.design.ui.changeParts', 'Change parts')}
    </button>
  ) : null;
  if (tooLarge && !tooLarge.mixed) {
    return (
      <DesignPanelCardStatus title={props.title} appearance={props.appearance} tone="failed" notice={notice}
        heading={tooLarge.editBrief ? undefined : say('plugins.design.ui.thesePartsAreTooLarge', 'These parts are too large to explore from')}
        text={tooLarge.editBrief ? focus?.error ?? say('plugins.design.ui.theVariantCouldNotBe', 'The variant could not be drawn.')
          : say('plugins.design.ui.nothingWasDrawnUseFewer', 'Nothing was drawn. Use fewer parts, or Mix them exactly in the first card.')}>
        {recovery}
      </DesignPanelCardStatus>
    );
  }

  if (!focus) return null;
  const count = (index: number) =>
    counts.get(index) ? (
      <em className="dce-count">{counts.get(index)}</em>
    ) : null;

  const explore = props.explore;
  const drawing = props.variants.some(({ status }) => status === 'queued' || status === 'building');
  const restoring = [
    props.onRegenerate && !drawing ? { icon: 'regenerate' as const, text: say('plugins.design.ui.regenerate', 'Regenerate'), onPress: props.onRegenerate } : null,
    props.onRestoreTurn ? { icon: 'restore' as const, text: say('plugins.design.ui.restoreTurn', 'Restore turn'), onPress: props.onRestoreTurn } : null,
  ];

  if (props.density === 'B') {
    const { mix, selecting, stale, visitorTest, reach, reachReason, pagePlaces, onReach } = props;
    const previewHeight = props.inDetails ? '100%' : DESIGN_PANEL_CARD_PREVIEW_HEIGHT;
    // A first round has nothing to tell apart: the round reference appears from round 2 on.
    const round = props.round && props.round.number > 1 ? props.round : undefined;
    const ready = focus.status === 'ready';
    const historyUnavailable = focus.status === 'history-unavailable';
    const historyNotice = historyUnavailable && !mix
      ? say('plugins.design.ui.thisVersionIsNoLongerInHistory', 'This version is no longer in History. Keep improving from a newer round.')
      : null;
    const parts = props.mixParts ?? [];
    const refinement = focus.refinement;
    // A phone shows the whole design at its own shape, before and after it is drawn, instead of a tall box half empty.
    const drawn = props.variants.find(({ work, frameId }) => frameId && (work ?? props.work));
    const drawnWork = mix?.work ?? drawn?.work ?? props.work;
    const drawnFrame = mix?.frameId ?? drawn?.frameId;
    const shape = drawnWork && drawnFrame ? designPreviewViewport(drawnWork, drawnFrame, true) : { width: 1280, height: 720 };
    const { rounds } = props;
    const tabName = (variant: DesignPanelVariant) =>
      rounds ? variant.title : variant.status === 'queued' ? say('plugins.design.ui.next', 'Next') : variant.status === 'building' ? variant.awaitingApproval === 'save' ? say('plugins.design.ui.drawn', 'Drawn') : variant.awaitingApproval === 'start' ? say('plugins.design.ui.waitingForApproval', 'Waiting for approval') : variant.error ? variant.title : say('plugins.design.ui.drawing', 'Drawing…') : variant.title;
    // "Variant 2" already carries its number; only a hypothesis name gets the `#N` beside it.
    const numbered = (variant: DesignPanelVariant) => !rounds && tabName(variant) !== say('plugins.design.ui.variant', 'Variant {index}', { index: variant.index });
    const pickTab = (variantId: string) => {
      mix?.onBack();
      props.onFocusVariant(variantId);
    };
    const moveTab = (event: KeyboardEvent<HTMLDivElement>) => {
      const last = props.variants.length - (mix ? 0 : 1);
      const at = mix ? last : props.variants.findIndex(({ id }) => id === focus.id);
      const next = event.key === 'ArrowRight' ? (at + 1) % (last + 1) : event.key === 'ArrowLeft' ? (at + last) % (last + 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
      const to = props.variants[next];
      if (!to) return;
      event.preventDefault();
      event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus();
      pickTab(to.id);
    };
    const button = (text: string, look: string, icon: DesignIconName | null, onPress: MouseEventHandler<HTMLButtonElement> | undefined, disabled = false) => (
      <button type="button" className={`dce-btn ${look}`} disabled={disabled} onClick={onPress}>
        {icon ? <DesignIcon name={icon} /> : null}
        <span className="lb">{text}</span>
      </button>
    );
    // Off until the build was sent, or its approval was answered.
    const buildOnce = (build: () => void | Promise<void> | undefined): MouseEventHandler<HTMLButtonElement> => async ({ currentTarget }) => {
      currentTarget.disabled = true;
      try { await build(); }
      finally { currentTarget.disabled = false; }
    };

    let row: ReactNode = null;
    if (mix) {
      row = <p className="t">{sayNodes('plugins.design.ui.with', '{design} with {parts}.', { design: <b>{mix.destination}</b>, parts: mixSentence(mix.parts, props.variants) })}</p>;
    } else if (selecting?.refusal) {
      const { part, reason, onRemove } = selecting.refusal;
      row = (
        <>
          <p className="t" role="alert"><DesignIcon name="alert" size={13} className="warn" /><b>{say('plugins.design.ui.theCantBeCopied', 'The {part} can’t be copied.', { part })}</b> {reason}</p>
          <button type="button" className="dpc-link" onClick={onRemove}>{say('plugins.design.ui.remove', 'Remove {part}', { part })}</button>
        </>
      );
    } else if (selecting) {
      row = counts.size === 1 ? (
        <p className="t">{sayNodes('plugins.design.ui.selectAPartOfAnother', 'Select a part of another design to {mix} them, or {again} from what you have.',
          { mix: <b>{say('plugins.design.ui.mix', 'Mix')}</b>, again: <b>{say('plugins.design.ui.exploreAgain', 'Explore again')}</b> })}</p>
      ) : parts.length ? (
        <p className="t">
          {sayNodes('plugins.design.ui.copiesTheseExactPartsUses', '{mix} copies these exact parts{preview}. {again} uses them as inspiration{round}.', {
            mix: <b>{say('plugins.design.ui.mix', 'Mix')}</b>, again: <b>{say('plugins.design.ui.exploreAgain', 'Explore again')}</b>,
            preview: <span className="dpc-wide">{say('plugins.design.ui.intoOneDesignWithA', ' into one design, with a preview first')}</span>,
            round: <span className="dpc-wide">{say('plugins.design.ui.forANewRound', ' for a new round')}</span>,
          })}
        </p>
      ) : <p className="t">{say('plugins.design.ui.selectAPartOfAny', 'Select a part of any design.')}</p>;
    } else {
      const own = refinement ? (refinement.showing === 'refined' ? say('plugins.design.ui.yourRefinementRevision', 'Your refinement · version {revision}', { revision: refinement.revision }) : say('plugins.design.ui.asDrawn', 'As drawn')) : '';
      row = focus.hypothesis || own || round || drawing
        ? <p className="t" id={`${baseId}-why`}>{own ? <b className="own">{own}</b> : null}{focus.hypothesis}</p> : null;
    }

    const viewport = focusWork && focus.frameId
      ? designPreviewViewport(focusWork, focus.frameId, reflowDesignPreview(previewBox.width)) : undefined;
    const shownFrame = focus.frameId && focusWork?.frames[focus.frameId];
    const review = mix || (selecting && !historyUnavailable) ? undefined : focus.review;
    const scene = showPreview ? review?.scene : undefined;
    const shownScene = scene && focusWork && focus.frameId && shownFrame && viewport && resolveDesignRenderScene(focusWork, {
      frameId: focus.frameId, frameRevision: shownFrame.frameRevision, viewportId: viewport.id, modeId: selectedMode ?? undefined,
    });
    // Pins point at parts of the drawing the review saw. In any other view its words stay and the pins don't.
    const elsewhere = scene && !(shownScene && shownScene.ok && sameDesignRenderSceneView(scene, shownScene)) ? scene : undefined;
    const judged = elsewhere && !selecting && reviewedViewOf === focus.id ? elsewhere : undefined;
    const notes = review ? designReviewNotes(review, elsewhere && !judged ? undefined : judged?.work ?? focusWork, focus) : [];
    const previewMode = judged?.modeId ?? selectedMode;
    const previewChoice = previewModes?.findIndex(([mode]) => mode.id === previewMode) ?? -1;
    const pickMode = (kind: 'light' | 'dark') => {
      setReviewedViewOf(null);
      setModeKind(kind);
    };
    const shown = shownNote?.variantId === focus.id ? notes.find(({ note, part }) => part && note.id === shownNote.noteId)?.part : undefined;
    const keepImproving = props.onKeepImproving && !rounds?.running && ready
      ? () => props.onKeepImproving!(focus.id) : undefined;
    let reviewBlock: ReactNode = null;
    if (review) {
      const meta = [rounds ? inSentence(focus.title) : null, review.basis === 'structure' ? say('plugins.design.ui.structureOnly', 'structure only') : rounds ? null
        : notes.length ? sayCount(notes.length, ['plugins.design.ui.1Note', '1 note'], ['plugins.design.ui.notes', '{count} notes']) : say('plugins.design.ui.noNotes', 'no notes')].filter(Boolean).join(' · ');
      const line = review.verdict ?? (review.basis === 'structure'
        ? review.machine
          ? say('plugins.design.ui.noRendererWasAvailableOn', 'No renderer was available on {machine}, so it read the markup, not the rendering.', { machine: review.machine })
          : say(...designPanelReviewBasisDisclosure.structure) : null);
      const coverage = review.basis === 'draft-rendered'
        ? say(...designPanelReviewBasisDisclosure['draft-rendered'])
        : review.basis === 'best-rendered'
          ? say(...designPanelReviewBasisDisclosure['best-rendered']) : null;
      const more = notes.length - 1;
      reviewBlock = (
        <div className={`dpc-rvw${notesOpen ? ' open' : ''}`} role="group" aria-label={say('plugins.design.ui.designReview', 'Design review')}>
          <div className="hd">
            <DesignIcon name="comment" size={13} />
            <b>{say('plugins.design.ui.designReview', 'Design review')}</b>
            {meta ? <span className="m">{rounds ? <span className="dpc-narrow">{rounds.name} · </span> : null}{meta}</span> : null}
            <span className="sp" />
            {keepImproving ? (
              <button type="button" className="dpc-link keep" onClick={keepImproving}>
                <DesignIcon name="improve" size={13} />
                {rounds ? <><span className="dpc-wide">{say('plugins.design.ui.keepImprovingFromHere', 'Keep improving from here')}</span><span className="dpc-narrow">{say('plugin.design.workflows.panelImprove.title', 'Keep improving')}</span></> : say('plugin.design.workflows.panelImprove.title', 'Keep improving')}
              </button>
            ) : null}
          </div>
          {line ? <p className="vd">{line}</p> : null}
          {coverage ? <p className="vd">{coverage}</p> : null}
          {notes.length ? (
            <ol className="ns" onKeyDown={(event) => { if (event.key === 'Escape' && shown) { event.stopPropagation(); setShownNote(null); } }}>
              {notes.map(({ note, part: pin }, at) => {
                const on = pin !== null && pin === shown;
                return (
                  <li key={note.id} className={at ? 'rest' : undefined}>
                    {pin ? (
                      <button type="button" className={`dpc-note pin${on ? ' on' : ''}`} aria-pressed={on} aria-label={say('plugins.design.ui.show', 'Show {name}: {text}', { name: pin.name, text: note.text })}
                        onClick={() => setShownNote(on ? null : { variantId: focus.id, noteId: note.id })}>
                        <span className="n">{pin.number}</span>
                        <span className="x"><b>{pin.name}</b>{note.text}</span>
                      </button>
                    ) : (
                      <span className="dpc-note"><span className="n dot" /><span className="x">{note.text}</span></span>
                    )}
                  </li>
                );
              })}
              {more > 0 ? (
                <li className="dpc-more">
                  <button type="button" className="dpc-link" onClick={() => setNotesOpen(true)}>{sayCount(more, ['plugins.design.ui.1MoreNote', '1 more note'], ['plugins.design.ui.moreNotes', '{count} more notes'])}</button>
                </li>
              ) : null}
            </ol>
          ) : null}
          {elsewhere ? (
            <p className="at">
              <span>{shownScene && shownScene.ok && sameDesignRenderSceneView({ ...elsewhere, tokens: shownScene.tokens }, shownScene)
                ? say('plugins.design.ui.reviewedBeforeThemeChanged', 'Reviewed before its theme changed')
                : say('plugins.design.ui.reviewedAt', 'Reviewed at {scene}', { scene: [`${elsewhere.viewport.width} × ${elsewhere.viewport.height}`,
                  elsewhere.work.themeModes.length > 1 ? elsewhere.work.themeModes.find(({ id }) => id === elsewhere.modeId)?.name : undefined].filter(Boolean).join(' · ') })}</span>
              {selecting ? null : <button type="button" className="dpc-link" onClick={() => setReviewedViewOf(judged ? null : focus.id)}>
                {judged ? say('plugins.design.ui.backToYourView', 'Back to your view') : say('plugins.design.ui.showReviewedView', 'Show this view')}
              </button>}
            </p>
          ) : null}
        </div>
      );
    }

    const comments = mix || selecting ? undefined : focus.comments;
    const commentsBlock = comments ? (
      <div className="dpc-rvw" role="group" aria-label={say('plugins.design.ui.comments', 'Comments')}>
        <div className="hd">
          <DesignIcon name="comment" size={13} />
          <b>{say('plugins.design.ui.comments', 'Comments')}</b>
          <span className="m">{comments.count}</span>
        </div>
        <span className="dpc-note"><span className="x"><b>{comments.author}</b>{comments.text}</span></span>
      </div>
    ) : null;

    let foot: ReactNode;
    if (mix) {
      foot = (
        <div key="mix" className="dpc-acts mix">
          {button(say('plugins.design.ui.backToParts', 'Back to parts'), 'ghost back', 'back', mix.onBack, mix.busy)}
          <span className="sp" />
          {mix.onPropose ? button(say('plugins.design.text.propose', 'Propose'), 'ghost', null, mix.onPropose, mix.busy) : null}
          {mix.onApply ? button(say('plugins.design.ui.applyTo', 'Apply to {destination}', { destination: mix.destination }), visitorTest ? 'primary' : 'secondary', null, mix.onApply, mix.busy) : null}
          {visitorTest && mix.outcome !== 'proposed' ? null : button(mix.outcome === 'proposed' ? say('plugins.design.ui.review', 'Review') : say('plugins.design.built.buildThis', 'Build this'), 'primary', mix.outcome === 'proposed' ? null : 'implement', mix.onImplement, mix.busy || !mix.onImplement)}
        </div>
      );
    } else if (selecting) {
      // Mix needs two designs; when it was refused, Explore again is the way on.
      const canMix = counts.size > 1 && !selecting.refusal;
      foot = (
        <div key="selecting" className={`dpc-acts selecting${selecting.refusal ? ' refused' : ''}`}>
          <button type="button" className="dce-btn pressed" aria-pressed="true" onClick={selecting.onCancel}>
            <DesignIcon name="parts" />
            {say('plugins.design.ui.selectParts', 'Select parts')}
            {parts.length ? <em className="dce-count">{parts.length}</em> : null}
          </button>
          <span className="sp" />
          {button(say('plugins.design.ui.cancel', 'Cancel'), 'ghost', null, selecting.onCancel)}
          {button(say('plugins.design.ui.exploreAgain', 'Explore again'), `${selecting.refusal ? 'primary' : 'secondary'} again`, 'compass', selecting.onExplore, !parts.length)}
          {button(say('plugins.design.ui.mix', 'Mix'), `${selecting.refusal ? 'secondary' : 'primary'} mix`, 'mix', selecting.onMix, !canMix)}
        </div>
      );
    } else if (stale) {
      foot = (
        <div key="stale" className="dpc-acts stale">
          <span className="why" role="status">
            <DesignIcon name="history" size={15} />
            <span><b>{say('plugins.design.ui.thisDesignChangedSinceYou', 'This design changed since you reviewed it')}</b>{stale.detail ? <em>{stale.detail}</em> : null}</span>
          </span>
          <span className="sp" />
          {button(say('plugins.design.ui.cancel', 'Cancel'), 'ghost', null, stale.onCancel)}
          {button(say('plugins.design.ui.refineLatest', 'Refine latest'), 'primary', 'sparkle', stale.onRefineLatest)}
        </div>
      );
    } else if (rounds?.running || rounds?.onStop || rounds?.paused !== undefined) {
      const stop = rounds.running?.onStop ?? rounds.onStop;
      foot = (
        <div className="dpc-acts">
          {rounds.running ? <span className="count run" role="status"><i className="dce-spin" />{rounds.running.text}</span>
            : rounds.paused ? <span className="count" role="status">{rounds.paused}</span> : null}
          <span className="sp" />
          {stop ? button(say('plugins.design.ui.stop', 'Stop'), 'secondary', 'stop', stop) : null}
        </div>
      );
    } else if (drawing && !ready) {
      foot = (
        <div className="dpc-acts">
          <span className="count" role="status">{say('plugins.design.ui.ofReady', '{count} of {count2} ready', { count: props.variants.filter(({ status }) => status === 'ready').length, count2: props.variants.length })}</span>
          <span className="sp" />
          {props.onStop ? button(say('plugins.design.ui.stop', 'Stop'), 'secondary', 'stop', props.onStop) : null}
        </div>
      );
    } else {
      const { onRefine } = props;
      foot = (
        <div className="dpc-acts">
          {onRefine ? button(say('plugins.design.ui.refine', 'Refine'), 'secondary', 'sparkle', () => onRefine(focus.id), !ready) : null}
          {props.onSelectToMix ? button(say('plugins.design.ui.selectParts', 'Select parts'), 'ghost parts', 'parts', () => props.onSelectToMix!(), !ready) : null}
          <span className="sp" />
          <CardMenu items={[
            keepImproving ? { icon: 'improve', text: say('plugins.design.ui.keepImproving', 'Keep improving…'), detail: say('plugins.design.ui.judgedRoundsOnAnyModel', 'Judged rounds on any model, in the background'), onPress: keepImproving } : null,
            ready && props.onFeedback ? { icon: 'comment', text: say('plugins.design.ui.feedback', 'Feedback'), onPress: () => props.onFeedback!(focus.id) } : null,
            light && dark ? {
              icon: previewMode === dark.id ? 'sun' : 'moon', narrow: true,
              text: previewMode === dark.id ? say('plugins.design.ui.show2', 'Show {name}', { name: light.name }) : say('plugins.design.ui.show2', 'Show {name}', { name: dark.name }),
              onPress: () => pickMode(previewMode === dark.id ? 'light' : 'dark'),
            } : null,
            props.onStop ? { icon: 'stop', text: say('plugins.design.ui.stopDrawing', 'Stop drawing'), onPress: props.onStop } : null,
            ...restoring,
          ]} />
          {rounds && ready ? <span className="dpc-sends dpc-wide">{say('plugins.design.ui.sends', 'Sends {title}', { title: inSentence(focus.title) })}</span> : null}
          {visitorTest
            ? button(props.variants.length > 1 && !rounds ? say('plugins.design.ui.buildThese', 'Build these') : say('plugins.design.built.buildThis', 'Build this'), 'primary', 'implement', buildOnce(() => props.onBuildThese?.()), !props.onBuildThese)
            : <Fragment key={focus.id}>{button(say('plugins.design.built.buildThis', 'Build this'), 'primary', 'implement', buildOnce(() => props.onImplement(focus.id)), !ready)}</Fragment>}
        </div>
      );
    }

    // A round that failed: improving goes on from the last round before it that was drawn.
    const kept = rounds && focus.status === 'failed' && props.onKeepImproving
      ? props.variants.slice(0, props.variants.indexOf(focus)).reverse().find(({ status }) => status === 'ready') : undefined;
    const keepFrom = kept ? { title: kept.title, onPress: () => props.onKeepImproving!(kept.id) } : undefined;
    const partOf = (layerId: string) =>
      focusWork && focus.frameId ? designMixPart(focusWork, focus.frameId, layerId, focus.index, focus.selectionPin) : null;
    const { onSelectToMix, onLockPart, onFeedbackPart } = props;
    const pressed = !mix && !selecting && part?.variantId === focus.id ? part.part : null;
    const sheetPresentation = part?.sheet ? props.partPresentation : undefined;
    const closePart = () => setPart(null);
    const lockFrame = pressed ? focusWork?.frames[pressed.frameId] : undefined;
    const locked = Boolean(lockFrame && designLayerLockFor(lockFrame.layerTree, pressed!.layerId));
    const menuRow = (icon: DesignIconName, text: string, close: () => void, onPress: () => void) => (
      <button type="button" role={sheetPresentation ? undefined : 'menuitem'} className="dce-mi2" onClick={() => { close(); onPress(); }}>
        <DesignIcon name={icon} size={16} /><span className="t">{text}</span>
      </button>
    );
    const partCommands = (pressed: DesignMixPart, close: () => void) => (
      <>
        {onFeedbackPart ? menuRow('sparkle', say('plugins.design.ui.askTheAgentAboutThis', 'Ask the agent about this'), close, () => onFeedbackPart(focus.id, pressed, 'agent')) : null}
        {onSelectToMix ? menuRow('parts', say('plugins.design.ui.selectThisPart', 'Select this part'), close, () => onSelectToMix(pressed)) : null}
        {onFeedbackPart ? menuRow('comment', say('plugins.design.ui.comment', 'Comment'), close, () => onFeedbackPart(focus.id, pressed, 'discussion')) : null}
        {onLockPart ? (
          <>
            <i className="dce-hr" />
            <div className="dpc-keep">
              <DesignIcon name="lock" size={16} />
              <span><b>{say('plugins.design.ui.keepUnchanged', 'Keep unchanged')}</b><em>{say('plugins.design.ui.directEditsAndAgentProposals', 'Direct edits and agent proposals can’t change it. Theme and token changes still flow through it.')}</em></span>
              <DesignSwitch name={say('plugins.design.ui.keepUnchanged', 'Keep unchanged')} on={locked} onFlip={() => { close(); onLockPart(focus.id, pressed, !locked); }} />
            </div>
          </>
        ) : null}
      </>
    );
    const pick = selecting ? selecting.onToggle ? {
      label: say('plugins.design.ui.partsOfArrowKeysMove', 'Parts of {title}. Arrow keys move between parts, Space selects.', { title: focus.title }),
      selected: pickedHere,
      onToggle: (layerId: string) => {
        const toggled = partOf(layerId);
        if (toggled) selecting.onToggle?.(toggled);
      },
    } satisfies DesignPreviewPick : undefined : onLockPart || onFeedbackPart ? {
      label: say('plugins.design.ui.arrowKeysMoveBetweenParts', '{title}. Arrow keys move between parts, Enter opens a part’s menu.', { title: focus.title }),
      selected: NOTHING_PICKED,
      onToggle: (layerId: string) => {
        const next = partOf(layerId);
        if (!next) return;
        const document = cardRef.current?.ownerDocument;
        const viewport = document?.documentElement;
        const sheet = Boolean(props.partPresentation && viewport && isHappierCoarsePrimaryPointer() && resolveHappierViewportClass({
          width: viewport.clientWidth || document.defaultView?.innerWidth || 0,
          height: viewport.clientHeight || document.defaultView?.innerHeight || 0,
        }) === 'compact');
        setPart({ variantId: focus.id, part: next, sheet });
      },
      ...(pressed && !sheetPresentation ? { menu: {
        layerId: pressed.layerId,
        name: pressed.name,
        locked,
        onClose: closePart,
        children: (close: () => void) => (
          <>
            <div className="dpc-pmh"><b>{pressed.name}</b><span>{focus.title}</span></div>
            {partCommands(pressed, close)}
          </>
        ),
      } } : {}),
    } satisfies DesignPreviewPick : undefined;

    return (
      <>
        {rounds?.started ? (
          <div className="dce dpc-below above">
            <DesignIcon name="improve" size={14} />
            <span><b>{rounds.started.text}</b> · {rounds.started.detail}</span>
          </div>
        ) : null}
        <section ref={cardRef} className="dce dpc dpc-b" data-appearance={props.appearance} aria-label={props.title}>
          {stylesheet}
          <header className="dpc-head">
            {rounds ? <span className="dpc-name dpc-wide"><DesignIcon name="pen" size={15} /><b>{rounds.name}</b><i /></span> : null}
            <div className="dpc-tabs" role="tablist" aria-label={rounds ? say('plugins.design.ui.roundsOf', 'Rounds of {name}', { name: rounds.name }) : say('plugins.design.ui.designs', 'Designs')} onKeyDown={moveTab}>
              {props.variants.map((variant) => {
                const on = !mix && variant.id === focus.id;
                return (
                  <button
                    key={variant.id}
                    type="button"
                    role="tab"
                    id={`${baseId}-tab-${variant.id}`}
                    aria-selected={on}
                    aria-controls={`${baseId}-panel`}
                    aria-label={`${tabName(variant)}${numbered(variant) ? ` #${variant.index}` : ''}${variant.status === 'failed' ? variant.reviewFailed ? say('plugins.design.ui.couldntBeReviewed2', ', couldn’t be reviewed') : say('plugins.design.ui.couldntBeDrawn2', ', couldn’t be drawn') : variant.status === 'unopenable' ? say('plugins.design.ui.couldntBeOpened', ', couldn’t be opened') : ''}${counts.get(variant.index) ? say('plugins.design.ui.selected2', ', {index} selected', { index: counts.get(variant.index) ?? 0 }) : ''}`}
                    aria-describedby={on && !selecting && focus.hypothesis ? `${baseId}-why` : undefined}
                    tabIndex={on ? 0 : -1}
                    className={`${on ? 'on' : ''}${variant.status === 'queued' ? ' next' : ''}`}
                    onClick={() => pickTab(variant.id)}
                  >
                    {variant.status === 'building' && !variant.awaitingApproval && !variant.error ? (
                      <i className="dce-spin" />
                    ) : variant.status === 'failed' || variant.status === 'unopenable' ? (
                      <DesignIcon name="alert" size={14} className="bad" />
                    ) : null}
                    <span title={tabName(variant)}>{tabName(variant)}</span>
                    {numbered(variant) ? <>{' '}<small>#{variant.index}</small></> : null}
                    {mix ? null : count(variant.index)}
                  </button>
                );
              })}
              {mix ? (
                <button type="button" role="tab" id={`${baseId}-tab-mix`} aria-selected="true" aria-controls={`${baseId}-panel`} tabIndex={0} className="on">
                  <DesignIcon name="mix" size={14} />
                  <span>{say('plugins.design.ui.mix', 'Mix')}</span>
                  <em className="dce-count">{mix.outcome === 'applied' ? say('plugins.design.ui.applied', 'Applied') : say('plugins.design.ui.preview', 'Preview')}</em>
                </button>
              ) : null}
            </div>
            <span className="sp" />
            {previewModes ? (
              <div className="dce-dir dpc-wide" role="radiogroup" aria-label={say('plugins.design.ui.previewMode', 'Preview mode')}
                onKeyDown={event => moveSegmentedChoice(event, previewChoice, previewModes.length, next => pickMode(previewModes[next]![2]))}>
                {previewModes.map(([mode, icon, kind], index) => (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={previewMode === mode.id}
                    tabIndex={index === Math.max(previewChoice, 0) ? 0 : -1}
                    aria-label={mode.name}
                    className={previewMode === mode.id ? 'on' : ''}
                    onClick={() => pickMode(kind)}
                  >
                    <DesignIcon name={icon} />
                  </button>
                ))}
              </div>
            ) : null}
            {mix || props.inDetails ? null : (
              <button
                type="button"
                className="dce-btn ghost details"
                aria-label={say('plugins.design.ui.openInDetails', 'Open in Details')}
                title={say('plugins.design.ui.openInDetails', 'Open in Details')}
                disabled={!ready}
                onClick={() => props.onOpenInDetails(focus.id)}
              >
                <DesignIcon name="inspector" />
                <span className="dpc-wide">{say('plugins.design.ui.openInDetails', 'Open in Details')}</span>
              </button>
            )}
          </header>
          {row || round || (showPreview && historyNotice) ? (
            <div className={`dpc-why${selecting?.refusal ? ' refusal' : ''}`}>
              {row}
              {showPreview && historyNotice ? <p className="t" role="status">{historyNotice}</p> : null}
              {selecting?.onRemove && previousPicks.map(pick => (
                <button key={designMixPartKey(pick)} type="button" className="dpc-link" onClick={() => selecting.onRemove?.(pick)}>
                  {say('plugins.design.ui.remove', 'Remove {part}', { part: pick.name })}
                  {pick.source ? ` · ${say('plugins.design.ui.revision', 'version {revision}', { revision: pick.source.revision.bodyVersion })}` : null}
                </button>
              ))}
              {round && !mix && !selecting ? (
                <span className="round">
                  {round.onOpenPrevious ? (
                    <>
                      <button type="button" className="dpc-link" aria-label={say('plugins.design.ui.previousExploration', 'Previous exploration')} onClick={round.onOpenPrevious}>
                        <DesignIcon name="history" size={13} />
                        <span className="dpc-wide">{say('plugins.design.ui.previousExploration', 'Previous exploration')}</span>
                        <span className="dpc-narrow">{say('plugins.design.ui.round2', 'Round {value}', { value: round.number - 1 })}</span>
                      </button>
                      <i aria-hidden="true">·</i>
                    </>
                  ) : null}
                  <b>{say('plugins.design.ui.round3', 'Round {number}', { number: round.number })}</b>
                </span>
              ) : null}
            </div>
          ) : null}
          {reviewBlock}
          {commentsBlock}
          <div
            className="dpc-live"
            role="tabpanel"
            id={`${baseId}-panel`}
            aria-labelledby={`${baseId}-tab-${mix ? 'mix' : focus.id}`}
            style={{ height: previewHeight, '--dpc-shape': shape.height / shape.width } as CSSProperties}
          >
            {mix ? (
              <>
                <DesignFramePreview work={mix.work} frameId={mix.frameId} modeId={selectedMode} height={previewHeight} reflow
                  fit={props.inDetails ? 'width' : 'contain'} resolveAsset={mix.resolveAsset ?? props.resolveAsset} fonts={mix.fonts} />
                {mix.outcome ? (
                  <span className="dpc-ribbon" role="status">
                    <DesignIcon name={mix.outcome === 'applied' ? 'checkCircle' : 'history'} size={13} className={mix.outcome === 'applied' ? 'done' : undefined} />
                    {mix.outcome === 'applied' ? say('plugins.design.ui.applied', 'Applied') : say('plugins.design.ui.awaitingAcceptance', 'Awaiting acceptance')}
                  </span>
                ) : <span className="dpc-ribbon">{say('plugins.design.ui.previewNotSaved', 'Preview · not saved')}</span>}
              </>
            ) : showPreview && focusWork && focus.frameId ? (
              <div className={arrived ? 'dpc-arrive' : undefined} onAnimationEnd={() => waited.current.delete(focus.id)}>
                <MeasuredDesignFramePreview
                  box={previewBox}
                  work={judged?.work ?? focusWork}
                  frameId={focus.frameId}
                  modeId={previewMode}
                  height={previewHeight}
                  fit={props.inDetails ? 'width' : 'contain'}
                  viewport={judged ? designPreviewViewport(judged.work, focus.frameId, false, judged.viewportId) : viewport}
                  resolveAsset={focus.resolveAsset ?? props.resolveAsset}
                  fonts={focus.fonts}
                  pick={judged ? undefined : pick}
                  ring={sheetPresentation && pressed ? { layerId: pressed.layerId, label: pressed.name }
                    : shown ? { layerId: shown.layerId, label: shown.name } : undefined}
                />
                {pressed && sheetPresentation ? (
                  <PluginUiProvider hostApi={sheetPresentation.hostApi} context={sheetPresentation.surface}>
                    <FlowSheet open onOpenChange={open => { if (!open) closePart(); }} title={pressed.name} subtitle={focus.title}
                      footer={<ModalCardFooterActions><Button title={say('plugins.design.ui.done', 'Done')} onPress={closePart} /></ModalCardFooterActions>}>
                      <div className="dpc-part-sheet">{partCommands(pressed, closePart)}</div>
                    </FlowSheet>
                  </PluginUiProvider>
                ) : null}
              </div>
            ) : historyNotice ? (
              <div className="dpc-state" role="status"><span>{historyNotice}</span></div>
            ) : (
              <VariantState variant={focus} onRetry={props.onRetry} onOpenAgain={props.onOpenAgain} keepFrom={keepFrom}>
                {recovery}
              </VariantState>
            )}
          </div>
          <footer className="dpc-foot">
            {visitorTest && !mix && !selecting && !stale && ready ? (
              <p className="dpc-goes">
                {drawing ? <i className="dce-spin" /> : <DesignIcon name={REACH[reach ?? 'release'].icon} size={16} />}
                <span>{drawing
                  ? say('plugins.design.ui.ofReady', '{count} of {count2} ready', { count: props.variants.filter(({ status }) => status === 'ready').length, count2: props.variants.length })
                  : <>
                    {reachReason ?? REACH[reach ?? 'release'].goes()}
                    {onReach ? (
                      <>
                        {' '}
                        <DesignMenu label={say('plugins.design.ui.howDesignsReach', 'How the designs reach your visitors')} triggerLabel={say('plugins.design.ui.change', 'Change')} trigger={say('plugins.design.ui.change', 'Change')} triggerClassName="dpc-link" menuClassName="dpc-pmenu">
                          {close => (['page', 'release'] as const).map(way => (
                            <button key={way} type="button" role="menuitemradio" aria-checked={way === (reach ?? 'release')} className="dce-mi2" disabled={way === 'page' && pagePlaces !== undefined} onClick={() => { close(); onReach(way); }}>
                              <DesignIcon name={REACH[way].icon} size={16} />
                              <span className="dce-mit t"><b>{REACH[way].title()}</b><em>{way === 'page' && pagePlaces !== undefined
                                ? say('plugins.design.ui.reachPageTooMany', 'On the page you can try up to {count} of these at once.', { count: pagePlaces }) : REACH[way].body()}</em></span>
                              {way === (reach ?? 'release') ? <DesignIcon name="check" size={14} /> : null}
                            </button>
                          ))}
                        </DesignMenu>
                      </>
                    ) : null}
                  </>}</span>
              </p>
            ) : null}
            {foot}
          </footer>
        </section>
        {explore && !mix && !selecting && !drawing ? (
          <div className={`dce dpc-below explore${explore.active ? ' active' : ''}`}>
            {props.variants.length > 1 ? <span>{say('plugins.design.ui.noneOfThese', 'None of these?')}</span> : null}
            <button type="button" className="dpc-link" aria-pressed={explore.active} onClick={explore.onOpen}>
              <DesignIcon name="compass" size={14} />
              {say('plugins.design.ui.exploreOtherApproaches', 'Explore other approaches')}
            </button>
          </div>
        ) : null}
        {refinement && !mix && !selecting ? (
          <div className="dce dpc-below">
            <DesignIcon name="checkCircle" size={14} className="done" />
            <span>
              <b>{say('plugins.design.ui.youRefined', 'You refined {title}', { title: focus.title })}</b> · {say('plugins.design.ui.revision', 'version {revision}', { revision: refinement.revision })}
              {refinement.changes ? ` · ${sayCount(refinement.changes, ['plugins.design.ui.1ChangeAccepted', '1 change accepted'], ['plugins.design.ui.changesAccepted', '{count} changes accepted'])}` : ''}
            </span>
            {props.onShowDrawn ? (
              <button type="button" className="dpc-link end" onClick={() => props.onShowDrawn!(focus.id, refinement.showing === 'refined')}>
                {refinement.showing === 'refined' ? say('plugins.design.ui.asDrawn', 'As drawn') : say('plugins.design.ui.yourRefinement', 'Your refinement')}
              </button>
            ) : null}
          </div>
        ) : null}
        {rounds?.ended ? (
          <div className="dce dpc-below" role="status">
            <DesignIcon name={rounds.ended.tone === 'done' ? 'checkCircle' : rounds.ended.tone === 'stopped' ? 'stop' : 'alert'} size={14}
              className={rounds.ended.tone === 'done' ? 'done' : rounds.ended.tone === 'failed' ? 'failed' : undefined} />
            <span><b>{rounds.ended.text}</b>{rounds.ended.detail ? ` · ${rounds.ended.detail}` : ''}</span>
          </div>
        ) : null}
        {notice}
      </>
    );
  }

  return (
    <section className="dce dpc dpc-a" data-appearance={props.appearance} aria-label={props.title}>
      {stylesheet}
      <header className="dpc-fold">
        <DesignIcon name="component" size={15} />
        <b>{props.title}</b>
        <span className="sp" />
        <DesignIcon name="chevD" size={14} />
      </header>
      <div className="dpc-strip" role="list">
        {props.variants.map((variant) => {
          const work = variant.work ?? props.work;
          return (
            <button
              key={variant.id}
              type="button"
              role="listitem"
              className="dpc-thumb"
              aria-label={say('plugins.design.ui.openInDetails2', 'Open {title} in Details', { title: variant.title })}
              disabled={variant.status !== 'ready'}
              onClick={() => props.onOpenInDetails(variant.id)}
            >
              <span className="pic">
                {variant.status === 'ready' && work && variant.frameId ? (
                  <DesignFramePreview
                    work={work}
                    frameId={variant.frameId}
                    modeId={modeId(work, variant.frameId)}
                    height={64}
                    resolveAsset={variant.resolveAsset ?? props.resolveAsset}
                    fonts={variant.fonts}
                  />
                ) : (
                  <VariantState variant={variant} />
                )}
              </span>
              <span className="lab">
                <i>{variant.index}</i>
                {variant.title}
                {count(variant.index)}
              </span>
            </button>
          );
        })}
      </div>
      {recovery}
    </section>
  );
}

export const DESIGN_PANEL_CARD_CSS = `
.dce.dpc{height:auto;overflow:visible;border-radius:12px;box-shadow:inset 0 0 0 1px var(--dce-border);background:var(--dce-base);container-type:inline-size}
.dpc .sp{flex:1}
.dpc-narrow{display:none}
.dpc-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.dpc-head{display:flex;align-items:center;gap:8px;height:44px;padding:0 8px 0 6px}
.dpc-tabs{display:flex;gap:2px;min-width:0;overflow-x:auto;scrollbar-width:none}
.dpc-tabs button{position:relative;display:inline-flex;flex:none;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:8px;font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-medium);color:var(--dce-text2);white-space:nowrap}
.dpc-tabs button>span{max-width:12em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpc-tabs small{margin-left:-3px;font-size:var(--dce-micro-size);font-weight:var(--dce-regular);color:var(--dce-text2);font-variant-numeric:tabular-nums}
.dpc-tabs button:hover{color:var(--dce-text)}
.dpc-tabs button.on{background:var(--dce-row-sel);color:var(--dce-text);font-weight:var(--dce-semi)}
.dpc-tabs button.next{color:var(--dce-text3)}
.dpc-tabs button:focus-visible{outline-offset:-2px}
.dpc-tabs .dce-count{margin-left:0}
.dpc .bad,.dpc-below .failed{color:var(--happier-plugin-color-danger,#E5484D)}
.dpc .dce-btn{font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dpc-head .dce-btn{position:relative;flex:none;height:30px;padding:0 8px;color:var(--dce-text2)}
.dpc-head .dce-dir{flex:none}
.dpc-why{display:flex;align-items:baseline;gap:12px;min-height:26px;padding:0 14px 10px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dpc-why .t{flex:1;min-width:0;margin:0;text-wrap:pretty}
.dpc-why .t b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dpc-why .own{margin-right:10px}
.dpc-why .review b{display:block}
.dpc-why .t svg{display:inline-block;vertical-align:-2px;margin-right:6px}
.dpc .warn{color:var(--happier-plugin-color-attention,#C77700)}
.dpc-why.refusal .dpc-link{flex:none}
.dpc-why .round{display:inline-flex;align-items:center;gap:6px;flex:none;color:var(--dce-text3);font-variant-numeric:tabular-nums;white-space:nowrap}
.dpc-why .round b{color:var(--dce-text2);font-weight:var(--dce-medium)}
.dpc-why .round i{font-style:normal}
.dpc-name{display:inline-flex;flex:none;align-items:center;gap:6px;padding:0 0 0 8px;white-space:nowrap}
.dpc-name svg{color:var(--dce-text2)}
.dpc-name b{font-size:var(--dce-body-size);font-weight:var(--dce-semi);color:var(--dce-text)}
.dpc-name i{width:1px;height:16px;margin:0 4px 0 6px;background:var(--dce-divider)}
.dpc-rvw{display:flex;flex-direction:column;gap:4px;padding:0 14px 12px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dpc-rvw .hd{display:flex;align-items:center;gap:6px;min-height:20px}
.dpc-rvw .hd>svg{flex:none}
.dpc-rvw .hd b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dpc-rvw .hd .m{color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dpc-rvw .hd .m::before{content:'·';margin-right:6px}
.dpc-rvw .keep{white-space:nowrap}
.dpc-rvw .vd{margin:0;color:var(--dce-text);text-wrap:pretty}
.dpc-rvw .at{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;margin:0;font-variant-numeric:tabular-nums}
.dpc-rvw .ns{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.dpc-note{display:flex;align-items:flex-start;gap:8px;box-sizing:border-box;width:calc(100% + 12px);margin:0 -6px;padding:2px 6px;border-radius:6px;font:inherit;color:inherit;text-align:left;text-wrap:pretty}
.dpc-note.pin{cursor:pointer}
.dpc-note.pin:hover{background:var(--dce-row-sel)}
.dpc-note.on{background:color-mix(in srgb,var(--dce-sel) 12%,transparent)}
.dpc-note .n{flex:none;display:grid;place-items:center;width:16px;height:16px;margin-top:1px;border-radius:8px;background:var(--dce-text);color:var(--dce-base);font-size:var(--dce-micro-size);line-height:16px;font-weight:var(--dce-semi);font-variant-numeric:tabular-nums}
.dpc-note.on .n{background:var(--dce-sel);color:var(--dce-on-accent)}
.dpc-note .n.dot{background:none;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 26%,transparent)}
.dpc-note .x{flex:1;min-width:0}
.dpc-note .x b{margin-right:6px;color:var(--dce-text);font-weight:var(--dce-medium)}
.dpc-more{display:none;padding:2px 0 0 24px}
.dpc-sends{flex:none;margin:0 6px 0 4px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);white-space:nowrap}
.dpc-acts .count.run{display:inline-flex;align-items:center;gap:8px}
.dce.dpc-below.above{margin:0 0 6px}
.dpc-link{position:relative;display:inline-flex;flex:none;align-items:center;gap:4px;border-radius:4px;color:var(--dce-text);font-size:inherit;font-weight:var(--dce-medium);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--dce-text) 28%,transparent);text-underline-offset:3px}
.dpc-link:hover{text-decoration-color:currentColor}
.dpc-link svg{color:var(--dce-text2)}
.round .dpc-link{color:var(--dce-text2);font-weight:var(--dce-regular)}
.dpc-live{position:relative;margin:0 1px;overflow:hidden;background:var(--dce-base);border-top:1px solid var(--dce-divider);border-bottom:1px solid var(--dce-divider)}
.dpc-preview{position:relative;overflow:hidden;width:100%}
.dpc-preview.picking{cursor:pointer;outline:none}
.dpc-preview.picking:focus-visible{box-shadow:inset 0 0 0 2px var(--happier-plugin-color-focus,var(--dce-sel))}
.dpc-stage{position:absolute;left:0;top:0;transform-origin:0 0}
/* The preview draws a frame on the same paper as the editor canvas, in either appearance. */
.dpc-host{display:block;background:${DESIGN_FRAME_PAPER};box-shadow:0 0 0 1px var(--dce-divider)}
.dpc-pick{position:absolute;pointer-events:none;border-radius:6px;box-shadow:0 0 0 1.5px var(--dce-sel);background:color-mix(in srgb,var(--dce-sel) 6%,transparent)}
.dpc-pick.at{background:none;box-shadow:0 0 0 1.5px color-mix(in srgb,var(--dce-sel) 45%,transparent)}
.dpc-pick>b{position:absolute;right:12px;top:-9px;max-width:calc(100vw - 24px);height:18px;display:inline-flex;align-items:center;gap:4px;padding:0 7px;border-radius:5px;background:color-mix(in srgb,var(--dce-sel) 14%,var(--dce-base));box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-sel) 40%,transparent);color:var(--dce-sel);font-size:var(--dce-micro-size);line-height:18px;font-weight:var(--dce-semi);white-space:nowrap}
.dpc-pick>b>svg{flex:none}
.dpc-pick>b>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.dpc-pick.on{pointer-events:auto;background:none;box-shadow:0 0 0 2px var(--dce-sel)}
/* A review note's part: the part menu's ring and solid name tag, without the menu. */
.dpc-pick.ring{background:none;box-shadow:0 0 0 2px var(--dce-sel)}
.dpc-pick.ring>b{left:0;right:auto;top:-26px;background:var(--dce-sel);box-shadow:none;color:#fff}
.dpc-pick.on>.dce-crumbw{position:absolute;inset:0}
.dpc-part{position:absolute;inset:0;border-radius:inherit;outline-offset:3px}
.dpc-pick.on .dpc-part b,.dpc-part em{position:absolute;top:-26px;height:18px;display:inline-flex;align-items:center;gap:4px;max-width:60%;padding:0 7px;border-radius:5px;background:var(--dce-sel);box-shadow:none;color:#fff;font-size:var(--dce-micro-size);line-height:18px;font-weight:var(--dce-semi);font-style:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpc-pick.on .dpc-part b{left:0;right:auto}
.dpc-part em{right:0;border-radius:9px;background:var(--dce-text);color:var(--dce-base)}
.dpc .dpc-pmenu{width:300px;max-width:calc(100vw - 16px);padding:6px}
.dpc-pmenu .dce-mi2{height:34px;gap:10px;padding:0 8px;font-size:var(--dce-body-size)}
.dpc-pmenu .dce-mi2:has(.dce-mit){height:auto;padding:8px;gap:12px}.dpc-pmenu .dce-mit{white-space:normal}.dpc-pmenu .dce-mit b{color:var(--dce-text)}
.dpc-pmenu .dce-mi2:disabled:has(.dce-mit){opacity:1}.dpc-pmenu .dce-mi2:disabled :is(b,svg){color:var(--dce-text3)}
.dpc-pmenu .dce-mi2 svg,.dpc-part-sheet .dce-mi2 svg{color:var(--dce-text2)}
.dpc-part-sheet .dce-mi2{width:100%;min-height:44px;font-size:var(--dce-body-size)}
.dpc-pmh{display:flex;align-items:baseline;gap:6px;min-width:0;padding:6px 8px 8px}
/* The part's name is the menu's subject: the design's title gives way to it in a narrow Board column. */
.dpc-pmh b{flex:none;max-width:100%;font-weight:var(--dce-semi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpc-pmh span{min-width:0;font-size:var(--dce-meta-size);color:var(--dce-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpc-keep{overflow:hidden;display:flex;align-items:flex-start;gap:10px;padding:8px;border-radius:8px;background:var(--dce-row-sel)}
.dpc-keep>svg{flex:none;margin-top:2px}
.dpc-keep>span{flex:1;display:flex;flex-direction:column;gap:2px}
.dpc-keep b{font-weight:var(--dce-medium)}
.dpc-keep em{font-style:normal;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2);text-wrap:pretty}
.dpc-keep .dce-switch::after{content:'';position:absolute;inset:-120px -320px}
.dpc-ribbon{position:absolute;left:12px;bottom:12px;display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:12px;background:var(--dce-float);box-shadow:var(--dce-rim);font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dpc-ribbon .done{color:var(--happier-plugin-color-success,#2F9E62)}
.dpc-arrive{animation:dpc-arrive 180ms var(--dce-ease)}
@keyframes dpc-arrive{from{opacity:0}}
.dpc-state{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:0 32px;background:var(--dce-base);color:var(--dce-text2);font-size:var(--dce-body-size);line-height:var(--dce-body-line);text-align:center;text-wrap:balance}
.dpc-state.building span{display:inline-flex;align-items:center;gap:8px}
.dpc-state.failed>svg{color:var(--happier-plugin-color-danger,#E5484D);margin-bottom:2px}
.dpc-state b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi);color:var(--dce-text)}
.dpc-state>span{max-width:360px}
.dpc-state .dce-btn{height:32px;margin-top:8px}
.dpc.norun .dpc-state{position:relative;height:200px;border-radius:inherit}
.dpc.norun .dpc-state>svg{color:var(--happier-plugin-color-attention,#C77700)}
.dpc-foot{padding:8px 10px 8px 8px}
.dpc-goes{display:flex;align-items:flex-start;gap:9px;margin:0 4px 8px;padding:8px 2px 0;font-size:13px;line-height:20px;color:var(--dce-text2);text-wrap:pretty}
.dpc-goes svg{flex:none;margin-top:2px}.dpc-goes .dce-spin{flex:none;margin:3px 2px}
.dpc-acts{display:flex;align-items:center;gap:4px;min-height:32px}
.dpc-acts .dce-btn{position:relative;height:32px;padding:0 10px}
.dpc-acts .dce-btn.ghost{color:var(--dce-text2)}
.dpc-acts .dce-btn.ghost:hover{color:var(--dce-text)}
.dpc-acts .dce-btn.primary{padding:0 12px}
.dpc-acts .dce-btn.secondary{margin-right:2px}
.dpc-acts .dce-ib{width:32px;height:32px}
.dpc-acts .dce-btn .dce-count{margin-left:2px}
.dpc-acts .count{padding-left:6px;color:var(--dce-text2);font-variant-numeric:tabular-nums}
.dpc-acts .why{display:inline-flex;align-items:flex-start;gap:8px;min-width:0;padding-left:6px}
.dpc-acts .why>svg{flex:none;margin-top:2px;color:var(--happier-plugin-color-attention,#C77700)}
.dpc-acts .why>span{display:flex;flex-direction:column;min-width:0}
.dpc-acts .why b{font-weight:var(--dce-medium);color:var(--dce-text)}
.dpc-acts .why em{font-style:normal;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-btn.pressed{background:var(--dce-row-sel)}
.dce.dpc-below{flex-direction:row;width:auto;align-items:center;gap:6px;height:auto;min-height:24px;overflow:visible;margin-top:6px;padding:0 6px;background:none;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dpc-below>svg{flex:none}
.dpc-below.explore{flex-wrap:wrap}
.dpc-below .done{color:var(--happier-plugin-color-success,#2F9E62)}
.dpc-below:has(>svg){color:var(--dce-text2)}
.dpc-below b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dpc-below .end{margin-left:auto}
.dpc-below.active .dpc-link{background:var(--dce-row-sel);box-shadow:0 0 0 4px var(--dce-row-sel);text-decoration:none}
.dpc-fold{display:flex;align-items:center;gap:10px;height:44px;padding:0 14px 0 16px;border-bottom:1px solid var(--dce-divider);color:var(--dce-text2)}
.dpc-fold b{color:var(--dce-text);font-size:var(--dce-label-size);font-weight:var(--dce-semi)}
.dpc-strip{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:10px 10px 4px}
.dpc-thumb{display:flex;flex-direction:column;gap:6px;text-align:left;min-width:0}
.dpc-thumb .pic{position:relative;display:block;height:64px;border-radius:6px;overflow:hidden;background:var(--dce-canvas);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dpc-thumb .pic .dpc-preview{border-radius:6px}
.dpc-thumb .dpc-state{padding:0 6px;font-size:var(--dce-meta-size)}
.dpc-thumb .dpc-state>svg,.dpc-thumb .dpc-state>b{display:none}
.dpc-thumb .lab{display:flex;align-items:center;gap:6px;font-size:var(--dce-body-size);font-weight:var(--dce-medium);white-space:nowrap;overflow:hidden}
.dpc-thumb .lab i{font-style:normal;width:18px;height:18px;border-radius:9px;display:grid;place-items:center;font-size:var(--dce-micro-size);color:var(--dce-text2);box-shadow:inset 0 0 0 1px var(--dce-border);flex:none}
@media (pointer:coarse){
.dpc-pmenu .dce-mi2{height:44px}
.dpc-tabs button::after,.dpc-head .dce-btn::after,.dpc-acts .dce-btn::after,.dpc-link::after{content:'';position:absolute;inset:-7px 0}
.dpc-link::after{inset:-12px 0}
}
/* The same card at a transcript's or Board column's width. */
@container (width < ${NARROW_PREVIEW}px){
.dpc .dpc-wide{display:none}
.dpc .dpc-narrow{display:inline}
.dpc .dce-mi2.dpc-narrow{display:flex}
.dpc-head{padding:0 4px}
.dpc-tabs{gap:0}
.dpc-tabs button{padding:0 8px}
.dpc-head .dce-btn.details{width:30px;padding:0;justify-content:center}
.dpc-why{flex-wrap:wrap;row-gap:4px;padding:0 10px 10px}
.dpc-why .t{flex-basis:100%}
.dpc-rvw{padding:0 10px 10px}
.dpc-rvw:not(.open) .rest{display:none}
.dpc-rvw:not(.open) .dpc-more{display:list-item}
.dpc-live{max-height:max(200px,calc(100cqw * var(--dpc-shape)))}
.dpc-foot{padding:8px}
.dpc-acts{gap:0}
.dpc-acts .dce-btn.primary{padding:0 10px}
.dpc-acts .dce-btn.ghost{padding:0 8px}
.dpc-acts.selecting,.dpc-acts.mix,.dpc-acts.stale{flex-wrap:wrap;gap:8px}
}
/* One line while it fits: a long design name shortens inside Apply, never pushing Implement down. */
@container (width >= 440px){
.dpc-acts.mix{flex-wrap:nowrap}
.dpc-acts.mix .dce-btn.secondary{flex:0 1 auto;min-width:0}
.dpc-acts.mix .dce-btn.secondary .lb{overflow:hidden;text-overflow:ellipsis}
}
/* Too narrow for one line: the actions that use a selection stack full width, the main one on top. */
@container (width < 440px){
.dpc-acts.mix .sp,.dpc-acts.stale .sp{display:none}
.dpc-acts.mix .dce-btn,.dpc-acts.stale .dce-btn,.dpc-acts.selecting :is(.again,.mix){flex:1 0 100%;height:44px;margin:0;justify-content:center;border-radius:12px}
.dpc-acts.mix .primary,.dpc-acts.stale .why{order:-2}
.dpc-acts.mix .secondary,.dpc-acts.stale .primary{order:-1}
.dpc-acts.selecting .again{order:2}
.dpc-acts.selecting .mix{order:1}
.dpc-acts.refused .again{order:1}
.dpc-acts.refused .mix{order:2}
}
/* A phone's Board widget (about 330 px): the foot keeps its actions on one line; Refine and Implement drop their glyphs. */
@container (width < 360px){
.dpc-acts:not(.selecting,.mix,.stale) .dce-btn:is(.secondary,.primary)>svg{display:none}
.dpc-head{gap:4px;padding:0 4px}
.dpc-tabs button{gap:4px;padding:0 7px}
.dpc-tabs small{display:none}
}
/* A desktop Board column (about 310 px) is narrower still: Select parts shows only its glyph and keeps its name for assistive tech. */
@container (width < 340px){
.dpc-acts .dce-btn.ghost.parts{width:32px;padding:0;justify-content:center}
.dpc-acts .dce-btn.parts .lb{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
}
/* A Board column beside Details (about 200 px): what doesn't fit goes to the next line instead of off the edge. */
@container (width < 240px){
.dpc-acts:not(.selecting,.mix,.stale){flex-wrap:wrap}
.dpc-acts:not(.selecting,.mix,.stale) .primary{flex:1 0 auto;justify-content:center}
}
/* Selecting parts inside Details: the card is the pane, and its preview takes the height that is left. */
.dpc-pane{display:flex;flex-direction:column;height:100%}
.dpc-pane>.dpc{flex:1;min-height:0;display:flex;flex-direction:column;border-radius:0;box-shadow:none}
.dpc-pane>.dpc>*{flex:none}
.dpc-pane .dpc-live{flex:1;min-height:0;max-height:none}
.dpc-pane .dpc-arrive{height:100%}
.dpc-pane>.dpc-below{flex:none;padding:8px 14px}
@media (prefers-reduced-motion:reduce){.dpc-arrive{animation:none}}
`;
