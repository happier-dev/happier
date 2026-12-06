import { createHash, randomUUID } from 'node:crypto';
import {
    SavedDatabaseQueryReadResultV1Schema, SavedDatabaseQueryRefV1Schema,
    type SavedDatabaseQueryReadResultV1, type SavedDatabaseQueryRefV1, type SavedDatabaseQueryStatementOperandV1,
    type SavedDatabaseQueryTrustStatusV1, type SavedDatabaseQueryV1,
} from '@happier-dev/database-protocol/v1';
import { createCanonicalJsonSigningInput, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { defineAccountCollection, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import {
    DatabaseConnectionRefV1Schema, DatabaseValueV1Schema, SavedDatabaseQueryRevisionContentV1Schema, type DatabaseStatementV1,
} from '@happier-dev/plugin-sdk/database';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';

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
const kindIndex = 'by-row';

export const savedDatabaseQueries = defineAccountCollection({
    id: 'saved-database-queries',
    schemaVersion: 1,
    schema: defineProtocolObject({
        rowId: text,
        body: SavedDatabaseQueryRevisionContentV1Schema,
        events: defineProtocolArray(queryEventSchema),
    }, closed),
    rowIdField: 'rowId',
    identityFields: ['rowId'],
    serverReadable: ['rowId'],
    indexes: [{ id: kindIndex, fields: [{ field: 'rowId', direction: 'asc' }] }],
});

type QueryCollection = PluginAccountCollectionForDefinition<typeof savedDatabaseQueries>;
type QueryRow = NonNullable<Awaited<ReturnType<QueryCollection['get']>>>;
type AssembledRevision = Readonly<{ value: SavedDatabaseQueryV1; contentDigest: string }>;

// Hosted consent and certification events bind these exact executable fields.
function executableDigest({ connectionRef, sql, parameters }: SavedDatabaseQueryV1): string {
    return createHash('sha256').update(createCanonicalJsonSigningInput({ connectionRef, sql, parameters })).digest('hex');
}

function queryAccount(context: PluginInvocationContext) {
    const owner = context.requesterAccount;
    if (!owner) throw new PluginError({ code: 'database_saved_queries_unavailable' });
    const collection = requireAccountStorage(context, {
        code: 'database_saved_queries_unavailable',
        message: 'Saved database queries are unavailable.',
    }).collection(savedDatabaseQueries);
    return { collection, accountId: owner.accountId };
}

function savedDatabaseQueryStatus(value: SavedDatabaseQueryV1): SavedDatabaseQueryReadResultV1['status'] {
    if (value.deprecatedAtMs !== undefined) return 'deprecated';
    return value.certification?.revision === value.revision ? 'verified' : 'draft';
}

function projectSavedDatabaseQuery({ value, contentDigest }: AssembledRevision, includeSql = false): SavedDatabaseQueryReadResultV1 {
    const { certification, deprecatedAtMs, sql, ...definition } = value;
    return { ...definition, contentDigest, status: savedDatabaseQueryStatus(value), ...(includeSql ? { sql } : {}) };
}

function assembleRevision(row: QueryRow, attestedOwnerAccountId: string, requested?: SavedDatabaseQueryRefV1): AssembledRevision {
    const body = row.value.body;
    if (body.ownerAccountId !== attestedOwnerAccountId || body.rowId !== row.rowId
        || (requested && (requested.ownerAccountId !== attestedOwnerAccountId
            || requested.rowId !== row.rowId || requested.revision !== body.revision))) {
        throw new PluginError({ code: 'database_saved_query_revision_unavailable' });
    }
    const value = { ...body, ownerAccountId: attestedOwnerAccountId, rowId: row.rowId };
    const contentDigest = executableDigest(value);
    for (let index = row.value.events.length - 1; index >= 0; index--) {
        const event = row.value.events[index]!;
        if (event.contentDigest !== contentDigest || event.byAccountId !== attestedOwnerAccountId) continue;
        return { value: applyQueryEvent(value, event, attestedOwnerAccountId), contentDigest };
    }
    return { value, contentDigest };
}

async function ownedRevision(collection: Pick<QueryCollection, 'get'>, accountId: string, ref: SavedDatabaseQueryRefV1, signal: AbortSignal) {
    if (ref.ownerAccountId !== accountId) throw new PluginError({ code: 'database_saved_query_revision_unavailable' });
    const row = await collection.get(ref.rowId, { signal });
    if (!row) throw new PluginError({ code: 'database_saved_query_revision_unavailable' });
    return { row, revision: assembleRevision(row, accountId, ref) };
}

async function readRevisionForRequester(ref: SavedDatabaseQueryRefV1, context: PluginInvocationContext) {
    const { collection, accountId } = queryAccount(context);
    if (accountId === ref.ownerAccountId) return (await ownedRevision(collection, accountId, ref, context.signal)).revision;
    const row = await collection.sharing.get({ ownerAccountId: ref.ownerAccountId, rowId: ref.rowId }, { signal: context.signal });
    const revision = assembleRevision(row, row.ownerAccountId, ref);
    return { ...revision, value: { ...revision.value, visibility: 'shared' as const } };
}

function applyQueryEvent(value: QueryRow['value']['body'], event: QueryEvent, ownerAccountId: string): SavedDatabaseQueryV1 {
    if (event.kind === 'deprecated') return { ...value, ownerAccountId, deprecatedAtMs: event.at };
    return { ...value, ownerAccountId, certification: { revision: value.revision, certifierAccountId: ownerAccountId, certifiedAtMs: event.at } };
}

async function appendEvent(collection: QueryCollection, row: QueryRow, contentDigest: string, accountId: string, kind: QueryEvent['kind'],
    context: PluginInvocationContext): Promise<AssembledRevision> {
    const event = { kind, contentDigest, byAccountId: accountId, at: context.invokedAtMs };
    await collection.put({ ...row.value, events: [...row.value.events, event] }, { expectedRevision: row.revision, signal: context.signal });
    return { value: applyQueryEvent(row.value.body, event, accountId), contentDigest };
}

function bindSavedDatabaseQueryParameters(input: SavedDatabaseQueryStatementOperandV1, value: SavedDatabaseQueryV1): Readonly<{
    connectionRef: SavedDatabaseQueryV1['connectionRef']; statement: DatabaseStatementV1; status: SavedDatabaseQueryTrustStatusV1;
}> {
    if (input.parameters.length > value.parameters.length) {
        throw new PluginError({ code: 'database_saved_query_parameters_unexpected' });
    }
    const parameters = value.parameters.map((definition, index) => {
        const parameter = input.parameters[index] ?? definition.defaultValue;
        if (parameter === undefined) throw new PluginError({ code: 'database_saved_query_parameter_missing' });
        return parameter;
    });
    return { connectionRef: value.connectionRef, statement: { sql: value.sql, parameters }, status: savedDatabaseQueryStatus(value) };
}

export async function resolveSavedDatabaseQueryStatementForRequester(input: SavedDatabaseQueryStatementOperandV1, context: PluginInvocationContext) {
    return bindSavedDatabaseQueryParameters(input, (await readRevisionForRequester(input.savedQuery, context)).value);
}

const queryAction = {
    hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
    execution: { target: 'daemon' },
    scopes: ['global'],
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
} as const;

export const readSavedDatabaseQueryAction = {
    ...queryAction,
    title: 'Read saved database query',
    description: 'Read one revision of a saved query that you can access.',
    dangerLevel: 'safe',
    readOnly: true,
    inputSchema: SavedDatabaseQueryRefV1Schema,
    resultSchema: SavedDatabaseQueryReadResultV1Schema,
    async run(input: JsonValue, context: PluginInvocationContext): Promise<SavedDatabaseQueryReadResultV1> {
        return projectSavedDatabaseQuery(
            await readRevisionForRequester(input as SavedDatabaseQueryRefV1, context), true,
        );
    },
} satisfies PluginActionDefinition;

const saveQueryInput = defineProtocolObject({
    ...editableFields,
    previous: SavedDatabaseQueryRefV1Schema.optional(),
}, closed);
const listQueriesInput = defineProtocolObject({ teamId: text.optional(), cursor: text.optional() }, closed);
const listQueriesResult = defineProtocolObject({
    queries: defineProtocolArray(SavedDatabaseQueryReadResultV1Schema),
    nextCursor: text.optional(),
}, closed);

export const saveSavedDatabaseQueryAction = {
    ...queryAction,
    title: 'Save a draft query revision',
    dangerLevel: 'writesRemote',
    confirmation: { title: 'Save this query revision?' },
    inputSchema: saveQueryInput,
    resultSchema: SavedDatabaseQueryReadResultV1Schema,
    secretInputPaths: ['sql', 'parameters.[].defaultValue.value'],
    async run(input: JsonValue, context: PluginInvocationContext): Promise<SavedDatabaseQueryReadResultV1> {
        const { previous, ...editable } = input as ReturnType<typeof saveQueryInput.parse>;
        const { collection, accountId: ownerAccountId } = queryAccount(context);
        const earlier = previous ? (await ownedRevision(collection, ownerAccountId, previous, context.signal)).revision.value : undefined;
        const queryId = earlier?.queryId ?? randomUUID();
        const revision = (earlier?.revision ?? 0) + 1;
        const rowId = `${queryId}:${revision}`;
        const value: SavedDatabaseQueryV1 = { ...editable, parameters: [...editable.parameters], rowId, ownerAccountId, queryId, revision, visibility: 'private' };
        await collection.put({ rowId, body: value, events: [] }, { expectedRevision: 'absent', signal: context.signal });
        return projectSavedDatabaseQuery({ value, contentDigest: executableDigest(value) });
    },
} satisfies PluginActionDefinition;

export function createVerifySavedDatabaseQueryAction(
    admitEditor: (ref: SavedDatabaseQueryV1['connectionRef'], context: PluginInvocationContext) => Promise<void>,
) {
    return {
        ...queryAction,
        title: 'Verify saved query revision',
        dangerLevel: 'writesRemote',
        confirmation: { title: 'Verify this query revision?' },
        inputSchema: SavedDatabaseQueryRefV1Schema,
        resultSchema: SavedDatabaseQueryReadResultV1Schema,
        async run(input: JsonValue, context: PluginInvocationContext): Promise<SavedDatabaseQueryReadResultV1> {
            const { collection, accountId } = queryAccount(context);
            const ref = input as SavedDatabaseQueryRefV1;
            const { row, revision } = await ownedRevision(collection, accountId, ref, context.signal);
            await admitEditor(revision.value.connectionRef, context);
            if (revision.value.certification || revision.value.deprecatedAtMs !== undefined) return projectSavedDatabaseQuery(revision);
            return projectSavedDatabaseQuery(await appendEvent(collection, row, revision.contentDigest, accountId, 'verified', context));
        },
    } satisfies PluginActionDefinition;
}

export const deprecateSavedDatabaseQueryAction = {
    ...queryAction,
    title: 'Deprecate a query revision',
    dangerLevel: 'writesRemote',
    confirmation: { title: 'Deprecate this query revision?' },
    inputSchema: SavedDatabaseQueryRefV1Schema,
    resultSchema: SavedDatabaseQueryReadResultV1Schema,
    async run(input: JsonValue, context: PluginInvocationContext): Promise<SavedDatabaseQueryReadResultV1> {
        const { collection, accountId } = queryAccount(context);
        const ref = input as SavedDatabaseQueryRefV1;
        const { row, revision } = await ownedRevision(collection, accountId, ref, context.signal);
        if (revision.value.deprecatedAtMs !== undefined) return projectSavedDatabaseQuery(revision);
        return projectSavedDatabaseQuery(await appendEvent(collection, row, revision.contentDigest, accountId, 'deprecated', context));
    },
} satisfies PluginActionDefinition;

const shareQueryInput = defineProtocolObject({
    query: SavedDatabaseQueryRefV1Schema,
    audience: defineProtocolUnion([
        defineProtocolObject({ kind: defineProtocolLiteral('team'), teamId: text }, closed),
        defineProtocolObject({ kind: defineProtocolLiteral('group'), teamId: text, groupId: text }, closed),
    ]),
}, closed);

export const shareSavedDatabaseQueryAction = {
    ...queryAction,
    title: 'Share saved query for viewing', dangerLevel: 'writesRemote',
    surfaces: ['ui', 'cli', 'plugin'],
    personOnly: true,
    confirmation: { title: 'Share this saved query for viewing?', inputFields: [{ path: 'audience', title: 'Audience' }] },
    inputSchema: shareQueryInput,
    resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, closed),
    async run(input: JsonValue, context: PluginInvocationContext) {
        const { query, audience } = input as ReturnType<typeof shareQueryInput.parse>;
        const { collection, accountId } = queryAccount(context);
        const { row } = await ownedRevision(collection, accountId, query, context.signal);
        await collection.sharing.setGrant(row.rowId, {
            principal: audience, accessLevel: 'view', expectedRevision: row.revision,
        }, { signal: context.signal });
        return { ok: true as const };
    },
} satisfies PluginActionDefinition;

export const listSavedDatabaseQueriesAction = {
    ...queryAction,
    title: 'List saved database queries',
    dangerLevel: 'safe',
    readOnly: true,
    inputSchema: listQueriesInput,
    resultSchema: listQueriesResult,
    async run(input: JsonValue, context: PluginInvocationContext): Promise<ReturnType<typeof listQueriesResult.parse>> {
        return listSavedDatabaseQueryPage(input as ReturnType<typeof listQueriesInput.parse>, context);
    },
} satisfies PluginActionDefinition;


export async function listSavedDatabaseQueryPage(input: ReturnType<typeof listQueriesInput.parse>, context: PluginInvocationContext) {
    const { teamId, cursor } = input;
    const { collection, accountId } = queryAccount(context);
    const query = { index: kindIndex, order: 'desc', cursor } as const;
    const options = { signal: context.signal };
    const page = teamId
        ? await collection.sharing.sharedWithMe({ sharedWithTeamId: teamId, query }, options)
        : await collection.query(query, options);
    const queries = page.rows.map(row => {
        const shared = 'ownerAccountId' in row;
        const revision = assembleRevision(row, shared ? row.ownerAccountId : accountId);
        return projectSavedDatabaseQuery(shared ? { ...revision, value: { ...revision.value, visibility: 'shared' } } : revision);
    });
    return { queries, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
}
