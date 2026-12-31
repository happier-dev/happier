import {
    AnalyticsViewReadAdmissionV1Schema, bindSavedDatabaseQueryParametersV1, computeSavedDatabaseQueryContentDigestV1,
    SAVED_DATABASE_QUERY_COLLECTION_ID_V1, SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1,
    SavedDatabaseQueryReadResultV1Schema, SavedDatabaseQueryRefV1Schema,
    type DatabaseStatementReadSavedQueryInputV1, type SavedDatabaseQueryReadResultV1, type SavedDatabaseQueryRefV1,
    type SavedDatabaseQueryTrustStatusV1, type SavedDatabaseQueryV1,
} from '@happier-dev/database-protocol/v1';
import { resolveDatabaseRequesterKindV1 } from '@happier-dev/databases/access';
import { computeSha256HexDigest, createCanonicalJsonSigningInput, isPluginError, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition, PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { defineAccountCollection, type PluginAccountCollectionForDefinition, type PluginCollectionMutation } from '@happier-dev/plugin-sdk/collections';
import {
    DatabaseConnectionRefV1Schema, DatabaseStatementReadSavedQueryInputV1Schema, DatabaseValueV1Schema, SavedDatabaseQueryRevisionContentV1Schema,
} from '@happier-dev/plugin-sdk/database';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { admitSavedConnectionLogin } from './databaseConnections.js';
import { admitConnection, connectionActionContext, findAdmittedConnection } from './connectionRecords.js';
import { savedQueryParameterKeys } from './statementParameters.js';
import type { AccountDataContext } from './accountDataContext.js';
import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';
import { collectionMigrations, projectSavedDatabaseQueryConnection, SAVED_DATABASE_QUERY_MIGRATION_ARTIFACT_ID } from './savedQueryMigrationArtifact.js';

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;

const editableFields = {
    label: text,
    connectionRef: DatabaseConnectionRefV1Schema,
    sql: text,
    parameters: defineProtocolArray(defineProtocolObject({
        name: text,
        defaultValue: DatabaseValueV1Schema.optional(),
    }, closed)),
} as const;

const queryEventSchema = defineProtocolObject({
    kind: defineProtocolUnion([defineProtocolLiteral('verified'), defineProtocolLiteral('deprecated')]),
    contentDigest: text,
    byAccountId: text,
    at: defineProtocolNumber({ integer: true, minimum: 0 }),
}, closed);
type QueryEvent = ReturnType<typeof queryEventSchema.parse>;
const rowIndex = 'by-row';
const connectionIndex = 'by-connection';

export const savedDatabaseQueries = defineAccountCollection({
    id: SAVED_DATABASE_QUERY_COLLECTION_ID_V1,
    schemaVersion: 3,
    readableSchemaVersions: [1, 2],
    schema: defineProtocolObject({
        rowId: text,
        // A shared revision may still be read from its owner’s earlier writer.
        connectionOwnerAccountId: text.optional(),
        connectionId: text.optional(),
        [SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
        body: SavedDatabaseQueryRevisionContentV1Schema,
        events: defineProtocolArray(queryEventSchema),
    }, closed),
    rowIdField: 'rowId',
    identityFields: ['rowId'],
    serverReadable: ['rowId', 'connectionOwnerAccountId', 'connectionId', SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1],
    indexes: [
        { id: rowIndex, fields: [{ field: 'rowId', direction: 'asc' }] },
        { id: connectionIndex, fields: [
            { field: 'connectionOwnerAccountId', direction: 'asc' },
            { field: 'connectionId', direction: 'asc' },
            { field: 'rowId', direction: 'asc' },
        ] },
    ],
    migrations: collectionMigrations()[SAVED_DATABASE_QUERY_COLLECTION_ID_V1],
    migrationArtifact: { artifactId: SAVED_DATABASE_QUERY_MIGRATION_ARTIFACT_ID, exportName: 'collectionMigrations' },
});

type QueryCollection = PluginAccountCollectionForDefinition<typeof savedDatabaseQueries>;
type QueryRow = NonNullable<Awaited<ReturnType<QueryCollection['get']>>>;
type QueryAccess = SavedDatabaseQueryReadResultV1['access'];
type SharedQueryRow = Awaited<ReturnType<QueryCollection['sharing']['get']>>;
type AssembledRevision = Readonly<{
    value: QueryRow['value']['body'];
    contentDigest: string;
    status: SavedDatabaseQueryTrustStatusV1;
    statusEvent?: QueryEvent;
    access: QueryAccess;
}>;

function queryAccount(context: AccountDataContext) {
    const owner = context.requesterAccount;
    if (!owner) throw new PluginError({ code: 'database_saved_queries_unavailable' });
    const collection = requireAccountStorage(context, {
        code: 'database_saved_queries_unavailable',
        message: 'Saved database queries are unavailable.',
    }).collection(savedDatabaseQueries);
    return { collection, accountId: owner.accountId };
}

type QueryVisibility = SavedDatabaseQueryReadResultV1['visibility'];

function projectSavedDatabaseQuery(
    { value, contentDigest, status, statusEvent, access }: AssembledRevision,
    { includeSql = false, visibility = access === 'owner' ? undefined : 'shared' }: {
        includeSql?: boolean; visibility?: QueryVisibility;
    } = {},
): SavedDatabaseQueryReadResultV1 {
    const { sql, visibility: _storedVisibility, ...definition } = value;
    // The recorded verifier has the same trust as the editor-writable status event.
    return { ...definition, contentDigest, status, access, ...(includeSql ? { sql } : {}), ...(visibility ? { visibility } : {}),
        ...(access !== 'view' && statusEvent?.kind === 'verified' ? { verifiedByAccountId: statusEvent.byAccountId } : {}) };
}

function assembleRevision(
    row: QueryRow, attestedOwnerAccountId: string, access: QueryAccess, requested?: SavedDatabaseQueryRefV1,
): AssembledRevision | undefined {
    const body = row.value.body;
    if (body.ownerAccountId !== attestedOwnerAccountId || body.rowId !== row.rowId
        || (requested && (requested.ownerAccountId !== attestedOwnerAccountId
            || requested.rowId !== row.rowId || requested.revision !== body.revision))) return undefined;

    const value = { ...body, ownerAccountId: attestedOwnerAccountId, rowId: row.rowId };
    const contentDigest = computeSavedDatabaseQueryContentDigestV1(value);
    for (let index = row.value.events.length - 1; index >= 0; index--) {
        const event = row.value.events[index]!;
        if (event.contentDigest === contentDigest) {
            return { value, contentDigest, status: event.kind, statusEvent: event, access };
        }
    }
    return { value, contentDigest, status: 'draft', access };
}

function sharedQueryAccess(row: SharedQueryRow): QueryAccess {
    // Collection grants currently carry view or edit; an unknown level confers no write authority.
    return row.access === 'owner' || row.access === 'edit' ? row.access : 'view';
}

function requireRevision(row: QueryRow, ownerAccountId: string, access: QueryAccess, ref: SavedDatabaseQueryRefV1): AssembledRevision {
    const revision = assembleRevision(row, ownerAccountId, access, ref);
    if (!revision) throw new PluginError({ code: 'database_saved_query_revision_unavailable' });
    return revision;
}

async function ownedRevision(collection: Pick<QueryCollection, 'get'>, accountId: string, ref: SavedDatabaseQueryRefV1, signal: AbortSignal) {
    if (ref.ownerAccountId !== accountId) throw new PluginError({ code: 'database_saved_query_revision_unavailable' });
    const row = await collection.get(ref.rowId, { signal });
    if (!row) throw new PluginError({ code: 'database_saved_query_revision_unavailable' });
    return { row, revision: requireRevision(row, accountId, 'owner', ref) };
}

async function grantQueryView(
    collection: QueryCollection, row: Pick<QueryRow, 'rowId' | 'revision'>,
    audience: ReturnType<typeof shareQueryInput.parse>['audience'], signal: AbortSignal,
) {
    await collection.sharing.setGrant(row.rowId, {
        principal: audience, accessLevel: 'view', expectedRevision: row.revision,
    }, { signal });
}

async function readOwnedQueryVisibility(collection: QueryCollection, rowId: string, signal: AbortSignal): Promise<QueryVisibility> {
    try {
        const { grants } = await collection.sharing.listGrants(rowId, { signal });
        return grants.length > 0 ? 'shared' : 'private';
    } catch {
        return undefined;
    }
}

async function readRevisionForRequester(ref: SavedDatabaseQueryRefV1, context: AccountDataContext) {
    const { collection, accountId } = queryAccount(context);
    if (accountId === ref.ownerAccountId) {
        return { collection, accountId, ...await ownedRevision(collection, accountId, ref, context.signal) };
    }
    const row = await collection.sharing.get({ ownerAccountId: ref.ownerAccountId, rowId: ref.rowId }, { signal: context.signal });
    const revision = requireRevision(row, row.ownerAccountId, sharedQueryAccess(row), ref);
    return { collection, accountId, row, revision };
}

async function editableRevisionForRequester(ref: SavedDatabaseQueryRefV1, context: AccountDataContext) {
    const admitted = await readRevisionForRequester(ref, context);
    if (admitted.revision.access === 'view') throw new PluginError({ code: 'collection_unavailable' });
    return admitted;
}

async function appendEvent(
    { collection, row, revision, accountId }: Awaited<ReturnType<typeof editableRevisionForRequester>>,
    kind: QueryEvent['kind'], context: AccountDataContext,
): Promise<AssembledRevision> {
    const event = { kind, contentDigest: revision.contentDigest, byAccountId: accountId, at: context.invokedAtMs };
    const value = { ...row.value, events: [...row.value.events, event] };
    const options = { signal: context.signal };
    if (revision.access === 'owner') {
        await collection.put(value, { ...options, expectedRevision: row.revision });
    } else {
        await collection.sharing.put({ ownerAccountId: revision.value.ownerAccountId, value, expectedRevision: row.revision }, options);
    }
    return { ...revision, status: kind, statusEvent: event };
}

export async function readSavedDatabaseQueryConnectionRef(ref: SavedDatabaseQueryRefV1, context: AccountDataContext) {
    const { revision: { value } } = await readRevisionForRequester(ref, context);
    return value.connectionRef;
}

export async function resolveSavedDatabaseQueryStatementForRequester(input: DatabaseStatementReadSavedQueryInputV1, context: AccountDataContext) {
    const { range } = input;
    if (range && (range.from >= range.to || !Number.isFinite(new Date(range.to).getTime()))) {
        throw new PluginError({ code: 'range_out_of_bounds' });
    }
    const { revision: { value, status } } = await readRevisionForRequester(input.savedQuery, context);
    return { ...bindSavedDatabaseQueryParametersV1(input, value), status };
}

const queryAction = {
    hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
    execution: { target: 'daemon' },
    scopes: ['global'],
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
} as const;

export function readSavedDatabaseQueryAccessRefusal(error: unknown) {
    if (!isPluginError(error)) return undefined;
    switch (error.code) {
        case 'collection_unavailable':
        case 'database_saved_query_revision_unavailable':
        case 'database_target_unavailable':
        case 'database_shared_login_password_missing':
        case 'saved_secret_forbidden':
        case 'saved_secret_unavailable':
            return { kind: 'view-only', refusal: error.code } as const;
        default:
            return undefined;
    }
}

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

const chartRevisionReadInput = defineProtocolObject({ preferLatestVerifiedFor: SavedDatabaseQueryRefV1Schema }, closed);
const editRevisionReadInput = defineProtocolObject({ preferLatestForEditing: SavedDatabaseQueryRefV1Schema }, closed);
const chartParameterComparisonInput = defineProtocolObject({
    chartParametersFrom: SavedDatabaseQueryRefV1Schema,
    chartParametersTo: SavedDatabaseQueryRefV1Schema,
}, closed);
const readQueryInput = defineProtocolUnion([
    SavedDatabaseQueryRefV1Schema, chartRevisionReadInput, editRevisionReadInput, chartParameterComparisonInput,
]);
type ReadQueryInput = ReturnType<typeof readQueryInput.parse>;

function isChartRevisionRead(input: ReadQueryInput): input is ReturnType<typeof chartRevisionReadInput.parse> {
    return 'preferLatestVerifiedFor' in input;
}

function isEditRevisionRead(input: ReadQueryInput): input is ReturnType<typeof editRevisionReadInput.parse> {
    return 'preferLatestForEditing' in input;
}

function isChartParameterComparison(input: ReadQueryInput): input is ReturnType<typeof chartParameterComparisonInput.parse> {
    return 'chartParametersFrom' in input;
}

function queryRevisionRange(queryId: string) {
    // All revision row IDs use `queryId:revision`. The next character after ":" ends the index range.
    return { index: rowIndex, order: 'asc', range: { lower: `${queryId}:`, upper: `${queryId};` } } as const;
}

async function latestQueryRevision(
    { collection, accountId, row, revision }: Awaited<ReturnType<typeof readRevisionForRequester>>,
    signal: AbortSignal,
    status?: 'verified',
    ownedRows?: Map<string, QueryRow>,
): Promise<{ row: QueryRow; revision: AssembledRevision }> {
    const { ownerAccountId, queryId } = revision.value;
    const shared = ownerAccountId !== accountId;
    let selected = { row, revision };
    let cursor: string | undefined;
    do {
        const query = { ...queryRevisionRange(queryId), cursor };
        const options = { signal };
        const page = shared
            ? await collection.sharing.sharedWithMe({ query }, options)
            : await collection.query(query, options);
        for (const row of page.rows) {
            ownedRows?.set(row.rowId, row);
            if (row.value.body.queryId !== queryId || row.value.body.revision <= selected.revision.value.revision) continue;
            const candidate = 'ownerAccountId' in row
                ? assembleRevision(row, row.ownerAccountId, sharedQueryAccess(row))
                : assembleRevision(row, accountId, 'owner');
            if (candidate?.value.ownerAccountId === ownerAccountId && (status === undefined || candidate.status === status)) {
                selected = { row, revision: candidate };
            }
        }
        cursor = page.nextCursor;
    } while (cursor);
    return selected;
}

async function projectChartRevision(
    previous: SavedDatabaseQueryV1,
    revision: AssembledRevision,
    context: AccountDataContext,
): Promise<SavedDatabaseQueryReadResultV1> {
    const result = projectSavedDatabaseQuery(revision);
    const current = revision.value;
    if (previous.parameters.length === 0 || current.parameters.length === 0) return result;
    const connectionContext = connectionActionContext(context);
    const sameConnection = previous.connectionRef.ownerAccountId === current.connectionRef.ownerAccountId
        && previous.connectionRef.connectionId === current.connectionRef.connectionId;
    const currentConnection = admitConnection({ kind: 'connection', ...current.connectionRef }, 'read', connectionContext);
    const [fromConnection, toConnection] = await Promise.all([
        // A connection that is gone, or no longer shared, leaves the new query's defaults; a read that failed changes nothing.
        sameConnection ? currentConnection : findAdmittedConnection({ kind: 'connection', ...previous.connectionRef }, 'read', connectionContext)
            .catch((error: unknown) => {
                if (isPluginError(error) && error.code === 'collection_unavailable') return undefined;
                throw error;
            }),
        currentConnection,
    ]);
    context.signal.throwIfAborted();
    const fromEngine = fromConnection?.value?.engine;
    const toEngine = toConnection.value?.engine;
    if (!toEngine) return result;
    const previousKeys = fromEngine ? savedQueryParameterKeys(previous.sql, fromEngine, previous.parameters.length) : [];
    const previousPositions = new Map(previousKeys.flatMap((key, index) => key === undefined ? [] : [[key, index] as const]));
    const chartParameterSources = savedQueryParameterKeys(current.sql, toEngine, current.parameters.length)
        .map(key => key === undefined ? null : previousPositions.get(key) ?? null);
    return { ...result, chartParameterSources };
}

export const readSavedDatabaseQueryAction = {
    ...queryAction,
    title: { key: 'plugins.database.actions.queries.read', fallback: 'Read saved database query' },
    description: 'Read one revision of a saved query that you can access.',
    dangerLevel: 'safe',
    readOnly: true,
    returnsContent: 'none',
    inputSchema: readQueryInput,
    resultSchema: SavedDatabaseQueryReadResultV1Schema,
    async run(input: JsonValue, context: AccountDataContext): Promise<SavedDatabaseQueryReadResultV1> {
        const read = input as ReadQueryInput;
        if (isChartRevisionRead(read)) {
            const admitted = await readRevisionForRequester(read.preferLatestVerifiedFor, context);
            const { revision } = await latestQueryRevision(admitted, context.signal, 'verified');
            return admitted.revision.value.revision === revision.value.revision
                ? projectSavedDatabaseQuery(revision)
                : projectChartRevision(admitted.revision.value, revision, context);
        }
        if (isChartParameterComparison(read)) {
            const [previous, current] = await Promise.all([
                readRevisionForRequester(read.chartParametersFrom, context),
                readRevisionForRequester(read.chartParametersTo, context),
            ]);
            return projectChartRevision(previous.revision.value, current.revision, context);
        }
        if (isEditRevisionRead(read)) {
            const { collection, accountId } = queryAccount(context);
            const admitted = await ownedRevision(collection, accountId, read.preferLatestForEditing, context.signal);
            const { revision } = await latestQueryRevision({ collection, accountId, ...admitted }, context.signal);
            return projectSavedDatabaseQuery(revision, { includeSql: true });
        }
        const { collection, accountId, row, revision } = await readRevisionForRequester(read, context);
        const visibility = accountId === read.ownerAccountId
            ? await readOwnedQueryVisibility(collection, row.rowId, context.signal)
            : 'shared';
        return projectSavedDatabaseQuery(revision, { includeSql: true, visibility });
    },
    async observeRead(input: JsonValue, invalidate: PluginActionReadInvalidation, context: AccountDataContext) {
        const read = input as ReadQueryInput;
        // Editors and comparisons take snapshots. Only single exact revision readers subscribe.
        if (isChartRevisionRead(read) || isEditRevisionRead(read) || isChartParameterComparison(read)) return { dispose() {} };
        const { collection, row } = await readRevisionForRequester(read, context);
        return collection.watch({ kind: 'row', rowId: row.rowId }, () => invalidate());
    },
} satisfies PluginActionDefinition;

const queryAudience = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('team'), teamId: text }, closed),
    defineProtocolObject({ kind: defineProtocolLiteral('group'), teamId: text, groupId: text }, closed),
]);
const queryAudienceFields = [{ path: 'audience', title: { key: 'plugins.databaseWorkbench.text.audience', fallback: 'Audience' } }];

