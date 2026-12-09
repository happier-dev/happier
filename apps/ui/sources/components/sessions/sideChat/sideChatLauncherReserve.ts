import * as React from 'react';

/**
 * The room the Side Chat launcher takes at the page column's top trailing corner, its own square and the gap before
 * it, on a phone, else 0 (a desktop window's launcher stands in its title bar row, above every page header). A header
 * that stands in that corner (the route header, a phone's navigation band) ends its trailing actions before it.
 * `SideChatHost` owns the launcher and provides this.
 */
export const SideChatLauncherReserveContext = React.createContext(0);

export function useSideChatLauncherReservePx(): number {
    return React.useContext(SideChatLauncherReserveContext);
}

/** True while an expanded docked Side Chat column occupies the trailing side beside the page. */
export const SideChatDockedContext = React.createContext(false);

export function useSideChatDocked(): boolean {
    return React.useContext(SideChatDockedContext);
}
