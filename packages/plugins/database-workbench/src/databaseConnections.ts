import { createHash } from 'node:crypto';
import { createCanonicalJsonSigningInput, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { decideDatabaseAccessV1, resolveDatabaseRequesterKindV1, summarizeDatabaseAccessV1 } from '@happier-dev/databases';
import type { PluginDynamicResourceInvocationOptionsV1 } from '@happier-dev/plugin-sdk/resources';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { defineAccountCollection, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import {
    DatabaseAgentAccessV1Schema, DatabaseConnectionRefV1Schema, DatabaseEngineIdV1Schema, DatabaseTargetsConnectScopeV1Schema,
    type DatabaseAgentAccessV1, type DatabaseDescriptorV1, type DatabaseOperationClassV1, type DatabaseRequesterKindV1,
    type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseEngineCapabilities } from './capabilities.js';
import { openDatabaseConnection } from './connection.js';
import { isPluginError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';
import { DATABASE_CONNECTION_SHARED_SECRET_ID, DATABASE_CONNECTION_SHARED_SECRET_PURPOSE } from './actionIdsDatabaseConnections.js';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, parseSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;
const connectionReference = { ownerAccountId: text, connectionId: text } as const;

export { DatabaseConnectionRefV1Schema };
export const DatabaseConnectionV1Schema = defineProtocolObject({
    ...connectionReference,
    label: defineProtocolString(),
    engine: DatabaseEngineIdV1Schema,
    savedSecretRef: text,
    placement: defineProtocolUnion([
        defineProtocolLiteral('machine'), defineProtocolLiteral('homeWorker'), defineProtocolLiteral('cloud'),
    ]),
    projectKey: text.optional(),
    agentAccess: DatabaseAgentAccessV1Schema,
    // Keep the original Machine and worktree locator when moving existing associations.
    originScope: DatabaseTargetsConnectScopeV1Schema.optional(),
}, closed);
export type DatabaseConnectionRefV1 = ReturnType<typeof DatabaseConnectionRefV1Schema.parse>;
export type DatabaseConnectionV1 = ReturnType<typeof DatabaseConnectionV1Schema.parse>;

const projectOwnerIndex = 'by-project-owner';

export const databaseConnections = defineAccountCollection({
    id: 'database-connections',
    schemaVersion: 1,
    schema: DatabaseConnectionV1Schema,
    rowIdField: 'connectionId',
    identityFields: ['connectionId'],
    serverReadable: ['connectionId', 'projectKey', 'ownerAccountId'],
    indexes: [{ id: projectOwnerIndex, fields: [
        { field: 'projectKey', direction: 'asc' }, { field: 'ownerAccountId', direction: 'asc' },
    ] }],
});

export type ConnectionCollection = PluginAccountCollectionForDefinition<typeof databaseConnections>;
type ConnectionAudience = { kind: 'account'; ownerAccountId: string } | { kind: 'team'; teamId: string };

/** The Collection owner applies its Account or Team grant constraint in the same indexed page. */
export function listDatabaseConnectionPage(
    collection: Pick<ConnectionCollection, 'query' | 'sharing'>,
    input: Readonly<{ audience: ConnectionAudience; projectKey?: string; cursor?: string }>,
    signal: AbortSignal,
) {
    const { audience, projectKey, cursor } = input;
    const query = { index: projectOwnerIndex, prefix: projectKey === undefined ? [] : [projectKey], order: 'asc', cursor } as const;
    if (audience.kind === 'team') return collection.sharing.sharedWithMe({ sharedWithTeamId: audience.teamId, query }, { signal });
    return collection.query({ ...query, prefix: projectKey === undefined ? [] : [projectKey, audience.ownerAccountId] }, { signal });
}

type ConnectionOrigin = NonNullable<DatabaseConnectionV1['originScope']>;

export function databaseConnectionId(scope: ConnectionOrigin, savedSecretRef: string): string {
    return createHash('sha256').update(createCanonicalJsonSigningInput({ scope, savedSecretRef })).digest('hex');
}

export function requireDatabaseConnectionCollection(context: PluginInvocationContext): ConnectionCollection {
    return requireAccountStorage(context, { code: 'database_target_unavailable', message: 'Database connection storage is unavailable.' }).collection(databaseConnections);
}

export async function connectDatabasePrivately(input: Readonly<{
    scope: ConnectionOrigin; savedSecretRef: string; label: string; agentAccess?: DatabaseAgentAccessV1;
}>, context: PluginInvocationContext): Promise<DatabaseConnectionV1> {
    const { scope, savedSecretRef, label } = input;
    const ownerAccountId = context.requesterAccount?.accountId;
    const host = context.chosenMachine;
    if (scope.kind !== 'worktree' || !ownerAccountId || scope.accountId !== ownerAccountId) {
        throw new PluginError({
            code: 'database_target_unavailable',
            message: 'Happier couldn’t verify the Account for this checkout. Reopen it from its Account and try again.',
        });
    }
    const machine = scope.workspace.kind === 'managed' ? scope.workspace.controller : scope.workspace;
    if (!host || scope.installationId !== host.installationId || machine.machineId !== host.machineId) {
        throw new PluginError({
            code: 'database_target_unavailable',
            message: 'Happier couldn’t verify the Machine for this checkout. Choose the checkout’s Machine, or reconnect it, then try again.',
        });
    }
    const collection = requireDatabaseConnectionCollection(context);
    const { signal, services } = context;
    const connectionId = databaseConnectionId(scope, savedSecretRef);
    const stored = await collection.get(connectionId, { signal });
    const agentAccess = input.agentAccess ?? stored?.value.agentAccess ?? 'read';
    const fields = { connectionId, ownerAccountId, label, savedSecretRef, agentAccess,
        projectKey: scope.projectKey, originScope: scope, placement: 'machine' } as const;
    const connectionString = await services.secrets.readSavedSecret(savedSecretRef, { signal });
    const connection = await openDatabaseConnection({ connectionString, access: 'read', signal, databaseEngines: services.databaseEngines });
    try {
        const record = { ...fields, engine: connection.engine };
        await collection.put(record, { expectedRevision: stored?.revision ?? 'absent', signal });
        return record;
    } finally {
        try { await connection.close(); }
        catch (error) {
            services.logger.warn('Database connection cleanup failed', {
                code: isPluginError(error) ? error.code : readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'action_failed',
            });
        }
    }
}

async function ownedConnection(ref: DatabaseConnectionRefV1, context: PluginInvocationContext) {
    const collection = requireDatabaseConnectionCollection(context);
    const row = await collection.get(ref.connectionId, { signal: context.signal });
    if (!row || row.value.ownerAccountId !== ref.ownerAccountId) throw new PluginError({ code: 'database_target_unavailable' });
    return { collection, row };
}

export async function removeOwnedDatabaseConnection(ref: DatabaseConnectionRefV1, context: PluginInvocationContext): Promise<void> {
    const { collection, row } = await ownedConnection(ref, context);
    await collection.delete(ref.connectionId, { expectedRevision: row.revision, signal: context.signal });
}

const connectionTeamInput = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema,
    id: defineProtocolLiteral(DATABASE_CONNECTION_SHARED_SECRET_ID),
    purpose: defineProtocolLiteral(DATABASE_CONNECTION_SHARED_SECRET_PURPOSE),
    audience: defineProtocolObject({ teamGrants: defineProtocolArray(text, { minItems: 1, maxItems: 1 }) }, closed),
}, closed);
const connectionAdministration = {
    hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'plugin'],
} as const;

