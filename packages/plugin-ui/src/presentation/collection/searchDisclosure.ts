import { createContext, useCallback, useRef, useState, type RefObject } from 'react';
import { Platform } from 'react-native';

/** A mounted, folded search has no visible funnel anchor until the disclosure opens. */
export const CollectionFoldedSearchContext = createContext<Readonly<{
  listRef: RefObject<unknown>;
  reveal?: () => void;
}> | null>(null);

/** The Collection owns search state; its toolbar reports the width-dependent presentation. */
export const CollectionToolbarSearchContext = createContext<Readonly<{
  columnFolded: boolean;
  setColumnFolded: (folded: boolean) => void;
  hostToggle: boolean;
  shown: boolean;
  label: string;
  testID?: string;
  disclosure: HappierSearchDisclosure;
}> | null>(null);

/** What closing the field hands focus back to: the magnifier that opened it. */
export type HappierSearchDisclosureToggle = Readonly<{ focus?: () => void }>;

export type HappierSearchDisclosure = Readonly<{
  open: boolean;
  /** The field was opened by a press and is still empty: it takes focus. A restored query never steals it. */
  focusOnOpen: boolean;
  toggle: () => void;
  /** A folded search action needs a visible anchor and owns its own focus. */
  reveal: () => void;
  close: () => void;
  /** Escape in the field closes it, as the magnifier does. */
  onKeyPress: (
    event: Readonly<{ nativeEvent?: Readonly<{ key?: string }> }>,
  ) => void;
  toggleRef: (instance: HappierSearchDisclosureToggle | null) => void;
  /**
   * The field lost focus. An empty field folds away and gives the title its place back (owner 2026-12-10), unless
   * focus moved to a control inside `container` (the field's own filter or close). Web only: a native blur is the
   * keyboard going away, not the person leaving the search.
   */
  onBlur: (event: unknown, container: unknown) => void;
}>;

/**
 * Whether a field's blur left the header that holds it: focus went to nothing, or to an element outside `container`.
 * Only the web reports where focus went; elsewhere the blur never counts as leaving.
 */
export function happierSearchBlurLeftContainer(event: unknown, container: unknown): boolean {
  if (Platform.OS !== 'web') return false;
  const next = (event as { nativeEvent?: { relatedTarget?: unknown }; relatedTarget?: unknown } | null | undefined);
  const target = next?.nativeEvent?.relatedTarget ?? next?.relatedTarget ?? null;
  if (target == null) return true;
  const holder = container as { contains?: (node: unknown) => boolean } | null | undefined;
  return holder?.contains?.(target) !== true;
}

/**
 * A search behind a magnifier, the one rule for every main screen's head (core's `MainScreenHeader`, a phone
 * collection page's large title, a collapsible collection list): closed until pressed; a query keeps it open. The
 * magnifier again, the field's close or Escape clears the query (`clear`), folds the field away and hands focus back
 * to the magnifier. Without `clear` (a caller that never collapses) the query is left as it is.
 */
export function useHappierSearchDisclosure(
  value: string,
  clear: (() => void) | undefined,
): HappierSearchDisclosure {
  const [opened, setOpened] = useState<'search' | 'action' | null>(null);
  const open = opened !== null || value.length > 0;
  const toggleInstance = useRef<HappierSearchDisclosureToggle | null>(null);
  // A field standing in the title row replaces its magnifier while open: focus goes back once the magnifier returns.
  const focusOnReturn = useRef(false);
  const toggleRef = useCallback(
    (instance: HappierSearchDisclosureToggle | null) => {
      toggleInstance.current = instance;
      if (instance === null || !focusOnReturn.current) return;
      focusOnReturn.current = false;
      instance.focus?.();
    },
    [],
  );
  const close = useCallback(() => {
    clear?.();
    setOpened(null);
    // The field that held focus is gone: hand focus back to the control that opened it.
    if (toggleInstance.current) toggleInstance.current.focus?.();
    else focusOnReturn.current = true;
  }, [clear]);
  const toggle = useCallback(() => {
    if (open) close();
    else setOpened('search');
  }, [close, open]);
  const reveal = useCallback(() => setOpened('action'), []);
  const onKeyPress = useCallback(
    (event: Readonly<{ nativeEvent?: Readonly<{ key?: string }> }>) => {
      if (event.nativeEvent?.key === 'Escape') close();
    },
    [close],
  );
  const onBlur = useCallback((event: unknown, container: unknown) => {
    if (value.length === 0 && happierSearchBlurLeftContainer(event, container)) setOpened(null);
  }, [value]);
  return {
    open,
    focusOnOpen: opened === 'search' && value.length === 0,
    toggle,
    reveal,
    close,
    onKeyPress,
    toggleRef,
    onBlur,
  };
}
