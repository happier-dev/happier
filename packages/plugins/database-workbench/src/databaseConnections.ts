import { createHash } from 'node:crypto';
import { DATABASE_CONNECTION_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { createCanonicalJsonSigningInput, DeploymentDatabaseEndpointV1Schema, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    DatabaseReadRoleError, decideDatabaseAccessV1, generateDatabaseReadRoleName, resolveDatabaseRequesterKindV1, summarizeDatabaseAccessV1,
    builtinDatabaseConnectionEngine, parseDatabaseConnectionUrl, withDatabaseConnectionLogin, type DatabaseReadRoleConnection,
} from '@happier-dev/databases';
import {
    DatabaseConnectionSavedSecretReadResultV1Schema, DatabaseTeamLoginRetirementV1Schema,
    type DatabaseTargetsForgetResultV1, type DatabaseTeamLoginRetirementV1,
} from '@happier-dev/database-protocol';
import type { PluginDynamicResourceInvocationOptionsV1 } from '@happier-dev/plugin-sdk/resources';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { defineAccountCollection, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import {
    databaseAccessRefusalMessageV1, DatabaseAgentAccessV1Schema, DatabaseConnectionRefV1Schema, DatabaseEngineIdV1Schema, DatabaseTargetsConnectScopeV1Schema,
    type DatabaseAgentAccessV1, type DatabaseDescriptorV1, type DatabaseManagedDeploymentTargetV1, type DatabaseOperationClassV1, type DatabaseRequesterKindV1,
    type DatabaseTargetV1, type DatabaseDescribeInputV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseEngineCapabilities } from './capabilities.js';
import { isOneTimeConnectionTarget } from './targetIdentity.js';
import { findDatabaseConnectionDescriptor, openDatabaseConnection } from './connection.js';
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
    providerEndpoint: DeploymentDatabaseEndpointV1Schema.optional(),
    /** The read-only login shared with the Team; the owner keeps reading and writing through savedSecretRef. */
    teamReadSecretRef: text.optional(),
    placement: defineProtocolUnion([
        defineProtocolLiteral('machine'), defineProtocolLiteral('homeWorker'), defineProtocolLiteral('cloud'),
    ]),
    projectKey: text.optional(),
    agentAccess: DatabaseAgentAccessV1Schema,
    // Keep the original Machine and worktree locator when moving existing associations.
    originScope: DatabaseTargetsConnectScopeV1Schema.optional(),
    /** A connection made without a checkout names the Machine that reaches the database. */
    originMachine: defineProtocolObject({ machineId: text, installationId: text }, closed).optional(),
}, closed);
export type DatabaseConnectionRefV1 = ReturnType<typeof DatabaseConnectionRefV1Schema.parse>;
export type DatabaseConnectionV1 = ReturnType<typeof DatabaseConnectionV1Schema.parse>;

const projectOwnerIndex = 'by-project-owner';

