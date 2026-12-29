import * as React from 'react';

import { applyProcessOrder, mergeStableProcessOrder, type ProcessesItem } from './processesPresentation';

/** A live sample never reorders rows under the pointer: the order holds until it has rested this long. */
const ORDER_HOLD_AFTER_POINTER_MS = 5_000;

/**
 * Order recomputes when the sort changes, when the list opens, or after the pointer has rested
 * {@link ORDER_HOLD_AFTER_POINTER_MS}; until then rows keep their place and new ones join the end of their level.
 */
export function useStableProcessOrder(fresh: readonly ProcessesItem[], signature: string) {
  const [held, setHeld] = React.useState(false);
  const freshKeys = React.useMemo(() => fresh.map((item) => item.key), [fresh]);
  const displayedKeys = React.useRef<readonly string[]>(freshKeys);
  const order = React.useMemo(
    () => held ? mergeStableProcessOrder(displayedKeys.current, freshKeys) : null,
    [freshKeys, held],
  );
  React.useLayoutEffect(() => {
    displayedKeys.current = order ?? freshKeys;
  }, [freshKeys, order]);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => {
    setHeld(false);
  }, [signature]);
  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const onPointerMove = React.useCallback(() => {
    setHeld(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setHeld(false), ORDER_HOLD_AFTER_POINTER_MS);
  }, []);
  const items = React.useMemo(() => applyProcessOrder(fresh, order), [fresh, order]);
  return { items, onPointerMove };
}
