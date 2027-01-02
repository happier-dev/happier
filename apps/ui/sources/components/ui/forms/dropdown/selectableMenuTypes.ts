import type * as React from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';

/** Stable matching/identity metadata; presentation is materialized only for a demanded row. */
export type MenuItemSource<Item> = Readonly<{
    items: readonly Item[];
    indexById: ReadonlyMap<string, number>;
    getItem(index: number): Item | undefined;
}>;

export type SelectableMenuItemSource = MenuItemSource<SelectableMenuItem>;

export type SelectableMenuItem = Readonly<{
    id: string;
    /** Optional stable DOM/test identifier for the rendered row. */
    testID?: string;
    /**
     * Stable text used for filtering and accessibility. Prefer a plain string here.
     * For custom visual presentation (e.g. inline chips), use `titleNode`.
     */
    title: string;
    subtitle?: string;
    /** Matched after the title and the description, never drawn: an identifier the person may type (an Action's id). */
    searchText?: string;
    accessibilityLabel?: string;
    /** Optional custom presentation for title/subtitle (web/native Text-compatible). */
    titleNode?: React.ReactNode;
    subtitleNode?: React.ReactNode;
    /** A short fact after a one-line subtitle (SelectableRow only): a long subtitle is cut, this stays whole. */
    subtitleTrailing?: string;
    /** Optional per-row presentation overrides (SelectableRow only). */
    rowContainerStyle?: StyleProp<ViewStyle>;
    rowTitleStyle?: StyleProp<TextStyle>;
    /** The row title's line clamp; a field's choices read as the field's value, on one line (R4 N3). */
    rowTitleLines?: number;
    /** The row description's line clamp (a one-line preview of what a choice produces). */
    rowSubtitleLines?: number;
    rowSubtitleStyle?: StyleProp<TextStyle>;
    leftGap?: number;
    /** Used for grouping headers (optional). */
    category?: string;
    /** A way out to a fuller search (a whole-list picker): listed after the matches while a query narrows the rest. */
    keepWhileSearching?: true;
    /** Optional left/right visuals (icon, shortcut chip, checkmark, etc). */
    left?: React.ReactNode;
    right?: React.ReactNode;
    rightElementOutsidePressable?: boolean;
    hasSubmenu?: boolean;
    /** Tree nesting in levels: the row's content steps in by the shared tree step while its fill keeps the full row. */
    treeDepth?: number;
    disabled?: boolean;
    disabledReason?: string | undefined;
    /** Current choice state, independent of keyboard highlight. */
    checked?: boolean;
    /**
     * One of several independent on/off choices (a menu's filters): a box that checks, announced as a checkbox,
     * so siblings that are on together never read as one radio choice.
     */
    multiSelect?: boolean;
    /** Renders the option as a round colour choice; consecutive swatches of one group share a row. */
    swatch?: SelectableMenuSwatch;
    /** Renders the row as its title and one segmented control of 2–4 short choices (`SelectableMenuSegments`). */
    segments?: SelectableMenuSegments;
}>;

/**
 * 2–4 short choices of one setting in a menu (Lines 1 · 2 · 3): one row, its title naming the setting, then a segmented
 * control announced as a radio group. Choosing a segment reports the segment's `id` as the selection and keeps the menu open.
 */
export type SelectableMenuSegments = Readonly<{
    options: ReadonlyArray<Readonly<{ id: string; label: string }>>;
    /** `null`: nothing chosen yet. */
    selectedId: string | null;
}>;

export type SelectableMenuSwatch = Readonly<{
    /** Resolved paint for the swatch. */
    color: string;
    /** Shown but not owned (a project colour a session inherits): a quieter ring; the item stays unchecked. */
    inherited?: boolean;
    /** Consecutive swatches with the same group render together and move sideways from the keyboard. */
    group?: string;
}>;

export type SelectableMenuCategory = Readonly<{
    id: string;
    title: string;
    items: ReadonlyArray<SelectableMenuItem>;
}>;

/** Keyed by category title: the section's identity mark (agent, provider) and one quiet line under its rows. */
export type SelectableMenuCategoryDecorations = Readonly<Record<string, Readonly<{
    icon?: React.ReactNode;
    /** A fact about the group at the end of its heading, such as its count. */
    titleMeta?: string;
    note?: string;
}>>>;

/** The id a web listbox option carries, for the search field that points at it. */
export function selectableMenuOptionId(listId: string, index: number): string {
    return `${listId}-option-${index}`;
}
