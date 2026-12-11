import { useEffect, useRef, useState, useCallback } from 'react';

import { delayUnlessAborted } from '@/utils/timing/time';

export type UseSearchError = 'searchFailed';
export type SearchRequestContext = Readonly<{
    signal: AbortSignal;
    isCurrent: () => boolean;
    /** Withdraw cached answers for this source when it authoritatively refuses access. */
    invalidateCache: () => void;
}>;

type SearchState<T> = {
    scopeKey: string;
    results: T[];
    isSearching: boolean;
    error: UseSearchError | null;
};

/** Debounced search with scope-local cached answers and one retry for a failed request. */
export function useSearch<T>(
    query: string,
    searchFn: (query: string, context: SearchRequestContext) => Promise<T[]>,
    scopeKey = '',
    enabled = true,
): { results: T[]; isSearching: boolean; error: UseSearchError | null; retry: () => void } {
    const [state, setState] = useState<SearchState<T>>({ scopeKey, results: [], isSearching: false, error: null });
    
    const [cacheRef] = useState<{ current: Map<string, T[]> }>(() => ({ current: new Map() }));
    const requestRef = useRef<AbortController | null>(null);
    const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const cancelSearch = useCallback(() => {
        if (timeoutRef.current !== null) {
            clearTimeout(timeoutRef.current);
            timeoutRef.current = null;
        }
        const request = requestRef.current;
        requestRef.current = null;
        request?.abort();
    }, []);

    const clearScopeCache = useCallback(() => {
        const prefix = JSON.stringify([scopeKey]).slice(0, -1) + ',';
        for (const key of cacheRef.current.keys()) {
            if (key.startsWith(prefix)) cacheRef.current.delete(key);
        }
    }, [scopeKey]);

    const performSearch = useCallback(async (searchQuery: string) => {
        cancelSearch();
        const controller = new AbortController();
        requestRef.current = controller;
        const isCurrent = () => requestRef.current === controller;
        const request: SearchRequestContext = {
            signal: controller.signal,
            isCurrent,
            invalidateCache: () => { if (isCurrent()) clearScopeCache(); },
        };
        setState(previous => ({
            scopeKey,
            results: previous.scopeKey === scopeKey ? previous.results : [],
            isSearching: true,
            error: null,
        }));

        try {
            let results: T[];
            try {
                results = await searchFn(searchQuery, request);
            } catch {
                if (!isCurrent()) return;
                await delayUnlessAborted(750, request.signal);
                if (!isCurrent()) return;
                results = await searchFn(searchQuery, request);
            }
            if (!isCurrent()) return;
            cacheRef.current.set(JSON.stringify([scopeKey, searchQuery]), results);
            setState({ scopeKey, results, isSearching: false, error: null });
        } catch {
            if (!isCurrent()) return;
            setState(previous => ({
                scopeKey,
                results: previous.scopeKey === scopeKey ? previous.results : [],
                isSearching: false,
                error: 'searchFailed',
            }));
        } finally {
            if (isCurrent()) requestRef.current = null;
        }
    }, [searchFn, scopeKey, clearScopeCache, cancelSearch]);

    useEffect(() => {
        if (!enabled) clearScopeCache();
        if (!enabled || !query.trim()) {
            setState({ scopeKey, results: [], isSearching: false, error: null });
            return cancelSearch;
        }

        const cached = cacheRef.current.get(JSON.stringify([scopeKey, query]));
        if (cached) {
            setState({ scopeKey, results: cached, isSearching: false, error: null });
            return cancelSearch;
        }

        setState(previous => ({
            scopeKey,
            results: previous.scopeKey === scopeKey ? previous.results : [],
            isSearching: true,
            error: null,
        }));
        timeoutRef.current = setTimeout(() => { void performSearch(query); }, 300);
        return cancelSearch;
    }, [query, performSearch, scopeKey, enabled, cancelSearch, clearScopeCache]);

    const retry = useCallback(() => {
        if (!enabled || !query.trim()) return;
        cacheRef.current.delete(JSON.stringify([scopeKey, query]));
        void performSearch(query);
    }, [performSearch, query, scopeKey, enabled]);

    // A changed source must never render the previous source's answer before the effect runs.
    const currentScope = enabled && state.scopeKey === scopeKey;
    return {
        results: currentScope ? state.results : [],
        isSearching: currentScope ? state.isSearching : enabled && query.trim().length > 0,
        error: currentScope ? state.error : null,
        retry,
    };
}
