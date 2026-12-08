import * as React from 'react';

import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

import { reuseSessionListRowStoreKeySet } from '../row/sessionListVisibleRowStoreScopes';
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

    const handlerBySessionKeyRef = React.useRef(new Map<string, () => void>());
    const getRowGoToProjectHandler = React.useCallback((sessionKey: string): (() => void) => {
        const cached = handlerBySessionKeyRef.current.get(sessionKey);
        if (cached) return cached;

        const handler = () => {
            const currentItems = itemsRef.current;
            const row = findSessionListSessionRowByKey(currentItems, sessionKey);
            const index = row ? resolveSessionListProjectHeaderIndex(currentItems, row) : null;
            if (index === null) return;
            listRef.current?.scrollToIndex?.({ index, animated: true, viewPosition: 0 });
        };
        handlerBySessionKeyRef.current.set(sessionKey, handler);
        return handler;
    }, [listRef]);

    return { projectHeaderGroupKeys, getRowGoToProjectHandler };
}
