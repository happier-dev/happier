import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { countCalendarDaysAgo, startOfNextLocalDayMs } from '@/sync/domains/session/listing/sessionListDateGroups';
import type { CollectionConditionBindings } from '@happier-dev/plugin-ui/components';
import type { HappierCollectionGrouping, HappierCollectionWindow } from '@happier-dev/plugin-ui/presentation';
import {
    compileWorkflowRunListFilterV1, DEFAULT_WORKFLOW_RUN_LIST_FILTER_V1, workflowRunListFilterFieldsV1,
    type WorkflowRunListFilterFactsV1,
} from '@happier-dev/protocol/workflows/listing/workflowRunListFilterV1';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import { getUnsupportedEntityFilterFieldsV1 } from '@happier-dev/protocol/collections/filter/fieldRegistryV1';

import { createCollectionSpaceDraftStore, useCollectionSpaceFilter } from '@/components/ui/lists/collection/useCollectionSpaceFilter';
import { useSyncedAccountName } from '@/components/account/useSyncedAccountName';
import { formatAutomationRunCauseLabel } from '@/components/automations/list/automationListFormatting';
import { useCollectionSpaceHeader } from '@/components/ui/lists/collection/useCollectionSpaceHeader';
import { useWorkflowRunDisplayOptions } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { useMachineDisplayNamesById, useProjectAccountRows, useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { formatAccountDisplayName, resolveViewerAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useDiscussionTitleProjections } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import { registerWorkflowViewScopeActionOwner, type WorkflowRunViewActionController } from '@/sync/ops/actions/scopeActionFamily';
import { projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { usePluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { t, usePreferredLanguage } from '@/text';

import { resolveWorkStatusTone, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { describeScheduledRepositoryRunRefusal } from '../presentation/repositoryWorkflowPresentation';
import { useWorkflowReferenceTitles } from '../presentation/workflowReferenceOptions';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '../presentation/workflowRunDisplayName';
import { readWorkflowRunSourceId, useWorkflowRunSourceTitles } from '../presentation/useWorkflowRunSourceTitles';
import { useWorkflowSourcePeople } from '../useWorkflowSourcePeople';
import { resolveEditedByLabel } from '../run/workflowEditedBy';
import { readQuietWorkflowRunRowSubtitle } from '../run/workflowRunDetailPresentation';
import { useWorkflowRunWindow } from './workflowLibraryReads';
import { useWorkflowProjectGroupDisplay } from './workflowLibraryProjectGroups';
import { readCollectionPluginDetails, useCollectionListExtensions } from '@/components/ui/lists/collection/useCollectionListExtensions';

const runDraft = createCollectionSpaceDraftStore<'workflowRun'>();
const RUN_ICON = { kind: 'icon', name: 'list' } as const;
type GroupLabel = Readonly<{ key: string; title: string }>;
export type WorkflowRunCollectionRow = Readonly<{
    key: string;
    title: string;
    route: ReturnType<typeof createWorkflowRunListRowRoute>;
    run: WorkflowRunRow;
    facts: WorkflowRunListFilterFactsV1 & Readonly<{ startedBy: NonNullable<WorkflowRunRow['summary']>['startedBy'] }>;
    date: GroupLabel;
    project: GroupLabel;
    workflow: GroupLabel;
    result: string | null;
    quietOutcome: string | null;
    status: WorkStatusPresentation | null;
    startedBy: string | null;
    /** Whose saved workflow this Run ran ("Set up by Mara"); a Run is not edited. */
    setUpBy: string | null;
    subject: string | null;
    createdAt: number | undefined;
}>;

const RUN_EXTENSION_FACTS = new Map<string, (row: WorkflowRunCollectionRow) => unknown>([
    ['result', row => row.facts.results],
    ['startedBy', row => row.facts.startedBy],
    ['createdAt', row => row.createdAt],
]);

const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const EMPTY_SOURCE_PEOPLE: readonly (NonNullable<WorkflowRunRow['summary']>['sourceSavedBy'] | { kind: 'person'; accountId: string } | null | undefined)[] = Object.freeze([]);
const EMPTY_SUBJECT_ADDRESSES: readonly Readonly<{ key: string; sessionId: string; serverId: string | null | undefined }>[] = Object.freeze([]);
const EMPTY_DISCUSSION_ADDRESSES: readonly Readonly<{
    key: string;
    serverId: string;
    discussionId: string;
}>[] = Object.freeze([]);
const EMPTY_COLLECTION_ROWS: readonly WorkflowRunCollectionRow[] = Object.freeze([]);

function retainStringList(previous: readonly string[], next: readonly string[]): readonly string[] {
    if (previous.length === next.length && previous.every((value, index) => value === next[index])) return previous;
    return next;
}

function retainKeyedAddresses<T extends Readonly<{ key: string }>>(
    previous: readonly T[],
    next: readonly T[],
    same: (left: T, right: T) => boolean,
): readonly T[] {
    if (previous.length === next.length && previous.every((value, index) => same(value, next[index]!))) return previous;
    return next;
}

/** Both Runs surfaces project the same Account window and admitted display facts. */
export function useWorkflowRunCollection(presented: boolean, focused = presented) {
    const runs = useWorkflowRunWindow('all', { demanded: presented });
    const quietMachineIdsRef = React.useRef<readonly string[]>(EMPTY_STRING_IDS);
    const quietMachineIds = React.useMemo(() => {
        const ids = presented ? [...new Set(runs.rows.flatMap(row => [row.summary?.machineId, row.summary?.where?.machineId].filter((id): id is string => Boolean(id))))] : EMPTY_STRING_IDS;
        return quietMachineIdsRef.current = retainStringList(quietMachineIdsRef.current, ids);
    }, [presented, runs.rows]);
    const quietMachineNames = useMachineDisplayNamesById(quietMachineIds, { serverId: runs.serverId ?? undefined, presented });
    const binding = useCollectionSpaceFilter('workflowRun', { lifetime: runs.accountLifetime, draft: runDraft,
        defaultName: t('workflows.destination.allRuns'), defaultFilter: DEFAULT_WORKFLOW_RUN_LIST_FILTER_V1 });
    const display = useWorkflowRunDisplayOptions();
    const extensions = useCollectionListExtensions('workflowRun', RUN_EXTENSION_FACTS);
    const census = useProjectAccountRows();
    const language = usePreferredLanguage();
    const readWorkflowTitle = useWorkflowRunSourceTitles(runs.rows, presented, runs.accountLifetime);
    const sourcesKeyRef = React.useRef<readonly string[]>(EMPTY_STRING_IDS);
    const sourcesRef = React.useRef<typeof EMPTY_SOURCE_PEOPLE>(EMPTY_SOURCE_PEOPLE);
    const sources = React.useMemo(() => {
        if (!presented) return EMPTY_SOURCE_PEOPLE;
        const seen = new Set<string>();
        const keys: string[] = [];
        const next: Array<NonNullable<WorkflowRunRow['summary']>['sourceSavedBy'] | { kind: 'person'; accountId: string }> = [];
        for (const { summary } of runs.rows) {
            const savedBy = summary?.sourceSavedBy;
            if (savedBy) {
                const key = savedBy.kind === 'person' ? `p:${savedBy.accountId}` : `s:${savedBy.kind}`;
                if (!seen.has(key)) { seen.add(key); keys.push(key); next.push(savedBy); }
            }
            if (summary?.startedBy === 'user') {
                const key = `p:${summary.ownerAccountId}`;
                if (!seen.has(key)) { seen.add(key); keys.push(key); next.push({ kind: 'person' as const, accountId: summary.ownerAccountId }); }
            }
        }
        const retainedKeys = retainStringList(sourcesKeyRef.current, keys.length === 0 ? EMPTY_STRING_IDS : keys);
        if (retainedKeys === sourcesKeyRef.current) return sourcesRef.current;
        sourcesKeyRef.current = retainedKeys;
        return sourcesRef.current = next.length === 0 ? EMPTY_SOURCE_PEOPLE : next;
    }, [presented, runs.rows]);
    const { profiles, viewerAccountId } = useWorkflowSourcePeople(sources, runs.accountLifetime);
    const viewerName = useSyncedAccountName(runs.accountLifetime?.scope ?? null)?.label;
    const subjectAddressesRef = React.useRef<typeof EMPTY_SUBJECT_ADDRESSES>(EMPTY_SUBJECT_ADDRESSES);
    const subjectAddresses = React.useMemo(() => {
        if (!presented) return EMPTY_SUBJECT_ADDRESSES;
        const next = runs.rows.flatMap(({ id, summary }) => {
            const sessionId = summary?.origin.originSessionId;
            return sessionId ? [{ key: id, sessionId, serverId: runs.serverId }] : [];
        });
        return subjectAddressesRef.current = retainKeyedAddresses(
            subjectAddressesRef.current,
            next.length === 0 ? EMPTY_SUBJECT_ADDRESSES : next,
            (left, right) => left.key === right.key && left.sessionId === right.sessionId && left.serverId === right.serverId,
        );
    }, [presented, runs.rows, runs.serverId]);
    const subjectTitles = useSessionDisplayNameProjections(subjectAddresses, readableSessionDisplayTitle);
    const subjects = React.useMemo(() => new Map(subjectAddresses.map(({ key }, index) => [key, subjectTitles[index] ?? null])),
        [subjectAddresses, subjectTitles]);
    const discussionAddressesRef = React.useRef<typeof EMPTY_DISCUSSION_ADDRESSES>(EMPTY_DISCUSSION_ADDRESSES);
    const discussionAddresses = React.useMemo(() => {
        if (!presented) return EMPTY_DISCUSSION_ADDRESSES;
        const next = runs.rows.flatMap(({ id, summary }) => {
            const discussion = summary?.origin.kind === 'direct' ? summary.origin.discussion?.discussion : undefined;
            return discussion ? [{ key: id, ...discussion }] : [];
        });
        return discussionAddressesRef.current = retainKeyedAddresses(
            discussionAddressesRef.current,
            next.length === 0 ? EMPTY_DISCUSSION_ADDRESSES : next,
            (left, right) => left.key === right.key && left.serverId === right.serverId && left.discussionId === right.discussionId,
        );
    }, [presented, runs.rows]);
    const discussionTitles = useDiscussionTitleProjections(discussionAddresses);
    const discussions = React.useMemo(() => new Map(discussionAddresses.map(({ key }, index) => [key, discussionTitles[index] ?? null])),
        [discussionAddresses, discussionTitles]);
    const projectDisplay = useWorkflowProjectGroupDisplay(census, presented);
    const nowMs = useSessionListRuntimeDeadlineNowMs(startOfNextLocalDayMs, presented && runs.rows.length > 0);
    const previousRowsRef = React.useRef<readonly WorkflowRunCollectionRow[] | null>(null);
    const rows = React.useMemo(() => {
        if (!presented) return previousRowsRef.current ?? EMPTY_COLLECTION_ROWS;
        const dates = new Map<string, GroupLabel>();
        const next = runs.rows.map((run): WorkflowRunCollectionRow => {
            const { summary } = run;
            const workflowId = readWorkflowRunSourceId(run);
            const workflowKey = workflowId ?? 'noWorkflow';
            const sourceTitle = readWorkflowTitle(run);
            // A Run not yet named by its own content (a queued trigger Run) reads as its Workflow (scene 8 Runs).
            const displayName = resolveWorkflowRunDisplayName(run.metadata, undefined, sourceTitle);
            const title = formatWorkflowRunDisplayName(displayName, summary?.state);
            const project = summary?.where && runs.serverId ? census?.sessionProjectKeyResolver?.({
                machineId: summary.where.machineId, path: summary.where.directory, workspaceId: summary.where.workspaceRefId,
            }, runs.serverId) : null;
            const projectKey = project?.kind === 'resolved' ? projectGroupIdentityKey(project.projectKey) : null;
            const projectTitle = projectKey === null ? null : projectDisplay?.get(projectKey)?.title;
            const startedBy = summary?.startedBy;
            const cause = (summary?.origin.kind === 'automation' ? summary.origin.cause : undefined) ?? run.automation?.cause;
            const starterProfile = summary && profiles.get(summary.ownerAccountId)?.profile;
            const startedByLabel = startedBy === 'user' && summary
                ? summary.ownerAccountId === viewerAccountId ? resolveViewerAccountDisplayName(viewerName)
                    : (starterProfile && formatAccountDisplayName(starterProfile)) || t('accountDisplay.unnamed')
                : cause ? formatAutomationRunCauseLabel(cause)
                    : startedBy == null ? null : t(`workflows.destination.display.starter.${startedBy}`);
            const createdAtSource = summary?.createdAt ?? run.automation?.createdAt;
            const timestamp = createdAtSource === undefined ? NaN : new Date(createdAtSource).getTime();
            const createdAt = Number.isFinite(timestamp) ? timestamp : undefined;
            const day = createdAt === undefined ? null : new Date(createdAt);
            const dateKey = day ? String(day.setHours(0, 0, 0, 0)) : 'unknownDate';
            let date = dates.get(dateKey);
            if (!date) {
                // Today and Yesterday read as words (scene 8 Runs); older days keep their date.
                const daysAgo = day === null ? null : countCalendarDaysAgo(day.getTime(), nowMs);
                const title = day === null ? t('workflows.destination.display.unknownDate')
                    : daysAgo === 0 ? t('sessionHistory.today')
                        : daysAgo === 1 ? t('sessionHistory.yesterday') : formatWithCachedDateTimeFormatter(day, undefined, { dateStyle: 'medium' });
                date = { key: dateKey, title };
                dates.set(dateKey, date);
            }
            const result = summary?.state ?? run.automation?.workflowRunState;
            const workflowTitle = summary?.sourceArtifactId
                ? sourceTitle
                // An inline Workflow whose label is unreadable is named by its Run, not by a raw id.
                : workflowId ? sourceTitle ?? (displayName.kind === 'name' ? displayName.value : undefined) : undefined;
            return {
                key: run.id, title, route: createWorkflowRunListRowRoute(run, runs.serverId, viewerAccountId), run, date,
                project: { key: projectKey ?? 'noProject', title: projectTitle ?? t('workflows.destination.sections.noProject') },
                workflow: { key: workflowKey, title: workflowTitle ?? (workflowId
                    ? `${t('workflows.destination.display.workflow')} · ${workflowId.slice(-8)}`
                    : t('workflows.destination.display.noWorkflow')) },
                result: result === undefined ? null : readWorkflowRunWorkStatusFacts({ state: result }).word,
                quietOutcome: describeScheduledRepositoryRunRefusal(run.metadata, summary)?.title
                    ?? readQuietWorkflowRunRowSubtitle(summary, summary?.where?.machineId ? quietMachineNames[summary.where.machineId] : undefined),
                status: summary ? resolveWorkStatusTone({
                    kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary, { viewerCanAct: run.callerAccess?.canEdit }),
                }) : null,
                startedBy: startedByLabel,
                setUpBy: resolveEditedByLabel({ savedBy: summary?.sourceSavedBy, viewerAccountId, viewerOwnSave: 'omit', wording: 'setUp',
                    profile: summary?.sourceSavedBy?.kind === 'person' ? profiles.get(summary.sourceSavedBy.accountId)?.profile : null }),
                subject: discussions.get(run.id) ?? subjects.get(run.id) ?? null,
                createdAt,
                facts: {
                    workflows: summary || workflowId ? workflowKey : undefined,
                    results: result,
                    startedBy: startedBy ?? undefined,
                    projects: projectKey ?? (project?.kind === 'none' ? null : undefined),
                    machineId: summary?.machineId,
                },
            };
        });
        const retained = retainKeyedRows(previousRowsRef.current, next, row => row.key);
        previousRowsRef.current = retained;
        return retained;
    }, [census?.sessionProjectKeyResolver, discussions, presented, language, nowMs, profiles, projectDisplay, quietMachineNames, readWorkflowTitle, runs.rows,
        runs.serverId, subjects, viewerAccountId, viewerName]);
    const match = React.useMemo(() => compileWorkflowRunListFilterV1(binding.filters), [binding.filters]);
    const searchQuery = binding.searchQuery.trim();
    const needle = searchQuery.toLocaleLowerCase();
    const previousVisibleRef = React.useRef<Set<string> | null>(null);
    const previousFilterResultRef = React.useRef<EntityListFilterResultV1 | null>(null);
    const { visible, filterResult } = React.useMemo(() => {
        const nextVisible = new Set<string>();
        let unavailable = false;
        if (binding.bound) {
            for (const row of rows) {
                if (needle && !row.title.toLocaleLowerCase().includes(needle)) continue;
                const matches = match(row.facts);
                if (matches === 'match') nextVisible.add(row.key);
                else if (matches === 'unavailable') unavailable = true;
            }
        }
        const prevVisible = previousVisibleRef.current;
        let sameVisible = prevVisible !== null && prevVisible.size === nextVisible.size;
        if (sameVisible && prevVisible !== null) {
            for (const key of nextVisible) {
                if (!prevVisible.has(key)) { sameVisible = false; break; }
            }
        }
        const visible = sameVisible && prevVisible !== null ? prevVisible : nextVisible;
        previousVisibleRef.current = visible;
        const coverage: EntityListFilterResultV1['coverage'] = !binding.bound || (rows.length === 0 && runs.status !== 'loaded') ? 'unavailable'
            : runs.hasMore || runs.status !== 'loaded' || unavailable ? 'partial' : 'complete';
        const prevResult = previousFilterResultRef.current;
        const filterResult = prevResult !== null && prevResult.matchedCount === visible.size && prevResult.coverage === coverage
            ? prevResult : { matchedCount: visible.size, coverage };
        previousFilterResultRef.current = filterResult;
        return { visible, filterResult };
    }, [binding.bound, match, needle, rows, runs.hasMore, runs.status]);
    const noMatchTitle = filterResult.matchedCount !== 0 ? null
        : searchQuery ? t('workflows.destination.noMatch', { query: searchQuery })
            : rows.length > 0 ? t('common.noMatches') : null;
    const filter = React.useCallback((row: WorkflowRunCollectionRow) => visible.has(row.key), [visible]);
    const previousGroupsRef = React.useRef<Readonly<{ groupBy: typeof display.groupBy; value: HappierCollectionGrouping<WorkflowRunCollectionRow> }> | null>(null);
    const groups = React.useMemo((): HappierCollectionGrouping<WorkflowRunCollectionRow> => {
        const groupBy = display.groupBy;
        const axis = [...new Map(rows.map(row => [row[groupBy].key, row[groupBy]])).values()];
        if (groupBy === 'date') axis.sort((a, b) => (Number(b.key) || 0) - (Number(a.key) || 0));
        else axis.sort((a, b) => a.title.localeCompare(b.title));
        const previous = previousGroupsRef.current;
        if (previous !== null && previous.groupBy === groupBy
            && previous.value.axis.length === axis.length
            && previous.value.axis.every((entry, index) => entry.key === axis[index]!.key && entry.title === axis[index]!.title)) {
            return previous.value;
        }
        const next: HappierCollectionGrouping<WorkflowRunCollectionRow> = { axis, groupOf: row => row[groupBy].key };
        previousGroupsRef.current = { groupBy, value: next };
        return next;
    }, [display.groupBy, rows]);
    const window = React.useMemo((): HappierCollectionWindow => runs.hasMore
        ? { kind: 'partial', continuations: [{ key: 'more', label: runs.loadMoreFailed ? t('workflows.retry') : t('automations.detail.loadMoreRuns'),
            load: runs.loadMore, busy: runs.loadingMore }] }
        : { kind: 'complete' }, [runs.hasMore, runs.loadMore, runs.loadMoreFailed, runs.loadingMore]);
    const update = React.useCallback<WorkflowRunViewActionController['update']>((patch) => {
        if (patch.filters && getUnsupportedEntityFilterFieldsV1(workflowRunListFilterFieldsV1, patch.filters, 'list').length > 0) {
            return false;
        }
        return binding.update(patch);
    }, [binding.update]);
    const setSearchQuery = React.useCallback((searchQuery: string) => { update({ searchQuery }); }, [update]);
    // The Runs sidebar narrows the one run binding to one Workflow or one Machine (lab `queue:A` navigation column:
    // Workflows, Hosts & sandboxes), or back to all runs; one sidebar row is selected at a time. The whole next filter
    // replaces the draft (the binding's `setFilters`), so the other sidebar facet's key is removed, while the toolbar's
    // other filters stay.
    const { filters, setFilters } = binding;
    const selectNavigation = React.useCallback((target: Readonly<{ facet: WorkflowRunNavigationFacet; key: string }> | null) => {
        const { workflows: _workflows, machineId: _machineId, ...others } = filters;
        setFilters(target === null ? others : { ...others, [target.facet]: { include: [target.key], exclude: [] } });
    }, [filters, setFilters]);
    const lifetime = runs.accountLifetime;
    const actionController = {
        kind: 'run', focused, lifetime, searchQuery: binding.searchQuery, filters: binding.filters,
        selectedSpaceId: binding.selectedSpaceId, visibleKeys: visible, filterResult, update, reset: binding.reset,
    } satisfies WorkflowRunViewActionController;
    const latest = React.useRef<WorkflowRunViewActionController>(actionController);
    React.useLayoutEffect(() => { latest.current = actionController; });
    React.useEffect(() => focused && lifetime?.isCurrent()
        ? registerWorkflowViewScopeActionOwner(() => latest.current) : undefined, [focused, lifetime]);
    const readPluginDetail = React.useCallback((row: WorkflowRunCollectionRow, slot: 'context' | 'mark') =>
        readCollectionPluginDetails(extensions.details, display.details, row, slot), [display.details, extensions.details]);
    return React.useMemo(
        () => ({ rows, machineNames: quietMachineNames, groups, filter, filterResult, noMatchTitle, window, runs, display, binding, focused, setSearchQuery, selectNavigation, extensions, readPluginDetail }),
        [binding, display, extensions, filter, filterResult, focused, groups, noMatchTitle, quietMachineNames, readPluginDetail, rows, runs, selectNavigation, setSearchQuery, window],
    );
}

export type WorkflowRunCollection = ReturnType<typeof useWorkflowRunCollection>;
/** The run facets the Runs sidebar narrows to one value. */
export type WorkflowRunNavigationFacet = 'workflows' | 'machineId';

export function useWorkflowRunCollectionHeader(model: WorkflowRunCollection, testIDPrefix: string, titleScale?: 'page' | 'section') {
    const focusEligible = usePluginSurfaceFocusEligibility();
    const machineNames = model.machineNames;
    // A link can narrow Runs to a Workflow none of the loaded rows ran, so its name has to come from the Workflow itself.
    const chosenWorkflows = model.binding.filters.workflows?.include ?? EMPTY_STRING_IDS;
    const readWorkflowTitle = useWorkflowReferenceTitles(chosenWorkflows, model.focused, model.runs.accountLifetime);
    const bindings = React.useMemo((): CollectionConditionBindings => {
        const workflows = new Map<string, string>();
        const results = new Map<string, string>();
        const startedBy = new Map<string, string>();
        const projects = new Map<string, string>();
        const machines = new Map<string, string>();
        const unnamedMachine = t('machine.unnamedMachine');
        for (const row of model.rows) {
            const { facts } = row;
            if (typeof facts.workflows === 'string' && !workflows.has(facts.workflows)) {
                workflows.set(facts.workflows, row.workflow.title);
            }
            if (typeof facts.results === 'string' && row.result !== null && !results.has(facts.results)) {
                results.set(facts.results, row.result);
            }
            if (typeof facts.startedBy === 'string' && !startedBy.has(facts.startedBy)) {
                startedBy.set(facts.startedBy, t(`workflows.destination.display.starter.${facts.startedBy}`));
            }
            if (typeof facts.projects === 'string' && !projects.has(facts.projects)) {
                projects.set(facts.projects, row.project.title);
            }
            if (typeof facts.machineId === 'string' && !machines.has(facts.machineId)) {
                machines.set(facts.machineId, machineNames[facts.machineId] || unnamedMachine);
            }
        }
        for (const id of chosenWorkflows) {
            const title = workflows.has(id) ? null : readWorkflowTitle(id);
            if (title) workflows.set(id, title);
        }
        const toOptions = (map: Map<string, string>) => [...map].map(([value, label]) => ({ value, label }));
        return { fields: {
            workflows: { label: t('workflows.destination.display.workflow'), valueOptions: toOptions(workflows) },
            results: { label: t('workflows.destination.display.result'), valueOptions: toOptions(results) },
            startedBy: { label: t('workflows.destination.display.startedBy'), valueOptions: toOptions(startedBy) },
            projects: { label: t('workflows.destination.display.project'), valueOptions: toOptions(projects) },
            machineId: { label: t('common.machine'), valueOptions: toOptions(machines) },
        } };
    }, [chosenWorkflows, machineNames, model.rows, readWorkflowTitle]);
    const readHeldFacts = React.useCallback(function* () {
        for (const row of model.rows) yield row.facts;
    }, [model.rows]);
    return useCollectionSpaceHeader({
        entityKind: 'workflowRun', testIDPrefix, defaultName: t('workflows.destination.allRuns'),
        view: model.binding, registry: workflowRunListFilterFieldsV1, bindings,
        result: model.filterResult, readHeldFacts, defaultIcon: RUN_ICON,
        keyboardEnabled: focusEligible && model.focused, ...(titleScale ? { titleScale } : {}),
    });
}