export const databaseConnections = defineAccountCollection({
    id: DATABASE_CONNECTION_COLLECTION_ID_V1,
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

type OriginMachine = NonNullable<DatabaseConnectionV1['originMachine']>;

/** Where a connection runs: its checkout's Machine, or the Machine it was made on. */
function originPlacement(scope: ConnectionOrigin | undefined, originMachine: OriginMachine | undefined): Omit<DatabaseDescriptorV1['placement'], 'accountId'> | undefined {
    if (scope?.kind === 'machine') return originMachine && { serverId: scope.serverId, ...originMachine };
    if (scope?.kind !== 'worktree') return undefined;
    const machine = scope.workspace.kind === 'managed' ? scope.workspace.controller : scope.workspace;
    return { serverId: scope.workspace.serverId, machineId: machine.machineId, installationId: scope.installationId };
}

export function databaseConnectionId(scope: ConnectionOrigin, savedSecretRef: string, target?: DatabaseManagedDeploymentTargetV1, originMachine?: OriginMachine): string {
    return createHash('sha256').update(createCanonicalJsonSigningInput({ scope, savedSecretRef, ...(target ? { target } : {}), ...(originMachine ? { originMachine } : {}) })).digest('hex');
}

export function requireDatabaseConnectionCollection(context: PluginInvocationContext): ConnectionCollection {
    return requireAccountStorage(context, { code: 'database_target_unavailable', message: 'Database connection storage is unavailable.' }).collection(databaseConnections);
}

function sharedTeamIds({ grants }: Awaited<ReturnType<ConnectionCollection['sharing']['listGrants']>>): string[] {
    return grants.flatMap(({ principal }) => principal.kind === 'team' ? [principal.teamId] : []);
}

export async function connectDatabasePrivately(input: Readonly<{
    scope: ConnectionOrigin; savedSecretRef: string; label?: string; agentAccess?: DatabaseAgentAccessV1; target?: DatabaseManagedDeploymentTargetV1;
}>, context: PluginInvocationContext): Promise<DatabaseConnectionV1> {
    const { scope, target } = input;
    const ownerAccountId = context.requesterAccount?.accountId;
    const host = context.chosenMachine;
    if (scope.kind === 'environment' || !ownerAccountId || scope.accountId !== ownerAccountId) {
        throw new PluginError({
            code: 'database_target_unavailable',
            message: 'Happier couldn’t verify the Account for this connection. Reopen the page from its Account and try again.',
        });
    }
    const originMachine = scope.kind === 'machine' && host ? { machineId: host.machineId, installationId: host.installationId } : undefined;
    const placement = originPlacement(scope, originMachine);
    if (!host || placement?.installationId !== host.installationId || placement.machineId !== host.machineId) {
        throw new PluginError({
            code: 'database_target_unavailable',
            message: 'Happier couldn’t verify the Machine for this connection. Choose its Machine, or reconnect it, then try again.',
        });
    }
    const collection = requireDatabaseConnectionCollection(context);
    const { signal, services } = context;
    const connectionId = databaseConnectionId(scope, input.savedSecretRef, target, originMachine);
    const storedRead = collection.get(connectionId, { signal });
    const secretRead = services.secrets.readSavedSecret(input.savedSecretRef, { signal });
    // Preserve the collection refusal when both reads fail.
    void secretRead.catch(() => {});
    const stored = await storedRead;
    // Sharing the owner's login moved it into a shared Saved Secret. While a Team reads with it, the connection keeps it.
    const sharedLogin = stored && stored.value.savedSecretRef !== input.savedSecretRef
        && sharedTeamIds(await collection.sharing.listGrants(connectionId, { signal })).length > 0;
    const savedSecretRef = sharedLogin ? stored.value.savedSecretRef : input.savedSecretRef;
    const connectionString = await (sharedLogin ? services.secrets.readSavedSecret(savedSecretRef, { signal }) : secretRead);
    const providerEndpoint = target ? await services.deploymentDatabases?.captureConnectionEndpoint?.(target) : undefined;
    if (target && !providerEndpoint) throw new PluginError({ code: 'deployment_target_role_unavailable' });
    const agentAccess = input.agentAccess ?? stored?.value.agentAccess ?? 'read';
    const fields = { connectionId, ownerAccountId, savedSecretRef, agentAccess,
        ...(scope.kind === 'worktree' ? { projectKey: scope.projectKey } : { originMachine }), originScope: scope, placement: 'machine' } as const;
    const connection = await openDatabaseConnection({ connectionString, access: 'read', signal,
        databaseEngines: services.databaseEngines, providerEndpoint, verify: true });
    try {
        const record = { ...fields, label: input.label?.trim() || connection.databaseName || connection.engine, engine: connection.engine, ...(providerEndpoint ? { providerEndpoint } : {}),
            // The Team keeps reading through its own login, and only this row lets a later Stop sharing turn it off.
            ...(stored?.value.teamReadSecretRef ? { teamReadSecretRef: stored.value.teamReadSecretRef } : {}) };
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

/** Remove retires a Team login before the row that names it goes; a login it cannot disable is reported beside the removal. */
export async function removeOwnedDatabaseConnection(ref: DatabaseConnectionRefV1, context: PluginInvocationContext): Promise<DatabaseTargetsForgetResultV1> {
    const { collection, row } = await ownedConnection(ref, context);
    const { teamReadSecretRef } = row.value;
    const teamLogin = teamReadSecretRef ? await retireTeamReadLogin(row.value, teamReadSecretRef, context) : undefined;
    await collection.delete(ref.connectionId, { expectedRevision: row.revision, signal: context.signal });
    return { ok: true, ...(teamReadSecretRef && teamLogin ? { sharedSecretRef: teamReadSecretRef, teamLogin } : {}) };
}

const connectionTeamInput = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema,
    id: defineProtocolLiteral(DATABASE_CONNECTION_SHARED_SECRET_ID),
    purpose: defineProtocolLiteral(DATABASE_CONNECTION_SHARED_SECRET_PURPOSE),
    audience: defineProtocolObject({ teamGrants: defineProtocolArray(text, { minItems: 1 }) }, closed),
}, closed);
const connectionAdministration = {
    hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'plugin'],
} as const;

export const readConnectionSavedSecretAction = {
    ...connectionAdministration,
    title: { key: 'plugins.database.actions.connections.read-personal-secret', fallback: 'Read the connection’s Saved Secret reference' }, dangerLevel: 'safe', readOnly: true, personOnly: true,
    inputSchema: DatabaseConnectionRefV1Schema,
    resultSchema: DatabaseConnectionSavedSecretReadResultV1Schema,
    async run(input: JsonValue, context: PluginInvocationContext) {
        const { collection, row } = await ownedConnection(input as DatabaseConnectionRefV1, context);
        const { engine, savedSecretRef, teamReadSecretRef } = row.value;
        const teamIds = sharedTeamIds(await collection.sharing.listGrants(row.rowId, { signal: context.signal }));
        const ref = parseSavedSecretRefV1(savedSecretRef);
        return { engine, ...(ref.kind === 'personal' ? { secretId: ref.personalId } : { sharedSecretRef: savedSecretRef }),
            ...(teamReadSecretRef ? { teamReadSecretRef } : {}),
            teamIds };
    },
} satisfies PluginActionDefinition;

/** A Team reads through its read-only login first, so another share would hand over a login the Team does not use. */
function requireNoTeamReadLogin(connection: DatabaseConnectionV1): void {
    if (!connection.teamReadSecretRef) return;
    throw new PluginError({ code: 'database_connection_already_shared',
        message: 'This connection is already shared read-only. Stop sharing it before you share it again.' });
}

type OwnedConnection = Awaited<ReturnType<typeof ownedConnection>>;

/**
 * Save one login for every Team of the connection, then let the new Teams see it. A share that leaves out a Team
 * which already has the connection is refused: that Team would still see it, without a login it may read.
 */
async function shareLoginWithTeams({ collection, row }: OwnedConnection, input: ReturnType<typeof connectionTeamInput.parse>,
    context: PluginInvocationContext, login: Readonly<{
        field: 'savedSecretRef' | 'teamReadSecretRef'; read(): Promise<string>; onSaveFailure?(error: unknown): never;
    }>) {
    const { signal, services: { secrets } } = context;
    const { teamGrants } = input.audience;
    const teamIds = sharedTeamIds(await collection.sharing.listGrants(row.rowId, { signal }));
    // Without a Team, a left login is one that Stop sharing could not turn off yet. It goes to nobody else.
    if (teamIds.length === 0) requireNoTeamReadLogin(row.value);
    if (teamIds.some(teamId => !teamGrants.includes(teamId))) {
        throw new PluginError({ code: 'database_connection_already_shared', details: { teamIds },
            message: 'This connection is already shared. Name every Team it is shared with, together with the new one.' });
    }
    const bytes = new TextEncoder().encode(await login.read());
    try {
        const saving = secrets.saveShared(input.id, { bytes, label: row.value.label, audience: { teamGrants: [...teamGrants] } }, { signal });
        const shared = await (login.onSaveFailure ? saving.catch(login.onSaveFailure) : saving);
        const updated = await collection.put({ ...row.value, [login.field]: shared.ref }, { expectedRevision: row.revision, signal });
        for (const teamId of teamGrants.filter(id => !teamIds.includes(id))) {
            await collection.sharing.setGrant(row.rowId, { principal: { kind: 'team', teamId }, accessLevel: 'view', expectedRevision: updated.revision }, { signal });
        }
        return { ok: true as const };
    } finally {
        bytes.fill(0);
    }
}

export const saveDatabaseConnectionForTeamAction = {
    ...connectionAdministration, changesAccount: true,
    title: { key: 'plugins.database.actions.connections.save-for-team', fallback: 'Save connection for Team' }, dangerLevel: 'writesRemote',
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    confirmation: {
        title: { key: 'plugins.databaseWorkbench.text.shareTheDatabaseLoginAndItsCurrentQuestion', fallback: 'Share the database login and its current privileges with the Team?' }, mountedReview: 'exact_input',
        body: { key: 'plugins.databaseWorkbench.text.theWorkbenchAccessLevelGovernsWhatYou', fallback: 'The Workbench access level governs what you can do in Workbench.' },
        inputFields: [{ path: 'audience.teamGrants.[]', title: { key: 'bundledPlugins.shared.team', fallback: 'Team' } }],
    },
    inputSchema: connectionTeamInput,
    resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, closed),
    async run(raw: JsonValue, context: PluginInvocationContext) {
        const input = raw as ReturnType<typeof connectionTeamInput.parse>;
        const owned = await ownedConnection(input.target, context);
        const { savedSecretRef } = owned.row.value;
        requireNoTeamReadLogin(owned.row.value);
        return shareLoginWithTeams(owned, input, context, { field: 'savedSecretRef',
            read: () => context.services.secrets.readSavedSecret(savedSecretRef, { signal: context.signal }) });
    },
} satisfies PluginActionDefinition;