const saveQueryInput = defineProtocolObject({
    ...editableFields,
    previous: SavedDatabaseQueryRefV1Schema.optional(),
    audience: queryAudience.optional(),
}, closed);
const listQueriesInput = defineProtocolObject({
    teamId: text.optional(),
    cursor: text.optional(),
    connectionRef: DatabaseConnectionRefV1Schema.optional(),
}, closed);
const listQueriesResult = defineProtocolObject({
    queries: defineProtocolArray(SavedDatabaseQueryReadResultV1Schema),
    nextCursor: text.optional(),
    unavailable: defineProtocolLiteral(true).optional(),
}, closed);

const queryReadResultSchema = SavedDatabaseQueryReadResultV1Schema.jsonSchema;
const saveQueryResultSchema: NonNullable<PluginActionDefinition['resultSchema']> = {
    ...queryReadResultSchema,
    properties: { ...queryReadResultSchema.properties, shareApplied: { type: 'boolean' as const } },
};
export type SaveSavedDatabaseQueryResult = SavedDatabaseQueryReadResultV1 & { shareApplied?: boolean };

export const saveSavedDatabaseQueryAction = {
    ...queryAction,
    title: { key: 'plugins.database.actions.queries.save', fallback: 'Save a draft query revision' }, changesAccount: true,
    dangerLevel: 'writesRemote',
    confirmation: { title: { key: 'plugins.databaseWorkbench.text.saveThisQueryRevisionQuestion', fallback: 'Save this query revision?' },
        variant: { when: { op: 'truthy' as const, path: 'audience' }, title: { key: 'plugins.databaseWorkbench.text.shareThisSavedQueryForViewingQuestion', fallback: 'Share this saved query for viewing?' }, inputFields: queryAudienceFields } },
    confirmationWhen: { presentUserUi: false },
    inputSchema: saveQueryInput,
    resultSchema: saveQueryResultSchema,
    secretInputPaths: ['sql', 'parameters.[].defaultValue.value'],
    async run(input: JsonValue, context: AccountDataContext): Promise<SaveSavedDatabaseQueryResult> {
        const { previous, audience, ...editable } = input as ReturnType<typeof saveQueryInput.parse>;
        // Approval is chosen per Action: an agent that may save a private draft has not been given sharing. It uses Share.
        if (audience && resolveDatabaseRequesterKindV1(context) !== 'person') {
            throw new PluginError({ code: 'database_saved_query_share_separately',
                message: 'Save the query without an audience, then share it with the Action "Share saved query for viewing".' });
        }
        const { collection, accountId: ownerAccountId } = queryAccount(context);
        const earlier = previous ? await ownedRevision(collection, ownerAccountId, previous, context.signal) : undefined;
        const definition = { ...editable, parameters: [...editable.parameters] };
        const contentDigest = computeSavedDatabaseQueryContentDigestV1(definition);
        let saved: AssembledRevision;
        let savedRow: Pick<QueryRow, 'rowId' | 'revision'> | undefined;
        const ownedRows = new Map<string, QueryRow>();
        const latest = earlier && earlier.revision.contentDigest !== contentDigest ? await latestQueryRevision(
            { collection, accountId: ownerAccountId, ...earlier }, context.signal, undefined, ownedRows,
        ) : undefined;
        if (earlier && earlier.revision.contentDigest === contentDigest) {
            const renamed = { ...earlier.revision.value, label: definition.label };
            savedRow = renamed.label === earlier.revision.value.label ? earlier.row
                : await collection.put({ ...earlier.row.value, body: renamed }, {
                    expectedRevision: earlier.row.revision, signal: context.signal,
                });
            saved = { ...earlier.revision, value: renamed };
        } else if (latest?.revision.contentDigest === contentDigest && latest.revision.value.label === definition.label) {
            // An older tab saves what the latest revision already holds.
            savedRow = latest.row;
            saved = latest.revision;
        } else {
            // An App has no Node crypto; this save, at this moment, is what makes the id its own.
            const queryId = latest?.revision.value.queryId
                ?? computeSha256HexDigest(createCanonicalJsonSigningInput({ ownerAccountId, invokedAtMs: context.invokedAtMs, ...definition }));
            const revision = (latest?.revision.value.revision ?? 0) + 1;
            const rowId = `${queryId}:${revision}`;
            const value: AssembledRevision['value'] = { ...definition, rowId, ownerAccountId, queryId, revision, visibility: 'private' };
            const row = { rowId, ...projectSavedDatabaseQueryConnection(value), body: value, events: [] };
            saved = { value, contentDigest, status: 'draft', access: 'owner' };
            if (latest) {
                const replaced: QueryRow[] = [];
                if (latest.revision.contentDigest !== contentDigest) {
                    // Schedules can still pin the executable under any of its earlier labels.
                    replaced.push(latest.row);
                    for (let revision = latest.revision.value.revision - 1; revision > 0; revision--) {
                        const predecessor = ownedRows.get(`${queryId}:${revision}`);
                        if (!predecessor || computeSavedDatabaseQueryContentDigestV1(predecessor.value.body) !== latest.revision.contentDigest) break;
                        if (!predecessor.value[SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]) replaced.push(predecessor);
                    }
                }
                const operations: PluginCollectionMutation<QueryRow['value']>[] = replaced.map(previousRow => ({
                    kind: 'put', expectedRevision: previousRow.revision,
                    value: { ...previousRow.value, [SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1]: true },
                }));
                operations.push({ kind: 'put', expectedRevision: 'absent', value: row });
                const result = await collection.batch(operations, { signal: context.signal });
                if (result.status === 'conflict') {
                    throw new PluginError({ code: 'plugin_collection_conflict', details: result });
                }
                savedRow = result.results.find(entry => entry.rowId === rowId && !entry.deleted);
            } else {
                savedRow = await collection.put(row, { expectedRevision: 'absent', signal: context.signal });
            }
        }
        let shareApplied = false;
        if (audience && savedRow) {
            try {
                await grantQueryView(collection, savedRow, audience, context.signal);
                shareApplied = true;
            } catch {
                // The revision is saved either way. The Share Action can report why a new try fails.
            }
        }
        const visibility = await readOwnedQueryVisibility(collection, saved.value.rowId, context.signal);
        return { ...projectSavedDatabaseQuery(saved, { visibility }), ...(audience ? { shareApplied } : {}) };
    },
} satisfies PluginActionDefinition;

