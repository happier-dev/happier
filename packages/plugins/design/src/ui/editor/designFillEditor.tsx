import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  addDesignGradientStop,
  designGradientLabel,
  followDesignGradient,
  normalizeDesignAngle,
  orderDesignGradientStops,
  parseDesignGradient,
  serializeDesignGradient,
  setDesignGradientAngle,
  setDesignGradientKind,
  type DesignGradient,
  type DesignGradientStop,
} from '../../render/designGradients.js';
import {
  DesignColorWell,
  DesignTokenPicker,
  DesignTokenRows,
  swatchOf,
  tokenOf,
} from './designColorControls.js';
import { isColor } from './designEditorParts.js';
import { designColorAlpha, withDesignColorAlpha } from './designEffects.js';
import { numberField } from './designEffectControls.js';
import { Field } from './designField.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu, DesignMenuHead } from './DesignMenu.js';
import { designColorLabel, designTokenLabel } from './designWorkProjection.js';
import { useDesignPointerDrag } from './useDesignPointerDrag.js';
import { say } from '../designText.js';

type Patch = Record<string, string | null>;
type DesignFillKind = 'token' | 'solid' | DesignGradient['kind'];
const KINDS: ReadonlyArray<readonly [DesignFillKind, string]> = [
  ['token', say('plugins.design.ui.token2', 'Token')],
  ['solid', say('plugins.design.ui.solid', 'Solid')],
  ['linear', say('plugins.design.ui.linear', 'Linear')],
  ['radial', say('plugins.design.ui.radial', 'Radial')],
  ['conic', say('plugins.design.ui.conic', 'Conic')],
];
const PRESETS = [0, 45, 90, 180];
/**
 * The Inspector edits a gradient's kind, angle and stops, none of which depend on the layer's size (CSS keeps the angle
 * and the stop positions; radial keeps its farthest-corner size), so one square stands in for the box. On-canvas
 * handles, which do depend on it, use the measured box.
 */
const BOX = { width: 100, height: 100 };

const IMPORTANT = /\s*!important\s*$/u;
const authored = (value: string | undefined) => value?.replace(IMPORTANT, '');
const round = (value: number) => Number(value.toFixed(2));
const clampPercent = (value: number) =>
  round(Math.min(100, Math.max(0, value)));

/** Where a layer's Fill lives: the gradient's property, if any, and the colour layer's. */
export type DesignFillSource = Readonly<{
  gradientProperty: 'background-image' | 'background' | null;
  gradient: DesignGradient | undefined;
  colorProperty: 'background-color' | 'background';
  color: string | undefined;
}>;

export function designFillOf(
  styles: Readonly<Record<string, string>>,
): DesignFillSource {
  const colorProperty =
    styles['background-color'] !== undefined
      ? 'background-color'
      : 'background';
  for (const property of ['background-image', 'background'] as const) {
    const gradient = parseDesignGradient(authored(styles[property]), BOX);
    if (gradient) {
      return {
        gradientProperty: property,
        gradient,
        colorProperty,
        color:
          property === 'background'
            ? authored(styles['background-color'])
            : authored(styles[colorProperty]),
      };
    }
  }
  return {
    gradientProperty: null,
    gradient: undefined,
    colorProperty,
    color: authored(styles[colorProperty]),
  };
}

/** A colour replaces the gradient where it lived, so the layer shows exactly the colour picked. */
function colorPatch(fill: DesignFillSource, color: string): Patch {
  if (fill.gradientProperty === 'background-image')
    return { [fill.colorProperty]: color, 'background-image': 'none' };
  if (fill.gradientProperty === 'background') return { background: color };
  return { [fill.colorProperty]: color };
}

const gradientPatch = (
  fill: DesignFillSource,
  gradient: DesignGradient,
): Patch => ({
  [fill.gradientProperty ?? 'background']: serializeDesignGradient(
    gradient,
    BOX,
  ),
});

function fillLabel(fill: DesignFillSource): string {
  if (fill.gradient) return designGradientLabel(fill.gradient, BOX);
  const token = tokenOf(fill.color);
  if (token) return designTokenLabel(token);
  return fill.color ? designColorLabel(fill.color) : say('plugins.design.ui.none', 'None');
}

