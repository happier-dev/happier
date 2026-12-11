import * as React from 'react';

/**
 * The side a rail control's popovers and tooltips open toward. On the rail they open beside it (`right`); in the
 * navigation column's foot (`sidebarBottom`, and the account controls of `sidebarTop`) they open above it; from the
 * rows at the column's top they open below. One value per placement, read by every rail control.
 */
export type AppRailPopoverSide = 'right' | 'top' | 'bottom';

export const AppRailPopoverSideContext =
  React.createContext<AppRailPopoverSide>('right');

export function useAppRailPopoverSide(): AppRailPopoverSide {
  return React.useContext(AppRailPopoverSideContext);
}

/** The footer popover owner (`SidebarFooterPopoverButton`) opens beside or above its trigger. */
export function resolveAppRailFooterPopoverPlacement(
  side: AppRailPopoverSide,
): 'right' | 'top' {
  return side === 'right' ? 'right' : 'top';
}
