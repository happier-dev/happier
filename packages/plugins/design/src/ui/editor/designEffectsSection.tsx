/**
 * Inspector v2 Effects (plan U2b.1 effects, U2b.3, U2b.5): Rotation, the Effects list with one grouped Add effect menu
 * (shadows, blur, progressive blur, filters, color grading), Clip & mask, Text effects and Blend
 * (a dashed stroke lives in the Stroke section). Every control writes the layer's CSS through `set_styles`, or one atomic `layers/edit` batch for the grading
 * filter and the progressive blur band, so each change is one Undo and Export writes what the canvas shows.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type {
  DesignLayerEditV1,
  DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import {
  DesignColorWell,
  DesignTokenPicker,
  swatchOf,
} from './designColorControls.js';
import { isColor } from './designEditorParts.js';
import { Field } from './designField.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
import { designLayerName } from './designWorkProjection.js';
import {
  addDesignProgressiveBlur,
  canAddDesignProgressiveBlur,
  designBlurOf,
  designBlurPatch,
  designClipOf,
  designClipPatch,
  designColorAlpha,
  designFilterAdjusted,
  designFilterAmount,
  designFlipPatch,
  designGradientTextOf,
  designGradientTextPatch,
  designMaskFadeOf,
  designMaskFadePatch,
  designProgressiveBlurOf,
  designRotationOf,
  designRotationPatch,
  designShadowEntries,
  designShadowPreset,
  designShadowsPatch,
  designTextStrokeOf,
  designTextStrokePatch,
  parseDesignFilter,
  parseDesignShadows,
  removeDesignProgressiveBlur,
  serializeDesignFilter,
  serializeDesignShadows,
  setDesignFilterAmount,
  setDesignProgressiveBlur,
  withDesignColorAlpha,
  DESIGN_BLEND_MODES,
  DESIGN_FADE_DIRECTIONS,
  DESIGN_FILTER_ADJUSTMENTS,
  DESIGN_SHADOW_INK,
  DESIGN_SHADOW_PRESETS,
  type DesignFade,
  type DesignShadow,
  type DesignShadowEntry,
  type DesignShadowPreset,
  type DesignStylePatch,
} from './designEffects.js';
import {
  DesignGradingRow,
  designGradingMenuEntry,
} from './designGradingSection.js';
import { DESIGN_SWITCH_CSS, DesignSwitch, EffectRow, numberField, RemoveButton, Segmented, Slider } from './designEffectControls.js';
import { canUseDesignLayerAsMask, designLayerMask, designMaskSourceIds, setDesignMaskMode } from './designLayerCommands.js';
import { designMaskGradientCss } from '../../render/designGradients.js';
import { say, inSentence } from '../designText.js';

export type DesignEffectsProps = {
  work: DesignWorkV1;
  frameId: string;
  layerId: string;
  /** The layer's effective styles (inline over the cascade). */
  styles: Readonly<Record<string, string>>;
  tokens: Readonly<Record<string, string>>;
  /** Null on a read-only canvas. */
  onEdit: ((frameId: string, operations: DesignLayerEditV1[]) => void) | null;
  /** Use or release the layer as a mask, or mask with `sourceId` in its place. */
  onMaskLayer?: ((use: boolean, sourceId?: string) => void) | undefined;
  onPreviewGrading?: ((operations: readonly DesignLayerEditV1[] | null) => void) | undefined;
  onFocusGradient?: ((kind: 'mask' | 'progressive') => void) | undefined;
  /** The canvas renderer's asset URL owner, for the Levels histogram of an image layer. */
  resolveAsset?: ((assetId: string) => string | null) | undefined;
  /** In the phone sheet Add effect is a page of the sheet; elsewhere it is a menu on its button. */
  phone?: boolean;
};

const TEXT_SHADOW_INK = 'rgba(28, 27, 24, 0.45)';
const OUTLINE_INK = 'rgba(28, 27, 24, 0.55)';
const DEFAULT_FADE: DesignFade = { angle: 180, from: 45, to: 100 };
const DEFAULT_PROGRESSIVE = {
  mode: 'layer',
  amount: 24,
  fade: { angle: 180, from: 10, to: 90 },
} as const;
const WORDS: Readonly<Record<string, string>> = {
  soft: say('plugins.design.ui.soft', 'Soft'), elevated: say('plugins.design.ui.elevated', 'Elevated'), crisp: say('plugins.design.ui.crisp', 'Crisp'), custom: say('plugins.design.ui.custom', 'Custom'),
  blur: say('plugins.design.ui.blur', 'Blur'), spread: say('plugins.design.ui.spread', 'Spread'),
  bottom: say('plugins.design.ui.bottom', 'Bottom'), top: say('plugins.design.ui.top', 'Top'), left: say('plugins.design.ui.left', 'Left'), right: say('plugins.design.ui.right', 'Right'),
  normal: say('plugins.design.ui.normal', 'Normal'), multiply: say('plugins.design.ui.multiply', 'Multiply'), screen: say('plugins.design.ui.screen', 'Screen'), overlay: say('plugins.design.ui.overlay', 'Overlay'),
  darken: say('plugins.design.ui.darken', 'Darken'), lighten: say('plugins.design.ui.lighten', 'Lighten'), 'color-dodge': say('plugins.design.ui.colorDodge', 'Color dodge'), 'color-burn': say('plugins.design.ui.colorBurn', 'Color burn'),
  'soft-light': say('plugins.design.ui.softLight', 'Soft light'), 'hard-light': say('plugins.design.ui.hardLight', 'Hard light'), difference: say('plugins.design.ui.difference', 'Difference'),
  exclusion: say('plugins.design.ui.exclusion', 'Exclusion'), hue: say('plugins.design.ui.hue', 'Hue'), saturation: say('plugins.design.ui.saturation', 'Saturation'), color: say('plugins.design.ui.color', 'Color'),
  luminosity: say('plugins.design.ui.luminosity', 'Luminosity'),
};
const label = (value: string) =>
  WORDS[value] ?? value[0]!.toUpperCase() + value.slice(1).replace(/-/gu, ' ');

/** A colour with its opacity: the raw well, the mode's colour tokens, and the opacity as a percentage. */
function ColorAlpha({
  name,
  value,
  tokens,
  onChange,
}: {
  name: string;
  value: string;
  tokens: Readonly<Record<string, string>>;
  onChange: ((value: string) => void) | undefined;
}) {
  const { color, alpha } = designColorAlpha(value);
  const colorTokens = Object.entries(tokens).filter(([, paint]) =>
    isColor(paint),
  );
  return (
    <div className="dce-row2 dce-fx-color">
      <Field
        lead={
          <span
            className="sw"
            style={{ background: swatchOf(color, tokens) ?? color }}
          />
        }
        label={say('plugins.design.ui.colourValue', '{name} colour value', { name })}
        value={color}
        tokens={tokens}
        {...(onChange
          ? {
              onCommit: (typed: string) =>
                onChange(withDesignColorAlpha(typed, alpha)),
            }
          : {})}
      />
      {onChange ? (
        <DesignColorWell
          name={name}
          colour={swatchOf(color, tokens)}
          onPick={(picked) => onChange(withDesignColorAlpha(picked, alpha))}
        />
      ) : null}
      {onChange && colorTokens.length ? (
        <DesignTokenPicker
          name={name}
          value={color}
          tokens={colorTokens}
          onPick={(token) =>
            onChange(withDesignColorAlpha(`var(${token})`, alpha))
          }
        />
      ) : null}
      <span className="dce-fx-alpha">
        {numberField(
          say('plugins.design.ui.opacity2', '{name} opacity', { name }),
          alpha,
          onChange
            ? (next) =>
                onChange(
                  withDesignColorAlpha(color, Math.min(100, Math.max(0, next))),
                )
            : undefined,
          '%',
          { min: 0, max: 100 },
        )}
      </span>
    </div>
  );
}

