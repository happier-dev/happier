import * as React from 'react';
import { View } from 'react-native';

/**
 * The room the Side Chat launcher takes at the page column's top trailing corner, its own square and the gap before
 * it, on a phone, else 0 (a desktop window's launcher stands in its title strip, see
 * `SideChatTitleStripLauncherSlot`). A header that stands in that corner (the route header, a phone's navigation band)
 * ends its trailing actions before it. `SideChatHost` owns the launcher and provides this.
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

/** `SideChatHost` hands the title strip its one attach point for the desktop launcher. */
export const SideChatLauncherSlotContext = React.createContext<((node: unknown) => void) | null>(null);

const SLOT_STYLE = { flexDirection: 'row', alignItems: 'center' } as const;

/**
 * In the desktop title strip's trailing controls, before Voice: where `SideChatHost` stands its launcher in the
 * strip's own flow. Empty and without width outside a Side Chat host.
 */
export function SideChatTitleStripLauncherSlot(): React.ReactNode {
    const attach = React.useContext(SideChatLauncherSlotContext);
    return attach ? React.createElement(View, { ref: attach, testID: 'side-chat-launcher-slot', style: SLOT_STYLE }) : null;
}
