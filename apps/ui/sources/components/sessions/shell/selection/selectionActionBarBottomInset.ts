// Gap (px) the selection action bar floats above a measured bottom chrome (the floating tab bar) or the column's foot.
const ACTION_BAR_BOTTOM_GAP = 12;

/**
 * Resolves the Sessions column selection bar's absolute bottom offset (px) outside a phone (a phone's bar is the
 * page's pinned bar and takes the tab bar's slot).
 *
 * - in the desktop column: dock in the column's bottom-right slot (`useSidebarNewSessionSlotBottom`).
 * - with a measured bottom chrome: float a gap above its whole height, so the bar never sits under it.
 * - otherwise: a gap above the column's foot.
 */
export function resolveSelectionActionBarBottomInset(params: Readonly<{
    bottomChromeHeight: number;
    newSessionSlotBottom: number | null;
}>): number {
    if (params.newSessionSlotBottom !== null) return params.newSessionSlotBottom;
    return params.bottomChromeHeight > 0
        ? params.bottomChromeHeight + ACTION_BAR_BOTTOM_GAP
        : ACTION_BAR_BOTTOM_GAP;
}
