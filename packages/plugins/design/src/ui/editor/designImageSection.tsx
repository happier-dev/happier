/**
 * The Image section an image layer's Style tab leads with: Cover | Contain (`object-fit`), a focal-point pad drawn on
 * the picture itself with a 3×3 grid and the live crop window the frame shows (`object-position`), a one-line readout,
 * then Replace (one `set_asset` through the host's image path, so bindings, alt text, focal point and locks stay).
 */
import { useState } from 'react';
import { Segmented } from './designEffectControls.js';
import { DesignIcon } from './designIcons.js';

type Styles = Readonly<Record<string, string>>;
type Size = Readonly<{ width: number; height: number }>;
type Cell = Readonly<{ x: 0 | 1 | 2; y: 0 | 1 | 2 }>;
export type DesignImageFit = 'cover' | 'contain';
export type DesignImageBackgroundRemoval = Readonly<{
  busy?: boolean;
  progressLabel?: string | null;
  error?: string | null;
  onStart: () => void;
  onCancel?: () => void;
}>;

const ROWS = ['Top', 'Middle', 'Bottom'] as const;
const COLUMNS = ['left', 'center', 'right'] as const;

const snap = (percent: number): 0 | 1 | 2 =>
  percent < 100 / 3 ? 0 : percent > 200 / 3 ? 2 : 1;

/** The pad cell nearest an `object-position` (keywords or percentages); unset is the centre, as CSS draws it. */
export function designFocalCell(value: string | undefined): Cell {
  let x: 0 | 1 | 2 | undefined;
  let y: 0 | 1 | 2 | undefined;
  const rest: string[] = [];
  for (const part of (value ?? '').trim().split(/\s+/u).filter(Boolean)) {
    if (part === 'left' || part === 'right') x = part === 'left' ? 0 : 2;
    else if (part === 'top' || part === 'bottom') y = part === 'top' ? 0 : 2;
    else rest.push(part);
  }
  for (const part of rest) {
    const cell =
      part === 'center'
        ? 1
        : part.endsWith('%')
          ? snap(Number.parseFloat(part))
          : 1;
    if (x === undefined) x = cell;
    else if (y === undefined) y = cell;
  }
  return { x: x ?? 1, y: y ?? 1 };
}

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
                onClick={removeBackground.onCancel}
              >
                Cancel
              </button>
            ) : (
              <button
                type="button"
                className="dce-btn secondary"
                aria-label="Remove background"
                onClick={removeBackground.onStart}
              >
                Remove background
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
      {removeBackground?.error ? (
        <p className="dce-fcap" role="alert">
          <span>{removeBackground.error}</span>
        </p>
      ) : null}
    </section>
  );
}
