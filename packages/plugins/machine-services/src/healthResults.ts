import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, EnvironmentSavedHealthReadActionMetadataV1, EnvironmentSavedHealthReadInputV1ProtocolSchema,
    type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { healthResultProjectionPageSchema, savedEnvironmentHealthResultsSchema, readHealthResultProjections, readHealthResultProjectionsForSources } from './healthResultProjection.js';
import { HEALTH_RESULTS_ACTION_ID } from './actionIds.js';

const inputSchema = defineProtocolUnion([
    defineProtocolObject({ cursor: defineProtocolString().optional() }, { policy: 'closed' }),
    defineProtocolObject({ sourceInstanceIds: defineProtocolArray(defineProtocolString({ minLength: 1 })) }, { policy: 'closed' }),
]);

export const retainedHealthActions = {
    [HEALTH_RESULTS_ACTION_ID]: {
        title: { key: 'plugins.machine.services.actions.health.results', fallback: 'Read retained health results' },
        description: 'Read saved health observations, sample uptime and recent history without running a check. Select exact sourceInstanceIds or page through all results using nextCursor. Members identify the saved automation, trigger revision and source selector.',
        scopes: ['global'] as const, surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
        dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const,
        execution: { target: 'account' as const, account: { artifactId: 'health-account-runtime', exportName: 'activate' } },
        inputSchema, resultSchema: healthResultProjectionPageSchema,
        async run(input: unknown, context: PluginAccountActionContext) {
            const request = inputSchema.parse(input);
            const { kv } = requireAccountStorage(context, { code: 'health_check_storage_unavailable',
                message: 'Account storage is unavailable for retained health results.' });
            if ('sourceInstanceIds' in request) {
                const ids = [...new Set(request.sourceInstanceIds)];
                if (!ids.length) return { items: [] };
                const selected = await readHealthResultProjectionsForSources(kv, ids, context.signal);
                context.signal.throwIfAborted();
                return { items: [...selected.values()] };
            }
            return readHealthResultProjections(kv, { ...request, signal: context.signal });
        },
    },
};

export const environmentHealthActions = {
    [ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1.localId]: {
        ...EnvironmentSavedHealthReadActionMetadataV1,
        title: { key: 'plugins.machine.services.actions.health.environment.read', fallback: EnvironmentSavedHealthReadActionMetadataV1.title },
        inputSchema: EnvironmentSavedHealthReadInputV1ProtocolSchema,
        resultSchema: savedEnvironmentHealthResultsSchema,
        async run(input: unknown, context: PluginInvocationContext) {
            const request = EnvironmentSavedHealthReadInputV1ProtocolSchema.parse(input);
            const read = context.services.healthChecks.readEnvironmentSavedResults;
            if (!read) throw new PluginError({ code: 'target_unavailable', retryable: true });
            const machine = context.chosenMachine;
            const observer = machine ? await import('./healthObserver.js') : undefined;
            return savedEnvironmentHealthResultsSchema.parse(await read(request, { signal: context.signal,
                ...(machine && observer ? { readLastCheckedAt: (check, authorAccountId) =>
                    observer.readEnvironmentHealthLastCheckedAt(machine.machineId, authorAccountId, check) } : {}) }));
        },
    },
};
