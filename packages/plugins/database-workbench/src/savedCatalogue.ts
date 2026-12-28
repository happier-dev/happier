import type { DatabaseTargetsListInputV1, DatabaseTargetsListResultV1 } from '@happier-dev/plugin-sdk/database';
import type { AccountDataContext } from './accountDataContext.js';
import { admitConnection, connectionActionContext, listDatabaseConnectionDescriptors } from './connectionRecords.js';
import { createVerifySavedDatabaseQueryAction, listSavedDatabaseQueryPage } from './savedQueries.js';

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
    await admitConnection({ kind: 'connection', ...ref }, 'write', connectionActionContext(context));
});
