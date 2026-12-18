import * as React from 'react';
import type { HappierDataValuesMenuEntry } from '@happier-dev/plugin-ui/presentation';

import type { ItemAction } from '@/components/ui/lists/itemActions';

/**
 * Menu projection only: a mounted body lends the entries that act on what it shows ("Ask an agent
 * about this", "Copy query") to its nearest shared frame's ⋯, in the surface's own group. The frame
 * still owns the menu and its order; a body never renders a second menu.
 */
export const WidgetFrameBodyActionsContext = React.createContext<
  ((actions: readonly ItemAction[] | null) => void) | null
>(null);

/** Pass an identity-stable list: a new array re-lends it. */
export function useWidgetFrameBodyActions(actions: readonly ItemAction[] | null): void {
  const lend = React.useContext(WidgetFrameBodyActionsContext);
  React.useEffect(() => {
    lend?.(actions);
    return () => lend?.(null);
  }, [actions, lend]);
}

const NO_VALUES_ENTRIES: ReadonlyMap<string, HappierDataValuesMenuEntry> = new Map();

/**
 * The same projection for a chart's exact values (design clarity 1203 #29, review 82 #7): every chart in the body
 * lends its values toggle to this ⋯ instead of drawing it under the plot, through plugin-ui's
 * `HappierDataValuesMenuContext`. The values still open in place under the chart. Reading values is not an edit, so the entries show for every
 * viewer of the widget.
 */
export function useWidgetFrameValuesEntries(): Readonly<{
  lend: (key: string, entry: HappierDataValuesMenuEntry | null) => void;
  actions: readonly ItemAction[];
}> {
  const [entries, setEntries] = React.useState(NO_VALUES_ENTRIES);
  const lend = React.useCallback((key: string, entry: HappierDataValuesMenuEntry | null) => setEntries((current) => {
    if (!entry && !current.has(key)) return current;
    const next = new Map(current);
    if (entry) next.set(key, entry);
    else next.delete(key);
    return next;
  }), []);
  const actions = React.useMemo(() => [...entries].map(([key, entry]): ItemAction => ({
    id: `values${key}`,
    title: entry.label,
    ...(entry.accessibilityLabel ? { accessibilityLabel: entry.accessibilityLabel } : {}),
    expanded: entry.expanded,
    icon: 'table',
    onPress: entry.onPress,
    ...(entry.testID ? { inlineTestID: entry.testID } : {}),
  })), [entries]);
  return { lend, actions };
}
