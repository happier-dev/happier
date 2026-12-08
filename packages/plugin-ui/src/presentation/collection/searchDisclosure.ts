import { createContext, useCallback, useRef, useState, type RefObject } from 'react';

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
}>;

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
  const toggleRef = useCallback(
    (instance: HappierSearchDisclosureToggle | null) => {
      toggleInstance.current = instance;
    },
    [],
  );
  const close = useCallback(() => {
    clear?.();
    setOpened(null);
    // The field that held focus is gone: hand focus back to the control that opened it.
    toggleInstance.current?.focus?.();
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
  return {
    open,
    focusOnOpen: opened === 'search' && value.length === 0,
    toggle,
    reveal,
    close,
    onKeyPress,
    toggleRef,
  };
}
