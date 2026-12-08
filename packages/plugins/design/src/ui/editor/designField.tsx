import { useEffect, useState, type ReactNode } from 'react';
import { designTokenBinding, designTokenText } from './designWorkProjection.js';

/**
 * A value field that commits on Enter or blur (one edit per change, never per keystroke). With the Work's tokens, a
 * bound value reads by its token name (`--card`) and a typed token name writes its binding back.
 */
export function Field({
  lead,
  label,
  value,
  onCommit,
  num,
  tokens,
  inputAttributes,
}: {
  lead: ReactNode;
  /** The field's accessible name when its lead is not text (a swatch). */
  label?: string;
  value: string;
  onCommit?: (value: string) => void;
  num?: boolean;
  tokens?: Readonly<Record<string, string>>;
  /** Extra `data-*` attributes on the input (a live readout an imperative drag writes to). */
  inputAttributes?: Readonly<Record<`data-${string}`, string>>;
}) {
  const shown = tokens ? designTokenText(value) : value;
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const commit = () => {
    if (draft !== shown) onCommit?.(tokens ? designTokenBinding(draft, tokens) : draft);
  };
  return (
    <label className={`dce-f${num ? ' num' : ''}`}>
      {lead ? <i>{lead}</i> : null}
      <input
        {...inputAttributes}
        value={draft}
        aria-label={label ?? (typeof lead === 'string' ? lead : undefined)}
        // A long value is cut with an ellipsis; its whole text is the field's tooltip.
        title={draft || undefined}
        readOnly={!onCommit}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
          if (event.key === 'Escape') setDraft(shown);
        }}
      />
    </label>
  );
}