const fillKind = (fill: DesignFillSource): DesignFillKind =>
  fill.gradient?.kind ?? (tokenOf(fill.color) ? 'token' : 'solid');
const gradientAngle = (gradient: DesignGradient) =>
  gradient.kind === 'conic'
    ? normalizeDesignAngle(gradient.angle)
    : gradient.kind === 'linear'
      ? Number(designGradientLabel(gradient, BOX).replace(/\D+/gu, ''))
      : null;
const stopBar = (stops: readonly DesignGradientStop[]) =>
  `linear-gradient(90deg, ${stops.map((stop) => `${stop.color} ${stop.at}%`).join(', ')})`;

/**
 * The Fill row of the Style tab and its floating editor: Token | Solid | Linear | Radial | Conic, a stop bar, an angle
 * dial with presets and a number field, and a stop list whose stops can bind to tokens. Every change is one
 * `set_styles`; drags on the bar and the dial preview in place and write once on release. The row label and the angle
 * field carry `data-design-gradient-follow`, so an on-canvas handle drag moves them without a React render.
 */
export function DesignFillRow({
  styles,
  tokens,
  onPatch,
  onPreview,
}: {
  styles: Readonly<Record<string, string>>;
  tokens: Readonly<Record<string, string>>;
  onPatch?: (patch: Patch) => void;
  /** The canvas's in-place preview of the layer (no React commit); `null` ends it. */
  onPreview?: (styles: Readonly<Record<string, string>> | null) => void;
}) {
  const painted = designFillOf(styles);
  // The colour and how much of it shows are two values here: a new colour keeps the opacity, and the row names the colour.
  const { color, alpha } = painted.color === undefined ? { color: undefined, alpha: 100 } : designColorAlpha(painted.color);
  const fill = { ...painted, color };
  const label = fillLabel(fill);
  const paint = fill.gradient
    ? authored(styles[fill.gradientProperty!])
    : alpha < 100 && color !== undefined
      ? withDesignColorAlpha(swatchOf(color, tokens) ?? color, alpha)
      : (swatchOf(color, tokens) ?? color);
  const follow = fill.gradientProperty
    ? {
        'data-design-gradient-follow': fill.gradientProperty,
        'data-follow': 'label',
      }
    : {};
  // A property written with !important keeps it, as the canvas gestures do.
  const write =
    onPatch &&
    ((patch: Patch) =>
      onPatch(
        Object.fromEntries(
          Object.entries(patch).map(([property, value]) => [
            property,
            value !== null &&
            styles[property] !== undefined &&
            IMPORTANT.test(styles[property]!)
              ? `${value} !important`
              : value,
          ]),
        ),
      ));
  const patchFill = write && ((patch: Patch) => write(alpha >= 100 ? patch : Object.fromEntries(Object.entries(patch).map(
    ([property, value]) => [property, property === fill.colorProperty && value !== null && !parseDesignGradient(value, BOX) ? withDesignColorAlpha(value, alpha) : value]))));
  const menu = (
    <DesignMenu
      label={say('plugins.design.ui.fill', 'Fill')}
      role="dialog"
      triggerLabel={say('plugins.design.ui.fill2', 'Fill: {label}', { label })}
      align="end"
      side="beside"
      disabled={!write}
      triggerClassName="dce-fillrow"
      menuClassName="dce-fillpop"
      trigger={
        <>
          <span className="sw" style={{ background: paint ?? 'transparent' }} />
          <span className="t" {...follow}>
            {label}
          </span>
        </>
      }
    >
      {(close) => <>
        <DesignMenuHead title={say('plugins.design.ui.fill', 'Fill')} onClose={close} />
        <DesignFillEditor fill={fill} tokens={tokens} onPatch={patchFill!} {...(onPreview ? { onPreview } : {})} />
      </>}
    </DesignMenu>
  );
  return (
    <div className="dce-row2 dce-fillline">
      {menu}
      {fill.gradient || color === undefined ? null : <span className="dce-fx-alpha">
        {numberField(say('plugins.design.ui.opacity2', '{name} opacity', { name: say('plugins.design.ui.fill', 'Fill') }), alpha,
          write ? (next) => write(colorPatch(fill, withDesignColorAlpha(color, Math.min(100, Math.max(0, next))))) : undefined,
          '%', { min: 0, max: 100 })}
      </span>}
    </div>
  );
}

