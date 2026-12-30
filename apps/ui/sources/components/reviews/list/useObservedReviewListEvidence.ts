import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { projectReviewResultEvidenceV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { scmStatusSync } from '@/scm/scmStatusSync';
import type { OpenedReviewListRow } from '@/sync/api/reviews/list';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';

/** Observe the collection's existing checkout slots. This subscription acquires no SCM demand. */
export function useObservedReviewListEvidence(serverId: string | undefined, rows: readonly OpenedReviewListRow[] | null) {
    const sources = React.useMemo(() => {
        const scopes = new Map<string, WorkspaceScopeBase>();
        const rowKeys = new Map<string, string>();
        if (serverId) for (const row of rows ?? []) {
            const capture = row.evidenceInput?.record?.rounds[0]?.comparisonCapture;
            if (!capture) continue;
            const scope = { serverId, machineId: capture.target.machineId, rootPath: capture.input.cwd };
            const key = tryBuildWorkspaceCacheKey(scope);
            if (!key) continue;
            scopes.set(key, scope);
            rowKeys.set(row.reviewId, key);
        }
        return { scopes, rowKeys, keys: new Set(scopes.keys()) };
    }, [rows, serverId]);
    const subscribe = React.useCallback((listener: () => void) => sources.keys.size
        ? projectManager.subscribeScmSnapshots(listener, sources.keys) : () => {}, [sources]);
    const select = useShallow(() => Object.fromEntries([...sources.scopes].map(([key, scope]) =>
        [key, scmStatusSync.readObservedWorkspacePullRequest(scope)])));
    const read = () => select(undefined);
    const observations = React.useSyncExternalStore(subscribe, read, read);
    return React.useMemo(() => sources.keys.size && rows ? rows.map(row => {
        const key = sources.rowKeys.get(row.reviewId);
        const observedPullRequest = key && observations[key];
        if (!row.evidenceInput || !observedPullRequest) return row;
        const evidence = projectReviewResultEvidenceV1({ ...row.evidenceInput, admitted: true, observedPullRequest });
        return evidence.kind === row.evidence?.kind ? row : { ...row, evidence };
    }) : rows, [observations, rows, sources]);
}
