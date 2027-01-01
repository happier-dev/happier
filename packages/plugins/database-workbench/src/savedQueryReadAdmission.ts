import { AnalyticsViewReadAdmissionV1Schema, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DatabaseStatementReadSavedQueryInputV1Schema } from '@happier-dev/plugin-sdk/database';

import { admitConnection, connectionActionContext } from './connectionRecords.js';
import { admitSavedConnectionLogin } from './databaseConnections.js';
import { queryAction, readSavedDatabaseQueryAccessRefusal, resolveSavedDatabaseQueryStatementForRequester } from './savedQueries.js';

/** Apart from the saved queries the page loads: opening a login needs this computer's database drivers. */
export const readSavedDatabaseQueryAdmissionAction = {
    ...queryAction,
    title: { key: 'plugins.database-workbench.queries.read-admission', fallback: 'Check saved query read access' },
    dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: DatabaseStatementReadSavedQueryInputV1Schema,
    resultSchema: AnalyticsViewReadAdmissionV1Schema,
    async run(input: DatabaseStatementReadSavedQueryInputV1, context: PluginInvocationContext) {
        const requesterAccountId = context.requesterAccount?.accountId;
        if (!requesterAccountId) throw new PluginError({ code: 'database_saved_queries_unavailable' });
        try {
            const { connectionRef } = await resolveSavedDatabaseQueryStatementForRequester(input, context);
            const binding = connectionActionContext(context);
            const admitted = await admitConnection({ kind: 'connection', ...connectionRef }, 'read', binding);
            if (!admitted.value) throw new PluginError({ code: 'database_target_unavailable' });
            await admitSavedConnectionLogin(admitted, { ...binding, secrets: context.services.secrets });
            return { kind: 'runnable', requesterAccountId } as const;
        } catch (error) {
            const refusal = readSavedDatabaseQueryAccessRefusal(error);
            if (refusal) return refusal;
            throw error;
        }
    },
} as const;
