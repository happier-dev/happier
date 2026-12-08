/**
 * The Inspector v2 parts for arranging, framing and locking layers, mounted by the canvas editor's Inspector:
 * - a multi-selection's Align & Distribute bar and its Mixed sizes (one `layers/edit` batch per change);
 * - per layer: the Image section (image layers), Stroke and Fill (SVG vectors) and Brand lock, with the lock pill
 *   under the header. Locks are decided by the lock owner (`designLayerLocks`); a locked layer's style reads only.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { DESIGN_RASTER_MIME_TYPES } from '../../artifacts/designMediaImport.js';
import {
  designLayerLocks,
  isDesignLayerEditLocked,
  type DesignFrameV1,
  type DesignLayerEditV1,
} from '../../artifacts/designWorkV1.js';
import { DesignAlignBar, type DesignArrange } from './designArrangeControls.js';
import {
  DesignBrandLockPill,
  DesignBrandLockSection,
  designBrandLockOf,
} from './designBrandLock.js';
import { Field } from './designField.js';
import { DesignImageSection, type DesignImageBackgroundRemoval } from './designImageSection.js';
import {
  designLockEdits,
  type DesignBrandLock,
  type DesignLayerInsertTarget,
  type DesignMeasuredLayer,
} from './designLayerCommands.js';
import { DesignVectorSections } from './designVectorSection.js';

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
  const covering = designLayerLocks(frame.layerTree).get(layerId);
  return {
    covering,
    own: layer?.kind === 'element' ? designBrandLockOf(layer.attributes) : null,
    styleLocked: isDesignLayerEditLocked(covering, false),
  };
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

/** A multi-selection's Style tab: each size reads Mixed when the layers differ, and a typed value sets all of them. */
export function DesignMultiSelectionStyle({
  frame,
  layerIds,
  stylesOf,
  onEdit,
}: {
  frame: DesignFrameV1;
  layerIds: readonly string[];
  stylesOf: (layerId: string) => Styles;
  onEdit: Edit | null;
}) {
  const ids = layerIds.filter(
    (id) => frame.layerTree.nodes[id]?.kind === 'element',
  );
  const value = (property: string) => {
    const values = new Set(ids.map((id) => stylesOf(id)[property] ?? ''));
    return values.size === 1 ? [...values][0]!.replace(/px$/u, '') : 'Mixed';
  };
  const commit = (property: string) =>
    onEdit
      ? (typed: string) => {
          if (typed.trim() && typed !== 'Mixed')
            onEdit(
              frame.frameId,
              ids.map((nodeId) => ({
                op: 'set_styles',
                nodeId,
                styles: { [property]: asPx(typed) },
              })),
            );
        }
      : undefined;
  return (
    <section className="dce-sec">
      <div className="dce-sh">
        <span>Layout</span>
      </div>
      <div className="dce-mixed">
        <Field
          lead="W"
          label="Width"
          value={value('width')}
          {...(commit('width') ? { onCommit: commit('width')! } : {})}
        />
        <Field
          lead="H"
          label="Height"
          value={value('height')}
          {...(commit('height') ? { onCommit: commit('height')! } : {})}
        />
      </div>
    </section>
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
  onInsertImage,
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
  /** The host's image path: with `replace`, it swaps the image's asset in one `set_asset`. */
  onInsertImage?:
    | ((file: File, target: DesignLayerInsertTarget) => unknown)
    | undefined;
  /** Local inference background removal on the selected saved Work image. */
  removeBackground?: DesignImageBackgroundRemoval | undefined;
}) {
  const layer = frame.layerTree.nodes[layerId];
  const lock = designInspectorLock(frame, layerId);
  const chooser = useRef<HTMLInputElement>(null);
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
    onEdit && onInsertImage && image?.assetId && lock.covering !== 'full',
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
              ? { onReplace: () => chooser.current?.click() }
              : {})}
            {...(canReplace && removeBackground ? { removeBackground } : {})}
          />
          {canReplace ? (
            <input
              ref={chooser}
              type="file"
              hidden
              aria-label="Replace image file"
              accept={DESIGN_RASTER_MIME_TYPES.join(',')}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file)
                  void onInsertImage?.(file, {
                    frameId: frame.frameId,
                    replace: layerId,
                  });
              }}
            />
          ) : null}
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

/** Brand lock for one layer: locks while nothing covers it, and changes its own lock through a confirmed unlock. */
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
