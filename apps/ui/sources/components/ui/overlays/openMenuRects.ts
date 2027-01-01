import * as React from 'react';

type Rect = Readonly<{ x: number; y: number; width: number; height: number }>;

/**
 * Where each open menu or panel, and each centred dialog, stands in window coordinates. The popover and the card frame
 * report; the notice host, which floats above them, moves aside instead of covering what a person is reading or choosing.
 * A dialog also names its footer's place (null without one): what stays clear when the window has no room beside the card.
 */
export type OpenMenuRect = Rect & Readonly<{ dialogActions?: Rect | null }>;

const sameRect = (a: Rect | null | undefined, b: Rect | null | undefined): boolean => a === b
    || Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

const rects = new Map<symbol, OpenMenuRect>();
const listeners = new Set<() => void>();
const NONE: readonly OpenMenuRect[] = Object.freeze([]);
let snapshot = NONE;

function publish(): void {
    snapshot = rects.size === 0 ? NONE : [...rects.values()];
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const readSnapshot = () => snapshot;
const readNone = () => NONE;

/** Reports one menu's place; null while it is closed. An unmounted menu reports nothing. */
export function useReportOpenMenuRect(): (rect: OpenMenuRect | null) => void {
    const [key] = React.useState(() => Symbol('open-menu'));
    const report = React.useCallback((rect: OpenMenuRect | null) => {
        const previous = rects.get(key);
        if (!rect) {
            if (rects.delete(key)) publish();
            return;
        }
        if (sameRect(previous, rect) && sameRect(previous?.dialogActions, rect.dialogActions)) return;
        rects.set(key, rect);
        publish();
    }, [key]);
    React.useLayoutEffect(() => () => report(null), [report]);
    return report;
}

export function useOpenMenuRects(): readonly OpenMenuRect[] {
    return React.useSyncExternalStore(subscribe, readSnapshot, readNone);
}
