import type { DatabaseTargetsListInputV1, DatabaseTargetsListResultV1 } from '@happier-dev/plugin-sdk/database';
import { DATABASE_PLUGIN_ID_V1, SavedDatabaseQueryRefV1Schema } from '@happier-dev/database-protocol/v1';
import { PluginError, type DefinePluginInput } from '@happier-dev/plugin-sdk';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1 } from './actionIdsSavedQueries.js';
import type { AccountDataContext } from './accountDataContext.js';
import { admitConnection, connectionActionContext, listDatabaseConnectionDescriptors } from './connectionRecords.js';
import { statementCheckInputTypes, statementCheckOptionResources } from './insights/statementCheckOptions.js';
import { createVerifySavedDatabaseQueryAction, listSavedDatabaseQueriesAction, listSavedDatabaseQueryPage } from './savedQueries.js';

const savedQueryInputType = { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'saved-query' } as const;
const savedQueryTitle = { key: 'plugins.database.savedQuery.railTitle', fallback: 'Saved queries' };
const optionsResourceId = 'saved-query-options';
const failureDetails = defineProtocolJsonValue();

export const savedQueryInputField = { path: 'savedQuery', title: savedQueryTitle, widget: 'select', inputType: savedQueryInputType, allowCustomValue: true } as const;
export const databaseInputTypes = {
    ...statementCheckInputTypes,
    [savedQueryInputType.localId]: {
        title: savedQueryTitle,
        semantic: 'savedDatabaseQuery',
        valueSchema: SavedDatabaseQueryRefV1Schema.jsonSchema,
        options: { resource: optionsResourceId },
    },
} satisfies NonNullable<DefinePluginInput['inputTypes']>;

export const databaseOptionResources = {
    ...statementCheckOptionResources,
    [optionsResourceId]: {
        source: 'dynamic', kind: 'config', scope: 'global', execution: { target: 'daemon' }, contentType: 'application/json',
        runtime: {
            async read({ query, signal, readAction }) {
                const result = await readAction({ pluginId: DATABASE_PLUGIN_ID_V1, localId: SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1 },
                    { ...(query?.cursor ? { cursor: query.cursor } : {}) }, { signal });
                if (!result.ok) {
                    const details = failureDetails.safeParse(result.details);
                    throw new PluginError({ code: result.errorCode, message: result.error, effectAttempted: result.effectAttempted,
                        ...(details.success ? { details: details.data } : {}) });
                }
                // The Action executor validates this page using the declared result schema.
                const { queries, nextCursor } = result.result as ReturnType<typeof listSavedDatabaseQueriesAction.resultSchema.parse>;
                return JSON.stringify({
                    options: queries.map(({ ownerAccountId, rowId, revision, label }) => ({
                        value: { ownerAccountId, rowId, revision }, label, description: `#${revision}`,
                    })),
                    ...(nextCursor ? { nextCursor } : {}),
                });
            },
            observe: () => ({ dispose() {} }),
        },
    },
} satisfies NonNullable<DefinePluginInput['resources']>;

type CatalogueScope = Extract<DatabaseTargetsListInputV1['scope'], { kind: 'catalog' }>;

/** What one person saved: a page of connections or queries. `readLinked` adds the databases of their Environments to the first page. */
export async function listSavedCatalogue({ content, teamId, projectKey, cursor }: CatalogueScope, accountId: string, context: AccountDataContext,
    readLinked?: () => Promise<Pick<DatabaseTargetsListResultV1, 'targets' | 'completeness'>>): Promise<DatabaseTargetsListResultV1> {
    if (content === 'savedQueries') {
        const { queries, nextCursor, unavailable } = await listSavedDatabaseQueryPage({ teamId, cursor }, context);
        return { targets: [], savedQueries: queries,
            completeness: unavailable ? { complete: false, reason: 'transport_unproven' }
                : nextCursor ? { complete: false, reason: 'page' } : { complete: true },
            ...(nextCursor ? { nextCursor } : {}),
        };
    }
    const saved = listDatabaseConnectionDescriptors({ accountId, teamId, projectKey, cursor }, context);
    // Linked Environments belong to the personal catalogue. Its saved-connection cursor pages only saved rows.
    if (teamId || projectKey || cursor || !readLinked) return saved;
    const [connections, linked] = await Promise.all([saved, readLinked()]);
    return { ...connections, targets: [...connections.targets, ...linked.targets],
        completeness: linked.completeness.complete ? connections.completeness : linked.completeness };
}

export const verifySavedDatabaseQueryAction = createVerifySavedDatabaseQueryAction(async (ref, context) => {
    // The mark is on the saved query: who may edit the connection decides, not whether its engine can write.
    await admitConnection({ kind: 'connection', ...ref }, 'write', { ...connectionActionContext(context), databaseEngines: undefined });
});
