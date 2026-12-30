import * as database from './actionIdsDatabaseV1.js';
import type { PluginActionContributionV2 } from '../plugins/actions/v2.js';
import { pluginActionDeclarationIsReadOnlyForInput } from '../plugins/actions/readOnly.js';
import { SharedSavedSecretReferenceSelectionV1Schema } from '../account/settings/savedSecretReferenceV1.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import * as z from '../zodRuntimePolicy.js';
import { SavedDatabaseQueryRefV1Schema } from '../databases/databaseTargetIdentityV1.js';
import { readRecord } from '../inputs/inputRecords.js';

const databaseReadAccessCreateApprovalFailureDetailsSchema = createStoredReadSchema(z.strictObject({
    savedSecretRef: SharedSavedSecretReferenceSelectionV1Schema.shape.ref,
    resourceRevision: SharedSavedSecretReferenceSelectionV1Schema.shape.resourceRevision,
}));

/** The approved Create may recover only the login selection after Save succeeds. */
export function projectDatabaseReadAccessCreateApprovalRecoveryV1(
    qualifiedActionId: string, errorCode: string | undefined, details: unknown,
) {
    if (qualifiedActionId !== database.DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1
        || errorCode !== 'database_read_role_binding_failed') return undefined;
    // The host can carry the author's details inside the projected PluginError.
    const payload = details && typeof details === 'object' && !('savedSecretRef' in details) && 'details' in details
        ? details.details : details;
    const parsed = databaseReadAccessCreateApprovalFailureDetailsSchema.safeParse(payload);
    return parsed.success ? { details: parsed.data } : {};
}

const databaseChangeNotAppliedDetailsSchema = createStoredReadSchema(z.strictObject({ databaseChange: z.literal('not_applied') }));
const returnedDatabaseFailureSchema = z.looseObject({
    ok: z.literal(false), status: z.string(), code: z.string().check(z.minLength(1)), reason: z.optional(z.string()),
    cause: z.optional(z.looseObject({ source: z.string(), code: z.string(), message: z.string() })),
});

/** The stored proof that an approved database transaction did not commit. */
export function readDatabaseChangeNotAppliedV1(details: unknown) {
    return databaseChangeNotAppliedDetailsSchema.safeParse(details).data;
}

/**
 * A database Action returns its refusal as a result, so its approval would read as done. This names that result as the
 * failure it is. A PostgreSQL SQLSTATE can establish a transaction did not commit: MySQL commits some statements on their own,
 * and what its triggers write to tables without transactions survives the rollback of a row edit.
 */
