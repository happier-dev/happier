import * as React from 'react';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

import { reuseSessionListRowStoreKeySet } from '../row/sessionListVisibleRowStoreScopes';
import { createSessionListHeaderBlink, type SessionListHeaderBlink } from './sessionListHeaderBlink';
import {
    collectSessionListProjectHeaderGroupKeys,
    findSessionListSessionRowByKey,
    resolveSessionListProjectHeaderIndex,
} from './sessionListProjectNavigation';

type SessionListScrollTarget = Readonly<{
    scrollToIndex?: (params: { index: number; animated?: boolean; viewPosition?: number; viewOffset?: number }) => unknown;
    computeVisibleIndices?: () => Readonly<{ startIndex: number; endIndex: number }>;
}>;

// The engines report no arrival: FlashList's promise is a fixed timer that a long scroll can outlast.
const ARRIVAL_POLL_MS = 50;
const ARRIVAL_MAX_POLLS = 30;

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
    /** Flashes the header the last "Go to project" arrived at; project headers read it. */
    headerBlink: SessionListHeaderBlink;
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
    const [headerBlink] = React.useState(createSessionListHeaderBlink);
    const latestRequestRef = React.useRef(0);
    React.useEffect(() => () => {
        latestRequestRef.current += 1;
        headerBlink.stop();
    }, [headerBlink]);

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
            latestRequestRef.current += 1;
            const request = latestRequestRef.current;
            headerBlink.stop();
            const flashOnceVisible = (pollsLeft: number) => {
                if (latestRequestRef.current !== request) return;
                const visible = list.computeVisibleIndices?.();
                if (visible && pollsLeft > 0 && (index < visible.startIndex || index > visible.endIndex)) {
                    setTimeout(() => flashOnceVisible(pollsLeft - 1), ARRIVAL_POLL_MS);
                    return;
                }
                headerBlink.start(header, { steady: reducedMotionRef.current });
            };
            const topInsetPx = topInsetPxRef.current;
            void Promise.resolve(list.scrollToIndex({
                index,
                animated: !reducedMotionRef.current,
                viewPosition: 0,
                // FlashList adds the offset to the scroll position, so negative lands the header lower.
                ...(topInsetPx > 0 ? { viewOffset: -topInsetPx } : {}),
            })).then(() => flashOnceVisible(ARRIVAL_MAX_POLLS));
        };
        handlerBySessionKeyRef.current.set(sessionKey, handler);
        return handler;
    }, [headerBlink, listRef]);

    return { projectHeaderGroupKeys, getRowGoToProjectHandler, headerBlink };
}
