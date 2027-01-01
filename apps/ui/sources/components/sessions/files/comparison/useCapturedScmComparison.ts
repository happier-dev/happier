import * as React from 'react';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { useSessionSelector } from '@/sync/store/hooks';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readUiScmActionFailure } from '@/sync/ops/scm/scmActionInvocation';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { isMetadataOccurrence } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { projectScmViewedFiles } from '@happier-dev/protocol/scm/reviewedMarks';
import { createRpcCallError, RpcError } from '@happier-dev/protocol/rpcErrors';
import type { SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { scmComparisonSourceOf, scmReviewComparisonMatchesSource } from '@/sync/domains/scm/diffSummary/selection';
import { captureScmComparisonForSession, readCapturedScmFileForSession, getScmDiffSummaryState,
    subscribeScmDiffSummaryHostState, retainCapturedScmRead, capturedScmWorkspaceKey, type ScmComparisonReadHost } from '@/sync/ops/scmDiffSummary/generate';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import type { CapturedScmRead } from '@/sync/domains/scm/diffSummary/state';
import type { ScmFileViewedProgress } from '@/sync/domains/scm/fileViewed';
import type { ScmReviewedMarks } from './useScmReviewedMarks';
import { scmComparisonKey } from './filesComparison';
import { useCapturedFileByPath } from './useCapturedFileByPath';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { t } from '@/text';

function readCapturedScmViewedProgress(
    comparison: ScmComparison,
    page: CapturedScmRead['page'] | undefined,
    viewed: number,
    marks: Pick<ScmReviewedMarks, 'pending' | 'unavailableReason' | 'record'>,
): ScmFileViewedProgress {
    const { state, files } = comparison.inventory;
    if (state !== 'complete') return { viewed, total: null, coverage: state === 'incomplete' ? 'partial' : 'unknown' };
    // Saved evidence may retain the first index page without its cursor or total.
    if (!page || files.length > page.totalFiles) return { viewed, total: null, coverage: 'unknown' };
    const total = page.totalFiles;
    if (marks.pending || marks.unavailableReason !== null) return { viewed, total, coverage: 'unknown' };
    // Opaque content keys may match any unresolved text hunk, even after the last index page.
    const partial = page.nextCursor !== null || files.length < total
        || (Boolean(marks.record?.reviewedChangeKeys.length) && files.some(file =>
            file.evidence.unifiedDiff === undefined && file.occurrences.some(occurrence => !isMetadataOccurrence(occurrence))));
    return { viewed, total, coverage: partial ? 'partial' : 'complete' };
}

export function projectCapturedScmViewed(
    comparison: ScmComparison,
    page: CapturedScmRead['page'] | undefined,
    marks: Pick<ScmReviewedMarks, 'pending' | 'unavailableReason' | 'record'>,
) {
    const projection = projectScmViewedFiles(comparison, marks.record);
    return { ...projection, progress: readCapturedScmViewedProgress(comparison, page, projection.viewedPaths.size, marks) };
}

function readCapturedComparisonError(error: unknown): NonNullable<CapturedScmRead['error']> {
    const failure = readUiScmActionFailure(error) ?? undefined;
    const code = failure?.errorCode ?? (error instanceof RpcError ? error.rpcErrorCode : undefined);
    return { failure, message: error instanceof Error ? error.message : t('scmComparison.unsupportedReason'),
        ...(code ? { code } : {}) };
}

/** Active Files reads evidence from the machine owner; a pinned identity is never recaptured. */
export function useCapturedScmComparison(params: Readonly<{
    host: ScmComparisonReadHost;
    comparisonSessionId?: string;
    machine: Readonly<{ machineId: string; basePath: string }> | null;
    identity: Readonly<{ machineId: string | null; basePath: string | null }>;
    serverId?: string | null;
    comparison: SessionScmReviewComparison;
    active?: boolean;
    knownComparison?: ScmComparison | null;
    knownComparisonCwd?: string | null;
    /** Absolute Machine path, so nested Session roots select the same captured file. */
    filePath?: string;
    /** Measured presented viewport demand. Null waits for the first layout. */
    indexPageSize?: number | null;
}>) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(params.serverId);
    // Hydrated evidence follows the retained Account identity during Home revalidation;
    // only the current credential binding may issue a refresh.
    const scope = resolution.kind === 'bound' ? resolution.scope : null;
    const { machine, identity } = params;
    const basePath = params.comparison.savedResult?.cwd ?? identity.basePath;
    const hostSessionId = params.host.sessionId ?? null;
    const sessionId = hostSessionId ?? params.comparisonSessionId ?? null;
    const sourceAvailable = Boolean(sessionId) || (params.comparison.kind !== 'session' && params.comparison.kind !== 'turnCheckpoint');
    const { comparisonId, ...unpinnedComparison } = params.comparison;
    const known = params.knownComparison && (!comparisonId || params.knownComparison.id === comparisonId)
        && (params.knownComparisonCwd ?? params.knownComparison.repository.rootPath) === basePath
        && scmReviewComparisonMatchesSource(params.comparison, params.knownComparison.source, params.knownComparison) ? params.knownComparison : null;
    const knownFileByPath = useCapturedFileByPath(params.filePath ? known : null);
    const knownPath = known && params.filePath ? resolvePathRelativeToRoot({ path: params.filePath,
        root: known.repository.rootPath, preservePathSpelling: true }) : null;
    const knownFileNeedsHydration = knownPath !== null && knownFileByPath?.get(knownPath)?.evidence.state === 'deferred';
    // A saved index is sufficient for the list, but an opened deferred file follows
    // the same pinned index/file read as a capture opened without a saved result.
    const readyKnown = knownFileNeedsHydration ? null : known;
    const pinnedComparisonId = comparisonId ?? known?.id;
    const liveTurnId = !pinnedComparisonId && params.comparison.kind === 'turnCheckpoint' ? params.comparison.turnId : undefined;
    const awaitingTurn = useSessionSelector(liveTurnId ? sessionId ?? '' : '', liveTurnId ? scope?.serverId ?? params.serverId : undefined,
        session => !!liveTurnId && session?.latestTurnId === liveTurnId && hasProjectedActiveTurnV1(session.latestTurnStatus));
    const active = params.active !== false && !awaitingTurn;
    const selectorKey = scmComparisonKey(pinnedComparisonId ? { ...params.comparison, comparisonId: pinnedComparisonId } : params.comparison);
    const workspaceKey = capturedScmWorkspaceKey(params.host);
    const selectedKey = JSON.stringify([scope?.serverId, scope?.accountId, sessionId, identity.machineId, basePath, selectorKey, params.filePath, workspaceKey]);
    const requestLifetime = React.useRef<AbortController | null>(null);
    // Navigation pins the identity returned by this capture before changing views.
    // That exact evidence is already loaded for this Account, host and source.
    const unpinnedKey = JSON.stringify([scope?.serverId, scope?.accountId, sessionId, identity.machineId, basePath,
        scmComparisonKey(unpinnedComparison), params.filePath, workspaceKey]);
    const getSnapshot = React.useCallback(() => {
        const reads = getScmDiffSummaryState().capturedReadsByKey;
        const unpinned = reads?.[unpinnedKey]?.value;
        return pinnedComparisonId && unpinned?.comparison?.id === pinnedComparisonId ? unpinned : reads?.[selectedKey]?.value ?? null;
    }, [selectedKey, unpinnedKey, pinnedComparisonId]);
    const subscribe = React.useCallback((listener: () => void) => scope
        ? subscribeScmDiffSummaryHostState(hostSessionId ? { sessionId: hostSessionId } : { machineId: params.host.machineId!, cwd: basePath ?? '' },
            serverAccountScopeKeySuffix(scope), listener) : () => {},
    [scope?.serverId, scope?.accountId, hostSessionId, params.host.machineId, basePath]);
    const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    // A saved record may rediscover the same identity with only its first index page.
    // It must not replace the pages this owner already read for that capture.
    const knownOnly = readyKnown && readyKnown.id !== state?.comparison?.id ? readyKnown : null;
    const key = state?.key ?? selectedKey;
    const setState = React.useCallback((update: React.SetStateAction<CapturedScmRead | null>) => {
        if (binding) retainCapturedScmRead(binding, { ...params.host, cwd: basePath ?? '' }, key,
            previous => typeof update === 'function' ? update(previous) : update);
    }, [binding, key, sessionId, params.host.machineId, basePath]);
    const [retryToken, retryFirstPage] = React.useReducer((value: number) => value + 1, 0);
    const indexPageSize = params.filePath ? 1 : params.indexPageSize;
    const pageSizeRef = React.useRef(indexPageSize);
    pageSizeRef.current = indexPageSize;
    const demandReady = indexPageSize != null;
    const selectorRef = React.useRef(params.comparison);
    selectorRef.current = params.comparison;
    React.useEffect(() => {
        if (!binding?.isCurrent() || !scope || !machine || params.active === false || knownOnly || !sourceAvailable || !demandReady) return;
        // A request made before the running status arrived may have cached missing evidence.
        if (awaitingTurn) {
            setState(previous => previous && (previous.comparison?.inventory.state === 'unavailable' || previous.error)
                ? { key, comparison: null, page: null, error: null, loading: false } : previous);
            return;
        }
        const abort = new AbortController();
        requestLifetime.current = abort;
        const retirement = binding.onRetire(() => abort.abort());
        const cleanup = () => {
            abort.abort(); retirement.dispose();
            setState(previous => previous?.loading ? { ...previous, loading: false } : previous);
        };
        // Responsive recomposition and Home navigation replace readers, not captured evidence.
        // Only an explicit Retry refreshes a settled read; More keeps its pinned cursor.
        const previous = getSnapshot();
        if (retryToken === 0 && previous && (previous.comparison || previous.error)) {
            if (previous.comparison && previous.comparison.freshness !== 'unknown' && previous.comparison.freshness !== 'stale') setState({ ...previous,
                comparison: { ...previous.comparison, freshness: 'unknown' } });
            return cleanup;
        }
        const current = () => !abort.signal.aborted && binding.isCurrent();
        const selected = selectorRef.current;
        setState((previous) => ({ key, comparison: previous?.key === key ? previous.comparison : null,
            page: previous?.key === key ? previous.page : null, error: null, loading: true }));
        const read = async () => {
            try {
                const result = await captureScmComparisonForSession({ ...params.host, serverId: scope.serverId,
                    comparisonSessionId: params.comparisonSessionId,
                    scope, signal: abort.signal, shouldContinue: current,
                    input: { cwd: selected.savedResult?.cwd ?? machine.basePath, source: scmComparisonSourceOf(selected, sessionId ?? ''),
                        projection: { kind: 'index', ...(params.filePath ? { path: params.filePath } : {}),
                            limit: pageSizeRef.current! },
                        ...(pinnedComparisonId ? { comparisonId: pinnedComparisonId } : {}) } });
                if (!current()) return;
                if (result.success) {
                    let comparison = result.comparison;
                    if (params.filePath) {
                        const files = await Promise.all(comparison.inventory.files.map(async file => {
                            if (file.evidence.state !== 'deferred') return file;
                            const response = await readCapturedScmFileForSession({ ...params.host, serverId: scope.serverId,
                                comparisonSessionId: params.comparisonSessionId,
                                scope, signal: abort.signal, shouldContinue: current,
                                input: { cwd: comparison.repository.rootPath, comparisonId: comparison.id,
                                    source: comparison.source, path: file.path } });
                            if (!response.success || !('capturedFile' in response) || !response.capturedFile) {
                                const refusal = readUiScmActionFailure(response);
                                if (refusal) throw createActionExecuteFailureError(refusal);
                                const message = response.error ?? t('scmComparison.unsupportedReason');
                                throw createRpcCallError({ error: message, errorCode: response.errorCode });
                            }
                            return response.capturedFile;
                        }));
                        comparison = { ...comparison, inventory: { ...comparison.inventory, files } };
                    }
                    if (current()) setState({ key, comparison, page: result.page ?? null, error: null, loading: false });
                } else {
                    setState((previous) => ({ key, comparison: previous?.key === key ? previous.comparison : null,
                        page: previous?.key === key ? previous.page : null,
                        error: { message: result.error, ...(result.errorCode ? { code: result.errorCode } : {}),
                            failure: readUiScmActionFailure(result) ?? undefined }, loading: false }));
                }
            } catch (error) {
                if (current()) setState((previous) => ({ key, comparison: previous?.key === key ? previous.comparison : null,
                    page: previous?.key === key ? previous.page : null,
                    error: readCapturedComparisonError(error), loading: false }));
            }
        };
        void read();
        return cleanup;
    }, [binding, scope?.serverId, scope?.accountId, key, machine?.machineId, machine?.basePath, sessionId, sourceAvailable, params.active, awaitingTurn, knownOnly, retryToken, demandReady]);
    const visible = !awaitingTurn && scope && state?.key === key ? state : null;
    const loadMore = React.useCallback(async () => {
        const abort = requestLifetime.current;
        if (!scope || !binding || !abort || !active || !demandReady || visible?.loading || !visible?.comparison || visible.page?.nextCursor == null) return;
        const current = () => !abort.signal.aborted && binding.isCurrent();
        const previous = visible.comparison;
        const cursor = visible.page.nextCursor;
        const limit = visible.error?.failedPageLimit ?? pageSizeRef.current!;
        setState(state => state?.key === key ? { ...state, loading: true, error: null } : state);
        try {
            const result = await captureScmComparisonForSession({ ...params.host, serverId: scope.serverId, scope,
                comparisonSessionId: params.comparisonSessionId,
                signal: abort.signal, shouldContinue: current,
                input: { cwd: previous.repository.rootPath, source: previous.source, comparisonId: previous.id,
                    projection: { kind: 'index', cursor, limit } } });
            if (!current()) return;
            if (!result.success) {
                const refusal = readUiScmActionFailure(result);
                if (refusal) throw createActionExecuteFailureError(refusal);
                throw createRpcCallError({ error: result.error, errorCode: result.errorCode });
            }
            setState(state => state?.key === key ? { ...state, loading: false, error: null, page: result.page ?? null,
                comparison: { ...previous, inventory: { ...previous.inventory,
                    files: [...previous.inventory.files, ...result.comparison.inventory.files] } } } : state);
        } catch (error) {
            if (current()) setState(state => state?.key === key ? { ...state, loading: false,
                error: { ...readCapturedComparisonError(error), failedPageLimit: limit } } : state);
        }
    }, [scope, binding, visible, key, params.host, params.comparisonSessionId, active, demandReady]);
    const failedPageLimit = visible?.error?.failedPageLimit;
    const retry = React.useCallback(() => {
        if (failedPageLimit !== undefined) void loadMore();
        else retryFirstPage();
    }, [failedPageLimit, loadMore]);
    return { comparison: scope && sourceAvailable ? knownOnly ?? visible?.comparison ?? null : null,
        page: knownOnly ? null : visible?.page ?? null, loadMore,
        error: !sourceAvailable ? t('scmComparison.unsupportedReason') : knownOnly ? null : visible?.error?.message ?? null,
        failure: knownOnly ? null : visible?.error?.failure ?? null,
        loading: sourceAvailable && !knownOnly && (visible?.loading ?? Boolean(scope && machine && params.active !== false)), retry };
}
