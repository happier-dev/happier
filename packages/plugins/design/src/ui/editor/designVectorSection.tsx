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
import { say } from '../designText.js';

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
          <span>{say('plugins.design.ui.stroke2', 'Stroke')}</span>
        </div>
        <div className="dce-vstroke">
          <ColorRow
            name={say('plugins.design.ui.stroke2', 'Stroke')}
            property="stroke"
            value={stroke === 'none' ? '' : stroke}
            tokens={tokens}
            onPatch={onPatch}
          />
          <DesignStepper
            name={say('plugins.design.ui.strokeWidth', 'Stroke width')}
            value={width}
            min={0}
            max={99}
            less={say('plugins.design.ui.thinner', 'Thinner')}
            more={say('plugins.design.ui.thicker', 'Thicker')}
            onStep={
              onPatch
                ? (next) => onPatch({ 'stroke-width': `${next}px` })
                : undefined
            }
          />
        </div>
        <Segmented
          name={say('plugins.design.ui.caps', 'Caps')}
          value={cap === 'round' || cap === 'square' ? cap : undefined}
          options={[
            ['round', say('plugins.design.ui.roundCaps', 'Round caps')],
            ['square', say('plugins.design.ui.squareCaps', 'Square caps')],
          ]}
          disabled={!onPatch}
          onPick={(next) => onPatch?.({ 'stroke-linecap': next })}
        />
        <Segmented
          name={say('plugins.design.ui.strokeStyle', 'Stroke style')}
          value={dash ? 'dashed' : 'solid'}
          options={[
            ['solid', say('plugins.design.ui.solid', 'Solid')],
            ['dashed', say('plugins.design.ui.dashed', 'Dashed')],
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
                key === 'dash' ? say('plugins.design.ui.dash', 'Dash') : key === 'gap' ? say('plugins.design.ui.gap', 'Gap') : say('plugins.design.ui.offset', 'Offset');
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
                    key === 'offset' ? {} : { min: 0 },
                  )}
                </label>
              );
            })}
          </div>
        ) : null}
      </section>
      <section className="dce-sec">
        <div className="dce-sh">
          <span>{say('plugins.design.ui.fill', 'Fill')}</span>
        </div>
        {fill === 'none' ? (
          <div className="dce-fpick">
            <Field lead="" label={say('plugins.design.ui.fill', 'Fill')} value={say('plugins.design.ui.none', 'None')} />
            {onPatch ? (
              <DesignColorWell
                name={say('plugins.design.ui.fill', 'Fill')}
                colour={null}
                onPick={(picked) => onPatch({ fill: picked })}
              />
            ) : null}
          </div>
        ) : (
          <ColorRow
            name={say('plugins.design.ui.fill', 'Fill')}
            property="fill"
            value={fill ?? ''}
            tokens={tokens}
            onPatch={onPatch}
            trailing={
              onPatch ? (
                <button
                  type="button"
                  className="dce-ib"
                  aria-label={say('plugins.design.ui.removeFill', 'Remove fill')}
                  title={say('plugins.design.ui.removeFill', 'Remove fill')}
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
