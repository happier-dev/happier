import * as React from 'react';

/**
 * The text scale an icon grows by: an icon beside a label grows with that label's text, while a standalone control's
 * icon keeps its size (UI SYSTEM ORCH ruling 2026-12-22 14:04). 1 outside a label slot, so nothing changes at 1x.
 */
const IconLabelScaleContext = React.createContext(1);

/** A label slot that already reads the text scale provides it here for the icons it holds. */
export const IconLabelScaleProvider = IconLabelScaleContext.Provider;

export function useIconLabelScale(): number {
    return React.useContext(IconLabelScaleContext);
}
