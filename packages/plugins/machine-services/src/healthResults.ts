import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { healthResultProjectionPageSchema, readHealthResultProjections, readHealthResultProjectionsForSources } from './healthResultProjection.js';
import { HEALTH_RESULTS_ACTION_ID } from './actionIds.js';

const inputSchema = defineProtocolUnion([
    defineProtocolObject({ cursor: defineProtocolString().optional() }, { policy: 'closed' }),
    defineProtocolObject({ sourceInstanceIds: defineProtocolArray(defineProtocolString({ minLength: 1 })) }, { policy: 'closed' }),
]);

export const retainedHealthActions = {
    [HEALTH_RESULTS_ACTION_ID]: {
        title: 'Read retained health results',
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
