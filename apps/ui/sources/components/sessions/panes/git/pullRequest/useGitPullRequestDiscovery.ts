import * as React from 'react';
import type { ScmPullRequestSummary } from '@happier-dev/protocol/scm/pullRequests';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { sessionScmPullRequestList } from '@/sync/ops/sessionScm';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

function isSameOpenPullRequest(
    current: ScmPullRequestSummary | null | undefined,
    discovered: ScmPullRequestSummary | null | undefined,
): boolean {
    if (!current && !discovered) return true;
    if (!current || !discovered) return false;
    return current.url === discovered.url
        && current.number === discovered.number
        && current.state === discovered.state
        && current.title === discovered.title
        && current.headBranch === discovered.headBranch
        && current.baseBranch === discovered.baseBranch
        && Boolean(current.isDraft) === Boolean(discovered.isDraft);
}

/** Branch discovery is demanded by the presented Git pane, never by snapshot polling. */
export function useGitPullRequestDiscovery(input: Readonly<{
    sessionId: string;
    serverId?: string;
    snapshot: ScmWorkingSnapshot | null;
    machineReachable: boolean;
    lastPushedAt: number | null;
    enabled?: boolean;
}>) {
    const { sessionId, serverId, snapshot, machineReachable, lastPushedAt } = input;
    const presented = useLayoutPresentationActive();
    const head = snapshot?.branch.head;
    const repoRoot = snapshot?.repo.rootPath;
    const canQuery = machineReachable && snapshot?.repo.isRepo === true && snapshot.capabilities?.readPullRequestStatus === true;
    const enabled = (input.enabled ?? true) && presented && canQuery;
    const openPullRequestRef = React.useRef<ScmPullRequestSummary | null>(snapshot?.pullRequestStatus?.openPullRequest ?? null);
    openPullRequestRef.current = snapshot?.pullRequestStatus?.openPullRequest ?? null;
    const refresh = React.useCallback(async () => {
        if (!canQuery || !head) return null;
        return await sessionScmPullRequestList(sessionId, { head, state: 'open' }, serverId);
    }, [canQuery, head, repoRoot, serverId, sessionId]);
    React.useEffect(() => {
        if (!enabled || !head) return;
        let cancelled = false;
        // Listing seeds the SCM projection; ordinary snapshot refreshes only read it.
        // Skip the follow-up snapshot RPC when discovery failed or reported the same open PR state.
        void refresh().then((result) => {
            if (cancelled || !result || !result.success) return;
            const discovered = result.pullRequests[0] ?? null;
            if (isSameOpenPullRequest(openPullRequestRef.current, discovered)) return;
            return scmStatusSync.invalidateFromUserAndAwait(sessionId, serverId);
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [enabled, head, lastPushedAt, refresh, serverId, sessionId]);
    return refresh;
}
