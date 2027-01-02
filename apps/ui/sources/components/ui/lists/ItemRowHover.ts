import React from 'react';

/**
 * Whether the pointer is over the row that holds this accessory. An accessory that is quiet until
 * the row is engaged (a per-row menu) reads it here instead of tracking the row itself. `null`: no
 * row holds it, so nobody will ever report a pointer to it.
 */
const ItemRowHoverContext = React.createContext<boolean | null>(null);

export const ItemRowHoverProvider = ItemRowHoverContext.Provider;

export function useItemRowHovered(): boolean {
    return useItemRowHoverSignal() ?? false;
}

export function useItemRowHoverSignal(): boolean | null {
    return React.useContext(ItemRowHoverContext);
}
