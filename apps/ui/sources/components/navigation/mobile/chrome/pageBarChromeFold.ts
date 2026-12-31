import * as React from 'react';

/** Counts the bars reporting themselves, so one replacing another never reads as none between them. */
function createPageBarCount() {
    let reported = 0;
    const listeners = new Set<() => void>();
    const change = (by: number) => {
        reported += by;
        for (const listener of listeners) listener();
    };
    const subscribe = (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    };
    const read = () => reported > 0;
    return {
        useReport: (active: boolean): void => {
            React.useLayoutEffect(() => {
                if (!active) return;
                change(1);
                return () => change(-1);
            }, [active]);
        },
        useAny: (): boolean => React.useSyncExternalStore(subscribe, read, read),
    };
}

/**
 * One bottom chrome at a time on a phone: while a page shows its own bottom bar, the page bar wins and the
 * shell's bar folds. Pages report here; the bottom-chrome host reads the answer.
 */
const foldingBars = createPageBarCount();

/** A page's own bottom bar says it is on screen while it is, and hands the bottom back when it leaves. */
export const useReportPageBarFoldsChrome = foldingBars.useReport;
export const usePageBarFoldsChrome = foldingBars.useAny;

/** On every width: a page's own bottom bar is on screen, so what floats under it leaves it legible (the docked composer's frost). */
const shownBars = createPageBarCount();
export const useReportPageBarShown = shownBars.useReport;
export const usePageBarShown = shownBars.useAny;

/**
 * Inside a page's own bottom bar, a phone bar draws only its More, listing every item it would have shown.
 * `head`: that More stands among the buttons of the page's own line at the top, drawn as they are.
 */
export const CockpitBarFoldedContext = React.createContext<boolean | 'head'>(false);
