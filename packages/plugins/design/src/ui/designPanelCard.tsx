/**
 * The Session transcript card for a generated design result (Lab 1 `card:*`): one renderer with two densities.
 *
 * B (newest result): a bordered card with Variant tabs, the mode switch and Open in Details on top, a fixed 420 px live
 * preview (tabs, building and failure never reflow the transcript), and Select to Mix, Regenerate, Restore turn and
 * the one filled Implement below. A (older, or open in Details): the same card border and header over a strip of
 * live thumbnails, with In Details / Open in Details and a quiet Implement. `designPanelCardDensity` decides which.
 * Previews draw through the same frame renderer as the canvas, scaled, so the card and Details show the same design.
 */
import { useLayoutEffect, useRef, useState } from 'react';

import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';

import { DesignStylesheet } from './DesignStylesheet.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import {
  attachDesignFrameRenderer,
  type DesignFontFace,
  type DesignFrameRenderer,
} from '../render/renderDesignFrame.js';
import { DESIGN_EDITOR_CSS } from './editor/designEditorCss.js';
import { DESIGN_EDITOR_PARTS_CSS } from './editor/designEditorParts.js';
import { readDesignImageHistogram } from './editor/designHistogram.js';
import { DesignIcon } from './editor/designIcons.js';
import {
  designMixCounts,
  type DesignMixPart,
} from './editor/designNavigation.js';
import { designViewports } from './editor/designWorkProjection.js';

export type DesignPanelPreview = Readonly<{
  work: DesignWorkV1;
  resolveAsset?: (assetId: string) => string | null;
  fonts?: readonly DesignFontFace[];
}>;

export type DesignPanelVariant = Readonly<{
  id: string;
  index: number;
  title: string;
  frameId?: string;
  status: 'building' | 'ready' | 'failed';
  /** Why a variant failed, as its owner said it (shown with Retry). */
  error?: string;
  /** The model that drew it (multi-model Workflow runs only). */
  model?: string;
}> & Partial<DesignPanelPreview>;

