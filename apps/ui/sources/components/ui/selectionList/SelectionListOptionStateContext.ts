import * as React from 'react';

/**
 * The interaction state of the option row an accessory renders in: under the pointer, or the
 * keyboard's focused row. A row's quiet secondary controls (a favorite star) can stay hidden until
 * the person reaches the row. `null` outside a selection list row.
 */
export type SelectionListOptionState = Readonly<{
  hovered: boolean;
  focused: boolean;
}>;

export const SelectionListOptionStateContext =
  React.createContext<SelectionListOptionState | null>(null);

/**
 * Whether the keyboard (or a moving pointer) has moved onto a row. Until it has, no row paints the cursor: the row
 * the list merely starts on would read as a second selection beside the chosen one.
 */
export const SelectionListExplicitRowFocusContext = React.createContext(false);

/**
 * Active query used to highlight matching characters in mounted row labels when a list enables
 * query-derived highlights, avoiding per-keystroke option descriptor rebuilds.
 */
export const SelectionListLabelHighlightQueryContext = React.createContext<string | undefined>(undefined);
