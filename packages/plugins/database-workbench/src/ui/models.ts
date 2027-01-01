import type {
    DatabaseAccessReadResultV1,
    DatabaseCellResultV1,
    DatabaseCellV1,
    DatabaseDescriptorV1,
    DatabaseEditV1,
    DatabaseFailureV1,
    DatabaseFilterV1,
    DatabaseOperationInputV1,
    DatabaseOperationResultV1,
    DatabaseOrderV1,
    DatabaseRelationV1,
    DatabaseTargetV1,
    DatabaseTargetsListInputV1,
    DatabaseTargetsListResultV1,
    DatabaseValueRangeV1,
    DatabaseWriteValueV1,
    DatabaseStatementRunInputV1,
    DatabaseStatementExplainInputV1,
    DatabaseEditsApplyInputV1,
    DatabaseCompletenessV1,
    DatabaseStatsObservationV1,
} from '@happier-dev/plugin-sdk/database';
import type { ConsoleDeviceStorage } from './consoleState.js';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import type { PluginActionExecution } from '@happier-dev/plugin-ui/actionSettlement';
import type { HostDatabaseActivityResource, HostDatabaseLastLook } from '@happier-dev/plugin-ui/databaseWorkbench';

/** Spread on the existing Action.Control; it contains preparation and settlement, never an executor. */
export type WorkbenchControlBinding = Readonly<{ action: string; controller: PluginUiActionControlController; signal?: AbortSignal }>;

export type DatabaseCompletionMetadata = Readonly<{
    schemas?: readonly Readonly<{ name: string }>[];
    relations?: readonly Readonly<{ name: string; kind: string }>[];
    columns?: readonly Readonly<{ name: string; nativeType: string }>[];
}>;

export type WorkbenchStatus = 'loading' | 'ready' | 'empty' | 'offline' | 'stale' | 'unavailable';
export type WorkbenchLocation = Readonly<{
    targetKey: string;
    relation?: DatabaseRelationV1;
    mode: 'data' | 'structure' | 'console' | 'overview' | 'insights';
    conditions?: DatabaseFilterV1;
    sort: readonly DatabaseOrderV1[];
    columns: readonly string[];
    page: Readonly<{ rows: number; continuation?: Extract<DatabaseOperationInputV1, { operation: 'rows.read' }>['page']['continuation']; offset: number }>;
    fkTrail: readonly Readonly<{ relation: DatabaseRelationV1; conditions?: DatabaseFilterV1;
        mode?: WorkbenchLocation['mode']; sort?: WorkbenchLocation['sort']; columns?: WorkbenchLocation['columns']; page?: WorkbenchLocation['page'] }>[];
}>;
export type WorkbenchAccess = DatabaseAccessReadResultV1;
export type WorkbenchTarget = Readonly<{
    targetKey: string; target: DatabaseTargetV1; name: string; engineLabel: string; databaseName?: string;
    /** The one facts line under the name (engines.ts `databaseFacts`): the rail tab's picker says what the page header says. */
    facts: string;
    connectedBy: string | null;
    /** Where discovery found a service's or an env file's database ("DATABASE_URL in web"); null otherwise. */
    foundIn: Readonly<{ variable: string; place: string }> | null;
    endpointLabel: string | null;
}>;
export type DatabaseTargets = Readonly<{
    targets: readonly WorkbenchTarget[];
    looked: readonly string[];
    dotenvUnavailable?: Readonly<NonNullable<DatabaseTargetsListResultV1['dotenvUnavailable']>>;
    completeness: DatabaseCompletenessV1;
}>;
export type DatabaseRelations = Readonly<{
    schemas: readonly Readonly<{ name: string; relations: readonly Readonly<{
        name: string; kind: 'table' | 'view' | 'matview'; approxRows: string | null;
    }>[] }>[];
    completeness: DatabaseCompletenessV1;
}>;
export type WorkbenchChange = Readonly<{
    targetKey: string; rowKey: string; label: string; relation: DatabaseRelationV1; change: DatabaseEditV1;
}>;
export type WorkbenchCellState =
    | Readonly<{ kind: 'unchanged' | 'inserted' | 'removed' }>
    | Readonly<{ kind: 'edited'; old: DatabaseCellV1 | undefined }>
    | Readonly<{ kind: 'refused'; message: string; constraint?: string }>;
export type WorkbenchConflictReloadFailure =
    | Readonly<{ kind: 'missing' | 'incomplete' }>
    | Readonly<{ kind: 'failed'; error: unknown }>;
