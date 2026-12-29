import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    DatabaseReadRoleError, generateDatabaseReadRoleName, planDatabaseReadRoleRetirement, summarizeDatabaseAccessV1,
    builtinDatabaseConnectionEngine, parseDatabaseConnectionUrl, withDatabaseConnectionLogin, type DatabaseReadRoleConnection,
} from '@happier-dev/databases';
import {
    DatabaseTeamLoginRetirementV1Schema, type DatabaseTargetsForgetResultV1, type DatabaseTeamLoginRetirementV1,
} from '@happier-dev/database-protocol';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import type {
    DatabaseAgentAccessV1, DatabaseDescribeInputV1, DatabaseDescriptorV1, DatabaseManagedDeploymentTargetV1, DatabaseOperationClassV1, DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseEngineCapabilities, databaseEngineMayWrite } from './capabilities.js';
import {
    admitConnection, connectionAdministration, connectionOriginMachine, DatabaseConnectionRefV1Schema, databaseConnectionId,
    originPlacement, ownedConnection, projectConnectionDescriptor, requireDatabaseConnectionCollection, sharedTeamIds,
    type ConnectionOrigin, type ConnectionResolution, type DatabaseConnectionRefV1, type DatabaseConnectionV1,
} from './connectionRecords.js';
import { findDatabaseConnectionDescriptor, openDatabaseConnection } from './connection.js';
import { isPluginError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_CONNECTION_SHARED_SECRET_ID, DATABASE_CONNECTION_SHARED_SECRET_PURPOSE } from './actionIdsDatabaseConnections.js';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { DatabaseConnectionShareReadOnlyResultSchema } from './databaseConnectionShareResult.js';

import { ONE_TIME_CONNECTION_AGENT_ACCESS } from './targetIdentity.js';

export * from './connectionRecords.js';

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;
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
    const originMachine = connectionOriginMachine(scope, host);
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

/** Remove retires a Team login before the row that names it goes; a login it cannot disable is reported beside the removal. */
export async function removeOwnedDatabaseConnection(ref: DatabaseConnectionRefV1, context: PluginInvocationContext): Promise<DatabaseTargetsForgetResultV1> {
    const { collection, row } = await ownedConnection(ref, context);
    const { teamReadSecretRef } = row.value;
    const teamLogin = teamReadSecretRef ? await retireTeamReadLogin(row.value, teamReadSecretRef, context) : undefined;
    const removed = await collection.delete(ref.connectionId, { expectedRevision: row.revision, signal: context.signal });
    // Drop the deletion mark too: connecting the same database with the same login gives the same id again.
    await collection.forget(ref.connectionId, { expectedRevision: removed.revision, signal: context.signal });
    return { ok: true, ...(teamReadSecretRef && teamLogin ? { sharedSecretRef: teamReadSecretRef, teamLogin } : {}) };
}

const connectionTeamInput = defineProtocolObject({
    target: DatabaseConnectionRefV1Schema,
    id: defineProtocolLiteral(DATABASE_CONNECTION_SHARED_SECRET_ID),
    purpose: defineProtocolLiteral(DATABASE_CONNECTION_SHARED_SECRET_PURPOSE),
    audience: defineProtocolObject({ teamGrants: defineProtocolArray(text, { minItems: 1 }) }, closed),
}, closed);
/** A Team reads through its read-only login first, so another share would hand over a login the Team does not use. */
function requireNoTeamReadLogin(connection: DatabaseConnectionV1): void {
    if (!connection.teamReadSecretRef) return;
    throw new PluginError({ code: 'database_connection_already_shared',
        message: 'This connection is already shared read-only. Stop sharing it before you share it again.' });
}

type OwnedConnection = Awaited<ReturnType<typeof ownedConnection>>;
type ShareableLogin = Readonly<{ connectionString: string; omittedSchemas?: readonly string[] }>;

