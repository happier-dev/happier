import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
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
  /** Show the search field without toggling an already visible field closed. */
  show: () => void;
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
 *
 * `held`: the field also stands open while its own menu is. A menu closing over a field nothing else keeps open folds
 * the funnel that focus returned to along with it, so the magnifier takes that focus.
 */
export function useHappierSearchDisclosure(
  value: string,
  clear: (() => void) | undefined,
  held = false,
): HappierSearchDisclosure {
  const [opened, setOpened] = useState<'search' | 'action' | null>(null);
  const open = opened !== null || value.length > 0;
  const toggleInstance = useRef<HappierSearchDisclosureToggle | null>(null);
  // A field standing in the title row replaces its magnifier while open: focus goes back once the magnifier returns,
  // which a list drawing its head among its rows does a commit later.
  const focusOnReturn = useRef<'closed' | 'released' | null>(null);
  const toggleRef = useCallback(
    (instance: HappierSearchDisclosureToggle | null) => {
      toggleInstance.current = instance;
      const returning = focusOnReturn.current;
      if (instance === null || returning === null) return;
      focusOnReturn.current = null;
      // A menu that closed may have left focus in what it opened, or where the person pressed: it stays there.
      if (returning === 'released' && Platform.OS === 'web'
        && document.activeElement !== null && document.activeElement !== document.body) return;
      // The magnifier takes focus once the commit that mounted it is over: focus moved inside that commit never reaches
      // the control as a focus event, so its keyboard ring never drew (J28, Visual Check p311).
      queueMicrotask(() => { if (toggleInstance.current === instance) instance.focus?.(); });
    },
    [],
  );
  const close = useCallback(() => {
    clear?.();
    setOpened(null);
    // The field that held focus is gone: hand focus back to the control that opened it.
    if (toggleInstance.current) toggleInstance.current.focus?.();
    else focusOnReturn.current = 'closed';
  }, [clear]);
  const wasHeld = useRef(held);
  useLayoutEffect(() => {
    const released = wasHeld.current && !held;
    wasHeld.current = held;
    if (held || open) {
      if (focusOnReturn.current === 'released') focusOnReturn.current = null;
      return;
    }
    if (!released) return;
    focusOnReturn.current ??= 'released';
    if (toggleInstance.current !== null) toggleRef(toggleInstance.current);
  }, [held, open, toggleRef]);
  const show = useCallback(() => setOpened('search'), []);
  const toggle = useCallback(() => {
    if (open) close();
    else show();
  }, [close, open, show]);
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
  const focusOnOpen = opened === 'search' && value.length === 0;
  return useMemo(() => ({
    open,
    focusOnOpen,
    toggle,
    show,
    reveal,
    close,
    onKeyPress,
    toggleRef,
    onBlur,
  }), [close, focusOnOpen, onBlur, onKeyPress, open, reveal, show, toggle, toggleRef]);
}
