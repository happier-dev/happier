import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readUsageProjectOptionTitles, readUsageProjectScopeMachines,
    readUsageScopeOptions, usageUnnamedProjectTitle } from '@happier-dev/protocol/usage/usageFilterOptions';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { useActiveMachineNameInventory } from '@/sync/domains/state/storage';
import { getMachineDisplayName, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { t } from '@/text';
import type { UsageWidgetPageContextState } from './useUsageWidgetPageContext';
import { toggleUsageScopeSelection, type UsageWidgetPageScope } from './usageWidgetPageContext';
import { usageSourceAgentId } from '@/sync/domains/usage/usageLabels';
import { readUsageCoverageGaps, useUsageProjectAnchorOf, useUsageProjectChoiceMachineNames, useUsageProjectOptionFacts, usageMachinePlace, usageAgentTitle, usageSourceTitle, usageCoverageSummary } from './widgets/usageBodyKit';
import { useUsageWidgetBatchInventorySelection } from './widgets/usageWidgetBatch';
import { readUsageAppCallsEnvironmentIds, usageAppCallsSourceId } from '@/sync/domains/usage/usageAppCallsSource';
import type { UsageAppEnvironment } from '@/sync/api/account/usageAppCallsAccounting';

export const USAGE_SCOPE_FILTER_ALL = '\u0000all';
// UI option only; persisted scope keeps every original Project key in the group.
const UNNAMED_PROJECT_OPTION = '\u0000unnamed-projects';
type ScopeField = 'sources' | 'agents' | 'machines' | 'projects' | 'environments';
const FIELD_TITLE = { sources: 'usage.board.page.filterSources', agents: 'usage.board.page.filterAgents',
    machines: 'usage.board.page.filterMachines', projects: 'usage.board.page.filterProjects',
    environments: 'usage.board.page.filterEnvironments' } as const;
/** The Sources chooser's exclusive "Show" choice (D33): Agents or Your apps, never both. */
export const USAGE_SOURCES_SHOW_AGENTS = '\u0000show:agents';
export const USAGE_SOURCES_SHOW_APPS = '\u0000show:apps';

/** A scope narrows the page while it names a choice, or while Sources shows Your apps instead of the default Agents. */
export function isUsageScopeFilterNarrowed(filter: Pick<UsageWidgetPageFilter, 'selected' | 'shown'>): boolean {
    return filter.selected.length > 0 || filter.shown === 'apps';
}
/** Clear (lab d2filter-ON) puts every scope back to the page's default in one write, a linked Session included. */
export function clearedUsageScope(): Partial<UsageWidgetPageScope> {
    return { sources: [], agents: [], machines: [], projects: [], session: null };
}
/** Clear's published page command, beside the scope choices' own. */
export const USAGE_SCOPE_CLEAR_COMMAND = { field: 'scope', id: 'clear' } as const;
/** The account page's one-press way back from a Session link to every Session (its tinted chip's ×). */
export const USAGE_SESSION_CLEAR_COMMAND = { field: 'session', id: 'clear' } as const;

/** A choice's name starts a line: source names are composed for mid-sentence use ("usage · Claude"). */
function sentenceCase(text: string): string {
    return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

export type UsageWidgetPageFilter = Readonly<{
    field: ScopeField;
    title: string;
    selected: readonly string[];
    /** `agentId`: the Agent a source belongs to. `partial`: this source has a coverage gap; its detail is said once, on "All".
     * `section: 'show'`: one of the exclusive Agents / Your apps choices that head the Sources chooser. */
    options: readonly Readonly<{ id: string; label: string; subtitle?: string; agentId?: string; partial?: boolean; section?: 'show' }>[];
    /** The Usage inventory that supplies these choices is still being read. */
    optionsPending?: boolean;
    /** Sources only, when the viewer has apps: which side the page shows. */
    shown?: 'agents' | 'apps';
    /** The chip's value when the All / names / count rule cannot say it ("Your apps · billing-api"). */
    valueLabel?: string;
    /** Project selection retains exact route keys and the members hidden behind Unnamed. */
    projectSelection?: Readonly<{ selectedKeys: readonly (readonly [string, string])[]; unnamedKeys: readonly string[] }>;
    select(id: string, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): boolean | Promise<boolean>;
}>;

function sameFilter(left: UsageWidgetPageFilter, right: UsageWidgetPageFilter): boolean {
    return left.field === right.field && left.title === right.title && left.shown === right.shown && left.valueLabel === right.valueLabel
        && left.optionsPending === right.optionsPending && sameStrictJsonValue(left.selected, right.selected)
        && sameStrictJsonValue(left.options, right.options) && sameStrictJsonValue(left.projectSelection, right.projectSelection);
}

function sameFilters(left: readonly UsageWidgetPageFilter[], right: readonly UsageWidgetPageFilter[]): boolean {
    return left.length === right.length && left.every((filter, index) => sameFilter(filter, right[index]!));
}

// Rendered choices can survive later inventory reads. Create their callbacks outside
// the selector/render frame so they cannot retain its accounting slices or previous filters.
function createScopeSelection(field: Exclude<ScopeField, 'projects'>, selected: readonly string[], listed: readonly string[],
    setScope: UsageWidgetPageContextState['setScope']): UsageWidgetPageFilter['select'] {
    return (id, callerContext) => {
        if (id !== USAGE_SCOPE_FILTER_ALL && !listed.includes(id)) return false;
        return setScope({ [field]: id === USAGE_SCOPE_FILTER_ALL ? [] : toggleUsageScopeSelection(selected, id, listed) }, callerContext);
    };
}

function createProjectSelection(selectedKeys: readonly (readonly [string, string])[], selected: readonly string[],
    groups: ReadonlyMap<string, ReadonlySet<string>>, setScope: UsageWidgetPageContextState['setScope']): UsageWidgetPageFilter['select'] {
    const listed = [...groups.keys()];
    return (id, callerContext) => {
        if (id !== USAGE_SCOPE_FILTER_ALL && !groups.has(id)) return false;
        const next = id === USAGE_SCOPE_FILTER_ALL ? [] : toggleUsageScopeSelection(selected, id, listed);
        // Expand only a newly selected group; retain exact keys in existing selections,
        // including a route that selected only part of the unnamed group.
        const projects = next.length === 0 ? [] : [...new Set([
            ...selectedKeys.filter(([, group]) => next.includes(group)).map(([key]) => key),
            ...(!selected.includes(id) && next.includes(id) ? groups.get(id) ?? [] : []),
        ])].sort();
        return setScope({ projects }, callerContext);
    };
}

function showOptions(): UsageWidgetPageFilter['options'] {
    return [{ id: USAGE_SOURCES_SHOW_AGENTS, label: t('usage.board.page.sourcesAgents'), subtitle: t('usage.board.page.sourcesAgentsDetail'), section: 'show' },
        { id: USAGE_SOURCES_SHOW_APPS, label: t('usage.board.page.sourcesApps'), subtitle: t('usage.board.page.sourcesAppsDetail'), section: 'show' }];
}

/** Choosing Your apps shows every app Environment and leaves the Agents' scopes, which do not apply to apps. */
function showApps(environments: readonly UsageAppEnvironment[], setScope: UsageWidgetPageContextState['setScope'],
    callerContext?: ActionExecutorContext) {
    return setScope({ sources: environments.map(environment => usageAppCallsSourceId(environment.environmentId)),
        agents: [], machines: [], projects: [] }, callerContext);
}

/** Agents' Sources gain the Show choice; every other option keeps its own selection. */
export function withShowChoice(filter: UsageWidgetPageFilter, environments: readonly UsageAppEnvironment[],
    setScope: UsageWidgetPageContextState['setScope']): UsageWidgetPageFilter {
    return { ...filter, shown: 'agents', options: [...showOptions(), ...filter.options], select: (id, callerContext, invocation) =>
        id === USAGE_SOURCES_SHOW_APPS ? showApps(environments, setScope, callerContext)
            : id === USAGE_SOURCES_SHOW_AGENTS ? true : filter.select(id, callerContext, invocation) };
}

/**
 * Your apps (P7 J4): Sources names the apps (Project sources) and Environments the Environments of the chosen apps.
 * Both write the one `sources` scope: an empty choice means all, and the page never drops back to Agents by narrowing.
 */
export function createUsageAppFilters(environments: readonly UsageAppEnvironment[], selectedIds: readonly string[],
    setScope: UsageWidgetPageContextState['setScope']): readonly UsageWidgetPageFilter[] {
    const appLabelsById = new Map(environments.map(environment => [environment.projectSourceId,
        environment.projectName ?? environment.name]));
    const apps = [...appLabelsById.entries()];
    const envNamesByAppId = new Map<string, string[]>();
    for (const environment of environments) {
        const names = envNamesByAppId.get(environment.projectSourceId);
        if (names) names.push(environment.name);
        else envNamesByAppId.set(environment.projectSourceId, [environment.name]);
    }
    const appIds = apps.map(([id]) => id);
    const selectedIdSet = new Set(selectedIds);
    const selectedApps = [...new Set(environments.filter(environment => selectedIdSet.has(environment.environmentId))
        .map(environment => environment.projectSourceId))];
    const shownApps = selectedApps.length === appIds.length ? [] : selectedApps;
    const inApps = (ids: readonly string[]) => {
        if (ids.length === 0) return environments;
        const idSet = new Set(ids);
        return environments.filter(environment => idSet.has(environment.projectSourceId));
    };
    const listedEnvironments = inApps(shownApps);
    const listedIds = listedEnvironments.map(environment => environment.environmentId);
    const listedIdSet = new Set(listedIds);
    const selectedEnvironments = selectedIds.filter(id => listedIdSet.has(id));
    const shownEnvironments = selectedEnvironments.length === listedIds.length ? [] : selectedEnvironments;
    const write = (ids: readonly string[], callerContext?: ActionExecutorContext) =>
        setScope({ sources: ids.map(usageAppCallsSourceId) }, callerContext);
    const appLabel = (id: string) => appLabelsById.get(id) ?? id;
    // The chooser checks every shown app; the chip names them through valueLabel, so "all" needs no All row here.
    const sources: UsageWidgetPageFilter = { field: 'sources', title: t(FIELD_TITLE.sources), shown: 'apps', selected: selectedApps,
        valueLabel: t('usage.board.page.sourcesAppsValue', { name: shownApps.length === 0 && apps.length > 1
            ? t('usage.board.page.filterAll') : shownApps.length === 1 || apps.length === 1 ? appLabel(shownApps[0] ?? appIds[0]!)
            : t('usage.board.page.filterCount', { count: shownApps.length }) }),
        options: [...showOptions(), ...apps.map(([id, label]) => ({ id, label,
            subtitle: (envNamesByAppId.get(id) ?? []).join(', ') }))],
        select: (id, callerContext) => {
            if (id === USAGE_SOURCES_SHOW_AGENTS) return setScope({ sources: [] }, callerContext);
            if (id === USAGE_SOURCES_SHOW_APPS) return true;
            if (!appIds.includes(id)) return false;
            return write(inApps(toggleUsageScopeSelection(shownApps, id, appIds)).map(environment => environment.environmentId), callerContext);
        } };
    const environmentsFilter: UsageWidgetPageFilter = { field: 'environments', title: t(FIELD_TITLE.environments), selected: shownEnvironments,
        options: [{ id: USAGE_SCOPE_FILTER_ALL, label: t('usage.board.page.filterAllOf', { what: t(FIELD_TITLE.environments).toLocaleLowerCase() }) },
            ...listedEnvironments.map(environment => ({ id: environment.environmentId, label: environment.name,
                ...(environment.projectName ? { subtitle: environment.projectName } : {}) }))],
        select: (id, callerContext) => {
            if (id !== USAGE_SCOPE_FILTER_ALL && !listedIds.includes(id)) return false;
            const next = id === USAGE_SCOPE_FILTER_ALL ? [] : toggleUsageScopeSelection(shownEnvironments, id, listedIds);
            return write(next.length === 0 ? listedIds : next, callerContext);
        } };
    return [sources, environmentsFilter];
}

const CAPTURE_KIND_KEY = {
    measured: 'usage.board.page.sourceKindMeasured',
    from_logs: 'usage.board.page.sourceKindFromLogs',
    not_added: 'usage.board.page.sourceKindNotAdded',
} as const;

type CoverageSourceRecord = NonNullable<NonNullable<UsageQueryResultSlice['accounting']>['coverage']>['sources'][number];

function indexCoverageSources(slices: readonly UsageQueryResultSlice[]): ReadonlyMap<string, readonly CoverageSourceRecord[]> {
    const bySource = new Map<string, CoverageSourceRecord[]>();
    for (const slice of slices) {
        const records = slice.accounting?.coverage?.sources;
        if (!records) continue;
        for (const record of records) {
            const list = bySource.get(record.source);
            if (list) list.push(record);
            else bySource.set(record.source, [record]);
        }
    }
    return bySource;
}

/** One source's second line: the opened machines it was read on and how it is counted; unknown facts are left out. */
function sourceOptionDetail(records: readonly CoverageSourceRecord[], partial: boolean): { subtitle?: string; partial?: true } {
    const locations = [...new Set(records.flatMap(record => record.displayLocation ? [record.displayLocation] : []))];
    const kinds = [...new Set(records.flatMap(record => record.captureKind ? [t(CAPTURE_KIND_KEY[record.captureKind])] : []))];
    // One machine is named; several are counted, so the line never truncates mid-name.
    const where = locations.length === 1 ? locations : locations.length > 1 ? [t('usage.board.page.machinesCount', { count: locations.length })] : [];
    const facts = [...where, ...kinds];
    const subtitle = facts.length > 0 ? facts.join(' · ') : partial ? sentenceCase(t('usage.board.page.factIncomplete')) : undefined;
    return { ...(subtitle ? { subtitle } : {}), ...(partial ? { partial: true as const } : {}) };
}

/** One choice/toggle owner consumed by both the toolbar and mounted current-context commands. */
export function useUsageWidgetPageFilters(page: UsageWidgetPageContextState, fallbackSlices: readonly UsageQueryResultSlice[], sessionScoped: boolean,
    serverId: string, appEnvironments: readonly UsageAppEnvironment[] | null = null) {
    // Usage stamped by a checkout before it joined a Project is offered under that Project (owner 11-08).
    const projectAnchorOf = useUsageProjectAnchorOf(serverId);
    const { scope, setScope } = page;
    const projectFacts = useUsageProjectOptionFacts(serverId, !sessionScoped);
    const selectMachineIds = React.useCallback((inventory: UsageQueryResultSlice | null) => sessionScoped ? []
        : [...new Set([...readUsageScopeOptions(inventory ? [inventory] : fallbackSlices, 'machines', scope.machines).keys(),
            ...[...readUsageProjectScopeMachines(inventory ? [inventory] : fallbackSlices, projectAnchorOf.resolve, projectFacts).values()].flat()])],
    [sessionScoped, fallbackSlices, scope.machines, projectAnchorOf, projectFacts]);
    const referencedMachineIds = useUsageWidgetBatchInventorySelection(selectMachineIds, sameStrictJsonValue);
    // Filters consume names, not Machine runtime/presence. Select the canonical
    // display strings so those publications cannot invalidate every chart's drill.
    const machines = useActiveMachineNameInventory(referencedMachineIds.length > 0);
    const machineNames = React.useMemo(() => {
        // Before inventory names any choices, there is nothing to disambiguate.
        if (referencedMachineIds.length === 0) return {};
        const listed = new Set(machines.map(machine => machine.id));
        return Object.fromEntries(resolveMachineDisplayNames([...machines,
            ...referencedMachineIds.filter(id => !listed.has(id)).map(id => ({ id, absence: 'unlisted' as const }))]));
    }, [machines, referencedMachineIds]);
    // Only opened checkout facts can supply a baseline Machine to project titles.
    const projectMachineNames = useUsageProjectChoiceMachineNames(!sessionScoped && Boolean(projectFacts?.size));
    const retained = React.useRef<Readonly<{ setScope: typeof setScope; filters: readonly UsageWidgetPageFilter[] }> | null>(null);
    const selectFilters = React.useCallback((inventory: UsageQueryResultSlice | null, optionsPending: boolean): readonly UsageWidgetPageFilter[] => {
        const slices = inventory ? [inventory] : fallbackSlices;
        if (sessionScoped) return [];
        const apps = appEnvironments?.length ? appEnvironments : null;
        const appIds = readUsageAppCallsEnvironmentIds(scope.sources);
        if (apps && appIds) return createUsageAppFilters(apps, appIds, setScope);
        return (['sources', 'agents', 'machines', 'projects'] as const).map((field): UsageWidgetPageFilter => {
            const scopeSelected = scope[field];
            const title = t(FIELD_TITLE[field]);
            if (field === 'projects') {
                const projectMachines = readUsageProjectScopeMachines(slices, projectAnchorOf.resolve, projectFacts);
                const titles = readUsageProjectOptionTitles(slices, scopeSelected, projectAnchorOf.resolve,
                    { projectFacts, machineNames: projectMachineNames });
                const groupId = (anchor: string) => titles.get(anchor) == null ? UNNAMED_PROJECT_OPTION : anchor;
                const groups = new Map<string, Set<string>>();
                for (const key of titles.keys()) {
                    const id = groupId(key);
                    const members = groups.get(id) ?? new Set<string>();
                    members.add(key);
                    groups.set(id, members);
                }
                const selectedKeys = scopeSelected.map(key => [key, groupId(projectAnchorOf.resolve(key))] as const);
                const selected = [...new Set(selectedKeys.map(([, group]) => group))];
                const listed = [...groups.keys()];
                return { field, title, selected, optionsPending,
                    projectSelection: { selectedKeys, unnamedKeys: [...groups.get(UNNAMED_PROJECT_OPTION) ?? []] },
                    options: [
                    { id: USAGE_SCOPE_FILTER_ALL, label: t('usage.board.page.filterAllOf', { what: title.toLocaleLowerCase() }) },
                    ...listed.map(id => ({ id, label: id === UNNAMED_PROJECT_OPTION ? t(usageUnnamedProjectTitle.labelKey) : titles.get(id)!,
                        subtitle: id === UNNAMED_PROJECT_OPTION ? undefined
                            : usageMachinePlace(projectMachines.get(id) ?? [], machineNames) || undefined })),
                ], select: createProjectSelection(selectedKeys, selected, groups, setScope) };
            }
            const labels = readUsageScopeOptions(slices, field, scopeSelected);
            const selected = scopeSelected;
            const listed = [...labels.keys()];
            const gapSources = field === 'sources'
                ? new Set(slices.flatMap(slice => readUsageCoverageGaps(slice, ['accounting'])).map(gap => gap.source))
                : null;
            const coverageRecordsBySource = field === 'sources' ? indexCoverageSources(slices) : null;
            const rows = [...labels].map(([id, fallback]) => {
                const hasGap = gapSources?.has(id) ?? false;
                const sourceAgentId = field === 'sources' ? usageSourceAgentId(id) : null;
                return { id, label: field === 'agents' ? usageAgentTitle(id, fallback)
                    : field === 'machines' ? machineNames[id] ?? getMachineDisplayName({ id, absence: 'unlisted' })
                    : sentenceCase(usageSourceTitle(id, fallback)),
                    ...(sourceAgentId ? { agentId: sourceAgentId } : {}),
                    // Where it was read and how it is counted (lab d2filter-SRC); coverage is said once, on
                    // "All sources", so a source with a gap carries the dot and, failing other facts, the short fact.
                    ...(field === 'sources' ? sourceOptionDetail(coverageRecordsBySource?.get(id) ?? [], hasGap) : {}) };
            });
            // "All sources" names the sources that carry the dot, nothing more; a gap no listed source
            // explains keeps the owner's short summary.
            const incomplete = rows.filter(row => 'partial' in row && row.partial).map(row => row.label);
            const coverageDetail = field !== 'sources' ? ''
                : incomplete.length > 0 ? [...new Set(incomplete)].join(', ')
                    : [...new Set(slices.map(slice => usageCoverageSummary(slice, ['accounting'])).filter(Boolean))].join(' · ');
            const options = [{ id: USAGE_SCOPE_FILTER_ALL, label: t('usage.board.page.filterAllOf', { what: title.toLocaleLowerCase() }),
                ...(coverageDetail ? { subtitle: coverageDetail } : {}) }, ...rows];
            const filter = { field, title, selected, options, optionsPending, select: createScopeSelection(field, selected, listed, setScope) };
            return apps && field === 'sources' ? withShowChoice(filter, apps, setScope) : filter;
        });
    }, [machineNames, projectMachineNames, projectAnchorOf, projectFacts, scope, setScope, sessionScoped, fallbackSlices, appEnvironments]);
    const filters = useUsageWidgetBatchInventorySelection(selectFilters, sameFilters);
    // Retain the rendered choices, rather than intermediate selector reads
    // that React can coalesce during one Resource publication.
    const previous = retained.current;
    const shared = previous?.setScope === setScope ? filters.map((filter, index) => {
        const prior = previous.filters[index];
        return prior && sameFilter(prior, filter) ? prior : filter;
    }) : filters;
    if (previous && previous.filters.length === shared.length && shared.every((filter, index) => filter === previous.filters[index])) return previous.filters;
    retained.current = { setScope, filters: shared };
    return shared;
}
