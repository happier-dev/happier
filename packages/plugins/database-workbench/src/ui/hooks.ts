import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type {
    DatabaseCompletenessV1,
    DatabaseRelationsListInputV1,
    DatabaseRelationV1,
    DatabaseStatsReadV1,
    DatabaseTargetsListInputV1,
} from '@happier-dev/plugin-sdk/database';
import { cellStateFromDraft, draftKeyFromReviewKey, type WorkbenchInstance } from './workbench.js';
import type { WorkbenchCellState, WorkbenchChange, WorkbenchLocation, WorkbenchStatementsObservation } from './models.js';
import { projectWorkbenchStatus, useResource, useTargetCatalogue } from './resourceHooks.js';
import type { CodeEditorProps, CodeEditorSelectionRange } from '@happier-dev/plugin-ui/components';
import { useHostDatabaseWorkbench, usePluginHostApi, usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import { createDatabaseCompletionSource } from './completions.js';
import { createWorkbenchPaneState, workbenchPaneKey, type WorkbenchPaneIdentity, type WorkbenchPaneState } from './state.js';
import type { ConsoleExecution } from './console.js';
import { consoleStatementPlace, type ConsoleStatementPlace } from './consoleSelection.js';
import { savedQueryBadge } from './savedQueries.js';
import { WORKBENCH_DISPLAY_PAGE_ROWS } from './surface/pageSize.js';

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
    const host = usePluginHostApi();
    const key = workbenchPaneKey(scope, identity);
    const storageKey = `database-picker:${key}`;
    const [restoredKey, setRestoredKey] = useState<string>();
    const subscribe = useCallback((listener: () => void) => paneState.subscribe(key, listener), [key]);
    const get = useCallback(() => paneState.get(key).targetKey, [key]);
    const selectedTargetKey = useSyncExternalStore(subscribe, get, get);
    useEffect(() => {
        if (paneState.get(key).targetKey !== null) return;
        const controller = new AbortController();
        const restore = async () => {
            try {
                const result = await host.deviceState({ operation: 'read', scope: 'plugin', key: storageKey },
                    { signal: controller.signal });
                if (!controller.signal.aborted && result.status === 'ready' && typeof result.value === 'string'
                    && paneState.get(key).targetKey === null) {
                    paneState.select(key, result.value);
                }
            } catch {
                // Storage can be unavailable. The rail still has its catalogue default.
            } finally {
                if (!controller.signal.aborted) setRestoredKey(key);
            }
        };
        void restore();
        return () => controller.abort();
    }, [host, key, storageKey]);
    const select = useCallback((targetKey: string) => {
        const previous = paneState.get(key).targetKey;
        paneState.select(key, targetKey);
        if (targetKey !== previous) {
            void host.deviceState({ operation: 'write', scope: 'plugin', key: storageKey, value: targetKey })
                .catch(() => { /* Keep the live choice if device storage is unavailable. */ });
        }
    }, [host, key, storageKey]);
    const getOpened = useCallback(() => paneState.get(key).opened ?? null, [key]);
    const opened = useSyncExternalStore(subscribe, getOpened, getOpened);
    const setOpened = useCallback((item: string | null) => {
        const { opened: current, ...pane } = paneState.get(key);
        if ((current ?? null) !== item) paneState.set(key, item === null ? pane : { ...pane, opened: item });
    }, [key]);
    const restoringSelection = selectedTargetKey === null && restoredKey !== key;
    return useMemo(() => ({ ...targets, selectedTargetKey, restoringSelection, select, opened, setOpened }),
        [targets, selectedTargetKey, restoringSelection, select, opened, setOpened]);
}

const WorkbenchContext = createContext<WorkbenchInstance | null>(null);
function WorkbenchAccessObserver({ targetKey }: Readonly<{ targetKey: string }>) {
    const instance = useWorkbenchInstance();
    const host = useHostDatabaseWorkbench();
    const { environmentTarget, value, refresh } = useDatabaseAccess(targetKey, false);
    if (!environmentTarget) return null;
    return host?.renderEnvironmentAccessObserver?.({
        target: environmentTarget,
        environment: instance.target(targetKey).origin.environment,
        policyEnvironmentId: value?.setBy === 'environment' ? value.environmentId : undefined,
        onChanged: refresh,
    }) ?? null;
}

