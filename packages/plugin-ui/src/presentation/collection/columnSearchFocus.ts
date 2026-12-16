import { useLayoutEffect, useRef, type RefObject } from 'react';

/** What a column's search keeps between the fields that stand for it. */
export type HappierColumnSearchFocus = {
  /** The search stands open: a field that leaves then is being replaced, not closed. */
  open: boolean;
  /** Where the caret stood in a focused field its list took away, until the next field takes it. */
  left: Readonly<{ start: number | null; end: number | null }> | null;
};

/** @internal The column's side: one record for as long as the column stands. */
export function useHappierColumnSearchFocus(open: boolean): RefObject<HappierColumnSearchFocus> {
  const focus = useRef<HappierColumnSearchFocus>({ open, left: null });
  useLayoutEffect(() => {
    focus.current.open = open;
    if (!open) focus.current.left = null;
  }, [open]);
  return focus;
}

/**
 * @internal One field's side (web). A column's search stands in its head, and the list that scrolls the rows draws that
 * head (`columnScrollHead`). Typing can swap that list (Settings' pages for its results, results for "no matches"), so
 * the field being typed in goes and another takes its place. The one that goes while focused leaves its caret; the next
 * one takes focus there, unless the person has put focus somewhere else. A field that is closed, or only hidden with
 * its column, leaves nothing.
 *
 * Layout effects: a field's cleanup runs while its input is still in the page and focused, and the next field's effect
 * runs after it, in the same commit or a later one (a virtualizer that mounts the head once it has measured).
 */
export function useHappierColumnSearchFieldFocus(
  focus: RefObject<HappierColumnSearchFocus>,
  enabled: boolean,
): RefObject<unknown> {
  const inputRef = useRef<unknown>(null);
  useLayoutEffect(() => {
    const input = inputRef.current as HTMLInputElement | null;
    if (!enabled || input === null) return;
    const { left } = focus.current;
    focus.current.left = null;
    const held = document.activeElement;
    if (left !== null && (held === null || held === document.body)) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(left.start, left.end);
    }
    return () => {
      if (document.activeElement !== input) return;
      const leaving = { start: input.selectionStart, end: input.selectionEnd };
      focus.current.left = leaving;
      // Once this commit is done: hidden with its column the input is still there, and a closed search has no next field.
      // `open` is read here too: a virtualizer redraws its head a commit after the column, so after the column's own clear.
      queueMicrotask(() => {
        if (focus.current.left === leaving && (input.isConnected || !focus.current.open)) focus.current.left = null;
      });
    };
  }, [enabled, focus]);
  return inputRef;
}
