import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';

/**
 * `full`: everything in one row with its words. `compact`: the quiet commands as icons. `folded`: the views take a row
 * of their own. `narrow`: the title would get less than its least width beside Pause, so that goes into `⋯` too.
 */
const FOLDS = ['full', 'compact', 'folded', 'narrow'] as const;
export type WorkflowBandFold = typeof FOLDS[number];
const ONE_ROW = HAPPIER_PAGE_METRICS.toolbarFoldBelowWidthPx;
const TITLE_LEAST = HAPPIER_PAGE_METRICS.sectionTextMinWidthPx;
/** The pane's width from which `full`, `compact` and `folded` fit, as far as nothing was measured yet. */
const UNMEASURED = [ONE_ROW, ONE_ROW, 0] as const;

/**
 * How far the editor's band folds. Narrower than one toolbar row it always folds; wider, it folds where its real
 * controls (five views, Pause, a long language) need more than they get, and opens again at the width they needed.
 * `controls` names what stands in the band, so another set of them is measured anew.
 */
export function useWorkflowBandFold(controls: string) {
    const [fold, setFold] = React.useState<WorkflowBandFold>('full');
    const drawn = React.useRef(fold);
    const shell = React.useRef<number | null>(null);
    const room = React.useRef<number | null>(null);
    const views = React.useRef<number | null>(null);
    const title = React.useRef<number | null>(null);
    const needs = React.useRef<number[]>([...UNMEASURED]);
    const settle = React.useCallback(() => {
        const width = shell.current;
        if (width === null) return;
        const step = FOLDS.indexOf(drawn.current);
        // What is missing at this step: the views' room while they stand in the band, then the title's.
        const missing = step < 2 ? (views.current && room.current !== null ? views.current - room.current : 0)
            : step === 2 && title.current !== null ? TITLE_LEAST - title.current : 0;
        // One resize reports the parts before the pane, so the last report is the one that holds.
        if (missing >= 1) needs.current[step] = Math.max(UNMEASURED[step]!, width + missing);
        const fits = needs.current.findIndex(need => width >= need);
        setFold(FOLDS[fits < 0 ? 3 : fits]!);
    }, []);
    React.useLayoutEffect(() => {
        if (drawn.current === fold) return;
        drawn.current = fold;
        // The room of the last step says nothing about this one.
        room.current = null;
        title.current = null;
    }, [fold]);
    React.useLayoutEffect(() => {
        needs.current = [...UNMEASURED];
        settle();
    }, [controls, settle]);
    const read = (into: React.RefObject<number | null>) => (event: LayoutChangeEvent) => {
        // A page kept out of sight has no width at all; the squeezed room still has its least one.
        const width = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (width === null) return;
        into.current = width;
        settle();
    };
    return { fold, onShellLayout: read(shell), onRoomLayout: read(room), onViewsLayout: read(views), onTitleLayout: read(title) };
}
