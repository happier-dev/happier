import { randomUUID } from 'node:crypto';
import {
    computeSavedDatabaseQueryContentDigestV1, SavedDatabaseQueryReadResultV1Schema, SavedDatabaseQueryRefV1Schema,
    type DatabaseStatementReadSavedQueryInputV1, type SavedDatabaseQueryReadResultV1, type SavedDatabaseQueryRefV1,
    type SavedDatabaseQueryTrustStatusV1, type SavedDatabaseQueryV1,
} from '@happier-dev/database-protocol/v1';
import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition, PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import { defineAccountCollection, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import {
    DatabaseConnectionRefV1Schema, DatabaseValueV1Schema, SavedDatabaseQueryRevisionContentV1Schema, type DatabaseStatementV1, type DatabaseValueV1,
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
type QueryAccess = SavedDatabaseQueryReadResultV1['access'];
type SharedQueryRow = Awaited<ReturnType<QueryCollection['sharing']['get']>>;
type AssembledRevision = Readonly<{
    value: QueryRow['value']['body'];
    contentDigest: string;
    status: SavedDatabaseQueryTrustStatusV1;
    access: QueryAccess;
}>;

function queryAccount(context: PluginInvocationContext) {
    const owner = context.requesterAccount;
    if (!owner) throw new PluginError({ code: 'database_saved_queries_unavailable' });
    const collection = requireAccountStorage(context, {
        code: 'database_saved_queries_unavailable',
        message: 'Saved database queries are unavailable.',
    }).collection(savedDatabaseQueries);
    return { collection, accountId: owner.accountId };
}

function projectSavedDatabaseQuery({ value, contentDigest, status, access }: AssembledRevision, includeSql = false): SavedDatabaseQueryReadResultV1 {
    const { sql, ...definition } = value;
    // The projected owner identifies the Home-attested record. No event field attests who wrote it.
    return { ...definition, contentDigest, status, access, ...(includeSql ? { sql } : {}) };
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
            return { value, contentDigest, status: event.kind, access };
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

async function readRevisionForRequester(ref: SavedDatabaseQueryRefV1, context: PluginInvocationContext) {
    const { collection, accountId } = queryAccount(context);
    if (accountId === ref.ownerAccountId) {
        return { collection, accountId, ...await ownedRevision(collection, accountId, ref, context.signal) };
    }
    const row = await collection.sharing.get({ ownerAccountId: ref.ownerAccountId, rowId: ref.rowId }, { signal: context.signal });
    const revision = requireRevision(row, row.ownerAccountId, sharedQueryAccess(row), ref);
    return { collection, accountId, row, revision: { ...revision, value: { ...revision.value, visibility: 'shared' as const } } };
}

async function editableRevisionForRequester(ref: SavedDatabaseQueryRefV1, context: PluginInvocationContext) {
    const admitted = await readRevisionForRequester(ref, context);
    if (admitted.revision.access === 'view') throw new PluginError({ code: 'collection_unavailable' });
    return admitted;
}

async function appendEvent(
    { collection, row, revision, accountId }: Awaited<ReturnType<typeof editableRevisionForRequester>>,
    kind: QueryEvent['kind'], context: PluginInvocationContext,
): Promise<AssembledRevision> {
    const event = { kind, contentDigest: revision.contentDigest, byAccountId: accountId, at: context.invokedAtMs };
    const value = { ...row.value, events: [...row.value.events, event] };
    const options = { signal: context.signal };
    if (revision.access === 'owner') {
        await collection.put(value, { ...options, expectedRevision: row.revision });
    } else {
        await collection.sharing.put({ ownerAccountId: revision.value.ownerAccountId, value, expectedRevision: row.revision }, options);
    }
    return { ...revision, status: kind };
}

function rangeParameter(defaultValue: DatabaseValueV1 | undefined, instant: number): DatabaseValueV1 | undefined {
    if (defaultValue?.type === 'integer') return { type: 'integer', value: String(instant) };
    if (defaultValue?.type === 'temporal') {
        return { type: 'temporal', nativeType: defaultValue.nativeType, value: new Date(instant).toISOString() };
    }
    return undefined;
}

function bindSavedDatabaseQueryParameters(input: DatabaseStatementReadSavedQueryInputV1, value: AssembledRevision['value']): Readonly<{
    connectionRef: SavedDatabaseQueryV1['connectionRef']; statement: DatabaseStatementV1;
}> {
    const { range } = input;
    if (!range && input.parameters.length > value.parameters.length) {
        throw new PluginError({ code: 'database_saved_query_parameters_unexpected' });
    }
    let bindings: Map<number, DatabaseValueV1> | undefined;
    if (range) {
        bindings = new Map();
        for (const name of ['from', 'to'] as const) {
            const index = value.parameters.findIndex(parameter => parameter.name === name);
            const binding = rangeParameter(value.parameters[index]?.defaultValue, range[name]);
            if (binding === undefined || value.parameters.some((parameter, position) => position !== index && parameter.name === name)) {
                throw new PluginError({ code: 'range_parameters_not_declared' });
            }
            bindings.set(index, binding);
        }
    }
    const parameters = value.parameters.map((definition, index) => {
        const parameter = bindings?.get(index) ?? input.parameters[index] ?? definition.defaultValue;
        if (parameter === undefined) throw new PluginError({ code: 'database_saved_query_parameter_missing' });
        return parameter;
    });
    return { connectionRef: value.connectionRef, statement: { sql: value.sql, parameters } };
}

export async function resolveSavedDatabaseQueryStatementForRequester(input: DatabaseStatementReadSavedQueryInputV1, context: PluginInvocationContext) {
    const { range } = input;
    if (range && (range.from >= range.to || !Number.isFinite(new Date(range.to).getTime()))) {
        throw new PluginError({ code: 'range_out_of_bounds' });
    }
    const { revision: { value, status } } = await readRevisionForRequester(input.savedQuery, context);
    return { ...bindSavedDatabaseQueryParameters(input, value), status };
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
        const { revision } = await readRevisionForRequester(input as SavedDatabaseQueryRefV1, context);
        return projectSavedDatabaseQuery(revision, true);
    },
    async observeRead(input: JsonValue, invalidate: PluginActionReadInvalidation, context: PluginInvocationContext) {
        const { collection, row } = await readRevisionForRequester(input as SavedDatabaseQueryRefV1, context);
        return collection.watch({ kind: 'row', rowId: row.rowId }, () => invalidate());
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
    confirmationWhen: { presentUserUi: false },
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
        const value: AssembledRevision['value'] = { ...editable, parameters: [...editable.parameters], rowId, ownerAccountId, queryId, revision, visibility: 'private' };
        await collection.put({ rowId, body: value, events: [] }, { expectedRevision: 'absent', signal: context.signal });
        return projectSavedDatabaseQuery({ value, contentDigest: computeSavedDatabaseQueryContentDigestV1(value), status: 'draft', access: 'owner' });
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
            const admitted = await editableRevisionForRequester(input as SavedDatabaseQueryRefV1, context);
            await admitEditor(admitted.revision.value.connectionRef, context);
            if (admitted.revision.status !== 'draft') return projectSavedDatabaseQuery(admitted.revision);
            return projectSavedDatabaseQuery(await appendEvent(admitted, 'verified', context));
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
        const admitted = await editableRevisionForRequester(input as SavedDatabaseQueryRefV1, context);
        if (admitted.revision.status === 'deprecated') return projectSavedDatabaseQuery(admitted.revision);
        return projectSavedDatabaseQuery(await appendEvent(admitted, 'deprecated', context));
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
    const queries = page.rows.flatMap(row => {
        const shared = 'ownerAccountId' in row;
        const ownerAccountId = shared ? row.ownerAccountId : accountId;
        const revision = assembleRevision(row, ownerAccountId, shared ? sharedQueryAccess(row) : 'owner');
        if (!revision) {
            context.services.logger.diagnostic({
                severity: 'warning', code: 'database_saved_query_revision_unavailable',
                details: { ownerAccountId, rowId: row.rowId },
            });
            return [];
        }
        return [projectSavedDatabaseQuery(shared ? { ...revision, value: { ...revision.value, visibility: 'shared' } } : revision)];
    });
    return { queries, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
}
