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
    scrollToIndex?: (params: { index: number; animated?: boolean; viewPosition?: number }) => unknown;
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
            // The engine's promise settles once the scroll has arrived; flashing earlier would be off screen.
            void Promise.resolve(list.scrollToIndex({ index, animated: true, viewPosition: 0 })).then(() => {
                if (latestRequestRef.current !== request) return;
                headerBlink.start(header, { steady: reducedMotionRef.current });
            });
        };
        handlerBySessionKeyRef.current.set(sessionKey, handler);
        return handler;
    }, [headerBlink, listRef]);

    return { projectHeaderGroupKeys, getRowGoToProjectHandler, headerBlink };
}
