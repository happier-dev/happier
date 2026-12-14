import * as React from 'react';

/**
 * What a lone compact control in an adaptive row accessory is, declared before paint so `Item` places it by the rule
 * for its kind instead of moving it beneath on every narrow row as it does a field or a segmented choice:
 * - `action`: one compact action button, placed by the operation's fit (it stays while the label keeps its column);
 * - `value`: a short value with its chevron, placed by the page row's short-value rule
 *   (`resolveHappierPageRowDetailLayout`); `trailingPx` is the chevron and its gap after the value text, the part
 *   that rule counts beside the label rather than in the value.
 * Only a lone declarer counts: two buttons, or a field with its button, are not one compact control.
 */
export type ItemCompactAccessory =
  | Readonly<{ kind: 'action' }>
  | Readonly<{ kind: 'value'; trailingPx: number }>;

/** Provided by an adaptive row's accessory; `null` everywhere else, including floating content opened from it. */
export const ItemCompactAccessoryContext = React.createContext<
  ((declaration: ItemCompactAccessory) => () => void) | null
>(null);

/** Declares the enclosing adaptive row accessory a compact control of this kind. A no-op outside one. */
export function useDeclareItemCompactAccessory(kind: 'action' | 'value', trailingPx = 0): void {
  const declare = React.useContext(ItemCompactAccessoryContext);
  React.useLayoutEffect(() => {
    if (!declare) return undefined;
    return declare(kind === 'value' ? { kind, trailingPx } : { kind });
  }, [declare, kind, trailingPx]);
}