/**
 * A fade as a ramp with its two ends to drag; the ramp and its captions follow the drag, and the end is written once.
 * It is a second, pointer-only way to the two sliders below it, which carry the names and the keyboard.
 */
function FadeRamp({
  fade,
  onCommit,
}: {
  fade: DesignFade;
  onCommit: ((fade: DesignFade) => void) | undefined;
}) {
  const [held, setHeld] = useState<DesignFade | null>(null);
  const { from, to } = held ?? fade;
  const end = (value: number, at: (value: number) => DesignFade) => (
    <input
      type="range"
      min={0}
      max={100}
      tabIndex={-1}
      value={value}
      disabled={!onCommit}
      onChange={(event) => setHeld(at(Number(event.currentTarget.value)))}
      onPointerUp={() => {
        if (held) onCommit?.(held);
        setHeld(null);
      }}
      onPointerCancel={() => setHeld(null)}
    />
  );
  return (
    <div className="dce-fade" aria-hidden="true">
      <div
        className="ramp"
        style={{
          background: `linear-gradient(90deg,color-mix(in srgb,var(--dce-text) 4%,transparent) ${from}%,color-mix(in srgb,var(--dce-text) 52%,transparent) ${to}%)`,
        }}
      >
        {end(from, (next) => ({ ...fade, from: Math.min(next, to) }))}
        {end(to, (next) => ({ ...fade, to: Math.max(next, from) }))}
      </div>
      <div className="ends">
        <span>{say('plugins.design.ui.fadeClearAt', '{value}% · clear', { value: from })}</span>
        <span>{say('plugins.design.ui.fadeFullAt', '{value}% · full', { value: to })}</span>
      </div>
    </div>
  );
}

/** An inspector editor's title row: the title, an optional action, and Close. */
function DialogHead({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="dce-fx-head">
      <b>{title}</b>
      {children}
      <button
        type="button"
        className="dce-ib"
        aria-label={say('plugins.design.ui.close', 'Close')}
        title={say('plugins.design.ui.close', 'Close')}
        onClick={onClose}
      >
        <DesignIcon name="x" size={14} />
      </button>
    </div>
  );
}

/** The shadow editor: Drop | Inner, presets, X / Y / Blur / Spread, an ink colour and Follow shape. */
function ShadowEditor({
  entry,
  tokens,
  onChange,
  onClose,
}: {
  entry: DesignShadowEntry;
  tokens: Readonly<Record<string, string>>;
  onChange: ((entry: DesignShadowEntry) => void) | undefined;
  onClose: () => void;
}) {
  const { shadow, follow } = entry;
  const set = (patch: Partial<DesignShadow>, nextFollow = follow) =>
    onChange?.({ shadow: { ...shadow, ...patch }, follow: nextFollow });
  const preset = designShadowPreset(shadow);
  return (
    <div className="dce-fx-pop">
      <DialogHead title={say('plugins.design.ui.shadow', 'Shadow')} onClose={onClose} />
      <Segmented
        name={say('plugins.design.ui.shadowType', 'Shadow type')}
        value={shadow.inset ? 'inner' : 'drop'}
        disabled={!onChange}
        options={[
          ['drop', say('plugins.design.ui.drop', 'Drop')],
          ['inner', say('plugins.design.ui.inner', 'Inner')],
        ]}
        onPick={(kind) =>
          set({ inset: kind === 'inner' }, kind === 'inner' ? false : follow)
        }
      />
      <div className="dce-fx-presets">
        {(Object.keys(DESIGN_SHADOW_PRESETS) as DesignShadowPreset[]).map(
          (name) => (
            <button
              key={name}
              type="button"
              className={preset === name ? 'on' : ''}
              aria-pressed={preset === name}
              disabled={!onChange}
              onClick={() =>
                set({ ...DESIGN_SHADOW_PRESETS[name], inset: shadow.inset })
              }
            >
              <i
                style={{
                  boxShadow: `${DESIGN_SHADOW_PRESETS[name].x / 3}px ${DESIGN_SHADOW_PRESETS[name].y / 3}px ${DESIGN_SHADOW_PRESETS[name].blur / 3}px ${DESIGN_SHADOW_PRESETS[name].spread / 3}px rgba(28,27,24,.45)`,
                }}
              />
              {label(name)}
            </button>
          ),
        )}
      </div>
      <div className="dce-fx-xy">
        {(['x', 'y', 'blur', 'spread'] as const).map((key) => (
          <label key={key} className="dce-fx-cell">
            <span>
              {key === 'x' || key === 'y' ? key.toUpperCase() : label(key)}
            </span>
            {numberField(
              say('plugins.design.ui.shadow2', 'Shadow {property}', { property: key === 'x' || key === 'y' ? key.toUpperCase() : inSentence(label(key)) }),
              shadow[key],
              onChange && !(key === 'spread' && follow)
                ? (next) =>
                    set({ [key]: key === 'blur' ? Math.max(0, next) : next })
                : undefined,
              null,
              key === 'blur' ? { min: 0 } : {},
            )}
          </label>
        ))}
      </div>
      <ColorAlpha
        name={say('plugins.design.ui.shadow', 'Shadow')}
        value={shadow.color}
        tokens={tokens}
        onChange={onChange ? (color) => set({ color }) : undefined}
      />
      {shadow.inset ? null : (
        <div className="dce-fx-line">
          <span className="x">
            <b>{say('plugins.design.ui.followShape', 'Follow shape')}</b>
            <span>{say('plugins.design.ui.shadowsTheVisiblePixelsNot', 'Shadows the visible pixels, not the box')}</span>
          </span>
          <DesignSwitch
            name={say('plugins.design.ui.followShape', 'Follow shape')}
            on={follow}
            disabled={!onChange}
            onFlip={() => set({}, !follow)}
          />
        </div>
      )}
    </div>
  );
}

