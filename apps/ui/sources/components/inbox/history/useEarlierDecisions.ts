import * as React from 'react';

import type { DecisionHistoryResult } from '@/activity/history/decisionHistoryTypes';

/**
 * Asking for earlier decisions looks on until one appears or the Sessions end: a page of Sessions in which nothing
 * was decided is not an answer. The first page is asked for by opening History.
 */
export function useEarlierDecisions(history: Pick<DecisionHistoryResult, 'rows' | 'status' | 'refreshing' | 'hasMore' | 'loadMore'>) {
    const { rows, status, hasMore, loadMore } = history;
    const [soughtPast, setSoughtPast] = React.useState<number | null>(0);
    const asking = React.useRef(false);
    const [settled, noteSettled] = React.useReducer((value: number) => value + 1, 0);
    const looking = hasMore && soughtPast !== null && rows.length <= soughtPast;
    React.useEffect(() => {
        if (!looking || status === 'loading' || status === 'idle' || asking.current) return;
        asking.current = true;
        void Promise.resolve(loadMore()).catch(() => { setSoughtPast(null); }).finally(() => { asking.current = false; noteSettled(); });
    }, [loadMore, looking, settled, status, rows.length]);
    const lookEarlier = React.useCallback(() => setSoughtPast(rows.length), [rows.length]);
    return { looking, lookEarlier };
}