export function createVerifySavedDatabaseQueryAction(
    admitEditor: (ref: SavedDatabaseQueryV1['connectionRef'], context: AccountDataContext) => Promise<void>,
) {
    return {
        ...queryAction,
        title: { key: 'plugins.database.actions.queries.verify', fallback: 'Verify saved query revision' }, changesAccount: true,
        dangerLevel: 'writesRemote',
        confirmation: { title: { key: 'plugins.databaseWorkbench.text.verifyThisQueryRevisionQuestion', fallback: 'Verify this query revision?' } },
        confirmationWhen: { presentUserUi: false },
        inputSchema: SavedDatabaseQueryRefV1Schema,
        resultSchema: SavedDatabaseQueryReadResultV1Schema,
        async run(input: JsonValue, context: AccountDataContext): Promise<SavedDatabaseQueryReadResultV1> {
            const admitted = await editableRevisionForRequester(input as SavedDatabaseQueryRefV1, context);
            await admitEditor(admitted.revision.value.connectionRef, context);
            if (admitted.revision.status !== 'draft') return projectSavedDatabaseQuery(admitted.revision);
            return projectSavedDatabaseQuery(await appendEvent(admitted, 'verified', context));
        },
    } satisfies PluginActionDefinition;
}

export const deprecateSavedDatabaseQueryAction = {
    ...queryAction,
    title: { key: 'plugins.database.actions.queries.deprecate', fallback: 'Deprecate a query revision' }, changesAccount: true,
    dangerLevel: 'writesRemote',
    confirmation: { title: { key: 'plugins.databaseWorkbench.text.deprecateThisQueryRevisionQuestion', fallback: 'Deprecate this query revision?' } },
    confirmationWhen: { presentUserUi: false },
    inputSchema: SavedDatabaseQueryRefV1Schema,
    resultSchema: SavedDatabaseQueryReadResultV1Schema,
    async run(input: JsonValue, context: AccountDataContext): Promise<SavedDatabaseQueryReadResultV1> {
        const admitted = await editableRevisionForRequester(input as SavedDatabaseQueryRefV1, context);
        if (admitted.revision.status === 'deprecated') return projectSavedDatabaseQuery(admitted.revision);
        return projectSavedDatabaseQuery(await appendEvent(admitted, 'deprecated', context));
    },
} satisfies PluginActionDefinition;

