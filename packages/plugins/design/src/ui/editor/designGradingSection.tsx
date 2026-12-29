/**
 * The Effects list's Color grading row (plan U2b.3, U2b.5): Levels (a tonal histogram for an image layer, the black →
 * white track with Black, Mid and White points, Exposure, Tint) or Duotone (two colour wells), and the effect's Opacity.
 * Each change is one atomic `layers/edit` batch from `designGrading.ts`.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  DesignLayerEditV1,
  DesignLayerTreeV1,
} from '../../artifacts/designWorkV1.js';
import type { DesignFilterPart } from './designEffects.js';
import { DesignColorWell, DesignTokenPicker, swatchOf, tokenOf } from './designColorControls.js';
import { isColor } from './designEditorParts.js';
import {
  EffectRow,
  numberField,
  RemoveButton,
  Segmented,
  Slider,
} from './designEffectControls.js';
import {
  addDesignGrading,
  canGradeDesignLayer,
  designGradingOf,
  removeDesignGrading,
  setDesignGrading,
  DESIGN_DEFAULT_DUOTONE,
  DESIGN_NEUTRAL_LEVELS,
  type DesignGrading,
  type DesignLevels,
} from './designGrading.js';
import { readDesignImageHistogram } from './designHistogram.js';
import { say } from '../designText.js';

type Batch =
  | ((operations: DesignLayerEditV1[] | undefined) => void)
  | undefined;

/** The Add effect menu's Color grading entry: offered when the layer can take a grading filter. */
export function designGradingMenuEntry({
  tree,
  layerId,
  filter,
  onBatch,
}: {
  tree: DesignLayerTreeV1;
  layerId: string;
  filter: readonly DesignFilterPart[] | undefined;
  onBatch: Batch;
}) {
  return {
    add:
      onBatch && filter && canGradeDesignLayer(tree, layerId)
        ? () => onBatch(addDesignGrading(tree, layerId, DESIGN_NEUTRAL_LEVELS, undefined, filter))
        : undefined,
  };
}

type AssetHistogramResolver = ((assetId: string) => string | null) & Readonly<{
  readHistogram?: (assetId: string, doc: Document) => Promise<readonly number[] | null>;
}>;

/**
 * The image's histogram, sampled through the mounted media owner when available (no second image decode, survives
 * Inspector remounts and selection switches for the current Work) or read once per URL as fallback.
 */
function useImageHistogram(
  assetId: string | null,
  resolveAsset?: AssetHistogramResolver | undefined,
) {
  const src = assetId !== null ? (resolveAsset?.(assetId) ?? null) : null;
  const cacheKey = assetId !== null && src ? `${assetId}:${src}` : null;
  const [read, setRead] = useState<Readonly<{
    key: string;
    bins: readonly number[] | null;
  }> | null>(null);
  useEffect(() => {
    if (!cacheKey || !assetId || !src || read?.key === cacheKey) return;
    let live = true;
    const sample = resolveAsset?.readHistogram
      ? resolveAsset.readHistogram(assetId, document)
      : readDesignImageHistogram(src, document);
    void sample.then((bins) => {
      if (live) setRead({ key: cacheKey, bins });
    });
    return () => {
      live = false;
    };
  }, [assetId, cacheKey, resolveAsset, src]); // eslint-disable-line react-hooks/exhaustive-deps -- a settled read for this asset is kept
  return cacheKey && read?.key === cacheKey ? read.bins : null;
}

function Histogram({
  bins,
  black,
  white,
}: {
  bins: readonly number[];
  black: number;
  white: number;
}) {
  const peak = Math.max(...bins, 1);
  const last = Math.max(1, bins.length - 1);
  const path = `M0 40 ${bins.map((count, i) => `L${((i / last) * 128).toFixed(2)} ${(40 - (count / peak) * 36).toFixed(2)}`).join(' ')} L128 40 Z`;
  return (
    <div className="dce-hist" role="img" aria-label={say('plugins.design.ui.tonalHistogram', 'Tonal histogram')}>
      <svg viewBox="0 0 128 40" preserveAspectRatio="none" aria-hidden="true">
        <path d={path} fill="currentColor" />
      </svg>
      {/* The tones clipped to black or white, hatched outside the two points. */}
      <i className="cl l" style={{ width: `${(black / 255) * 100}%` }} />
      <i
        className="cl r"
        style={{ width: `${((255 - white) / 255) * 100}%` }}
      />
    </div>
  );
}