export const readConnectionSavedSecretAction = {
    ...connectionAdministration,
    title: 'Read the connection’s Saved Secret reference', dangerLevel: 'safe', readOnly: true, personOnly: true,
    inputSchema: DatabaseConnectionRefV1Schema,
    resultSchema: defineProtocolObject({ secretId: text.optional(), sharedSecretRef: text.optional() }, closed),
    async run(input: JsonValue, context: PluginInvocationContext): Promise<JsonValue> {
        const { row } = await ownedConnection(input as DatabaseConnectionRefV1, context);
        const ref = parseSavedSecretRefV1(row.value.savedSecretRef);
        return ref.kind === 'personal' ? { secretId: ref.personalId } : { sharedSecretRef: row.value.savedSecretRef };
    },
} satisfies PluginActionDefinition;

export const saveDatabaseConnectionForTeamAction = {
    ...connectionAdministration,
    title: 'Save connection for Team', dangerLevel: 'writesRemote',
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    confirmation: {
        title: 'Share the database login and its current privileges with the Team?',
        body: 'The Workbench access level governs what you can do in Workbench.',
        inputFields: [{ path: 'audience.teamGrants', title: 'Team' }],
    },
    inputSchema: connectionTeamInput,
    resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, closed),
    async run(raw: JsonValue, context: PluginInvocationContext) {
        const input = raw as ReturnType<typeof connectionTeamInput.parse>;
        const { collection, row } = await ownedConnection(input.target, context);
        const { signal, services: { secrets } } = context;
        const teamId = input.audience.teamGrants[0]!;
        const bytes = new TextEncoder().encode(await secrets.readSavedSecret(row.value.savedSecretRef, { signal }));
        try {
            const shared = await secrets.saveShared(input.id, { bytes, label: row.value.label, audience: { teamGrants: [teamId] } }, { signal });
            const updated = await collection.put({ ...row.value, savedSecretRef: shared.ref }, { expectedRevision: row.revision, signal });
            await collection.sharing.setGrant(row.rowId, { principal: { kind: 'team', teamId }, accessLevel: 'view', expectedRevision: updated.revision }, { signal });
            return { ok: true as const };
        } finally {
            bytes.fill(0);
        }
    },
} satisfies PluginActionDefinition;