export const deleteSavedDatabaseQueryAction = {
    ...queryAction,
    title: { key: 'plugins.database.actions.queries.delete', fallback: 'Delete saved query' }, changesAccount: true,
    description: 'Delete one of your saved queries with all its revisions. Team members it was shared with lose it, and what still uses it, such as a Data View, stops reading.',
    dangerLevel: 'destructive',
    confirmation: { title: { key: 'plugins.databaseWorkbench.text.deleteThisSavedQueryQuestion', fallback: 'Delete this saved query?' },
        body: { key: 'plugins.databaseWorkbench.text.deleteThisSavedQueryBody', fallback: 'All its revisions are deleted. People you shared it with lose it, and Data Views that use it stop working.' },
        // The open query is the one that goes; its row and account ids say nothing to the person.
        inputFields: [] },
    inputSchema: SavedDatabaseQueryRefV1Schema,
    resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, closed),
    async run(input: JsonValue, context: AccountDataContext) {
        const { collection, accountId } = queryAccount(context);
        const { signal } = context;
        const { row: opened, revision: { value: { queryId } } } = await ownedRevision(collection, accountId, input as SavedDatabaseQueryRefV1, signal);
        const revisions: QueryRow[] = [];
        let cursor: string | undefined;
        do {
            const page = await collection.query({ ...queryRevisionRange(queryId), cursor }, { signal });
            revisions.push(...page.rows.filter(row => row.value.body.queryId === queryId));
            cursor = page.nextCursor;
        } while (cursor);
        const { maxBatchRows } = await collection.limits({ signal });
        // The open revision goes with the last batch, so pressing Delete again still finds a query that changed meanwhile.
        const ordered = [...revisions.filter(row => row.rowId !== opened.rowId), ...revisions.filter(row => row.rowId === opened.rowId)];
        for (let start = 0; start < ordered.length; start += maxBatchRows) {
            const result = await collection.batch(ordered.slice(start, start + maxBatchRows)
                .map(row => ({ kind: 'delete', rowId: row.rowId, expectedRevision: row.revision })), { signal });
            if (result.status === 'conflict') throw new PluginError({ code: 'plugin_collection_conflict', details: result });
        }
        return { ok: true as const };
    },
} satisfies PluginActionDefinition;

