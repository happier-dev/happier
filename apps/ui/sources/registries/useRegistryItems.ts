import { RegistryActionFailure } from './registryActionFailure';
import * as React from 'react';
import { t } from '@/text';
import type { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, RegistryKindV1, RegistryListPageV1 } from '@happier-dev/protocol/registries';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useRegistryActionRead } from './useRegistryActionRead';
import { describeRegistrySourceStatus } from './describeRegistrySourceStatus';
import { useRegistryListSourceSelection } from './useRegistrySourceRevision';
import { admitRegistrySummaryMark, type RegistryCatalogItemSummary } from './registryBrandMark';
import type { RegistryContributionFamilyV1 } from '@happier-dev/protocol/registries';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type DisplayPage = Omit<RegistryListPageV1, 'items'> & Readonly<{ items: RegistryCatalogItemSummary[] }>;
type CurationPage = Readonly<{ sourceId: string; discovery: NonNullable<DisplayPage['discovery']> }>;
type ListResult = ReturnType<(typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1)['registries.items.list']['parse']>;
const project = (parsed: ListResult, previous: readonly DisplayPage[] = [], previousCuration: readonly CurationPage[] = [],
    known: readonly DisplayPage[] = previous, merge = (pages: DisplayPage[]) => pages) => {
    const priorPages = new Map(previous.map(page => [page.sourceId, page]));
    const sources = new Map(known.map(page => [page.sourceId, new Map(page.items.map(item => [item.itemId, item]))]));
    const pages = merge(parsed.pages.map(page => ({ ...page,
        ...(page.status.state !== 'ok' && page.status.state !== 'invalid_source' && priorPages.get(page.sourceId)?.discovery
            ? { discovery: priorPages.get(page.sourceId)!.discovery } : {}),
        ...(page.discovery ? { discovery: (() => {
            const prior = priorPages.get(page.sourceId)?.discovery;
            if (!prior) return page.discovery;
            if (sameStrictJsonValue(prior, page.discovery)) return prior;
            const byId = new Map(prior.items.map(item => [item.id, item]));
            return { ...page.discovery, items: page.discovery.items.map(item => {
                const previousItem = byId.get(item.id);
                return previousItem && sameStrictJsonValue(previousItem, item) ? previousItem : item;
            }), categories: sameStrictJsonValue(prior.categories, page.discovery.categories) ? prior.categories : page.discovery.categories,
            jobs: sameStrictJsonValue(prior.jobs, page.discovery.jobs) ? prior.jobs : page.discovery.jobs };
        })() } : {}),
        items: page.items.map(item => {
            const prior = sources.get(page.sourceId)?.get(item.itemId);
            if (prior) {
                const { brandMark: _mark, ...summary } = prior;
                if (sameStrictJsonValue(summary, item)) return prior;
            }
            return admitRegistrySummaryMark(item, prior);
        }) })));
    const priorCurationBySource = new Map(previousCuration.map(page => [page.sourceId, page]));
    const curation = pages.flatMap(page => {
        if (!page.discovery) return [];
        const prior = priorCurationBySource.get(page.sourceId);
        return [prior?.discovery === page.discovery ? prior : { sourceId: page.sourceId, discovery: page.discovery }];
    });
    return { ...parsed, pages, curation: curation.length === previousCuration.length
        && curation.every((page, index) => page === previousCuration[index]) ? previousCuration : curation };
};
const EMPTY_PAGES: readonly DisplayPage[] = [];
const EMPTY_CURATION: readonly CurationPage[] = [];
export function useRegistryItems(request: { kind: RegistryKindV1; sourceIds?: readonly string[]; query?: string; categoryId?: string;
    contributionFamily?: RegistryContributionFamilyV1 }, enabled = true, scope?: ServerAccountScope, interactiveSearch?: true) {
    const selection = useRegistryListSourceSelection(request.kind, enabled, request.sourceIds, scope);
    const input = { ...request, sourceIds: selection.sourceIds };
    const revision = selection.revision;
    const [more, setMore] = React.useState<{ first: ReturnType<typeof project> | null; pages: readonly DisplayPage[] } | null>(null);
    const pagesFor = (value: ReturnType<typeof project> | null) => value && more?.first === value ? more.pages : value?.pages;
    // A new search retires the shown pages. An equal item its answer brings back keeps its object, so its row is not rebuilt.
    const lastShown = React.useRef<readonly DisplayPage[]>(EMPTY_PAGES);
    const currentFirstPage = React.useRef<ReturnType<typeof project> | null>(null);
    const read = useRegistryActionRead('registries.items.list', input, (value, previous: ReturnType<typeof project> | null, refreshedSourceIds, refresh) => {
        const previousPages = pagesFor(previous);
        const previousBySource = new Map(previous?.pages.map(page => [page.sourceId, page]));
        const known = previousPages && refreshedSourceIds ? [...lastShown.current, ...previousPages] : previousPages ?? lastShown.current;
        const parsed = project(value, previousPages, previous?.curation, known, pages => {
            if (!refreshedSourceIds || !input.sourceIds) return pages;
            // Publish sparse first pages in admitted order, including a retry of an omitted catalog.
            for (const id of refreshedSourceIds) previousBySource.delete(id);
            for (const page of pages) previousBySource.set(page.sourceId, page);
            return input.sourceIds.flatMap(id => previousBySource.get(id) ?? []);
        });
        if (!previous || !previousPages) return parsed;
        const bySource = new Map(previousPages.map(page => [page.sourceId, page]));
        const refreshed = { ...parsed, pages: parsed.pages.map(page => {
            const prior = bySource.get(page.sourceId);
            if (!prior || page.status.state === 'ok' || page.status.state === 'invalid_source' || refreshedSourceIds && !refreshedSourceIds.includes(page.sourceId)) return page;
            // An outage is not an empty catalog. Retain only this exact read's
            // source items, while the failure remains visible and cannot page.
            return { ...page, items: prior.items, nextCursor: null };
        }) };
        // Rebind pagination even if sibling reads resolve in the same React batch.
        const first = sameStrictJsonValue(previous, refreshed) ? previous : refreshed;
        const firstBySource = new Map(previous.pages.map(page => [page.sourceId, page]));
        setMore(held => {
            if (held?.first !== previous) return held;
            const heldPages = new Map(held.pages.map(page => [page.sourceId, page]));
            return { first, pages: first.pages.map(page => {
                const prior = heldPages.get(page.sourceId);
                if (!prior) return page;
                if (refreshedSourceIds && !refreshedSourceIds.includes(page.sourceId)) return prior;
                if (page.status.state !== 'ok') return page.status.state === 'invalid_source' ? page : { ...page, items: prior.items };
                if (prior.status.state !== 'ok' || page.nextCursor === null) return page;
                const firstIds = new Set(firstBySource.get(page.sourceId)?.items.map(item => item.itemId));
                const items = new Map(page.items.map(item => [item.itemId, item]));
                for (const item of prior.items) if (!firstIds.has(item.itemId) && !items.has(item.itemId)) items.set(item.itemId, item);
                // A refreshed head can advertise new items beyond an exhausted continuation.
                // Keep the loaded rows while the existing continuation merge deduplicates them.
                return { ...page, items: [...items.values()], nextCursor: prior.nextCursor ?? (refresh ? page.nextCursor : null) };
            }) };
        });
        return currentFirstPage.current = first;
    }, revision, enabled, { scope, resolving: selection.resolving, sourceIds: input.sourceIds,
        searchQuery: interactiveSearch ? request.query ?? '' : undefined,
        failures: value => pagesFor(value) ?? EMPTY_PAGES,
        async resumeContinuations(sourceIds): Promise<readonly string[]> {
            const continuations = sourceIds.filter(id => pages.some(page =>
                page.sourceId === id && page.status.state === 'needs_machine' && page.nextCursor !== null));
            if (continuations.length > 0) await loadContinuation(continuations, 'recover');
            return sourceIds.filter(id => !continuations.includes(id));
        },
    });
    const pages = pagesFor(read.value) ?? EMPTY_PAGES;
    if (pages.length > 0 && !read.loading) lastShown.current = pages;
    // Loading/error publications do not change catalog content. Keep this
    // producer's array stable while the same admitted pages remain displayed.
    const items = React.useMemo(() => pages.flatMap(page => page.items), [pages]);
    const paging = React.useRef<{ operation: Promise<void>; controller: AbortController } | null>(null);
    currentFirstPage.current = read.value;
    const sourceKey = JSON.stringify(input.sourceIds);
    React.useEffect(() => {
        if (!interactiveSearch) return;
        return () => {
            const previous = paging.current;
            paging.current = null;
            previous?.controller.abort();
        };
    }, [interactiveSearch, input.query]);
    const loadContinuation = React.useCallback(async (sourceIds?: readonly string[], intent: 'more' | 'retry' | 'recover' = 'more') => {
        const first = read.value;
        while (paging.current) {
            if (intent !== 'recover') return;
            // Another source's More owns this in-flight batch. Recovery still
            // owns its denied source and consumes that cursor after settlement.
            await paging.current.operation.catch(() => undefined);
        }
        if (first === null || currentFirstPage.current !== first || !read.execution.isCurrent()) return;
        const continuing = pages.filter(page => page.nextCursor !== null
            && (sourceIds === undefined ? page.status.state === 'ok' : sourceIds.includes(page.sourceId)));
        const controller = new AbortController();
        const operation = (async () => {
            const following = await Promise.all(continuing.map(async page => {
                const result = await read.execution.execute('registries.items.list', {
                    ...input, sourceIds: [page.sourceId], cursor: page.nextCursor,
                    ...(intent === 'retry' ? { refresh: true } : {}),
                }, { externalActionTarget: read.externalActionTarget, signal: controller.signal });
                if (!result.ok) {
                    const failure = new RegistryActionFailure(result);
                    if (failure.status) return [{ ...page, status: failure.status }];
                    throw failure;
                }
                return project(result.result as ListResult, [page]).pages;
            }));
            const current = currentFirstPage.current;
            if (controller.signal.aborted || !current || !read.execution.isCurrent()) return;
            const liveIds = new Set(current.pages.filter(page => first.pages.includes(page)).map(page => page.sourceId));
            const bySource = new Map(following.flat().filter(page => liveIds.has(page.sourceId)).map(page => [page.sourceId, page]));
            if (bySource.size === 0) return;
            setMore(held => ({ first: current, pages: (held?.first === current ? held.pages : current === first ? pages : current.pages).map(page => {
                const next = bySource.get(page.sourceId);
                if (!next) return page;
                // The failing response has no next cursor. Keep the requested
                // cursor until that page settles successfully.
                if (next.status.state !== 'ok') {
                    return sameStrictJsonValue(page.status, next.status) ? page : { ...page, status: next.status };
                }
                const items = new Map(page.items.map(item => [item.itemId, item]));
                for (const item of next.items) items.set(item.itemId, item);
                return { ...next, items: [...items.values()] };
            }) }));
        })();
        const active = { operation, controller };
        paging.current = active;
        try {
            await operation;
        } catch (error) {
            if (!controller.signal.aborted) throw error;
        } finally {
            if (paging.current === active) paging.current = null;
        }
    }, [input.kind, sourceKey, input.query, input.categoryId, input.contributionFamily, pages, read.execution.execute, read.execution.isCurrent, read.value, read.externalActionTarget]);
    const nextPage = React.useCallback(() => loadContinuation(), [loadContinuation]);
    const curation = read.value?.curation ?? EMPTY_CURATION;
    return React.useMemo(() => ({ items, pages, curation, hasValue: read.value !== null, loading: read.loading, stale: read.stale,
        sourceRevision: revision,
        error: read.error, status: read.status, nextPage, hasNextPage: pages.some(page => page.status.state === 'ok' && page.nextCursor !== null), refresh: read.refresh,
        sourceFailures: pages.flatMap(page => page.status.state === 'ok' ? [] : [{ sourceId: page.sourceId,
            sourceTitle: selection.sourceTitles.get(page.sourceId) ?? null,
            status: page.status, message: [page.items.length > 0 || page.discovery
                ? t('capabilities.registries.status.updatedEarlier') : null, describeRegistrySourceStatus(page.status)].filter(Boolean).join(' · '),
            onRetry: () => page.nextCursor !== null ? loadContinuation([page.sourceId], 'retry') : read.refreshSources([page.sourceId]) }]),
    }), [items, pages, curation, revision, read.value, read.loading, read.stale, read.error, read.status, nextPage, loadContinuation, read.refresh, read.refreshSources, selection.sourceTitles]);
}