/**
 * Save one login for every Team of the connection, then let the new Teams see it. A share that leaves out a Team
 * which already has the connection is refused: that Team would still see it, without a login it may read.
 */
async function shareLoginWithTeams({ collection, row }: OwnedConnection, input: ReturnType<typeof connectionTeamInput.parse>,
    context: PluginInvocationContext, login: Readonly<{
        field: 'savedSecretRef' | 'teamReadSecretRef'; read(): Promise<ShareableLogin>; onSaveFailure?(error: unknown): never;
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
    const { connectionString, omittedSchemas } = await login.read();
    const bytes = new TextEncoder().encode(connectionString);
    try {
        const saving = secrets.saveShared(input.id, { bytes, label: row.value.label, audience: { teamGrants: [...teamGrants] } }, { signal });
        const shared = await (login.onSaveFailure ? saving.catch(login.onSaveFailure) : saving);
        const updated = await collection.put({ ...row.value, [login.field]: shared.ref }, { expectedRevision: row.revision, signal });
        for (const teamId of teamGrants.filter(id => !teamIds.includes(id))) {
            await collection.sharing.setGrant(row.rowId, { principal: { kind: 'team', teamId }, accessLevel: 'view', expectedRevision: updated.revision }, { signal });
        }
        return { ok: true as const, ...(omittedSchemas ? { omittedSchemas } : {}) };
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
            async read() {
                const connectionString = await context.services.secrets.readSavedSecret(savedSecretRef, { signal: context.signal });
                return { connectionString };
            } });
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
    let notDisabled: DatabaseTeamLoginRetirementV1 = { status: 'not_disabled', code: 'database_team_login_not_disabled' };
    try {
        const teamLogin = await services.secrets.readSavedSecret(teamReadSecretRef, { signal });
        // A login without a name fails the read-role owner's name check, so it is reported as not disabled.
        const username = parseDatabaseConnectionUrl(teamLogin).username ?? '';
        const { providerEndpoint } = record;
        const suffix = providerEndpoint?.loginUsernameSuffix;
        const role = suffix && username.endsWith(suffix) ? username.slice(0, -suffix.length) : username;
        notDisabled = { ...notDisabled, statement: planDatabaseReadRoleRetirement(record.engine === 'mysql' ? 'mysql' : 'postgresql', role) };
        const ownerLogin = await services.secrets.readSavedSecret(record.savedSecretRef, { signal });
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

async function createTeamReadLogin(record: DatabaseConnectionV1, context: PluginInvocationContext): Promise<ShareableLogin> {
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
        return {
            connectionString: withDatabaseConnectionLogin(providerEndpoint?.connectionString ?? ownerLogin, username, setup.password),
            ...(setup.omittedSchemas ? { omittedSchemas: setup.omittedSchemas } : {}),
        };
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
    resultSchema: DatabaseConnectionShareReadOnlyResultSchema,
    async run(raw: JsonValue, context: PluginInvocationContext) {
        const input = raw as ReturnType<typeof connectionTeamInput.parse>;
        const owned = await ownedConnection(input.target, context);
        const { signal, services: { secrets } } = context;
        const { teamReadSecretRef } = owned.row.value;
        // Another Team reads with the login the first one has, so Stop sharing still turns off one login for all of them.
        if (teamReadSecretRef) {
            return shareLoginWithTeams(owned, input, context, { field: 'teamReadSecretRef',
                async read() {
                    const connectionString = await secrets.readSavedSecret(teamReadSecretRef, { signal });
                    return { connectionString };
                } });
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
    const capabilities = databaseEngineCapabilities(connection.engine, context.databaseEngines);
    const descriptor: DatabaseDescriptorV1 = {
        target, label: found?.databaseName ?? found?.endpointLabel ?? connection.engine, engine: connection.engine,
        origin: { label: 'One-time connection' },
        capabilities: [...capabilities],
        placement, access: summarizeDatabaseAccessV1({ person: { mayWrite: databaseEngineMayWrite(capabilities), editingOff: false },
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
