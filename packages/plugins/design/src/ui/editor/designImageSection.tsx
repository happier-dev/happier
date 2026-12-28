/**
 * The Image section an image layer's Style tab leads with: Cover | Contain (`object-fit`), a focal-point pad drawn on
 * the picture itself with a 3×3 grid and the live crop window the frame shows (`object-position`), a one-line readout,
 * then Replace (one `set_asset` through the host's image path, so bindings, alt text, focal point and locks stay).
 */
import { useState } from 'react';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/components';
import { designFocalPoint, designFocalPreset, type DesignFocalPoint, type DesignFocalCell as Cell } from '../../artifacts/designImageFocalPoint.js';
import { Segmented } from './designEffectControls.js';
import { DesignIcon } from './designIcons.js';
import { say } from '../designText.js';

type Styles = Readonly<Record<string, string>>;
type Size = Readonly<{ width: number; height: number }>;
export type DesignImageFit = 'cover' | 'contain';
export type DesignImageBackgroundRemoval = Readonly<{
  busy?: boolean;
  startDisabled?: boolean;
  progressLabel?: string | null;
  transfer?: Readonly<{ current: number; total: number }>;
  error?: string | null;
  machineOffline?: boolean;
  onStart: () => void;
  onChooseMachine?: () => void;
  onCancel?: () => void;
  onRestore?: () => void;
}>;

const CORNERS = [
  [say('plugins.design.ui.topLeft', 'Top left'), say('plugins.design.ui.topCenter', 'Top center'), say('plugins.design.ui.topRight', 'Top right')],
  [say('plugins.design.ui.left', 'Left'), say('plugins.design.ui.center', 'Center'), say('plugins.design.ui.right', 'Right')],
  [say('plugins.design.ui.bottomLeft', 'Bottom left'), say('plugins.design.ui.bottomCenter', 'Bottom center'), say('plugins.design.ui.bottomRight', 'Bottom right')],
] as const;

/** What the readout calls a focal point: "Center", "Right", "Top left". */
const focalName = ({ x, y }: Cell): string => CORNERS[y][x];

/** What each cell of the grid is called; the readout shortens the middle row. */
const MIDDLE = [
  say('plugins.design.ui.middleLeft', 'Middle left'), say('plugins.design.ui.middleCenter', 'Middle center'), say('plugins.design.ui.middleRight', 'Middle right'),
] as const;
const cellName = (cell: Cell): string => (cell.y === 1 ? MIDDLE[cell.x] : focalName(cell));

/**
 * The part of the image the layer shows, in percent of the image: Contain shows all of it; Cover keeps the box's
 * proportions and slides along the cropped axis to the focal point.
 */
export function designCropWindow(
  image: Size,
  box: Size,
  fit: DesignImageFit | undefined,
  point: DesignFocalPoint | undefined,
) {
  if (
    fit !== 'cover' ||
    !image.width ||
    !image.height ||
    !box.width ||
    !box.height
  )
    return { left: 0, top: 0, width: 100, height: 100 };
  if (!point) return undefined;
  const ratio = image.width / image.height / (box.width / box.height);
  const width = ratio > 1 ? 100 / ratio : 100;
  const height = ratio < 1 ? 100 * ratio : 100;
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    left: round(((100 - width) * point.x) / 100),
    top: round(((100 - height) * point.y) / 100),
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
  const position = styles['object-position'];
  const point = designFocalPoint(position);
  const preset = designFocalPreset(point);
  const image = natural ?? box ?? { width: 16, height: 10 };
  const crop = designCropWindow(image, box ?? image, fit, point);
  return (
    <section className="dce-sec">
      <div className="dce-sh">
        <span>{say('plugins.design.ui.image', 'Image')}</span>
      </div>
      <Segmented
        name={say('plugins.design.ui.fit', 'Fit')}
        value={fit}
        options={[
          ['cover', say('plugins.design.ui.cover', 'Cover')],
          ['contain', say('plugins.design.ui.contain', 'Contain')],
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
        {crop ? (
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
        ) : null}
        <div className="grid" role="radiogroup" aria-label={say('plugins.design.ui.focalPoint', 'Focal point')}>
          {([0, 1, 2] as const).flatMap((y) =>
            ([0, 1, 2] as const).map((x) => {
              const on = preset?.x === x && preset.y === y;
              return (
                <button
                  key={`${x}${y}`}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={cellName({ x, y })}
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
          {say('plugins.design.ui.focalPoint', 'Focal point')} · <b>{preset ? focalName(preset) : point ? `${point.x}% ${point.y}%` : position}</b>
          {fit === 'contain' ? ` · ${say('plugins.design.ui.theWholeImageShows', 'the whole image shows')}` : ''}
        </span>
      </p>
      {onReplace || removeBackground ? (
        <div className="dce-row2 wrap">
          {onReplace ? (
            <button
              type="button"
              className="dce-btn secondary"
              aria-label={say('plugins.design.ui.replaceImage', 'Replace image')}
              disabled={Boolean(removeBackground?.busy)}
              onClick={onReplace}
            >
              {say('plugins.design.ui.replace3', 'Replace…')}
            </button>
          ) : null}
          {removeBackground ? (
            removeBackground.busy ? (
              <button
                type="button"
                className="dce-btn secondary"
                aria-label={say('plugins.design.ui.cancelBackgroundRemoval', 'Cancel background removal')}
                disabled={!removeBackground.onCancel}
                onClick={removeBackground.onCancel}
              >
                {say('plugins.design.ui.cancel', 'Cancel')}
              </button>
            ) : (
              <button
                type="button"
                className="dce-btn secondary"
                disabled={!removeBackground.onRestore && Boolean(removeBackground.startDisabled || removeBackground.machineOffline)}
                onClick={removeBackground.onRestore ?? removeBackground.onStart}
              >
                {removeBackground.onRestore ? say('plugins.design.ui.restoreBackground', 'Restore background') : say('plugins.design.text.removeBackground', 'Remove background')}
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
          <progress aria-label={say('plugins.design.ui.downloadingBackgroundRemovalModel', 'Downloading background removal model')} value={removeBackground.transfer.current} max={removeBackground.transfer.total} />
          <p className="dce-fcap">
            {say('plugins.design.ui.of2', '{value} of {value2}', { value: formatHappierDataBytes(removeBackground.transfer.current, { kind: 'storage' }), value2: formatHappierDataBytes(removeBackground.transfer.total, { kind: 'storage' }) })}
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
          {say('plugins.design.ui.chooseMachine', 'Choose Machine')}
        </button>
      ) : null}
    </section>
  );
}
