import type * as React from 'react';

/**
 * A caret rectangle in window-relative (native) / viewport-relative (web) coordinates.
 * Used by Popover rect-anchor mode to position menus at the cursor.
 */
export type CaretRect = Readonly<{
    left: number;
    top: number;
    height: number;
}>;

/**
 * Narrow caret geometry handle that MultiTextInput exposes.
 * The caret-rect hook consumes this interface — never reaches into platform internals.
 */
export type TextInputCaretRectHandle = Readonly<{
    getCaretRect?: () => CaretRect | null;
    /** Editor scroll, selection and layout changes invalidate the current measurement. */
    subscribeCaretRect?: (listener: () => void) => () => void;
}>;

/**
 * Input for useTextInputCaretRect.
 */
export type UseTextInputCaretRectInput = Readonly<{
    /** Ref to the caret geometry handle exposed by MultiTextInput. */
    inputRef: React.RefObject<TextInputCaretRectHandle | null>;
    /** Current selection in composer-text offsets; also refreshes geometry after a selection render. */
    selection?: { start: number; end: number };
    /** When false, the hook returns null and releases native/web tracking. */
    enabled?: boolean;
}>;
