import * as React from 'react';

import {
    useActiveServerAccountScope,
    useAutomationDefinitionNextCursor,
} from '@/sync/domains/state/storage';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import type { AutomationDefinition } from '@/sync/domains/automations/automationTypes';

type PageRequestState = Readonly<{
    scopeKey: string;
    cursor: string;
    status: 'loading' | 'error';
}> | null;

/**
 * Presentation state for the one store-owned Automation definition cursor.
 * The cursor and exact-CAS append stay in the sync/store owners; this hook only
 * prevents duplicate scroll requests and exposes retry state to list hosts.
 */
export function useAutomationDefinitionPagination(options: Readonly<{ automatic?: boolean; enabled?: boolean;
    until?: (definitions: readonly AutomationDefinition[]) => boolean }> = {}) {
    const { automatic = false, enabled = true } = options;
    const accountScope = useActiveServerAccountScope();
    const scopeKey = accountScope ? serverAccountScopeKeySuffix(accountScope) : 'unscoped';
    const nextCursor = useAutomationDefinitionNextCursor(enabled);
    const [request, setRequest] = React.useState<PageRequestState>(null);
    const requestRef = React.useRef<PageRequestState>(null);
    const currentScopeRef = React.useRef(scopeKey);
    currentScopeRef.current = scopeKey;

    const requestPage = React.useCallback(() => {
        const cursor = nextCursor;
        if (!cursor) return;
        if (
            requestRef.current?.scopeKey === scopeKey
            && requestRef.current.cursor === cursor
            && requestRef.current.status === 'loading'
        ) return;

        const loadingRequest = { scopeKey, cursor, status: 'loading' as const };
        requestRef.current = loadingRequest;
        setRequest(loadingRequest);
        return import('@/sync/sync').then(({ sync }) => {
            if (currentScopeRef.current === scopeKey) return sync.loadMoreAutomations(cursor, { until: options.until });
        }).then(() => {
            if (
                currentScopeRef.current === scopeKey
                && requestRef.current === loadingRequest
            ) {
                requestRef.current = null;
                setRequest(null);
            }
        }).catch(() => {
            if (
                currentScopeRef.current === scopeKey
                && requestRef.current === loadingRequest
            ) {
                const failedRequest = { scopeKey, cursor, status: 'error' as const };
                requestRef.current = failedRequest;
                setRequest(failedRequest);
            }
        });
    }, [nextCursor, scopeKey, options.until]);

    const isCurrentRequest = request?.scopeKey === scopeKey
        && request.cursor === nextCursor;
    React.useEffect(() => {
        if (automatic && nextCursor && !isCurrentRequest) requestPage();
    }, [automatic, isCurrentRequest, nextCursor, requestPage]);
    return {
        nextCursor,
        hasMore: nextCursor !== null,
        loadingMore: isCurrentRequest && request?.status === 'loading',
        loadMoreFailed: isCurrentRequest && request?.status === 'error',
        requestPage,
    } as const;
}
