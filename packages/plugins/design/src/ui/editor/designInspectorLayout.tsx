/**
 * The Inspector v2 parts for arranging, framing and locking layers, mounted by the canvas editor's Inspector:
 * - a multi-selection's Align & Distribute bar and its Mixed sizes (one `layers/edit` batch per change);
 * - per layer: the Image section (image layers), Stroke and Fill (SVG vectors) and Brand lock, with the lock pill
 *   under the header. Locks are decided by the lock owner (`designLayerLocks`); a locked layer's style reads only.
 */
import { useLayoutEffect, useState } from 'react';
import {
  designLayerLockFor,
  isDesignLayerEditLocked,
  type DesignFrameV1,
  type DesignLayerEditV1,
  type DesignLayerV1,
} from '../../artifacts/designWorkV1.js';
import { designElementText } from '../../artifacts/designLayerNames.js';
import { DesignAlignBar, type DesignArrange } from './designArrangeControls.js';
import {
  DesignBrandLockPill,
  DesignBrandLockSection,
  designBrandLockOf,
} from './designBrandLock.js';
import { Field } from './designField.js';
import { DesignIcon } from './designIcons.js';
import { DesignImageSection, type DesignImageBackgroundRemoval } from './designImageSection.js';
import {
  designLockEdits,
  type DesignBrandLock,
  type DesignMeasuredLayer,
} from './designLayerCommands.js';
import { DesignVectorSections } from './designVectorSection.js';
import { designLayerPath, type DesignStylesOf } from './designWorkProjection.js';
import { say } from '../designText.js';

type Edit = (
  frameId: string,
  operations: DesignLayerEditV1[],
  options?: Readonly<{ allowLocked?: boolean }>,
) => void;
type Styles = Readonly<Record<string, string>>;

/** The lock that covers a layer (its own, or a fully locked ancestor's), as the lock owner decides it. */
export function designInspectorLock(
  frame: DesignFrameV1,
  layerId: string,
): Readonly<{
  covering: DesignBrandLock | undefined;
  own: DesignBrandLock | null;
  styleLocked: boolean;
}> {
  const layer = frame.layerTree.nodes[layerId];
  const covering = designLayerLockFor(frame.layerTree, layerId);
  return {
    covering,
    own: layer?.kind === 'element' ? designBrandLockOf(layer.attributes) : null,
    styleLocked: isDesignLayerEditLocked(covering, false),
  };
}

/** Lock the remaining unlocked layers together. Only a selection of lock owners can request Unlock. */
export function designSelectionLock(frame: DesignFrameV1, selected: readonly string[]) {
  const unlocked = [];
  for (const id of selected) {
    const lock = designInspectorLock(frame, id);
    if (lock.own) continue;
    if (lock.covering) return;
    unlocked.push({ id, depth: designLayerPath(frame, id).length });
  }
  if (!unlocked.length) return { unlock: true, ids: selected };
  // Edits apply in order. A parent locked first would reject its child's lock in the same batch.
  unlocked.sort((a, b) => b.depth - a.depth);
  return { unlock: false, ids: unlocked.map(layer => layer.id) };
}

/** Under the header of a multi-selection: the align bar and what it aligns to. */
export function DesignMultiSelectionArrange({
  count,
  onArrange,
}: {
  count: number;
  onArrange: ((arrange: DesignArrange) => void) | undefined;
}) {
  return <DesignAlignBar count={count} onArrange={onArrange} />;
}

const asPx = (value: string) =>
  /^-?\d+(?:\.\d+)?$/u.test(value.trim()) ? `${value.trim()}px` : value.trim();

const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'a', 'b', 'strong', 'em', 'small', 'label', 'li', 'blockquote']);
const INLINE_TEXT_TAGS = new Set(['span', 'a', 'b', 'strong', 'em', 'small', 'label']);

/** A layer the Inspector heads with Typography: a text tag, or any other box that holds only text (an imported `div`). */
export function isDesignTypographyLayer(frame: DesignFrameV1, layer: DesignLayerV1 | undefined): boolean {
  return layer?.kind === 'element' && layer.namespace === 'html'
    && (TEXT_TAGS.has(layer.tag.toLowerCase()) || designElementText(frame, layer) !== null);
}

export function supportsDesignTextAlignment(frame: DesignFrameV1, layer: DesignLayerV1 | undefined): boolean {
  return isDesignTypographyLayer(frame, layer) && layer?.kind === 'element' && !INLINE_TEXT_TAGS.has(layer.tag.toLowerCase());
}

