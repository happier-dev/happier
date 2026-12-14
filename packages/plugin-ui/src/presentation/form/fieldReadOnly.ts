import { createContext, useContext } from 'react';

/**
 * A field whose value can be read but not changed right now (a saved draft's Setup while its ask is open, R4-2).
 * `HappierField readOnly` provides it to the control it holds. Read-only is not disabled: the label and value stay at
 * full ink, the control shows no caret and takes no press, focus or edit, and it is announced as read-only. Every
 * control drawn in a field reads this one fact, so a read-only field draws one way whatever control it holds.
 */
export const HappierFieldReadOnlyContext = createContext(false);

/**
 * React Native Web gives every Pressable that is not `disabled` the pointer. A read-only control stays enabled so it is
 * not announced disabled, so it takes the pointer back with this style over the press it refuses.
 */
export const HAPPIER_READ_ONLY_WEB_CURSOR_STYLE = Object.freeze({ cursor: 'auto' as const });

export function useHappierFieldReadOnly(): boolean {
  return useContext(HappierFieldReadOnlyContext);
}
