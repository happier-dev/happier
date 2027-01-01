import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { resolveHappierMinimumInteractiveTargetSize } from '@happier-dev/plugin-ui/environment';
import { HAPPIER_ICON_BUTTON_SIZE, HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { useDestinationFocus } from '@/components/appShell/workspace/destinationInstanceContext';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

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
 * strip's own flow. Empty and without width outside a Side Chat host, and while the shell keeps the strip mounted but
 * hidden (a window narrowed to a phone's width).
 */
export function SideChatTitleStripLauncherSlot(): React.ReactNode {
    const attach = React.useContext(SideChatLauncherSlotContext);
    const presented = useLayoutPresentationActive();
    return attach && presented ? React.createElement(View, { ref: attach, testID: 'side-chat-launcher-slot', style: SLOT_STYLE }) : null;
}

/**
 * On a phone, where a page draws its own title row (no bar above it), the launcher stands in that row's trailing
 * controls and scrolls away with the title rather than floating over the page (R4-11). `SideChatHost` provides it; a
 * title row claims it while its screen is focused, and the latest claim holds it. With no claim it floats as before.
 */
export type SideChatInFlowLauncher = Readonly<{
    /** Claims the launcher for this title row; returns the release. */
    claim: (claimant: object) => () => void;
    /** The title row holding it now, or null while it floats. */
    claimant: object | null;
    launcher: React.ReactNode;
}>;

export const SideChatInFlowLauncherContext = React.createContext<SideChatInFlowLauncher | null>(null);

/**
 * `SideChatHost`'s record of the title rows that claimed its launcher: the latest claim holds it while `enabled` (a
 * phone with a Side Chat); otherwise no row does and the launcher stays where the host puts it.
 */
export function useSideChatTitleRowClaims(enabled: boolean): Readonly<{ claim: (claimant: object) => () => void; claimant: object | null }> {
    const [claims, setClaims] = React.useState<readonly object[]>([]);
    const claim = React.useCallback((claimant: object) => {
        setClaims(current => [...current, claimant]);
        return () => setClaims(current => current.filter(entry => entry !== claimant));
    }, []);
    return { claim, claimant: enabled ? claims[claims.length - 1] ?? null : null };
}

/** While `away`, a page that is one tool from edge to edge (changing a live page) shows no launcher over its own bar. */
export function useSideChatLauncherAway(away: boolean): void {
    const claim = React.useContext(SideChatInFlowLauncherContext)?.claim;
    React.useLayoutEffect(() => (claim && away ? claim({}) : undefined), [away, claim]);
}

/**
 * The free space between a phone title row's last control (the touch header control's square) and the launcher's
 * square that lets each reach a whole touch target without taking the other's (Settings search measured 40 px wide,
 * its trailing side under the launcher's target, VOICE-VISUAL 12-19). The row's own gap counts toward it.
 */
function titleRowLauncherGapPx(): number {
    const target = resolveHappierMinimumInteractiveTargetSize(Platform.OS);
    return (target - HAPPIER_PAGE_METRICS.controlHeightPx) / 2 + (target - HAPPIER_ICON_BUTTON_SIZE) / 2;
}

/**
 * A self-titled page header's last trailing control: the launcher itself, a gap after the controls before it, while
 * this row holds it; nothing while another row of the focused page holds it; otherwise the room the floating launcher takes (`spacerWidthPx`).
 */
export function SideChatTitleRowLauncherSlot(props: Readonly<{ testID?: string; spacerWidthPx: number }>): React.ReactNode {
    const inFlow = React.useContext(SideChatInFlowLauncherContext);
    const focused = useDestinationFocus();
    const { theme } = useUnistyles();
    const [claimant] = React.useState(() => ({}));
    const claim = inFlow?.claim;
    React.useLayoutEffect(() => (claim && focused ? claim(claimant) : undefined), [claim, claimant, focused]);
    const holds = inFlow !== null && inFlow.claimant === claimant;
    // Another row on the same page holds it (Home's nav row above its own header): this one keeps no room for it. A row
    // on an unfocused screen keeps its room, so its controls don't move when the screen comes back to the front.
    if (focused && inFlow !== null && inFlow.claimant !== null && !holds) return null;
    return React.createElement(View, {
        testID: props.testID,
        style: holds
            ? { flexDirection: 'row', alignItems: 'center', marginLeft: Math.max(theme.space.s2, titleRowLauncherGapPx() - theme.space.s8) }
            : { width: props.spacerWidthPx },
    }, holds ? inFlow.launcher : null);
}
