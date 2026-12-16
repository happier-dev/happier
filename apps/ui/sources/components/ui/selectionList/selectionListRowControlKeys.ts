/**
 * The keyboard between a list and the controls its rows host (a checkbox row with an Ask first | Allowed choice and a
 * details button), the WAI-ARIA grid pattern: the list moves between rows, Space toggles the row the keyboard is on,
 * Tab or → enters that row's controls, whose own keys then stay with them, and Escape comes back to the list.
 *
 * DOM reads only. `SelectionList` owns which row is active and what activating it does; `useSelectionListKeyboardNav`
 * owns every key that is not about a row's control.
 */
import { listWebFocusableElements } from '@happier-dev/plugin-ui/presentation';

import type { SelectionListKeyPressEvent } from './SelectionListKeyboardInput';

/** The DOM id of a grid row's own button, inside the cell that carries the option's id. */
export function selectionListRowButtonDomId(optionDomId: string): string {
    return `${optionDomId}:control`;
}

/** The option a grid cell belongs to rides on the cell: its DOM id is the option's `testID` when it has one, so it cannot be turned back into an id. */
const CELL_OPTION_ID_DATA_SET_KEY = 'selectionListOptionId';

/** The `dataSet` that names `optionId` on its grid cell, read back by `readSelectionListCellOptionId`. */
export function selectionListCellDataSet(optionId: string): Readonly<Record<string, string>> {
    return { [CELL_OPTION_ID_DATA_SET_KEY]: optionId };
}

export function readSelectionListCellOptionId(cell: HTMLElement): string | undefined {
    return cell.dataset[CELL_OPTION_ID_DATA_SET_KEY];
}

/** The option whose hosted control holds `target`, or null when the target is the row's own button or no row at all. */
export function resolveSelectionListRowControlCell(list: Element, target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element) || !list.contains(target)) return null;
    const cell = target.closest<HTMLElement>('[role="gridcell"]');
    if (!cell || cell === target) return null;
    const rowButton = document.getElementById(selectionListRowButtonDomId(cell.id));
    return rowButton?.contains(target) ? null : cell;
}

/** Moves focus to the first control the row hosts. False when it hosts none. */
export function focusFirstSelectionListRowControl(optionDomId: string): boolean {
    const cell = document.getElementById(optionDomId);
    if (!cell) return false;
    const rowButtonId = selectionListRowButtonDomId(optionDomId);
    const control = listWebFocusableElements(cell).find((element) => element.id !== rowButtonId);
    control?.focus();
    return control !== undefined;
}

/**
 * A key pressed while the list's own keyboard target (the search field, or the active row of a list without one) has
 * focus and the keyboard is on a row. Returns true when the key is spent or must be left to the browser, so the list's
 * ordinary handling does not also run.
 */
export function handleSelectionListRowControlKey(event: SelectionListKeyPressEvent, row: Readonly<{
    optionDomId: string;
    /** → moves between columns in a multi-column grid, so only Tab enters a control there. */
    arrowEntersControl: boolean;
    /** Absent where the focused row answers Space itself. */
    onSpace?: () => void;
}>): boolean {
    const read = (name: 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing') => Boolean(event[name] ?? event.nativeEvent?.[name]);
    if (read('isComposing') || read('metaKey') || read('ctrlKey') || read('altKey') || read('shiftKey')) return false;
    const key = event.nativeEvent?.key ?? event.key;
    if (key === ' ' && row.onSpace) {
        row.onSpace();
    } else if (key === 'Tab') {
        // A row without a control keeps the browser's own Tab: leaving the list must never toggle a row.
        if (!focusFirstSelectionListRowControl(row.optionDomId)) return true;
    } else if (key !== 'ArrowRight' || !row.arrowEntersControl || !focusFirstSelectionListRowControl(row.optionDomId)) {
        return false;
    }
    event.preventDefault?.();
    event.stopPropagation?.();
    return true;
}