/** One point on the levels track: a native range (keyboard and screen readers) that commits when its gesture ends. */
function LevelPoint({
  name,
  kind,
  value,
  onPreview,
  onCommit,
  disabled,
}: {
  name: string;
  kind: 'black' | 'mid' | 'white';
  value: number;
  onPreview: (value: number) => void;
  onCommit: (value: number) => void;
  disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ onPreview, onCommit });
  latest.current = { onPreview, onCommit };
  useLayoutEffect(() => {
    if (input.current) input.current.value = String(Math.round(value));
  }, [value]);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const move = () => latest.current.onPreview(Number(element.value));
    const end = () => latest.current.onCommit(Number(element.value));
    element.addEventListener('input', move);
    element.addEventListener('change', end);
    return () => {
      element.removeEventListener('input', move);
      element.removeEventListener('change', end);
    };
  }, []);
  return (
    <input
      ref={input}
      type="range"
      className={kind}
      min={0}
      max={255}
      step={1}
      defaultValue={Math.round(value)}
      aria-label={name}
      disabled={disabled}
    />
  );
}

/** The mid point sits at 0.5^gamma between black and white, as levels controls draw it. */
const midPosition = (levels: DesignLevels) =>
  levels.black + (levels.white - levels.black) * 0.5 ** levels.mid;