const refuseReadOnlyShare = (): never => {
    throw new PluginError({ code: 'database_read_only_share_unsupported',
        message: 'This database can’t create a read-only login, so it can’t be shared read-only. You can share your login with its current privileges instead.' });
};

/** Only engines whose connection owns read-role setup and retirement can mint a login the database itself limits to reading. */
function readRoleAdministration(connection: object): DatabaseReadRoleConnection | undefined {
    return 'prepareReadRole' in connection && typeof connection.prepareReadRole === 'function'
        && 'setupReadRole' in connection && typeof connection.setupReadRole === 'function'
        && 'retireReadRole' in connection && typeof connection.retireReadRole === 'function'
        ? connection as DatabaseReadRoleConnection : undefined;
}

/** The owner's login disables the Team login it created; the database refuses it from the next connection. */
async function retireTeamReadLogin(record: DatabaseConnectionV1, teamReadSecretRef: string,
    context: PluginInvocationContext): Promise<DatabaseTeamLoginRetirementV1> {
    const { signal, services } = context;
    const notDisabled = { status: 'not_disabled', code: 'database_team_login_not_disabled' } as const;
    try {
        const [ownerLogin, teamLogin] = await Promise.all([
            services.secrets.readSavedSecret(record.savedSecretRef, { signal }),
            services.secrets.readSavedSecret(teamReadSecretRef, { signal }),
        ]);
        // A login without a name fails the read-role owner's name check, so it is reported as not disabled.
        const username = parseDatabaseConnectionUrl(teamLogin).username ?? '';
        const { providerEndpoint } = record;
        const suffix = providerEndpoint?.loginUsernameSuffix;
        const role = suffix && username.endsWith(suffix) ? username.slice(0, -suffix.length) : username;
        const writer = await openDatabaseConnection({ connectionString: ownerLogin, access: 'write', signal,
            databaseEngines: services.databaseEngines, providerEndpoint });
        try {
            const retired = await readRoleAdministration(writer)?.retireReadRole(role, signal);
            return retired?.ok ? { status: 'disabled' } : notDisabled;
        } finally {
            await writer.close().catch(() => {});
        }
    } catch {
        // Native database exceptions may contain login material; the typed outcome names the next step.
        signal.throwIfAborted();
        return notDisabled;
    }
}

