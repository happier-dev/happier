import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { RegistryActionFailure } from '@/registries/registryActionFailure';
import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { registryMarketplaceSourceV1, registryPluginSummaryV1, type RegistryItemV1, type RegistryItemPointerV1 } from '@happier-dev/protocol/registries';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useRegistryItems } from '@/registries/useRegistryItems';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { useRegistrySources } from '@/registries/useRegistrySources';
import { t } from '@/text';
import { matchesPluginMarketplaceListing, projectRegistryMarketplacePage, type PluginMarketplaceDiscoverPage,
    type PluginMarketplaceCatalogSourceKind } from '../readPluginMarketplaceCatalog';
import type { PluginListingRouteParams } from './pluginsSurfaceRoutes';
import type { RegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';

export type PluginCatalogSelection = PluginListingRouteParams | Readonly<Omit<RegistryItemPointerV1, 'version'> & { version?: string }>;
type CatalogQuery = Readonly<{ text: string; sourceId: string | null; sourceIds?: readonly string[]; listing?: PluginCatalogSelection }>;
type InstallListing = Omit<PluginListingRouteParams, 'sourceId'> & Readonly<{ sourceId?: string }>;

export type PluginCatalogState = Readonly<{
    execution: ReturnType<typeof useMountedActionExecution>;
    accountKey: string | null;
    current: boolean;
    selectedItem: RegistryItemV1 | null;
    unresolvedListing: boolean;
    resolveInstallEntry: (listing: InstallListing, pane?: true) => PluginMarketplaceDiscoverPage['entries'][number] | null;
    paneListing: Readonly<{
        discoverEntries: PluginMarketplaceDiscoverPage['entries'];
        loadingDiscover: boolean;
        discoverError: string | null;
        unresolvedListing: boolean;
        current: boolean;
        refreshDiscover: () => void;
    }> | null;
    discoverEntries: PluginMarketplaceDiscoverPage['entries'];
    discoverHasNextPage: boolean;
    discoverSources: readonly Readonly<{ id: string; title: string; kind: PluginMarketplaceCatalogSourceKind }>[];
    discoverSourceStatuses: PluginMarketplaceDiscoverPage['sources'];
    discoverSourceFailures: ReturnType<typeof useRegistryItems>['sourceFailures'];
    resolveDiscoverRetry: (sourceId: string | null) => ReturnType<typeof useRegistryItems>['sourceFailures'][number]['onRetry'] | undefined;
    discoverDiagnostics: PluginMarketplaceDiscoverPage['diagnostics'];
    discoverNonInstallable: PluginMarketplaceDiscoverPage['nonInstallable'];
    discoverSearchText: string;
    setDiscoverSearchText: (text: string) => void;
    selectedDiscoverSourceId: string | null;
    discoverResultsSearchText: string | null;
    discoverStale: boolean;
    loadingDiscover: boolean;
    loadingMoreDiscover: boolean;
    discoverError: string | null;
    discoverFailureStatus: RegistryFailureStatus | null;
    canRefreshDiscover: boolean;
    refreshDiscover: () => void;
    clearDiscoverSearch: () => void;
    setSelectedDiscoverSourceId: (sourceId: string | null) => void;
    openDiscoverListing: (selection: PluginListingRouteParams) => void;
    loadMoreDiscover: () => void;
}>;

type PluginCatalogParams = Readonly<{
    enabled?: boolean;
    browse?: boolean;
    selection?: PluginCatalogSelection;
    paneSelection?: PluginListingRouteParams;
    /** Shared Add uses the same producer with its mounted search/source draft. */
    query?: Readonly<{ text: string; sourceId: string | null; sourceIds?: readonly string[] }>;
    initialSourceId?: string;
}>;

/** Account-owned catalog acquisition. Browsing never loads bodies or install-Machine facts. */
export function usePluginCatalog(params: PluginCatalogParams = {}): PluginCatalogState {
    const sources = useRegistrySources('plugin', params.enabled !== false);
    return usePluginCatalogWithSources(params, sources);
}

/** A composed Add surface shares its already admitted descriptors with list and detail. */
export function usePluginCatalogWithSources(params: PluginCatalogParams, sources: ReturnType<typeof useRegistrySources>): PluginCatalogState {
    const enabled = params.enabled !== false;
    const server = useActiveServerSnapshot();
    const execution = useMountedActionExecution(server.serverId);
    const accountKey = execution.binding ? JSON.stringify([execution.binding.scope.serverId, execution.binding.scope.accountId]) : null;
    const [searchText, setSearchText] = React.useState('');
    const [sourceId, setSourceId] = React.useState<string | null>(params.initialSourceId ?? null);
    const [requested, setRequested] = React.useState<Readonly<{ accountKey: string | null; query: CatalogQuery }> | null>(null);
    const desired = React.useMemo<CatalogQuery | null>(() => params.selection
        ? { text: '', sourceId: params.selection.sourceId, listing: params.selection }
        : params.query ?? (requested?.accountKey === accountKey ? requested.query : null),
    [params.selection, params.query?.text, params.query?.sourceId, params.query?.sourceIds, requested, accountKey]);
    const primaryListing = desired?.listing;
    const listing = params.paneSelection ?? primaryListing;
    const pluginId = listing && 'pluginId' in listing ? listing.pluginId : undefined;
    const browse = useRegistryItems({ kind: 'plugin', ...(desired?.sourceIds ? { sourceIds: desired.sourceIds }
        : desired?.sourceId ? { sourceIds: [desired.sourceId] } : {}),
        query: desired?.text.trim() ?? '' }, enabled && desired !== null && !primaryListing && execution.ready);
    const source = sources.sources.find(source => source.enabled && source.id === listing?.sourceId);
    const admitted = listing && (!listing.itemId || !listing.version) && browse.items.find(item => item.sourceId === listing.sourceId
        && (listing.itemId === undefined || item.itemId === listing.itemId)
        && (pluginId === undefined || item.pluginListing?.pluginId === pluginId)
        && (!listing.version || item.version === listing.version));
    // npm item ids are package names; a cold Plugin-id-only link has no inverse locator.
    const itemId = listing?.itemId ?? (admitted ? admitted.itemId : source?.format === 'happier-catalog' ? pluginId : undefined);
    const version = listing?.version ?? (admitted ? admitted.version : undefined);
    const selected = useRegistryItem({ kind: 'plugin', sourceId: source && itemId !== undefined ? source.id : '',
        itemId: itemId ?? '', ...(version ? { version } : {}) }, enabled && !!listing && !!source && itemId !== undefined);
    const selectedItem = enabled && listing && !selected.stale && selected.item?.payload.kind === 'plugin'
        && selected.item.summary.sourceId === listing.sourceId && selected.item.summary.itemId === itemId
        && (!version || selected.item.summary.version === version) && (!pluginId || ('listing' in selected.item.payload ? selected.item.payload.listing.pluginId : selected.item.summary.itemId) === pluginId)
        ? selected.item : null;
    const unresolvedListing = !!listing && !sources.loading && (!source || itemId === undefined);
    const selectedSummary = React.useMemo(() => selectedItem && source && !('packageContent' in source) && selectedItem.payload.kind === 'plugin'
        ? 'listing' in selectedItem.payload && !selectedItem.summary.pluginListing ? registryPluginSummaryV1(source, selectedItem.payload.listing) : selectedItem.summary
        : null, [selectedItem, source]);
    const projection = React.useRef<Parameters<typeof projectRegistryMarketplacePage>[1]>(undefined);
    const page = React.useMemo(() => {
        const input = {
            items: !enabled || !desired ? [] : primaryListing ? selectedSummary ? [selectedSummary] : [] : browse.items,
            pages: !enabled || !desired || primaryListing ? [] : browse.pages, sources: sources.sources,
        };
        const page = projectRegistryMarketplacePage(input, projection.current);
        projection.current = { input, page };
        return page;
    }, [enabled, desired, primaryListing, primaryListing ? selectedSummary : null, browse.items, browse.pages, sources.sources]);
    const paneEntries = React.useMemo(() => params.paneSelection && selectedSummary
        ? projectRegistryMarketplacePage({ items: [selectedSummary], pages: [], sources: sources.sources }).entries
        : [], [params.paneSelection, selectedSummary, sources.sources]);
    const [loadingMore, setLoadingMore] = React.useState(false);
    const [pagingError, setPagingError] = React.useState<string | null>(null);
    const refresh = primaryListing ? selected.refresh : browse.refresh;
    const request = React.useCallback((query: CatalogQuery) => {
        setPagingError(null);
        if (requested?.accountKey === accountKey && sameStrictJsonValue(requested.query, query, { omitUndefinedObjectMembers: true })) void refresh();
        else setRequested({ accountKey, query });
    }, [accountKey, requested, refresh]);
    const seededListing = params.selection !== undefined;
    const refreshDiscover = React.useCallback(() => {
        if (seededListing) void selected.refresh();
        else if (params.query) void browse.refresh();
        else request({ text: searchText, sourceId });
    }, [seededListing, selected.refresh, params.query, browse.refresh, request, searchText, sourceId]);
    const setSelectedDiscoverSourceId = React.useCallback((next: string | null) => {
        setSourceId(next); request({ text: searchText, sourceId: next });
    }, [request, searchText]);
    const clearDiscoverSearch = React.useCallback(() => {
        setSearchText(''); request({ text: '', sourceId });
    }, [request, sourceId]);
    const openDiscoverListing = React.useCallback((selection: PluginListingRouteParams) => {
        setSourceId(selection.sourceId); request({ text: '', sourceId: selection.sourceId, listing: selection });
    }, [request]);
    const discoverHasNextPage = !primaryListing && browse.hasNextPage;
    const runDiscoverPaging = React.useCallback(async (load: () => Promise<void>) => {
        setPagingError(null);
        try {
            await load();
        } catch (error) {
            if (!execution.isCurrent()) return;
            setPagingError(error instanceof RegistryActionFailure ? error.message : t('settingsPlugins.discover.diagnostic.recovery'));
            if (error instanceof RegistryActionFailure) alertActionFailure({ reason: error.presentation.reason,
                code: error.result.errorCode, requestId: error.result.requestId,
                context: Object.fromEntries(error.presentation.technicalDetails.filter(line => line.key !== 'code' && line.key !== 'requestId')
                    .map(line => [line.key, line.value])),
            });
        }
    }, [execution.isCurrent]);
    const discoverSourceFailures = React.useMemo(() => browse.sourceFailures.map(failure => ({
        ...failure, onRetry: () => runDiscoverPaging(failure.onRetry),
    })), [browse.sourceFailures, runDiscoverPaging]);
    const resolveDiscoverRetry = React.useCallback((id: string | null) =>
        discoverSourceFailures.find(failure => failure.sourceId === id)?.onRetry, [discoverSourceFailures]);
    const loadMoreDiscover = React.useCallback(() => {
        if (!discoverHasNextPage || browse.loading || loadingMore) return;
        setLoadingMore(true);
        void runDiscoverPaging(browse.nextPage).finally(() => { if (execution.isCurrent()) setLoadingMore(false); });
    }, [discoverHasNextPage, browse.loading, browse.nextPage, loadingMore, runDiscoverPaging, execution.isCurrent]);
    React.useEffect(() => {
        setSearchText(''); setSourceId(params.initialSourceId ?? null); setRequested(null); setPagingError(null); setLoadingMore(false);
    }, [accountKey, params.initialSourceId]);
    React.useEffect(() => {
        if (enabled && params.browse && execution.ready && accountKey && desired === null) refreshDiscover();
    }, [enabled, params.browse, execution.ready, accountKey, desired, refreshDiscover]);
    const listingLoading = !execution.ready || sources.loading || itemId !== undefined && selected.loading;
    const listingError = unresolvedListing ? null : selected.error;
    const listingCurrent = enabled && execution.ready && selectedItem !== null;
    const loading = enabled && desired !== null && (!execution.ready || (primaryListing ? listingLoading : browse.loading));
    const current = enabled && execution.ready && desired !== null && (primaryListing ? listingCurrent : !browse.stale);
    const resolveInstallEntry = React.useCallback((listing: InstallListing, pane?: true) => {
        const entries = pane ? paneEntries : page.entries;
        const entry = entries.find(entry => matchesPluginMarketplaceListing(entry, listing));
        return (pane ? listingCurrent : current) && entry?.installable && (entry.version || entry.gitCatalogItemId) ? entry : null;
    }, [current, listingCurrent, page.entries, paneEntries]);
    const discoverSources = React.useMemo(() => sources.sources.flatMap(source => {
        if ('packageContent' in source || !source.enabled) return [];
        return [{ id: source.id, title: source.title, kind: registryMarketplaceSourceV1(source).kind }];
    }), [sources.sources]);
    return { execution, accountKey, current, selectedItem, unresolvedListing: !!primaryListing && unresolvedListing, resolveInstallEntry,
        paneListing: params.paneSelection ? { current: listingCurrent, discoverEntries: paneEntries,
            loadingDiscover: enabled && listingLoading, discoverError: listingError, unresolvedListing, refreshDiscover: selected.refresh } : null,
        discoverEntries: page.entries, discoverHasNextPage, discoverSources,
        discoverSourceStatuses: page.sources, discoverDiagnostics: page.diagnostics, discoverNonInstallable: page.nonInstallable,
        discoverSourceFailures, resolveDiscoverRetry,
        discoverSearchText: searchText, setDiscoverSearchText: setSearchText, selectedDiscoverSourceId: sourceId,
        discoverResultsSearchText: desired && !browse.stale ? desired.text.trim() : null,
        discoverStale: !primaryListing && (browse.stale || !params.query && desired !== null
            && (desired.text.trim() !== searchText.trim() || desired.sourceId !== sourceId)),
        loadingDiscover: loading, loadingMoreDiscover: loadingMore,
        discoverError: pagingError ?? (primaryListing ? listingError : browse.error),
        discoverFailureStatus: primaryListing ? selected.status : browse.status,
        canRefreshDiscover: execution.ready && !loading && !loadingMore,
        refreshDiscover, clearDiscoverSearch, setSelectedDiscoverSourceId, openDiscoverListing, loadMoreDiscover,
    };
}
