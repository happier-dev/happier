import * as React from 'react';

/**
 * The desktop Sessions column's bottom-right slot, where the column's selection bar docks. The column header holds
 * New (owner 2026-12-10), so nothing else floats there. Outside a column that provides the slot, the bar gets `null`.
 */
/** How far the selection bar floats in from the column's foot. */
export const SIDEBAR_SELECTION_BAR_INSET_PX = 12;

const SlotBottomContext = React.createContext<number | null>(null);

/** `bottomPx`: where the slot's bottom edge sits, measured up from the bottom of the column's list. */
export function SidebarNewSessionSlotProvider(
  props: Readonly<{ bottomPx: number; children: React.ReactNode }>,
): React.ReactElement {
  return <SlotBottomContext.Provider value={props.bottomPx}>{props.children}</SlotBottomContext.Provider>;
}

/** The slot's bottom offset (see the provider) for the column's selection bar, or `null` where no column provides it. */
export function useSidebarNewSessionSlotBottom(): number | null {
  return React.useContext(SlotBottomContext);
}
