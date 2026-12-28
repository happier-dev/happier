import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { RegistryItemSummaryV1 } from '@happier-dev/plugin-sdk/resources';
import type { RegistryListPageV1 } from '@happier-dev/plugin-sdk/resources';
import type { RegistrySourceDescriptorV1 } from '@happier-dev/plugin-sdk/resources';
import { REGISTRY_ITEMS_LIST_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { DesignIcon } from '../editor/designIcons.js';
import { DesignForm } from '../DesignForm.js';
import type { ExecuteDesignAction } from './DesignSystemCreate.js';
import { refusalText } from '../designMessages.js';
import { say } from '../designText.js';

export type DesignRegistryItem = Readonly<Pick<RegistryItemSummaryV1, 'sourceId' | 'itemId' | 'title' | 'description' | 'version'> & { pick?: boolean }>;
type SourceLabel = Readonly<{ sourceId: string; title: string; total: number }>;
export type DesignRegistrySeed = Readonly<{ sources: readonly SourceLabel[]; items: readonly DesignRegistryItem[] }>;

type Page = Pick<RegistryListPageV1, 'sourceId' | 'total' | 'nextCursor'> & {
    items: readonly DesignRegistryItem[];
    issue?: Exclude<RegistryListPageV1['status'], { state: 'ok' }>;
};
type Result = { state: 'loading'; pages?: readonly Page[] } | { state: 'failed'; message: string }
    | { state: 'ready'; pages: readonly Page[]; loadingMore?: boolean; pageError?: string };
type DesignRegistryQuery = {
    items: DesignRegistryItem[];
    sources: { sourceId: string; title: string; total: number | undefined }[];
    total: number | undefined;
    sourceTitle(sourceId: string): string;
    sourceErrors: { sourceId: string; code: NonNullable<Page['issue']>['state']; title: string; retry?: () => Promise<void> }[];
    query: string;
    state: Result['state'];
    error: string | undefined;
    hasMore: boolean;
    loadingMore: boolean;
    loadMore(): Promise<void>;
    sourceFilter: string | undefined;
    selectSource(sourceId?: string): void;
    includeSource(source: Pick<RegistrySourceDescriptorV1, 'id' | 'title'>): void;
    search(query: string): void;
};

function projectPage({ sourceId, total, status, nextCursor, items }: RegistryListPageV1): Page {
    return {
        sourceId, total, nextCursor, issue: status.state === 'ok' ? undefined : status,
        items: items.map(({ itemId, title, description, version, flags }) => ({ sourceId, itemId, title, description, version, pick: flags?.pick === true })),
    };
}

const readError = (error: unknown) => refusalText(error, say('plugins.design.ui.designSystemsCouldNotBe', 'Design systems could not be listed.'));

async function listPages(execute: ExecuteDesignAction, signal: AbortSignal, query: string, sourceId?: string, cursor?: string, refresh?: true) {
    const response = await execute(REGISTRY_ITEMS_LIST_ACTION_ID_V1, {
        kind: 'designSystem', ...(query ? { query } : {}), ...(sourceId ? { sourceIds: [sourceId] } : {}), ...(cursor ? { cursor } : {}),
        ...(refresh ? { refresh } : {}),
    }, { signal }) as { pages: RegistryListPageV1[] };
    return response.pages.map(projectPage);
}

/** An opened surface owns one label read and a cancellable sequence of explicitly requested result pages. */
export function useDesignRegistryQuery({ executeAction, signal, enabled = true, initial }: {
    executeAction: ExecuteDesignAction; signal: AbortSignal; enabled?: boolean; initial?: DesignRegistrySeed;
}): DesignRegistryQuery {
    const [sourceFilter, setSourceFilter] = useState<string>();
    const [request, setRequest] = useState<{ query: string; sourceId?: string } | null>(() => initial ? null : { query: '' });
    const [titles, setTitles] = useState(() => new Map(initial?.sources.map(({ sourceId, title }) => [sourceId, title])));
    const [result, setResult] = useState<Result>(() => initial ? {
        state: 'ready', pages: initial.sources.map(({ sourceId, total }) => ({
            sourceId, total, nextCursor: null, items: initial.items.filter(item => item.sourceId === sourceId),
        })),
    } : { state: 'loading' });
    const searchCycle = useRef<{ controller: AbortController; signal: AbortSignal }>(null);

    const shouldRead = enabled && request !== null;
    useEffect(() => {
        if (!shouldRead || signal.aborted) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        void executeAction('registries.sources.list', { kind: 'designSystem' }, { signal: active }).then(response => {
            if (active.aborted) return;
            const { sources } = response as { sources: RegistrySourceDescriptorV1[] };
            setTitles(new Map(sources.map(({ id, title }) => [id, title])));
        }, () => { /* Item pages are independently readable and carry their source IDs. */ });
        return () => controller.abort();
    }, [executeAction, signal, shouldRead]);

    useEffect(() => {
        if (!enabled || request === null || signal.aborted) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        searchCycle.current = { controller, signal: active };
        void listPages(executeAction, active, request.query, request.sourceId).then(pages => {
            if (!active.aborted) setResult({ state: 'ready', pages });
        }, async error => {
            const message = await readError(error);
            if (!active.aborted) setResult({ state: 'failed', message });
        });
        return () => controller.abort();
    }, [enabled, executeAction, signal, request]);

    const sourceTitle = (sourceId: string) => titles.get(sourceId) ?? sourceId;
    const pages = result.state === 'failed' ? [] : result.pages ?? [];
    const visiblePages = sourceFilter === undefined ? pages : pages.filter(page => page.sourceId === sourceFilter);
    const totals = new Map(pages.map(page => [page.sourceId, page.total ?? page.items.length]));
    const sources = [...new Set([...titles.keys(), ...totals.keys()])]
        .map(sourceId => ({ sourceId, title: sourceTitle(sourceId), total: totals.get(sourceId) }));
    const continuations = visiblePages.filter(page => page.nextCursor !== null && page.issue?.state !== 'unreachable');
    const sourceErrors = result.state === 'ready'
        ? visiblePages.flatMap(page => page.issue ? [{
            sourceId: page.sourceId, code: page.issue.state, title: sourceTitle(page.sourceId),
            ...(page.issue.state === 'unreachable' ? { retry: () => readMore([page], true) } : {}),
        }] : [])
        : [];

    async function readMore(requestedPages: readonly Page[], refresh?: true) {
        const active = searchCycle.current?.signal;
        if (!active || active.aborted || !request || result.state !== 'ready' || result.loadingMore || !requestedPages.length) return;
        setResult({ ...result, loadingMore: true, pageError: undefined });
        const reads = await Promise.allSettled(requestedPages.map(({ sourceId, nextCursor }) =>
            listPages(executeAction, active, request.query, sourceId, nextCursor ?? undefined, refresh)));
        const failure = reads.find(read => read.status === 'rejected');
        const pageError = failure && await readError(failure.reason);
        if (active.aborted) return;
        const bySource = new Map(requestedPages.map(({ sourceId }, index) => [sourceId, reads[index]]));
        setResult({
            state: 'ready', pageError,
            pages: result.pages.map(previous => {
                const read = bySource.get(previous.sourceId);
                if (read?.status !== 'fulfilled') return previous;
                const next = read.value.find(page => page.sourceId === previous.sourceId);
                if (!next) return { ...previous, nextCursor: null };
                if (next.issue) return { ...previous, issue: next.issue };
                if (previous.nextCursor === null) return next;
                return { ...next, total: next.total ?? previous.total, items: [...previous.items, ...next.items] };
            }),
        });
    }

    function startSearch(query: string, sourceId?: string) {
        searchCycle.current?.controller.abort();
        setResult({ state: 'loading', ...(sourceId === sourceFilter ? { pages } : {}) });
        setRequest({ query, sourceId });
    }

    return {
        items: visiblePages.flatMap(page => page.items),
        sources,
        total: result.state === 'ready' && request?.sourceId === undefined
            ? [...totals.values()].reduce((sum, total) => sum + total, 0) : undefined,
        sourceTitle,
        sourceErrors,
        query: request?.query ?? '',
        state: result.state,
        error: result.state === 'failed' ? result.message : result.state === 'ready' ? result.pageError : undefined,
        hasMore: result.state === 'ready' && continuations.length > 0,
        loadingMore: result.state === 'ready' && result.loadingMore === true,
        loadMore: () => readMore(continuations),
        sourceFilter,
        selectSource(sourceId?: string) {
            if (sourceId === sourceFilter) return;
            setSourceFilter(sourceId);
            // An unscoped result already covers every source and carries their continuations.
            if (result.state === 'ready' && request?.sourceId === undefined) return;
            startSearch(request?.query ?? '', sourceId);
        },
        includeSource({ id, title }: Pick<RegistrySourceDescriptorV1, 'id' | 'title'>) {
            setTitles(current => new Map(current).set(id, title));
            setSourceFilter(id);
            startSearch('', id);
        },
        search(query: string) {
            // Searching as people type: the same words ask nothing again, unless the last answer failed.
            if (query.trim() === request?.query && result.state !== 'failed') return;
            startSearch(query.trim(), sourceFilter);
        },
    };
}

/** One search row that filters as it is typed (Enter searches again after a failure); `trailing` ends the row. */
export function DesignRegistrySearch({ className, fieldClassName, onSearch, trailing }: {
    className: string; fieldClassName: string; onSearch(query: string): void; trailing?: ReactNode;
}) {
    return (
        <DesignForm className={className} onSubmit={form => {
            const query = new FormData(form).get('query');
            if (typeof query === 'string') onSearch(query);
        }}>
            <label className={fieldClassName}><DesignIcon name="search" /><input name="query" aria-label={say('plugins.design.ui.searchDesignSystems', 'Search design systems')} placeholder={say('plugins.design.ui.searchDesignSystems', 'Search design systems')}
                onChange={event => onSearch(event.target.value)} /></label>
            {trailing}
        </DesignForm>
    );
}

function sourceErrorWords(code: string, title: string) {
    if (code === 'rate_limited') return say('plugins.design.ui.registryRateLimited', '{title}: too many requests right now. Try again later.', { title });
    if (code === 'unreachable') return say('plugins.design.ui.registryUnreachable', '{title} can’t be reached right now.', { title });
    return say('plugins.design.ui.couldNotBeRead3', '{title} could not be read ({code}).', { title, code });
}

export function DesignRegistryQueryFeedback({ registry }: { registry: ReturnType<typeof useDesignRegistryQuery> }) {
    return <>
        {registry.state === 'loading' ? <p className="dss-dim" role="status">{say('plugins.design.ui.loadingDesignSystems', 'Loading design systems…')}</p> : null}
        {registry.error ? <p className="dss-err" role="alert">{registry.error}</p> : null}
        {registry.sourceErrors.map(({ sourceId, code, title, retry }) => <div key={sourceId}>
            <p className="dss-err" role="alert">{sourceErrorWords(code, title)}</p>
            {retry ? <button type="button" className="dce-btn secondary" disabled={registry.loadingMore}
                onClick={() => void retry()}>{say('plugins.design.ui.tryAgain2', 'Try again')}</button> : null}
        </div>)}
        {registry.hasMore ? <button type="button" className="dce-btn secondary" disabled={registry.loadingMore} onClick={() => void registry.loadMore()}>
            {registry.loadingMore ? say('plugins.design.ui.loading2', 'Loading…') : say('plugins.design.ui.loadMore', 'Load more')}
        </button> : null}
    </>;
}
