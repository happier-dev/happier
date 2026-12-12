import { resolveMachineDatabaseAllocation } from '@/daemon/resources/machineResourcesPolicy';
import { readStoragePathCapacity } from '@/storage/pathCapacity';
import {
    PLUGIN_DAEMON_DATABASE_ANALYTICS_MAXIMUM_BYTES_V1,
    PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1,
    PLUGIN_DAEMON_DATABASE_PROTOCOL_MAXIMUM_BYTES_V1,
} from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';

import type {
    PluginDaemonDatabaseLimits,
    PluginDaemonDatabaseLimitsPolicy,
} from './daemonDatabase';

const limits = Object.freeze({
    ...PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1,
}) satisfies PluginDaemonDatabaseLimits;

const analyticsLimits = Object.freeze({
    ...PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1,
    maximumDatabaseBytes: PLUGIN_DAEMON_DATABASE_ANALYTICS_MAXIMUM_BYTES_V1,
    protocolMaximumDatabaseBytes: PLUGIN_DAEMON_DATABASE_ANALYTICS_MAXIMUM_BYTES_V1,
});

/** Unretained stores keep the existing Preview profile; analytics stores use the measured 512 MiB default. */
export const DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY = Object.freeze({
    protocolMaximumDatabaseBytes: PLUGIN_DAEMON_DATABASE_PROTOCOL_MAXIMUM_BYTES_V1,
    resolvePluginLimits: (_pluginId: string, context?: Parameters<PluginDaemonDatabaseLimitsPolicy['resolvePluginLimits']>[1]) => (
        context?.declarations.some(declaration => declaration.retentionClass === 'analytics') ? analyticsLimits : limits
    ),
}) satisfies PluginDaemonDatabaseLimitsPolicy;

/** Retention declarations opt the existing plugin-wide owner into Machine allocation. */
export function createMachinePluginDaemonDatabaseLimitsPolicy(dependencies: Readonly<{
    readPolicy: Parameters<typeof resolveMachineDatabaseAllocation>[0]['readPolicy'];
    readCapacity?: Parameters<typeof resolveMachineDatabaseAllocation>[0]['readCapacity'];
}>): PluginDaemonDatabaseLimitsPolicy {
    return {
        protocolMaximumDatabaseBytes: PLUGIN_DAEMON_DATABASE_PROTOCOL_MAXIMUM_BYTES_V1,
        resolvePluginLimits(_pluginId, context) {
            if (!context) return limits;
            const allocate = (retainedBytes: number) => resolveMachineDatabaseAllocation({
                readPolicy: dependencies.readPolicy,
                readCapacity: dependencies.readCapacity ?? (path => readStoragePathCapacity(path, { readVolumes: () => [] })),
                directory: context.directory,
                retainedBytes,
            });
            const analyticsCap = context.declarations.some(declaration => declaration.retentionClass === 'analytics')
                ? PLUGIN_DAEMON_DATABASE_ANALYTICS_MAXIMUM_BYTES_V1
                : undefined;
            return allocate(context.retainedBytes).then(allocated => {
                if (allocated === null) return null;
                const maximumDatabaseBytes = analyticsCap === undefined
                    ? allocated
                    : Math.min(allocated, Math.max(context.retainedBytes, analyticsCap));
                return {
                    ...limits,
                    maximumDatabaseBytes,
                    protocolMaximumDatabaseBytes: maximumDatabaseBytes,
                    readGrowthAllowance: async (committedBytes = context.retainedBytes) => {
                        const diskHeadroom = await allocate(0);
                        if (diskHeadroom === null) return null;
                        const analyticsHeadroom = analyticsCap === undefined ? Infinity : Math.max(0, analyticsCap - committedBytes);
                        return analyticsHeadroom < diskHeadroom
                            ? { availableBytes: analyticsHeadroom, limitedBy: 'pluginQuota' }
                            : { availableBytes: diskHeadroom, limitedBy: 'machineDiskReserve' };
                    },
                };
            });
        },
    };
}
