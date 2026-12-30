import { DEFAULT_DETAILS_MIN_PX, DEFAULT_RIGHT_MIN_PX, type PaneArrangement, type ResolvedPaneLayout } from '@/components/ui/panels/paneBreakpoints';

export function applyMainHiddenLayoutOverride(input: Readonly<{
    mainHidden: boolean;
    containerWidthPx: number;
    arrangement?: PaneArrangement;
    rightOpen: boolean;
    detailsOpen: boolean;
    baseLayout: ResolvedPaneLayout;
}>): ResolvedPaneLayout {
    if (!input.mainHidden) return input.baseLayout;
    if (input.arrangement === 'editor') return input.baseLayout;
    if (!input.rightOpen && !input.detailsOpen) return input.baseLayout;

    // With main hidden, dock the visible panes. Fold the side column to its rail
    // when it cannot share the leaf with Details.
    if (input.rightOpen && input.detailsOpen && input.containerWidthPx >= DEFAULT_RIGHT_MIN_PX + DEFAULT_DETAILS_MIN_PX) {
        return { main: 'docked', kind: 'threePane', right: 'docked', details: 'docked' };
    }
    if (input.detailsOpen) {
        return { main: 'docked', kind: 'twoPane', right: 'hidden', details: 'docked' };
    }
    return { main: 'docked', kind: 'twoPane', right: 'docked', details: 'hidden' };
}
