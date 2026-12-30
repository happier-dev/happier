import * as React from 'react';

import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { subscribeSessionListQueryRetirement } from '@/sync/domains/session/listing/sessionListQueryInvalidation';
import type { SessionSelectionPageReader } from './readSessionSelectionPage';

type Page = Pick<Awaited<ReturnType<SessionSelectionPageReader['read']>>, 'rows' | 'nextCursor'>;

export type PagedSessionSelectionRows = Readonly<{
    rows: Page['rows'];
    status: 'loading' | 'ready' | 'failed';
    /** The cursor of the next page, `null` once every page is read. */
    nextCursor: string | null;
    /** Reads the next page, or retries the one that failed. */
    readMore: () => void;
}>;

/** The pages of Sessions the person asked to see, read once each through `readPage`, without recording-hidden rows. */
export function usePagedSessionSelectionRows(readPage: SessionSelectionPageReader): PagedSessionSelectionRows {
    const [page, setPage] = React.useState<Page>({ rows: [], nextCursor: null });
    const [status, setStatus] = React.useState<'loading' | 'ready' | 'failed'>('loading');
    const demand = React.useRef<AbortController | null>(null);
    const read = React.useCallback((cursor: string | null) => {
        if (demand.current) return;
        const controller = new AbortController();
        demand.current = controller;
        setStatus('loading');
        void readPage.read(cursor, controller.signal).then(next => {
            if (controller.signal.aborted) return;
            if (next.nextCursor !== null && next.nextCursor === cursor) {
                setStatus('failed');
                return;
            }
            const isSessionCurrent = next.isSessionCurrent;
            setPage(previous => {
                const rows = isSessionCurrent
                    ? next.rows.filter(row => isSessionCurrent(row.address.sessionId))
                    : next.rows;
                return { nextCursor: next.nextCursor, rows: cursor === null ? rows : [...previous.rows, ...rows] };
            });
            setStatus('ready');
        }, () => {
            if (!controller.signal.aborted) setStatus('failed');
        }).finally(() => {
            if (demand.current === controller) demand.current = null;
        });
    }, [readPage]);
    React.useEffect(() => {
        const unsubscribe = subscribeSessionListQueryRetirement(readPage.serverId, sessionId => {
            setPage(previous => {
                const rows = previous.rows.filter(row => row.address.sessionId !== sessionId);
                return rows.length === previous.rows.length ? previous : { ...previous, rows };
            });
        });
        read(null);
        return () => {
            unsubscribe();
            demand.current?.abort();
            demand.current = null;
        };
    }, [read, readPage.serverId]);
    const isRecordingVisible = useSessionRecordingVisibility();
    const rows = React.useMemo(() => page.rows.filter(row => isRecordingVisible(row.address)), [page.rows, isRecordingVisible]);
    const nextCursor = page.nextCursor;
    const readMore = React.useCallback(() => read(nextCursor), [nextCursor, read]);
    return { rows, status, nextCursor, readMore };
}
