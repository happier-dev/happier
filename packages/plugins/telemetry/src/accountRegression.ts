import { PluginError, type ProtocolActionSchemaInput } from '@happier-dev/plugin-sdk';
import {
    databaseActionLocalIdV1, databaseActionMetadata, isPluginActionApprovalRequestCreated, parseQualifiedPluginActionId,
    type PluginAccountActionContext, type PluginActionInputById,
} from '@happier-dev/plugin-sdk/actions';
import { resolveDeploymentTelemetryFunnelsV1, resolveProductAnalyticsPlacement, TELEMETRY_ANALYTICS_SCHEMAS_V1, type AnalyticsFilterV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
    TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1, TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { selectFunnel } from './analytics/funnels.js';
import { deploymentRegressionHistory } from './deploymentRegressionHistory.js';
import { TELEMETRY_ACCOUNT_EXECUTION } from './exceptions/sourceActions.js';
import { compareProductRegression, inconclusiveRegression, productAnalyticsBreakdownLimit, resolveDeploymentRegression } from './regressionComparison.js';
import { regressionCompareInputSchema, regressionCompareResultSchema } from './regressionSchemas.js';

const collectorCompare = parseQualifiedPluginActionId(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1)!;
const hostedQuery = 'deployments.environments.analytics.query';
const analytics = TELEMETRY_ANALYTICS_SCHEMAS_V1;

export const telemetryAccountRegressionActions = {
    [databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)]: {
        ...databaseActionMetadata[TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1],
        scopes: ['global', 'machine'] as const,
        surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
        execution: { ...TELEMETRY_ACCOUNT_EXECUTION, invokingUi: true as const },
        inputSchema: regressionCompareInputSchema,
        resultSchema: regressionCompareResultSchema,
        async run(request: ProtocolActionSchemaInput<typeof regressionCompareInputSchema>, context: PluginAccountActionContext) {
            const { services: { actions }, signal, invokedAtMs } = context;
            const { serverId, environmentId, windowMs } = request;
            const address = { serverId, environmentId };
            const readEnvironment = async (includeTelemetryFunnel?: true) => {
                const detail = await actions.execute('deployments.environments.get', {
                    ...address, ...(includeTelemetryFunnel ? { includeTelemetryFunnel } : {}),
                }, { signal });
                if (isPluginActionApprovalRequestCreated(detail)) throw new PluginError({ code: 'approval_required' });
                if (!detail.ok) throw new PluginError({ code: detail.error,
                    failureCause: 'failureCause' in detail ? detail.failureCause : undefined });
                return detail;
            };
            const { environment, targetLinks } = await readEnvironment();
            const placement = resolveProductAnalyticsPlacement(environment);
            if (placement.kind === 'collector') {
                const result = await actions.execute(collectorCompare, request, {
                    machineId: placement.machineId, machineAvailability: 'current', signal,
                });
                if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
                return regressionCompareResultSchema.parse(result);
            }
            // A saved Key flow check measures requests, which only a collector keeps.
            if (!('measure' in request) && request.healthCheck !== undefined) return inconclusiveRegression('collector_unavailable');
            const input = 'measure' in request ? request : { ...address, windowMs, measure: { kind: 'events' as const } };
            const serviceName = 'serviceName' in input ? input.serviceName : undefined;
            const kind = input.measure.kind;
            if (kind !== 'events' && kind !== 'funnelConversion' && kind !== 'product') return inconclusiveRegression('collector_unavailable');
            if (placement.kind !== 'hosted') return inconclusiveRegression('events_disabled');

            const runtimeTarget = targetLinks.find(target => target.id === environment.runtimeTargetLinkId);
            const servingDeploymentId = runtimeTarget ? runtimeTarget.activeDeploymentId ?? null
                : environment.runtimeTargetLinkId === undefined ? null : undefined;
            const resolved = await resolveDeploymentRegression({
                ...deploymentRegressionHistory(context, address), invokedAtMs, windowMs, servingDeploymentId,
            });
            if ('status' in resolved) return resolved;
            async function query(operand: PluginActionInputById[typeof hostedQuery]) {
                const output = await actions.execute(hostedQuery, operand, { signal });
                if (isPluginActionApprovalRequestCreated(output)) throw new PluginError({ code: 'approval_required' });
                return output.result;
            }

            const funnelId = 'funnelId' in input ? input.funnelId : undefined;
            const funnel = kind === 'events' ? undefined : selectFunnel(
                resolveDeploymentTelemetryFunnelsV1((await readEnvironment(true)).telemetryFunnel), funnelId,
            );
            const scoped = serviceName === undefined ? address : {
                ...address, filters: [{ kind: 'service', operator: 'is', value: serviceName }] satisfies AnalyticsFilterV1[],
            };
            const result = await compareProductRegression({
                resolved, kind, invokedAtMs, serviceName, signal, funnelRequested: funnelId !== undefined,
                readTrend: async window => analytics.trend.result.parse(await query({ operation: 'trend', input: { ...scoped, ...window } })),
                readEventBreakdown: async window => analytics.breakdown.result.parse(await query({
                    operation: 'breakdown',
                    input: { ...scoped, limit: productAnalyticsBreakdownLimit, ...window, dimension: { kind: 'event' } },
                })),
                readProductWindow: async window => analytics.overview.result.parse(await query({
                    operation: 'overview', input: { ...scoped, ...window, limit: productAnalyticsBreakdownLimit },
                })),
                readFunnel: funnel && (async window => {
                    const measured = analytics.funnelRead.hostedResult.parse(await query({
                        operation: 'funnel', input: { ...scoped, ...window, steps: funnel.steps },
                    }));
                    return { ...measured, medianSecondsToConvert: measured.medianSecondsToConvert ?? null };
                }),
            });
            return regressionCompareResultSchema.parse(projectNativeJsonValueForTransport(
                result.status === 'comparable'
                    ? { ...result, serviceName, measure: input.measure, projectSourceId: resolved.projectSourceId } : result));
        },
    },
};
