import * as React from 'react';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import { useSettingsColumnFilter, type SettingsColumnFilterField } from '@/components/settings/shell/useSettingsColumnFilter';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { useRegistrySources } from '@/registries/useRegistrySources';
import { t } from '@/text';
import { usePluginThemeSources } from '@/theme/profiles/usePluginThemeList';
import type { RegistryCuration } from '@/registries/useRegistrySuggestions';
import { useStoreDirectoryState } from '@/components/settings/plugins/model/usePluginsOpenItem';
import { StoreAppKind, StoreThemeKind, StorePetKind, StoreDesignTemplateKind, StoreDesignSystemKind, StoreWorkflowKind, StoreAssetKind, StoreStarterKind, StoreBrowserExtensionKind, StoreMcpKind, StoreSkillKind, StoreAgentKind, StoreProviderKind, StorePluginKind, StoreSoftwareKind, StoreLibraryKindList,
    type StoreKindList } from './StoreKindScreen';
import { storeKinds, STORE_BROWSE_KIND_ORDER, STORE_LIBRARY_KINDS, type StoreBrowseKind, type StoreDemand, type StoreKind, type StoreListInput } from './catalog/storeKinds';
import { compileStoreDemandMatcher, storeColumnAdapter, storeDemandMatches, storeRowFacts, type StoreColumnField, type StoreSearchRow } from './catalog/storeColumnAdapter';

export type StoreSearchLists = Readonly<{ [Kind in StoreBrowseKind]?: StoreKindList<Kind> }>;
type StoreFilter = ReturnType<typeof useSettingsColumnFilter<StoreColumnField>>;
export type StoreSearchState = Readonly<{
    /** Collection items are the native producer rows, retaining their identity without reconciliation here. */
    rows: readonly StoreSearchRow['summary']['ref'][];
    projections: ReadonlyMap<StoreSearchRow['summary']['ref'], StoreSearchRow>;
    lists: StoreSearchLists;
    query: string;
    setQuery: (query: string) => void;
    filter: StoreFilter;
    /** The Account's catalogs this search already reads, so the directories below name them without a read of their own. */
    catalog: SourceCatalog;
}>;
export type SourceCatalog = Readonly<{ sources: readonly RegistrySourceDescriptorV1[]; sourceTitle: (sourceId: string) => string }>;
type StoreSearchProps = Readonly<{
    demand: StoreDemand;
    /** The embedded app picker borrows the Environment's exact Home and Account. */
    lifetime?: ServerAccountScopeLifetime;
    kind?: StoreKind;
    sourceIds?: readonly string[];
    softwareTarget?: StoreListInput['softwareTarget'];
    fields: Readonly<Record<StoreColumnField, SettingsColumnFilterField>>;
    /** The Discover owner supplies its single admitted curation; this composition never reacquires it. */
    curation?: RegistryCuration['curation'];
    curationComplete?: boolean;
    initialQuery?: string;
    initialFilters?: SettingsCollectionFilter;
    /** A route owner can retain this same draft through page/phone navigation. */
    draft?: Readonly<{ query: string; setQuery: (query: string) => void;
        filters: SettingsCollectionFilter; setFilters: React.Dispatch<React.SetStateAction<SettingsCollectionFilter>> }>;
    /** Conditions a page control already states (the search page's kind segment): no second token for them. */
    statedFields?: readonly StoreColumnField[];
    children: (state: StoreSearchState) => React.ReactNode;
}>;
const EMPTY_CURATION: RegistryCuration['curation'] = [];

/** All Store directories compile catalog conditions before admitting registry reads. */
export function useStoreDirectorySources(filters: SettingsCollectionFilter, presented: boolean, allowed?: readonly string[], scope?: ServerAccountScope) {
    const sources = useRegistrySources(undefined, presented, scope);
    const pluginSources = usePluginThemeSources(presented && filters.source !== undefined && scope === undefined);
    const sourceIds = React.useMemo(() => {
        if (filters.source === undefined) return allowed;
        const allowedSet = allowed === undefined ? null : new Set(allowed);
        const matchesSource = compileStoreDemandMatcher(filters, ['source']);
        return [...new Set([
            ...sources.sources.filter(source => source.enabled).map(source => source.id), ...pluginSources.keys(),
        ])].filter(id => (allowedSet === null || allowedSet.has(id)) && matchesSource({ source: [id] }));
    }, [filters.source, allowed, sources.sources, pluginSources]);
    return { ...sources, sourceIds };
}