const shareQueryInput = defineProtocolObject({
    query: SavedDatabaseQueryRefV1Schema,
    audience: queryAudience,
}, closed);

export const shareSavedDatabaseQueryAction = {
    ...queryAction, changesAccount: true,
    title: { key: 'plugins.database.actions.queries.share', fallback: 'Share saved query for viewing' }, dangerLevel: 'writesRemote',
    confirmation: { title: { key: 'plugins.databaseWorkbench.text.shareThisSavedQueryForViewingQuestion', fallback: 'Share this saved query for viewing?' }, inputFields: queryAudienceFields },
    confirmationWhen: { presentUserUi: false },
    inputSchema: shareQueryInput,
    resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, closed),
    async run(input: JsonValue, context: AccountDataContext) {
        const { query, audience } = input as ReturnType<typeof shareQueryInput.parse>;
        const { collection, accountId } = queryAccount(context);
        const { row } = await ownedRevision(collection, accountId, query, context.signal);
        await grantQueryView(collection, row, audience, context.signal);
        return { ok: true as const };
    },
} satisfies PluginActionDefinition;

const stopSharingQueryWithTeam = { key: 'plugins.database.query.unshareAll', fallback: 'Stop sharing with all Teams' };

export const unshareSavedDatabaseQueryAction = {
    ...queryAction, changesAccount: true,
    title: stopSharingQueryWithTeam,
    description: 'Stop sharing every revision of a saved query you own with all Teams and groups.',
    dangerLevel: 'writesRemote',
    confirmation: { title: stopSharingQueryWithTeam, inputFields: [] },
    confirmationWhen: { presentUserUi: false },
    inputSchema: SavedDatabaseQueryRefV1Schema,
    resultSchema: defineProtocolObject({
        ok: defineProtocolLiteral(true),
        changed: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
    }, closed),
    async run(input: JsonValue, context: AccountDataContext) {
        const { collection, accountId } = queryAccount(context);
        const { signal } = context;
        const { revision: { value: { queryId } } } = await ownedRevision(collection, accountId, input as SavedDatabaseQueryRefV1, signal);
        let changed = false;
        let cursor: string | undefined;
        do {
            const page = await collection.query({ ...queryRevisionRange(queryId), cursor }, { signal });
            const rowIds = page.rows.filter(row => row.value.body.queryId === queryId).map(row => row.rowId);
            if (rowIds.length) {
                const revoked = await collection.sharing.revokeTeamGrants(rowIds, { signal });
                changed ||= revoked.changed;
            }
            cursor = page.nextCursor;
        } while (cursor);
        return { ok: true as const, changed };
    },
} satisfies PluginActionDefinition;

