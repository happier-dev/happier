import * as React from 'react';
import { usePluginHostApi, usePluginHostReadiness, usePluginUiEphemeralSharedScope, useSurfaceContext } from '@happier-dev/plugin-ui';
import { TriagePullRequestStatusResultV1Schema, type TriagePullRequestStatusV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_READ_PULL_REQUEST_STATUS_ACTION_LOCAL_ID_V1 } from '../../actions/entryDetailProtocol.js';
import { resolveTriageSourceWorkflowSubjectV1 } from '../../ui/detail/sourceSurface.js';
import type { TriageSessionLinkedEntryPresentationV1 } from './linkedEntryRows.js';
import { selectTriageSessionPullRequestStatusV1, useTriageSessionPullRequestStatusV1, type TriageSessionPullRequestProjectionSnapshotV1 } from '../sessionPullRequestStatus.js';
import type { TriageSessionLinkedEntrySummaryV1 } from './linkedEntrySummary.js';

export type LinkedPullRequestStatusRead = Readonly<{
    status: TriagePullRequestStatusV1 | null;
    phase: 'idle' | 'reading' | 'ready' | 'unavailable';
}>;

/** Prefer the shared Session Resource. An unbound row can read its own configured source. */
export function useLinkedPullRequestStatus(
    entry: TriageSessionLinkedEntrySummaryV1 | null,
    expanded: boolean,
    refreshRevision: number,
    presentation?: TriageSessionLinkedEntryPresentationV1,
): LinkedPullRequestStatusRead {
    const { target, targetedContributions } = useSurfaceContext();
    const host = usePluginHostApi();
    const owner = usePluginUiEphemeralSharedScope();
    const readiness = usePluginHostReadiness();
    const sessionId = target.kind === 'session' ? target.sessionId : null;
    const linked = presentation?.kind === 'linked' ? presentation : undefined;
    const isPullRequest = entry?.kind === 'pullRequest'
        || (entry === null && linked !== undefined
            && resolveTriageSourceWorkflowSubjectV1(targetedContributions, linked.entryRef) === 'pullRequest');
    const locator = linked?.locator ?? entry?.locator;
    const url = isPullRequest ? locator?.webUrl ?? null : null;
    const enabled = expanded && sessionId !== null && url !== null;
    const entryRef = linked?.entryRef;
    const sourceInstanceId = linked?.sourceInstanceId;
    const sourceInstanceRowId = linked?.sourceInstanceRowId;
    const selectStatus = React.useCallback((snapshot: TriageSessionPullRequestProjectionSnapshotV1) => {
        const native = selectTriageSessionPullRequestStatusV1(snapshot.value, sessionId, url)?.nativeStatus;
        return native !== undefined && native.kind !== 'unavailable' ? native.value : null;
    }, [sessionId, url]);
    const selectPhase = React.useCallback((snapshot: TriageSessionPullRequestProjectionSnapshotV1): LinkedPullRequestStatusRead['phase'] => {
        if (!enabled) return 'idle';
        // Refreshing retains the admitted phase/value; only the first admission reads.
        if (snapshot.value === undefined && snapshot.pending !== 'idle') return 'reading';
        if (snapshot.error !== undefined) return 'unavailable';
        const native = selectTriageSessionPullRequestStatusV1(snapshot.value, sessionId, url)?.nativeStatus;
        return native?.kind === 'current' ? 'ready' : 'unavailable';
    }, [enabled, sessionId, url]);
    const { value: status, refresh } = useTriageSessionPullRequestStatusV1(selectStatus, enabled);
    const { value: phase } = useTriageSessionPullRequestStatusV1(selectPhase, enabled);
    const { value: unbound } = useTriageSessionPullRequestStatusV1(React.useCallback((snapshot: TriageSessionPullRequestProjectionSnapshotV1) =>
        snapshot.error === undefined && snapshot.value?.kind === 'ready' && snapshot.value.sessionId === sessionId
        && !snapshot.value.pullRequests.some(binding => binding.link.url === url), [sessionId, url]), enabled);
    const sourceDemand = React.useMemo(() =>
        enabled && unbound && !readiness.pending && readiness.ready !== false && entryRef !== undefined
            && sourceInstanceId !== undefined && sourceInstanceRowId !== undefined && locator !== undefined
            ? { v: 1 as const, entryRef, sourceInstanceId, sourceInstanceRowId, lastKnownLocator: locator } : null,
    [enabled, unbound, readiness.pending, readiness.ready, entryRef, sourceInstanceId, sourceInstanceRowId, locator]);
    const [sourceResult, setSourceResult] = React.useState<{
        host: typeof host; owner: typeof owner; demand: typeof sourceDemand; status: TriagePullRequestStatusV1 | null;
    }>();
    React.useEffect(() => {
        if (sourceDemand === null) return;
        const controller = new AbortController();
        const settle = (status: TriagePullRequestStatusV1 | null) => {
            if (!controller.signal.aborted) setSourceResult({ host, owner, demand: sourceDemand, status });
        };
        void host.executeAction(TRIAGE_READ_PULL_REQUEST_STATUS_ACTION_LOCAL_ID_V1, sourceDemand, { signal: controller.signal })
            .then(raw => TriagePullRequestStatusResultV1Schema.parse(raw))
            .then(result => settle(result.kind === 'status' ? result : null), () => settle(null));
        return () => controller.abort();
    }, [host, owner, sourceDemand, refreshRevision]);
    const requested = React.useRef(refreshRevision);
    React.useEffect(() => {
        if (requested.current === refreshRevision) return;
        requested.current = refreshRevision;
        if (enabled && sourceDemand === null) void refresh();
    }, [enabled, refresh, refreshRevision, sourceDemand]);
    if (sourceDemand !== null) {
        const settled = sourceResult?.demand === sourceDemand && sourceResult.host === host && sourceResult.owner === owner
            ? sourceResult : undefined;
        return { status: settled?.status ?? null, phase: settled === undefined ? 'reading' : settled.status === null ? 'unavailable' : 'ready' };
    }
    return { status: enabled ? status : null, phase };
}
