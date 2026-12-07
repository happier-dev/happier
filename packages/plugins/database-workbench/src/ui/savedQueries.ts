import {
  SavedDatabaseQueryReadResultV1Schema,
  type SavedDatabaseQueryReadResultV1,
  type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { TEAM_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { TeamsPageV1Schema } from '@happier-dev/protocol/teams/projections';
import {
  SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
  SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
} from '../actionIdsSavedQueries.js';

export type SavedQuery = SavedDatabaseQueryReadResultV1;
/** What the badge says: the revision's trust status, or `edited` once the Console text is no longer that revision. */
export type SavedQueryBadge = SavedQuery['status'] | 'edited';

export function savedQueryRef(
  query: Pick<SavedQuery, 'ownerAccountId' | 'rowId' | 'revision'>,
): SavedDatabaseQueryRefV1 {
  return {
    ownerAccountId: query.ownerAccountId,
    rowId: query.rowId,
    revision: query.revision,
  };
}

/** The one statement a saved query holds: the Console text without its trailing terminator. */
export function normalizeSavedQuerySql(sql: string): string {
  return sql.trim().replace(/;\s*$/u, '').trim();
}

/**
 * Trust follows the exact revision: the saved status stands only while the Console still holds that revision's SQL.
 * Any edit is a new draft until it is saved, so an edited query is never shown as Verified.
 */
export function savedQueryBadge(
  query: Pick<SavedQuery, 'status' | 'sql'>,
  consoleSql: string,
): SavedQueryBadge {
  return query.sql !== undefined &&
    normalizeSavedQuerySql(consoleSql) === query.sql
    ? query.status
    : 'edited';
}

/**
 * Verify and Deprecate belong to the owner and to edit grantees (owner decision 12-07). The read projection says the
 * requester's access to the row; the Workbench admits the Action on the same fact.
 */
export function canAttestSavedQuery(query: Pick<SavedQuery, 'access'>): boolean {
  return query.access === 'owner' || query.access === 'edit';
}

export function isOwnSavedQuery(
  query: Pick<SavedQuery, 'access'>,
): boolean {
  return query.access === 'owner';
}

/** The list Action returns every revision row; a catalogue shows each query once, at its latest revision. */
export function latestSavedQueries(
  queries: readonly SavedQuery[],
): readonly SavedQuery[] {
  const latest = new Map<string, SavedQuery>();
  for (const query of queries) {
    const key = `${query.ownerAccountId}\u0000${query.queryId}`;
    const held = latest.get(key);
    if (!held || held.revision < query.revision) latest.set(key, query);
  }
  return [...latest.values()].sort((left, right) =>
    left.label.localeCompare(right.label),
  );
}

export type SavedQueryPage = Readonly<{
  queries: readonly SavedQuery[];
  nextCursor?: string;
}>;

export async function listSavedQueries(
  hostApi: Pick<PluginUiHostApi, 'executeAction'>,
  input: Readonly<{ teamId?: string; cursor?: string }>,
  signal: AbortSignal,
): Promise<SavedQueryPage> {
  const result = await hostApi.executeAction(
    SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
    projectNativeJsonValueForTransport(input),
    { signal },
  );
  const page = result as { queries?: unknown; nextCursor?: unknown };
  // The SDK admitted the page against the declaration's result schema; each row still parses at this reader.
  const queries = Array.isArray(page.queries)
    ? page.queries.flatMap((row) => {
        const parsed = SavedDatabaseQueryReadResultV1Schema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  return {
    queries,
    ...(typeof page.nextCursor === 'string'
      ? { nextCursor: page.nextCursor }
      : {}),
  };
}

export async function readSavedQuery(
  hostApi: Pick<PluginUiHostApi, 'executeAction'>,
  ref: SavedDatabaseQueryRefV1,
  signal: AbortSignal,
): Promise<SavedQuery> {
  const result = await hostApi.executeAction(
    SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
    projectNativeJsonValueForTransport(ref),
    { signal },
  );
  return SavedDatabaseQueryReadResultV1Schema.parse(result);
}

export type SavedQueryTeam = Readonly<{ id: string; name: string }>;

/** The Teams this Account belongs to, from the core Team directory, for a view-only share. */
export async function listSavedQueryTeams(
  hostApi: Pick<PluginUiHostApi, 'executeAction'>,
  signal: AbortSignal,
): Promise<readonly SavedQueryTeam[]> {
  const page = TeamsPageV1Schema.parse(
    await hostApi.executeAction(
      TEAM_LIST_ACTION_ID_V1,
      { v: 1, scope: 'member', archived: 'active' },
      { signal },
    ),
  );
  return page.items.map((team) => ({ id: team.id, name: team.name }));
}
