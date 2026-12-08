import { useCallback, useRef } from 'react';
import type { HappierFocusable } from '../portableTypes.js';

/** Keeps a focused control's native replacement focused when RNW changes its element for a new role. */
export function useHappierFocusableRef<T extends HappierFocusable>(onTarget: (target: T | null) => void, disabled = false): (target: T | null) => void {
  const current = useRef<T | null>(null);
  const restoreFocus = useRef(false);
  return useCallback((target: T | null) => {
    if (target === null) {
      const outgoing = current.current;
      restoreFocus.current = typeof HTMLElement !== 'undefined' && outgoing instanceof HTMLElement
        && outgoing.ownerDocument.activeElement === outgoing;
    }
    current.current = target;
    onTarget(target);
    if (target !== null && restoreFocus.current) {
      restoreFocus.current = false;
      if (!disabled) target.focus();
    }
  }, [disabled, onTarget]);
}