export function DesignEffectsSection(props: DesignEffectsProps) {
  const { work, frameId, layerId, styles, tokens, onEdit } = props;
  // Effects added from the menu with nothing written yet (Filters, Clip & mask) stay open; keyed by layer at the mount.
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const effects = useRef<HTMLElement>(null);
  // The page opens at its start. Back from it, or with a mask or clip added, the Effects list and what follows it come into view.
  const reveal = useRef(false);
  useLayoutEffect(() => {
    const body = effects.current?.closest('.dce-ibody');
    if (!reveal.current || !effects.current) return;
    reveal.current = false;
    addButton.current?.focus({ preventScroll: true });
    if (body) body.scrollTop += effects.current.getBoundingClientRect().top - body.getBoundingClientRect().top;
  }, [adding, styles['mask-image'], styles['clip-path']]);
  const tree = work.frames[frameId]!.layerTree;
  const layer = tree.nodes[layerId];
  if (layer?.kind !== 'element') return null;
  const patch = onEdit
    ? (styles: DesignStylePatch) =>
        onEdit(frameId, [{ op: 'set_styles', nodeId: layerId, styles }])
    : undefined;
  const batch = onEdit
    ? (operations: DesignLayerEditV1[] | undefined) => {
        if (operations?.length) onEdit(frameId, operations);
      }
    : undefined;
  const open = (name: string) =>
    setAdded((current) => new Set(current).add(name));

  const blendMode = styles['mix-blend-mode']?.trim() || 'normal';
  const filter = parseDesignFilter(styles.filter);
  const entries = designShadowEntries(styles, filter ?? null);
  const writeShadows = (next: readonly DesignShadowEntry[]) =>
    patch?.(designShadowsPatch(styles, next));
  const adjusted = filter ? designFilterAdjusted(filter) : [];
  const blur = designBlurOf(styles, filter ?? null);
  const layerBlurPatch = designBlurPatch(styles, { mode: 'layer', amount: blur?.amount ?? 8 });
  const glassBlurPatch = designBlurPatch(styles, { mode: 'glass', amount: blur?.amount ?? 18 });
  const writeBlur = (next: DesignStylePatch | undefined) => {
    if (next) patch?.(next);
  };
  const progressive = designProgressiveBlurOf(tree, layerId);
  const clip = designClipOf(styles);
  const fade = designMaskFadeOf(styles);
  const layerMask = designLayerMask(tree, layerId);
  const maskSources = designMaskSourceIds(tree, layerId);
  const nameOf = (id: string) => designLayerName(work.frames[frameId]!, id);
  const maskAvailable = !designMaskGradientCss(styles) && !styles.mask && !layer.attributes.mask;
  const hasText =
    layer.namespace === 'html' &&
    layer.children.some((id) => tree.nodes[id]?.kind === 'text');
  const grading = designGradingMenuEntry({ tree, layerId, filter, onBatch: batch });
  const showFilters = adjusted.length > 0 || added.has('filters');
  const showClip =
    clip.kind !== 'none' || fade !== undefined || layerMask !== undefined || added.has('clip');

  const addShadow = (inset: boolean) =>
    entries &&
    writeShadows([
      ...entries,
      {
        shadow: inset
          ? {
              inset,
              x: 0,
              y: 1,
              blur: 2,
              spread: 0,
              color: 'rgba(255, 255, 255, 0.55)',
            }
          : { ...DESIGN_SHADOW_PRESETS.soft, color: DESIGN_SHADOW_INK },
        follow: false,
      },
    ]);
  type MenuItem = Readonly<{
    icon: DesignIconName;
    title: string;
    hint?: string;
    run?: (() => void) | undefined;
  }>;
  const groups: ReadonlyArray<readonly [string, readonly MenuItem[]]> = [
    ...(hasText
      ? [
          [
            say('plugins.design.ui.text', 'Text'),
            [
              {
                icon: 'textShadow',
                title: say('plugins.design.ui.textShadow', 'Text shadow'),
                run: () =>
                  patch?.({ 'text-shadow': `0 3px 10px ${TEXT_SHADOW_INK}` }),
              },
              {
                icon: 'textOutline',
                title: say('plugins.design.ui.outline', 'Outline'),
                hint: say('plugins.design.ui.aStrokeAroundEachGlyph', 'A stroke around each glyph'),
                run: () =>
                  patch?.(
                    designTextStrokePatch({ width: 1, color: OUTLINE_INK }),
                  ),
              },
              {
                icon: 'gradient',
                title: say('plugins.design.ui.gradientText', 'Gradient text'),
                hint: say('plugins.design.ui.fillTheLettersWithA', 'Fill the letters with a gradient'),
                run: () => patch?.(gradientText()),
              },
            ],
          ] as const,
        ]
      : []),
    [
      say('plugins.design.ui.shadow', 'Shadow'),
      [
        {
          icon: 'shadow',
          title: say('plugins.design.ui.dropShadow', 'Drop shadow'),
          hint: say('plugins.design.ui.addAnotherTheyStack', 'Add another; they stack'),
          run: entries ? () => addShadow(false) : undefined,
        },
        {
          icon: 'innerShadow',
          title: say('plugins.design.ui.innerShadow', 'Inner shadow'),
          hint: say('plugins.design.ui.insideTheEdge', 'Inside the edge'),
          run: entries ? () => addShadow(true) : undefined,
        },
      ],
    ],
    [
      say('plugins.design.ui.blur', 'Blur'),
      [
        {
          icon: 'blur',
          title: say('plugins.design.ui.layerBlur', 'Layer blur'),
          run: !blur && layerBlurPatch ? () => writeBlur(layerBlurPatch) : undefined,
        },
        {
          icon: 'blur',
          title: say('plugins.design.ui.backgroundGlass', 'Background glass'),
          run: !blur && glassBlurPatch ? () => writeBlur(glassBlurPatch) : undefined,
        },
        {
          icon: 'progressiveBlur',
          title: say('plugins.design.ui.progressiveBlur', 'Progressive blur'),
          hint: say('plugins.design.ui.fadesInAcrossTheLayer', 'Fades in across the layer'),
          run: !progressive && canAddDesignProgressiveBlur(tree, layerId)
            ? () =>
                batch?.(
                  addDesignProgressiveBlur(
                    tree,
                    layerId,
                    styles,
                    DEFAULT_PROGRESSIVE,
                  ),
                )
            : undefined,
        },
      ],
    ],
    [
      say('plugins.design.ui.adjust', 'Adjust'),
      [
        {
          icon: 'filters',
          title: say('plugins.design.ui.filters', 'Filters'),
          hint: say('plugins.design.ui.brightnessContrastHueAnd6', 'Brightness, contrast, hue and 6 more'),
          run: filter ? () => open('filters') : undefined,
        },
        {
          icon: 'grade',
          title: say('plugins.design.ui.colorGrading', 'Color grading'),
          hint: say('plugins.design.ui.levelsOrDuotone', 'Levels or duotone'),
          run: grading.add,
        },
      ],
    ],
    [
      say('plugins.design.ui.clipMask', 'Clip & mask'),
      [
        ...(props.onMaskLayer && (layerMask || canUseDesignLayerAsMask(tree, layerId)) ? [{
          icon: layerMask ? 'unmask' as const : 'mask' as const,
          title: layerMask ? say('plugins.design.ui.releaseMask', 'Release mask') : say('plugins.design.ui.useAsMask', 'Use as mask'),
          run: () => props.onMaskLayer?.(!layerMask),
        }] : []),
        {
          icon: 'clipShape',
          title: say('plugins.design.ui.clip', 'Clip'),
          hint: say('plugins.design.ui.insetOrEllipse', 'Inset or ellipse'),
          run:
            clip.kind === 'none'
              ? () => { reveal.current = true; patch?.(designClipPatch({ kind: 'inset', amount: 8 })); }
              : undefined,
        },
        {
          icon: 'mask',
          title: say('plugins.design.ui.gradientFade', 'Gradient fade'),
          hint: say('plugins.design.ui.anAlphaMask', 'An alpha mask'),
          run: maskAvailable ? () => { reveal.current = true; patch?.(designMaskFadePatch(DEFAULT_FADE)); } : undefined,
        },
      ],
    ],
  ];
  function gradientText() {
    const inks = Object.entries(tokens)
      .filter(([, paint]) => isColor(paint))
      .slice(0, 2)
      .map(([token]) => `var(${token})`);
    const [
      from = styles.color && isColor(styles.color) ? styles.color : '#1c1b18',
      to = '#f3b48f',
    ] = inks;
    return designGradientTextPatch(
      styles,
      `linear-gradient(100deg, ${from} 0%, ${to} 100%)`,
    );
  }

  const rotation = designRotationOf(styles) ?? 0;
  // CSS writes a layer's opacity as a number or a percentage; the field reads both as a percentage.
  const written = Number.parseFloat(styles.opacity ?? '');
  const opacity = Number.isFinite(written) ? Math.round(styles.opacity!.trim().endsWith('%') ? written : written * 100) : 100;
  const rotationLabel = say('plugins.design.ui.rotation', 'Rotation');
  const flip = (axis: 'x' | 'y') => {
    const next = designFlipPatch(styles, axis);
    if (next) patch?.(next);
  };
  const shadowName = (entry: DesignShadowEntry) =>
    entry.shadow.inset ? say('plugins.design.ui.innerShadow', 'Inner shadow') : say('plugins.design.ui.dropShadow', 'Drop shadow');
  const gradientFill = designGradientTextOf(styles);
  const stroke = designTextStrokeOf(styles);
  const [textShadow, ...otherTextShadows] = parseDesignShadows(styles['text-shadow']) ?? [];
  const editTextShadow = (shadow: DesignShadow) =>
    patch?.({ 'text-shadow': serializeDesignShadows([shadow, ...otherTextShadows]) });

  const addRows = (close: () => void) =>
    groups.map(([group, items]) => (
      <div key={group} role="group" aria-label={group}>
        <div className="h" aria-hidden="true">
          {group}
        </div>
        {items.map((item) => (
          <button
            key={item.title}
            type="button"
            role="menuitem"
            className="dce-mi2 dce-fx-mi"
            disabled={!item.run}
            onClick={() => {
              close();
              item.run?.();
            }}
          >
            <DesignIcon name={item.icon} />
            <span className="x">
              <b>{item.title}</b>
              {item.hint ? <span>{item.hint}</span> : null}
            </span>
          </button>
        ))}
      </div>
    ));
  const closeAdd = () => { reveal.current = true; setAdding(false); };
  if (adding && onEdit) return (
    <div ref={(page) => { effects.current = page; }} className="dce-fx-page" onKeyDown={(event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeAdd();
    }}>
      <div className="dce-fx-pagehead">
        <button type="button" className="dce-btn ghost" autoFocus onClick={closeAdd} aria-label={say('plugins.design.ui.style', 'Style')}>
          <DesignIcon name="back" />{say('plugins.design.ui.style', 'Style')}
        </button>
        <b>{say('plugins.design.ui.addEffect', 'Add effect')}</b>
      </div>
      <div className="dce-fx-add" role="menu" aria-label={say('plugins.design.ui.addEffect', 'Add effect')}>{addRows(closeAdd)}</div>
    </div>
  );

  return (
    <>
      <section className="dce-sec">
        <div className="dce-sh">
          <span>{rotationLabel}</span>
          <span className="dce-fx-acts">
            {patch && rotation !== 0 ? (
              <button
                type="button"
                className="dce-fx-link"
                aria-label={say('plugins.design.ui.reset', 'Reset {label}', { label: inSentence(rotationLabel) })}
                onClick={() => patch(designRotationPatch(0))}
              >
                {say('plugins.design.ui.reset2', 'Reset')}
              </button>
            ) : null}
            <button
              type="button"
              className="dce-ib"
              aria-label={say('plugins.design.ui.rotate90', 'Rotate 90°')}
              title={say('plugins.design.ui.rotate90', 'Rotate 90°')}
              disabled={!patch}
              onClick={() => patch?.(designRotationPatch(rotation + 90))}
            >
              <DesignIcon name="rotate" size={15} />
            </button>
            <button
              type="button"
              className="dce-ib"
              aria-label={say('plugins.design.ui.flipHorizontal', 'Flip horizontal')}
              title={say('plugins.design.ui.flipHorizontal', 'Flip horizontal')}
              disabled={!patch}
              onClick={() => flip('x')}
            >
              <DesignIcon name="flipH" size={15} />
            </button>
            <button
              type="button"
              className="dce-ib"
              aria-label={say('plugins.design.ui.flipVertical', 'Flip vertical')}
              title={say('plugins.design.ui.flipVertical', 'Flip vertical')}
              disabled={!patch}
              onClick={() => flip('y')}
            >
              <DesignIcon name="flipV" size={15} />
            </button>
          </span>
        </div>
        <div className="dce-row2">
          <Slider
            name={say('plugins.design.ui.angle', 'Angle')}
            value={rotation}
            min={-180}
            max={180}
            unit="°"
            disabled={!patch}
            onCommit={(next) => patch?.(designRotationPatch(next))}
          />
        </div>
      </section>

      <section className="dce-sec" ref={effects}>
        <div className="dce-sh">
          <span>{say('plugins.design.ui.effects', 'Effects')}</span>
          {props.phone ? (
            <button ref={addButton} type="button" className="dce-ib" aria-label={say('plugins.design.ui.addEffect', 'Add effect')} disabled={!onEdit}
              onClick={() => { reveal.current = true; setAdding(true); }}><DesignIcon name="plus" /></button>
          ) : <DesignMenu
            label={say('plugins.design.ui.addEffect', 'Add effect')}
            trigger={<DesignIcon name="plus" />}
            triggerClassName="dce-ib"
            menuClassName="dce-fx-add"
            side="beside"
            disabled={!onEdit}
          >
            {addRows}
          </DesignMenu>}
        </div>
        <div className="dce-fx-list">
          {entries ? (
            entries.map((entry, index) => {
              const name = `${inSentence(shadowName(entry))} ${index + 1}`;
              const replace = (next: DesignShadowEntry) =>
                writeShadows(
                  entries.map((current, at) => (at === index ? next : current)),
                );
              return (
                <EffectRow
                  key={index}
                  icon={entry.shadow.inset ? 'innerShadow' : 'shadow'}
                  title={shadowName(entry)}
                  summary={
                    entry.follow
                      ? say('plugins.design.ui.followsShape', 'Follows shape')
                      : label(designShadowPreset(entry.shadow) ?? 'custom')
                  }
                  actions={
                    <>
                      <DesignMenu
                        label={say('plugins.design.ui.shadow', 'Shadow')}
                        triggerLabel={say('plugins.design.ui.edit', 'Edit {name}', { name })}
                        role="dialog"
                        trigger={<DesignIcon name="sliders" size={14} />}
                        triggerClassName="dce-ib"
                        menuClassName="dce-fx-dialog"
                        align="end"
                        side="beside"
                      >
                        {(close) => (
                          <ShadowEditor
                            onClose={close}
                            entry={entry}
                            tokens={tokens}
                            onChange={patch ? replace : undefined}
                          />
                        )}
                      </DesignMenu>
                      <RemoveButton
                        name={name}
                        onRemove={
                          patch
                            ? () =>
                                writeShadows(
                                  entries.filter((_, at) => at !== index),
                                )
                            : undefined
                        }
                      />
                    </>
                  }
                />
              );
            })
          ) : (
            // A shadow list this editor cannot read stays editable as written.
            <Field
              lead={say('plugins.design.ui.shadow', 'Shadow')}
              value={styles['box-shadow'] ?? ''}
              {...(patch
                ? {
                    onCommit: (value: string) =>
                      patch({ 'box-shadow': value.trim() || null }),
                  }
                : {})}
            />
          )}
          {blur ? (
            <EffectRow
              icon="blur"
              title={blur.mode === 'glass' ? say('plugins.design.ui.backgroundGlass', 'Background glass') : say('plugins.design.ui.layerBlur', 'Layer blur')}
              summary={blur.amount}
              actions={
                <RemoveButton
                  name="blur"
                  onRemove={
                    patch
                      ? () => writeBlur(designBlurPatch(styles, null))
                      : undefined
                  }
                />
              }
            >
              <Segmented
                name={say('plugins.design.ui.blurType', 'Blur type')}
                value={blur.mode}
                disabled={!patch || !layerBlurPatch || !glassBlurPatch}
                options={[
                  ['glass', say('plugins.design.ui.backgroundGlass', 'Background glass')],
                  ['layer', say('plugins.design.ui.layerBlur', 'Layer blur')],
                ]}
                onPick={(mode) => writeBlur(mode === 'layer' ? layerBlurPatch : glassBlurPatch)}
              />
              <Slider
                name={say('plugins.design.ui.amount', 'Amount')}
                unit="px"
                value={blur.amount}
                min={0}
                max={40}
                disabled={!patch}
                onCommit={(amount) =>
                  writeBlur(designBlurPatch(styles, { ...blur, amount }))
                }
              />
            </EffectRow>
          ) : null}
          {progressive ? (
            <EffectRow
              icon="progressiveBlur"
              title={say('plugins.design.ui.progressiveBlur', 'Progressive blur')}
              summary={`${progressive.fade.angle}° · ${progressive.fade.from}→${progressive.fade.to}%`}
              actions={
                <>
                  {props.onFocusGradient ? (
                    <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.progressiveBlurCanvasHandles', 'Progressive blur canvas handles')} title={say('plugins.design.ui.progressiveBlurCanvasHandles', 'Progressive blur canvas handles')}
                      onClick={() => props.onFocusGradient?.('progressive')}><DesignIcon name="gradient" size={14} /></button>
                  ) : null}
                  <RemoveButton name={say('plugins.design.ui.progressiveBlurInline', 'progressive blur')}
                    onRemove={batch ? () => batch(removeDesignProgressiveBlur(tree, layerId)) : undefined} />
                </>
              }
            >
              {(() => {
                const set = (next: Partial<typeof progressive>) =>
                  batch?.(
                    setDesignProgressiveBlur(tree, layerId, {
                      ...progressive,
                      ...next,
                    }),
                  );
                return (
                  <>
                    <Segmented
                      name={say('plugins.design.ui.progressiveBlurType', 'Progressive blur type')}
                      value={progressive.mode}
                      disabled={!batch}
                      options={[
                        ['layer', say('plugins.design.ui.layerBlur', 'Layer blur')],
                        ['glass', say('plugins.design.ui.backgroundGlass', 'Background glass')],
                      ]}
                      onPick={(mode) => set({ mode })}
                    />
                    <Slider
                      name={say('plugins.design.ui.amount', 'Amount')}
                      unit="px"
                      value={progressive.amount}
                      min={0}
                      max={40}
                      disabled={!batch}
                      onCommit={(amount) => set({ amount })}
                    />
                    <div className="dce-fx-line">
                      <span>{say('plugins.design.ui.angle', 'Angle')}</span>
                      {numberField(
                        say('plugins.design.ui.blurFadeAngle', 'Blur fade angle'),
                        progressive.fade.angle,
                        batch
                          ? (angle) =>
                              set({ fade: { ...progressive.fade, angle } })
                          : undefined,
                        <DesignIcon name="rotate" />,
                      )}
                    </div>
                    <FadeRamp fade={progressive.fade} onCommit={batch ? (fade) => set({ fade }) : undefined} />
                    <Slider
                      name={say('plugins.design.ui.clearUntil', 'Clear until')}
                      unit="%"
                      value={progressive.fade.from}
                      min={0}
                      max={100}
                      disabled={!batch}
                      onCommit={(from) =>
                        set({ fade: { ...progressive.fade, from } })
                      }
                    />
                    <Slider
                      name={say('plugins.design.ui.fullAt', 'Full at')}
                      unit="%"
                      value={progressive.fade.to}
                      min={0}
                      max={100}
                      disabled={!batch}
                      onCommit={(to) =>
                        set({ fade: { ...progressive.fade, to } })
                      }
                    />
                  </>
                );
              })()}
            </EffectRow>
          ) : null}
          {filter && showFilters ? (
            <EffectRow
              icon="filters"
              title={say('plugins.design.ui.filters', 'Filters')}
              summary={adjusted.length ? say('plugins.design.ui.adjusted', '{count} adjusted', { count: adjusted.length }) : say('plugins.design.ui.none', 'None')}
              actions={
                <>
                  <DesignMenu
                    label={say('plugins.design.ui.filters', 'Filters')}
                    triggerLabel={say('plugins.design.ui.editFilters', 'Edit filters')}
                    role="dialog"
                    trigger={<DesignIcon name="sliders" size={14} />}
                    triggerClassName="dce-ib"
                    menuClassName="dce-fx-dialog"
                    align="end"
                    side="beside"
                  >
                    {(close) => (
                      <div className="dce-fx-pop">
                        <DialogHead title={say('plugins.design.ui.filters', 'Filters')} onClose={close}>
                          <button
                            type="button"
                            className="dce-fx-link"
                            disabled={!patch}
                            onClick={() =>
                              patch?.({
                                filter: serializeDesignFilter(
                                  DESIGN_FILTER_ADJUSTMENTS.reduce(
                                    (parts, { name }) =>
                                      setDesignFilterAmount(parts, name, null),
                                    filter,
                                  ),
                                ),
                              })
                            }
                          >
                            {say('plugins.design.ui.reset2', 'Reset')}
                          </button>
                        </DialogHead>
                        {DESIGN_FILTER_ADJUSTMENTS.map((adjustment) => (
                          <Slider
                            key={adjustment.name}
                            name={adjustment.label}
                            min={adjustment.min}
                            max={adjustment.max}
                            unit={adjustment.unit === 'deg' ? '°' : adjustment.unit}
                            disabled={!patch}
                            value={
                              designFilterAmount(filter, adjustment.name) ??
                              adjustment.neutral
                            }
                            onCommit={(amount) =>
                              patch?.({
                                filter: serializeDesignFilter(
                                  setDesignFilterAmount(
                                    filter,
                                    adjustment.name,
                                    amount,
                                  ),
                                ),
                              })
                            }
                          />
                        ))}
                      </div>
                    )}
                  </DesignMenu>
                  <RemoveButton
                    name="filters"
                    onRemove={
                      patch && adjusted.length
                        ? () =>
                            patch({
                              filter: serializeDesignFilter(
                                adjusted.reduce(
                                  (parts, { name }) =>
                                    setDesignFilterAmount(parts, name, null),
                                  filter,
                                ),
                              ),
                            })
                        : undefined
                    }
                  />
                </>
              }
            />
          ) : null}
          <DesignGradingRow
            tree={tree}
            layerId={layerId}
            tokens={tokens}
            onBatch={batch}
            onPreview={props.onPreviewGrading}
            resolveAsset={props.resolveAsset}
          />
          {clip.kind !== 'none' ? (
            <EffectRow
              icon="clipShape"
              title={say('plugins.design.ui.clip', 'Clip')}
              summary={clip.kind === 'inset' ? say('plugins.design.ui.inset', 'Inset') : clip.kind === 'ellipse' ? say('plugins.design.ui.ellipse', 'Ellipse') : label('custom')}
              actions={
                <RemoveButton
                  name={inSentence(say('plugins.design.ui.clip', 'Clip'))}
                  onRemove={patch ? () => patch(designClipPatch({ kind: 'none' })) : undefined}
                />
              }
            />
          ) : null}
          {fade ? (
            <EffectRow
              icon="mask"
              title={say('plugins.design.ui.mask', 'Mask')}
              summary={say('plugins.design.ui.gradientFade', 'Gradient fade')}
              actions={
                <RemoveButton
                  name={inSentence(say('plugins.design.ui.mask', 'Mask'))}
                  onRemove={patch ? () => patch(designMaskFadePatch(null)) : undefined}
                />
              }
            />
          ) : null}
          {!filter ? (
            <Field
              lead={say('plugins.design.ui.filter', 'Filter')}
              value={styles.filter ?? ''}
              {...(patch
                ? {
                    onCommit: (value: string) =>
                      patch({ filter: value.trim() || null }),
                  }
                : {})}
            />
          ) : null}
        </div>
      </section>

      {showClip ? (
        <section className="dce-sec">
          <div className="dce-sh">
            <span>{say('plugins.design.ui.clipMask', 'Clip & mask')}</span>
            {fade && props.onFocusGradient ? (
              <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.gradientMaskCanvasHandles', 'Gradient mask canvas handles')} title={say('plugins.design.ui.gradientMaskCanvasHandles', 'Gradient mask canvas handles')}
                onClick={() => props.onFocusGradient?.('mask')}><DesignIcon name="gradient" size={14} /></button>
            ) : null}
          </div>
          {layerMask ? (
            <div className="dce-fx-stack">
              <span>{say('plugins.design.ui.maskedBy', 'Masked by')}</span>
              <DesignMenu label={say('plugins.design.ui.maskedBy', 'Masked by')} triggerLabel={say('plugins.design.ui.maskedBy2', 'Masked by {value}', { value: nameOf(layerId) })} menuClassName="dce-fx-blends" triggerClassName="dce-f dce-fx-select"
                disabled={!props.onMaskLayer || maskSources.length < 2}
                trigger={<><DesignIcon name="mask" size={14} /><span className="v">{nameOf(layerId)}</span><DesignIcon name="chevD" size={12} /></>}>
                {(close) => maskSources.map((id) => (
                  <button key={id} type="button" role="menuitemradio" aria-checked={id === layerId} className={`dce-mi2${id === layerId ? ' on' : ''}`}
                    onClick={() => { close(); if (id !== layerId) props.onMaskLayer?.(true, id); }}>
                    <span className="t">{nameOf(id)}</span>
                    {id === layerId ? <DesignIcon name="check" size={14} /> : null}
                  </button>
                ))}
              </DesignMenu>
              <Segmented name={say('plugins.design.ui.layerMaskMode', 'Layer mask mode')} value={layerMask.mode} disabled={!batch}
                options={ [['alpha', say('plugins.design.ui.alpha', 'Alpha')], ['luminance', say('plugins.design.ui.luminance', 'Luminance')]] }
                onPick={mode => batch?.(setDesignMaskMode(tree, layerId, mode))} />
              <div className="dce-fx-line">
                <span className="x"><span>{say('plugins.design.ui.masks', 'Masks {value}', { value: nameOf(layerMask.targetId) })}</span></span>
                {props.onMaskLayer ? <button type="button" className="dce-btn ghost" onClick={() => props.onMaskLayer?.(false)}>{say('plugins.design.ui.releaseMask', 'Release mask')}</button> : null}
              </div>
            </div>
          ) : null}
          <div className="dce-fx-stack">
            <span>{say('plugins.design.ui.clip', 'Clip')}</span>
            <Segmented
              name={say('plugins.design.ui.clip', 'Clip')}
              value={clip.kind === 'other' ? undefined : clip.kind}
              disabled={!patch}
              options={[
                ['none', say('plugins.design.ui.none', 'None')],
                ['inset', say('plugins.design.ui.inset', 'Inset')],
                ['ellipse', say('plugins.design.ui.ellipse', 'Ellipse')],
              ]}
              onPick={(kind) =>
                patch?.(
                  designClipPatch(
                    kind === 'inset' ? { kind, amount: 8 } : { kind },
                  ),
                )
              }
            />
          </div>
          {clip.kind === 'inset' ? (
            <Slider
              name={say('plugins.design.ui.inset', 'Inset')}
              unit="%"
              value={clip.amount}
              min={0}
              max={50}
              disabled={!patch}
              onCommit={(amount) =>
                patch?.(designClipPatch({ kind: 'inset', amount }))
              }
            />
          ) : null}
          <div className="dce-fx-stack">
            <span>{say('plugins.design.ui.alphaMask', 'Alpha mask')}</span>
            <Segmented
              name={say('plugins.design.ui.alphaMask', 'Alpha mask')}
              value={fade ? 'fade' : 'none'}
              disabled={!patch || (!maskAvailable && !fade)}
              options={[
                ['none', say('plugins.design.ui.none', 'None')],
                ['fade', say('plugins.design.ui.gradientFade', 'Gradient fade')],
              ]}
              onPick={(kind) =>
                patch?.(
                  designMaskFadePatch(kind === 'fade' ? DEFAULT_FADE : null),
                )
              }
            />
          </div>
          {fade ? (
            <>
              <div className="dce-fx-stack">
                <span>{say('plugins.design.ui.fadesToward', 'Fades toward')}</span>
                <Segmented
                  name={say('plugins.design.ui.fadeDirection', 'Fade direction')}
                  value={
                    DESIGN_FADE_DIRECTIONS.find(
                      ([, angle]) => angle === fade.angle,
                    )?.[0]
                  }
                  disabled={!patch}
                  options={DESIGN_FADE_DIRECTIONS.map(
                    ([direction]) => [direction, label(direction)] as const,
                  )}
                  onPick={(direction) =>
                    patch?.(
                      designMaskFadePatch({
                        ...fade,
                        angle: DESIGN_FADE_DIRECTIONS.find(
                          ([name]) => name === direction,
                        )![1],
                      }),
                    )
                  }
                />
              </div>
              <div className="dce-fx-line">
                <span>{say('plugins.design.ui.angle', 'Angle')}</span>
                {numberField(
                  say('plugins.design.ui.fadeAngle', 'Fade angle'),
                  fade.angle,
                  patch
                    ? (angle) => patch(designMaskFadePatch({ ...fade, angle }))
                    : undefined,
                  <DesignIcon name="rotate" />,
                )}
              </div>
              <Slider
                name={say('plugins.design.ui.starts', 'Starts')}
                unit="%"
                value={fade.from}
                min={0}
                max={100}
                disabled={!patch}
                onCommit={(from) =>
                  patch?.(designMaskFadePatch({ ...fade, from }))
                }
              />
              <Slider
                name={say('plugins.design.ui.clearAt', 'Clear at')}
                unit="%"
                value={fade.to}
                min={0}
                max={100}
                disabled={!patch}
                onCommit={(to) => patch?.(designMaskFadePatch({ ...fade, to }))}
              />
            </>
          ) : null}
        </section>
      ) : null}

      {hasText ? (
        <>
        <section className="dce-sec">
          <div className="dce-sh">
            <span>{say('plugins.design.ui.textFill', 'Text fill')}</span>
          </div>
          <Segmented
            name={say('plugins.design.ui.textFill', 'Text fill')}
            value={gradientFill ? 'gradient' : 'solid'}
            disabled={!patch}
            options={[
              ['solid', say('plugins.design.ui.solid', 'Solid')],
              ['gradient', say('plugins.design.ui.gradient', 'Gradient')],
            ]}
            onPick={(fill) =>
              patch?.(
                fill === 'gradient'
                  ? gradientText()
                  : designGradientTextPatch(styles, null),
              )
            }
          />
        </section>
        <section className="dce-sec">
          <div className="dce-sh">
            <span>{say('plugins.design.ui.textEffects', 'Text effects')}</span>
          </div>
          <div className="dce-fx-list">
            <EffectRow
              icon="textOutline"
              title={say('plugins.design.ui.outline', 'Outline')}
              summary={stroke ? `${stroke.width} px` : say('plugins.design.ui.off', 'Off')}
              actions={
                <DesignSwitch
                  name={say('plugins.design.ui.outline', 'Outline')}
                  on={stroke !== undefined}
                  disabled={!patch}
                  onFlip={() =>
                    patch?.(
                      designTextStrokePatch(
                        stroke ? null : { width: 1, color: OUTLINE_INK },
                      ),
                    )
                  }
                />
              }
            >
              {stroke ? (
                <>
                  <Slider
                    name={say('plugins.design.ui.width', 'Width')}
                    unit="px"
                    value={stroke.width}
                    min={0}
                    max={4}
                    step={0.5}
                    disabled={!patch}
                    onCommit={(width) =>
                      patch?.(
                        designTextStrokePatch(
                          width > 0 ? { ...stroke, width } : null,
                        ),
                      )
                    }
                  />
                  <ColorAlpha
                    name={say('plugins.design.ui.outline', 'Outline')}
                    value={stroke.color}
                    tokens={tokens}
                    onChange={
                      patch
                        ? (color) =>
                            patch(designTextStrokePatch({ ...stroke, color }))
                        : undefined
                    }
                  />
                </>
              ) : null}
            </EffectRow>
            <EffectRow
              icon="textShadow"
              title={say('plugins.design.ui.textShadow', 'Text shadow')}
              summary={
                textShadow
                  ? label(designShadowPreset(textShadow) ?? 'soft')
                  : say('plugins.design.ui.off', 'Off')
              }
              actions={
                <DesignSwitch
                  name={say('plugins.design.ui.textShadow', 'Text shadow')}
                  on={textShadow !== undefined}
                  disabled={!patch}
                  onFlip={() =>
                    patch?.({
                      'text-shadow': textShadow
                        ? null
                        : `0 3px 10px ${TEXT_SHADOW_INK}`,
                    })
                  }
                />
              }
            >
              {textShadow ? (
                <>
                  <div className="dce-fx-xy three">
                    {(['x', 'y', 'blur'] as const).map((key) => (
                      <label key={key} className="dce-fx-cell">
                        <span>
                          {key === 'blur' ? say('plugins.design.ui.blur', 'Blur') : key.toUpperCase()}
                        </span>
                        {numberField(
                          say('plugins.design.ui.textShadow2', 'Text shadow {key}', { key }),
                          textShadow[key],
                          patch
                            ? (next) => editTextShadow({
                                ...textShadow,
                                [key]: key === 'blur' ? Math.max(0, next) : next,
                              })
                            : undefined,
                          null,
                          key === 'blur' ? { min: 0 } : {},
                        )}
                      </label>
                    ))}
                  </div>
                  <ColorAlpha
                    name={say('plugins.design.ui.textShadow', 'Text shadow')}
                    value={textShadow.color}
                    tokens={tokens}
                    onChange={
                      patch
                        ? (color) => editTextShadow({ ...textShadow, color })
                        : undefined
                    }
                  />
                </>
              ) : null}
            </EffectRow>
          </div>
        </section>
        </>
      ) : null}

      <section className="dce-sec">
        <div className="dce-sh">
          <span>{say('plugins.design.ui.blend', 'Blend')}</span>
        </div>
        <div className="dce-row2">
          <DesignMenu
            label={say('plugins.design.ui.blendModes', 'Blend modes')}
            triggerLabel={say('plugins.design.ui.blendMode', 'Blend mode')}
            align="start"
            menuClassName="dce-fx-blends"
            disabled={!patch}
            triggerClassName="dce-f dce-fx-select"
            trigger={
              <>
                <DesignIcon name="blend" size={14} />
                <span className="v">
                  {label(blendMode)}
                </span>
                <DesignIcon name="chevD" size={12} />
              </>
            }
          >
            {(close) =>
              DESIGN_BLEND_MODES.map((mode) => {
                const on = blendMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    className={`dce-mi2${on ? ' on' : ''}`}
                    onClick={() => {
                      close();
                      patch?.({
                        'mix-blend-mode': mode === 'normal' ? null : mode,
                      });
                    }}
                  >
                    {label(mode)}
                  </button>
                );
              })
            }
          </DesignMenu>
          <span className="dce-fx-alpha">
            {numberField(
              say('plugins.design.ui.opacity', 'Opacity'),
              opacity,
              patch
                ? (next) => patch({ opacity: String(Math.min(100, Math.max(0, next)) / 100) })
                : undefined,
              '%',
              { min: 0, max: 100 },
            )}
          </span>
        </div>
      </section>
    </>
  );
}

