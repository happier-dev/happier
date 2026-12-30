import { useEffect, useRef } from 'react';
import { DesignMenu } from './DesignMenu.js';
import { DesignIcon } from './designIcons.js';
import { designColorLabel, designRgbColor, designTokenLabel } from './designWorkProjection.js';
import { say } from '../designText.js';

/** The Design-system token a value is bound to (`var(--sc-…)`), if any. */
export const tokenOf = (value: string | undefined) =>
  value ? (/var\(\s*(--sc-[a-zA-Z0-9_-]+)/u.exec(value)?.[1] ?? null) : null;

const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\([^)]*\)/iu;

/** The colour a value paints with: its token's current value, or the first colour written in it. */
export function swatchOf(
  value: string | undefined,
  tokens: Readonly<Record<string, string>>,
): string | null {
  if (!value) return null;
  const token = tokenOf(value);
  if (token) return tokens[token] ?? null;
  return COLOR_LITERAL.exec(value)?.[0] ?? null;
}

/** `#rrggbb` for a native colour well: a written hex or RGB colour, or black for anything it cannot show. */
function colourWellValue(colour: string | null): string {
  const hex =
    colour &&
    /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2}|[0-9a-f])?$/iu.exec(colour)?.[1];
  if (!hex) return designRgbColor(colour ?? '')?.hex.toLowerCase() ?? '#000000';
  return `#${hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex}`.toLowerCase();
}

/** A colour field's raw well: the current colour, and one commit when the picker closes. */
export function DesignColorWell({
  name,
  colour,
  onPick,
}: {
  name: string;
  colour: string | null;
  onPick: (colour: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const value = colourWellValue(colour);
  useEffect(() => {
    const well = input.current;
    if (!well) return;
    // The native `change` fires once when the picker closes; React's onChange would commit on every drag step.
    const commit = () => {
      if (well.value !== value) pick.current(well.value);
    };
    well.addEventListener('change', commit);
    return () => well.removeEventListener('change', commit);
  }, [value]);
  return (
    <label className="dce-ib dce-colwell" title={say('plugins.design.ui.colour', '{name} colour', { name })}>
      <span className="sw" style={{ background: colour ?? 'transparent' }} />
      <input
        ref={input}
        key={value}
        type="color"
        aria-label={say('plugins.design.ui.colour', '{name} colour', { name })}
        defaultValue={value}
      />
    </label>
  );
}

/** The mode's colour tokens as menu rows with their swatches; the bound one is checked. */
export function DesignTokenRows({
  value,
  tokens,
  onPick,
}: {
  value: string | undefined;
  tokens: ReadonlyArray<readonly [string, string]>;
  onPick: (token: string) => void;
}) {
  const bound = tokenOf(value);
  return (
    <>
      {tokens.map(([token, paint]) => (
        <button
          key={token}
          type="button"
          role="menuitemradio"
          aria-checked={bound === token}
          className={`dce-mi2${bound === token ? ' on' : ''}`}
          onClick={() => onPick(token)}
        >
          <span className="sw" style={{ background: paint }} />
          <span className="t">{designTokenLabel(token)}</span>
          <span className="c">{designColorLabel(paint)}</span>
        </button>
      ))}
    </>
  );
}

/** A colour field's token picker: the mode's colour tokens in a menu beside the field. */
export function DesignTokenPicker({
  name,
  value,
  tokens,
  onPick,
}: {
  name: string;
  value: string;
  tokens: ReadonlyArray<readonly [string, string]>;
  onPick: (token: string) => void;
}) {
  return (
    <DesignMenu
      label={say('plugins.design.ui.tokens4', '{name} tokens', { name })}
      triggerLabel={say('plugins.design.ui.token', '{name} token', { name })}
      trigger={<DesignIcon name="swatch" size={14} />}
      triggerClassName="dce-ib dce-tokpick"
      menuClassName="dce-tokmenu"
      align="end"
    >
      {(close) => (
        <DesignTokenRows
          value={value}
          tokens={tokens}
          onPick={(token) => {
            close();
            onPick(token);
          }}
        />
      )}
    </DesignMenu>
  );
}
