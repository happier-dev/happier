import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type {
    DatabaseCompletenessV1,
    DatabaseRelationsListInputV1,
    DatabaseRelationV1,
    DatabaseStatsReadV1,
    DatabaseTargetsListInputV1,
} from '@happier-dev/plugin-sdk/database';
import type { WorkbenchInstance } from './workbench.js';
import type { WorkbenchChange, WorkbenchLocation, WorkbenchStatementsObservation } from './models.js';
import { projectWorkbenchStatus, useResource, useTargetCatalogue } from './resourceHooks.js';
import type { CodeEditorProps, CodeEditorSelectionRange } from '@happier-dev/plugin-ui/components';
import { useHostDatabaseWorkbench, usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import { createDatabaseCompletionSource } from './completions.js';
import { createWorkbenchPaneState, workbenchPaneKey, type WorkbenchPaneIdentity, type WorkbenchPaneState } from './state.js';
import { selectRelationChanges } from './apply.js';
import { projectConsoleParameterSlots, readConsoleStatementLayout, type ConsoleParameterSlot } from './consoleSelection.js';
import type { ConsoleExecution } from './console.js';

const paneState = createWorkbenchPaneState();

/** Scope is supplied by the opened Project/Session; the targets owner decides membership. */
export function useDatabasePaneState(scope: DatabaseTargetsListInputV1['scope'], identity?: WorkbenchPaneIdentity) {
    const key = workbenchPaneKey(scope, identity);
    const subscribe = useCallback((listener: () => void) => paneState.subscribe(key, listener), [key]);
    const get = useCallback(() => paneState.get(key), [key]);
    const pane = useSyncExternalStore(subscribe, get, get);
    const setPane = useCallback((value: WorkbenchPaneState) => paneState.set(key, value), [key]);
    return useMemo(() => ({ pane, setPane }), [pane, setPane]);
}

export function useDatabasePicker(scope: DatabaseTargetsListInputV1['scope'], identity?: WorkbenchPaneIdentity) {
    const targets = useDatabaseTargets(scope);
    const key = workbenchPaneKey(scope, identity);
    const subscribe = useCallback((listener: () => void) => paneState.subscribe(key, listener), [key]);
    const get = useCallback(() => paneState.get(key).targetKey, [key]);
    const selectedTargetKey = useSyncExternalStore(subscribe, get, get);
    const select = useCallback((targetKey: string) => {
        if (paneState.get(key).targetKey !== targetKey) paneState.set(key, { targetKey, location: null });
    }, [key]);
    const getOpened = useCallback(() => paneState.get(key).opened ?? null, [key]);
    const opened = useSyncExternalStore(subscribe, getOpened, getOpened);
    const setOpened = useCallback((item: string | null) => {
        const { opened: current, ...pane } = paneState.get(key);
        if ((current ?? null) !== item) paneState.set(key, item === null ? pane : { ...pane, opened: item });
    }, [key]);
    return useMemo(() => ({ ...targets, selectedTargetKey, select, opened, setOpened }),
        [targets, selectedTargetKey, select, opened, setOpened]);
}

const WorkbenchContext = createContext<WorkbenchInstance | null>(null);
export function WorkbenchProvider(props: Readonly<{ instance: WorkbenchInstance; children?: ReactNode }>) {
    return createElement(WorkbenchContext.Provider, { value: props.instance }, props.children);
}
export function useWorkbenchInstance(): WorkbenchInstance {
    const instance = useContext(WorkbenchContext);
    if (!instance) throw new Error('Database hooks require a WorkbenchProvider');
    return instance;
}
/** Page intent stays local; acquisition and revisits use the instance's existing resources. */
function usePageCursor<T>(identity: object, firstAfter?: T) {
    const initial = useMemo(() => ({ identity, cursors: [firstAfter] }), [identity, firstAfter]);
    const [held, setHeld] = useState(initial);
    const history = held.identity === identity ? held : initial;
    const next = useCallback((after: T) => setHeld({ identity, cursors: [...history.cursors, after] }), [identity, history]);
    const previous = useCallback(() => setHeld({ identity, cursors: history.cursors.slice(0, -1) }), [identity, history]);
    return { after: history.cursors[history.cursors.length - 1], next,
        previousPage: history.cursors.length > 1 ? previous : undefined };
}
function catalogueContinuation(completeness: DatabaseCompletenessV1 | undefined) {
    return completeness && !completeness.complete && completeness.continuation?.kind === 'catalog'
        ? completeness.continuation : undefined;
}
function useLocationValue<T>(instance: WorkbenchInstance, select: (location: WorkbenchLocation) => T): T {
    const subscribe = useCallback((listener: () => void) => instance.local.subscribe('location', listener), [instance]);
    const get = useCallback(() => select(instance.local.get('location')), [instance, select]);
    return useSyncExternalStore(subscribe, get, get);
}
const selectLocation = (location: WorkbenchLocation) => location;
const selectTargetKey = (location: WorkbenchLocation) => location.targetKey;
const emptySchemas = Object.freeze([]);
const emptyColumns = Object.freeze([]);
const emptyRows = Object.freeze([]);
export function useDatabaseTargets(scope: DatabaseTargetsListInputV1['scope']) {
    return useTargetCatalogue(useWorkbenchInstance().targets(scope), scope);
}
export function useDatabaseRelations(targetKey: string, after?: string) {
    const instance = useWorkbenchInstance();
    const cursor = usePageCursor(instance.relations(targetKey, after), after);
    const resource = instance.relations(targetKey, cursor.after);
    const snapshot = useResource(resource);
    return useMemo(() => {
        const completeness = snapshot.data?.completeness;
        const continuation = catalogueContinuation(completeness);
        const nextPageAfter = continuation?.operation === 'schemas.list' ? continuation.after : undefined;
        return { schemas: snapshot.data?.schemas ?? emptySchemas, completeness, nextPageAfter,
            nextPage: nextPageAfter === undefined ? undefined : () => cursor.next(nextPageAfter), previousPage: cursor.previousPage,
            status: projectWorkbenchStatus(snapshot, snapshot.data?.schemas.length === 0),
            error: snapshot.error, refresh: () => resource.invalidate() };
    }, [snapshot, resource, cursor.next, cursor.previousPage]);
}
/** Mount in an expanded group. Unopened schemas perform zero relation reads. */
type RelationCursor = NonNullable<DatabaseRelationsListInputV1['page']['after']>;
export function useDatabaseSchemaRelations(targetKey: string, schema: string, after?: RelationCursor) {
    const instance = useWorkbenchInstance();
    const cursor = usePageCursor(instance.schemaRelations(targetKey, schema, after), after);
    return useRelationCataloguePage(instance.schemaRelations(targetKey, schema, cursor.after), cursor);
}
export function useDatabaseRelationSearch(targetKey: string, search: string) {
    const instance = useWorkbenchInstance();
    const identity = useMemo(() => ({ targetKey, search }), [targetKey, search]);
    const cursor = usePageCursor<RelationCursor>(identity);
    const resource = useMemo(() => instance.searchRelations(targetKey, search, cursor.after), [instance, targetKey, search, cursor.after]);
    useEffect(() => resource.cancel, [resource]);
    return useRelationCataloguePage(resource, cursor);
}
function useRelationCataloguePage(
    resource: ReturnType<WorkbenchInstance['schemaRelations']>,
    cursor: ReturnType<typeof usePageCursor<RelationCursor>>,
) {
    const snapshot = useResource(resource);
    return useMemo(() => {
        const completeness = snapshot.data?.completeness;
        const continuation = catalogueContinuation(completeness);
        const nextPageAfter = continuation?.operation === 'relations.list' ? continuation.after : undefined;
        return { relations: snapshot.data?.relations ?? emptyRows, completeness,
            nextPageAfter, nextPage: nextPageAfter === undefined ? undefined : () => cursor.next(nextPageAfter),
            previousPage: cursor.previousPage,
            status: projectWorkbenchStatus(snapshot, snapshot.data?.relations.length === 0), error: snapshot.error,
            refresh: () => resource.invalidate() };
    }, [snapshot, resource, cursor.next, cursor.previousPage]);
}
export function useRelationSummary(targetKey: string, relation: DatabaseRelationV1, railCatalogue: boolean) {
    const instance = useWorkbenchInstance();
    // MySQL bulk pages carry identities. Only the selected read asks for estimates.
    const mysql = instance.target(targetKey).engine === 'mysql';
    const useCatalogue = railCatalogue && !mysql;
    const catalogue = useResource(instance.schemaRelations(targetKey, relation.schema), {
        demand: useCatalogue,
        observeWithoutDemand: true,
    });
    const held = catalogue.data?.relations.find(candidate => candidate.name === relation.name);
    const exact = useResource(instance.relationSummary(targetKey, relation), {
        demand: mysql || (held === undefined && (!useCatalogue || catalogue.status !== 'loading')),
    });
    const summary = mysql ? exact.status === 'loading' ? held : exact.data : held ?? exact.data;
    const estimatesUnavailable = mysql && exact.status === 'ready'
        && summary?.kind === 'table' && summary.approxRows === null && summary.size === undefined;
    return useMemo(() => ({ summary, estimatesUnavailable }), [summary, estimatesUnavailable]);
}
export function useRelationPage(location: WorkbenchLocation) {
    const instance = useWorkbenchInstance();
    const resource = instance.page(location);
    const snapshot = useResource(resource);
    const access = useDatabaseAccess(location.targetKey, false);
    const denied = !access.canWrite;
    const accessReason = denied ? access.summary?.reason : undefined;
    return useMemo(() => ({ ...snapshot.data, columns: snapshot.data?.columns ?? emptyColumns, rows: snapshot.data?.rows ?? emptyRows,
        page: snapshot.data?.page ?? { offset: location.page.offset, limit: location.page.rows, approxTotal: null, hasNext: false },
        sort: location.sort, conditions: location.conditions,
        capabilities: denied || !snapshot.data ? { edit: false, insert: false, delete: false } : snapshot.data.capabilities,
        accessReason,
        environmentAccess: access.environmentTarget !== null,
        status: projectWorkbenchStatus(snapshot, snapshot.data?.rows.length === 0), error: snapshot.error,
        cellValue: snapshot.data?.cellValue, inspectJson: snapshot.data?.inspectJson, foreignKey: snapshot.data?.foreignKey,
        exportInput: snapshot.data?.exportInput, refresh: () => resource.invalidate() }), [snapshot, resource, location, denied, accessReason, access.environmentTarget]);
}
export function useStructure(relation: DatabaseRelationV1) {
    const instance = useWorkbenchInstance();
    const targetKey = useLocationValue(instance, selectTargetKey);
    const resource = instance.structure(targetKey, relation);
    const snapshot = useResource(resource);
    return useMemo(() => ({ targetKey, columns: snapshot.data?.columns.map(column => ({ name: column.name, type: column.nativeType,
        nullable: column.nullable, default: column.defaultExpression ?? null })) ?? emptyColumns,
        relationStructure: snapshot.data,
        viewDefinition: snapshot.data?.viewDefinition,
        primaryKey: snapshot.data?.primaryKey ?? emptyColumns, foreignKeys: snapshot.data?.foreignKeys ?? emptyRows,
        incomingForeignKeys: snapshot.data?.incomingForeignKeys ?? emptyRows,
        indexes: snapshot.data?.indexes.map(index => ({ ...index, method: null })) ?? emptyRows,
        status: snapshot.status === 'failed' ? 'unsupported' as const : snapshot.status === 'loading' ? 'loading' as const
            : snapshot.data?.columns.length ? 'loaded' as const : 'empty' as const,
        error: snapshot.error, refresh: () => resource.invalidate() }), [snapshot, resource, targetKey]);
}
export function useWorkbenchLocation() {
    const instance = useWorkbenchInstance();
    const location = useLocationValue(instance, selectLocation);
    return useMemo(() => ({ ...location, navigate: instance.navigate, back: instance.back }), [instance, location]);
}
/** Call from the resize-end intent; pointer movement stays inside Collection. */
export function useWorkbenchColumnWidths(relation: DatabaseRelationV1) {
    const instance = useWorkbenchInstance();
    const select = useCallback((location: WorkbenchLocation) => JSON.stringify([location.targetKey, relation]),
        [relation.database, relation.schema, relation.name]);
    const key = useLocationValue(instance, select);
    const subscribe = useCallback((listener: () => void) => instance.widths.subscribe(key, listener), [instance, key]);
    const get = useCallback(() => instance.widths.get(key), [instance, key]);
    const value = useSyncExternalStore(subscribe, get, get);
    const commit = useCallback((column: string, width: number) => {
        const held = instance.widths.get(key);
        instance.widths.set(key, { ...held, [column]: width });
    }, [instance, key]);
    return useMemo(() => ({ widths: value, commit }), [value, commit]);
}
const useNoEnvironmentViewerAccess = () => undefined;
export function useDatabaseAccess(targetKey: string, demand = true) {
    const instance = useWorkbenchInstance();
    const descriptor = instance.target(targetKey);
    const resource = instance.access(targetKey);
    const snapshot = useResource(resource, { demand, observeWithoutDemand: true });
    const target = descriptor.target;
    const environmentTarget = target.kind === 'managed_deployment' || target.kind === 'deployment_service' ? target : null;
    const viewerAccessHook = useHostDatabaseWorkbench()?.useEnvironmentViewerAccess;
    const useViewerAccess = viewerAccessHook ?? useNoEnvironmentViewerAccess;
    const viewerAccess = useViewerAccess(environmentTarget);
    const refresh = useCallback(() => {
        resource.invalidate();
        void resource.demand();
    }, [resource]);
    return useMemo(() => {
        const status = projectWorkbenchStatus(snapshot);
        const liveViewerAccess = environmentTarget !== null && viewerAccessHook !== undefined;
        const summary = liveViewerAccess ? viewerAccess : snapshot.data?.access ?? descriptor.access;
        const canWrite = (liveViewerAccess || (status !== 'stale' && status !== 'unavailable')) && summary?.canWrite === true;
        return { value: snapshot.data, summary, environmentTarget, liveViewerAccess, canWrite, status, error: snapshot.error,
            refresh };
    }, [descriptor, environmentTarget, refresh, snapshot, viewerAccess, viewerAccessHook]);
}
export function useWorkbenchDraft(instance: WorkbenchInstance, scope?: Readonly<{ targetKey: string; relation: DatabaseRelationV1 }>) {
    const changes = useSyncExternalStore(instance.drafts.subscribe, instance.drafts.changes, instance.drafts.changes);
    const select = useCallback((location: WorkbenchLocation) => {
        const targetKey = scope?.targetKey ?? location.targetKey;
        const relation = scope?.relation ?? location.relation;
        return relation ? instance.reviewKey({ targetKey, relation }) : '';
    }, [instance, scope?.targetKey, scope?.relation]);
    const key = useLocationValue(instance, select);
    const location = instance.local.get('location');
    const targetKey = scope?.targetKey ?? location.targetKey;
    const relation = scope?.relation ?? location.relation;
    const subscribe = useCallback((listener: () => void) => instance.applyOutcomes.subscribe(key, listener), [instance, key]);
    const get = useCallback(() => instance.applyOutcomes.get(key), [instance, key]);
    const outcome = useSyncExternalStore(subscribe, get, get);
    return useMemo(() => {
        const selected = selectRelationChanges(changes, targetKey, relation);
        return {
            counts: { edits: selected.filter(item => item.change.kind === 'update').length, inserts: selected.filter(item => item.change.kind === 'insert').length,
                removals: selected.filter(item => item.change.kind === 'delete').length },
            stage: (change: WorkbenchChange) => instance.drafts.stage(instance.draftKey(change), change),
            takeBack: (change: Pick<WorkbenchChange, 'rowKey' | 'relation' | 'targetKey'>) => instance.takeBackChanges(change, [change.rowKey]),
            discard: () => { if (relation) instance.takeBackChanges({ targetKey, relation }, selected.map(change => change.rowKey)); },
            cellState: (rowKey: string, column: string) => instance.cellState(rowKey, column),
            review: () => instance.review(selected),
            apply: (relation: DatabaseRelationV1) => instance.apply(relation, targetKey),
            outcome,
        };
    }, [changes, instance, outcome, targetKey, relation]);
}

/** Completion reads held metadata only; unopened schemas and columns stay unread. */
export function useDatabaseCompletions(targetKey: string, relation?: DatabaseRelationV1) {
    const instance = useWorkbenchInstance();
    return useMemo(() => createDatabaseCompletionSource(() => ({
        schemas: instance.relations(targetKey).get().data?.schemas,
        ...(relation ? { relations: instance.schemaRelations(targetKey, relation.schema).get().data?.relations,
            columns: instance.structure(targetKey, relation).get().data?.columns } : {}),
    })), [instance, targetKey, relation?.database, relation?.schema, relation?.name]);
}

export function useDatabaseConsole(targetKey: string) {
    const controller = useWorkbenchInstance().console(targetKey);
    const getHistory = useCallback(() => controller.text.get().history, [controller]);
    const history = useSyncExternalStore(controller.text.subscribe, getHistory, getHistory);
    const subscribeExecution = useCallback((listener: () => void) => controller.execution.subscribe('run', listener), [controller]);
    const getExecution = useCallback(() => controller.execution.get('run'), [controller]);
    const execution = useSyncExternalStore(subscribeExecution, getExecution, getExecution);
    return useMemo(() => ({ history, ...execution, setText: controller.setText, setMode: controller.setMode,
        run: controller.run, explain: controller.explain, cancel: controller.cancel, dismissError: controller.dismissError }), [controller, execution, history]);
}

/** Only the editor and its diagnostics need every draft change. */
export function useDatabaseConsoleEditor(targetKey: string) {
    const instance = useWorkbenchInstance();
    const location = useWorkbenchLocation();
    const completionSource = useDatabaseCompletions(targetKey, location.relation);
    const controller = instance.console(targetKey);
    const getText = useCallback(() => controller.text.get().sql, [controller]);
    const text = useSyncExternalStore(controller.text.subscribe, getText, getText);
    const onSelection = useCallback((range: CodeEditorSelectionRange | null) => { if (range) controller.setSelection(range); }, [controller]);
    const editorProps = useMemo(() => ({ value: text, onChange: controller.setEditorText, onSelection, completionSource,
        language: 'sql', resetKey: targetKey } satisfies CodeEditorProps), [controller, onSelection, completionSource, targetKey, text]);
    return { text, editorProps, flushDraft: controller.flushDraft };
}

/** Parameter fields subscribe to the selected statements' bind slots and their values. */
export function useDatabaseConsoleParameters(targetKey: string, mode: ConsoleExecution['mode']) {
    const instance = useWorkbenchInstance();
    const controller = instance.console(targetKey);
    const engine = instance.target(targetKey).engine;
    const subscribeSlots = useCallback((listener: () => void) => {
        const unsubscribeText = controller.text.subscribe(listener);
        const unsubscribeSelection = controller.selection.subscribe('selection', listener);
        return () => { unsubscribeText(); unsubscribeSelection(); };
    }, [controller]);
    const getSlots = useMemo(() => {
        let lastText: string | undefined;
        let lastSelection: ReturnType<typeof controller.selection.get> | undefined;
        let layout: ReturnType<typeof readConsoleStatementLayout> = [];
        let slots: readonly (readonly ConsoleParameterSlot[])[] = [];
        return () => {
            const text = controller.text.get().sql;
            const selection = controller.selection.get('selection');
            if (text === lastText && selection === lastSelection) return slots;
            if (text !== lastText) layout = readConsoleStatementLayout(text, engine);
            lastText = text;
            lastSelection = selection;
            const next = projectConsoleParameterSlots(text, selection, mode, engine, layout);
            // Field identity is the bind index and placeholder within each selected statement.
            if (next.length !== slots.length || next.some((statement, at) =>
                statement.length !== slots[at]!.length || statement.some((slot, index) =>
                    slot.index !== slots[at]![index]!.index || slot.placeholder !== slots[at]![index]!.placeholder))) {
                slots = next;
            }
            return slots;
        };
    }, [controller, engine, mode]);
    const parameterSlots = useSyncExternalStore(subscribeSlots, getSlots, getSlots);
    const subscribeParameters = useCallback((listener: () => void) => controller.parameterInputs.subscribe('parameters', listener), [controller]);
    const getParameters = useCallback(() => controller.parameterInputs.get('parameters'), [controller]);
    const parameterInputs = useSyncExternalStore(subscribeParameters, getParameters, getParameters);
    return { parameterInputs, parameterSlots, setParameterInputs: controller.setParameterInputs };
}
export function useWorkbenchCellState(rowKey: string, column: string) {
    const instance = useWorkbenchInstance();
    const select = useCallback((location: WorkbenchLocation) => location.relation
        ? instance.draftKey({ targetKey: location.targetKey, relation: location.relation, rowKey }) : '', [instance, rowKey]);
    const key = useLocationValue(instance, select);
    const subscribe = useCallback((listener: () => void) => instance.drafts.subscribeRow(key, listener), [instance, key]);
    const get = useCallback(() => instance.drafts.get(key), [instance, key]);
    const row = useSyncExternalStore(subscribe, get, get);
    return useMemo(() => instance.cellState(rowKey, column), [instance, row, rowKey, column, key]);
}

/** Statements, tables or indexes: one read per open or Refresh. Unavailable is an answer, not a failure. */
export function useDatabaseInsights(targetKey: string, request: Exclude<DatabaseStatsReadV1, { group: 'activity' }>, presented = true) {
    const instance = useWorkbenchInstance();
    const resource = instance.stats(targetKey, request);
    const snapshot = useResource(resource, { demand: presented });
    return useMemo(() => ({ observation: snapshot.data, status: projectWorkbenchStatus(snapshot), error: snapshot.error,
        refresh: () => {
            if (request.group === 'statements' && snapshot.data?.status !== 'available') {
                instance.client.releaseReadDemand?.(instance.target(targetKey).target);
            }
            resource.invalidate();
        } }), [snapshot, resource, instance, targetKey, request.group]);
}

export function useDatabaseTableStats(targetKey: string, schema: string, rows: number) {
    const identity = useMemo(() => ({ targetKey, schema, rows }), [targetKey, schema, rows]);
    const cursor = usePageCursor(identity, 0);
    const tableStats = useDatabaseInsights(targetKey, {
        kind: 'stats.read', group: 'tables', selection: { schema, page: { rows, offset: cursor.after ?? 0 } },
    });
    const observation = tableStats.observation;
    const continuation = observation?.status === 'available' && !observation.completeness.complete
        ? observation.completeness.continuation : undefined;
    const offset = continuation?.kind === 'stats' ? continuation.offset : undefined;
    return { ...tableStats, previousPage: cursor.previousPage,
        nextPage: offset === undefined ? undefined : () => cursor.next(offset) };
}

/**
 * "Since your last look" for the statements on screen (R13). One host lifetime per mounted target: the first
 * successful sample of this view records the shown rows once; Refresh compares to that held baseline.
 */
export function useStatementsLastLook(targetKey: string, observation: WorkbenchStatementsObservation | undefined,
    shownKeys: readonly string[]) {
    const instance = useWorkbenchInstance();
    const lastLook = useMemo(() => {
        try { return instance.lastLook(targetKey); } catch { return null; }
    }, [instance, targetKey]);
    const shown = shownKeys.join('\n');
    return useMemo(() => observation && lastLook ? lastLook.observe(observation, shownKeys) : null,
        // The shown keys are compared by value; a new array with the same rows is the same look.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [lastLook, observation, shown]);
}

const noActivity = { value: null, loading: true, error: null } as const;
const useManualActivityRefreshInterval = () => 0;
const useUnknownActivityMachine = () => false;
type ActivityRead = Extract<DatabaseStatsReadV1, { group: 'activity' }>;

/** Live activity: the host's presented-demand owner refreshes it only while this view is shown. */
export function useDatabaseActivity(targetKey: string, request: ActivityRead, presented: boolean) {
    const useInterval = useHostDatabaseWorkbench()?.useActivityRefreshIntervalMs ?? useManualActivityRefreshInterval;
    return useRetainedDatabaseActivity(targetKey, request, presented, useInterval(presented));
}

/** Overview reads Connections from the same resource with the scheduler's manual cadence. */
export function useDatabaseActivitySnapshot(targetKey: string, request: ActivityRead, presented: boolean) {
    return useRetainedDatabaseActivity(targetKey, request, presented, 0, false);
}

function useRetainedDatabaseActivity(targetKey: string, request: ActivityRead, presented: boolean,
    intervalMs: number | null, refreshOnReveal = true) {
    const instance = useWorkbenchInstance();
    const useActivityMachineOffline = useHostDatabaseWorkbench()?.useActivityMachineOffline ?? useUnknownActivityMachine;
    const selected = useMemo(() => {
        if (!presented) return null;
        try {
            return { resource: instance.activity(targetKey, request), placement: instance.target(targetKey).placement };
        } catch { return null; }
        // The request is compared by value.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [instance, targetKey, JSON.stringify(request), presented]);
    const { resource, placement } = selected ?? {};
    const offline = useActivityMachineOffline(placement?.serverId, placement?.machineId);
    const subscribe = useCallback((listener: () => void) => resource?.subscribe(listener) ?? (() => undefined), [resource]);
    const get = useCallback(() => resource?.getSnapshot() ?? noActivity, [resource]);
    const snapshot = useSyncExternalStore(subscribe, get, get);
    // Keep the first sample and manual Refresh available while the Account cadence loads.
    useEffect(() => {
        if (!resource || offline) return;
        const { value, error } = resource.getSnapshot();
        return resource.retainAutoRefresh({ intervalMs: 0,
            ...(!refreshOnReveal && value !== null && error === null ? { refreshOnRetain: false } : {}) });
    }, [resource, offline, refreshOnReveal]);
    useEffect(() => {
        if (!resource || offline || intervalMs === null || intervalMs === 0) return;
        return resource.retainAutoRefresh({ intervalMs, refreshOnRetain: false });
    }, [resource, offline, intervalMs]);
    return useMemo(() => ({ observation: snapshot.value ?? undefined,
        loading: snapshot.loading, error: snapshot.error,
        supported: resource !== undefined, offline, autoRefreshEnabled: (intervalMs ?? 0) > 0 && !offline, refresh: () => resource?.refresh() }),
    [snapshot, resource, intervalMs, offline]);
}
