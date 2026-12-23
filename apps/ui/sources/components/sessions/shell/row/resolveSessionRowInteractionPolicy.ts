export type SessionRowInteractionPolicyParams = Readonly<{
    platformOs: string;
    /** The primary pointer is a finger (native, or a phone/tablet browser): rows recompose as on a phone. */
    touchPrimaryPointer: boolean;
    isActiveSession: boolean;
    canStopSession: boolean;
    canArchiveSession: boolean;
    hasLeadingActions?: boolean;
    contextMenuItemCount: number;
    contextMenuOpen: boolean;
    contextMenuWasOpen: boolean;
    /** The row can be carried at all (its list's organization and order rules allow moving it). */
    dragEnabled: boolean;
    /** The phone list is in its intentional Organize mode (K1). */
    organizeMode: boolean;
}>;

/**
 * How one Session row arbitrates its inputs (DnD lab E1 / K1):
 *
 * - Desktop: the whole row is the one drag source; a press still opens it, secondary controls keep
 *   their own presses, and no separate handle exists.
 * - Phone: scrolling, swipes, taps and the long-press menu keep their meaning. A row drags only
 *   through its grip, and grips exist only in Organize mode, where swipe and the long-press menu
 *   step aside so the grip and the list's Done own the gesture space.
 */
export type SessionRowInteractionPolicy = Readonly<{
    swipeEnabled: boolean;
    wholeRowDrag: boolean;
    showDragGrip: boolean;
    enableLongPressContextMenu: boolean;
    suppressNextPressOnNativeContextMenuOpen: boolean;
}>;

// The five result flags fit in one mask, so equivalent policy inputs share one object.
const policyByMask: SessionRowInteractionPolicy[] = [];

export function resolveSessionRowInteractionPolicy(
    params: SessionRowInteractionPolicyParams,
): SessionRowInteractionPolicy {
    const {
        platformOs,
        touchPrimaryPointer,
        canArchiveSession,
        hasLeadingActions,
        contextMenuItemCount,
        contextMenuOpen,
        contextMenuWasOpen,
        dragEnabled,
        organizeMode,
    } = params;

    const isWeb = platformOs === 'web';
    const phoneOrganizing = touchPrimaryPointer && organizeMode;
    const hasContextMenu = contextMenuItemCount > 0;
    const swipeEnabled = !isWeb && !phoneOrganizing && (canArchiveSession || hasLeadingActions === true);
    const wholeRowDrag = !touchPrimaryPointer && dragEnabled;
    const showDragGrip = phoneOrganizing && dragEnabled;
    const enableLongPressContextMenu = touchPrimaryPointer && !phoneOrganizing && hasContextMenu;
    const suppressNextPressOnNativeContextMenuOpen = hasContextMenu && contextMenuOpen && !contextMenuWasOpen;
    const mask = Number(swipeEnabled)
        | (Number(wholeRowDrag) << 1)
        | (Number(showDragGrip) << 2)
        | (Number(enableLongPressContextMenu) << 3)
        | (Number(suppressNextPressOnNativeContextMenuOpen) << 4);

    return policyByMask[mask] ??= {
        swipeEnabled,
        wholeRowDrag,
        showDragGrip,
        enableLongPressContextMenu,
        suppressNextPressOnNativeContextMenuOpen,
    };
}