export const listSavedDatabaseQueriesAction = {
    ...queryAction,
    title: { key: 'plugins.database.actions.queries.list', fallback: 'List saved database queries' },
    dangerLevel: 'safe',
    readOnly: true,
    returnsContent: 'none',
    inputSchema: listQueriesInput,
    resultSchema: listQueriesResult,
    async run(input: JsonValue, context: AccountDataContext): Promise<ReturnType<typeof listQueriesResult.parse>> {
        return listSavedDatabaseQueryPage(input as ReturnType<typeof listQueriesInput.parse>, context);
    },
} satisfies PluginActionDefinition;


export async function listSavedDatabaseQueryPage(input: ReturnType<typeof listQueriesInput.parse>, context: AccountDataContext) {
    const { teamId, cursor, connectionRef } = input;
    const { collection, accountId } = queryAccount(context);
    // The Team index must exist on each owner’s retained writer.
    const query = connectionRef && !teamId
        ? { index: connectionIndex, prefix: [connectionRef.ownerAccountId, connectionRef.connectionId], order: 'desc', cursor } as const
        : { index: rowIndex, order: 'desc', cursor } as const;
    const options = { signal: context.signal };
    const page = teamId
        ? await collection.sharing.sharedWithMe({ sharedWithTeamId: teamId, query }, options)
        : await collection.query(query, options);
    const reportUnavailable = ({ ownerAccountId, rowId }: { ownerAccountId: string; rowId: string }) =>
        context.services.logger?.diagnostic({
            severity: 'warning', code: 'database_saved_query_revision_unavailable', details: { ownerAccountId, rowId },
        });
    const unavailable = 'identities' in page ? page.identities ?? [] : [];
    unavailable.forEach(reportUnavailable);
    const queries = page.rows.flatMap(row => {
        if (connectionRef) {
            const savedAgainst = row.value.body.connectionRef;
            if (savedAgainst.ownerAccountId !== connectionRef.ownerAccountId
                || savedAgainst.connectionId !== connectionRef.connectionId) return [];
        }
        const shared = 'ownerAccountId' in row;
        const ownerAccountId = shared ? row.ownerAccountId : accountId;
        const revision = assembleRevision(row, ownerAccountId, shared ? sharedQueryAccess(row) : 'owner');
        if (!revision) {
            reportUnavailable({ ownerAccountId, rowId: row.rowId });
            return [];
        }
        return [projectSavedDatabaseQuery(revision, { visibility: shared ? 'shared' : undefined })];
    });
    return {
        queries,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        ...(unavailable.length > 0 ? { unavailable: true as const } : {}),
    };
}