/** The existing read-role owner creates the role through the owner's login and returns the new login only. */
async function createTeamReadLogin(record: DatabaseConnectionV1, context: PluginInvocationContext): Promise<string> {
    const { signal, services } = context;
    const { providerEndpoint } = record;
    const ownerLogin = await services.secrets.readSavedSecret(record.savedSecretRef, { signal });
    const writer = await openDatabaseConnection({ connectionString: ownerLogin, access: 'write', signal,
        databaseEngines: services.databaseEngines, providerEndpoint });
    try {
        const admin = readRoleAdministration(writer);
        if (!admin) return refuseReadOnlyShare();
        const plan = await admin.prepareReadRole(generateDatabaseReadRoleName(), signal);
        const setup = await admin.setupReadRole(plan, signal);
        if (!setup.ok) throw new PluginError({ code: setup.code });
        const username = plan.role + (providerEndpoint?.loginUsernameSuffix ?? '');
        return withDatabaseConnectionLogin(providerEndpoint?.connectionString ?? ownerLogin, username, setup.password);
    } catch (error) {
        signal.throwIfAborted();
        if (isPluginError(error)) throw error;
        // Native database exceptions may contain login material.
        throw new PluginError({ code: error instanceof DatabaseReadRoleError ? error.failure.code : 'database_read_role_setup_failed' });
    } finally {
        await writer.close().catch(() => {});
    }
}