export function WorkbenchProvider({ instance, targetKey, children }: Readonly<{
    instance: WorkbenchInstance;
    targetKey?: string;
    children?: ReactNode;
}>) {
    const target = targetKey ? instance.target(targetKey).target : null;
    return createElement(WorkbenchContext.Provider, { value: instance },
        targetKey && target && 'environment' in target ? createElement(WorkbenchAccessObserver, { targetKey }) : null,
        children);
}
export function useOptionalWorkbenchInstance() {
    return useContext(WorkbenchContext);
}
export function useWorkbenchInstance(): WorkbenchInstance {
    const instance = useOptionalWorkbenchInstance();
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
const selectMode = (location: WorkbenchLocation) => location.mode;
const selectRelation = (location: WorkbenchLocation) => location.relation;
const selectTargetKey = (location: WorkbenchLocation) => location.targetKey;
const emptySchemas = Object.freeze([]);
const emptyColumns = Object.freeze([]);
const emptyRows = Object.freeze([]);
export function useDatabaseTargets(scope: DatabaseTargetsListInputV1['scope']) {
    return useTargetCatalogue(useWorkbenchInstance().targets(scope), scope);
}
export function useDatabaseMachineDisplayName(targetKey: string) {
    return useResource(useWorkbenchInstance().machineDisplayName(targetKey)).data ?? null;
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
            error: snapshot.error, refresh: resource.refresh };
    }, [snapshot, resource, cursor.next, cursor.previousPage]);
}
/** Unopened schemas acquire no relation resource. */
type RelationCursor = NonNullable<DatabaseRelationsListInputV1['page']['after']>;
export function useDatabaseSchemaRelations(targetKey: string, schema: string, { after, expanded = true }: Readonly<{
    after?: RelationCursor;
    expanded?: boolean;
}> = {}) {
    const instance = useWorkbenchInstance();
    const identity = useMemo(() => ({ instance, targetKey, schema, expanded }), [instance, targetKey, schema, expanded]);
    const cursor = usePageCursor(identity, after);
    return useRelationCataloguePage(expanded ? instance.schemaRelations(targetKey, schema, cursor.after) : null, cursor);
}
export function useDatabaseRelationSearch(targetKey: string, search: string) {
    const instance = useWorkbenchInstance();
    const identity = useMemo(() => ({ targetKey, search }), [targetKey, search]);
    const cursor = usePageCursor<RelationCursor>(identity);
    const resource = useMemo(() => instance.searchRelations(targetKey, search, cursor.after), [instance, targetKey, search, cursor.after]);
    return useRelationCataloguePage(resource, cursor);
}
function useRelationCataloguePage(
    resource: ReturnType<WorkbenchInstance['schemaRelations']> | null,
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
            refresh: () => resource?.refresh() };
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
        cellValue: snapshot.data?.cellValue, inspectCell: snapshot.data?.inspectCell, foreignKey: snapshot.data?.foreignKey,
        exportInput: snapshot.data?.exportInput, refresh: resource.refresh }), [snapshot, resource, location, denied, accessReason, access.environmentTarget]);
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
        error: snapshot.error, refresh: resource.refresh }), [snapshot, resource, targetKey]);
}
export function useWorkbenchLocation() {
    const instance = useWorkbenchInstance();
    const location = useLocationValue(instance, selectLocation);
    return useMemo(() => ({ ...location, navigate: instance.navigate, back: instance.back }), [instance, location]);
}
export function useWorkbenchMode() {
    return useLocationValue(useWorkbenchInstance(), selectMode);
}
export function useWorkbenchTargetKey() {
    return useLocationValue(useWorkbenchInstance(), selectTargetKey);
}
export function useWorkbenchPlace() {
    const instance = useWorkbenchInstance();
    const mode = useLocationValue(instance, selectMode);
    const relation = useLocationValue(instance, selectRelation);
    return useMemo(() => ({ mode, ...(relation ? { relation } : {}) }), [mode, relation]);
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
export function useDatabaseAccess(targetKey: string, demand = true) {
    const instance = useWorkbenchInstance();
    const descriptor = instance.target(targetKey);
    const resource = instance.access(targetKey);
    const snapshot = useResource(resource, { demand, observeWithoutDemand: true });
    const target = descriptor.target;
    const environmentTarget = target.kind === 'managed_deployment' || target.kind === 'deployment_service' ? target : null;
    const refresh = useCallback(() => {
        resource.invalidate();
        void resource.demand();
    }, [resource]);
    return useMemo(() => {
        const status = projectWorkbenchStatus(snapshot);
        const summary = snapshot.data?.access ?? descriptor.access;
        const canWrite = status !== 'stale' && status !== 'unavailable' && summary?.canWrite === true;
        return { value: snapshot.data, summary, environmentTarget, canWrite, status, error: snapshot.error,
            refresh };
    }, [descriptor, environmentTarget, refresh, snapshot]);
}
export function useWorkbenchDraft(instance: WorkbenchInstance, scope?: Readonly<{ targetKey: string; relation: DatabaseRelationV1 }>) {
    const select = useCallback((location: WorkbenchLocation) => {
        const targetKey = scope?.targetKey ?? location.targetKey;
        const relation = scope?.relation ?? location.relation;
        return relation ? instance.reviewKey({ targetKey, relation }) : '';
    }, [instance, scope?.targetKey, scope?.relation]);
    const key = useLocationValue(instance, select);
    const subscribeChanges = useCallback((listener: () => void) => instance.drafts.subscribeGroup(key, listener), [instance, key]);
    const getChanges = useCallback(() => instance.drafts.changesIn(key), [instance, key]);
    const selected = useSyncExternalStore(subscribeChanges, getChanges, getChanges);
    const location = instance.local.get('location');
    const targetKey = scope?.targetKey ?? location.targetKey;
    const relation = scope?.relation ?? location.relation;
    const subscribe = useCallback((listener: () => void) => instance.applyOutcomes.subscribe(key, listener), [instance, key]);
    const get = useCallback(() => instance.applyOutcomes.get(key), [instance, key]);
    const outcome = useSyncExternalStore(subscribe, get, get);
    return useMemo(() => {
        let edits = 0;
        let inserts = 0;
        let removals = 0;
        for (let i = 0; i < selected.length; i += 1) {
            const kind = selected[i]!.change.kind;
            if (kind === 'update') edits += 1;
            else if (kind === 'insert') inserts += 1;
            else if (kind === 'delete') removals += 1;
        }
        return {
            counts: { edits, inserts, removals },
            stage: (change: WorkbenchChange) => instance.drafts.stage(instance.draftKey(change), change),
            takeBack: (change: Pick<WorkbenchChange, 'rowKey' | 'relation' | 'targetKey'>) => instance.takeBackChanges(change, [change.rowKey]),
            discard: () => { if (relation) instance.takeBackChanges({ targetKey, relation }, selected.map(change => change.rowKey)); },
            cellState: (rowKey: string, column: string) => instance.cellState(rowKey, column),
            review: () => instance.review(selected),
            apply: (relation: DatabaseRelationV1) => instance.apply(relation, targetKey),
            outcome,
        };
    }, [selected, instance, outcome, targetKey, relation]);
}

/** Completion reads held metadata only; unopened schemas and columns stay unread. */
export function useDatabaseCompletions(targetKey: string, relation?: DatabaseRelationV1) {
    const instance = useWorkbenchInstance();
    return useMemo(() => createDatabaseCompletionSource(offset => {
        const sql = instance.consoleState(targetKey).get().sql;
        const qualifier = /([\p{L}_][\p{L}\p{N}_$]*)\.[\p{L}\p{N}_$]*$/u.exec(sql.slice(0, offset))?.[1];
        return instance.completionMetadata(targetKey, relation, qualifier);
    }), [instance, targetKey, relation?.database, relation?.schema, relation?.name]);
}

export function useDatabaseConsole(targetKey: string) {
    const controller = useWorkbenchInstance().console(targetKey);
    const getHistory = useCallback(() => controller.text.get().history, [controller]);
    const history = useSyncExternalStore(controller.text.subscribe, getHistory, getHistory);
    const subscribeExecution = useCallback((listener: () => void) => controller.execution.subscribe('run', listener), [controller]);
    const getExecution = useCallback(() => controller.execution.get('run'), [controller]);
    const execution = useSyncExternalStore(subscribeExecution, getExecution, getExecution);
    return useMemo(() => ({ history, ...execution, estimate: controller.estimate, clearHistory: controller.text.clearHistory, setText: controller.setText, setMode: controller.setMode,
        run: controller.run, next: controller.next, canContinue: controller.canContinue(execution.result), explain: controller.explain, cancel: controller.cancel, dismissError: controller.dismissError }), [controller, execution, history]);
}

/** The rail marks the open query and a Console write that failed behind it, and refreshes its list after a successful Console mutation. */
export function useDatabaseSavedQueryRecord(targetKey: string) {
    const controller = useWorkbenchInstance().consoleSavedState(targetKey);
    const subscribe = useCallback((listener: () => void) => controller.saved.subscribe('saved', listener), [controller]);
    const getSaved = useCallback(() => controller.saved.get('saved'), [controller]);
    const query = useSyncExternalStore(subscribe, getSaved, getSaved);
    const subscribeList = useCallback((listener: () => void) => controller.savedListRevision.subscribe('list', listener), [controller]);
    const getListRevision = useCallback(() => controller.savedListRevision.get('list'), [controller]);
    const listRevision = useSyncExternalStore(subscribeList, getListRevision, getListRevision);
    const subscribeFailure = useCallback((listener: () => void) => controller.writeFailure.subscribe('write', listener), [controller]);
    const getFailure = useCallback(() => controller.writeFailure.get('write'), [controller]);
    const writeFailure = useSyncExternalStore(subscribeFailure, getFailure, getFailure);
    return { query, listRevision, writeFailure };
}

/** The saved query the Console holds, and its badge: it changes only when the trust word would. */
export function useDatabaseSavedQuery(targetKey: string) {
    const controller = useWorkbenchInstance().console(targetKey);
    const subscribe = useCallback((listener: () => void) => controller.saved.subscribe('saved', listener), [controller]);
    const getSaved = useCallback(() => controller.saved.get('saved'), [controller]);
    const saved = useSyncExternalStore(subscribe, getSaved, getSaved);
    const getBadge = useCallback(() => {
        const held = controller.saved.get('saved');
        return held ? savedQueryBadge(held, controller.text.get().sql) : null;
    }, [controller]);
    const subscribeBadge = useCallback((listener: () => void) => {
        const offText = controller.text.subscribe(listener);
        const offSaved = controller.saved.subscribe('saved', listener);
        return () => { offText(); offSaved(); };
    }, [controller]);
    const badge = useSyncExternalStore(subscribeBadge, getBadge, getBadge);
    return useMemo(() => ({ saved, badge, openSaved: controller.openSaved, adoptSaved: controller.adoptSaved,
        closeSaved: controller.closeSaved }), [saved, badge, controller]);
}

/** Only the editor and its diagnostics need every draft change. */
export function useDatabaseConsoleEditor(targetKey: string) {
    const instance = useWorkbenchInstance();
    const relation = useLocationValue(instance, selectRelation);
    const completionSource = useDatabaseCompletions(targetKey, relation);
    const controller = instance.console(targetKey);
    const getText = useCallback(() => controller.text.get().sql, [controller]);
    const text = useSyncExternalStore(controller.text.subscribe, getText, getText);
    const onSelection = useCallback((range: CodeEditorSelectionRange | null) => { if (range) controller.setSelection(range); }, [controller]);
    const editorProps = useMemo(() => ({ value: text, onChange: controller.setEditorText, onSelection, completionSource,
        language: 'sql', resetKey: targetKey } satisfies CodeEditorProps), [controller, onSelection, completionSource, targetKey, text]);
    return useMemo(() => ({ text, editorProps, flushDraft: controller.flushDraft }), [text, editorProps, controller]);
}

/** Parameter fields subscribe to the selected statements' bind slots and their values. */
export function useDatabaseConsoleParameters(targetKey: string, mode: ConsoleExecution['mode']) {
    const controller = useWorkbenchInstance().console(targetKey);
    const subscribeSlots = useCallback((listener: () => void) => {
        const unsubscribeText = controller.text.subscribe(listener);
        const unsubscribeSelection = controller.selection.subscribe('selection', listener);
        const unsubscribeSaved = controller.saved.subscribe('saved', listener);
        return () => { unsubscribeText(); unsubscribeSelection(); unsubscribeSaved(); };
    }, [controller]);
    const getSlots = useMemo(() => {
        let lastText: string | undefined;
        let lastSelection: ReturnType<typeof controller.selection.get> | undefined;
        let lastSaved: ReturnType<typeof controller.saved.get> | undefined;
        type Statement = ReturnType<typeof controller.selectedStatements>[number];
        let groups: readonly (Statement & Readonly<{ place?: ConsoleStatementPlace }>)[] = [];
        return () => {
            const text = controller.text.get().sql;
            const selection = controller.selection.get('selection');
            const saved = controller.saved.get('saved');
            if (text === lastText && selection === lastSelection && saved === lastSaved) return groups;
            lastText = text;
            lastSelection = selection;
            lastSaved = saved;
            const bound = controller.selectedStatements(mode).filter(({ slots }) => slots.length > 0);
            // Only several statements with values need telling apart.
            const next: typeof groups = bound.length > 1
                ? bound.map(statement => ({ ...statement, place: consoleStatementPlace(text, statement) })) : bound;
            if (next.length !== groups.length || next.some(({ statementIndex, slots, savedQuery, place }, at) => {
                const previous = groups[at]!;
                return statementIndex !== previous.statementIndex || savedQuery !== previous.savedQuery
                    || place?.line !== previous.place?.line || place?.beginning !== previous.place?.beginning
                    || slots.length !== previous.slots.length
                    || slots.some((slot, index) => slot.index !== previous.slots[index]!.index
                        || slot.placeholder !== previous.slots[index]!.placeholder
                        || slot.savedDefault !== previous.slots[index]!.savedDefault);
            })) groups = next;
            return groups;
        };
    }, [controller, mode]);
    const parameterSlots = useSyncExternalStore(subscribeSlots, getSlots, getSlots);
    const subscribeParameters = useCallback((listener: () => void) => controller.parameterInputs.subscribe('parameters', listener), [controller]);
    const getParameters = useCallback(() => controller.parameterInputs.get('parameters'), [controller]);
    useSyncExternalStore(subscribeParameters, getParameters, getParameters);
    return { parameterSlots, readStatementInputs: controller.readStatementInputs, setStatementInputs: controller.setStatementInputs };
}
export function useWorkbenchCellState(rowKey: string, column: string) {
    const instance = useWorkbenchInstance();
    const select = useCallback((location: WorkbenchLocation) => location.relation
        ? instance.draftKey({ targetKey: location.targetKey, relation: location.relation, rowKey }) : '', [instance, rowKey]);
    const key = useLocationValue(instance, select);
    const subscribe = useCallback((listener: () => void) => instance.drafts.subscribeRow(key, listener), [instance, key]);
    const get = useCallback(() => instance.drafts.get(key), [instance, key]);
    const row = useSyncExternalStore(subscribe, get, get);
    return useMemo(() => cellStateFromDraft(row, column), [row, column]);
}

/** Subscribes directly to one row's draft without location listeners or redundant key serialization. */
export function useWorkbenchStagedRow(reviewKey: string, rowKey: string) {
    const instance = useWorkbenchInstance();
    const key = useMemo(() => draftKeyFromReviewKey(reviewKey, rowKey), [reviewKey, rowKey]);
    const subscribe = useCallback((listener: () => void) => instance.drafts.subscribeRow(key, listener), [instance, key]);
    const get = useCallback(() => instance.drafts.get(key), [instance, key]);
    return useSyncExternalStore(subscribe, get, get);
}

type StagedCellValue = Extract<WorkbenchChange['change'], { kind: 'insert' | 'update' }>['values'][number]['value'];
type StagedCellSnapshot = Readonly<{ state: WorkbenchCellState; staged: StagedCellValue | undefined }>;
const UNCHANGED_STAGED_CELL: StagedCellSnapshot = Object.freeze({
    state: Object.freeze({ kind: 'unchanged' }),
    staged: undefined,
});
const REMOVED_STAGED_CELL: StagedCellSnapshot = Object.freeze({
    state: Object.freeze({ kind: 'removed' }),
    staged: undefined,
});

/** A table cell's staged state, subscribed to this cell's projected slice so sibling edits do not re-render it. */
export function useWorkbenchStagedCell(reviewKey: string, rowKey: string, column: string) {
    const instance = useWorkbenchInstance();
    const key = useMemo(() => draftKeyFromReviewKey(reviewKey, rowKey), [reviewKey, rowKey]);
    const subscribe = useCallback((listener: () => void) => instance.drafts.subscribeRow(key, listener), [instance, key]);
    const get = useMemo(() => {
        let lastRow: WorkbenchChange | undefined;
        let hasLastRow = false;
        let lastSnapshot: StagedCellSnapshot = UNCHANGED_STAGED_CELL;
        return () => {
            const row = instance.drafts.get(key);
            if (hasLastRow && row === lastRow) return lastSnapshot;
            hasLastRow = true;
            lastRow = row;
            const state = cellStateFromDraft(row, column);
            if (state.kind === 'unchanged') {
                lastSnapshot = UNCHANGED_STAGED_CELL;
                return lastSnapshot;
            }
            if (state.kind === 'removed') {
                lastSnapshot = REMOVED_STAGED_CELL;
                return lastSnapshot;
            }
            const staged = row && row.change.kind !== 'delete'
                ? row.change.values.find(value => value.column === column)?.value
                : undefined;
            if (
                lastSnapshot.state.kind === state.kind
                && lastSnapshot.staged === staged
                && (state.kind !== 'edited' || (lastSnapshot.state.kind === 'edited' && lastSnapshot.state.old === state.old))
            ) {
                return lastSnapshot;
            }
            lastSnapshot = { state, staged };
            return lastSnapshot;
        };
    }, [instance, key, column]);
    return useSyncExternalStore(subscribe, get, get);
}

/** Statements, tables or indexes: one read per open or Refresh. Unavailable is an answer, not a failure. */
export function useDatabaseInsights(targetKey: string, request: Exclude<DatabaseStatsReadV1, { group: 'activity' }>, presented = true) {
    const instance = useWorkbenchInstance();
    const resource = instance.stats(targetKey, request);
    const snapshot = useResource(resource, { demand: presented });
    return useMemo(() => ({ observation: snapshot.data, status: projectWorkbenchStatus(snapshot), error: snapshot.error,
        refresh: () => {
            instance.renewStatisticsDemand(targetKey, request.group, snapshot.data?.status === 'available');
            return resource.refresh();
        } }), [snapshot, resource, instance, targetKey, request.group]);
}

/**
 * Opening Insights reads the numbers again: another page (Overview, an earlier open) may hold an older sample. That
 * sample stays on screen until the answer arrives; `earlier` names it, because it is not this look.
 */
export function useReadOnOpen(targetKey: string, request: Exclude<DatabaseStatsReadV1, { group: 'activity' }>, presented: boolean) {
    const instance = useWorkbenchInstance();
    const resource = instance.stats(targetKey, request);
    const earlier = useMemo(() => resource.get().data, [resource]);
    const reread = useRef<typeof resource | null>(null);
    useEffect(() => {
        if (!presented || reread.current === resource) return;
        reread.current = resource;
        if (earlier !== undefined) resource.invalidate();
    }, [presented, resource, earlier]);
    return earlier;
}

export function statsContinuationOffset(completeness: DatabaseCompletenessV1 | undefined) {
    const continuation = completeness?.complete === false ? completeness.continuation : undefined;
    return continuation?.kind === 'stats' ? continuation.offset : undefined;
}

export function useSchemaStatsPage(targetKey: string, schema: string, group: 'tables' | 'indexes') {
    const identity = useMemo(() => ({ targetKey, schema, group }), [targetKey, schema, group]);
    const { after, next, previousPage } = usePageCursor(identity, 0);
    const request = useMemo<Extract<DatabaseStatsReadV1, { group: 'tables' | 'indexes' }>>(() => ({
        kind: 'stats.read', group, selection: { schema, page: { rows: WORKBENCH_DISPLAY_PAGE_ROWS, offset: after ?? 0 } },
    }), [after, group, schema]);
    return { request, next, previousPage };
}

export function useDatabaseSchemaStats(targetKey: string, schema: string, group: 'tables' | 'indexes') {
    const { request, next, previousPage } = useSchemaStatsPage(targetKey, schema, group);
    const stats = useDatabaseInsights(targetKey, request);
    const offset = statsContinuationOffset(stats.observation?.status === 'available' ? stats.observation.completeness : undefined);
    return useMemo(() => ({ ...stats, previousPage, nextPage: offset === undefined ? undefined : () => next(offset) }),
        [stats, previousPage, next, offset]);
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
const useUnknownMachine = () => false;
/** Whether the host says this database's Machine cannot be reached; a host that does not say never calls it offline. */
export function useDatabaseMachineOffline(serverId: string | undefined, machineId: string | undefined): boolean {
    const useMachineOffline = useHostDatabaseWorkbench()?.useActivityMachineOffline ?? useUnknownMachine;
    return useMachineOffline(serverId, machineId);
}
/** Whether the computer that opens this connection belongs to another person, so its owner can read the sign-in it gets. */
export function useSomebodyElsesComputer(machineId: string | 'page'): boolean {
    const useTheirs = useHostDatabaseWorkbench()?.useSomebodyElsesComputer ?? useUnknownMachine;
    return useTheirs(machineId);
}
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
    configuredIntervalMs: number | null, refreshOnReveal = true) {
    const intervalMs = configuredIntervalMs ?? 0;
    const instance = useWorkbenchInstance();
    const selected = useMemo(() => {
        if (!presented) return null;
        try {
            return { resource: instance.activity(targetKey, request), placement: instance.target(targetKey).placement };
        } catch { return null; }
    }, [instance, targetKey, request, presented]);
    const { resource, placement } = selected ?? {};
    const offline = useDatabaseMachineOffline(placement?.serverId, placement?.machineId);
    const subscribe = useCallback((listener: () => void) => resource?.subscribe(listener) ?? (() => undefined), [resource]);
    const get = useCallback(() => resource?.getSnapshot() ?? noActivity, [resource]);
    const snapshot = useSyncExternalStore(subscribe, get, get);
    const releaseActivity = useRef<(() => void) | null>(null);
    useEffect(() => () => {
        releaseActivity.current?.();
        releaseActivity.current = null;
    }, [resource, offline, refreshOnReveal]);
    useEffect(() => {
        if (!resource || offline) return;
        const previous = releaseActivity.current;
        const { value, error } = resource.getSnapshot();
        // Keep the selected read alive while the Account cadence changes.
        releaseActivity.current = resource.retainAutoRefresh({ intervalMs,
            ...(previous || (!refreshOnReveal && value !== null && error === null) ? { refreshOnRetain: false } : {}) });
        previous?.();
    }, [resource, offline, intervalMs, refreshOnReveal]);
    return useMemo(() => ({ observation: snapshot.value ?? undefined,
        loading: snapshot.loading, error: snapshot.error,
        supported: resource !== undefined, offline, autoRefreshEnabled: intervalMs > 0 && !offline, refresh: () => {
            if (!resource) return;
            instance.retryReadDemand(targetKey);
            return resource.refresh();
        } }),
    [snapshot, resource, intervalMs, offline, instance, targetKey]);
}
