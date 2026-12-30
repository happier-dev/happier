import { HappierValueField, type HappierValueFieldNumber } from '@happier-dev/plugin-ui/components';
import type { ReactNode } from 'react';
import { designTokenBinding, designTokenText } from './designWorkProjection.js';

const FIELD_COLORS = {
  text: 'var(--dce-text)',
  lead: 'var(--dce-text3)',
  fill: 'var(--dce-field)',
  focusFill: 'var(--dce-base)',
  focusRing: 'var(--dce-sel)',
};
const FIELD_STYLE = { flex: 1, height: '100%', minHeight: 0, borderRadius: 'inherit' } as const;

/** A measured number reads without the tail binary fractions leave on it (60.480000000000004px); the saved value keeps it. */
const withoutFractionTail = (text: string) =>
  text.replace(/^-?\d+\.\d{4,}(?=[a-z%]*$)/iu, (number) => String(Math.round(Number(number) * 1000) / 1000));

/**
 * A value field that commits on Enter or blur (one edit per change, never per keystroke). With the Work's tokens, a
 * bound value reads by its token name (`--card`) and a typed token name writes its binding back.
 */
export function Field({
  lead,
  label,
  value,
  onCommit,
  onPreview,
  num,
  number,
  tokens,
  inputAttributes,
  className,
  trailing,
}: {
  lead: ReactNode;
  /** The field's accessible name when its lead is not text (a swatch). */
  label?: string;
  value: string;
  onCommit?: (value: string) => void;
  onPreview?: (value: string) => void;
  num?: boolean;
  number?: HappierValueFieldNumber;
  tokens?: Readonly<Record<string, string>>;
  /** Extra `data-*` attributes on the input (a live readout an imperative drag writes to). */
  inputAttributes?: Readonly<Record<`data-${string}`, string>>;
  className?: string;
  trailing?: ReactNode;
}) {
  const text = tokens ? designTokenText(value) : value;
  const shown = number ? withoutFractionTail(text) : text;
  const Wrapper = trailing || !lead ? 'div' : 'label';
  return (
    <Wrapper className={`dce-f dce-value-field${num ? ' num' : ''}${className ? ` ${className}` : ''}`}>
      <HappierValueField
        lead={lead ? <i>{lead}</i> : null}
        label={label ?? (typeof lead === 'string' ? lead : '')}
        value={shown}
        colors={FIELD_COLORS}
        style={FIELD_STYLE}
        {...(onCommit ? { onCommit: (draft: string) => onCommit(tokens ? designTokenBinding(draft, tokens) : draft) } : {})}
        {...(onPreview ? { onPreview } : {})}
        {...(number ? { number } : {})}
        {...(trailing ? { trailing } : {})}
        {...(inputAttributes ? { inputDataSet: Object.fromEntries(
          Object.entries(inputAttributes).map(([name, value]) => [name.slice('data-'.length), value]),
        ) } : {})}
      />
    </Wrapper>
  );
}
