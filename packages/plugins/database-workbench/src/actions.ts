import { databaseActionLocalIdV1, databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import { type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import * as database from '@happier-dev/database-protocol';
import * as databaseAbi from '@happier-dev/plugin-sdk/database';
import { databaseOperationActions, normalizeDatabaseWorkbenchOperation,
    type DatabaseActionOperationInputV1, type DatabaseWorkbenchOperationInputV1 } from './operationActions.js';
import { exportSelectedRows } from './selectedExport.js';
import { defineProtocolUnion, FileDownloadResultV1ProtocolSchema, projectNativeJsonValueForTransport, WorkflowReadingV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { projectDatabaseDescriptor, projectDatabaseTargetsList } from './descriptor.js';
import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';
import { readDatabaseStatementMeanTime, StatementMeanTimeInput } from './insights/statementCheck.js';
import { DATABASE_STATEMENT_READING } from './insights/statementCheckSource.js';
import { statementCheckInputFields } from './insights/statementCheckOptions.js';

export type DatabaseActionProducers = Readonly<{
    useAccountStorage?: true;
    listTargets?: (input: databaseAbi.DatabaseTargetsListInputV1, context: PluginInvocationContext)
        => databaseAbi.DatabaseTargetsListResultV1 | Promise<databaseAbi.DatabaseTargetsListResultV1>;
    connectTarget?: (input: database.DatabaseTargetsConnectInputV1, context: PluginInvocationContext)
        => databaseAbi.DatabaseDescriptorV1 | Promise<databaseAbi.DatabaseDescriptorV1>;
    forgetTarget?: (input: database.DatabaseTargetsForgetInputV1, context: PluginInvocationContext) => Promise<database.DatabaseTargetsForgetResultV1>;
    executeOperation?: (input: DatabaseActionOperationInputV1, context: PluginInvocationContext)
        => databaseAbi.DatabaseOperationResultV1 | Promise<databaseAbi.DatabaseOperationResultV1>;
    listFindings?: (input: databaseAbi.DatabaseFindingsListInputV1, context: PluginInvocationContext)
        => databaseAbi.DatabaseFindingsListResultV1 | Promise<databaseAbi.DatabaseFindingsListResultV1>;
    readFinding?: (input: ReturnType<typeof databaseAbi.DatabaseFindingReadInputV1ProtocolSchema.parse>, context: PluginInvocationContext)
        => Promise<ReturnType<typeof databaseAbi.DatabaseFindingReadResultV1ProtocolSchema.parse>>;
    readInsightSource?: (input: ReturnType<typeof databaseAbi.DatabaseInsightSourceReadSchemasV1.input.parse>, context: PluginInvocationContext)
        => Promise<ReturnType<typeof databaseAbi.DatabaseInsightSourceReadSchemasV1.result.parse>>;
    dismissFinding?: (input: databaseAbi.DatabaseFindingDismissInputV1, context: PluginInvocationContext) => Promise<{ ok: true }>;
    buildInsightBrief?: (input: databaseAbi.DatabaseInsightBriefBuildInputV1, context: PluginInvocationContext)
        => databaseAbi.DatabaseFindingBriefBuildResultV1 | Promise<databaseAbi.DatabaseFindingBriefBuildResultV1>;
    readAccess?: (input: database.DatabaseAccessReadInputV1, context: PluginInvocationContext)
        => database.DatabaseAccessReadResultV1 | Promise<database.DatabaseAccessReadResultV1>;
    setAccess?: (input: database.DatabaseAccessSetInputV1, context: PluginInvocationContext)
        => database.DatabaseAccessSetResultV1 | Promise<database.DatabaseAccessSetResultV1>;
    attachReadAccess?: (input: databaseAbi.DatabaseReadAccessAttachInputV1, context: PluginInvocationContext)
        => Promise<databaseAbi.DatabaseReadAccessSetupResultV1>;
    createReadAccess?: (input: databaseAbi.DatabaseReadAccessCreateInputV1, context: PluginInvocationContext)
        => Promise<databaseAbi.DatabaseReadAccessSetupResultV1>;
}>;

/** The existing plugin producer supplies handlers; the SDK owns input/result admission. */
export function createDatabaseActions(producers: DatabaseActionProducers): Record<string, PluginActionDefinition> {
    const actions: Record<string, PluginActionDefinition> = {};
    const common = { execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'] } as const;
    const accountStorage = producers.useAccountStorage ? { hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID] } : {};
    const exportMetadata = databaseActionMetadata[database.DATABASE_ROWS_EXPORT_ACTION_ID_V1];
    actions[databaseActionLocalIdV1(database.DATABASE_ROWS_EXPORT_ACTION_ID_V1)] = {
        ...common, ...exportMetadata,
        inputSchema: database.DatabaseSelectedRowsExportInputV1ProtocolSchema,
        resultSchema: database.DatabaseSelectedRowsExportResultV1ProtocolSchema,
        // The SDK admits the supplied selected-result shape; serialization performs no database read.
        run: (input: JsonValue) => projectNativeJsonValueForTransport(exportSelectedRows(input as database.DatabaseSelectedRowsExportInputV1)),
    };
    const downloadMetadata = databaseActionMetadata[database.DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1];
    actions[databaseActionLocalIdV1(database.DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1)] = {
        ...common, ...downloadMetadata,
        // The browser or filesystem destination needs a person. Agents use rows/export for the content.
        surfaces: ['ui', 'cli', 'plugin'], personOnly: true,
        inputSchema: database.DatabaseSelectedRowsExportDownloadInputV1ProtocolSchema,
        resultSchema: FileDownloadResultV1ProtocolSchema,
        run: async (input: JsonValue, context: PluginInvocationContext) => {
            const selected = input as database.DatabaseSelectedRowsExportDownloadInputV1;
            const exported = exportSelectedRows(selected);
            return projectNativeJsonValueForTransport(await context.services.fs.prepareDownload({
                name: `database-rows.${exported.format}`, bytes: new TextEncoder().encode(exported.content), destination: selected.destination,
            }, { signal: context.signal }));
        },
    };
    const listTargets = producers.listTargets;
    if (listTargets) {
        const metadata = databaseActionMetadata[database.DATABASE_TARGETS_LIST_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_TARGETS_LIST_ACTION_ID_V1)] = {
            ...common, ...metadata, ...accountStorage,
            inputSchema: databaseAbi.DatabaseTargetsListInputV1Schema,
            resultSchema: databaseAbi.DatabaseTargetsListResultV1Schema,
            // definePlugin supplies the value admitted by this exact input schema.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectDatabaseTargetsList(
                await listTargets(input as databaseAbi.DatabaseTargetsListInputV1, context)),
        };
    }
    const connectTarget = producers.connectTarget;
    if (connectTarget) {
        const metadata = databaseActionMetadata[database.DATABASE_TARGETS_CONNECT_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_TARGETS_CONNECT_ACTION_ID_V1)] = {
            ...common, ...metadata, ...accountStorage,
            inputSchema: database.DatabaseTargetsConnectInputV1ProtocolSchema,
            resultSchema: databaseAbi.DatabaseDescriptorV1Schema,
            // The SDK admits the canonical association input before acquiring a connection.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                projectDatabaseDescriptor(await connectTarget(input as database.DatabaseTargetsConnectInputV1, context))),
        };
    }
    const forgetTarget = producers.forgetTarget;
    if (forgetTarget) {
        const metadata = databaseActionMetadata[database.DATABASE_TARGETS_FORGET_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_TARGETS_FORGET_ACTION_ID_V1)] = {
            ...common, ...metadata, ...accountStorage,
            inputSchema: database.DatabaseTargetsForgetInputV1ProtocolSchema,
            resultSchema: database.DatabaseTargetsForgetResultV1ProtocolSchema,
            // The producer removes the association, retires a Team login first and names any Saved Secret left to delete.
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await forgetTarget(input as ReturnType<typeof database.DatabaseTargetsForgetInputV1ProtocolSchema.parse>, context)),
        };
    }
    const executeOperation = producers.executeOperation;
    if (executeOperation) for (const operation of Object.values(databaseOperationActions)) {
        const { id: actionId, inputSchema } = operation;
        const metadata = databaseActionMetadata[actionId];
        actions[databaseActionLocalIdV1(actionId)] = {
            // Agents reach writes too: the access decider and the D13 level decide admission and Ask.
            ...common, ...metadata, ...accountStorage,
            inputSchema: actionId === database.DATABASE_STATS_READ_ACTION_ID_V1
                ? defineProtocolUnion([inputSchema, StatementMeanTimeInput]) : inputSchema,
            ...('inputHints' in operation ? { inputHints: operation.inputHints } : {}),
            resultSchema: actionId === database.DATABASE_STATS_READ_ACTION_ID_V1
                ? defineProtocolUnion([databaseAbi.DatabaseOperationResultV1Schema, WorkflowReadingV1ProtocolSchema])
                : databaseAbi.DatabaseOperationResultV1Schema,
            ...(actionId === database.DATABASE_STATS_READ_ACTION_ID_V1 ? { workflowReading: DATABASE_STATEMENT_READING,
                inputHints: { fields: [...statementCheckInputFields] }, widgetMetric: {
                template: 'figure' as const, title: { key: 'plugins.databaseWorkbench.text.databaseSize', fallback: 'Database size' }, unit: { kind: 'bytes' as const },
                dataPath: 'observation.data.bytes', asOfPath: 'observation.observedAtMs',
            } } : {}),
            // The SDK has already parsed the Action operands.
            run: async (input: JsonValue, context: PluginInvocationContext) => {
                const operands = input as DatabaseWorkbenchOperationInputV1 | ReturnType<typeof StatementMeanTimeInput.parse>;
                if (operands.operation === 'statement.mean_time') {
                    return projectNativeJsonValueForTransport(await readDatabaseStatementMeanTime(operands, context, executeOperation));
                }
                const result = await executeOperation(normalizeDatabaseWorkbenchOperation(operands), context);
                return projectNativeJsonValueForTransport(result.ok && result.operation === 'describe'
                    ? { ...result, descriptor: projectDatabaseDescriptor(result.descriptor) } : result);
            },
        };
    }
    const listFindings = producers.listFindings;
    if (listFindings) {
        const actionId = database.DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1;
        const metadata = databaseActionMetadata[actionId];
        actions[databaseActionLocalIdV1(actionId)] = {
            ...common, ...metadata,
            inputSchema: databaseAbi.DatabaseFindingsListInputV1ProtocolSchema,
            resultSchema: databaseAbi.DatabaseFindingsListResultV1ProtocolSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await listFindings(input as databaseAbi.DatabaseFindingsListInputV1, context)),
        };
    }
    const readFinding = producers.readFinding;
    if (readFinding) {
        const actionId = database.DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1;
        const metadata = databaseActionMetadata[actionId];
        actions[databaseActionLocalIdV1(actionId)] = {
            ...common, ...metadata,
            inputSchema: databaseAbi.DatabaseFindingReadInputV1ProtocolSchema,
            resultSchema: databaseAbi.DatabaseFindingReadResultV1ProtocolSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await readFinding(input as ReturnType<typeof databaseAbi.DatabaseFindingReadInputV1ProtocolSchema.parse>, context)),
        };
    }
    const readInsightSource = producers.readInsightSource;
    if (readInsightSource) {
        const actionId = database.DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1;
        const { input: inputSchema, result: resultSchema } = databaseAbi.DatabaseInsightSourceReadSchemasV1;
        actions[databaseActionLocalIdV1(actionId)] = {
            ...common, ...databaseActionMetadata[actionId], inputSchema, resultSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await readInsightSource(input as ReturnType<typeof inputSchema.parse>, context)),
        };
    }
    const dismissFinding = producers.dismissFinding;
    if (dismissFinding) {
        const actionId = database.DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1;
        actions[databaseActionLocalIdV1(actionId)] = {
            ...common, ...databaseActionMetadata[actionId],
            inputSchema: databaseAbi.DatabaseFindingDismissInputV1ProtocolSchema,
            resultSchema: databaseAbi.DatabaseFindingDismissResultV1ProtocolSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) =>
                dismissFinding(input as databaseAbi.DatabaseFindingDismissInputV1, context),
        };
    }
    const buildInsightBrief = producers.buildInsightBrief;
    if (buildInsightBrief) {
        const actionId = database.DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1;
        const metadata = databaseActionMetadata[actionId];
        actions[databaseActionLocalIdV1(actionId)] = {
            ...common, ...metadata,
            inputSchema: databaseAbi.DatabaseInsightBriefBuildInputV1ProtocolSchema,
            resultSchema: databaseAbi.DatabaseFindingBriefBuildResultV1ProtocolSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await buildInsightBrief(input as databaseAbi.DatabaseInsightBriefBuildInputV1, context)),
        };
    }
    const readAccess = producers.readAccess;
    if (readAccess) {
        const metadata = databaseActionMetadata[database.DATABASE_ACCESS_READ_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_ACCESS_READ_ACTION_ID_V1)] = {
            ...common, ...metadata, ...accountStorage,
            inputSchema: database.DatabaseAccessReadInputV1ProtocolSchema,
            resultSchema: database.DatabaseAccessReadResultV1ProtocolSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await readAccess(input as database.DatabaseAccessReadInputV1, context)),
        };
    }
    const setAccess = producers.setAccess;
    if (setAccess) {
        const metadata = databaseActionMetadata[database.DATABASE_ACCESS_SET_ACTION_ID_V1];
        actions[databaseActionLocalIdV1(database.DATABASE_ACCESS_SET_ACTION_ID_V1)] = {
            ...common, ...metadata, ...accountStorage,
            inputSchema: database.DatabaseAccessSetInputV1ProtocolSchema,
            resultSchema: database.DatabaseAccessSetResultV1ProtocolSchema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await setAccess(input as database.DatabaseAccessSetInputV1, context)),
        };
    }
    const attachReadAccess = producers.attachReadAccess;
    if (attachReadAccess) {
        const id = databaseAbi.DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1;
        actions[databaseActionLocalIdV1(id)] = {
            ...common, ...databaseActionMetadata[id],
            title: { key: 'plugins.database.actions.read-access.attach', fallback: databaseActionMetadata[id].title },
            inputSchema: databaseAbi.DatabaseReadAccessAttachInputV1Schema,
            resultSchema: databaseAbi.DatabaseReadAccessSetupResultV1Schema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await attachReadAccess(input as databaseAbi.DatabaseReadAccessAttachInputV1, context)),
        };
    }
    const createReadAccess = producers.createReadAccess;
    if (createReadAccess) {
        const id = databaseAbi.DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1;
        actions[databaseActionLocalIdV1(id)] = {
            ...common, ...databaseActionMetadata[id],
            title: { key: 'plugins.database.actions.read-access.create', fallback: databaseActionMetadata[id].title },
            inputSchema: databaseAbi.DatabaseReadAccessCreateInputV1Schema,
            resultSchema: databaseAbi.DatabaseReadAccessSetupResultV1Schema,
            run: async (input: JsonValue, context: PluginInvocationContext) => projectNativeJsonValueForTransport(
                await createReadAccess(input as databaseAbi.DatabaseReadAccessCreateInputV1, context)),
        };
    }
    return actions;
}
