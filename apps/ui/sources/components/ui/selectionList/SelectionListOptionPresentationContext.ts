import * as React from 'react';

import type { SelectionListOptionPresentation } from './_types';
import type { SelectionListSectionGrid } from './selectionListGridGeometry';

/**
 * Option presentation is a property of the whole list, not of one row, and it
 * is published exactly the way the ARIA pattern already is (see
 * `SelectionListA11yPatternContext`): `SelectionListBody` resolves it once and
 * every row path — plain, animated, per-section virtualized, and flat
 * virtualized — reads the SAME decision.
 *
 * Why a context rather than a prop: those four row paths already drill
 * `columnCount` through `SelectionListBody` → section renderers /
 * `SelectionListVirtualizedBody` → `PlanSuccessRows` → `PlanOptionRow`.
 * `columnCount` has to travel that way because intermediate layers CONSUME it
 * (chunking, grid geometry, virtualized item construction). Presentation is
 * consumed only by the leaf row, so a second parallel drill would add four
 * pass-through props that no intermediate layer reads.
 *
 * Defaults to `'row'`, so a row rendered outside a body (unit tests, story
 * surfaces) keeps the historical flush-row tree.
 */
export const SelectionListOptionPresentationContext =
    React.createContext<SelectionListOptionPresentation>('row');

/**
 * Which sections draw tiles (`resolveSelectionListSectionLayout`), decided once by `SelectionList` and published by
 * `SelectionListBody` to the flat virtualized renderer; the mapped section renderers receive it on their render context.
 */
export const SelectionListSectionGridContext = React.createContext<SelectionListSectionGrid | undefined>(undefined);

/**
 * How a row marks itself, published beside the presentation by `SelectionListBody`:
 * - `'check'`: each current choice carries a trailing check (the picker anatomy: fill + check) —
 *   the one choice of a single-choice list, and every chosen row of a multiple-choice list;
 * - `'enter'`: a command list (⌘K) marks the row the keyboard is on with the ↵ that runs it;
 * - `'checkbox'`: every row of a multiple-choice list opens with its box, checked or not, and carries no trailing check;
 * - `'trailingCheckbox'`: the same list whose options keep their own leading mark, so the box ends the row;
 * - `null`: card presentation keeps its corner overlay, rows that draw their own state (`'none'`)
 *   and a row rendered outside a body keep their own tree.
 */
export type SelectionListRowMark = 'check' | 'enter' | 'checkbox' | 'trailingCheckbox' | null;
export const SelectionListSelectedMarkContext = React.createContext<SelectionListRowMark>(null);

/**
 * Whether a current choice also takes the selected fill, published beside the mark by `SelectionListBody`. The one
 * choice of a single-choice list is filled (picker anatomy: fill + check). A multiple-choice list marks its choices
 * with the check alone, so the fill stays the list's ONE highlight (the focused or pointed row) and two or three
 * chosen rows never read as several highlights at once. A row outside a body keeps the fill.
 */
export const SelectionListSelectedFillContext = React.createContext(true);

/**
 * Whether a menu row (⌘K, command menus) keeps a described name to one line, published beside the presentation by
 * `SelectionListBody` from one device read. On a phone a menu name wraps rather than cut the word that names it; on
 * a wider screen a row with a description truncates its name, as Search's palette draws it (KIT-PALETTE-ACCEPT 5).
 */
export const SelectionListMenuTitleOneLineContext = React.createContext(false);

/**
 * A roster of records with trailing columns (machine-pick-1204 p-cols): each section after the first, titled or not,
 * opens with one hairline, and every row and header keeps the selected check's slot so the columns stand on one
 * edge. Off by default: a command-bar list groups by type and rhythm (R13) and its trailing facts end at the edge.
 */
export const SelectionListRosterContext = React.createContext(false);
/**
 * The one untitled section that opens with the menu's group separator in a list of any presentation: a picker's own
 * operation after its choices (lab story 11, Add an agent). A menu parts every such section by itself.
 */
export const SelectionListPartedSectionContext = React.createContext<string | null>(null);
/** Whether two-line rows are parted by the list's rule (`SelectionListProps.rowRules`); off, they part by space alone. */
export const SelectionListRowRulesContext = React.createContext(true);
/** The selected check's slot: its glyph and the gap before it (`SelectionListOptionRow`'s accessory with mark). */
export const SELECTION_LIST_SELECTED_MARK_GAP_PX = 8;
