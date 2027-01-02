import { bindSavedDatabaseQueryParametersV1, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import {
    type DatabaseDescriptorV1,
    type DatabaseFailureCauseV1,
    type DatabaseReadStatementInputV1,
    type DatabaseOperationResultV1,
    type DatabaseStatementV1,
    type DatabaseValueV1,
} from '@happier-dev/plugin-sdk/database';
import type { DatabaseStatementParameterSlotV1 } from '@happier-dev/databases/statements';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import { databaseActionLocalIdV1, projectReturnedDatabaseFailureV1 } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionConfirmationDeclined, type PluginActionExecution } from '@happier-dev/plugin-ui/actionSettlement';
import { pluginJsonValuesEqual, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { createConsoleState } from './consoleState.js';
import type { WorkbenchClient, WorkbenchOptions, WorkbenchControlBinding } from './models.js';
import { createKeyedState } from './state.js';
import { projectConsoleBindSlots, selectConsoleStatements, tryReadConsoleStatementLayout, type ConsoleSelection, type SelectedStatement } from './consoleSelection.js';
import { parameterInput, readConsoleParameter, type ConsoleParameterInput, type ConsoleParameterInputs } from './consoleParameters.js';
import { databaseActionSettlement } from './actionSettlement.js';
import { workbenchTargetKey } from '../targetIdentity.js';
import { nativeStatementParameters, savedQueryParameterKey } from '../statementParameters.js';
import { advanceSavedQueryStatus, matchesSavedQuerySql, savedQueryRef, type SavedQuery } from './savedQueries.js';

type ConsoleReadRequest = DatabaseReadStatementInputV1 | DatabaseStatementReadSavedQueryInputV1;

function nextStatementPage(result?: DatabaseOperationResultV1) {
    if (!result?.ok || result.operation !== 'statement.run') return undefined;
    const page = result.results.at(-1);
    if (!page || page.completeness.complete) return undefined;
    const { continuation } = page.completeness;
    if (continuation?.kind === 'rerun' || continuation?.kind === 'provider') {
        return { continuation, rowCount: page.rows.length };
    }
    return undefined;
}

export function hasPricedDatabaseStatements(descriptor: DatabaseDescriptorV1): boolean {
    return descriptor.capabilities.some(capability =>
        capability.operation === 'statement.run' && capability.available && capability.pricing === 'provider_bytes');
}

export type ConsoleExecution = Readonly<{
    mode: 'read' | 'write'; running: boolean;
    result?: DatabaseOperationResultV1;
    /** Rows of the statement before this page. */
    rowOffset?: number;
    error?: Readonly<{
        message: string; hint?: string; code?: string; phase?: string; requestId?: string; outcomeUnknown?: true;
        /** The statement was sent in Write, whatever mode the editor is in now. */
        sentAsWrite?: true;
        transactionNotCommitted?: true;
        sentAsAnalyze?: true;
        cause?: DatabaseFailureCauseV1;
        details?: unknown;
        /** The Action itself was refused, with a cause: the host has the words for it. */
        refusal?: PluginActionExecution;
        range?: ConsoleSelection; positionedIn?: string; statementRange?: ConsoleSelection;
    }>;
}>;
export function createConsoleSavedState() {
    return {
        saved: createKeyedState<SavedQuery | null>(() => null),
        savedListRevision: createKeyedState(() => 0),
        /** The Console's failed write, kept while a saved query stands in its place; the rail marks Console with it. */
        writeFailure: createKeyedState<ConsoleExecution['error'] | null>(() => null),
    };
}

export type WorkbenchConsoleHost = Readonly<{
    consoleSavedState(targetKey: string): ReturnType<typeof createConsoleSavedState>;
    consoleState(targetKey: string): ReturnType<typeof createConsoleState>;
    target(targetKey: string): DatabaseDescriptorV1;
    statementRanges: WorkbenchOptions['statementRanges'];
    client: Pick<WorkbenchClient, 'presentDeviceStorageError' | 'readDemandSubscriptionId' | 'writeDemandSubscriptionId' | 'retryReadDemand'>;
}>;
/**
 * For each statement of an edited draft, the earlier statement it certainly is. Its typed values may go to a write, so
 * a statement that can't be told apart stays unmatched and is asked again.
 */
function matchConsoleStatements(before: readonly string[], after: readonly string[]): readonly (number | undefined)[] {
    // One statement edited where it stands, or none: every statement keeps its place.
    if (before.length === after.length && after.filter((sql, index) => sql !== before[index]).length <= 1) {
        return after.map((_sql, index) => index);
    }
    const indicesOf = (statements: readonly string[]) => {
        const indices = new Map<string, number[]>();
        statements.forEach((sql, index) => { indices.set(sql, [...indices.get(sql) ?? [], index]); });
        return indices;
    };
    const earlier = indicesOf(before);
    const matched: (number | undefined)[] = after.map(() => undefined);
    for (const [sql, indices] of indicesOf(after)) {
        const sources = earlier.get(sql) ?? [];
        // Equal statements keep their order. When one was copied or removed, nothing tells which is the earlier one.
        if (sources.length !== indices.length) continue;
        sources.forEach((source, position) => { matched[indices[position]!] = source; });
    }
    return matched;
}

export function createConsole(instance: WorkbenchConsoleHost, targetKey: string, pageRows?: number) {
    const text = instance.consoleState(targetKey);
    const selection = createKeyedState<ConsoleSelection>(() => ({ start: 0, end: 0 }));
    const execution = createKeyedState<ConsoleExecution>(() => ({ mode: 'read', running: false }));
    const parameterInputs = createKeyedState<readonly ReadonlyMap<string | number, ConsoleParameterInput>[]>(() => []);
    // The saved query the Console holds, with its SQL; a page-local leaf, never a setting.
    const { saved, savedListRevision, writeFailure } = instance.consoleSavedState(targetKey);
    let cancellation = new AbortController();
    let opening = new AbortController();
    // What the person has open. A save, verify or delete answering after they moved on leaves it alone.
    let held = {};
    let closed = false;
    function flushDraft() {
        return text.flushDraft().catch(instance.client.presentDeviceStorageError);
    }
    let originalRead: ConsoleReadRequest | undefined;
    let originalRawRead: { statement: SelectedStatement; draft: ReturnType<typeof statementLayout> } | undefined;
    let originalTarget: DatabaseDescriptorV1['target'] | undefined;
    // The requested page offset is absent when a saved-query open detaches the running result.
    let requestedOffset: number | undefined;
    /** The full editor text when the attached execution started. */
    let ranSql: string | undefined;
    function keepWriteFailure(error: ConsoleExecution['error']) {
        if (!error?.sentAsWrite) return;
        // Its line marks belong to the text it came from, which is no longer in the editor.
        const { range, positionedIn, statementRange, ...failure } = error;
        writeFailure.set('write', failure);
    }
    function detachQueryExecution(keepExecution = false) {
        requestedOffset = undefined;
        ranSql = undefined;
        originalRead = undefined;
        originalRawRead = undefined;
        originalTarget = undefined;
        // An admitted run can still settle, but its answer no longer belongs to the editor.
        const current = execution.get('run');
        execution.set('run', keepExecution ? { ...current } : { mode: 'read', running: current.running });
    }
    function pageRead(result?: DatabaseOperationResultV1) {
        const next = nextStatementPage(result);
        return next && originalRead && originalTarget ? { next, read: originalRead, target: originalTarget } : undefined;
    }
    function resetQueryExecution() {
        held = {};
        detachQueryExecution();
        parameterInputs.set('parameters', []);
    }
    /** Back in the Console, a kept failure shows again beside what a later run answered. */
    function showWriteFailure() {
        const { mode, running, result, rowOffset, error } = execution.get('run');
        const failure = writeFailure.get('write');
        if (!failure || saved.get('saved') || running || error?.sentAsWrite) return;
        execution.set('run', { mode, running, ...(result?.ok ? { result, ...(rowOffset ? { rowOffset } : {}) } : {}), error: failure });
        writeFailure.set('write', null);
    }
    type ReadableDraft = { sql: string; layout: NonNullable<ReturnType<typeof tryReadConsoleStatementLayout>> };
    let draft: { sql: string; engine: string; layout: ReadableDraft['layout']; lastReadable?: ReadableDraft } | undefined;
    function statementLayout(sql = text.get().sql) {
        const { engine } = instance.target(targetKey);
        if (draft?.sql !== sql || draft.engine !== engine) {
            const layout = tryReadConsoleStatementLayout(sql, engine);
            const lastReadable = layout ? { sql, layout } : draft?.engine === engine ? draft.lastReadable : undefined;
            draft = { sql, engine, layout: layout ?? [], lastReadable };
        }
        return draft;
    }
    function editDraft<T>(sql: string, edit: (sql: string) => T): T {
        const inputs = parameterInputs.get('parameters');
        if (sql === text.get().sql || inputs.length === 0) return edit(sql);
        const previous = statementLayout().lastReadable;
        const current = statementLayout(sql).lastReadable;
        if (!previous || !current || current === previous) return edit(sql);

        // Blanks around a statement don't make it another one; the SQL itself is never changed.
        const before = previous.layout.map(({ start, end }) => previous.sql.slice(start, end).trim());
        const after = current.layout.map(({ start, end }) => sql.slice(start, end).trim());
        const matched = matchConsoleStatements(before, after);
        const next: (typeof inputs)[number][] = [];
        matched.forEach((previousIndex, index) => {
            const values = previousIndex === undefined ? undefined : inputs[previousIndex];
            if (values?.size) next[index] = values;
        });
        const result = edit(sql);
        if (next.length !== inputs.length || inputs.some((values, index) => values !== next[index])) {
            parameterInputs.set('parameters', next);
        }
        return result;
    }
    function keyInputs(statementIndex: number, inputs: ConsoleParameterInputs) {
        const { engine, layout } = statementLayout();
        const keyed = new Map<string | number, ConsoleParameterInput>();
        for (const slot of layout[statementIndex]?.parameterSlots ?? []) {
            const input = inputs[slot.index - 1];
            if (input !== undefined) keyed.set(savedQueryParameterKey(slot, engine), input);
        }
        return keyed;
    }
    function readStatementInputs(statementIndex: number, slots: readonly DatabaseStatementParameterSlotV1[]): ConsoleParameterInputs {
        const keyed = parameterInputs.get('parameters')[statementIndex];
        if (!keyed?.size) return [];
        const { engine } = statementLayout();
        const inputs: (ConsoleParameterInput | undefined)[] = [];
        for (const slot of slots) {
            const input = keyed.get(savedQueryParameterKey(slot, engine));
            if (input !== undefined) inputs[slot.index - 1] = input;
        }
        return inputs;
    }
    function projectSavedParameterDefinitions(held: SavedQuery, savedSql: string, current: ReturnType<typeof statementLayout>) {
        const { engine, sql, layout, lastReadable } = current;
        const original = savedSql === sql ? layout
            : savedSql === lastReadable?.sql ? lastReadable.layout
            : tryReadConsoleStatementLayout(savedSql, engine);
        return new Map(original?.[0]?.parameterSlots.map((slot, position) =>
            [savedQueryParameterKey(slot, engine), held.parameters[position]]));
    }
    let savedProjection: {
        query: SavedQuery;
        engine: string;
        definitions: ReturnType<typeof projectSavedParameterDefinitions>;
    } | undefined;
    function savedParameterDefinitions(held = saved.get('saved'), current?: ReturnType<typeof statementLayout>) {
        if (held?.sql === undefined || held.parameters.length === 0) return undefined;
        const source = current ?? statementLayout();
        if (savedProjection?.query !== held || savedProjection.engine !== source.engine) {
            savedProjection = { query: held, engine: source.engine, definitions: projectSavedParameterDefinitions(held, held.sql, source) };
        }
        return savedProjection.definitions;
    }
    function readParameterDefinitions(current: ReturnType<typeof statementLayout>, query = saved.get('saved')) {
        return current.layout.length === 1 ? savedParameterDefinitions(query, current) : undefined;
    }
    type ProjectedSlot = ReturnType<typeof projectConsoleBindSlots>['slots'][number] & Readonly<{ savedDefault?: DatabaseValueV1 }>;
    function projectStatement(statement: SelectedStatement, current: ReturnType<typeof statementLayout>,
        definitions: ReturnType<typeof savedParameterDefinitions>) {
        const { engine, layout } = current;
        const { slots, unmatched } = projectConsoleBindSlots(statement, engine, layout);
        const projectedSlots: readonly ProjectedSlot[] = definitions ? slots.map(slot => {
            const savedDefault = definitions.get(savedQueryParameterKey(slot, engine))?.defaultValue;
            return savedDefault ? { ...slot, savedDefault, defaultInput: parameterInput(savedDefault) } : slot;
        }) : slots;
        return { ...statement, unmatched, slots: projectedSlots };
    }
    function selectedStatements(mode: ConsoleExecution['mode'], includeSavedOperand = false, current = statementLayout()) {
        const { sql, layout } = current;
        const selected = selection.get('selection');
        const held = saved.get('saved');
        const definitions = mode === 'read' ? readParameterDefinitions(current) : undefined;
        return selectConsoleStatements(sql, selected, mode, () => layout).map(statement => {
            const projected = projectStatement(statement, current, definitions);
            const savedQuery = mode === 'read' && (includeSavedOperand || projected.slots.length > 0)
                && held && matchesSavedQuerySql(held, sql)
                && (selected.start === selected.end || matchesSavedQuerySql(held, statement.sql))
                ? held : null;
            return { ...projected, savedQuery };
        });
    }
    function readStatementOperand({ sql, slots, statementIndex, unmatched }: ReturnType<typeof projectStatement>,
        savedQuery: SavedQuery | null, pinned: boolean): DatabaseStatementV1 {
        const invalidParameter = () => new PluginError({
            code: 'invalid_parameters', message: 'A parameter does not match its selected type.',
        });
        if (unmatched) throw invalidParameter();
        const inputs = readStatementInputs(statementIndex, slots);
        const overrides = slots.map(slot => {
            const draft = inputs[slot.index - 1];
            if (draft === undefined) return undefined;
            const value = readConsoleParameter(draft);
            if (value === undefined) throw invalidParameter();
            return value;
        });
        if (pinned && !overrides.some(value => value !== undefined)) return { sql, parameters: [] };
        const values: readonly DatabaseValueV1[] = savedQuery
            ? bindSavedDatabaseQueryParametersV1({ parameters: overrides }, { ...savedQuery, sql }).statement.parameters
            : overrides.map((override, position) => {
                const value = override ?? slots[position]!.savedDefault;
                if (!value) throw new PluginError({ code: 'invalid_parameters', message: 'missing_parameter_value' });
                return value;
            });
        const parameters = pinned ? values : nativeStatementParameters(slots.map(slot => slot.bindIndex), values);
        return { sql, parameters: [...parameters] };
    }
    function rawParametersChanged(query: SavedQuery): boolean {
        if (!originalRawRead || !originalRead || 'savedQuery' in originalRead) return false;
        // An editor selection can move while a result is open. Rebind the statement that actually ran.
        const { statement, draft } = originalRawRead;
        const projected = projectStatement(statement, draft, readParameterDefinitions(draft, query));
        try {
            const { parameters } = readStatementOperand(projected, null, false);
            return !pluginJsonValuesEqual(originalRead.statement.parameters, parameters);
        } catch (error) {
            if (!isPluginError(error)) throw error;
            return true;
        }
    }

    function readDemand(target: DatabaseDescriptorV1['target'], signal: AbortSignal) {
        instance.client.retryReadDemand?.(target);
        return instance.client.readDemandSubscriptionId?.(target, signal);
    }
    function binding(explainMode?: 'plan' | 'analyze', page = false, estimateOnly = false): WorkbenchControlBinding {
        let submitted: ReturnType<typeof selectConsoleStatements> = [];
        let submittedSql: string | undefined;
        let sentAsWrite = false;
        const controller: PluginUiActionControlController = {
            async prepare({ signal }) {
                if (closed || signal.aborted || execution.get('run').running) return null;
                const heldExecution = execution.get('run');
                const mode = heldExecution.mode;
                sentAsWrite = !explainMode && !page && mode === 'write';
                if (page) {
                    const continuationRead = pageRead(heldExecution.result);
                    if (!continuationRead) return null;
                    const { next, read: { subscriptionId: previousId, ...read }, target } = continuationRead;
                    const subscriptionId = previousId === undefined ? undefined : await readDemand(target, signal);
                    if (closed || signal.aborted || execution.get('run') !== heldExecution) return null;
                    const demand = subscriptionId === undefined ? {} : { subscriptionId };
                    const { continuation, rowCount } = next;
                    requestedOffset = continuation.kind === 'provider'
                        ? (heldExecution.rowOffset ?? 0) + rowCount
                        : continuation.demand.window?.kind === 'rows' ? continuation.demand.window.offset : 0;
                    execution.set('run', { mode, running: true, result: heldExecution.result,
                        ...(heldExecution.rowOffset ? { rowOffset: heldExecution.rowOffset } : {}) });
                    const input = continuation.kind === 'provider'
                        ? { ...read, ...demand, pricing: continuation.request }
                        : { ...read, ...demand, demand: continuation.demand };
                    return { input: projectNativeJsonValueForTransport(input) };
                }
                const sql = text.get().sql;
                const descriptor = instance.target(targetKey);
                if (estimateOnly && (mode !== 'read' || !hasPricedDatabaseStatements(descriptor))) return null;
                const { target } = descriptor;
                const current = statementLayout();
                const statements = selectedStatements(explainMode ? 'read' : mode, !explainMode, current);
                if (!statements.length) {
                    // Preserve the execution lexer's refusal for an unfinished unselected draft.
                    instance.statementRanges(sql, descriptor.engine);
                    return null;
                }
                void flushDraft();
                // The saved-query Action resolves the pinned revision and its connection itself.
                const savedOperand = explainMode ? null : statements[0]!.savedQuery;
                let operands: DatabaseStatementV1[];
                try {
                    operands = statements.map(statement => readStatementOperand(statement, statement.savedQuery, Boolean(savedOperand)));
                } catch (error) {
                    if (!isPluginError(error)) throw error;
                    execution.set('run', { mode, running: false, error: { code: error.code, message: error.message } });
                    return null;
                }
                const demandMatches = !savedOperand || workbenchTargetKey(target) === workbenchTargetKey({
                    kind: 'connection', ...savedOperand.connectionRef,
                });
                let subscriptionId: string | undefined;
                if (!explainMode && mode === 'write') subscriptionId = instance.client.writeDemandSubscriptionId?.(target);
                else if (demandMatches) subscriptionId = await readDemand(target, signal);
                if (closed || signal.aborted || execution.get('run') !== heldExecution) return null;
                const demand: Pick<DatabaseReadStatementInputV1, 'subscriptionId'> =
                    subscriptionId === undefined ? {} : { subscriptionId };
                submitted = statements;
                submittedSql = sql;
                ranSql = sql;
                requestedOffset = 0;
                if (!explainMode && mode === 'read') {
                    const readDemand: Pick<DatabaseReadStatementInputV1, 'subscriptionId' | 'demand'> =
                        pageRows === undefined ? demand : { ...demand, demand: { rows: pageRows } };
                    const read: ConsoleReadRequest = savedOperand
                        ? { operation: 'statement.run', mode, savedQuery: savedQueryRef(savedOperand), parameters: operands[0]!.parameters, ...readDemand }
                        : { operation: 'statement.run', target, mode, statement: operands[0]!, ...readDemand };
                    originalRead = estimateOnly ? { ...read, pricing: { kind: 'estimate' } } : read;
                    originalRawRead = savedOperand ? undefined : { statement: statements[0]!, draft: current };
                    originalTarget = target;
                    execution.set('run', { mode, running: true });
                    return { input: projectNativeJsonValueForTransport(originalRead) };
                }
                originalRead = undefined;
                originalRawRead = undefined;
                execution.set('run', { mode, running: true });
                const input = explainMode
                    ? { operation: 'statement.explain', target, statement: operands[0]!, mode: explainMode, accessMode: 'read', ...demand }
                    : { operation: 'statement.run', target, mode, executionMode: 'transaction', statements: operands, ...demand };
                return { input: projectNativeJsonValueForTransport(input) };
            },
            onSettled(value) {
                if (closed) return;
                const settled = databaseActionSettlement(value, explainMode ? 'statement.explain' : 'statement.run');
                const { mode, result: previousResult, rowOffset } = execution.get('run');
                function finish(outcome: Omit<ConsoleExecution, 'mode' | 'running'>) {
                    if (requestedOffset === undefined) keepWriteFailure(outcome.error);
                    const answer = requestedOffset === undefined ? execution.get('run') : { mode, ...outcome };
                    execution.set('run', { ...answer, running: false });
                    showWriteFailure();
                }
                const retainedPage = page && previousResult?.ok ? previousResult : undefined;
                const retained = retainedPage ? { result: retainedPage, ...(rowOffset ? { rowOffset } : {}) } : {};
                if (settled.status === 'success') {
                    const result = settled.result;
                    if (result.ok) {
                        if (!estimateOnly && requestedOffset !== undefined && result.operation === 'statement.run' && result.provenance) {
                            const query = saved.get('saved');
                            const { savedQuery: ref, status } = result.provenance;
                            // Trust on a revision only advances. A delayed result can predate a local Verify or Deprecate.
                            if (query) {
                                const updated = advanceSavedQueryStatus(query, ref, status);
                                if (updated !== query) saved.set('saved', updated);
                            }
                        }
                        finish({ result, ...(requestedOffset ? { rowOffset: requestedOffset } : {}) });
                        if (estimateOnly || page) return;
                        const finishedAt = Date.now();
                        void text.recordMany(submitted.map(({ sql }, index) => {
                            const statement = result.operation === 'statement.run' ? result.results[index] : undefined;
                            const rowCount = statement?.columns.length && statement.completeness.complete
                                ? String(statement.rows.length) : statement?.affectedRows;
                            return { sql, finishedAt, rowCount };
                        })).catch(instance.client.presentDeviceStorageError);
                    } else {
                        const cause = 'cause' in result ? result.cause : undefined;
                        const statement = submitted[cause?.statementIndex ?? 0];
                        if (!explainMode && !estimateOnly && result.status === 'failed' && cause?.source === 'engine' && statement) {
                            void text.record({ sql: statement.sql, finishedAt: Date.now(), failed: true }).catch(instance.client.presentDeviceStorageError);
                        }
                        const characters = statement ? [...statement.sql] : [];
                        const offset = cause?.position && statement ? characters.slice(0, cause.position - 1).join('').length + statement.range.start : undefined;
                        const transactionNotCommitted = sentAsWrite &&
                            projectReturnedDatabaseFailureV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1, { mode: 'write' }, result)?.details !== undefined;
                        finish({ result, ...retained, error: { code: result.code,
                            ...(cause ? { cause } : {}),
                            message: cause?.message ?? ('reason' in result ? result.reason ?? result.code : result.code),
                            ...(cause?.hint ? { hint: cause.hint } : {}),
                            ...(result.status === 'outcome_unknown' ? { outcomeUnknown: true } : {}),
                            ...(sentAsWrite ? { sentAsWrite } : {}),
                            ...(transactionNotCommitted ? { transactionNotCommitted: true } : {}),
                            ...(explainMode === 'analyze' ? { sentAsAnalyze: true } : {}),
                            ...(statement ? { statementRange: statement.range } : {}),
                            ...(offset === undefined ? {} : { positionedIn: submittedSql,
                                range: { start: offset, end: offset + (characters[(cause?.position ?? 1) - 1]?.length ?? 0) } }) } });
                    }
                } else if (!isPluginActionConfirmationDeclined(settled) && (settled.status === 'error' || settled.status === 'outcomeUnknown')) {
                    const details = settled.details;
                    const detailPhase = details && typeof details === 'object' && 'phase' in details ? details.phase : undefined;
                    const phase = settled.failureCause?.phase ?? (typeof detailPhase === 'string' ? detailPhase : undefined);
                    finish({ ...retained, error: {
                        code: settled.code, message: settled.message,
                        ...(details === undefined ? {} : { details }),
                        ...(settled.status === 'error' && settled.failureCause ? { refusal: settled } : {}),
                        ...(phase ? { phase } : {}),
                        ...(settled.requestId ? { requestId: settled.requestId } : {}),
                        ...(settled.status === 'outcomeUnknown' ? { outcomeUnknown: true } : {}),
                        ...(sentAsWrite ? { sentAsWrite } : {}),
                    } });
                } else finish(retained);
                submitted = [];
                submittedSql = undefined;
            },
        };
        return { action: databaseActionLocalIdV1(explainMode ? DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1 : DATABASE_STATEMENT_RUN_ACTION_ID_V1),
            controller, get signal() { return cancellation.signal; } };
    }
    const run = binding();
    const next = binding(undefined, true);
    const estimate = binding(undefined, false, true);
    const explain = binding('plan');
    const analyze = binding('analyze');
    return {
        text, selection, execution, parameterInputs, saved, savedListRevision, selectedStatements, readStatementInputs, savedParameterDefinitions,
        /** The Console holds one saved query: reading the next one to open ends an earlier read still under way. */
        beginOpening() {
            opening.abort();
            opening = new AbortController();
            return opening.signal;
        },
        held: () => held,
        /** Open a saved revision: its SQL becomes the Console text. */
        openSaved(query: SavedQuery & { sql: string }) {
            if (closed) return;
            if (!saved.get('saved')) keepWriteFailure(execution.get('run').error);
            saved.set('saved', query);
            resetQueryExecution();
            return text.edit(query.sql).catch(instance.client.presentDeviceStorageError);
        },
        /** A save, verify or deprecate answered with this revision of the SQL the Console holds. */
        adoptSaved(query: SavedQuery, sql: string, from = held): boolean {
            if (closed) return false;
            savedListRevision.set('list', savedListRevision.get('list') + 1);
            if (from !== held) return false;
            const run = execution.get('run');
            const pinned = originalRead && 'savedQuery' in originalRead ? originalRead.savedQuery : undefined;
            const adopted = { ...query, sql };
            const firstInputs = !saved.get('saved') ? parameterInputs.get('parameters')[0] : undefined;
            if (firstInputs?.size && matchesSavedQuerySql(adopted, text.get().sql)) {
                // A first save turns the raw draft's values into defaults. Keep inputs only for slots left without one.
                const defaults = readParameterDefinitions(statementLayout(), adopted);
                const remaining = new Map(firstInputs);
                for (const [key, definition] of defaults ?? []) {
                    if (definition.defaultValue !== undefined) remaining.delete(key);
                }
                if (remaining.size !== firstInputs.size) parameterInputs.set('parameters', [remaining]);
            }
            if ((pinned && pinned.rowId !== query.rowId) || (ranSql !== undefined && !matchesSavedQuerySql(adopted, ranSql))
                || rawParametersChanged(adopted)) {
                keepWriteFailure(run.error);
                detachQueryExecution();
            }
            saved.set('saved', adopted);
            return true;
        },
        closeSaved() {
            held = {};
            saved.set('saved', null);
            showWriteFailure();
        },
        newQuery() {
            opening.abort();
            keepWriteFailure(execution.get('run').error);
            resetQueryExecution();
            selection.set('selection', { start: 0, end: 0 });
            saved.set('saved', null);
            showWriteFailure();
            return text.edit('').catch(instance.client.presentDeviceStorageError);
        },
        /** The open query was deleted: its SQL stays as unsaved Console text. */
        savedDeleted(from = held) {
            if (closed) return;
            savedListRevision.set('list', savedListRevision.get('list') + 1);
            if (from !== held) return;
            if (originalRead && 'savedQuery' in originalRead) detachQueryExecution(true);
            saved.set('saved', null);
            showWriteFailure();
        },
        setText: (sql: string) => editDraft(sql, text.edit).catch(instance.client.presentDeviceStorageError),
        setEditorText(sql: string) {
            if (!closed) editDraft(sql, text.stageDraft);
        },
        flushDraft,
        dismissError(error: NonNullable<ConsoleExecution['error']>) {
            const held = execution.get('run');
            if (held.error === error) execution.set('run', {
                mode: held.mode, running: false, ...(held.result?.ok ? { result: held.result, ...(held.rowOffset ? { rowOffset: held.rowOffset } : {}) } : {}),
            });
        },
        setSelection: (value: ConsoleSelection) => { const held = selection.get('selection'); if (held.start !== value.start || held.end !== value.end) selection.set('selection', value); },
        setMode: (mode: ConsoleExecution['mode']) => { const held = execution.get('run'); if (held.mode !== mode) execution.set('run', { ...held, mode }); },
        setParameters: (value: readonly (readonly DatabaseValueV1[])[]) => { parameterInputs.set('parameters', value.map((inputs, index) => keyInputs(index, inputs.map(parameterInput)))); },
        setStatementInputs(statementIndex: number, inputs: ConsoleParameterInputs) {
            const next = parameterInputs.get('parameters').slice();
            const keyed = keyInputs(statementIndex, inputs);
            next[statementIndex] = new Map([...next[statementIndex] ?? [], ...keyed]);
            parameterInputs.set('parameters', next);
        },
        run: () => run, estimate: () => estimate, next: () => next, canContinue: (result?: DatabaseOperationResultV1) => pageRead(result) !== undefined, explain: (mode: 'plan' | 'analyze' = 'plan') => mode === 'analyze' ? analyze : explain,
        cancel: async () => {
            if (!execution.get('run').running) return;
            const running = cancellation;
            cancellation = new AbortController();
            running.abort();
        },
        close() {
            closed = true;
            opening.abort();
            void flushDraft();
            saved.set('saved', null);
            writeFailure.set('write', null);
            parameterInputs.set('parameters', []);
            execution.set('run', { mode: 'read', running: false });
        },
    };
}
export type WorkbenchConsole = ReturnType<typeof createConsole>;
