import { useMemo, useRef } from 'react';
import type { HappierFocusable } from '../portableTypes.js';

/** Physical focus belongs to the collection, including a row its virtualizer has not mounted yet. */
export type HappierCollectionRowFocus = Readonly<{
  request: (key: string, reveal?: () => void) => void;
  register: (key: string, target: HappierFocusable | null) => void;
  abandon: () => void;
  requestedKey: () => string | null;
  targetForKey: (key: string) => HappierFocusable | undefined;
}>;

/**
 * One request survives until its row registers, a newer request supersedes it, or its collection abandons it.
 * Revealing may mount synchronously or later; neither needs a timer or a second focus cursor.
 */
export function useHappierCollectionRowFocus(): HappierCollectionRowFocus {
  const requested = useRef<string | null>(null);
  const targets = useRef(new Map<string, HappierFocusable>());
  return useMemo(() => {
    const consume = (key: string, target: HappierFocusable) => {
      if (requested.current !== key) return;
      requested.current = null;
      target.focus?.();
    };
    return {
      request: (key: string, reveal?: () => void) => {
        requested.current = key;
        reveal?.();
        const target = targets.current.get(key);
        if (target) consume(key, target);
      },
      register: (key: string, target: HappierFocusable | null) => {
        if (target === null) targets.current.delete(key);
        else { targets.current.set(key, target); consume(key, target); }
      },
      abandon: () => { requested.current = null; },
      requestedKey: () => requested.current,
      targetForKey: (key: string) => targets.current.get(key),
    };
  }, []);
}
