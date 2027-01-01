import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';

import { useCommittedTranscriptRef } from '@/components/sessions/transcript/viewport/lifecycle/host/useCommittedTranscriptRef';
import { resolveTranscriptPaneFit } from '@/components/sessions/transcript/viewport/lifecycle/transcriptPaneFit';

type Direction = 'older' | 'newer';
type PageRequest = {
    scope: string;
    direction: Direction;
    cursor: number;
    status: 'pending' | 'settled' | 'failed';
};

export function useDiscussionHistoryPagination(options: Readonly<{
    scope: string;
    active: boolean;
    olderCursor: number | undefined;
    newerCursor: number | undefined;
    loadOlder: () => Promise<boolean>;
    loadNewer: () => Promise<boolean>;
}>) {
    const { scope, olderCursor, newerCursor } = options;
    const range = olderCursor === undefined && newerCursor === undefined ? null
        : JSON.stringify([scope, olderCursor, newerCursor]);
    const committed = React.useRef({ ...options, range });
    useCommittedTranscriptRef(committed, { ...options, range });

    const lastRequest = React.useRef<PageRequest | null>(null);
    const layoutHeight = React.useRef(0);
    const content = React.useRef({ height: 0, range: null as string | null });
    const fillRef = React.useRef<() => void>(() => {});
    React.useInsertionEffect(() => () => { lastRequest.current = null; }, []);

    const request = React.useCallback((direction: Direction, automatic = false): Promise<boolean> | undefined => {
        const { scope, olderCursor, newerCursor, loadOlder, loadNewer } = committed.current;
        const cursor = direction === 'older' ? olderCursor : newerCursor;
        if (cursor === undefined) return;
        const previous = lastRequest.current?.scope === scope ? lastRequest.current : null;
        if (previous?.status === 'pending') return;
        if (automatic && (previous?.status === 'failed' || (previous?.direction === direction && previous.cursor === cursor))) return;

        const page: PageRequest = { scope, direction, cursor, status: 'pending' };
        lastRequest.current = page;
        const settle = (loaded: boolean) => {
            if (lastRequest.current === page) {
                page.status = loaded ? 'settled' : 'failed';
                if (loaded && committed.current.scope === page.scope) fillRef.current();
            }
            return loaded;
        };
        return (direction === 'older' ? loadOlder() : loadNewer()).then(settle, () => settle(false));
    }, []);

    const fill = React.useCallback(() => {
        const { active, range, newerCursor } = committed.current;
        if (!active || range === null || content.current.range !== range
            || resolveTranscriptPaneFit(content.current.height, layoutHeight.current) !== 'fits') return;
        // A linked reader needs the gap toward the latest comments filled first.
        void request(newerCursor === undefined ? 'older' : 'newer', true);
    }, [request]);
    useCommittedTranscriptRef(fillRef, fill);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        if (committed.current.range === null) return;
        layoutHeight.current = event.nativeEvent.layout.height;
        fill();
    }, [fill]);
    const onContentSizeChange = React.useCallback((_width: number, height: number) => {
        const { range } = committed.current;
        if (range === null) return;
        content.current = { height, range };
        fill();
    }, [fill]);

    // The renderer also supplies its last measured geometry when this range commits.
    // Equal-height pages and windows that start paging in an already laid-out list need it.
    const onCommitLayoutEffect = React.useCallback((height?: number | null, viewportHeight?: number | null) => {
        const { range } = committed.current;
        if (range === null) return;
        if (viewportHeight != null) layoutHeight.current = viewportHeight;
        content.current = { height: height ?? content.current.height, range };
        fill();
    }, [fill]);

    const onStartReached = React.useCallback(() => { void request('older'); }, [request]);
    const onEndReached = React.useCallback(() => { void request('newer'); }, [request]);
    const retryFailedPage = React.useCallback(() => {
        const previous = lastRequest.current;
        if (previous?.scope !== committed.current.scope || previous.status !== 'failed') return;
        return request(previous.direction);
    }, [request]);

    return { onLayout, onContentSizeChange, onCommitLayoutEffect, onStartReached, onEndReached, retryFailedPage };
}