function DesignFillEditor({
  fill,
  tokens,
  onPatch,
  onPreview,
}: {
  fill: DesignFillSource;
  tokens: Readonly<Record<string, string>>;
  onPatch: (patch: Patch) => void;
  onPreview?: (styles: Readonly<Record<string, string>> | null) => void;
}) {
  // Token is the one tab that shows a list without writing; every other tab press converts the fill at once.
  const [tokenTab, setTokenTab] = useState(false);
  const colorTokens = Object.entries(tokens).filter(([, value]) =>
    isColor(value),
  );
  const derived = fillKind(fill);
  // A value bound to a token the Work no longer has edits as a Solid value (its field shows the binding).
  const kind = tokenTab ? 'token' : derived === 'token' && !colorTokens.length ? 'solid' : derived;
  const write = (patch: Patch) => {
    setTokenTab(false);
    onPatch(patch);
  };
  const firstColor = fill.gradient?.stops[0]?.color ?? fill.color ?? '#000000';
  const choose = (next: DesignFillKind) => {
    if (next === kind) return;
    if (next === 'token') return setTokenTab(true);
    if (next === 'solid')
      return write(
        colorPatch(fill, swatchOf(firstColor, tokens) ?? firstColor),
      );
    const gradient =
      fill.gradient ??
      setDesignGradientAngle(
        {
          kind: 'linear',
          start: { x: 0, y: 0 },
          end: { x: 0, y: 1 },
          stops: [
            { color: firstColor, at: 0 },
            { color: 'transparent', at: 100 },
          ],
        },
        180,
        BOX,
      );
    write(gradientPatch(fill, setDesignGradientKind(gradient, next, BOX)));
  };
  return (
    <div className="dce-fill">
      <div
        className="dce-seg dce-fillkinds"
        role="radiogroup"
        aria-label={say('plugins.design.ui.fillKind', 'Fill kind')}
      >
        {KINDS.map(([value, name]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={kind === value}
            className={kind === value ? 'on' : ''}
            disabled={value === 'token' && !colorTokens.length}
            onClick={() => choose(value)}
          >
            {name}
          </button>
        ))}
      </div>
      {kind === 'token' ? (
        colorTokens.length ? (
          <div className="dce-filltok">
            <DesignTokenRows
              value={fill.color}
              tokens={colorTokens}
              onPick={(token) => write(colorPatch(fill, `var(${token})`))}
            />
          </div>
        ) : null
      ) : kind === 'solid' ? (
        <div className="dce-fpick">
          <Field
            lead={
              <span
                className="sw"
                style={{
                  background: swatchOf(fill.color, tokens) ?? 'transparent',
                }}
              />
            }
            label={say('plugins.design.ui.colour2', 'Colour')}
            value={fill.color ?? ''}
            tokens={tokens}
            onCommit={(value) =>
              value.trim() && write(colorPatch(fill, value.trim()))
            }
          />
          <DesignColorWell
            name={say('plugins.design.ui.fill', 'Fill')}
            colour={swatchOf(fill.color, tokens)}
            onPick={(colour) => write(colorPatch(fill, colour))}
          />
        </div>
      ) : fill.gradient ? (
        <DesignGradientBody
          property={fill.gradientProperty!}
          gradient={fill.gradient}
          tokens={tokens}
          colorTokens={colorTokens}
          onGradient={(gradient) => write(gradientPatch(fill, gradient))}
          onPreview={(gradient) => onPreview?.(gradient ? (gradientPatch(fill, gradient) as Record<string, string>) : null)}
        />
      ) : null}
    </div>
  );
}

