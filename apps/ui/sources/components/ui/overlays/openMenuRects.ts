import * as React from 'react';

/**
 * Where each open menu or panel, and a centred dialog's actions, stand in window coordinates. The popover and the card
 * frame report; the notice host, which floats above them, moves aside instead of covering what a person is choosing from.
 */
export type OpenMenuRect = Readonly<{ x: number; y: number; width: number; height: number }>;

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
        if (previous && previous.x === rect.x && previous.y === rect.y && previous.width === rect.width && previous.height === rect.height) return;
        rects.set(key, rect);
        publish();
    }, [key]);
    React.useLayoutEffect(() => () => report(null), [report]);
    return report;
}

export function useOpenMenuRects(): readonly OpenMenuRect[] {
    return React.useSyncExternalStore(subscribe, readSnapshot, readNone);
}
