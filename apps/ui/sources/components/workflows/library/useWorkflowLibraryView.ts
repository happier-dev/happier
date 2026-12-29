import * as React from 'react';
import { groupArtifactsByOwner } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useArtifactOwnerFilter } from '@/components/artifacts/owner/useArtifactOwnerFilter';
import type { WorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows';
import { getBuiltinWorkflowCatalogV1, type BuiltinWorkflowCatalogEntryV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { workflowDefinitionPreviewReviewScopesV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { hasWorkingWorkflowLibraryRun } from './workflowRunStrip';
import { useWorkflowDefinitionLibrary, type WorkflowLibraryDefinition } from './workflowLibraryReads';
import { useWorkflowLibrarySummaries, useWorkflowAutomationSummaries, useWorkflowTestRunSummaries, type WorkflowLibraryRunSummary, type WorkflowTestRunStop } from './useWorkflowLibrarySummaries';
import { projectWorkflowLibraryRecords, readHostedViewTitleArtifactId, type WorkflowLibraryRecordRow } from './workflowLibraryCollection';
import { useWorkflowSections } from './useWorkflowSections';
import { useWorkflowTriggerSets } from '../triggers/useWorkflowTriggerSets';
import { accountWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerQuery';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { splitLibraryDefinitions } from '../column/workflowsColumnModel';
import type { WorkflowLibraryView } from '@happier-dev/protocol/actions/scopeActionFamily';
import { useActiveServerAccountScopeLifetime, useAuthoringMemoryField, useProjectAccountRows } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import { useWorkflowProjectGroupDisplay } from './workflowLibraryProjectGroups';
import { registerWorkflowViewScopeActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { compileWorkflowListFilterV1, DEFAULT_WORKFLOW_LIST_FILTER_V1, WorkflowListFilterPatchV1Schema,
    workflowListFilterFieldsV1, type WorkflowListFilterV1, type WorkflowListFilterFactsV1 } from '@happier-dev/protocol/workflows/listing/workflowListFilterV1';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { getUnsupportedEntityFilterFieldsV1 } from '@happier-dev/protocol/collections/filter/fieldRegistryV1';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import { createCollectionSpaceDraftStore, useCollectionSpaceFilter } from '@/components/ui/lists/collection/useCollectionSpaceFilter';
import { t, tLoose, usePreferredLanguage } from '@/text';
import { normalizeNonEmptyString } from '@/utils/strings/normalizeNonEmptyString';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';

export type { WorkflowLibraryView } from '@happier-dev/protocol/actions/scopeActionFamily';

export type WorkflowLibraryRow = WorkflowLibraryRecordRow | Readonly<{
    key: string;
    group: 'fromPlugins';
    plugin: WorkflowPluginSourceV1;
    /** A missing value leaves the start unknown until Account trigger membership is read. */
    triggers?: readonly WorkflowTriggerSetV1['triggers'][number][];
}>
    /** Protocol's built-ins are filter rows like the others (R8-7); their sections render them, not the Collection. */
    | Readonly<{ key: string; group: 'builtin'; entry: BuiltinWorkflowCatalogEntryV1 }>;
export const workflowLibraryRowTitle = (row: WorkflowLibraryRow) => row.group === 'fromPlugins' ? row.plugin.title
    : row.group === 'builtin' ? tLoose(row.entry.titleKey) : row.name;

/** A definition no Account trigger or library run belongs to (a built-in or example): only its shape is a fact. */
function workflowDefinitionFilterFacts(definition: Pick<WorkflowDefinitionV1, 'blocks'>): WorkflowListFilterFactsV1 {
    return { triggered: false, running: false, hunts: workflowDefinitionPreviewReviewScopesV1(definition.blocks).includes('repository') };
}

/** Adapt only facts already admitted by the library and its shared summary owner. */
export function workflowLibraryRowFilterFacts(row: WorkflowLibraryRow | Readonly<{ key: string; group: 'library' | 'sharedWithYou'; definition: WorkflowLibraryDefinition }>, summaries: ReadonlyMap<string, WorkflowLibraryRunSummary> | null): WorkflowListFilterFactsV1 {
    if (row.group === 'builtin') return workflowDefinitionFilterFacts(row.entry.definition);
    if (row.group === 'fromPlugins') {
        const { triggered, ...definition } = workflowDefinitionFilterFacts(row.plugin.definition);
        return row.triggers === undefined ? definition : { ...definition, triggered: row.triggers.length > 0 };
    }
    if ('accountTrigger' in row) {
        const lastRun = row.lastRunSummary?.lastRun;
        return {
            triggered: row.accountTrigger.triggers.length > 0,
            ...(row.accountTrigger.target?.kind === 'inline'
                ? { hunts: workflowDefinitionPreviewReviewScopesV1(row.accountTrigger.target.definition.blocks).includes('repository') } : {}),
            ...(row.lastRunSummary ? { running: hasWorkingWorkflowLibraryRun({ recent: lastRun ? [{ ...lastRun, runId: lastRun.id }] : [] }) } : {}),
        };
    }
    const summary = summaries?.get(row.definition.definitionId);
    return {
        ...(row.definition.contentStatus === 'available' && row.definition.previewReviewScopes !== undefined
            ? { hunts: row.definition.previewReviewScopes.includes('repository') } : {}),
        ...(row.definition.contentStatus === 'available' && row.definition.triggerSummaryErrorCode === undefined
            ? { triggered: row.definition.triggers.length > 0 } : {}),
        ...(summary ? { running: hasWorkingWorkflowLibraryRun(summary) } : {}),
    };
}

/** Every other summary keeps its identity, so only the rows of stopped tests draw again. */
function withWorkflowTestRunStops(summaries: ReadonlyMap<string, WorkflowLibraryRunSummary> | null, stops: ReadonlyMap<string, WorkflowTestRunStop> | null) {
    if (!summaries || !stops?.size) return summaries;
    return new Map([...summaries].map(([id, summary]) => [id, !summary.recent.some(run => stops.has(run.runId)) ? summary : { ...summary,
        recent: summary.recent.map(run => {
            const { errorCode, failedStepTitle } = stops.get(run.runId) ?? {};
            return { ...run, ...(errorCode ? { errorCode } : {}), ...(failedStepTitle ? { failedStepTitle } : {}) };
        }) }]));
}

function resolveLibraryViews(rows: readonly WorkflowLibraryRow[], summaries: ReadonlyMap<string, WorkflowLibraryRunSummary> | null) {
    let triggered = false;
    let running = false;
    let hunts = false;
    for (const row of rows) {
        const facts = workflowLibraryRowFilterFacts(row, summaries);
        triggered ||= facts.triggered === true;
        running ||= facts.running === true;
        hunts ||= facts.hunts === true;
    }
    return ['all', ...(triggered ? ['triggered' as const] : []), ...(running ? ['running' as const] : []), ...(hunts ? ['hunts' as const] : [])] satisfies WorkflowLibraryView[];
}

const ACCOUNT_ALL = { scope: 'account_all' } as const;
const EMPTY_CATALOG_TRIGGERS: readonly WorkflowTriggerSetV1['triggers'][number][] = Object.freeze([]);
const DEMANDED = { demanded: true } as const;
const UNDEMANDED = { demanded: false } as const;
const UNOBSERVED = { demanded: false, observed: false } as const;
const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const EMPTY_SPLIT: ReturnType<typeof splitLibraryDefinitions> = Object.freeze({
    library: Object.freeze([]),
    sharedWithYou: Object.freeze([]),
    fromPlugins: Object.freeze([]),
});
const EMPTY_RECORD_ROWS: readonly WorkflowLibraryRecordRow[] = Object.freeze([]);
const EMPTY_LIBRARY_ROWS: readonly WorkflowLibraryRow[] = Object.freeze([]);
const EMPTY_PROJECT_MAP: ReadonlyMap<string, Readonly<{ key: string; title: string }>> = new Map();
const DEFAULT_LIBRARY_VIEWS: readonly WorkflowLibraryView[] = Object.freeze(['all']);
const EMPTY_VISIBLE_KEY_SET: ReadonlySet<string> = new Set();
const EMPTY_FILTER_RESULT: EntityListFilterResultV1 = Object.freeze({ matchedCount: 0, coverage: 'unavailable' });
const EMPTY_FILTER_STATE = Object.freeze({
    visibleKeys: EMPTY_STRING_IDS,
    visibleKeySet: EMPTY_VISIBLE_KEY_SET,
    filterResult: EMPTY_FILTER_RESULT,
});

export type UseWorkflowLibraryViewOptions = Readonly<{
    enabled?: boolean;
    projectGrouping?: boolean;
    focused?: boolean;
}>;

/** The one Workflow draft every mounted library list narrows through (column and library home, R8-7). */
const workflowLibraryDraft = createCollectionSpaceDraftStore<'workflow'>();

/**
 * The Workflow library's rows and their one filter controller: saved, shared, plugin and built-in workflows
 * narrowed by the selected space, its added conditions and the free-text search. The Workflows column and
 * the library home both read it; presented columns and focused homes answer the same Workflow scope Actions.
 */
export function useWorkflowLibraryView(presented: boolean, observesSummaries = true, options?: UseWorkflowLibraryViewOptions) {
    const enabled = options?.enabled !== false;
    const projectGrouping = options?.projectGrouping ?? true;
    const activePresentation = enabled && presented;
    const activeFocus = activePresentation && options?.focused !== false;
    const language = usePreferredLanguage();
    // Hidden, the library releases its demand but keeps its last-good rows: a hidden list that
    // returns shows them as they stood rather than rebuilding every row (P03-TAB-CONTENT-2 W6).
    const demand = activePresentation ? DEMANDED : UNDEMANDED;
    const libraryRef = React.useRef<ReturnType<typeof useWorkflowDefinitionLibrary> | undefined>(undefined);
    const library = retainShallow(libraryRef.current, useWorkflowDefinitionLibrary({ ...demand, enabled }));
    libraryRef.current = library;
    const accountWorkflowsRef = React.useRef<ReturnType<typeof useWorkflowTriggerSets> | undefined>(undefined);
    const accountWorkflows = retainShallow(accountWorkflowsRef.current, useWorkflowTriggerSets(enabled ? ACCOUNT_ALL : null, undefined, demand));
    accountWorkflowsRef.current = accountWorkflows;
    const split = React.useMemo(() => enabled ? splitLibraryDefinitions(library.definitions, library.pluginWorkflows) : EMPTY_SPLIT,
        [enabled, library.definitions, library.pluginWorkflows]);
    // Hold summary demand until both library and Account inventory legs leave initial loading so
    // cold /workflows loads coalesce source and automation demands into one combined NDP-06 POST.
    const savedLibraryIncomplete = library.status === 'loading' || library.hasMore;
    const inventoryPending = library.status === 'loading' || accountWorkflows.status === 'loading';
    // The same per-definition summary read for every reader (one request owner, shared demand).
    const summaryIds = React.useMemo(() => enabled ? [...split.library, ...split.sharedWithYou].map((definition) => definition.definitionId) : EMPTY_STRING_IDS,
        [enabled, split.library, split.sharedWithYou]);
    const summaryObservation = enabled && observesSummaries ? (activePresentation && !inventoryPending ? DEMANDED : UNDEMANDED) : UNOBSERVED;
    const sourceSummaries = useWorkflowLibrarySummaries(summaryIds, summaryObservation);
    // Which saved Runs are a test's or a suite's is known here; those that failed also say why.
    const stoppedTestRunIds = React.useMemo(() => [...split.library, ...split.sharedWithYou].flatMap(definition =>
        definition.contentStatus === 'available' && (definition.purpose === 'test' || definition.purpose === 'suite')
            ? (sourceSummaries.summaries?.get(definition.definitionId)?.recent ?? []).flatMap(run => run.state === 'failed' ? [run.runId] : []) : []),
        [sourceSummaries.summaries, split.library, split.sharedWithYou]);
    const { summaries: testRuns } = useWorkflowTestRunSummaries(stoppedTestRunIds, summaryObservation);
    const summaries = React.useMemo(() => withWorkflowTestRunStops(sourceSummaries.summaries, testRuns), [sourceSummaries.summaries, testRuns]);
    const automationIds = React.useMemo(() => enabled ? accountWorkflows.sets.map(set => set.automationId) : EMPTY_STRING_IDS,
        [enabled, accountWorkflows.sets]);
    const automationSummaries = useWorkflowAutomationSummaries(automationIds, summaryObservation);
    const lifetime = useActiveServerAccountScopeLifetime();
    const hostedViewArtifactIds = React.useMemo(() => enabled ? [...new Set(accountWorkflows.sets.flatMap(set => {
        const id = readHostedViewTitleArtifactId(set);
        return id === undefined ? [] : [id];
    }))] : EMPTY_STRING_IDS, [enabled, accountWorkflows.sets]);
    const artifactTitles = useArtifactTitleProjections(lifetime?.scope ?? null, hostedViewArtifactIds, activePresentation);
    const hostedViewTitles = React.useMemo(() => new Map(hostedViewArtifactIds.flatMap((id, index) => {
        const title = normalizeNonEmptyString(artifactTitles[index]);
        return title ? [[id, title] as const] : [];
    })), [artifactTitles, hostedViewArtifactIds]);
    const previousRecords = React.useRef<Readonly<{
        lifetime: ServerAccountScopeLifetime | null;
        rows: readonly WorkflowLibraryRecordRow[];
    }> | null>(null);
    const records = React.useMemo(() => {
        if (!enabled) return EMPTY_RECORD_ROWS;
        const previous = previousRecords.current?.lifetime === lifetime ? previousRecords.current.rows : undefined;
        const rows = projectWorkflowLibraryRecords({ serverId: lifetime?.scope.serverId, definitions: split, accountTriggers: accountWorkflows.sets,
            summaries, automationSummaries: automationSummaries.summaries, hostedViewTitles, savedLibraryIncomplete, inventoryPending, previous });
        previousRecords.current = { lifetime, rows };
        return rows;
    },
        [enabled, lifetime, split, accountWorkflows.sets, summaries, automationSummaries.summaries, hostedViewTitles, savedLibraryIncomplete, inventoryPending, language]);
    const ownerGroups = React.useMemo(() => groupArtifactsByOwner(records.filter(row => 'definition' in row), row => ({
        teamId: row.definition.owner?.kind === 'team' ? row.definition.owner.teamId : null,
        teamName: row.definition.ownerDisplayName, yours: row.group === 'library',
    })), [records, language]);
    const { owner, picker: ownerFilter } = useArtifactOwnerFilter(ownerGroups, 'workflows.ownerFilter');
    const ownerKeys = React.useMemo(() => owner ? new Set(ownerGroups.find(group => group.key === owner)?.items.map(row => row.key)) : null,
        [owner, ownerGroups]);
    const libraryRows = React.useMemo(() => records.filter(row => row.group === 'library'), [records]);
    const libraryCount = libraryRows.length;
    const workflowSections = useWorkflowSections(activePresentation, lifetime, summaryIds);
    const census = useProjectAccountRows();
    const projectDisplay = useWorkflowProjectGroupDisplay(census, activePresentation && projectGrouping);
    const placements = useAuthoringMemoryField('workflowProjectTargetsByDefinitionId');
    const projectsByWorkflow = React.useMemo(() => {
        if (!enabled || !projectGrouping) return EMPTY_PROJECT_MAP;
        const resolve = census?.sessionProjectKeyResolver;
        if (!lifetime || !census || !resolve || census.coverage !== 'complete' || !projectDisplay) return EMPTY_PROJECT_MAP;
        const result = new Map<string, { key: string; title: string }>();
        for (const { key } of records) {
            const placement = placements[key];
            // A saved cloud computer belongs to no Project.
            if (placement?.machineId === undefined) continue;
            const association = resolve({
                machineId: placement.machineId,
                path: placement.directory,
                workspaceId: placement.workspaceRefId,
            }, lifetime.scope.serverId);
            if (association.kind !== 'resolved') continue;
            const projectKey = projectGroupIdentityKey(association.projectKey);
            const title = projectDisplay.get(projectKey)?.title;
            if (title) result.set(key, { key: projectKey, title });
        }
        return result;
    }, [enabled, projectGrouping, lifetime, census, placements, projectDisplay, records]);
    const setsByDefinition = React.useMemo(() => {
        const byDefinition = new Map<string, WorkflowTriggerSetV1[]>();
        for (const set of accountWorkflowTriggerSets(accountWorkflows.sets)) {
            if (set.target?.kind !== 'workflow') continue;
            const existing = byDefinition.get(set.target.ref);
            if (existing) existing.push(set);
            else byDefinition.set(set.target.ref, [set]);
        }
        return byDefinition;
    }, [accountWorkflows.sets]);
    const accountTriggersReady = accountWorkflows.status === 'ready';
    const rows = React.useMemo((): readonly WorkflowLibraryRow[] => enabled ? [
        ...records,
        ...split.fromPlugins.map(plugin => {
            const sets = setsByDefinition.get(plugin.workflow);
            const triggers = sets?.flatMap(set => set.triggers);
            return {
                key: plugin.workflow, group: 'fromPlugins' as const, plugin,
                triggers: triggers?.length ? triggers : accountTriggersReady ? EMPTY_CATALOG_TRIGGERS : undefined,
            };
        }),
        ...getBuiltinWorkflowCatalogV1().map(entry => ({ key: entry.id, group: 'builtin' as const, entry })),
    ] : EMPTY_LIBRARY_ROWS, [enabled, records, split.fromPlugins, setsByDefinition, accountTriggersReady]);
    const libraryRowCount = enabled ? rows.length - getBuiltinWorkflowCatalogV1().length : 0;
    const sourceCoverage: EntityListFilterResultV1['coverage'] = !enabled ? 'unavailable'
        : inventoryPending && libraryRowCount === 0 ? 'unavailable'
        : library.hasMore || library.status !== 'loaded' || accountWorkflows.status !== 'ready' ? 'partial' : 'complete';
    const libraryIsEmpty = enabled && libraryRowCount === 0 && sourceCoverage === 'complete';
    const binding = useCollectionSpaceFilter('workflow', { lifetime,
        defaultName: t('sessionsList.spacesAllWorkflows'), defaultFilter: DEFAULT_WORKFLOW_LIST_FILTER_V1, draft: workflowLibraryDraft });
    const { filters, searchQuery } = binding;
    const selectedSpaceId = binding.selectedSpaceId;
    const offeredViews = React.useMemo(() => enabled ? resolveLibraryViews(rows, summaries) : DEFAULT_LIBRARY_VIEWS, [enabled, rows, summaries]);
    const match = React.useMemo(() => enabled ? compileWorkflowListFilterV1(filters) : () => 'unavailable' as const, [enabled, filters]);
    const needle = searchQuery.trim().toLocaleLowerCase();
    const { visibleKeys, visibleKeySet, filterResult } = React.useMemo(() => {
        if (!enabled) return EMPTY_FILTER_STATE;
        const visibleKeySet = new Set<string>();
        let unavailable = !binding.spacesReady || !binding.bound;
        for (const row of binding.bound ? rows : []) {
            if (ownerKeys !== null && !ownerKeys.has(row.key)) continue;
            if (needle.length > 0 && !workflowLibraryRowTitle(row).toLocaleLowerCase().includes(needle)) continue;
            const result = match(workflowLibraryRowFilterFacts(row, summaries));
            if (result === 'match') visibleKeySet.add(row.key);
            else if (result === 'unavailable') unavailable = true;
        }
        const coverage = unavailable ? visibleKeySet.size ? 'partial' : 'unavailable' : sourceCoverage;
        const filterResult: EntityListFilterResultV1 = { matchedCount: visibleKeySet.size, coverage };
        return { visibleKeys: [...visibleKeySet], visibleKeySet, filterResult };
    }, [enabled, binding.spacesReady, binding.bound, match, needle, ownerKeys, rows, sourceCoverage, summaries]);
    const hasActiveFilter = needle.length > 0 || ownerKeys !== null || workflowListFilterFieldsV1.some(field => field.isActive(filters));
    const filteredToNoMatches = hasActiveFilter && visibleKeys.length === 0 && !inventoryPending;
    const filter = React.useCallback((row: WorkflowLibraryRow) => visibleKeySet.has(row.key), [visibleKeySet]);
    const isVisible = React.useCallback((key: string) => visibleKeySet.has(key), [visibleKeySet]);
    // Examples are not library rows (their catalog loads in its own section): the same view narrows them by their definition.
    const isDefinitionVisible = React.useCallback((definition: Pick<WorkflowDefinitionV1, 'blocks'>) => ownerKeys === null && binding.bound
        && match(workflowDefinitionFilterFacts(definition)) === 'match', [binding.bound, match, ownerKeys]);
    const visibleLibraryRows = React.useMemo(() => enabled ? libraryRows.filter(row => visibleKeySet.has(row.key)) : EMPTY_RECORD_ROWS, [enabled, libraryRows, visibleKeySet]);
    const update = React.useCallback((patch: Readonly<{ filters?: Partial<WorkflowListFilterV1>; searchQuery?: string }>): boolean => {
        const nextFilters = patch.filters ? WorkflowListFilterPatchV1Schema.safeParse(patch.filters) : null;
        if (nextFilters && (!nextFilters.success || getUnsupportedEntityFilterFieldsV1(workflowListFilterFieldsV1, { ...DEFAULT_WORKFLOW_LIST_FILTER_V1, ...nextFilters.data }, 'list').length > 0)) return false;
        return binding.update({ ...(nextFilters?.success ? { filters: nextFilters.data } : {}), searchQuery: patch.searchQuery });
    }, [binding.update]);
    const reset = binding.reset;
    const setView = React.useCallback((view: WorkflowLibraryView) => { update({ filters: { view } }); }, [update]);
    const setSearchQuery = React.useCallback((searchQuery: string) => { update({ searchQuery }); }, [update]);
    const candidateController = React.useMemo(() => ({
        kind: 'library' as const,
        lifetime,
        focused: activeFocus,
        filters,
        selectedSpaceId,
        spaces: binding.spaces,
        selectedSpace: binding.selectedSpace,
        activeSpace: binding.activeSpace,
        spacesEnabled: binding.spacesEnabled,
        spacesReady: binding.spacesReady,
        spaceSettingsScope: binding.spaceSettingsScope,
        view: filters.view,
        searchQuery,
        offeredViews,
        visibleKeys,
        hasActiveFilter,
        filteredToNoMatches,
        filterResult,
        filter,
        isVisible,
        isDefinitionVisible,
        needle,
        update,
        setFilters: binding.setFilters,
        reset,
        setView,
        setSearchQuery,
        library,
        split,
        rows,
        projectsByWorkflow,
        workflowSections,
        summaries,
        sourceSummaries,
        accountWorkflows,
        setsByDefinition,
        automationSummaries,
        libraryRows,
        libraryCount,
        visibleLibraryRows,
        ownerGroups,
        ownerFilter,
        libraryCoverage: sourceCoverage,
        libraryIsEmpty,
        inventoryPending,
    }), [
        accountWorkflows, activeFocus, automationSummaries, binding.activeSpace, binding.selectedSpace,
        binding.setFilters, binding.spaceSettingsScope, binding.spaces, binding.spacesEnabled, binding.spacesReady,
        filter, filteredToNoMatches, filterResult, filters, hasActiveFilter, inventoryPending, isDefinitionVisible, isVisible, library, libraryCount, libraryIsEmpty,
        libraryRows, lifetime, needle, offeredViews, ownerFilter, ownerGroups, projectsByWorkflow, reset, rows, searchQuery,
        selectedSpaceId, setSearchQuery, setsByDefinition, setView, sourceCoverage, sourceSummaries, split, summaries, update,
        visibleKeys, visibleLibraryRows, workflowSections,
    ]);
    const controllerRef = React.useRef<typeof candidateController | undefined>(undefined);
    const controller = retainShallow(controllerRef.current, candidateController);
    controllerRef.current = controller;
    const latest = React.useRef(controller);
    React.useLayoutEffect(() => { latest.current = controller; });
    React.useEffect(() => activeFocus && lifetime?.isCurrent()
        ? registerWorkflowViewScopeActionOwner(() => latest.current) : undefined, [activeFocus, lifetime]);
    return controller;
}

export type WorkflowLibraryViewController = ReturnType<typeof useWorkflowLibraryView>;