export const DESIGN_EFFECTS_CSS = `
.dce-fx-list{display:flex;flex-direction:column;gap:2px;margin:0 -6px}
.dce-fx-list > .dce-f{margin:0 6px}
.dce-fx-row{display:flex;align-items:center;gap:8px;min-height:30px;padding:0 6px;border-radius:8px}
.dce-fx-row:hover{background:var(--dce-row-sel)}
.dce-fx-row .g{width:16px;display:grid;place-items:center;color:var(--dce-text2);flex:none}
.dce-fx-row .t{flex:1 0 auto;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dce-text)}
.dce-fx-row em{min-width:0;overflow:hidden;text-overflow:ellipsis;font-style:normal;font-size:var(--dce-meta-size);color:var(--dce-text3);font-variant-numeric:tabular-nums;white-space:nowrap}
.dce-fx-row .dce-ib{width:24px;height:24px}
.dce-fx-body{display:flex;flex-direction:column;gap:8px;padding:4px 6px 8px 24px}
.dce-fx-body .dce-seg button{min-width:0;padding:0 8px}
.dce-fx-slider{display:flex;align-items:center;gap:10px;min-width:0;flex:1}
.dce-fx-slider .l{flex:none;width:76px;color:var(--dce-text2);font-size:var(--dce-meta-size);white-space:nowrap}
.dce-fx-slider .v{flex:none;min-width:32px;text-align:right;color:var(--dce-text2);font-size:var(--dce-meta-size);font-variant-numeric:tabular-nums}
.dce-fx-line{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
.dce-fx-line > span:first-child{color:var(--dce-text2);font-size:var(--dce-meta-size);white-space:nowrap}
.dce-fx-line > .dce-seg,.dce-fx-line > .dce-f{flex:1;max-width:190px}
.dce-fx-line > .dce-f.num{flex:none;width:84px}
.dce-fx-stack{display:flex;flex-direction:column;gap:6px;min-width:0}
.dce-fx-stack > span:first-child{color:var(--dce-text2);font-size:var(--dce-meta-size)}
.dce-fx-line > span.x{display:flex;flex:1;flex-direction:column;min-width:0;white-space:normal}
.dce-fx-line .x b{font-weight:var(--dce-semi);color:var(--dce-text)}
.dce-fx-line .x span{font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-fx-xy{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.dce-fx-xy.three{grid-template-columns:repeat(3,minmax(0,1fr))}
.dce-fx-cell{display:flex;flex-direction:column;gap:3px;min-width:0}
.dce-fx-cell > span{font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-fx-cell .dce-f.num{width:auto}
.dce-fx-cell .dce-f.num input{text-align:left}
.dce-fx-color .dce-f:first-child{flex:1}
.dce-fx-alpha{flex:none;width:64px}
.dce-fx-alpha .dce-f.num{width:100%}
.dce-fx-dialog{width:268px;padding:0}
.dce-fx-pop{padding:4px 12px 12px;display:flex;flex-direction:column;gap:12px}
.dce-fx-head{display:flex;align-items:center;gap:8px;height:36px;margin:0 -6px 0 0}
.dce-fx-head b{flex:1;font-weight:var(--dce-semi);color:var(--dce-text)}
.dce-fx-head .dce-ib{width:24px;height:24px}
.dce-fx-acts{display:flex;align-items:center;gap:2px}
.dce-fx-presets{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.dce-fx-presets button{display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px 0 8px;border-radius:10px;font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dce-fx-presets button.on{background:var(--dce-row-sel);color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-fx-presets i{display:block;width:30px;height:22px;border-radius:6px;background:var(--dce-base)}
.dce-fx-link{font-size:var(--dce-meta-size);color:var(--dce-text);text-decoration:underline;text-underline-offset:2px}
.dce-fx-add{min-width:264px;padding:6px}
.dce-fx-add .h{padding:8px 10px 4px;font-size:var(--dce-meta-size);font-weight:var(--dce-semi);color:var(--dce-text2)}
.dce-fx-add [role=group]+[role=group]{margin-top:6px;border-top:1px solid var(--dce-divider);padding-top:2px}
/* Phone: Add effect takes the sheet's place until a press or Back returns to the layer. */
.dce-ins:has(.dce-fx-page)>:not(.dce-ibody),.dce-ibody:has(.dce-fx-page)>:not(:has(.dce-fx-page)),.dce-ibody :has(>.dce-fx-page)>:not(.dce-fx-page){display:none}
.dce-fx-pagehead{position:sticky;top:0;z-index:1;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;min-height:44px;background:var(--dce-float)}
.dce-fx-pagehead .dce-btn{justify-self:start;margin-left:-10px}
.dce-fx-pagehead b{font-size:17px;line-height:22px;font-weight:var(--dce-semi)}
.dce-sheet .dce-fx-list,.dce-sheet .dce-fx-list > .dce-f{margin:0}
.dce-sheet .dce-fx-row{padding:0}
.dce-fx-page .dce-fx-add{padding:0 0 16px}
.dce-fx-page .dce-fx-add .h{padding:12px 0 4px;font-weight:var(--dce-semi)}
.dce-fx-page [role=group]+[role=group]{margin-top:8px;border-top:1px solid var(--dce-divider)}
.dce-fx-page .dce-fx-mi{width:100%;padding:6px 0;gap:12px}
.dce-fx-mi{height:auto;min-height:34px;padding:6px 10px;align-items:flex-start}
.dce-fx-mi svg{margin-top:2px}
.dce-fx-mi .x{display:flex;flex-direction:column;min-width:0}
.dce-fx-mi .x b{font-weight:var(--dce-regular);color:var(--dce-text)}
.dce-fx-mi .x span{font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-fx-mi:disabled{opacity:.45}
.dce-fx-select{flex:1;gap:8px;cursor:pointer;text-align:left}
.dce-fx-select .v{flex:1}
.dce-fx-blends{max-height:320px;overflow-y:auto}
${DESIGN_SWITCH_CSS}
.dce-hist{position:relative;height:44px;border-radius:6px;overflow:hidden;background:var(--dce-field)}
.dce-hist svg{position:absolute;inset:0;width:100%;height:100%;color:var(--dce-text3)}
.dce-hist .cl{position:absolute;top:0;bottom:0;background:repeating-linear-gradient(135deg,color-mix(in srgb,var(--dce-text) 22%,transparent) 0 1px,transparent 1px 5px)}
.dce-hist .cl.l{left:0;border-right:1px solid color-mix(in srgb,var(--dce-text) 30%,transparent)}
.dce-hist .cl.r{right:0;border-left:1px solid color-mix(in srgb,var(--dce-text) 30%,transparent)}
.dce-lvt{position:relative;height:18px}
.dce-lvt::before{content:'';position:absolute;left:0;right:0;top:3px;height:6px;border-radius:3px;background:linear-gradient(90deg,#000,#fff);box-shadow:inset 0 0 0 1px var(--dce-divider)}
.dce-lvt input{position:absolute;inset:0;width:100%;height:100%;margin:0;background:none;-webkit-appearance:none;appearance:none;pointer-events:none}
.dce-lvt input::-webkit-slider-thumb{-webkit-appearance:none;pointer-events:auto;width:12px;height:10px;margin-top:8px;clip-path:polygon(50% 0,100% 100%,0 100%);cursor:pointer}
.dce-lvt input::-moz-range-thumb{pointer-events:auto;width:12px;height:10px;border:0;border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%);cursor:pointer}
.dce-lvt input.black::-webkit-slider-thumb{clip-path:none;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 10'%3E%3Cpath d='M6 .9 11.2 9.5H.8Z' fill='%231c1b18' stroke='%238a8780'/%3E%3C/svg%3E") center/12px 10px no-repeat}
.dce-lvt input.mid::-webkit-slider-thumb{background:#8a8780}
.dce-lvt input.white::-webkit-slider-thumb{clip-path:none;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 10'%3E%3Cpath d='M6 .9 11.2 9.5H.8Z' fill='%23fff' stroke='%238a8780'/%3E%3C/svg%3E") center/12px 10px no-repeat}
.dce-lvt input.black::-moz-range-thumb{clip-path:none;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 10'%3E%3Cpath d='M6 .9 11.2 9.5H.8Z' fill='%231c1b18' stroke='%238a8780'/%3E%3C/svg%3E") center/12px 10px no-repeat}
.dce-lvt input.mid::-moz-range-thumb{background:#8a8780}
.dce-lvt input.white::-moz-range-thumb{clip-path:none;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 10'%3E%3Cpath d='M6 .9 11.2 9.5H.8Z' fill='%23fff' stroke='%238a8780'/%3E%3C/svg%3E") center/12px 10px no-repeat}
.dce-lvt input:focus-visible{outline:none}
.dce-lvt input:focus-visible::-webkit-slider-thumb{outline:var(--dce-focus-w) solid var(--dce-sel)}
.dce-fade{display:flex;flex-direction:column;gap:4px}
.dce-fade .ramp{position:relative;height:18px;border-radius:5px;box-shadow:inset 0 0 0 1px var(--dce-divider)}
.dce-fade input{position:absolute;inset:0;width:100%;height:100%;margin:0;background:none;-webkit-appearance:none;appearance:none;pointer-events:none}
.dce-fade input::-webkit-slider-thumb{-webkit-appearance:none;pointer-events:auto;width:12px;height:12px;border-radius:50%;background:var(--dce-float);border:1.5px solid var(--dce-text);cursor:ew-resize}
.dce-fade input::-moz-range-thumb{pointer-events:auto;box-sizing:border-box;width:12px;height:12px;border-radius:50%;background:var(--dce-float);border:1.5px solid var(--dce-text);cursor:ew-resize}
.dce-fade .ends{display:flex;justify-content:space-between;font-size:var(--dce-meta-size);color:var(--dce-text2);font-variant-numeric:tabular-nums}
.dce-ramp{height:10px;border-radius:5px;box-shadow:inset 0 0 0 1px var(--dce-divider)}
.dce-wells{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dce-well{display:flex;align-items:center;gap:8px;min-width:0}
.dce-well .x{display:flex;flex-direction:column;min-width:0}
.dce-well .x b{font-weight:var(--dce-regular)}
.dce-well .x span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dce-meta-size);color:var(--dce-text3)}
`;
