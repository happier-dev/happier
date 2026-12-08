import * as React from 'react';

import { APP_RAIL_ITEM_SIZE_PX } from '@/components/navigation/shell/appRail/appRailMetrics';
import { APP_SHELL_SHEET_INSET_PX } from '@/components/navigation/shell/appShellMaterialPlane';

// The rail has the app rail's controls with 4px of breathing room on either side, on every platform. A finger
// reaches each control through the shared hit area (that breathing room is its reach), so a native
// tablet's rail is no wider than the desktop's.
export const PANE_ACTION_RAIL_WIDTH = APP_RAIL_ITEM_SIZE_PX + 2 * 4;

/**
 * On the web canvas the right rail stands before the window's inset strip, and the two read as one column from the
 * page sheet's edge to the window's edge. The rail's items and the title strip's last control above them centre on
 * that column's axis, this far from the window's trailing edge (owner, 2026-12-01).
 */
export const PANE_ACTION_RAIL_CANVAS_AXIS_FROM_END_PX = (PANE_ACTION_RAIL_WIDTH + APP_SHELL_SHEET_INSET_PX) / 2;

export const PaneActionRailContext = React.createContext<Readonly<{
    visible: boolean;
    contentWidthPx: number;
    mirrored?: boolean;
    /** The rail stands on the shell's canvas beside the page sheet (every right-panel placement on the web shell, R11-1). */
    onCanvas?: boolean;
    /** The rail has nothing standing on it: where a home for its More exists, its host gives its column back to the page. */
    onVacantChange?: (vacant: boolean) => void;
    /** The focused page's home for a vacant rail's More; absent, the rail keeps its column and its More. */
    vacantMoreHost?: HTMLElement | null;
    rightPaneHiddenByDetails?: RightPaneHiddenByDetails;
}> | null>(null);

/**
 * Whether Details keeps the side column off screen: `true` when showing it means dismissing Details,
 * `'folded'` when Details opened from main only folded it to its rail, so asking for it again shows it
 * beside Details (which becomes the drawer), and `false` when the side column is free to show.
 */
export type RightPaneHiddenByDetails = boolean | 'folded';

export function usePaneActionRail(): boolean {
    return React.useContext(PaneActionRailContext)?.visible ?? false;
}

export function usePaneContentWidth(): number | undefined {
    return React.useContext(PaneActionRailContext)?.contentWidthPx;
}

export function usePaneActionRailRightPaneHiddenByDetails(): RightPaneHiddenByDetails {
    return React.useContext(PaneActionRailContext)?.rightPaneHiddenByDetails ?? false;
}
