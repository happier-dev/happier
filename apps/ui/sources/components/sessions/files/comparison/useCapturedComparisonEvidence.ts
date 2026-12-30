import * as React from 'react';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { capturedScmFileReadKey, getScmDiffSummaryState, openCapturedScmFile,
    retainCapturedScmFile, subscribeScmDiffSummaryHostState, type CapturedScmFileResponse, type ScmComparisonReadHost } from '@/sync/ops/scmDiffSummary/generate';

export function useCapturedComparisonEvidence(
    comparison: ScmComparison | null,
    options: Readonly<{
        host: ScmComparisonReadHost | null;
        serverId?: string | null;
        comparisonSessionId?: string;
        presented?: boolean;
    }>,
) {
    const { host, serverId, comparisonSessionId, presented } = options;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const scope = binding?.scope ?? null;
    const sessionId = host?.sessionId;
    const machineId = host?.machineId;
    const workspace = host?.workspace;
    const comparisonId = comparison?.id;
    const cwd = comparison?.repository.rootPath ?? '';
    const key = capturedScmFileReadKey(scope, host, cwd, comparisonId, comparisonSessionId);
    const readSnapshot = React.useCallback(() => getScmDiffSummaryState().capturedFilesByKey?.[key]?.files ?? null, [key]);
    const subscribe = React.useCallback((listener: () => void) => comparisonId && scope && (sessionId || machineId)
        ? subscribeScmDiffSummaryHostState(sessionId ? { sessionId } : { machineId: machineId!, cwd },
            serverAccountScopeKeySuffix(scope), listener) : () => {},
    [comparisonId, scope?.serverId, scope?.accountId, sessionId, machineId, cwd]);
    const hydrated = React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
    const files = React.useMemo(() => new Map(comparison?.inventory.files.map(file => [file.path, file])), [comparison]);
    const resolvedComparison = React.useMemo(() => comparison && hydrated ? { ...comparison,
        inventory: { ...comparison.inventory, files: comparison.inventory.files.map(file => hydrated.get(file.path) ?? file) } }
        : comparison, [comparison, hydrated]);

    const read = React.useCallback(async (path: string): Promise<CapturedScmFileResponse> => {
        const original = files.get(path);
        const file = readSnapshot()?.get(path) ?? original;
        if (typeof file?.evidence.unifiedDiff === 'string') return { success: true as const, diff: file.evidence.unifiedDiff };
        if (!comparison || !binding?.isCurrent() || (!sessionId && !machineId) || original?.evidence.state !== 'deferred') {
            return { success: false as const, errorCode: 'result_unavailable',
                error: file?.evidence.state === 'unavailable' ? file.evidence.reason : undefined };
        }
        return openCapturedScmFile(binding, { ...(sessionId ? { sessionId } : { machineId: machineId!, workspace }), comparisonSessionId,
            input: { cwd, comparisonId: comparison.id, source: comparison.source, path } }, original);
    }, [binding, comparison, comparisonSessionId, cwd, files, machineId, readSnapshot, sessionId, workspace]);

    // Each presentation submits deferred paths once. Explicit Files retry
    // stays with the current diff loader.
    const attempted = React.useRef({ key, paths: new Map<string, Promise<void> | null>() });
    const present = React.useCallback((path: string) => {
        const file = files.get(path);
        if (!presented || !binding?.isCurrent() || (!sessionId && !machineId) || attempted.current.key !== key || file?.evidence.state !== 'deferred'
            || readSnapshot()?.get(path)?.evidence.state === 'available') return;
        const paths = attempted.current.paths;
        if (paths.has(path)) return paths.get(path) ?? undefined;
        const request = read(path).then(result => {
            if (result.success || readSnapshot()?.get(path)?.evidence.state === 'available') return;
            const reason = result.error?.trim() || result.errorCode || 'result_unavailable';
            retainCapturedScmFile(binding, { ...(sessionId ? { sessionId } : { machineId: machineId! }), cwd }, key,
                { ...file, evidence: { state: 'unavailable', reason } });
        }).finally(() => { paths.set(path, null); });
        paths.set(path, request);
        return request;
    }, [binding, cwd, files, key, machineId, presented, read, readSnapshot, sessionId]);
    React.useLayoutEffect(() => {
        if (!presented || attempted.current.key !== key) attempted.current = { key, paths: new Map() };
    }, [key, presented]);
    // Only diff headers may differ between the live and captured transports.
    // The note indices and caption line numbers are valid for the same hunks.
    const matches = React.useCallback((path: string, unifiedDiff: string) => {
        const evidence = (hydrated?.get(path) ?? files.get(path))?.evidence;
        const pinned = evidence?.state === 'available' ? evidence.unifiedDiff : null;
        if (!pinned) return false;
        if (unifiedDiff === pinned) return true;
        const start = pinned.indexOf('\n@@ ');
        const displayedStart = unifiedDiff.indexOf('\n@@ ');
        return start >= 0 && displayedStart >= 0
            && pinned.slice(start).replace(/\n$/, '') === unifiedDiff.slice(displayedStart).replace(/\n$/, '');
    }, [files, hydrated]);
    const presentEvidence = binding && (sessionId || machineId) ? present : undefined;
    return React.useMemo(() => ({ comparison: resolvedComparison, key, resolution, read, present: presentEvidence, matches }),
        [resolvedComparison, key, resolution, read, presentEvidence, matches]);
}