/** A catalog's name, from every catalog the Account holds (a failed source may not serve this page's kind). */
export function useSourceCatalogOf(sources: readonly RegistrySourceDescriptorV1[]): SourceCatalog {
    return React.useMemo(() => ({ sources, sourceTitle: (sourceId: string) =>
        sources.find(source => source.id === sourceId)?.title ?? t('capabilities.store.unnamedCatalog') }), [sources]);
}

/** Route-backed directory entry; invalid conditions retain their clear/recovery surface. */
export function StoreDirectory(props: Omit<StoreSearchProps, 'draft' | 'initialQuery' | 'initialFilters'> & Readonly<{
    unavailable: React.ReactNode;
}>): React.ReactNode {
    const directory = useStoreDirectoryState();
    if (!directory.state) return props.unavailable;
    return <StoreSearch {...props} draft={{ ...directory.state,
        setQuery: directory.setQuery, setFilters: directory.setFilters }} />;
}

/** Data/control composition only. S40-UI supplies the shared Collection and all visual slots. */
export function StoreSearch(props: StoreSearchProps): React.ReactNode {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = props.lifetime ?? activeLifetime;
    const key = lifetime ? JSON.stringify([lifetime.scope.serverId, lifetime.scope.accountId]) : 'unavailable';
    return <StoreSearchScope key={key} {...props} demand={{ presented: props.demand.presented && !!lifetime?.isCurrent() }} />;
}