export const shareDatabaseConnectionReadOnlyAction = {
    ...connectionAdministration, changesAccount: true,
    title: { key: 'plugins.database.actions.connections.share-read-only', fallback: 'Share connection read-only with Team' }, dangerLevel: 'writesRemote',
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    confirmation: {
        title: { key: 'plugins.databaseWorkbench.text.createAReadOnlyDatabaseLoginAndQuestion', fallback: 'Create a read-only database login and share it with the Team?' }, mountedReview: 'exact_input',
        body: { key: 'plugins.databaseWorkbench.text.workbenchCreatesANewLoginThatThe', fallback: 'Workbench creates a new login that the database limits to reading, and shares only that login with the Team. This login also reads tables your login creates later. Your own login stays private.' },
        inputFields: [{ path: 'audience.teamGrants.[]', title: { key: 'bundledPlugins.shared.team', fallback: 'Team' } }],
    },
    inputSchema: connectionTeamInput,
    resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, closed),
    async run(raw: JsonValue, context: PluginInvocationContext) {
        const input = raw as ReturnType<typeof connectionTeamInput.parse>;
        const owned = await ownedConnection(input.target, context);
        const { signal, services: { secrets } } = context;
        const { teamReadSecretRef } = owned.row.value;
        // Another Team reads with the login the first one has, so Stop sharing still turns off one login for all of them.
        if (teamReadSecretRef) {
            return shareLoginWithTeams(owned, input, context, { field: 'teamReadSecretRef',
                read: () => secrets.readSavedSecret(teamReadSecretRef, { signal }) });
        }
        return shareLoginWithTeams(owned, input, context, { field: 'teamReadSecretRef',
            read: () => createTeamReadLogin(owned.row.value, context),
            onSaveFailure(error) {
                signal.throwIfAborted();
                const inner = isPluginError(error) ? error.data : undefined;
                throw new PluginError({ code: 'database_read_role_binding_failed', effectAttempted: true,
                    message: 'The read-only login was created, but Workbench could not finish sharing it.',
                    ...(inner?.failureCause ? { failureCause: inner.failureCause } : {}) });
            } });
    },
} satisfies PluginActionDefinition;