export type DesignPanelCardProps = Readonly<{
  /** A shared Work for variants authored in one document. Panel runs supply a Work per ready variant. */
  work?: DesignWorkV1;
  title: string;
  variants: readonly DesignPanelVariant[];
  density: 'A' | 'B';
  inDetails: boolean;
  /** The variant in focus (B's tab; A's ringed thumbnail while it is open in Details). */
  focusVariantId: string;
  onFocusVariant: (variantId: string) => void;
  mixParts?: readonly DesignMixPart[];
  resolveAsset?: (assetId: string) => string | null;
  onOpenInDetails: (variantId: string) => void;
  onImplement: (variantId: string) => void;
  onSelectToMix?: () => void;
  onRegenerate?: () => void;
  onRestoreTurn?: () => void;
  onRetry?: (variantId: string) => void;
  /** The app's appearance: previews open in the matching mode when the work has one. */
  appearance?: 'light' | 'dark';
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
 * Every surface that draws a packaged Work (Studio, Home covers) resolves its images here, and the Levels histogram
 * samples from the same mounted media owner rather than running a second image decode pipeline.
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

function viewportOf(work: DesignWorkV1, frameId: string, viewportId?: string) {
  const frame = work.frames[frameId];
  const viewports = designViewports(work);
  return (
    viewports.find((viewport) => viewport.id === (viewportId ?? frame?.viewportId)) ??
    viewports[0] ?? { id: 'default', name: 'Desktop', width: 1280, height: 720 }
  );
}

type DesignPreviewMark = Readonly<{ nodeId: string; label: string }>;
type MarkBox = Readonly<{ label: string; left: number; top: number; width: number; height: number }>;

/** One frame drawn at its viewport and scaled to the box's width; `marks` outline and number layers (a proposal's changes). */
export function DesignFramePreview(props: DesignPanelPreview & {
  frameId: string;
  modeId: string | null;
  height: number | '100%';
  marks?: readonly DesignPreviewMark[];
  /** A linked frame drawn at this viewport instead of its own (one Social format of a template). */
  viewportId?: string;
  /**
   * A comparison slider covers the box left of this fraction of its width: each mark's number slides right to stay on
   * the uncovered side while its ring stays on the layer.
   */
  markFloor?: number;
  /**
   * `content`: a frame whose layers cover only part of its width (a few shapes on a blank frame) shows those layers
   * centred in the box, at most at their own size, instead of the whole frame scaled to the box's width.
   */
  fit?: 'width' | 'content';
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<DesignFrameRenderer | null>(null);
  const [width, setWidth] = useState(0);
  const [content, setContent] = useState<Readonly<{ x: number; y: number; scale: number }> | null>(null);
  const [markBoxes, setMarkBoxes] = useState<readonly MarkBox[]>([]);
  const viewport = viewportOf(props.work, props.frameId, props.viewportId);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    setWidth(box.getBoundingClientRect().width);
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(
      ([entry]) => entry && setWidth(entry.contentRect.width),
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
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
  const scale = content ? content.scale : width > 0 ? width / viewport.width : 0;
  // Structural layout is the preview's own, so it draws the same in the card, Details and a proposal review.
  return (
    <div ref={boxRef} className="dpc-preview" style={{ position: 'relative', overflow: 'hidden', width: '100%', height: props.height }}>
      <div
        className="dpc-stage"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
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
      {markBoxes.map((mark) => {
        const left = mark.left - 3;
        // The 18 px number straddles the ring's corner (CSS `.dpc-mark b`): slide it until all of it clears the cover.
        const shift = props.markFloor ? Math.round(Math.max(0, Math.min(mark.width + 6, props.markFloor * width - left + 9))) : 0;
        return (
          <span key={mark.label} className="dpc-mark" style={{ left, top: mark.top - 3, width: mark.width + 6, height: mark.height + 6 }}>
            <b style={shift ? { transform: `translateX(${shift}px)` } : undefined}>{mark.label}</b>
          </span>
        );
      })}
    </div>
  );
}

function VariantState({
  variant,
  onRetry,
}: {
  variant: DesignPanelVariant;
  onRetry?: DesignPanelCardProps['onRetry'];
}) {
  if (variant.status === 'building')
    return (
      <div className="dpc-state building" aria-busy="true">
        <i className="edge" />
        <span>
          <i className="dce-spin" />
          Drawing #{variant.index} {variant.title}…
        </span>
      </div>
    );
  return (
    <div className="dpc-state failed" role="alert">
      <DesignIcon name="alert" size={18} />
      <span>
        #{variant.index} {variant.title} could not be drawn.
        {variant.error ? ` ${variant.error}` : ''}
      </span>
      {onRetry ? (
        <button
          type="button"
          className="dce-btn secondary sm"
          onClick={() => onRetry(variant.id)}
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function DesignPanelCard(props: DesignPanelCardProps) {
  // Previews open in the work's mode matching the app's appearance (its first mode when it has no such mode).
  const [modeKind, setModeKind] = useState<'light' | 'dark' | null>(props.appearance ?? null);
  const focus =
    props.variants.find((variant) => variant.id === props.focusVariantId) ??
    props.variants[0];
  const counts = designMixCounts(props.mixParts ?? []);
  const mixing = (props.mixParts?.length ?? 0) > 0;
  if (!focus) return null;
  const focusWork = focus.work ?? props.work;
  const light = focusWork?.themeModes.find((mode) => mode.kind === 'light');
  const dark = focusWork?.themeModes.find((mode) => mode.kind === 'dark');
  const modeId = (work: DesignWorkV1): string | null =>
    work.themeModes.find((mode) => mode.kind === modeKind)?.id ?? work.themeModes[0]?.id ?? null;
  const selectedMode = focusWork ? modeId(focusWork) : null;
  const count = (index: number) =>
    counts.get(index) ? (
      <em className="dce-count">{counts.get(index)}</em>
    ) : null;

  if (props.density === 'B') {
    return (
      <section className="dce dpc dpc-b" aria-label={props.title}>
        <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_EDITOR_PARTS_CSS + DESIGN_PANEL_CARD_CSS} />
        <header className="dpc-head">
          <div className="dpc-tabs" role="tablist" aria-label="Variants">
            {props.variants.map((variant) => (
              <button
                key={variant.id}
                type="button"
                role="tab"
                aria-selected={variant.id === focus.id}
                className={variant.id === focus.id ? 'on' : ''}
                onClick={() => props.onFocusVariant(variant.id)}
              >
                {variant.status === 'building' ? (
                  <i className="dce-spin" />
                ) : variant.status === 'failed' ? (
                  <DesignIcon name="alert" size={13} className="bad" />
                ) : null}
                <span>{variant.title}</span>{' '}
                <small>#{variant.index}</small>
                {count(variant.index)}
              </button>
            ))}
          </div>
          <span className="sp" />
          {light && dark ? (
            <div
              className="dce-dir"
              role="radiogroup"
              aria-label="Preview mode"
            >
              <button
                type="button"
                role="radio"
                aria-checked={selectedMode === light.id}
                aria-label={light.name}
                className={selectedMode === light.id ? 'on' : ''}
                onClick={() => setModeKind('light')}
              >
                <DesignIcon name="sun" />
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={selectedMode === dark.id}
                aria-label={dark.name}
                className={selectedMode === dark.id ? 'on' : ''}
                onClick={() => setModeKind('dark')}
              >
                <DesignIcon name="moon" />
              </button>
            </div>
          ) : null}
          <button
            type="button"
            className="dce-btn ghost"
            disabled={focus.status !== 'ready'}
            onClick={() => props.onOpenInDetails(focus.id)}
          >
            <DesignIcon name="inspector" />
            Open in Details
          </button>
        </header>
        <div
          className="dpc-live"
          style={{ height: DESIGN_PANEL_CARD_PREVIEW_HEIGHT }}
        >
          {focus.status === 'ready' && focusWork && focus.frameId ? (
            <DesignFramePreview
              work={focusWork}
              frameId={focus.frameId}
              modeId={selectedMode}
              height={DESIGN_PANEL_CARD_PREVIEW_HEIGHT}
              resolveAsset={focus.resolveAsset ?? props.resolveAsset}
              fonts={focus.fonts}
            />
          ) : (
            <VariantState variant={focus} onRetry={props.onRetry} />
          )}
        </div>
        <footer className="dpc-foot">
          {props.onSelectToMix ? (
            <button type="button" className="dce-btn ghost" disabled={focus.status !== 'ready'} onClick={props.onSelectToMix}>
              <DesignIcon name="mix" />
              {mixing ? `Mixing ${props.mixParts!.length} parts` : 'Select to Mix'}
            </button>
          ) : null}
          {props.onRegenerate ? (
            <button type="button" className="dce-btn ghost" onClick={props.onRegenerate}>
              <DesignIcon name="regenerate" />
              Regenerate
            </button>
          ) : null}
          {props.onRestoreTurn ? (
            <button type="button" className="dce-btn ghost" onClick={props.onRestoreTurn}>
              <DesignIcon name="restore" />
              Restore turn
            </button>
          ) : null}
          <span className="sp" />
          <button
            type="button"
            className="dce-btn primary"
            disabled={focus.status !== 'ready'}
            onClick={() => props.onImplement(focus.id)}
          >
            <DesignIcon name="implement" />
            Implement #{focus.index}
          </button>
        </footer>
      </section>
    );
  }

  return (
    <section className="dce dpc dpc-a" aria-label={props.title}>
      <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_EDITOR_PARTS_CSS + DESIGN_PANEL_CARD_CSS} />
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
              className={`dpc-thumb${props.inDetails && variant.id === focus.id ? ' on' : ''}`}
              aria-label={`Open #${variant.index} ${variant.title} in Details`}
              disabled={variant.status !== 'ready'}
              onClick={() => props.onOpenInDetails(variant.id)}
            >
              <span className="pic">
                {variant.status === 'ready' && work && variant.frameId ? (
                  <DesignFramePreview
                    work={work}
                    frameId={variant.frameId}
                    modeId={modeId(work)}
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
      <footer className="dpc-foot a">
        <button
          type="button"
          className={`dce-btn ${props.inDetails ? 'pressed' : 'secondary'}`}
          aria-pressed={props.inDetails}
          disabled={focus.status !== 'ready'}
          onClick={() => props.onOpenInDetails(focus.id)}
        >
          <DesignIcon name="inspector" />
          {props.inDetails ? 'In Details' : 'Open in Details'}
        </button>
        {mixing ? (
          <span className="dpc-mixing">
            Mixing {props.mixParts!.length} parts
          </span>
        ) : (
          <button
            type="button"
            className="dce-btn ghost"
            disabled={focus.status !== 'ready'}
            onClick={() => props.onImplement(focus.id)}
          >
            <DesignIcon name="implement" />
            Implement #{focus.index}
          </button>
        )}
        <span className="sp" />
        {props.onRegenerate ? (
          <button type="button" className="dce-ib" aria-label="Regenerate" title="Regenerate" onClick={props.onRegenerate}>
            <DesignIcon name="regenerate" />
          </button>
        ) : null}
        {props.onRestoreTurn ? (
          <button type="button" className="dce-ib" aria-label="More" title="More" onClick={props.onRestoreTurn}>
            <DesignIcon name="more" />
          </button>
        ) : null}
      </footer>
    </section>
  );
}

export const DESIGN_PANEL_CARD_CSS = `
.dce.dpc{height:auto;overflow:visible;border-radius:12px;box-shadow:inset 0 0 0 1px var(--dce-border);background:var(--dce-base)}
.dpc .sp{flex:1}
.dpc-head{display:flex;align-items:center;gap:8px;height:44px;padding:0 10px 0 8px}
.dpc-tabs{display:flex;gap:2px}
.dpc-tabs button{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:8px;font-size:var(--dce-label-size);color:var(--dce-text2)}
.dpc-tabs small{font-size:var(--dce-micro-size);color:var(--dce-text2)}
.dpc-tabs button:hover{color:var(--dce-text)}
.dpc-tabs button.on{background:var(--dce-row-sel);color:var(--dce-text);font-weight:var(--dce-semi)}
.dpc-tabs .bad{color:var(--happier-plugin-color-danger,#E5484D)}
.dpc-head .dce-btn{height:30px;padding:0 8px}
.dpc-live{position:relative;overflow:hidden;background:var(--dce-canvas);border-top:1px solid var(--dce-divider);border-bottom:1px solid var(--dce-divider)}
.dpc-preview{position:relative;overflow:hidden;width:100%}
.dpc-stage{position:absolute;left:0;top:0;transform-origin:0 0}
.dpc-host{display:block}
.dpc-state{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:10px;padding:16px;color:var(--dce-text2);font-size:var(--dce-body-size);text-align:center}
.dpc-state span{display:inline-flex;align-items:center;gap:8px}
.dpc-state.building .edge{position:absolute;left:0;right:0;top:38%;height:1px;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--dce-text) 30%,transparent),transparent)}
.dpc-state.failed svg{color:var(--happier-plugin-color-danger,#E5484D);flex:none}
.dpc-foot{display:flex;align-items:center;gap:2px;height:52px;padding:0 10px 0 6px}
.dpc-foot .dce-btn{height:32px;padding:0 10px}
.dpc-foot .dce-btn.primary{padding:0 12px}
.dpc-foot .dce-btn:disabled{opacity:.45;cursor:default}
.dce-btn.pressed{background:var(--dce-row-sel)}
.dpc-fold{display:flex;align-items:center;gap:10px;height:44px;padding:0 14px 0 16px;border-bottom:1px solid var(--dce-divider);color:var(--dce-text2)}
.dpc-fold b{color:var(--dce-text);font-size:var(--dce-label-size);font-weight:var(--dce-semi)}
.dpc-strip{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:10px 10px 4px}
.dpc-thumb{display:flex;flex-direction:column;gap:6px;text-align:left;min-width:0}
.dpc-thumb .pic{position:relative;display:block;height:64px;border-radius:6px;overflow:hidden;background:var(--dce-canvas);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dpc-thumb .pic .dpc-preview{border-radius:6px}
.dpc-thumb.on .pic{box-shadow:0 0 0 2px var(--dce-text)}
.dpc-thumb .lab{display:flex;align-items:center;gap:6px;font-size:var(--dce-body-size);font-weight:var(--dce-medium);white-space:nowrap;overflow:hidden}
.dpc-thumb .lab i{font-style:normal;width:18px;height:18px;border-radius:9px;display:grid;place-items:center;font-size:var(--dce-micro-size);color:var(--dce-text2);box-shadow:inset 0 0 0 1px var(--dce-border);flex:none}
.dpc-foot.a{height:48px;padding:0 8px 4px 10px}
.dpc-mixing{color:var(--dce-text2);font-size:var(--dce-body-size);padding:0 8px}
`;