function StoreSearchScope(props: StoreSearchProps): React.ReactNode {
    const [localQuery, setLocalQuery] = React.useState(props.initialQuery ?? '');
    const [localFilters, setLocalFilters] = React.useState<SettingsCollectionFilter>(props.initialFilters ?? {});
    const { query, setQuery, filters, setFilters } = props.draft ?? {
        query: localQuery, setQuery: setLocalQuery, filters: localFilters, setFilters: setLocalFilters,
    };
    const scope = props.lifetime?.scope;
    const sources = useStoreDirectorySources(filters, props.demand.presented, props.sourceIds, scope);
    const { sourceIds } = sources;
    const catalog = useSourceCatalogOf(sources.sources);
    const kinds = React.useMemo(() => {
        const matchesKind = compileStoreDemandMatcher(filters, ['kind']);
        const allowsNullSource = sourceIds === undefined && storeDemandMatches(filters, { source: null });
        return STORE_BROWSE_KIND_ORDER.filter(kind => (!props.kind || props.kind === kind) && matchesKind({ kind: [kind] })
            && (kind !== 'provider' && kind !== 'software' || allowsNullSource));
    }, [props.kind, filters.kind, filters.source, sourceIds]);
    const input = React.useMemo<StoreListInput>(() => ({ query, sourceIds, softwareTarget: props.softwareTarget, scope, interactiveSearch: true }),
        [query, sourceIds, props.softwareTarget, scope]);
    const render = (lists: StoreSearchLists) => <StoreSearchResults {...props} query={query} setQuery={setQuery}
        draft={{ filters, setFilters }} lists={lists} catalog={catalog}
        corpusIncomplete={sources.loading || !sources.hasValue || sources.error !== null} />;

    // Only demanded kinds mount. Explicit all-kind search uses these fixed leaves, never runtime hook dispatch.
    // The kinds nest so one commit carries a kind's publication to the results. A sibling-leaf store that the
    // results read was measured live (P03-UI-B/STORE after4): every publication became a second commit, 10.5 → 16.7
    // commits and 5.5k → 6.7k renders per keystroke, so the nesting stays and the results below keep their identities.
    const library = STORE_LIBRARY_KINDS.reduceRight<(lists: StoreSearchLists) => React.ReactNode>((next, kind) => lists => kinds.includes(kind)
        ? <StoreLibraryKindList key={kind} kind={kind} input={input} demand={props.demand}>{list => next({ ...lists, [kind]: list })}</StoreLibraryKindList>
        : next(lists), render);
    const software = (lists: StoreSearchLists) => kinds.includes('software')
        ? <StoreSoftwareKind input={input} demand={props.demand}>{list => library({ ...lists, software: list })}</StoreSoftwareKind> : library(lists);
    const plugin = (lists: StoreSearchLists) => kinds.includes('plugin')
        ? <StorePluginKind input={input} demand={props.demand}>{list => software({ ...lists, plugin: list })}</StorePluginKind> : software(lists);
    const provider = (lists: StoreSearchLists) => kinds.includes('provider')
        ? <StoreProviderKind input={input} demand={props.demand}>{list => plugin({ ...lists, provider: list })}</StoreProviderKind> : plugin(lists);
    const agent = (lists: StoreSearchLists) => kinds.includes('agent')
        ? <StoreAgentKind input={input} demand={props.demand}>{list => provider({ ...lists, agent: list })}</StoreAgentKind> : provider(lists);
    const skill = (lists: StoreSearchLists) => kinds.includes('skill')
        ? <StoreSkillKind input={input} demand={props.demand}>{list => agent({ ...lists, skill: list })}</StoreSkillKind> : agent(lists);
    const mcp = (lists: StoreSearchLists) => kinds.includes('mcpServer')
        ? <StoreMcpKind input={input} demand={props.demand}>{list => skill({ ...lists, mcpServer: list })}</StoreMcpKind> : skill(lists);
    const browserExtension = (lists: StoreSearchLists) => kinds.includes('browserExtension')
        ? <StoreBrowserExtensionKind input={input} demand={props.demand}>{list => mcp({ ...lists, browserExtension: list })}</StoreBrowserExtensionKind> : mcp(lists);
    const starter = (lists: StoreSearchLists) => kinds.includes('starter')
        ? <StoreStarterKind input={input} demand={props.demand}>{list => app({ ...lists, starter: list })}</StoreStarterKind> : app(lists);
    const app = (lists: StoreSearchLists) => kinds.includes('app')
        ? <StoreAppKind input={input} demand={props.demand}>{list => theme({ ...lists, app: list })}</StoreAppKind> : theme(lists);
    const pet = (lists: StoreSearchLists) => kinds.includes('pet')
        ? <StorePetKind input={input} demand={props.demand}>{list => browserExtension({ ...lists, pet: list })}</StorePetKind> : browserExtension(lists);
    const theme = (lists: StoreSearchLists) => kinds.includes('theme')
        ? <StoreThemeKind input={input} demand={props.demand}>{list => pet({ ...lists, theme: list })}</StoreThemeKind> : pet(lists);
    const workflow = (lists: StoreSearchLists) => kinds.includes('workflow')
        ? <StoreWorkflowKind input={input} demand={props.demand}>{list => starter({ ...lists, workflow: list })}</StoreWorkflowKind> : starter(lists);
    const designSystem = (lists: StoreSearchLists) => kinds.includes('designSystem')
        ? <StoreDesignSystemKind input={input} demand={props.demand}>{list => workflow({ ...lists, designSystem: list })}</StoreDesignSystemKind> : workflow(lists);
    const designTemplate = (lists: StoreSearchLists) => kinds.includes('designTemplate')
        ? <StoreDesignTemplateKind input={input} demand={props.demand}>{list => designSystem({ ...lists, designTemplate: list })}</StoreDesignTemplateKind> : designSystem(lists);
    return kinds.includes('asset')
        ? <StoreAssetKind input={input} demand={props.demand}>{list => designTemplate({ asset: list })}</StoreAssetKind>
        : designTemplate({});
}

