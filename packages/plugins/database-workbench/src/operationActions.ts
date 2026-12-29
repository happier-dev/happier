import * as database from '@happier-dev/plugin-sdk/database';

import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { DatabaseStatementReadSavedQueryInputV1Schema, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';

import { savedQueryInputField } from './savedCatalogue.js';

export type DatabaseActionOperationInputV1 = database.DatabaseOperationInputV1 | DatabaseStatementReadSavedQueryInputV1;

const closed = { policy: 'closed' } as const;
const singleStatement = {
    target: database.DatabaseTargetV1Schema,
    statement: defineProtocolObject({
        sql: defineProtocolString({ minLength: 1 }),
        parameters: defineProtocolArray(database.DatabaseValueV1Schema).optional(),
    }, closed),
};
const read = defineProtocolLiteral('read');
const write = defineProtocolLiteral('write');
const accessMode = defineProtocolUnion([read, write]);
const singleRun = defineProtocolObject({
    ...singleStatement, operation: defineProtocolLiteral('statement.run'), mode: accessMode,
}, closed);
const singleExplain = defineProtocolObject({
    ...singleStatement, operation: defineProtocolLiteral('statement.explain'),
    mode: defineProtocolUnion([defineProtocolLiteral('plan'), defineProtocolLiteral('analyze')]), accessMode,
}, closed);

export type DatabaseWorkbenchOperationInputV1 = DatabaseActionOperationInputV1
    | ReturnType<typeof singleRun.parse> | ReturnType<typeof singleExplain.parse>;

type SingleStatementOperation = Extract<DatabaseWorkbenchOperationInputV1, { statement: unknown }>;

function usesSingleStatement(input: DatabaseWorkbenchOperationInputV1): input is SingleStatementOperation {
    return (input.operation === 'statement.run' || input.operation === 'statement.explain') && 'statement' in input;
}

/** Project the Workbench's single SQL field into the unchanged engine operands. */
export function normalizeDatabaseWorkbenchOperation(input: DatabaseWorkbenchOperationInputV1): DatabaseActionOperationInputV1 {
    if (!usesSingleStatement(input)) return input;
    const statement = { sql: input.statement.sql, parameters: [...(input.statement.parameters ?? [])] };
    if (input.operation === 'statement.explain') return { ...input, statement };
    if (input.mode === 'read') return { ...input, mode: 'read', statement };
    const { statement: _statement, ...operands } = input;
    return { ...operands, mode: 'write', executionMode: 'transaction', statements: [statement] };
}

type InputField = NonNullable<PluginActionDefinition['inputHints']>['fields'][number];
const consoleCopy = (key: string, fallback: string) => ({ key: `plugins.database.console.${key}`, fallback });
const readWriteOptions = [
    { value: 'read', label: consoleCopy('read', 'Read') },
    { value: 'write', label: consoleCopy('write', 'Write') },
];
const noTransactionStatements = { op: 'not', predicate: { op: 'truthy', path: 'statements' } } as const;
const sqlField: InputField = {
    path: 'statement.sql', title: 'SQL', widget: 'textarea', required: true,
    // The full Action also accepts a saved-query reference and explicit transaction operands.
    visibleWhen: noTransactionStatements,
};
const hiddenOperand = (path: string): InputField => ({
    path, title: path, widget: 'json',
    visibleWhen: { op: 'and', all: [{ op: 'truthy', path }, { op: 'not', predicate: { op: 'truthy', path } }] },
});
const hiddenConnectionOperands = [hiddenOperand('oneTimeConnection'), hiddenOperand('subscriptionId')];
const savedQuerySelected = { op: 'truthy', path: 'savedQuery' } as const;
const typedRun = { op: 'not', predicate: savedQuerySelected } as const;
const runInputHints = { fields: [
    { ...savedQueryInputField, visibleWhen: { op: 'not', predicate: { op: 'or', any: [
        { op: 'truthy', path: 'target' }, { op: 'truthy', path: 'statement' }, { op: 'truthy', path: 'statements' },
    ] } } },
    { path: 'mode', title: consoleCopy('mode', 'Mode'), widget: 'select', required: true, options: readWriteOptions, visibleWhen: typedRun },
    { path: 'parameters', title: { key: 'plugins.database.savedQuery.parameters', fallback: 'Parameters' }, widget: 'json',
        visibleWhen: savedQuerySelected },
    { path: 'target', title: { key: 'plugins.database.section.title', fallback: 'Databases' }, widget: 'json', visibleWhen: typedRun },
    { ...sqlField, visibleWhen: { op: 'and', all: [typedRun, noTransactionStatements] } }, hiddenOperand('statement.parameters'),
    // Schema-derived fields would otherwise expose the operands of programmatic callers.
    ...hiddenConnectionOperands, hiddenOperand('demand'), hiddenOperand('pricing'), hiddenOperand('range'),
    hiddenOperand('statements'),
] } satisfies NonNullable<PluginActionDefinition['inputHints']>;
const explainInputHints = { fields: [
    { path: 'mode', title: consoleCopy('mode', 'Mode'), widget: 'select', required: true, options: [
        { value: 'plan', label: consoleCopy('explainViewPlan', 'Plan') },
        { value: 'analyze', label: consoleCopy('analyze', 'Analyze') },
    ] },
    { path: 'accessMode', title: { key: 'plugins.database.access.title', fallback: 'Database access' }, widget: 'select', required: true, options: readWriteOptions },
    sqlField, hiddenOperand('statement.parameters'), ...hiddenConnectionOperands,
] } satisfies NonNullable<PluginActionDefinition['inputHints']>;

/** The Workbench Action and SDK input schema for each engine operation. */
export const databaseOperationActions = {
    'describe': { id: database.DATABASE_DESCRIBE_ACTION_ID_V1, inputSchema: database.DatabaseDescribeInputV1Schema },
    'schemas.list': { id: database.DATABASE_SCHEMAS_LIST_ACTION_ID_V1, inputSchema: database.DatabaseSchemasListInputV1Schema },
    'relations.list': { id: database.DATABASE_RELATIONS_LIST_ACTION_ID_V1, inputSchema: database.DatabaseRelationsListInputV1Schema },
    'relation.structure': { id: database.DATABASE_STRUCTURE_READ_ACTION_ID_V1, inputSchema: database.DatabaseRelationStructureInputV1Schema },
    'rows.read': { id: database.DATABASE_ROWS_READ_ACTION_ID_V1, inputSchema: database.DatabaseRowsReadInputV1Schema },
    'cell.read': { id: database.DATABASE_CELL_READ_ACTION_ID_V1, inputSchema: database.DatabaseCellReadInputV1Schema },
    'statement.run': { id: database.DATABASE_STATEMENT_RUN_ACTION_ID_V1,
        inputSchema: defineProtocolUnion([database.DatabaseStatementRunInputV1Schema, DatabaseStatementReadSavedQueryInputV1Schema, singleRun]),
        inputHints: runInputHints },
    'statement.explain': { id: database.DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1,
        inputSchema: defineProtocolUnion([database.DatabaseStatementExplainInputV1Schema, singleExplain]),
        inputHints: explainInputHints },
    'edits.apply': { id: database.DATABASE_EDITS_APPLY_ACTION_ID_V1, inputSchema: database.DatabaseEditsApplyInputV1Schema },
    'stats.read': { id: database.DATABASE_STATS_READ_ACTION_ID_V1, inputSchema: database.DatabaseStatsOperationInputV1Schema },
    'activity.cancel': { id: database.DATABASE_ACTIVITY_CANCEL_ACTION_ID_V1, inputSchema: database.DatabaseActivityCancelInputV1Schema },
    'stats.enable': { id: database.DATABASE_STATS_ENABLE_ACTION_ID_V1, inputSchema: database.DatabaseStatsEnableInputV1Schema },
} as const satisfies Record<database.DatabaseOperationInputV1['operation'], {
    id: database.DatabaseActionIdV1;
    inputSchema: unknown;
    inputHints?: PluginActionDefinition['inputHints'];
}>;
