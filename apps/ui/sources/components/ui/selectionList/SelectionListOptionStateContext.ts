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
 * The list is one Tab stop although its rows host controls (`optionsHostInlineControls` with a multiple selection, web):
 * its keys move between rows and into a row's controls, so only the active row's controls stay in the Tab order.
 */
export const SelectionListHostsRowControlsContext = React.createContext(false);

/**
 * Whether the cursor paints: the keyboard (or a moving pointer) has moved onto a row, or the list is an action menu
 * that opened with the keyboard in its search (no current choice; ↵ acts on its first row). Otherwise no row paints
 * the cursor: the row the list merely starts on would read as a second selection beside the chosen one.
 */
export const SelectionListExplicitRowFocusContext = React.createContext(false);

/**
 * Whether the person has reached a row, so its quiet controls show: a pointer by moving onto it, a keyboard by moving
 * its cursor there. The row the list merely opens on is not reached while a pointer can hover, as its cursor does not
 * paint; a finger reaches a row through its focus (the list opens on the selected row). Outside a row, always.
 */
export function isSelectionListRowReached(state: SelectionListOptionState | null, explicitRowFocus: boolean,
  hoverPointer: boolean): boolean {
  return state === null || state.hovered || (state.focused && (explicitRowFocus || !hoverPointer));
}

/**
 * Active query used to highlight matching characters in mounted row labels when a list enables
 * query-derived highlights, avoiding per-keystroke option descriptor rebuilds.
 */
export const SelectionListLabelHighlightQueryContext = React.createContext<string | undefined>(undefined);