const TEXT_ALIGNMENT = [
  ['left', 'textLeft', 'plugins.design.ui.left', 'Left'],
  ['center', 'textCenter', 'plugins.design.ui.center', 'Center'],
  ['right', 'textRight', 'plugins.design.ui.right', 'Right'],
  ['justify', 'textJustify', 'plugins.design.ui.textJustify', 'Justify'],
] as const;

/** An inherited text property as the layer shows it: its own value, else the nearest layer around it, else the frame's. */
export function displayedDesignTextStyle(
  frame: DesignFrameV1, layerId: string, stylesOf: DesignStylesOf, property: 'text-align' | 'font-family',
): string | undefined {
  const path = designLayerPath(frame, layerId);
  for (let index = path.length - 1; index >= 0; index--) {
    const id = path[index]!;
    const layer = frame.layerTree.nodes[id];
    if (layer?.kind !== 'element') continue;
    const value = stylesOf(id, layer)[property];
    if (value && value !== 'inherit' && value !== 'unset') return value;
  }
  return frame.styles[property];
}

export function DesignTextAlignment({ frame, layerIds, stylesOf, onEdit }: {
  frame: DesignFrameV1;
  layerIds: readonly string[];
  stylesOf: DesignStylesOf;
  onEdit: Edit | null;
}) {
  // Text nobody aligned starts at the left, as the canvas draws it.
  const values = new Set(layerIds.map(id => displayedDesignTextStyle(frame, id, stylesOf, 'text-align') ?? 'left'));
  const disabled = !onEdit || layerIds.some(id => designInspectorLock(frame, id).styleLocked);
  return (
    <div className="dce-seg" role="group" aria-label={say('plugins.design.ui.align', 'Align')}>
      {TEXT_ALIGNMENT.map(([value, icon, key, english]) => {
        const label = say(key, english);
        const selected = values.size === 1 && values.has(value);
        return (
          <button key={value} type="button" className={selected ? 'on' : ''} aria-label={label} title={label}
            aria-pressed={selected} disabled={disabled}
            onClick={() => onEdit?.(frame.frameId, layerIds.map(nodeId => ({
              op: 'set_styles', nodeId, styles: { 'text-align': value },
            })))}>
            <DesignIcon name={icon} size={16} />
          </button>
        );
      })}
    </div>
  );
}

/** A multi-selection's Style tab: each size reads Mixed when the layers differ, and a typed value sets all of them. */
export function DesignMultiSelectionStyle({
  frame,
  layerIds,
  stylesOf,
  onEdit,
}: {
  frame: DesignFrameV1;
  layerIds: readonly string[];
  stylesOf: DesignStylesOf;
  onEdit: Edit | null;
}) {
  const layers = layerIds.flatMap(id => {
    const layer = frame.layerTree.nodes[id];
    return layer?.kind === 'element' ? [{ id, layer }] : [];
  });
  const value = (property: string) => {
    const values = new Set(layers.map(({ id, layer }) => stylesOf(id, layer)[property] ?? ''));
    return values.size === 1 ? [...values][0]!.replace(/px$/u, '') : say('plugins.design.ui.mixed', 'Mixed');
  };
  const commit = (property: string) =>
    onEdit
      ? (typed: string) => {
          if (typed.trim() && typed !== say('plugins.design.ui.mixed', 'Mixed'))
            onEdit(
              frame.frameId,
              layers.map(({ id: nodeId }) => ({
                op: 'set_styles',
                nodeId,
                styles: { [property]: asPx(typed) },
              })),
            );
        }
      : undefined;
  return (
    <>
      <section className="dce-sec">
        <div className="dce-sh">
          <span>{say('plugins.design.ui.layout', 'Layout')}</span>
        </div>
        <div className="dce-mixed">
          <Field
            lead="W"
            label={say('plugins.design.ui.width', 'Width')}
            number={{}}
            value={value('width')}
            {...(commit('width') ? { onCommit: commit('width')! } : {})}
          />
          <Field
            lead="H"
            label={say('plugins.design.ui.height', 'Height')}
            number={{}}
            value={value('height')}
            {...(commit('height') ? { onCommit: commit('height')! } : {})}
          />
        </div>
      </section>
      {layers.length > 0 && layers.every(({ layer }) => supportsDesignTextAlignment(frame, layer)) ? (
        <section className="dce-sec">
          <div className="dce-sh"><span>{say('plugins.design.ui.typography', 'Typography')}</span></div>
          <DesignTextAlignment frame={frame} layerIds={layers.map(({ id }) => id)} stylesOf={stylesOf} onEdit={onEdit} />
        </section>
      ) : null}
    </>
  );
}

