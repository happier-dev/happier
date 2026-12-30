import type { DatabaseStatementReadSavedQueryInputV1, SavedDatabaseQueryTrustStatusV1 } from '@happier-dev/database-protocol/v1';
import type { DatabaseActionOperationInputV1 } from './operationActions.js';
import type { DatabaseConnectionRefV1 } from './databaseConnections.js';
import type { DatabaseStatementV1 } from '@happier-dev/plugin-sdk/database';
import type { DatabaseActionIdV1 } from '@happier-dev/database-protocol';
import type {
    DatabaseAccessSummaryV1,
    DatabaseDescriptorV1,
    DatabaseOperationClassV1,
    DatabaseOperationInputV1,
    DatabaseOperationResultV1,
} from '@happier-dev/plugin-sdk/database';
import { ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/plugin-sdk/resources';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import { databaseActionOperationClass } from '@happier-dev/plugin-sdk/actions';
import type { DatabaseActionProducers } from './actions.js';
import { executeDatabaseWorkbenchOperation, type DatabaseWorkbenchConnection, type DatabaseWorkbenchOperationInput } from './connection.js';
import { DATABASE_CONNECTION_RESOURCE_ID_V1, type DatabaseOperationExecution, type DatabaseStatisticsEnabled, type DatabaseWriteDemand } from './resources.js';
import { projectDatabaseFinding } from './insights/findings.js';
import { emitDatabaseFindingObservation } from './insights/events.js';
import { projectCommittedDatabaseWrite } from './writeAudit.js';
import { isOneTimeConnectionTarget } from './targetIdentity.js';

export type DatabaseOperationResolver = (request: Readonly<{
    input: DatabaseOperationInputV1;
    context: PluginInvocationContext;
    access: DatabaseOperationClassV1;
}>) => Promise<Readonly<{
    descriptor: DatabaseDescriptorV1;
    connection: Pick<DatabaseWorkbenchConnection, 'execute' | 'close' | 'normalizeStatementShape'>;
}> | Readonly<{ result: DatabaseOperationResultV1 }>>;

/** The one per-request access decision for the request's own requester (R4); no credential or connection. */
export type DatabaseOperationAdmission = (request: Readonly<{
    input: DatabaseOperationInputV1;
    context: PluginInvocationContext;
    access: DatabaseOperationClassV1;
}>) => Promise<Readonly<{ access: DatabaseAccessSummaryV1 }> | undefined>;

type CompletedOperation = Readonly<{
    result: DatabaseOperationResultV1;
    projectFinding?: () => ReturnType<typeof projectDatabaseFinding>;
}>;

export type ExecuteResolvedDatabaseOperation = (
    input: DatabaseWorkbenchOperationInput, context: PluginInvocationContext,
) => Promise<CompletedOperation>;

function projectStatementFailureForCaller(result: DatabaseOperationResultV1, caller: PluginInvocationContext['caller']) {
    if (result.ok || !('cost' in result) || !result.cost
        || (caller?.kind === 'automationRun' && caller.cause.kind !== 'manual')
        || (caller?.kind === 'plugin' && caller.pluginId === ANALYTICS_VIEWS_PLUGIN_ID)) return result;
    const { cost: _privateBilling, ...failure } = result;
    return failure;
}

export function createDatabaseRuntime(options: Readonly<{
    resolve: DatabaseOperationResolver;
    admit: DatabaseOperationAdmission;
    listTargets?: DatabaseActionProducers['listTargets'];
    resolveSavedStatement?: (operand: DatabaseStatementReadSavedQueryInputV1, context: PluginInvocationContext) => Promise<Readonly<{
        connectionRef: DatabaseConnectionRefV1; statement: DatabaseStatementV1; status: SavedDatabaseQueryTrustStatusV1;
    }>>;
}>): DatabaseActionProducers & Required<Pick<DatabaseActionProducers, 'executeOperation'>> & {
    executeResolvedOperation: ExecuteResolvedDatabaseOperation;
} {
    const executeResolvedOperation: ExecuteResolvedDatabaseOperation = async (input, context) => {
        // The registered Action identity and its declaration are admitted by the SDK.
        const access = databaseActionOperationClass(context.contribution.qualifiedId as DatabaseActionIdV1, input);
        let result: DatabaseOperationResultV1;
        let sourceScope: DatabaseOperationExecution['sourceScope'] | undefined;
        let writeAudit: Readonly<Record<string, JsonValue>> | undefined;
        const oneTime = isOneTimeConnectionTarget(input.target);
        if (input.oneTimeConnection && (!oneTime || input.operation !== 'describe' || !input.subscriptionId)) {
            throw new PluginError({ code: 'database_target_unavailable' });
        }
        if (input.subscriptionId && (access === 'read' || oneTime)) {
            // The target owner decides whether this requester needs a separate admission.
            const admitted = await options.admit({ input, context, access });
            // A host-owned demand validates its captured target and keeps its existing connection.
            // The same plugin's producer returns the result and placement of the held connection.
            const execution = await context.services.resources.invokeDemand({
                subscriptionId: input.subscriptionId, resourceId: DATABASE_CONNECTION_RESOURCE_ID_V1,
                input: access === 'write' ? { write: input } satisfies DatabaseWriteDemand : input,
            }, { signal: context.signal }) as DatabaseOperationExecution;
            ({ result, sourceScope, writeAudit } = execution);
            if (admitted && result.ok && result.operation === 'describe') {
                result = { ...result, descriptor: { ...result.descriptor, access: admitted.access } };
            }
            if (execution.cleanupFailureCode) {
                context.services.logger.warn('Database connection cleanup failed', { code: execution.cleanupFailureCode });
            }
        } else {
            const resolved = await options.resolve({ input, context, access });
            if ('result' in resolved) {
                result = resolved.result;
            } else {
                const { descriptor, connection } = resolved;
                const { serverId, machineId } = descriptor.placement;
                sourceScope = { serverId, machineId };
                try {
                    if (input.operation === 'describe') result = { ok: true, operation: 'describe', descriptor };
                    else result = await executeDatabaseWorkbenchOperation(descriptor, connection, input, context.signal);
                    if (access === 'write') writeAudit = projectCommittedDatabaseWrite(input, result, connection);
                } finally {
                    try { await connection.close(); }
                    catch (error) {
                        // Cleanup cannot replace a committed result or the original execution failure.
                        context.services.logger.warn('Database connection cleanup failed', {
                            code: readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'action_failed',
                        });
                    }
                }
            }
        }
        let projectFinding: CompletedOperation['projectFinding'];
        if (sourceScope && input.target.kind !== 'session_file' && input.operation === 'stats.read' && result.ok && result.operation === 'stats.read' && result.observation.status === 'available'
            && result.observation.group !== 'indexAdvice') {
            const stats = result.observation;
            let finding: ReturnType<typeof projectDatabaseFinding> | undefined;
            const project = () => finding ??= projectDatabaseFinding(stats, input.request, sourceScope, context);
            projectFinding = project;
            // Size is a single measurement. The other groups need at least one row to supply Event evidence.
            if (stats.group === 'size' || stats.data.length > 0) {
                // The daemon retires the requester context when the handler returns.
                try {
                    const subject = projectAutomationDatabaseFindingSubjectV1(sourceScope.serverId, input.target);
                    const unsettled = await emitDatabaseFindingObservation({
                        sourceScope, projectObservation: () => project().observation, subject,
                        observationReceivedAt: Date.now(), observedDelta: 1,
                    }, context);
                    if (unsettled) context.services.logger.warn('Database finding observation was not emitted', { code: unsettled.code });
                } catch (error) {
                    context.services.logger.warn('Database finding observation was not emitted', {
                        code: error instanceof PluginError ? error.code : 'action_failed',
                    });
                }
            }
        }
        if (writeAudit) {
            context.services.logger.info('Database write committed', {
                ...writeAudit, target: input.target,
                ...(context.requesterAccount ? { requesterAccountId: context.requesterAccount.accountId } : {}),
                ...(context.agentCaller && context.session ? { sessionId: context.session.id } : {}),
            });
        }
        const statisticsEnabled = result.ok && result.operation === 'stats.enable' && result.status === 'enabled';
        if (writeAudit || statisticsEnabled) {
            try {
                await context.services.resources.notifyDemands({ resourceId: DATABASE_CONNECTION_RESOURCE_ID_V1,
                    input: statisticsEnabled ? { target: input.target, statisticsEnabled: true } satisfies DatabaseStatisticsEnabled
                        : { target: input.target, ...(input.operation === 'edits.apply' ? { relation: input.relation } : {}) } });
            } catch (error) {
                // The engine has settled: delivery loss must never turn a committed write into a failed write.
                context.services.logger.warn('Database change notification was not delivered', {
                    code: error instanceof PluginError ? error.code : 'action_failed',
                });
            }
        }
        return { result, projectFinding };
    };
    return {
        listTargets: options.listTargets,
        executeResolvedOperation,
        async executeOperation(input: DatabaseActionOperationInputV1, context) {
            if ('savedQuery' in input) {
                const resolveSavedStatement = options.resolveSavedStatement;
                if (!resolveSavedStatement) throw new PluginError({ code: 'database_saved_queries_unavailable' });
                const { connectionRef, statement, status } = await resolveSavedStatement(input, context);
                const { result } = await executeResolvedOperation({ operation: input.operation, mode: input.mode,
                    target: { kind: 'connection', ...connectionRef }, statement, savedParameterOrder: true,
                    demand: input.demand, pricing: input.pricing,
                    ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
                }, context);
                return result.ok && result.operation === 'statement.run'
                    ? { ...result, provenance: { savedQuery: input.savedQuery, status } }
                    : projectStatementFailureForCaller(result, context.caller);
            }
            const { result } = await executeResolvedOperation(input, context);
            return projectStatementFailureForCaller(result, context.caller);
        },
    };
}