function DesignGradientBody({
  property,
  gradient,
  tokens,
  colorTokens,
  onGradient,
  onPreview,
}: {
  property: string;
  gradient: DesignGradient;
  tokens: Readonly<Record<string, string>>;
  colorTokens: ReadonlyArray<readonly [string, string]>;
  onGradient: (gradient: DesignGradient) => void;
  /** Paints `gradient` on the canvas layer in place during a drag; `null` ends the preview before the one write. */
  onPreview: (gradient: DesignGradient | null) => void;
}) {
  const drag = useDesignPointerDrag();
  const bar = useRef<HTMLDivElement>(null);
  // A drag cut short by the editor closing (Escape, a press outside) never reaches its release, so the live canvas
  // preview it painted ends here instead of staying on the layer.
  const previewing = useRef<((gradient: DesignGradient | null) => void) | null>(null);
  useLayoutEffect(() => () => previewing.current?.(null), []);
  const preview = (next: DesignGradient | null) => {
    previewing.current = next ? onPreview : null;
    onPreview(next);
  };
  const angle = gradientAngle(gradient);
  const stops = gradient.stops;
  const withStops = (next: readonly DesignGradientStop[]): DesignGradient =>
    ({ ...gradient, stops: orderDesignGradientStops(next) });
  const setStops = (next: readonly DesignGradientStop[]) => onGradient(withStops(next));
  const setStop = (index: number, change: Partial<DesignGradientStop>) =>
    setStops(
      stops.map((stop, at) => (at === index ? { ...stop, ...change } : stop)),
    );
  const barAt = (clientX: number, rect = bar.current!.getBoundingClientRect()) =>
    clampPercent(((clientX - rect.left) / (rect.width || 1)) * 100);

  /** A stop thumb follows the pointer along the bar in place and writes its position once, on release. */
  const dragStop =
    (index: number) => (event: ReactPointerEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      const thumb = event.currentTarget;
      const rect = bar.current!.getBoundingClientRect();
      let at = stops[index]!.at;
      drag.start(
        event.pointerId,
        (move) => {
          at = barAt(move.clientX, rect);
          const moved = withStops(stops.map((stop, other) => (other === index ? { ...stop, at } : stop)));
          thumb.style.left = `${at}%`;
          bar.current!.style.background = stopBar(moved.stops);
          preview(moved);
        },
        (reason) => {
          preview(null);
          const original = stops[index]!.at;
          if (reason === 'cancel') {
            thumb.style.left = `${original}%`;
            bar.current!.style.background = stopBar(stops);
          } else if (at !== original) {
            setStop(index, { at });
          }
        },
      );
    };

  /** The dial turns to the pointer in place (field, dial and Fill row follow) and writes once, on release. */
  const dragDial = (event: ReactPointerEvent<HTMLDivElement>) => {
    const dial = event.currentTarget;
    const root = dial.closest('.dce') ?? dial.ownerDocument;
    const rect = dial.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    let turned: DesignGradient | null = null;
    const turn = (clientX: number, clientY: number) => {
      const degrees =
        (Math.atan2(clientX - centerX, centerY - clientY) * 180) / Math.PI;
      turned = setDesignGradientAngle(
        gradient,
        Math.round(normalizeDesignAngle(degrees)),
        BOX,
      );
      followDesignGradient(root, property, turned, BOX);
      preview(turned);
    };
    turn(event.clientX, event.clientY);
    drag.start(
      event.pointerId,
      (move) => turn(move.clientX, move.clientY),
      (reason) => {
        preview(null);
        if (reason === 'cancel') {
          followDesignGradient(root, property, gradient, BOX);
        } else if (turned) {
          onGradient(turned);
        }
      },
    );
  };

  const follow = (role: string) => ({
    'data-design-gradient-follow': property,
    'data-follow': role,
  });
  return (
    <>
      <div
        ref={bar}
        className="dce-gbar"
        data-design-fill-bar=""
        style={{ background: stopBar(stops) }}
        onPointerDown={(event) => {
          const added = addDesignGradientStop(gradient, barAt(event.clientX));
          onGradient(added.gradient);
        }}
      >
        {stops.map((stop, index) => (
          <button
            key={index}
            type="button"
            className="st"
            aria-label={say('plugins.design.ui.stop2', 'Stop {value}', { value: index + 1 })}
            style={{
              left: `${stop.at}%`,
              background: swatchOf(stop.color, tokens) ?? stop.color,
            }}
            onPointerDown={dragStop(index)}
          />
        ))}
      </div>
      {angle !== null ? (
        <div className="dce-gangle">
          <div
            role="slider"
            tabIndex={0}
            aria-label={say('plugins.design.ui.angleDial', 'Angle dial')}
            aria-valuemin={0}
            aria-valuemax={359}
            aria-valuenow={angle}
            className="dce-dial"
            style={{ '--a': `${angle}deg` } as CSSProperties}
            {...follow('dial')}
            onPointerDown={dragDial}
            onKeyDown={(event) => {
              const step = {
                ArrowRight: 1,
                ArrowUp: 1,
                ArrowLeft: -1,
                ArrowDown: -1,
              }[event.key];
              if (!step) return;
              event.preventDefault();
              onGradient(
                setDesignGradientAngle(
                  gradient,
                  angle + step * (event.shiftKey ? 15 : 1),
                  BOX,
                ),
              );
            }}
          />
          <Field
            lead={<DesignIcon name="refresh" size={12} />}
            label={say('plugins.design.ui.angle', 'Angle')}
            num
            number={{}}
            value={`${angle}`}
            inputAttributes={follow('angle')}
            onPreview={(value) => {
              const next = Number(value.replace(/°$/u, ''));
              if (Number.isFinite(next)) preview(next === angle ? null : setDesignGradientAngle(gradient, next, BOX));
            }}
            onCommit={(value) => {
              if (previewing.current) preview(null);
              const next = Number(value.replace(/°$/u, ''));
              if (Number.isFinite(next))
                onGradient(setDesignGradientAngle(gradient, next, BOX));
            }}
          />
          <div className="dce-gpresets">
            {PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={angle === preset ? 'on' : ''}
                onClick={() =>
                  onGradient(setDesignGradientAngle(gradient, preset, BOX))
                }
              >
                {preset}°
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="dce-sh">
        <span>{say('plugins.design.ui.stops', 'Stops')}</span>
        <button
          type="button"
          className="dce-ib"
          aria-label={say('plugins.design.ui.addStop', 'Add stop')}
          onClick={() => {
            // The new stop goes in the middle of the widest gap.
            const gaps = stops
              .slice(1)
              .map(
                (stop, index) =>
                  [
                    stop.at - stops[index]!.at,
                    (stop.at + stops[index]!.at) / 2,
                  ] as const,
              );
            const [, middle] = gaps.reduce(
              (wide, gap) => (gap[0] > wide[0] ? gap : wide),
              gaps[0] ?? [0, 50],
            );
            onGradient(addDesignGradientStop(gradient, middle).gradient);
          }}
        >
          <DesignIcon name="plus" />
        </button>
      </div>
      <div className="dce-stops">
        {stops.map((stop, index) => (
          <div key={index} className="dce-stop">
            <div className="dce-fpick">
              <Field
                lead={
                  <span
                    className="sw"
                    style={{
                      background: swatchOf(stop.color, tokens) ?? stop.color,
                    }}
                  />
                }
                label={say('plugins.design.ui.stopColour', 'Stop {value} colour', { value: index + 1 })}
                value={stop.color}
                tokens={tokens}
                onCommit={(value) =>
                  value.trim() && setStop(index, { color: value.trim() })
                }
              />
              {tokenOf(stop.color) ? null : (
                <DesignColorWell
                  name={say('plugins.design.ui.stop2', 'Stop {value}', { value: index + 1 })}
                  colour={swatchOf(stop.color, tokens)}
                  onPick={(color) => setStop(index, { color })}
                />
              )}
              {colorTokens.length ? (
                <DesignTokenPicker
                  name={say('plugins.design.ui.stop2', 'Stop {value}', { value: index + 1 })}
                  value={stop.color}
                  tokens={colorTokens}
                  onPick={(token) => setStop(index, { color: `var(${token})` })}
                />
              ) : null}
            </div>
            <Field
              lead=""
              label={say('plugins.design.ui.stopPosition', 'Stop {value} position', { value: index + 1 })}
              num
              number={{ min: 0, max: 100 }}
              value={`${stop.at}`}
              onCommit={(value) => {
                const at = Number(value.replace(/%$/u, ''));
                if (Number.isFinite(at))
                  setStop(index, { at: clampPercent(at) });
              }}
            />
            {stops.length > 2 ? (
              <button
                type="button"
                className="dce-ib"
                aria-label={say('plugins.design.ui.removeStop', 'Remove stop {value}', { value: index + 1 })}
                onClick={() => setStops(stops.filter((_, at) => at !== index))}
              >
                <DesignIcon name="minus" />
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </>
  );
}
