/**
 * Stroke and Fill of an SVG vector (a Line, Arrow, Star or Badge from Insert, or an imported path): stroke colour from
 * the Work's tokens or a raw colour, a width stepper, Round | Square caps, and Solid | Dashed with Dash / Gap / Offset
 * (`stroke-dasharray`, `stroke-dashoffset`), then the vector's own Fill (`fill`, None when removed). Every control is
 * one `set_styles`, so the vector redraws on the canvas and Export emits the same CSS.
 */
import type { ReactNode } from 'react';
import {
  DesignColorWell,
  DesignTokenPicker,
  swatchOf,
} from './designColorControls.js';
import { DesignStepper, isColor } from './designEditorParts.js';
import { numberField, Segmented } from './designEffectControls.js';
import {
  designDashOf,
  designDashPatch,
  type DesignDash,
} from './designEffects.js';
import { Field } from './designField.js';
import { DesignIcon } from './designIcons.js';

type Styles = Readonly<Record<string, string>>;
type Patch = Record<string, string | null>;

/** A new dashed stroke starts at a dash a little longer than its gap. */
const FIRST_DASH: DesignDash = { dash: 14, gap: 10, offset: 0 };

function ColorRow({
  name,
  value,
  tokens,
  onPatch,
  property,
  trailing,
}: {
  name: string;
  value: string;
  tokens: Readonly<Record<string, string>>;
  property: string;
  onPatch: ((patch: Patch) => void) | undefined;
  trailing?: ReactNode;
}) {
  const colour = swatchOf(value, tokens);
  const colorTokens = Object.entries(tokens).filter(([, token]) =>
    isColor(token),
  );
  return (
    <div className="dce-fpick">
      <Field
        lead={
          colour ? <span className="sw" style={{ background: colour }} /> : name
        }
        label={name}
        value={value}
        tokens={tokens}
        {...(onPatch
          ? {
              onCommit: (typed: string) =>
                onPatch({ [property]: typed.trim() || null }),
            }
          : {})}
      />
      {onPatch ? (
        <DesignColorWell
          name={name}
          colour={colour}
          onPick={(picked) => onPatch({ [property]: picked })}
        />
      ) : null}
      {onPatch && colorTokens.length ? (
        <DesignTokenPicker
          name={name}
          value={value}
          tokens={colorTokens}
          onPick={(token) => onPatch({ [property]: `var(${token})` })}
        />
      ) : null}
      {trailing}
    </div>
  );
}

export function DesignVectorSections({
  styles,
  attributes,
  tokens,
  onPatch,
}: {
  /** The layer's effective styles (class rules and inline). */
  styles: Styles;
  /** SVG presentation attributes, which CSS overrides (an imported path's `stroke="…"`). */
  attributes: Styles;
  tokens: Readonly<Record<string, string>>;
  onPatch?: (patch: Patch) => void;
}) {
  const paint = (property: string) =>
    (styles[property] ?? attributes[property])
      ?.replace(/\s*!important\s*$/iu, '')
      .trim();
  const stroke = paint('stroke') ?? '';
  const width = Math.max(
    0,
    Math.round(Number.parseFloat(paint('stroke-width') ?? '1') || 0),
  );
  const cap = paint('stroke-linecap');
  const dash = designDashOf(styles, attributes);
  const fill = paint('fill');
  return (
    <>
      <section className="dce-sec">
        <div className="dce-sh">
          <span>Stroke</span>
        </div>
        <div className="dce-vstroke">
          <ColorRow
            name="Stroke"
            property="stroke"
            value={stroke === 'none' ? '' : stroke}
            tokens={tokens}
            onPatch={onPatch}
          />
          <DesignStepper
            name="Stroke width"
            value={width}
            min={0}
            max={99}
            less="Thinner"
            more="Thicker"
            onStep={
              onPatch
                ? (next) => onPatch({ 'stroke-width': `${next}px` })
                : undefined
            }
          />
        </div>
        <Segmented
          name="Caps"
          value={cap === 'round' || cap === 'square' ? cap : undefined}
          options={[
            ['round', 'Round caps'],
            ['square', 'Square caps'],
          ]}
          disabled={!onPatch}
          onPick={(next) => onPatch?.({ 'stroke-linecap': next })}
        />
        <Segmented
          name="Stroke style"
          value={dash ? 'dashed' : 'solid'}
          options={[
            ['solid', 'Solid'],
            ['dashed', 'Dashed'],
          ]}
          disabled={!onPatch}
          onPick={(next) =>
            onPatch?.(designDashPatch(next === 'dashed' ? FIRST_DASH : null))
          }
        />
        {dash ? (
          <div className="dce-vdash">
            {(['dash', 'gap', 'offset'] as const).map((key) => {
              const name =
                key === 'dash' ? 'Dash' : key === 'gap' ? 'Gap' : 'Offset';
              return (
                <label key={key}>
                  <span>{name}</span>
                  {numberField(
                    name,
                    dash[key],
                    onPatch
                      ? (next) => {
                          const value = {
                            ...dash,
                            [key]: key === 'offset' ? next : Math.max(0, next),
                          };
                          onPatch(
                            designDashPatch(value.dash > 0 ? value : null),
                          );
                        }
                      : undefined,
                    null,
                  )}
                </label>
              );
            })}
          </div>
        ) : null}
      </section>
      <section className="dce-sec">
        <div className="dce-sh">
          <span>Fill</span>
        </div>
        {fill === 'none' ? (
          <div className="dce-fpick">
            <Field lead="" label="Fill" value="None" />
            {onPatch ? (
              <DesignColorWell
                name="Fill"
                colour={null}
                onPick={(picked) => onPatch({ fill: picked })}
              />
            ) : null}
          </div>
        ) : (
          <ColorRow
            name="Fill"
            property="fill"
            value={fill ?? ''}
            tokens={tokens}
            onPatch={onPatch}
            trailing={
              onPatch ? (
                <button
                  type="button"
                  className="dce-ib"
                  aria-label="Remove fill"
                  title="Remove fill"
                  onClick={() => onPatch({ fill: 'none' })}
                >
                  <DesignIcon name="minus" size={14} />
                </button>
              ) : null
            }
          />
        )}
      </section>
    </>
  );
}
