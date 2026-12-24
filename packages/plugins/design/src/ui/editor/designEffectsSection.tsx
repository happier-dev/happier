/**
 * Inspector v2 Effects (plan U2b.1 effects, U2b.3, U2b.5): Rotation, the Effects list with one grouped Add effect menu
 * (shadows, blur, progressive blur, filters, color grading), Clip & mask, Text effects and Blend
 * (a dashed stroke lives in the Stroke section). Every control writes the layer's CSS through `set_styles`, or one atomic `layers/edit` batch for the grading
 * filter and the progressive blur band, so each change is one Undo and Export writes what the canvas shows.
 */
import { useState, type ReactNode } from 'react';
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
};

const TEXT_SHADOW_INK = 'rgba(28, 27, 24, 0.45)';
const OUTLINE_INK = 'rgba(28, 27, 24, 0.55)';
const DEFAULT_FADE: DesignFade = { angle: 180, from: 45, to: 100 };
const DEFAULT_PROGRESSIVE = {
  mode: 'layer',
  amount: 24,
  fade: { angle: 180, from: 10, to: 90 },
} as const;
const label = (value: string) =>
  value[0]!.toUpperCase() + value.slice(1).replace(/-/gu, ' ');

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
        label={`${name} colour value`}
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
          `${name} opacity`,
          alpha,
          onChange
            ? (next) =>
                onChange(
                  withDesignColorAlpha(color, Math.min(100, Math.max(0, next))),
                )
            : undefined,
          '%',
        )}
      </span>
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
        aria-label="Close"
        title="Close"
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
      <DialogHead title="Shadow" onClose={onClose} />
      <Segmented
        name="Shadow type"
        value={shadow.inset ? 'inner' : 'drop'}
        disabled={!onChange}
        options={[
          ['drop', 'Drop'],
          ['inner', 'Inner'],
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
              `Shadow ${key === 'x' || key === 'y' ? key.toUpperCase() : key}`,
              shadow[key],
              onChange && !(key === 'spread' && follow)
                ? (next) =>
                    set({ [key]: key === 'blur' ? Math.max(0, next) : next })
                : undefined,
              null,
            )}
          </label>
        ))}
      </div>
      <ColorAlpha
        name="Shadow"
        value={shadow.color}
        tokens={tokens}
        onChange={onChange ? (color) => set({ color }) : undefined}
      />
      {shadow.inset ? null : (
        <div className="dce-fx-line">
          <span className="x">
            <b>Follow shape</b>
            <span>Shadows the visible pixels, not the box</span>
          </span>
          <DesignSwitch
            name="Follow shape"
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

  const filter = parseDesignFilter(styles.filter);
  const entries = designShadowEntries(styles, filter ?? null);
  const writeShadows = (next: readonly DesignShadowEntry[]) =>
    patch?.(designShadowsPatch(styles, next));
  const adjusted = filter ? designFilterAdjusted(filter) : [];
  const blur = designBlurOf(styles, filter ?? null);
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
  const grading = designGradingMenuEntry({ tree, layerId, onBatch: batch });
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
            'Text',
            [
              {
                icon: 'textShadow',
                title: 'Text shadow',
                run: () =>
                  patch?.({ 'text-shadow': `0 3px 10px ${TEXT_SHADOW_INK}` }),
              },
              {
                icon: 'textOutline',
                title: 'Outline',
                hint: 'A stroke around each glyph',
                run: () =>
                  patch?.(
                    designTextStrokePatch({ width: 1, color: OUTLINE_INK }),
                  ),
              },
              {
                icon: 'gradient',
                title: 'Gradient text',
                hint: 'Fill the letters with a gradient',
                run: () => patch?.(gradientText()),
              },
            ],
          ] as const,
        ]
      : []),
    [
      'Shadow',
      [
        {
          icon: 'shadow',
          title: 'Drop shadow',
          hint: 'Add another; they stack',
          run: entries ? () => addShadow(false) : undefined,
        },
        {
          icon: 'innerShadow',
          title: 'Inner shadow',
          hint: 'Inside the edge',
          run: entries ? () => addShadow(true) : undefined,
        },
      ],
    ],
    [
      'Blur',
      [
        {
          icon: 'blur',
          title: 'Layer blur',
          run: blur
            ? undefined
            : () =>
                patch?.(designBlurPatch(styles, { mode: 'layer', amount: 8 })),
        },
        {
          icon: 'blur',
          title: 'Background glass',
          run: blur
            ? undefined
            : () =>
                patch?.(designBlurPatch(styles, { mode: 'glass', amount: 18 })),
        },
        {
          icon: 'progressiveBlur',
          title: 'Progressive blur',
          hint: 'Fades in across the layer',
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
      'Adjust',
      [
        {
          icon: 'filters',
          title: 'Filters',
          hint: 'Brightness, contrast, hue and 6 more',
          run: filter ? () => open('filters') : undefined,
        },
        {
          icon: 'grade',
          title: 'Color grading',
          hint: 'Levels or duotone',
          run: grading.add,
        },
      ],
    ],
    [
      'Clip & mask',
      [
        ...(props.onMaskLayer && (layerMask || canUseDesignLayerAsMask(tree, layerId)) ? [{
          icon: layerMask ? 'unmask' as const : 'mask' as const,
          title: layerMask ? 'Release mask' : 'Use as mask',
          run: () => props.onMaskLayer?.(!layerMask),
        }] : []),
        {
          icon: 'clipShape',
          title: 'Clip',
          hint: 'Inset or ellipse',
          run:
            clip.kind === 'none'
              ? () => patch?.(designClipPatch({ kind: 'inset', amount: 8 }))
              : undefined,
        },
        {
          icon: 'mask',
          title: 'Gradient fade',
          hint: 'An alpha mask',
          run: maskAvailable ? () => patch?.(designMaskFadePatch(DEFAULT_FADE)) : undefined,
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

  const rotation = designRotationOf(styles);
  const flip = (axis: 'x' | 'y') => {
    const next = designFlipPatch(styles, axis);
    if (next) patch?.(next);
  };
  const shadowName = (entry: DesignShadowEntry) =>
    entry.shadow.inset ? 'Inner shadow' : 'Drop shadow';
  const gradientFill = designGradientTextOf(styles);
  const stroke = designTextStrokeOf(styles);
  const textShadow = parseDesignShadows(styles['text-shadow'])?.[0];

  return (
    <>
      <section className="dce-sec">
        <div className="dce-sh">
          <span>Rotation</span>
          <span className="dce-fx-acts">
            <button
              type="button"
              className="dce-ib"
              aria-label="Rotate 90°"
              title="Rotate 90°"
              disabled={!patch}
              onClick={() => patch?.(designRotationPatch(rotation + 90))}
            >
              <DesignIcon name="rotate" size={15} />
            </button>
            <button
              type="button"
              className="dce-ib"
              aria-label="Flip horizontal"
              title="Flip horizontal"
              disabled={!patch}
              onClick={() => flip('x')}
            >
              <DesignIcon name="flipH" size={15} />
            </button>
            <button
              type="button"
              className="dce-ib"
              aria-label="Flip vertical"
              title="Flip vertical"
              disabled={!patch}
              onClick={() => flip('y')}
            >
              <DesignIcon name="flipV" size={15} />
            </button>
          </span>
        </div>
        <div className="dce-row2">
          <Slider
            name="Angle"
            value={rotation}
            min={-180}
            max={180}
            unit="°"
            disabled={!patch}
            onCommit={(next) => patch?.(designRotationPatch(next))}
          />
        </div>
      </section>

      <section className="dce-sec">
        <div className="dce-sh">
          <span>Effects</span>
          <DesignMenu
            label="Add effect"
            trigger={<DesignIcon name="plus" />}
            triggerClassName="dce-ib"
            menuClassName="dce-fx-add"
            align="end"
            disabled={!onEdit}
          >
            {(close) =>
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
              ))
            }
          </DesignMenu>
        </div>
        <div className="dce-fx-list">
          {entries ? (
            entries.map((entry, index) => {
              const name = `${shadowName(entry).toLowerCase()} ${index + 1}`;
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
                      ? 'Follows shape'
                      : label(designShadowPreset(entry.shadow) ?? 'custom')
                  }
                  actions={
                    <>
                      <DesignMenu
                        label="Shadow"
                        triggerLabel={`Edit ${name}`}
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
              lead="Shadow"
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
              title={blur.mode === 'glass' ? 'Background glass' : 'Layer blur'}
              summary={blur.amount}
              actions={
                <RemoveButton
                  name="blur"
                  onRemove={
                    patch
                      ? () => patch(designBlurPatch(styles, null))
                      : undefined
                  }
                />
              }
            >
              <Segmented
                name="Blur type"
                value={blur.mode}
                disabled={!patch}
                options={[
                  ['glass', 'Background glass'],
                  ['layer', 'Layer blur'],
                ]}
                onPick={(mode) =>
                  patch?.(designBlurPatch(styles, { ...blur, mode }))
                }
              />
              <Slider
                name="Amount"
                unit="px"
                value={blur.amount}
                min={0}
                max={40}
                disabled={!patch}
                onCommit={(amount) =>
                  patch?.(designBlurPatch(styles, { ...blur, amount }))
                }
              />
            </EffectRow>
          ) : null}
          {progressive ? (
            <EffectRow
              icon="progressiveBlur"
              title="Progressive blur"
              summary={`${progressive.fade.angle}° · ${progressive.fade.from}→${progressive.fade.to}%`}
              actions={
                <>
                  {props.onFocusGradient ? (
                    <button type="button" className="dce-ib" aria-label="Progressive blur canvas handles" title="Progressive blur canvas handles"
                      onClick={() => props.onFocusGradient?.('progressive')}><DesignIcon name="gradient" size={14} /></button>
                  ) : null}
                  <RemoveButton name="progressive blur"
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
                      name="Progressive blur type"
                      value={progressive.mode}
                      disabled={!batch}
                      options={[
                        ['layer', 'Layer blur'],
                        ['glass', 'Background glass'],
                      ]}
                      onPick={(mode) => set({ mode })}
                    />
                    <Slider
                      name="Amount"
                      unit="px"
                      value={progressive.amount}
                      min={0}
                      max={40}
                      disabled={!batch}
                      onCommit={(amount) => set({ amount })}
                    />
                    <div className="dce-fx-line">
                      <span>Angle</span>
                      {numberField(
                        'Blur fade angle',
                        progressive.fade.angle,
                        batch
                          ? (angle) =>
                              set({ fade: { ...progressive.fade, angle } })
                          : undefined,
                        <DesignIcon name="rotate" />,
                      )}
                    </div>
                    <Slider
                      name="Clear until"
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
                      name="Full at"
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
              title="Filters"
              summary={adjusted.length ? `${adjusted.length} adjusted` : 'None'}
              actions={
                <>
                  <DesignMenu
                    label="Filters"
                    triggerLabel="Edit filters"
                    role="dialog"
                    trigger={<DesignIcon name="sliders" size={14} />}
                    triggerClassName="dce-ib"
                    menuClassName="dce-fx-dialog"
                    align="end"
                    side="beside"
                  >
                    {(close) => (
                      <div className="dce-fx-pop">
                        <DialogHead title="Filters" onClose={close}>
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
                            Reset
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
            onBatch={batch}
            onPreview={props.onPreviewGrading}
            resolveAsset={props.resolveAsset}
          />
          {!filter ? (
            <Field
              lead="Filter"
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
            <span>Clip &amp; mask</span>
            {fade && props.onFocusGradient ? (
              <button type="button" className="dce-ib" aria-label="Gradient mask canvas handles" title="Gradient mask canvas handles"
                onClick={() => props.onFocusGradient?.('mask')}><DesignIcon name="gradient" size={14} /></button>
            ) : null}
          </div>
          {layerMask ? (
            <div className="dce-fx-stack">
              <span>Masked by</span>
              <DesignMenu label="Masked by" triggerLabel={`Masked by ${nameOf(layerId)}`} menuClassName="dce-fx-blends" triggerClassName="dce-f dce-fx-select"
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
              <Segmented name="Layer mask mode" value={layerMask.mode} disabled={!batch}
                options={ [['alpha', 'Alpha'], ['luminance', 'Luminance']] }
                onPick={mode => batch?.(setDesignMaskMode(tree, layerId, mode))} />
              <div className="dce-fx-line">
                <span className="x"><span>Masks {nameOf(layerMask.targetId)}</span></span>
                {props.onMaskLayer ? <button type="button" className="dce-btn ghost" onClick={() => props.onMaskLayer?.(false)}>Release mask</button> : null}
              </div>
            </div>
          ) : null}
          <div className="dce-fx-stack">
            <span>Clip</span>
            <Segmented
              name="Clip"
              value={clip.kind === 'other' ? undefined : clip.kind}
              disabled={!patch}
              options={[
                ['none', 'None'],
                ['inset', 'Inset'],
                ['ellipse', 'Ellipse'],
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
              name="Inset"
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
            <span>Alpha mask</span>
            <Segmented
              name="Alpha mask"
              value={fade ? 'fade' : 'none'}
              disabled={!patch || (!maskAvailable && !fade)}
              options={[
                ['none', 'None'],
                ['fade', 'Gradient fade'],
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
                <span>Fades toward</span>
                <Segmented
                  name="Fade direction"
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
                <span>Angle</span>
                {numberField(
                  'Fade angle',
                  fade.angle,
                  patch
                    ? (angle) => patch(designMaskFadePatch({ ...fade, angle }))
                    : undefined,
                  <DesignIcon name="rotate" />,
                )}
              </div>
              <Slider
                name="Starts"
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
                name="Clear at"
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
            <span>Text fill</span>
          </div>
          <Segmented
            name="Text fill"
            value={gradientFill ? 'gradient' : 'solid'}
            disabled={!patch}
            options={[
              ['solid', 'Solid'],
              ['gradient', 'Gradient'],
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
            <span>Text effects</span>
          </div>
          <div className="dce-fx-list">
            <EffectRow
              icon="textOutline"
              title="Outline"
              summary={stroke ? `${stroke.width} px` : 'Off'}
              actions={
                <DesignSwitch
                  name="Outline"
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
                    name="Width"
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
                    name="Outline"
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
              title="Text shadow"
              summary={
                textShadow
                  ? label(designShadowPreset(textShadow) ?? 'soft')
                  : 'Off'
              }
              actions={
                <DesignSwitch
                  name="Text shadow"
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
                          {key === 'blur' ? 'Blur' : key.toUpperCase()}
                        </span>
                        {numberField(
                          `Text shadow ${key}`,
                          textShadow[key],
                          patch
                            ? (next) =>
                                patch({
                                  'text-shadow': serializeDesignShadows([
                                    {
                                      ...textShadow,
                                      spread: 0,
                                      [key]:
                                        key === 'blur'
                                          ? Math.max(0, next)
                                          : next,
                                    },
                                  ]),
                                })
                            : undefined,
                          null,
                        )}
                      </label>
                    ))}
                  </div>
                  <ColorAlpha
                    name="Text shadow"
                    value={textShadow.color}
                    tokens={tokens}
                    onChange={
                      patch
                        ? (color) =>
                            patch({
                              'text-shadow': serializeDesignShadows([
                                { ...textShadow, spread: 0, color },
                              ]),
                            })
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
          <span>Blend</span>
        </div>
        <div className="dce-row2">
          <DesignMenu
            label="Blend modes"
            triggerLabel="Blend mode"
            align="start"
            menuClassName="dce-fx-blends"
            disabled={!patch}
            triggerClassName="dce-f dce-fx-select"
            trigger={
              <>
                <DesignIcon name="blend" size={14} />
                <span className="v">
                  {label(styles['mix-blend-mode'] ?? 'normal')}
                </span>
                <DesignIcon name="chevD" size={12} />
              </>
            }
          >
            {(close) =>
              DESIGN_BLEND_MODES.map((mode) => {
                const on = (styles['mix-blend-mode'] ?? 'normal') === mode;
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
.dce-fx-row .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dce-text)}
.dce-fx-row em{font-style:normal;font-size:var(--dce-meta-size);color:var(--dce-text3);font-variant-numeric:tabular-nums;white-space:nowrap}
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
.dce-fx-add .h{padding:8px 10px 4px;font-size:var(--dce-meta-size);color:var(--dce-text3)}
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
.dce-ramp{height:10px;border-radius:5px;box-shadow:inset 0 0 0 1px var(--dce-divider)}
.dce-wells{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.dce-well{display:flex;align-items:center;gap:8px;min-width:0}
.dce-well .x{display:flex;flex-direction:column;min-width:0}
.dce-well .x b{font-weight:var(--dce-regular)}
.dce-well .x span{font-size:var(--dce-meta-size);color:var(--dce-text3)}
`;
