import * as React from 'react';

import { applyProcessOrder, mergeStableProcessOrder, type ProcessesItem } from './processesPresentation';

/** A live sample never reorders rows under the pointer: the order holds until it has rested this long. */
const ORDER_HOLD_AFTER_POINTER_MS = 5_000;

/**
 * Order recomputes when the sort changes, when the list opens, or after the pointer has rested
 * {@link ORDER_HOLD_AFTER_POINTER_MS}; until then rows keep their place and new ones join the end of their level.
 */
export function useStableProcessOrder(fresh: readonly ProcessesItem[], signature: string) {
  const [held, setHeld] = React.useState<readonly string[] | null>(null);
  const freshKeys = React.useMemo(() => fresh.map((item) => item.key), [fresh]);
  const latestKeys = React.useRef(freshKeys);
  latestKeys.current = freshKeys;
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => {
    setHeld(null);
  }, [signature]);
  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const onPointerMove = React.useCallback(() => {
    setHeld((current) => current ?? latestKeys.current);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setHeld(null), ORDER_HOLD_AFTER_POINTER_MS);
  }, []);
  const items = React.useMemo(
    () => applyProcessOrder(fresh, held ? mergeStableProcessOrder(held, freshKeys) : null),
    [fresh, freshKeys, held],
  );
  return { items, onPointerMove };
}