function StoreSearchResults(props: Omit<StoreSearchProps, 'draft'> & Readonly<{
    lists: StoreSearchLists;
    catalog: SourceCatalog;
    query: string;
    setQuery: (query: string) => void;
    draft: NonNullable<Parameters<typeof useSettingsColumnFilter<StoreColumnField>>[0]['draft']>;
    corpusIncomplete: boolean;
}>): React.ReactNode {
    const { lists } = props;
    const rows = React.useMemo<readonly StoreSearchRow[]>(() => [
        ...(lists.asset?.items.map(item => ({ kind: 'asset' as const, summary: storeKinds.asset.summary(item) })) ?? []),
        ...(lists.designTemplate?.items.map(item => ({ kind: 'designTemplate' as const, summary: storeKinds.designTemplate.summary(item) })) ?? []),
        ...(lists.designSystem?.items.map(item => ({ kind: 'designSystem' as const, summary: storeKinds.designSystem.summary(item) })) ?? []),
        ...(lists.workflow?.items.map(item => ({ kind: 'workflow' as const, summary: storeKinds.workflow.summary(item) })) ?? []),
        ...(lists.starter?.items.map(item => ({ kind: 'starter' as const, summary: storeKinds.starter.summary(item) })) ?? []),
        ...(lists.app?.items.map(item => ({ kind: 'app' as const, summary: storeKinds.app.summary(item) })) ?? []),
        ...(lists.theme?.items.map(item => ({ kind: 'theme' as const, summary: storeKinds.theme.summary(item) })) ?? []),
        ...(lists.pet?.items.map(item => ({ kind: 'pet' as const, summary: storeKinds.pet.summary(item) })) ?? []),
        ...(lists.browserExtension?.items.map(item => ({ kind: 'browserExtension' as const, summary: storeKinds.browserExtension.summary(item) })) ?? []),
        ...(lists.mcpServer?.items.map(item => ({ kind: 'mcpServer' as const, summary: storeKinds.mcpServer.summary(item) })) ?? []),
        ...(lists.skill?.items.map(item => ({ kind: 'skill' as const, summary: storeKinds.skill.summary(item) })) ?? []),
        ...(lists.agent?.items.map(item => ({ kind: 'agent' as const, summary: storeKinds.agent.summary(item) })) ?? []),
        ...(lists.provider?.items.map(item => ({ kind: 'provider' as const, summary: storeKinds.provider.summary(item) })) ?? []),
        ...(lists.plugin?.items.map(item => ({ kind: 'plugin' as const, summary: storeKinds.plugin.summary(item) })) ?? []),
        ...(lists.software?.items.map(item => ({ kind: 'software' as const, summary: storeKinds.software.summary(item) })) ?? []),
        ...STORE_LIBRARY_KINDS.flatMap(kind => lists[kind]?.items.map(item => ({ kind, summary: storeKinds[kind].summary(item) })) ?? []),
    ].map(row => ({ ...row, key: JSON.stringify([row.kind, row.summary.key]) })),
    [lists.asset?.items, lists.designTemplate?.items, lists.designSystem?.items, lists.workflow?.items, lists.starter?.items, lists.app?.items, lists.theme?.items, lists.pet?.items, lists.browserExtension?.items, lists.mcpServer?.items, lists.skill?.items, lists.agent?.items, lists.provider?.items, lists.plugin?.items, lists.software?.items, ...STORE_LIBRARY_KINDS.map(kind => lists[kind]?.items)]);
    const curation = props.curation ?? EMPTY_CURATION;
    const facts = React.useMemo(() => storeRowFacts(rows, curation, props.curationComplete === true),
        [rows, curation, props.curationComplete]);
    const incomplete = props.corpusIncomplete || Object.values(lists).some(list => list.loading || list.stale || list.hasNextPage
        || 'error' in list && list.error !== null
        || 'pages' in list && list.pages.some(page => page.status.state !== 'ok')
        || 'sourceStatuses' in list && list.sourceStatuses.some(source => source.freshness !== 'fresh'));
    const filter = useSettingsColumnFilter({ column: 'store', presented: props.demand.presented,
        testIDPrefix: 'store.filter', adapter: storeColumnAdapter, fields: props.fields, facts,
        draft: props.draft, search: { value: props.query, set: props.setQuery }, corpusCoverage: incomplete ? 'partial' : 'complete',
        ...(props.statedFields ? { statedFields: props.statedFields } : {}) });
    // Derived from the held rows and the conditions only: a kind's loading publication (two per kind per keystroke)
    // hands the page the same rows, so the sections and the directory below keep theirs instead of re-rendering.
    const { matches } = filter;
    // Each kind keeps its item objects across an equal answer, so an unchanged result set is the same refs in the same
    // order: hand back the held array then, even when a fetched page around them was rebuilt.
    const heldRefs = React.useRef<StoreSearchState['rows']>([]);
    const visibleRefs = React.useMemo(() => {
        const next = rows.filter(row => matches(row.key)).map(row => row.summary.ref);
        const held = heldRefs.current;
        return next.length === held.length && next.every((ref, index) => ref === held[index]) ? held : next;
    }, [rows, matches]);
    heldRefs.current = visibleRefs;
    const projections = React.useMemo(() => new Map(rows.map(row => [row.summary.ref, row])), [rows]);
    return props.children({ rows: visibleRefs, projections, lists, query: props.query, setQuery: props.setQuery, filter, catalog: props.catalog });
}
