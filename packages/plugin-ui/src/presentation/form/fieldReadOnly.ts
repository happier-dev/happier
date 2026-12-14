import { createContext, useContext } from 'react';

/**
 * A field whose value can be read but not changed right now (a saved draft's Setup while its ask is open, R4-2).
 * `HappierField readOnly` provides it to the control it holds. Read-only is not disabled: the label and value stay at
 * full ink, the control shows no caret and takes no press, focus or edit, and it is announced as read-only. Every
 * control drawn in a field reads this one fact, so a read-only field draws one way whatever control it holds.
 */
export const HappierFieldReadOnlyContext = createContext(false);

export function useHappierFieldReadOnly(): boolean {
  return useContext(HappierFieldReadOnlyContext);
}
