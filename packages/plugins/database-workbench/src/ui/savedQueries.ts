import {
  type SavedDatabaseQueryReadResultV1,
  type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import { bigQueryParameterSlots, type DatabaseStatementParameterSlotV1 } from '@happier-dev/databases/statements';
import { TEAM_LIST_ACTION_ID_V1, TeamsPageV1Schema } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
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

export function matchesSavedQuerySql(query: Pick<SavedQuery, 'sql'>, consoleSql: string): boolean {
  return query.sql !== undefined && normalizeSavedQuerySql(consoleSql) === normalizeSavedQuerySql(query.sql);
}

/**
 * Trust follows the exact revision: the saved status stands only while the Console still holds that revision's SQL.
 * Any edit is a new draft until it is saved, so an edited query is never shown as Verified.
 */
export function savedQueryBadge(
  query: Pick<SavedQuery, 'status' | 'sql'>,
  consoleSql: string,
): SavedQueryBadge {
  return matchesSavedQuerySql(query, consoleSql) ? query.status : 'edited';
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

export function savedQueryParameterKey({ index, placeholder }: DatabaseStatementParameterSlotV1, engine: string): number | string {
  return engine === 'postgresql' || placeholder.startsWith('?') ? index : placeholder;
}

export function retainBigQueryParameters(savedSql: string, sql: string, parameters: SavedQuery['parameters']): SavedQuery['parameters'] {
  if (parameters.length === 0 || sql === savedSql) return parameters;
  const previous = bigQueryParameterSlots(savedSql);
  const current = bigQueryParameterSlots(sql);
  if (!previous || !current) return parameters;
  const byName = new Map(parameters.map(parameter => [parameter.name, parameter]));
  const definitions = new Map(previous.map(slot => [savedQueryParameterKey(slot, 'bigquery'),
    slot.placeholder === '?' ? parameters[slot.index - 1] : byName.get(slot.placeholder.slice(1))]));
  return current.flatMap(slot => {
    const definition = definitions.get(savedQueryParameterKey(slot, 'bigquery'));
    return definition ? [definition] : [];
  });
}

export function savedQueryRowKey(query: Pick<SavedQuery, 'ownerAccountId' | 'rowId'>): string {
  return JSON.stringify([query.ownerAccountId, query.rowId]);
}

/**
 * The list Action returns every revision row. A list shows each query at its latest revision, and beside a
 * newer draft its latest Verified one, which a Data View can still use.
 */
export function listedSavedQueryRevisions(queries: readonly SavedQuery[]): readonly SavedQuery[] {
  const latest = new Map<string, SavedQuery>();
  const verified = new Map<string, SavedQuery>();
  for (const query of queries) {
    const key = JSON.stringify([query.ownerAccountId, query.queryId]);
    for (const held of query.status === 'verified' ? [latest, verified] : [latest]) {
      const other = held.get(key);
      if (!other || other.revision < query.revision) held.set(key, query);
    }
  }
  return [...new Set([...latest.values(), ...verified.values()])]
    .sort((left, right) => left.label.localeCompare(right.label) || right.revision - left.revision);
}

export type SavedQueryPage = Readonly<{
  queries: readonly SavedQuery[];
  nextCursor?: string;
  unavailable?: true;
}>;

export async function listSavedQueries(
  hostApi: Pick<PluginUiHostApi, 'executeAction'>,
  input: Readonly<{ teamId?: string; cursor?: string; connectionRef?: SavedQuery['connectionRef'] }>,
  signal: AbortSignal,
): Promise<SavedQueryPage> {
  const result: unknown = await hostApi.executeAction(
    SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
    projectNativeJsonValueForTransport(input),
    { signal },
  );
  // The daemon validates the declared result in packages/protocol/src/plugins/actions/invocation.ts:916.
  const page = result as Omit<SavedQueryPage, 'nextCursor'> & Readonly<{ nextCursor?: string | null }>;
  return {
    queries: page.queries,
    ...(typeof page.nextCursor === 'string' ? { nextCursor: page.nextCursor } : {}),
    ...(page.unavailable ? { unavailable: page.unavailable } : {}),
  };
}

export async function readSavedQuery(
  hostApi: Pick<PluginUiHostApi, 'executeAction'>,
  ref: SavedDatabaseQueryRefV1,
  signal: AbortSignal,
): Promise<SavedQuery> {
  const result: unknown = await hostApi.executeAction(
    SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
    projectNativeJsonValueForTransport(ref),
    { signal },
  );
  // The daemon validates the declared result in packages/protocol/src/plugins/actions/invocation.ts:916.
  return result as SavedQuery;
}

export type SavedQueryTeam = Readonly<{ id: string; name: string }>;

/** The Teams this Account belongs to, from the core Team directory, for a view-only share. */
export async function listSavedQueryTeams(
  hostApi: Pick<PluginUiHostApi, 'executeAction'>,
  signal: AbortSignal,
): Promise<readonly SavedQueryTeam[]> {
  const teams: SavedQueryTeam[] = [];
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const page = TeamsPageV1Schema.parse(
      await hostApi.executeAction(
        TEAM_LIST_ACTION_ID_V1,
        { v: 1, scope: 'member', archived: 'active', ...(cursor === null ? {} : { cursor }) },
        { signal },
      ),
    );
    for (const { id, name } of page.items) teams.push({ id, name });
    cursor = page.nextCursor;
  } while (cursor !== null);
  return teams;
}