export type ConnectionResolution = Pick<PluginDynamicResourceInvocationOptionsV1,
    'requesterAccount' | 'chosenMachine' | 'authority' | 'agentCaller' | 'databaseEngines' | 'signal'> & {
    accountStorage?: PluginAccountStorageScope;
};

export function connectionActionContext(context: PluginInvocationContext): ConnectionResolution {
    return { ...context, accountStorage: context.services.storage.account, databaseEngines: context.services.databaseEngines };
}

function connectionCollection(storage?: PluginAccountStorageScope): ConnectionCollection {
    if (!storage) throw new PluginError({ code: 'database_target_unavailable' });
    return storage.collection(databaseConnections);
}

function connectionAccess(record: DatabaseConnectionV1, requester: DatabaseRequesterKindV1, mayWrite: boolean) {
    return { person: { mayWrite, editingOff: false }, agentAccess: record.agentAccess, requester };
}

export function projectConnectionDescriptor(record: DatabaseConnectionV1, context: ConnectionResolution, mayWrite: boolean): DatabaseDescriptorV1 {
    const descriptor = readConnectionDescriptor(record, context, mayWrite);
    if (!descriptor) throw new PluginError({ code: 'database_target_unavailable' });
    return descriptor;
}

function readConnectionDescriptor(record: DatabaseConnectionV1, context: ConnectionResolution, mayWrite: boolean): DatabaseDescriptorV1 | undefined {
    const requester = resolveDatabaseRequesterKindV1(context);
    const scope = record.originScope;
    if (!requester || scope?.kind !== 'worktree') return undefined;
    const machine = scope.workspace.kind === 'managed' ? scope.workspace.controller : scope.workspace;
    return {
        target: { kind: 'connection', ownerAccountId: record.ownerAccountId, connectionId: record.connectionId },
        label: record.label, engine: record.engine, origin: { label: 'Saved Secret' },
        capabilities: [...databaseEngineCapabilities(record.engine, context.databaseEngines)],
        placement: { accountId: record.ownerAccountId, serverId: scope.workspace.serverId, machineId: machine.machineId, installationId: scope.installationId },
        access: summarizeDatabaseAccessV1(connectionAccess(record, requester, mayWrite)),
    };
}