export function DesignLayerLockPill({
  frame,
  layerId,
  onEdit,
}: {
  frame: DesignFrameV1;
  layerId: string;
  onEdit: Edit | null;
}) {
  const lock = designInspectorLock(frame, layerId);
  return (
    <DesignBrandLockPill
      lock={lock.covering ?? null}
      {...(onEdit && lock.own
        ? {
            onUnlock: () =>
              onEdit(frame.frameId, designLockEdits([layerId], null), {
                allowLocked: true,
              }),
          }
        : {})}
    />
  );
}

/** The Style sections an image or vector layer adds (Image; or Stroke and Fill). `onEdit` is null on a read-only canvas. */
export function DesignLayerFramingSections({
  frame,
  layerId,
  styles,
  tokens,
  onEdit,
  resolveAsset,
  measure,
  onReplaceImage,
  removeBackground,
}: {
  frame: DesignFrameV1;
  layerId: string;
  styles: Styles;
  tokens: Readonly<Record<string, string>>;
  onEdit: Edit | null;
  resolveAsset?: ((assetId: string) => string | null) | undefined;
  /** The canvas's measurement of a layer (design pixels), for the image's live crop window. */
  measure: (layerIds: readonly string[]) => readonly DesignMeasuredLayer[];
  /** Opens the Insert panel on this image; the choice swaps its asset in one layer edit. */
  onReplaceImage?: ((frameId: string, layerId: string) => void) | undefined;
  /** Local inference background removal on the selected saved Work image. */
  removeBackground?: DesignImageBackgroundRemoval | undefined;
}) {
  const layer = frame.layerTree.nodes[layerId];
  const lock = designInspectorLock(frame, layerId);
  const [box, setBox] = useState<{ width: number; height: number } | null>(
    null,
  );
  const image =
    layer?.kind === 'element' &&
    layer.namespace === 'html' &&
    layer.tag === 'img'
      ? layer
      : null;
  useLayoutEffect(() => {
    if (!image) return;
    const [drawn] = measure([layerId]);
    setBox(
      drawn && drawn.box.width > 0 && drawn.box.height > 0
        ? { width: drawn.box.width, height: drawn.box.height }
        : null,
    );
  }, [
    image,
    layerId,
    measure,
    styles.width,
    styles.height,
    styles['aspect-ratio'],
  ]);
  if (layer?.kind !== 'element') return null;
  const styleEdit = onEdit && !lock.styleLocked ? onEdit : null;
  const patch = styleEdit
    ? (styles: Record<string, string | null>) =>
        styleEdit(frame.frameId, [
          { op: 'set_styles', nodeId: layerId, styles },
        ])
    : undefined;
  // Replace changes content, which a Style lock still allows; only a Full lock holds the image.
  const canReplace = Boolean(
    onEdit && onReplaceImage && image?.assetId && lock.covering !== 'full',
  );
  return (
    <>
      {image ? (
        <>
          <DesignImageSection
            styles={styles}
            src={image.assetId ? (resolveAsset?.(image.assetId) ?? null) : null}
            box={box}
            {...(patch ? { onPatch: patch } : {})}
            {...(canReplace
              ? { onReplace: () => onReplaceImage?.(frame.frameId, layerId) }
              : {})}
            {...(canReplace && removeBackground ? { removeBackground } : {})}
          />
        </>
      ) : null}
      {layer.namespace === 'svg' &&
      layer.tag !== 'defs' &&
      layer.tag !== 'mask' ? (
        <DesignVectorSections
          styles={styles}
          attributes={layer.attributes}
          tokens={tokens}
          {...(patch ? { onPatch: patch } : {})}
        />
      ) : null}
    </>
  );
}

/** Brand lock for one layer: locks while nothing covers it, and changes its own lock with Unlock. */
export function DesignLayerBrandLock({
  frame,
  layerId,
  onEdit,
}: {
  frame: DesignFrameV1;
  layerId: string;
  onEdit: Edit | null;
}) {
  const lock = designInspectorLock(frame, layerId);
  return (
    <DesignBrandLockSection
      lock={lock.own}
      {...(onEdit && !lock.covering
        ? {
            onLock: (next: DesignBrandLock) =>
              onEdit(frame.frameId, designLockEdits([layerId], next)),
          }
        : {})}
      {...(onEdit && lock.own
        ? {
            onUnlock: (next: DesignBrandLock | null) =>
              onEdit(frame.frameId, designLockEdits([layerId], next), {
                allowLocked: true,
              }),
          }
        : {})}
    />
  );
}
