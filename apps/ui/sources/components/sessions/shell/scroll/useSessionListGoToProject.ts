import * as React from 'react';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

import { reuseSessionListRowStoreKeySet } from '../row/sessionListVisibleRowStoreScopes';
import { createSessionListHeaderHighlight, type SessionListHeaderHighlight } from './sessionListHeaderHighlight';
import {
    collectSessionListProjectHeaderGroupKeys,
    findSessionListSessionRowByKey,
    resolveSessionListProjectHeaderIndex,
} from './sessionListProjectNavigation';

type SessionListScrollTarget = Readonly<{
    scrollToIndex?: (params: { index: number; animated?: boolean; viewPosition?: number; viewOffset?: number }) => unknown;
}>;

/**
 * "Go to project" for the session list: scrolls the list to the header of a row's project.
 *
 * `items` must be the rows the list renders, since the header's position is an index into them. The
 * handlers read them when the action runs, so a handler stays valid while the list changes under it.
 */
export function useSessionListGoToProject(params: Readonly<{
    items: ReadonlyArray<SessionListViewItem>;
    listRef: React.RefObject<SessionListScrollTarget | null>;
    /** Height of whatever overlays the top of the list (the pinned search bar). */
    topInsetPx?: number;
}>): Readonly<{
    /** The projects the list shows a header for: a row can only go to its project while it is among them. */
    projectHeaderGroupKeys: ReadonlySet<string>;
    getRowGoToProjectHandler: (sessionKey: string) => () => void;
    /** Marks the header the last "Go to project" went to; project headers read it. */
    headerHighlight: SessionListHeaderHighlight;
}> {
    const { items, listRef } = params;
    const itemsRef = React.useRef(items);
    itemsRef.current = items;
    const topInsetPxRef = React.useRef(0);
    topInsetPxRef.current = params.topInsetPx ?? 0;

    const nextProjectHeaderGroupKeys = React.useMemo(() => collectSessionListProjectHeaderGroupKeys(items), [items]);
    const previousProjectHeaderGroupKeysRef = React.useRef<ReadonlySet<string> | null>(null);
    const projectHeaderGroupKeys = reuseSessionListRowStoreKeySet(
        previousProjectHeaderGroupKeysRef.current,
        nextProjectHeaderGroupKeys,
    );
    previousProjectHeaderGroupKeysRef.current = projectHeaderGroupKeys;

    const reducedMotionRef = React.useRef(false);
    reducedMotionRef.current = useReducedMotionPreference();
    const [headerHighlight] = React.useState(createSessionListHeaderHighlight);
    React.useEffect(() => headerHighlight.clear, [headerHighlight]);

    const handlerBySessionKeyRef = React.useRef(new Map<string, () => void>());
    const getRowGoToProjectHandler = React.useCallback((sessionKey: string): (() => void) => {
        const cached = handlerBySessionKeyRef.current.get(sessionKey);
        if (cached) return cached;

        const handler = () => {
            const currentItems = itemsRef.current;
            const row = findSessionListSessionRowByKey(currentItems, sessionKey);
            const index = row ? resolveSessionListProjectHeaderIndex(currentItems, row) : null;
            const list = listRef.current;
            if (index === null || !list?.scrollToIndex) return;
            const header = currentItems[index];
            if (header?.type !== 'header') return;
            const topInsetPx = topInsetPxRef.current;
            void list.scrollToIndex({
                index,
                animated: !reducedMotionRef.current,
                viewPosition: 0,
                // FlashList adds the offset to the scroll position, so negative lands the header lower.
                ...(topInsetPx > 0 ? { viewOffset: -topInsetPx } : {}),
            });
            headerHighlight.show(header);
        };
        handlerBySessionKeyRef.current.set(sessionKey, handler);
        return handler;
    }, [headerHighlight, listRef]);

    return { projectHeaderGroupKeys, getRowGoToProjectHandler, headerHighlight };
}
