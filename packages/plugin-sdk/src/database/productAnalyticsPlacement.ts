import {
    TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1,
    TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
    TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1,
    TELEMETRY_EVENTS_REFERRAL_CHANNELS_ACTION_ID_V1,
    TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
    TELEMETRY_EVENTS_WEB_VITALS_ACTION_ID_V1,
    TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import {
    DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 as hostedAnalytics,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 as getEnvironment,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { PluginActionInputById as ProtocolActionInputById } from '@happier-dev/protocol/actions/actionSpecs';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isPluginActionApprovalRequestCreated } from '../actions/approvalRequestCreated.js';
import type { ActionsService, PluginActionInputById } from '../actions/service.js';
import { ActionFailureCauseV1Schema, PluginError } from '../errors.js';
import type { PluginContributionRef } from '../identity.js';
import type { PluginUiHostApi } from '../ui/hostApi.js';

/** Use the environment's recorder, or a saved view's explicitly pinned recorder. */
export function resolveProductAnalyticsPlacement(source: {
    telemetryMachineId?: string | null;
    telemetryPlacement?: string | null;
}) {
    if (source.telemetryMachineId) return { kind: 'collector', machineId: source.telemetryMachineId } as const;
    return source.telemetryPlacement === 'hosted' ? { kind: 'hosted' } as const : { kind: 'disabled' } as const;
}

export const productAnalyticsCollectorActions = {
    botTraffic: parseQualifiedPluginActionId(TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1)!,
    breakdown: parseQualifiedPluginActionId(TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)!,
    overview: parseQualifiedPluginActionId(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)!,
    referralChannels: parseQualifiedPluginActionId(TELEMETRY_EVENTS_REFERRAL_CHANNELS_ACTION_ID_V1)!,
    trend: parseQualifiedPluginActionId(TELEMETRY_EVENTS_TREND_ACTION_ID_V1)!,
    webVitals: parseQualifiedPluginActionId(TELEMETRY_EVENTS_WEB_VITALS_ACTION_ID_V1)!,
    funnel: parseQualifiedPluginActionId(TELEMETRY_FUNNEL_READ_ACTION_ID_V1)!,
};

type DaemonHost = Pick<ActionsService, 'execute'>;
type UiHost = Pick<PluginUiHostApi, 'executeAction'>;
type AccountQuery = Extract<PluginActionInputById[typeof hostedAnalytics], { operation: 'referralChannels' | 'webVitals' | 'trend' }>;
type Query = AccountQuery | Extract<ProtocolActionInputById[typeof hostedAnalytics], { operation: 'botTraffic' }>;
type EnvironmentAddress = Pick<PluginActionInputById[typeof getEnvironment], 'serverId' | 'environmentId'>;
type CollectorRouting = Readonly<{
    localMachineId?: string;
    accountAction: PluginContributionRef;
}>;

/** Resolve once per read, and send each query through the same requester's ordinary Action port. */
export function deploymentProductAnalyticsReader(
    host: DaemonHost, address: EnvironmentAddress, signal: AbortSignal, collectorRouting: CollectorRouting,
): (query: AccountQuery) => Promise<unknown>;
export function deploymentProductAnalyticsReader(
    host: DaemonHost | UiHost, address: EnvironmentAddress, signal: AbortSignal,
): (query: Query) => Promise<unknown>;
export function deploymentProductAnalyticsReader(
    host: DaemonHost | UiHost, address: EnvironmentAddress, signal: AbortSignal, collectorRouting?: CollectorRouting,
) {
    const resolvePlacement = async () => {
        const detail = 'execute' in host
            ? await host.execute(getEnvironment, address, { signal })
            : await host.executeAction(getEnvironment, address, { signal });
        if (isPluginActionApprovalRequestCreated(detail)) throw new PluginError({ code: 'approval_required' });
        if (!detail.ok) throw new PluginError({ code: detail.error,
            failureCause: ActionFailureCauseV1Schema.safeParse('failureCause' in detail ? detail.failureCause : undefined).data });
        return resolveProductAnalyticsPlacement(detail.environment);
    };
    let placement: ReturnType<typeof resolvePlacement> | undefined;
    return async (query: Query): Promise<unknown> => {
        const source = await (placement ??= resolvePlacement());
        if (source.kind === 'disabled') {
            if (query.operation === 'botTraffic')
                return { source: 'traces', requestTracesEnabled: false, rows: [], hasMore: false };
            throw new PluginError({ code: 'events_disabled' });
        }
        if (source.kind === 'hosted') {
            // The canonical Action already admits botTraffic while its generated SDK DTO is refreshed.
            const input = query as PluginActionInputById[typeof hostedAnalytics];
            const result = 'execute' in host
                ? await host.execute(hostedAnalytics, input, { signal })
                : await host.executeAction(hostedAnalytics, input, { signal });
            if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
            return result.result;
        }
        const action = productAnalyticsCollectorActions[query.operation];
        // An Account Action can name the exact collector when the daemon keeping history is elsewhere.
        if ('execute' in host && collectorRouting && source.machineId !== collectorRouting.localMachineId) {
            const result = await host.execute(collectorRouting.accountAction, { machineId: source.machineId, query }, { signal });
            if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
            return result;
        }
        const result = 'execute' in host
            ? await host.execute(action, query.input, { signal, machineAvailability: 'current' })
            : await host.executeAction(action, query.input, {
                signal, externalActionTarget: { kind: 'machine', machineId: source.machineId }, machineAvailability: 'current',
            });
        if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
        return result;
    };
}