function gammaAt(levels: DesignLevels, position: number) {
  const fraction = Math.min(
    0.99,
    Math.max(
      0.01,
      (position - levels.black) / Math.max(1, levels.white - levels.black),
    ),
  );
  return Number(
    Math.min(9.99, Math.max(0.1, Math.log(fraction) / Math.log(0.5))).toFixed(
      2,
    ),
  );
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function DesignGradingRow({
  tree,
  layerId,
  tokens,
  onBatch,
  onPreview,
  resolveAsset,
}: {
  tree: DesignLayerTreeV1;
  layerId: string;
  tokens: Readonly<Record<string, string>>;
  onBatch: Batch;
  /** Paints a drag's grading on the canvas without writing it; `null` ends it. */
  onPreview?: ((operations: readonly DesignLayerEditV1[] | null) => void) | undefined;
  resolveAsset?: ((assetId: string) => string | null) | undefined;
}) {
  // The grading a drag is showing: its numbers and points follow the canvas until the release writes it.
  const [held, setHeld] = useState<DesignGrading | null>(null);
  const grading = held ?? designGradingOf(tree, layerId);
  const layer = tree.nodes[layerId];
  // Only an image layer has tones to show; vectors, text, shapes and groups show the sliders alone.
  const assetId =
    layer?.kind === 'element' &&
    layer.namespace === 'html' &&
    layer.tag === 'img' &&
    layer.assetId !== undefined
      ? layer.assetId
      : null;
  const bins = useImageHistogram(grading?.kind === 'levels' ? assetId : null, resolveAsset);
  if (!grading) return null;
  const set = (next: DesignGrading) =>
    onBatch?.(setDesignGrading(tree, layerId, next));
  /** A drag shows its grading on the canvas and writes it once, when it ends. */
  const drag = (at: (value: number) => DesignGrading) => ({
    onPreview: (value: number) => { const next = at(value); setHeld(next); onPreview?.(setDesignGrading(tree, layerId, next) ?? null); },
    onCommit: (value: number) => { setHeld(null); onPreview?.(null); set(at(value)); },
  });
  const disabled = !onBatch;
  const colorTokens = grading.kind === 'duotone' && !disabled
    ? Object.entries(tokens).filter(([, value]) => isColor(value))
    : [];
  const paint = (value: string) => swatchOf(value, tokens) ?? value;
  return (
    <EffectRow
      icon="grade"
      title={say('plugins.design.ui.colorGrading', 'Color grading')}
      summary={`${grading.kind === 'duotone' ? say('plugins.design.ui.duotone', 'Duotone') : say('plugins.design.ui.levels', 'Levels')} · ${grading.opacity}%`}
      actions={
        <RemoveButton
          name={say('plugins.design.ui.colorGradingInline', 'color grading')}
          onRemove={
            onBatch
              ? () => onBatch(removeDesignGrading(tree, layerId))
              : undefined
          }
        />
      }
    >
      <Segmented
        name={say('plugins.design.ui.grading', 'Grading')}
        value={grading.kind}
        disabled={disabled}
        options={[
          ['levels', say('plugins.design.ui.levels', 'Levels')],
          ['duotone', say('plugins.design.ui.duotone', 'Duotone')],
        ]}
        onPick={(kind) =>
          set(
            kind === 'duotone'
              ? { ...DESIGN_DEFAULT_DUOTONE, opacity: grading.opacity }
              : { ...DESIGN_NEUTRAL_LEVELS, opacity: grading.opacity },
          )
        }
      />
      {grading.kind === 'levels' ? (
        <>
          {bins ? (
            <Histogram
              bins={bins}
              black={grading.black}
              white={grading.white}
            />
          ) : null}
          <div className="dce-lvt">
            <LevelPoint
              name={say('plugins.design.ui.blackPoint', 'Black point')}
              kind="black"
              value={grading.black}
              disabled={disabled}
              {...drag((black) => ({ ...grading, black: clamp(black, 0, grading.white - 2) }))}
            />
            <LevelPoint
              name={say('plugins.design.ui.midPointGamma', 'Mid point (gamma)')}
              kind="mid"
              value={midPosition(grading)}
              disabled={disabled}
              {...drag((position) => ({ ...grading, mid: gammaAt(grading, position) }))}
            />
            <LevelPoint
              name={say('plugins.design.ui.whitePoint', 'White point')}
              kind="white"
              value={grading.white}
              disabled={disabled}
              {...drag((white) => ({ ...grading, white: clamp(white, grading.black + 2, 255) }))}
            />
          </div>
          <div className="dce-fx-xy three">
            <label className="dce-fx-cell">
              <span>{say('plugins.design.ui.black', 'Black')}</span>
              {numberField(
                say('plugins.design.ui.black', 'Black'),
                grading.black,
                disabled
                  ? undefined
                  : (black) =>
                      set({
                        ...grading,
                        black: clamp(Math.round(black), 0, grading.white - 2),
                      }),
                null,
                { min: 0, max: grading.white - 2 },
              )}
            </label>
            <label className="dce-fx-cell">
              <span>{say('plugins.design.ui.mid', 'Mid')}</span>
              {numberField(
                say('plugins.design.ui.mid', 'Mid'),
                grading.mid,
                disabled
                  ? undefined
                  : (mid) => set({ ...grading, mid: clamp(mid, 0.1, 9.99) }),
                null,
                { min: 0.1, max: 9.99 },
              )}
            </label>
            <label className="dce-fx-cell">
              <span>{say('plugins.design.ui.white', 'White')}</span>
              {numberField(
                say('plugins.design.ui.white', 'White'),
                grading.white,
                disabled
                  ? undefined
                  : (white) =>
                      set({
                        ...grading,
                        white: clamp(Math.round(white), grading.black + 2, 255),
                      }),
                null,
                { min: grading.black + 2, max: 255 },
              )}
            </label>
          </div>
          <Slider
            name={say('plugins.design.ui.exposure', 'Exposure')}
            value={grading.exposure}
            min={-3}
            max={3}
            step={0.1}
            disabled={disabled}
            {...drag((exposure) => ({ ...grading, exposure }))}
          />
          <Slider
            name={say('plugins.design.ui.tint', 'Tint')}
            value={grading.tint}
            min={-100}
            max={100}
            disabled={disabled}
            {...drag((tint) => ({ ...grading, tint }))}
          />
        </>
      ) : (
        <>
          <div
            className="dce-ramp"
            style={{
              background: `linear-gradient(90deg, ${paint(grading.shadows)}, ${paint(grading.highlights)})`,
            }}
          />
          <div className="dce-wells">
            {(['shadows', 'highlights'] as const).map((tone) => {
              const name = tone === 'shadows' ? say('plugins.design.ui.shadows', 'Shadows') : say('plugins.design.ui.highlights', 'Highlights');
              const value = grading[tone];
              const colour = paint(value);
              const label = tokenOf(value) ?? value.toUpperCase();
              return (
                <div key={tone} className="dce-well">
                  {disabled ? (
                    <span className="sw" style={{ background: colour }} />
                  ) : (
                    <DesignColorWell name={name} colour={colour}
                      onPick={(picked) => set({ ...grading, [tone]: picked })} />
                  )}
                  <span className="x">
                    <b>{name}</b>
                    <span className="mono" title={label}>{label}</span>
                  </span>
                  {colorTokens.length ? (
                    <DesignTokenPicker name={name} value={value} tokens={colorTokens}
                      onPick={(token) => set({ ...grading, [tone]: `var(${token})` })} />
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}
      <Slider
        name={say('plugins.design.ui.opacity', 'Opacity')}
        unit="%"
        value={grading.opacity}
        min={0}
        max={100}
        disabled={disabled}
        {...drag((opacity) => ({ ...grading, opacity }))}
      />
    </EffectRow>
  );
}
