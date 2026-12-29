import * as React from 'react';
import type { ScmLogEntry } from '@happier-dev/protocol/scm';

import { sessionScmLogList } from '@/sync/ops';
import { selectScmIncomingLogEntries } from '@/scm/history/gitTimelineProjection';
import { SCM_HISTORY_PAGE_SIZE } from '@/scm/history/historyPresentation';

/**
 * The commits origin has that this branch does not (Git lab S3: "Ana pushed 2 commits"), read through the one
 * log RPC with its `incoming` range. `null` while unknown: nothing is behind, the read has not answered, or an
 * older daemon ignored the range (its current-branch page must never be shown as commits to pull).
 *
 * Reads once per pair of branch tips and behind count and only while the timeline is on screen — never per status poll; the history page
 * size bounds the read, and the timeline marks origin as further back when more are waiting.
 */
export function useScmIncomingCommits(input: Readonly<{
    sessionId: string;
    serverId?: string;
    enabled: boolean;
    upstream: string | null;
    behind: number;
    head: string | null;
    headOid: string | null;
    upstreamOid: string | null;
}>): readonly ScmLogEntry[] | null {
    const { sessionId, serverId, behind, headOid, upstreamOid } = input;
    const scopeKey = input.enabled && input.upstream && behind > 0
        ? JSON.stringify([sessionId, serverId ?? null, input.head, input.upstream])
        : null;
    const [loaded, setLoaded] = React.useState<{ scopeKey: string; entries: readonly ScmLogEntry[] | null } | null>(null);
    React.useEffect(() => {
        if (scopeKey === null) return;
        let cancelled = false;
        void sessionScmLogList(sessionId, { limit: Math.min(behind, SCM_HISTORY_PAGE_SIZE), skip: 0, range: 'incoming' }, serverId)
            .then((response) => {
                if (!cancelled) setLoaded({ scopeKey, entries: selectScmIncomingLogEntries(response) });
            })
            .catch(() => {
                if (!cancelled) setLoaded(null);
            });
        return () => { cancelled = true; };
    }, [behind, headOid, scopeKey, serverId, sessionId, upstreamOid]);
    // Keep the last answer while refreshing the same branch and upstream.
    return scopeKey !== null && loaded?.scopeKey === scopeKey ? loaded.entries : null;
}