export function projectReturnedDatabaseFailureV1(qualifiedActionId: string, input: unknown, value: unknown):
    Readonly<{ errorCode: string; error: string; details?: Readonly<{ databaseChange: 'not_applied' }> }> | undefined {
    if (!database.isDatabaseActionIdV1(qualifiedActionId)) return undefined;
    const parsed = returnedDatabaseFailureSchema.safeParse(value);
    if (!parsed.success) return undefined;
    const { status, code, reason, cause } = parsed.data;
    if (status === 'outcome_unknown') return { errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    const changesRows = qualifiedActionId === database.DATABASE_EDITS_APPLY_ACTION_ID_V1
        || qualifiedActionId === database.DATABASE_STATEMENT_RUN_ACTION_ID_V1 && readRecord(input).mode === 'write';
    const notApplied = changesRows && cause?.source === 'engine' && /^[0-9A-Z]{5}$/u.test(cause.code);
    return { errorCode: code, error: cause?.message || reason || code,
        ...(notApplied ? { details: { databaseChange: 'not_applied' as const } } : {}) };
}

type Metadata = Pick<PluginActionContributionV2,
    'title' | 'description' | 'dangerLevel' | 'readOnly' | 'changesAccount' | 'returnsContent' | 'placementBindings' | 'confirmation' | 'confirmationWhen'
    | 'approvalScope' | 'approvalInputCustody' | 'secretInputPaths' | 'operation'> & Readonly<{
        /** Owner-local operand metadata; the plugin declaration projection strips it. */
        automationSubject?: Readonly<{ kind: 'database'; field: 'target' }>;
        /** Database privilege for a local preference mutation. */
        databaseAccess?: 'read';
        /** Explicit Use admission for a signed invocation of this target Action. */
        machineAdmission?: 'use';
        permissionChanging?: true;
    }>;

const read = { dangerLevel: 'safe', readOnly: true, returnsContent: 'none', placementBindings: [] } satisfies Omit<Metadata, 'title'>;
const write = { dangerLevel: 'writesRemote', readOnly: false } as const;
/** A read of the requester's own recorded requests: the capture owner selects their partition, so Machine Use carries it. */
const captureRead = { ...read, machineAdmission: 'use' } as const;
const databaseOperation = { version: 1, visibility: 'activity', progress: 'indeterminate',
    cancellation: 'supported', presentation: { onStart: 'activity' } } as const;
// A caller that gets only the receipt still needs the person's answer and the real outcome.
const operationReceiptGuidance = 'A result with status "accepted" only means it started: read the outcome with action.operations.get, passing its operationId and waitForTerminal true. The error plugin_action_current_intent_rejected means the person declined and nothing changed.';
const targetWrite = { ...write, automationSubject: { kind: 'database', field: 'target' } } as const;
// A person's one-time connection address. The pattern form redacts it wherever it is present and never asks for it.
const oneTimeConnection = 'oneTimeConnection.**';
const oneTimeConnectionInput = { secretInputPaths: [oneTimeConnection] } satisfies Pick<Metadata, 'secretInputPaths'>;
// Pending approval reviews show SQL. Live-only custody clears it on settlement.
const confidentialStatementInput = ['statement.parameters.[].value', oneTimeConnection];
const singleStatementFields = [{ path: 'statement.sql', title: 'SQL' }, { path: 'statement.parameters.[].value', title: { key: 'bundledPlugins.shared.parameters', fallback: 'Parameters' } }];
const explainsWithoutChanges = { op: 'or' as const, any: [
    { op: 'eq' as const, path: 'mode', value: 'plan' },
    { op: 'eq' as const, path: 'accessMode', value: 'read' },
] };
const selectedExport = { ...read, returnsContent: 'download', approvalInputCustody: 'live_only',
    secretInputPaths: ['result.rows.[].cells.[].value', 'result.rows.[].identity.**.value.value', 'result.completeness.continuation.**.value.value'],
} satisfies Omit<Metadata, 'title'>;

/** C6's one presentation/classification owner. Missing producers contribute no callable Action. */
const databaseActionDeclarations = {
    [database.DATABASE_TARGETS_LIST_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.listDatabases', fallback: 'List databases' },
        description: 'List the databases you can reach, each with its access level. In a Session, use scope {"kind":"session"} for the databases of this Session\'s Project and {"kind":"catalog"} for saved connections and linked Environments. Pass a result\'s target unchanged to the other database Actions.' },
    [database.DATABASE_TARGETS_CONNECT_ACTION_ID_V1]: {
        ...write, dangerLevel: 'writesLocal', changesAccount: true, databaseAccess: 'read', title: { key: 'bundledPlugins.shared.connectDatabase', fallback: 'Connect database' }, placementBindings: ['primary'],
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'bundledPlugins.shared.connectThisDatabaseQuestion', fallback: 'Connect this database?' }, inputFields: [{ path: 'label', title: { key: 'bundledPlugins.shared.connectionName', fallback: 'Connection name' } }] },
    },
    [database.DATABASE_TARGETS_FORGET_ACTION_ID_V1]: {
        ...targetWrite, dangerLevel: 'writesLocal', changesAccount: true, title: { key: 'bundledPlugins.shared.forgetDatabase', fallback: 'Forget database' }, placementBindings: ['contextMenu'],
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'bundledPlugins.shared.forgetThisDatabaseQuestion', fallback: 'Forget this database?' } },
    },
    [database.DATABASE_DESCRIBE_ACTION_ID_V1]: { ...read, ...oneTimeConnectionInput, title: { key: 'bundledPlugins.shared.describeDatabase', fallback: 'Describe database' } },
    [database.DATABASE_SCHEMAS_LIST_ACTION_ID_V1]: { ...read, ...oneTimeConnectionInput, title: { key: 'bundledPlugins.shared.listDatabaseSchemas', fallback: 'List database schemas' } },
    [database.DATABASE_RELATIONS_LIST_ACTION_ID_V1]: { ...read, ...oneTimeConnectionInput, title: { key: 'bundledPlugins.shared.listDatabaseRelations', fallback: 'List database relations' } },
    [database.DATABASE_STRUCTURE_READ_ACTION_ID_V1]: { ...read, ...oneTimeConnectionInput, title: { key: 'bundledPlugins.shared.readRelationStructure', fallback: 'Read relation structure' } },
    [database.DATABASE_ROWS_READ_ACTION_ID_V1]: {
        ...read, title: { key: 'bundledPlugins.shared.readDatabaseRows', fallback: 'Read database rows' }, approvalInputCustody: 'live_only',
        secretInputPaths: ['filter.**.value.value', 'page.continuation.binding.filter.**.value.value', 'page.continuation.values.[].value.value', oneTimeConnection],
    },
    [database.DATABASE_ROWS_EXPORT_ACTION_ID_V1]: {
        ...selectedExport, title: { key: 'bundledPlugins.shared.exportSelectedDatabaseRows', fallback: 'Export selected database rows' },
    },
    [database.DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1]: {
        ...selectedExport, title: { key: 'bundledPlugins.shared.saveSelectedDatabaseRows', fallback: 'Save selected database rows' }, dangerLevel: 'writesLocal', readOnly: false,
        operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } },
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'bundledPlugins.shared.saveTheseDatabaseRowsQuestion', fallback: 'Save these database rows?' }, body: { key: 'bundledPlugins.shared.saveTheSelectedLoadedRowsToThe', fallback: 'Save the selected loaded rows to the receiving device’s chosen destination.' }, confirmLabel: { key: 'bundledPlugins.shared.save', fallback: 'Save' } },
    },
    [database.DATABASE_CELL_READ_ACTION_ID_V1]: {
        ...read, title: { key: 'bundledPlugins.shared.readDatabaseCell', fallback: 'Read database cell' }, approvalInputCustody: 'live_only', secretInputPaths: ['key.[].value.value', oneTimeConnection],
    },
    [database.DATABASE_STATEMENT_RUN_ACTION_ID_V1]: {
        ...targetWrite, title: { key: 'bundledPlugins.shared.runSql', fallback: 'Run SQL' },
        description: `Run SQL on one database. ${operationReceiptGuidance}`, placementBindings: ['toolbar'], approvalScope: 'environment',
        operation: databaseOperation,
        approvalInputCustody: 'live_only',
        readOnly: { op: 'eq', path: 'mode', value: 'read' },
        // Choosing Write and pressing Run is the person's yes; an Agent or a script still gets the question.
        confirmationWhen: { presentUserUi: false, default: { op: 'eq', path: 'mode', value: 'write' } },
        confirmation: { title: { key: 'bundledPlugins.shared.runTheseDatabaseChangesQuestion', fallback: 'Run these database changes?' }, body: { key: 'bundledPlugins.shared.runsTheSqlInAWriteTransaction', fallback: 'Runs the SQL in a write transaction. MySQL keeps schema changes even if a later statement fails.' }, inputFields: [
            ...singleStatementFields,
            { path: 'statements.[].sql', title: 'SQL' }, { path: 'statements.[].parameters.[].value', title: { key: 'bundledPlugins.shared.parameters', fallback: 'Parameters' } },
        ],
        // A read asks only for a saved connection or by the person's own setting. It then says that it reads.
        variant: { when: { op: 'eq', path: 'mode', value: 'read' }, title: { key: 'bundledPlugins.shared.runThisQueryQuestion', fallback: 'Run this query?' }, inputFields: singleStatementFields } },
        secretInputPaths: [...confidentialStatementInput, 'statements.[].parameters.[].value', 'parameters.[].value'],
    },
    [database.DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1]: {
        ...targetWrite, title: { key: 'bundledPlugins.shared.explainSql', fallback: 'Explain SQL' }, placementBindings: ['toolbar'], approvalScope: 'environment',
        operation: databaseOperation,
        readOnly: explainsWithoutChanges,
        confirmationWhen: { presentUserUi: false, default: { op: 'and', all: [
            { op: 'eq', path: 'mode', value: 'analyze' },
            { op: 'eq', path: 'accessMode', value: 'write' },
        ] } },
        confirmation: { title: { key: 'bundledPlugins.shared.analyzeTheseDatabaseChangesQuestion', fallback: 'Analyze these database changes?' }, inputFields: singleStatementFields,
            variant: { when: explainsWithoutChanges, title: { key: 'bundledPlugins.shared.explainThisQueryQuestion', fallback: 'Explain this query?' }, inputFields: singleStatementFields } },
        approvalInputCustody: 'live_only', secretInputPaths: confidentialStatementInput,
    },
    [database.DATABASE_EDITS_APPLY_ACTION_ID_V1]: {
        ...targetWrite, title: { key: 'bundledPlugins.shared.applyDatabaseChanges', fallback: 'Apply database changes' },
        description: `Add, change or delete rows of one table. ${operationReceiptGuidance}`, placementBindings: ['primary'], approvalScope: 'environment',
        operation: databaseOperation,
        approvalInputCustody: 'live_only',
        confirmation: { title: { key: 'bundledPlugins.shared.applyTheseDatabaseChangesQuestion', fallback: 'Apply these database changes?' }, mountedReview: 'exact_input', inputFields: [
            { path: 'relation.name', title: { key: 'bundledPlugins.shared.table', fallback: 'Table' } }, { path: 'relation.schema', title: { key: 'bundledPlugins.shared.schema', fallback: 'Schema' } },
            { path: 'changes.[].kind', title: { key: 'bundledPlugins.shared.change', fallback: 'Change' }, valueLabels: { insert: { key: 'bundledPlugins.shared.addARow', fallback: 'Add a row' }, update: { key: 'bundledPlugins.shared.changeARow', fallback: 'Change a row' }, delete: { key: 'bundledPlugins.shared.deleteARow', fallback: 'Delete a row' } } },
            { path: 'changes.[].values.[].column', title: { key: 'bundledPlugins.shared.columns', fallback: 'Columns' } },
            // Row values stay hidden; the review names what is hidden.
            { path: 'changes.[].key.[].value.value', title: { key: 'bundledPlugins.shared.rowKeys', fallback: 'Row keys' } },
            { path: 'changes.[].original.[].value.value', title: { key: 'bundledPlugins.shared.currentValues', fallback: 'Current values' } },
            { path: 'changes.[].values.[].value.cell.value', title: { key: 'bundledPlugins.shared.newValues', fallback: 'New values' } },
        ] },
        secretInputPaths: ['changes.[].key.[].value.value', 'changes.[].original.[].value.value', 'changes.[].values.[].value.cell.value', oneTimeConnection],
    },
    [database.DATABASE_ACCESS_READ_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.readDatabaseAccess', fallback: 'Read database access' } },
    [database.DATABASE_ACCESS_SET_ACTION_ID_V1]: {
        ...targetWrite, dangerLevel: 'writesLocal', changesAccount: true, title: { key: 'bundledPlugins.shared.setDatabaseAccess', fallback: 'Set database access' }, placementBindings: ['secondary'],
        permissionChanging: true,
        confirmation: { title: { key: 'bundledPlugins.shared.changeAccessToThisDatabaseQuestion', fallback: 'Change access to this database?' }, mountedReview: 'exact_input', inputFields: [
            { path: 'agentAccess', title: { key: 'projects.deployments.settingsSections.databaseAccess.agents', fallback: 'Agents' }, valueLabels: {
                none: { key: 'projects.deployments.settingsSections.databaseAccess.levels.none', fallback: 'None' },
                read: { key: 'projects.deployments.settingsSections.databaseAccess.levels.read', fallback: 'Read' },
                readWriteAsk: { key: 'projects.deployments.settingsSections.databaseAccess.levels.readWriteAsk', fallback: 'Read and write (asks first)' },
                readWriteNoApproval: { key: 'projects.deployments.settingsSections.databaseAccess.levels.readWriteNoApproval', fallback: 'Read and write (no approval)' },
            } },
        ] },
    },
    [database.DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1]: {
        ...write, changesAccount: true, title: 'Attach read-only database login', approvalScope: 'environment',
        confirmation: { title: { key: 'bundledPlugins.shared.useThisReadOnlyLoginQuestion', fallback: 'Use this read-only login?' }, mountedReview: 'exact_input' },
    },
    [database.DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1]: {
        ...write, title: 'Create read-only database login', approvalScope: 'environment',
        readOnly: { op: 'eq', path: 'mode', value: 'preview' },
        changesAccount: { op: 'eq', path: 'mode', value: 'apply' },
        confirmationWhen: { op: 'eq', path: 'mode', value: 'apply' },
        confirmation: { title: { key: 'bundledPlugins.shared.createThisReadOnlyLoginQuestion', fallback: 'Create this read-only login?' }, mountedReview: 'exact_input',
            inputFields: [{ path: 'statements', title: { key: 'bundledPlugins.shared.sqlStatements', fallback: 'SQL statements' } }] },
    },
    [database.UI_DATABASE_OPEN_ACTION_ID_V1]: { ...read, title: 'Open database', placementBindings: ['commandPalette', 'secondary'] },
    [database.UI_DATABASE_NAVIGATE_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.navigateDatabase', fallback: 'Navigate database' }, placementBindings: ['toolbar', 'contextMenu'],
        // Filter values are row data, hidden here as in Read database rows.
        approvalInputCustody: 'live_only', secretInputPaths: ['filters.**.value.value'] },
    [database.UI_DATABASE_DRAFT_READ_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.readDatabaseDraft', fallback: 'Read database draft' } },
    [database.UI_DATABASE_HISTORY_CLEAR_ACTION_ID_V1]: {
        title: { key: 'bundledPlugins.shared.clearDatabaseHistory', fallback: 'Clear database history' },
        description: 'Clear SQL history for the addressed Workbench on the answering device and keep the current draft.',
        dangerLevel: 'writesLocal',
        readOnly: false,
        placementBindings: [],
        approvalInputCustody: 'live_only',
        confirmationWhen: { presentUserUi: true, cli: true },
        confirmation: {
            title: { key: 'bundledPlugins.shared.clearDatabaseHistoryQuestion', fallback: 'Clear database history?' },
            body: { key: 'bundledPlugins.shared.clearTheSqlHistoryForThisDatabase', fallback: 'Clear the SQL history for this database on the answering device. Keep the current SQL draft.' },
            confirmLabel: { key: 'bundledPlugins.shared.clearHistory', fallback: 'Clear history' },
        },
    },
    [database.DATABASE_STATS_READ_ACTION_ID_V1]: { ...read, ...oneTimeConnectionInput, title: { key: 'bundledPlugins.shared.readDatabaseStatistics', fallback: 'Read database statistics' } },
    [database.DATABASE_ACTIVITY_CANCEL_ACTION_ID_V1]: {
        ...targetWrite, ...oneTimeConnectionInput, title: { key: 'bundledPlugins.shared.cancelDatabaseActivity', fallback: 'Cancel database activity' }, placementBindings: ['rowAction'], approvalScope: 'environment',
        confirmation: { title: { key: 'bundledPlugins.shared.cancelThisDatabaseSessionActivityQuestion', fallback: 'Cancel this database session activity?' }, mountedReview: 'exact_input',
            inputFields: [{ path: 'activityKey', title: { key: 'bundledPlugins.shared.backendPid', fallback: 'Backend PID' } }, { path: 'queryStartedAt', title: { key: 'bundledPlugins.shared.queryStartedAt', fallback: 'Query started at' } }] },
    },
    [database.DATABASE_STATS_ENABLE_ACTION_ID_V1]: {
        ...targetWrite, ...oneTimeConnectionInput, title: { key: 'bundledPlugins.shared.enableDatabaseStatistics', fallback: 'Enable database statistics' }, placementBindings: ['secondary'], approvalScope: 'environment',
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'bundledPlugins.shared.enableStatisticsForThisDatabaseQuestion', fallback: 'Enable statistics for this database?' }, mountedReview: 'exact_input',
            body: { key: 'bundledPlugins.shared.runsCreateExtensionIfNotExistsPg', fallback: 'Runs CREATE EXTENSION IF NOT EXISTS pg_stat_statements on this database if PostgreSQL already has the library loaded.' } },
    },
    [database.DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.listDatabaseFindings', fallback: 'List database findings' } },
    [database.DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.readDatabaseFinding', fallback: 'Read database finding' },
        description: 'Read native database finding detail or the requesting Account’s dismissal for selected production evidence.' },
    [database.DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.readSelectedDatabaseInsightSource', fallback: 'Read selected database insight source' } },
    [database.DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1]: {
        ...read, readOnly: false, dangerLevel: 'writesLocal', databaseAccess: 'read', title: { key: 'bundledPlugins.shared.dismissDatabaseFinding', fallback: 'Dismiss database finding' },
        description: 'Dismiss native database or production capture evidence for the requesting Account and selected target.',
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'bundledPlugins.shared.dismissThisDatabaseFindingQuestion', fallback: 'Dismiss this database finding?' } },
    },
    [database.DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1]: { ...read, title: { key: 'bundledPlugins.shared.prepareDatabaseBrief', fallback: 'Prepare database brief' } },
    [database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1]: { ...captureRead, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readDatabaseCaptureStatus', fallback: 'Read database capture status' },
        description: 'Read the configured capabilities and retained capture coverage for the selected Environment or worktree.' },
    [database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1]: { ...captureRead, returnsContent: 'files', title: { key: 'bundledPlugins.shared.listCapturedQueries', fallback: 'List captured queries' },
        description: 'Page through captured database query summaries within the requested source and time range.' },
    [database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1]: { ...captureRead, returnsContent: 'files', title: { key: 'bundledPlugins.shared.readCapturedQuery', fallback: 'Read captured query' },
        description: 'Read retained detail for one captured query. Select kind "log" to read the body of a retained application log.' },
    [database.DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1]: { ...captureRead, returnsContent: 'files', title: { key: 'bundledPlugins.shared.listCapturedTraces', fallback: 'List captured traces' },
        description: 'Page through captured trace summaries within the requested source and time range.' },
    [database.DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1]: { ...captureRead, returnsContent: 'files', title: { key: 'bundledPlugins.shared.readCapturedTrace', fallback: 'Read captured trace' },
        description: 'Read the waterfall for one retained trace. Select evidence "application" for app spans and correlated logs. Agents need an exact Worktree database target to read database evidence.' },
    [database.DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1]: { ...captureRead, returnsContent: 'files', title: { key: 'bundledPlugins.shared.listCapturedLogs', fallback: 'List captured logs' },
        description: 'Page through retained log summaries within the requested source and time range.' },
    [database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1]: { ...captureRead, returnsContent: 'none', title: { key: 'bundledPlugins.shared.listCapturedEndpoints', fallback: 'List captured endpoints' },
        description: 'Read aggregated endpoint activity within the requested source and time range, or inspect one named endpoint.' },
    [database.DATABASE_CAPTURE_CLEAR_ACTION_ID_V1]: {
        description: 'Delete the retained telemetry in the selected Environment or worktree capture partition.',
        ...write, machineAdmission: 'use', dangerLevel: 'destructive', changesAccount: true, title: { key: 'bundledPlugins.shared.clearCapture', fallback: 'Clear capture' }, placementBindings: ['contextMenu'], approvalScope: 'environment',
        // One wording for the act everywhere it is offered (menu "Clear capture…"); the body says its consequence once.
        confirmation: {
            title: { key: 'bundledPlugins.shared.clearCaptureQuestion', fallback: 'Clear capture?' },
            body: { key: 'bundledPlugins.shared.removesRecordedRequestsTracesAndLogsFor', fallback: 'Removes recorded requests, traces and logs from the selected source.' },
            confirmLabel: { key: 'bundledPlugins.shared.clearCapture', fallback: 'Clear capture' },
        },
    },
    [database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1]: {
        description: 'Change whether the selected worktree captures telemetry on its Machine.',
        ...write, machineAdmission: 'use', dangerLevel: 'writesLocal', changesAccount: true, title: { key: 'bundledPlugins.shared.changeCapture', fallback: 'Change capture' }, placementBindings: ['secondary'],
        // The person's own press or CLI command is the yes. Agents ask when turning capture on.
        confirmationWhen: { presentUserUi: false, cli: false, default: { op: 'eq', path: 'enabled', value: true } },
        confirmation: {
            title: { key: 'bundledPlugins.shared.turnOnCaptureQuestion', fallback: 'Turn on capture?' },
            body: { key: 'bundledPlugins.shared.recordsEachRequestsRouteTimeDatabaseQueries', fallback: 'Records each request’s route, time, database queries and logs on this Machine. Restarts this checkout’s dev servers once.' },
            confirmLabel: { key: 'bundledPlugins.shared.turnOnCapture', fallback: 'Turn on capture' },
        },
    },
    [database.TELEMETRY_METRICS_READ_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readSelectedTelemetryMetrics', fallback: 'Read selected telemetry metrics' },
        description: 'Read a service’s selected measure and capture coverage over the requested Environment and time window.' },
    [database.TELEMETRY_COSTS_READ_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readSelectedAppLlmCostOperands', fallback: 'Read selected app LLM cost operands' } },
    [database.TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.checkSavedKeyFlow', fallback: 'Check saved key flow' },
        description: 'Evaluate the threshold of one saved key-flow check against its collector’s retained samples.' },
    [database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.listProductEventNames', fallback: 'List product event names' } },
    [database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.listProductEventProperties', fallback: 'List product event properties' } },
    [database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readProductAnalyticsOverview', fallback: 'Read product analytics overview' } },
    [database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readProductEventTrends', fallback: 'Read product event trends' } },
    [database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readAProductEventBreakdown', fallback: 'Read a product event breakdown' } },
    [database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readProductEventRetention', fallback: 'Read product event retention' },
        description: 'Read UTC daily cohorts and trailing 1-, 7-, and 30-day active actor counts for the selected Environment and window.' },
    [database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readLiveProductEvents', fallback: 'Read live product events' } },
    [database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1]: { ...read, returnsContent: 'download', title: { key: 'bundledPlugins.shared.exportProductEvents', fallback: 'Export product events' } },
    [database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1]: {
        ...write, dangerLevel: 'destructive', changesAccount: true, approvalScope: 'environment', title: 'Delete an actor’s product events',
        confirmation: { title: { key: 'bundledPlugins.shared.deleteThisActorsProductEventsQuestion', fallback: 'Delete this actor’s product events?' } },
    },
    [database.TELEMETRY_GOAL_RATE_READ_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readTheProductFunnel', fallback: 'Read the product funnel' } },
    [database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readTheProductFunnel', fallback: 'Read the product funnel' } },
    [database.TELEMETRY_VERSION_COMPARISON_READ_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: 'Read visitor test results' },
    [database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1]: {
        ...write, title: 'Save the product funnel',
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'bundledPlugins.shared.saveThisEnvironmentsProductFunnelQuestion', fallback: 'Save this Environment’s product funnel?' } },
    },
    [database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.compareRetainedDeploymentWindows', fallback: 'Compare retained deployment windows' },
        description: 'Answer "Did this release make it worse?": compare the last deployment (the live release) with the release before it, over the same length of time before and after. measure {"kind":"events"} compares visits and signups and needs no serviceName; errors and response times need one. worsePercent says how much worse the live release is, worseEvent names an event that fell.' },
    [database.TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: 'Compare retained Collector windows' },
    [database.TELEMETRY_REGRESSIONS_SCHEDULE_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readRegressionCheckTime', fallback: 'Read regression check time' } },
    [database.TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1]: { ...read, returnsContent: 'files', title: { key: 'bundledPlugins.shared.readExceptionOccurrences', fallback: 'Read exception occurrences' } },
    [database.TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1]: { ...read, returnsContent: 'none', title: { key: 'bundledPlugins.shared.readEnvironmentIssues', fallback: 'Read Environment issues' } },
    // Native issue edits go to the collector's single writer. A person commits the change in issue detail.
    [database.TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1]: {
        ...write, changesAccount: true, title: { key: 'bundledPlugins.shared.editAHappierException', fallback: 'Edit a Happier exception' }, placementBindings: ['secondary'],
        confirmationWhen: { presentUserUi: false },
        confirmation: {
            title: { key: 'bundledPlugins.shared.changeThisHappierExceptionQuestion', fallback: 'Change this Happier exception?' },
        },
    },
    [database.TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1]: {
        ...write, title: { key: 'bundledPlugins.shared.refreshExceptionIssues', fallback: 'Refresh exception issues' }, placementBindings: [],
        confirmationWhen: {
            presentUserUi: false,
            default: { op: 'not', predicate: { op: 'truthy', path: 'issueId' } },
        },
        confirmation: { title: { key: 'bundledPlugins.shared.refreshExceptionIssuesQuestion', fallback: 'Refresh exception issues?' } },
    },
} as const satisfies Record<database.DatabaseActionIdV1, Metadata>;

function projectPluginMetadata<T extends Record<string, Metadata>>(declarations: T) {
    return Object.fromEntries(Object.entries(declarations).map(([id, declaration]) => {
        const { automationSubject: _automationSubject, databaseAccess: _databaseAccess,
            machineAdmission: _machineAdmission, permissionChanging: _permissionChanging, ...metadata } = declaration;
        return [id, metadata];
    })) as { [K in keyof T]: Omit<T[K], 'automationSubject' | 'databaseAccess' | 'machineAdmission' | 'permissionChanging'> };
}

/** The strict plugin declaration contains only its public authoring fields. */
export const databaseActionMetadata = projectPluginMetadata(databaseActionDeclarations);

export function readDatabaseActionPermissionChangingV1(actionId: string): boolean {
    if (!database.isDatabaseActionIdV1(actionId)) return false;
    const declaration: Metadata = databaseActionDeclarations[actionId];
    return declaration.permissionChanging === true;
}

/** Machine Use carries every Action of the Workbench: its own owners decide, on the Machine, whether the requester
 * may use that connection, Worktree or saved query, and how far. */
export function readDatabaseActionMachineAdmissionV1(actionId: string): 'use' | undefined {
    if (actionId.startsWith(`${database.DATABASE_PLUGIN_ID_V1}/`)) return 'use';
    if (!database.isDatabaseActionIdV1(actionId)) return undefined;
    const declaration = databaseActionDeclarations[actionId];
    return 'machineAdmission' in declaration ? declaration.machineAdmission : undefined;
}

export function isSavedDatabaseQueryReadActionV1(actionId: string, input: unknown): boolean {
    if (actionId !== database.DATABASE_STATEMENT_RUN_ACTION_ID_V1) return false;
    const { mode, target, savedQuery } = readRecord(input);
    return mode === 'read' && target === undefined && SavedDatabaseQueryRefV1Schema.safeParse(savedQuery).success;
}

/** Catalog and admitted invocation consume the same Database operand declaration. */
export function readDatabaseActionAutomationMetadataV1(actionId: string): Readonly<{
    subjectKinds: readonly ('environment' | 'database')[];
    primarySubject: Readonly<{ kind: 'database'; field: 'target' }>;
}> | undefined {
    if (!database.isDatabaseActionIdV1(actionId)) return undefined;
    const declaration = databaseActionDeclarations[actionId];
    if (!('automationSubject' in declaration)) return undefined;
    return { subjectKinds: 'approvalScope' in declaration && declaration.approvalScope === 'environment'
        ? ['environment', 'database'] : ['database'], primarySubject: declaration.automationSubject };
}

/** Admission and execution consume the declaration's canonical input predicate. */
export function databaseActionOperationClass(actionId: database.DatabaseActionIdV1, input: unknown): 'read' | 'write' {
    const declaration = databaseActionDeclarations[actionId];
    if ('databaseAccess' in declaration) return declaration.databaseAccess;
    return pluginActionDeclarationIsReadOnlyForInput(databaseActionMetadata[actionId], input) ? 'read' : 'write';
}