export type WorkbenchApplyOutcome =
    | Readonly<{ kind: 'applied'; count: string; at: string }>
    | Readonly<{ kind: 'conflict'; rowKey: string; why: Extract<DatabaseFailureV1, { status: 'conflict' }>['reason'];
        reloadFailure?: WorkbenchConflictReloadFailure }>
    | Readonly<{ kind: 'refused'; failure: DatabaseFailureV1; rowKey?: string; constraint?: string }>
    | Readonly<{ kind: 'refused'; execution: Extract<PluginActionExecution, { status: 'error' }> }>
    | Readonly<{ kind: 'unknown'; submittedInserts: readonly string[];
        reload?: Readonly<{ kind: 'done' }> | Readonly<{ kind: 'failed'; error: unknown }> } & (
        { failure: Extract<DatabaseFailureV1, { status: 'outcome_unknown' }> }
        | { execution: Extract<PluginActionExecution, { status: 'outcomeUnknown' }> })>;
export type WorkbenchReview = readonly Readonly<{
    relation: DatabaseRelationV1;
    rows: readonly Readonly<{ rowKey: string; label: string; kind: DatabaseEditV1['kind'];
        changes: readonly Readonly<{ column: string; old?: DatabaseCellV1; new?: DatabaseWriteValueV1 }>[] }> [];
}>[];

/** The host/producer owns admission and transport; the instance owns only local demand and projection. */
export interface WorkbenchClient {
    /** Qualified presentation from the mounted host's Machine owner; null is unknown, never an id. */
    machineDisplayName?: import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['readMachineDisplayName'];
    targets(input: DatabaseTargetsListInputV1, signal: AbortSignal): Promise<DatabaseTargetsListResultV1>;
    operation(input: Exclude<DatabaseOperationInputV1, DatabaseStatementRunInputV1 | DatabaseStatementExplainInputV1 | DatabaseEditsApplyInputV1>, signal: AbortSignal): Promise<DatabaseOperationResultV1>;
    /** Let non-operation read Actions use this instance's selected connection. */
    readDemandSubscriptionId?(target: DatabaseTargetV1, signal?: AbortSignal): Promise<string | undefined>;
    /** A one-time write needs the already-open demand that holds its credential. */
    writeDemandSubscriptionId?(target: DatabaseTargetV1): string | undefined;
    /** Refresh the connection setup facts only when explicitly requested. */
    releaseReadDemand?(target: DatabaseTargetV1): void;
    /** An explicit refresh can reopen a rejected connection demand. */
    retryReadDemand?(target: DatabaseTargetV1): void;
    access(target: DatabaseTargetV1, signal: AbortSignal): Promise<WorkbenchAccess>;
    /** One selected R4 demand carries own writes and optional Worktree access updates. */
    subscribeOwnWrites(listener: (change: Readonly<{ target: DatabaseTargetV1; relation?: DatabaseRelationV1 }>
        | import('../resources.js').DatabaseStatisticsEnabled) => void,
        onWorktreeAccess?: (target: DatabaseTargetV1, policy: Extract<WorkbenchAccess, { setBy: 'machine' }>) => void): () => void;
    /** Uses the existing page navigation owner; never rediscover an Environment target. */
    observePageLocation?(subPath: string | undefined): void;
    navigate(location: WorkbenchLocation, signal?: AbortSignal): Promise<void>;
    /** Go to the database's root (no place), replacing the current entry: where a cold link's place opens from. */
    openRoot(): Promise<void>;
    setUnsavedChanges(value: boolean): Promise<void>;
    /** Existing device-store failure presentation. */
    presentDeviceStorageError(error: unknown): void;
}
/** The host injects its canonical presented-demand owner; this is the resource, not a wrapper. */
export type WorkbenchActivityResource<T> = HostDatabaseActivityResource<T>;
export type WorkbenchStatementsObservation = Extract<DatabaseStatsObservationV1, { status: 'available'; group: 'statements' }>
    | Extract<DatabaseStatsObservationV1, { status: 'unavailable' }>;
export type WorkbenchLastLook = HostDatabaseLastLook;
export type WorkbenchOptions = Readonly<{
    client: WorkbenchClient;
    scope: DatabaseTargetsListInputV1['scope'];
    location: WorkbenchLocation;
    selectedTarget?: DatabaseDescriptorV1;
    /** Derived by the producer/host's existing catalogue page demand, never a local arbitrary cap. */
    cataloguePageRows: number;
    /** Bind createConsoleDeviceStorage(hostApi, descriptor); SQL/history only. */
    consoleStorage(descriptor: DatabaseDescriptorV1): ConsoleDeviceStorage;
    /** Required when Activity is selected. Host binds createDatabaseActivityController. */
    activityResource?<T>(source: Readonly<{ read(options: Readonly<{ signal: AbortSignal }>): Promise<T> }>): WorkbenchActivityResource<T>;
    /** Host binds its device-local scoped last-look owner; never Account settings or SQL history. */
    lastLook?(target: DatabaseTargetV1): WorkbenchLastLook;
    /** P1 dialect lexer ranges. Authority never comes from SQL parsing in the UI. */
    statementRanges(sql: string, engine: string): readonly Readonly<{ start: number; end: number }>[];
}>;
export type WorkbenchCellRead = (rowKey: string, column: string, range: DatabaseValueRangeV1) => Promise<DatabaseCellResultV1>;