export async function listDatabaseConnectionDescriptors(
    { accountId, teamId, projectKey, cursor }: Readonly<{ accountId: string; teamId?: string; projectKey?: string; cursor?: string }>,
    context: PluginInvocationContext,
) {
    const audience: ConnectionAudience = teamId ? { kind: 'team', teamId } : { kind: 'account', ownerAccountId: accountId };
    const page = await listDatabaseConnectionPage(requireDatabaseConnectionCollection(context), { audience, projectKey, cursor }, context.signal);
    const connectionContext = connectionActionContext(context);
    const targets = page.rows.flatMap(row => {
        const ownerAccountId = 'ownerAccountId' in row ? row.ownerAccountId : accountId;
        const value = row.value;
        const descriptor = value.ownerAccountId === ownerAccountId && value.connectionId === row.rowId
            ? readConnectionDescriptor({ ...value, ownerAccountId, connectionId: row.rowId }, connectionContext, !teamId)
            : undefined;
        if (descriptor) return [descriptor];
        context.services.logger.diagnostic({
            severity: 'warning', code: 'database_target_unavailable',
            details: { ownerAccountId, rowId: row.rowId },
        });
        return [];
    });
    return {
        targets,
        completeness: page.nextCursor ? { complete: false as const, reason: 'page' as const } : { complete: true as const },
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
}

export async function admitConnection(target: DatabaseTargetV1, access: DatabaseOperationClassV1, context: ConnectionResolution) {
    const accountId = context.requesterAccount?.accountId;
    const requester = resolveDatabaseRequesterKindV1(context);
    if (target.kind !== 'connection' || !accountId || !requester) throw new PluginError({ code: 'database_target_unavailable' });
    const collection = connectionCollection(context.accountStorage);
    const owned = target.ownerAccountId === accountId;
    const row = owned ? await collection.get(target.connectionId, { signal: context.signal })
        : await collection.sharing.get({ ownerAccountId: target.ownerAccountId, rowId: target.connectionId }, { signal: context.signal });
    if (!row || row.value.ownerAccountId !== target.ownerAccountId) throw new PluginError({ code: 'database_target_unavailable' });
    const level = 'access' in row ? row.access : 'owner';
    const mayWrite = level === 'owner' || level === 'edit' || level === 'admin';
    const facts = connectionAccess(row.value, requester, mayWrite);
    const decision = decideDatabaseAccessV1({ ...facts, operation: access });
    if (!decision.ok) throw new PluginError({ code: decision.refusal });
    return { value: row.value, facts };
}

export async function resolveConnection(target: DatabaseTargetV1, access: DatabaseOperationClassV1,
    context: ConnectionResolution & { secrets: Pick<SecretsService, 'readSavedSecret'> }) {
    const { value, facts } = await admitConnection(target, access, context);
    const descriptor = projectConnectionDescriptor(value, context, facts.person.mayWrite);
    if (context.chosenMachine?.machineId !== descriptor.placement.machineId
        || context.chosenMachine.installationId !== descriptor.placement.installationId) {
        throw new PluginError({ code: 'database_target_unavailable' });
    }
    const connectionString = await context.secrets.readSavedSecret(value.savedSecretRef, { signal: context.signal });
    const connection = await openDatabaseConnection({ connectionString, access, databaseEngines: context.databaseEngines, signal: context.signal });
    const { databaseName, engineVersion } = connection;
    return { descriptor: { ...descriptor, ...(databaseName ? { databaseName } : {}),
        ...(engineVersion ? { engineVersion } : {}) }, connection };
}

export async function updateConnectionAccess(ref: DatabaseConnectionRefV1, agentAccess: DatabaseAgentAccessV1, context: PluginInvocationContext) {
    const collection = requireDatabaseConnectionCollection(context);
    const { signal } = context;
    const row = await collection.get(ref.connectionId, { signal });
    if (!row || row.value.ownerAccountId !== ref.ownerAccountId) throw new PluginError({ code: 'database_target_unavailable' });
    if (row.value.agentAccess !== agentAccess) await collection.put({ ...row.value, agentAccess }, { expectedRevision: row.revision, signal });
    return agentAccess;
}
