import * as React from 'react';
import { Platform } from 'react-native';

/** The selected text when the whole selection lies inside `element`; empty otherwise (or off the web DOM). */
export function readContainedTextSelection(element: unknown): string {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return '';
  if (!(typeof Node !== 'undefined' && element instanceof Node)) return '';
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0)
    return '';
  const range = selection.getRangeAt(0);
  if (!element.contains(range.commonAncestorContainer)) return '';
  return selection.toString().trim();
}

/**
 * Text a person selected inside one surface (the side question's answer), on the web. `hasSelection` flips a
 * label; `read` takes the live selection at the moment of the press (call it on press-in: a pointer press on a
 * non-text control collapses the selection as its default action, after the handler). One `selectionchange`
 * listener while enabled, none otherwise; the published value changes only when "has a selection" flips.
 */
export function useContainedTextSelection(
  containerRef: React.RefObject<unknown>,
  enabled: boolean,
): Readonly<{ hasSelection: boolean; read: () => string }> {
  const [hasSelection, setHasSelection] = React.useState(false);
  React.useEffect(() => {
    if (!enabled || Platform.OS !== 'web' || typeof document === 'undefined') {
      setHasSelection(false);
      return;
    }
    const update = () =>
      setHasSelection(readContainedTextSelection(containerRef.current) !== '');
    update();
    document.addEventListener('selectionchange', update);
    return () => document.removeEventListener('selectionchange', update);
  }, [containerRef, enabled]);
  const read = React.useCallback(
    () => readContainedTextSelection(containerRef.current),
    [containerRef],
  );
  return { hasSelection, read };
}
