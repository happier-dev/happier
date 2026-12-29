import * as React from 'react';

import { useWorkspaceRepositoryDirectoryRevision } from '@/hooks/workspaces/files/useWorkspaceRepositoryDirectoryRevision';
import { tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import type { FileSearchItem } from '@/sync/domains/fileSystem/fileSearchItem';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import {
    searchWorkspaceFiles,
    WorkspaceFileSearchUnavailableError,
    type WorkspaceFileSearchInput,
    type WorkspaceFileSearchPage,
} from './workspaceFileSearch';
import { resolveWorkspaceFileQueryLimit, resolveWorkspaceFileSearchPageAvailability, type WorkspaceFileQueryPaging } from './workspaceFileSearchPaging';

const EMPTY_ITEMS: FileSearchItem[] = [];

/** One cancellable filename-query lifecycle for workspace trees and arbitrary path browsers. */
export function useWorkspaceFileQuery(input: Omit<WorkspaceFileSearchInput, 'scope' | 'signal' | 'includeCoverage'> & Readonly<{
    scope: WorkspaceFileSearchInput['scope'] | null;
    enabled?: boolean;
    reloadToken?: number;
    contextKey?: string;
    /** Progressive visible rows; the shared search owner retains its source resource bounds. */
    pageSize?: number;
}>) {
    const query = input.query.trim();
    const enabled = input.enabled !== false && query.length > 0;
    const credentialScope = useServerCredentialAccountScopeBinding(
        enabled && !input.accountLifetime ? input.scope?.serverId : null,
    );
    const accountLifetime = input.accountLifetime ?? credentialScope.binding ?? undefined;
    const credentialsResolving = !input.accountLifetime && credentialScope.resolution.kind === 'resolving';
    const scope = React.useMemo(() => input.scope ? {
        serverId: input.scope.serverId,
        machineId: input.scope.machineId,
        rootPath: input.scope.rootPath,
        workspace: input.scope.workspace,
    } : null, [input.scope?.serverId, input.scope?.machineId, input.scope?.rootPath, input.scope?.workspace, input.contextKey,
        input.mode, input.includeHidden, input.resultType, input.maxDepth]);
    const workspaceCacheKey = React.useMemo(() => enabled && scope ? tryBuildWorkspaceCacheKey(scope) : null, [enabled, scope]);
    const directoryRevision = useWorkspaceRepositoryDirectoryRevision(workspaceCacheKey);
    const [retryToken, setRetryToken] = React.useState(0);
    const [paging, setPaging] = React.useState<WorkspaceFileQueryPaging | null>(null);
    const requestedLimit = resolveWorkspaceFileQueryLimit({ scope, query, pageSize: input.pageSize, limit: input.limit, paging });
    const retry = React.useCallback(() => setRetryToken((value) => value + 1), []);
    const [state, setState] = React.useState<Readonly<{
        scope: typeof scope;
        lifetime: typeof accountLifetime;
        query: string;
        page: WorkspaceFileSearchPage | null;
        isSearching: boolean;
        error: WorkspaceFileSearchUnavailableError | null;
    }> | null>(null);

    React.useEffect(() => {
        if (!enabled) { setState(null); return; }
        if (!accountLifetime || !accountLifetime.isCurrent()) {
            setState({ scope, lifetime: accountLifetime, query, page: null, isSearching: credentialsResolving,
                error: credentialsResolving ? null : new WorkspaceFileSearchUnavailableError() });
            return;
        }
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => {
            controller.abort();
            setState({ scope, lifetime: accountLifetime, query, page: null, isSearching: false, error: new WorkspaceFileSearchUnavailableError() });
        });
        setState((previous) => ({
            scope, lifetime: accountLifetime, query: previous?.scope === scope ? previous.query : query,
            page: previous?.scope === scope && previous.lifetime === accountLifetime ? previous.page : null,
            isSearching: true, error: null,
        }));
        // Preserve the existing interaction debounce: trees 120ms, path-browser glob 200ms.
        const handle = setTimeout(() => {
            void (async () => {
                try {
                    if (!scope) throw new WorkspaceFileSearchUnavailableError();
                    const page = await searchWorkspaceFiles({
                        scope, query, limit: requestedLimit, resultType: input.resultType,
                        mode: input.mode, includeHidden: input.includeHidden, accountLifetime,
                        ...(input.maxDepth === undefined ? {} : { maxDepth: input.maxDepth }),
                        signal: controller.signal, includeCoverage: true,
                        callerContext: input.callerContext,
                    });
                    if (!controller.signal.aborted) setState({ scope, lifetime: accountLifetime, query, page, isSearching: false, error: null });
                } catch (error) {
                    if (!controller.signal.aborted) setState((previous) => ({
                        scope, lifetime: accountLifetime, query,
                        page: previous?.scope === scope && previous.lifetime === accountLifetime ? previous.page : null,
                        isSearching: false, error: error instanceof WorkspaceFileSearchUnavailableError
                            ? error : new WorkspaceFileSearchUnavailableError(),
                    }));
                }
            })();
        }, input.mode === 'glob' ? 200 : 120);
        return () => { controller.abort(); clearTimeout(handle); retirement?.dispose(); };
    }, [scope, query, enabled, accountLifetime, credentialsResolving, requestedLimit, input.resultType, input.mode,
        input.includeHidden, input.maxDepth, input.reloadToken, input.callerContext, retryToken, directoryRevision]);

    const current = enabled && state?.scope === scope && state.lifetime === accountLifetime ? state : null;
    const items = React.useMemo(() => current?.page ? [...current.page.items] : EMPTY_ITEMS, [current?.page]);
    const availability = resolveWorkspaceFileSearchPageAvailability(current?.page ?? null, requestedLimit);
    const loadMore = React.useCallback(() => {
        if (input.pageSize === undefined || !availability.canLoadMore || current?.isSearching || current?.query !== query) return;
        setPaging(previous => ({ scope, query, pages: previous?.scope === scope && previous.query === query ? previous.pages + 1 : 2 }));
    }, [availability.canLoadMore, current?.isSearching, current?.query, input.pageSize, query, scope]);
    return {
        items,
        resultQuery: current?.query,
        isSearching: enabled && (current?.query !== query || current?.isSearching === true),
        error: current?.error ?? null,
        coverage: current?.error ? 'unavailable' as const : current?.page?.corpusTruncated ? 'partial' as const
            : current?.page ? 'complete' as const : 'unavailable' as const,
        ...availability,
        loadMore,
        retry,
    };
}