export const unshareDatabaseConnectionAction = {
    ...connectionAdministration, changesAccount: true,
    title: { key: 'plugins.database.actions.connections.unshare', fallback: 'Stop sharing connection with Team' }, dangerLevel: 'writesRemote',
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    confirmation: {
        title: { key: 'plugins.databaseWorkbench.text.stopSharingThisConnectionWithTheTeamQuestion', fallback: 'Stop sharing this connection with the Team?' },
        body: { key: 'plugins.databaseWorkbench.text.teamMembersLoseTheConnectionAndThe', fallback: 'Team members lose the connection, and the database stops accepting the Team’s read-only login.' },
    },
    inputSchema: defineProtocolObject({ target: DatabaseConnectionRefV1Schema }, closed),
    resultSchema: defineProtocolObject({
        ok: defineProtocolLiteral(true), sharedSecretRef: text.optional(), teamLogin: DatabaseTeamLoginRetirementV1Schema.optional(),
    }, closed),
    async run(raw: JsonValue, context: PluginInvocationContext) {
        const { target } = raw as { target: DatabaseConnectionRefV1 };
        const { collection, row } = await ownedConnection(target, context);
        const { signal } = context;
        const { teamReadSecretRef, ...kept } = row.value;
        const teamLogin = teamReadSecretRef ? await retireTeamReadLogin(row.value, teamReadSecretRef, context) : undefined;
        // A login the database still accepts stays attached, so a later Unshare or Remove can retire it.
        if (teamLogin?.status === 'disabled') await collection.put(kept, { expectedRevision: row.revision, signal });
        const { grants } = await collection.sharing.listGrants(row.rowId, { signal });
        const teamGrants = grants.filter(({ principal }) => principal.kind === 'team');
        if (teamGrants.length > 0) {
            await Promise.all(teamGrants.map(({ principal }) => collection.sharing.revokeGrant(row.rowId, { principal }, { signal })));
        }
        return { ok: true as const, ...(teamReadSecretRef && teamLogin ? { sharedSecretRef: teamReadSecretRef, teamLogin } : {}) };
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

/** The owner's connection runs where it was made. A teammate holds the shared login, so it runs on the Machine they use. */
function connectionPlacement(record: DatabaseConnectionV1, { requesterAccount, chosenMachine }: ConnectionResolution) {
    const origin = originPlacement(record.originScope, record.originMachine);
    if (!origin || requesterAccount?.accountId === record.ownerAccountId) return origin;
    return chosenMachine && { serverId: origin.serverId, machineId: chosenMachine.machineId, installationId: chosenMachine.installationId };
}

function readConnectionDescriptor(record: DatabaseConnectionV1, context: ConnectionResolution, mayWrite: boolean): DatabaseDescriptorV1 | undefined {
    const requester = resolveDatabaseRequesterKindV1(context);
    const placement = connectionPlacement(record, context);
    if (!requester || !placement) return undefined;
    return {
        target: { kind: 'connection', ownerAccountId: record.ownerAccountId, connectionId: record.connectionId },
        label: record.label, engine: record.engine, origin: { label: 'Saved connection' },
        ...(record.providerEndpoint?.trust === 'encrypted_unverified' ? { endpointTrust: record.providerEndpoint.trust } : {}),
        capabilities: [...databaseEngineCapabilities(record.engine, context.databaseEngines)],
        placement: { accountId: record.ownerAccountId, ...placement },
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

/** A one-time connection is the person's own: no row, no grant, no agent. Agents use saved connections. */
const ONE_TIME_CONNECTION_AGENT_ACCESS: DatabaseAgentAccessV1 = 'none';

export async function admitConnection(target: DatabaseTargetV1, access: DatabaseOperationClassV1, context: ConnectionResolution) {
    const accountId = context.requesterAccount?.accountId;
    const requester = resolveDatabaseRequesterKindV1(context);
    if (target.kind !== 'connection' || !accountId || !requester) throw new PluginError({ code: 'database_target_unavailable' });
    if (isOneTimeConnectionTarget(target)) {
        if (requester !== 'person' || target.ownerAccountId !== accountId) throw new PluginError({ code: 'database_target_unavailable' });
        const facts = { person: { mayWrite: true, editingOff: false }, agentAccess: ONE_TIME_CONNECTION_AGENT_ACCESS, requester: 'person' as const };
        const decision = decideDatabaseAccessV1({ ...facts, operation: access });
        if (!decision.ok) throw new PluginError({ code: decision.refusal, message: databaseAccessRefusalMessageV1(decision.refusal) });
        return { facts, agentAccess: facts.agentAccess, canSetAgentAccess: false } as const;
    }
    const collection = connectionCollection(context.accountStorage);
    const owned = target.ownerAccountId === accountId;
    const row = owned ? await collection.get(target.connectionId, { signal: context.signal })
        : await collection.sharing.get({ ownerAccountId: target.ownerAccountId, rowId: target.connectionId }, { signal: context.signal });
    if (!row || row.value.ownerAccountId !== target.ownerAccountId) throw new PluginError({ code: 'database_target_unavailable' });
    const level = 'access' in row ? row.access : 'owner';
    const mayWrite = level === 'owner' || level === 'edit' || level === 'admin';
    const facts = connectionAccess(row.value, requester, mayWrite);
    const decision = decideDatabaseAccessV1({ ...facts, operation: access });
    if (!decision.ok) throw new PluginError({ code: decision.refusal, message: databaseAccessRefusalMessageV1(decision.refusal) });
    // Team members read through the shared read-only login whenever the owner shared one.
    const savedSecretRef = owned ? row.value.savedSecretRef : row.value.teamReadSecretRef ?? row.value.savedSecretRef;
    return { value: row.value, facts, agentAccess: row.value.agentAccess, savedSecretRef, canSetAgentAccess: owned };
}

export type DatabaseOneTimeConnectionV1 = NonNullable<DatabaseDescribeInputV1['oneTimeConnection']>;

/** Open a one-time connection from the address its person supplied for this Action or open workbench. */
async function openOneTimeConnection(target: Extract<DatabaseTargetV1, { kind: 'connection' }>, access: DatabaseOperationClassV1,
    oneTime: DatabaseOneTimeConnectionV1 | undefined, context: ConnectionResolution, verify?: true) {
    const { placement, connectionString } = oneTime ?? {};
    const host = context.chosenMachine;
    // The address lives only as long as its open workbench or Action; without it the connection has ended.
    if (!placement || connectionString === undefined || !host || placement.accountId !== target.ownerAccountId
        || placement.machineId !== host.machineId || placement.installationId !== host.installationId) {
        throw new PluginError({ code: 'database_target_unavailable' });
    }
    const connection = await openDatabaseConnection({ connectionString, access, databaseEngines: context.databaseEngines, signal: context.signal, verify });
    const found = findDatabaseConnectionDescriptor(connectionString, context.databaseEngines);
    const { databaseName, engineVersion } = connection;
    const descriptor: DatabaseDescriptorV1 = {
        target, label: found?.databaseName ?? found?.endpointLabel ?? connection.engine, engine: connection.engine,
        origin: { label: 'One-time connection' },
        capabilities: [...databaseEngineCapabilities(connection.engine, context.databaseEngines)],
        placement, access: summarizeDatabaseAccessV1({ person: { mayWrite: true, editingOff: false },
            agentAccess: ONE_TIME_CONNECTION_AGENT_ACCESS, requester: 'person' }),
        ...(databaseName ? { databaseName } : {}), ...(engineVersion ? { engineVersion } : {}),
    };
    return { descriptor, connection };
}

export async function resolveConnection(target: DatabaseTargetV1, access: DatabaseOperationClassV1,
    context: ConnectionResolution & { secrets: Pick<SecretsService, 'readSavedSecret'> },
    oneTime?: DatabaseOneTimeConnectionV1, verify?: true) {
    const admitted = await admitConnection(target, access, context);
    if (!admitted.value) return openOneTimeConnection(target as Extract<DatabaseTargetV1, { kind: 'connection' }>, access, oneTime, context, verify);
    const { value, facts, savedSecretRef } = admitted;
    const descriptor = projectConnectionDescriptor(value, context, facts.person.mayWrite);
    if (context.chosenMachine?.machineId !== descriptor.placement.machineId
        || context.chosenMachine.installationId !== descriptor.placement.installationId) {
        throw new PluginError({ code: 'database_target_unavailable' });
    }
    const connectionString = await context.secrets.readSavedSecret(savedSecretRef, { signal: context.signal });
    // Without one, the PostgreSQL driver sends the password this Machine keeps for itself to the owner's server.
    if (builtinDatabaseConnectionEngine(connectionString) === 'postgresql' && context.requesterAccount?.accountId !== value.ownerAccountId
        && !parseDatabaseConnectionUrl(connectionString).password) {
        throw new PluginError({ code: 'database_shared_login_password_missing',
            message: 'This shared connection has no password. Ask its owner to share a login that has one.' });
    }
    const connection = await openDatabaseConnection({ connectionString, access, databaseEngines: context.databaseEngines,
        signal: context.signal, providerEndpoint: value.providerEndpoint });
    const { databaseName, engineVersion } = connection;
    return { descriptor: { ...descriptor, ...(databaseName ? { databaseName } : {}),
        ...(engineVersion ? { engineVersion } : {}) }, connection };
}

export async function updateConnectionAccess(ref: DatabaseConnectionRefV1, agentAccess: DatabaseAgentAccessV1, context: PluginInvocationContext) {
    const { collection, row } = await ownedConnection(ref, context);
    if (row.value.agentAccess !== agentAccess) {
        await collection.put({ ...row.value, agentAccess }, { expectedRevision: row.revision, signal: context.signal });
    }
    return agentAccess;
}
