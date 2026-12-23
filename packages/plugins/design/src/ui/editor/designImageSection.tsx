/**
 * The Image section an image layer's Style tab leads with: Cover | Contain (`object-fit`), a focal-point pad drawn on
 * the picture itself with a 3×3 grid and the live crop window the frame shows (`object-position`), a one-line readout,
 * then Replace (one `set_asset` through the host's image path, so bindings, alt text, focal point and locks stay).
 */
import { useState } from 'react';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/components';
import { designFocalCell, type DesignFocalCell as Cell } from '../../artifacts/designImageFocalPoint.js';
import { Segmented } from './designEffectControls.js';
import { DesignIcon } from './designIcons.js';

type Styles = Readonly<Record<string, string>>;
type Size = Readonly<{ width: number; height: number }>;
export type DesignImageFit = 'cover' | 'contain';
export type DesignImageBackgroundRemoval = Readonly<{
  busy?: boolean;
  progressLabel?: string | null;
  transfer?: Readonly<{ current: number; total: number }>;
  error?: string | null;
  machineOffline?: boolean;
  onStart: () => void;
  onChooseMachine?: () => void;
  onCancel?: () => void;
  onRestore?: () => void;
}>;

const ROWS = ['Top', 'Middle', 'Bottom'] as const;
const COLUMNS = ['left', 'center', 'right'] as const;

/** What the readout calls a focal point: "Center", "Right", "Top left". */
function focalName({ x, y }: Cell): string {
  if (y === 1) return x === 1 ? 'Center' : x === 0 ? 'Left' : 'Right';
  return `${ROWS[y]} ${COLUMNS[x]}`;
}

/**
 * The part of the image the layer shows, in percent of the image: Contain shows all of it; Cover keeps the box's
 * proportions and slides along the cropped axis to the focal point.
 */
export function designCropWindow(
  image: Size,
  box: Size,
  fit: DesignImageFit | undefined,
  cell: Cell,
) {
  if (
    fit !== 'cover' ||
    !image.width ||
    !image.height ||
    !box.width ||
    !box.height
  )
    return { left: 0, top: 0, width: 100, height: 100 };
  const ratio = image.width / image.height / (box.width / box.height);
  const width = ratio > 1 ? 100 / ratio : 100;
  const height = ratio < 1 ? 100 * ratio : 100;
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    left: round(((100 - width) * cell.x) / 2),
    top: round(((100 - height) * cell.y) / 2),
    width: round(width),
    height: round(height),
  };
}

export function DesignImageSection({
  styles,
  src,
  box,
  onPatch,
  onReplace,
  removeBackground,
}: {
  styles: Styles;
  /** The image's URL from the host's asset resolver, or null while it has none. */
  src: string | null;
  /** The layer's drawn size in design pixels, measured by the canvas. */
  box: Size | null;
  onPatch?: (patch: Record<string, string>) => void;
  onReplace?: () => void;
  removeBackground?: DesignImageBackgroundRemoval;
}) {
  const [natural, setNatural] = useState<Size | null>(null);
  const written = styles['object-fit']
    ?.replace(/\s*!important\s*$/iu, '')
    .trim();
  const fit =
    written === 'cover' || written === 'contain' ? written : undefined;
  const cell = designFocalCell(styles['object-position']);
  const image = natural ?? box ?? { width: 16, height: 10 };
  const crop = designCropWindow(image, box ?? image, fit, cell);
  return (
    <section className="dce-sec">
      <div className="dce-sh">
        <span>Image</span>
      </div>
      <Segmented
        name="Fit"
        value={fit}
        options={[
          ['cover', 'Cover'],
          ['contain', 'Contain'],
        ]}
        disabled={!onPatch}
        onPick={(next) => onPatch?.({ 'object-fit': next })}
      />
      <div
        className="dce-focal"
        style={{ aspectRatio: `${image.width} / ${image.height}` }}
      >
        {src ? (
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={(event) =>
              setNatural({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
          />
        ) : null}
        <span
          className="crop"
          aria-hidden="true"
          style={{
            left: `${crop.left}%`,
            top: `${crop.top}%`,
            width: `${crop.width}%`,
            height: `${crop.height}%`,
          }}
        />
        <div className="grid" role="radiogroup" aria-label="Focal point">
          {([0, 1, 2] as const).flatMap((y) =>
            ([0, 1, 2] as const).map((x) => {
              const on = cell.x === x && cell.y === y;
              return (
                <button
                  key={`${x}${y}`}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={`${ROWS[y]} ${COLUMNS[x]}`}
                  className={on ? 'on' : ''}
                  disabled={!onPatch}
                  onClick={() => {
                    if (!on)
                      onPatch?.({ 'object-position': `${x * 50}% ${y * 50}%` });
                  }}
                >
                  <i />
                </button>
              );
            }),
          )}
        </div>
      </div>
      <p className="dce-fcap">
        <DesignIcon name="focus" size={14} />
        <span>
          Focal point · <b>{focalName(cell)}</b>
          {fit === 'contain' ? ' · the whole image shows' : ''}
        </span>
      </p>
      {onReplace || removeBackground ? (
        <div className="dce-row2">
          {onReplace ? (
            <button
              type="button"
              className="dce-btn secondary"
              aria-label="Replace image"
              disabled={Boolean(removeBackground?.busy)}
              onClick={onReplace}
            >
              Replace…
            </button>
          ) : null}
          {removeBackground ? (
            removeBackground.busy ? (
              <button
                type="button"
                className="dce-btn secondary"
                aria-label="Cancel background removal"
                disabled={!removeBackground.onCancel}
                onClick={removeBackground.onCancel}
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                className="dce-btn secondary"
                disabled={Boolean(removeBackground.machineOffline && !removeBackground.onRestore)}
                onClick={removeBackground.onRestore ?? removeBackground.onStart}
              >
                {removeBackground.onRestore ? 'Restore background' : 'Remove background'}
              </button>
            )
          ) : null}
        </div>
      ) : null}
      {removeBackground?.busy && removeBackground.progressLabel ? (
        <p className="dce-fcap" role="status">
          <span>{removeBackground.progressLabel}</span>
        </p>
      ) : null}
      {removeBackground?.busy && removeBackground.transfer ? (
        <div>
          <progress aria-label="Downloading background removal model" value={removeBackground.transfer.current} max={removeBackground.transfer.total} />
          <p className="dce-fcap">
            {formatHappierDataBytes(removeBackground.transfer.current, { kind: 'storage' })} of {formatHappierDataBytes(removeBackground.transfer.total, { kind: 'storage' })}
          </p>
        </div>
      ) : null}
      {removeBackground?.error ? (
        <p className="dce-fcap" role="alert">
          <span>{removeBackground.error}</span>
        </p>
      ) : null}
      {removeBackground?.machineOffline && removeBackground.onChooseMachine ? (
        <button type="button" className="dce-btn secondary" onClick={removeBackground.onChooseMachine}>
          Choose Machine
        </button>
      ) : null}
    </section>
  );
}
