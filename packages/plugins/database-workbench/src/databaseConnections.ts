import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
    DatabaseReadRoleError, generateDatabaseReadRoleName, planDatabaseReadRoleRetirement, summarizeDatabaseAccessV1, type DatabaseReadRoleFailure,
    builtinDatabaseConnectionEngine, parseDatabaseConnectionUrl, withDatabaseConnectionLogin, type DatabaseReadRoleConnection,
} from '@happier-dev/databases';
import {
    databasePreparedReadOnlyRoleV1, DatabaseConnectionPreparedReadOnlyResultV1Schema, DatabaseConnectionProvisionReadOnlyInputV1Schema, DatabaseTeamLoginRetirementV1Schema, type DatabaseTargetsForgetResultV1, type DatabaseTeamLoginRetirementV1,
} from '@happier-dev/database-protocol';
import { parseSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import type {
    DatabaseAgentAccessV1, DatabaseDescribeInputV1, DatabaseDescriptorV1, DatabaseManagedDeploymentTargetV1, DatabaseOperationClassV1, DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { databaseEngineCapabilities, databaseEngineMayWrite } from './capabilities.js';
import {
    admitConnection, connectionAdministration, connectionOriginMachine, connectionScopeForSave, DatabaseConnectionRefV1Schema, databaseConnectionId,
    originPlacement, ownedConnection, projectConnectionDescriptor, requireDatabaseConnectionCollection, sharedConnectionPrincipals,
    type ConnectionOrigin, type ConnectionResolution, type DatabaseConnectionRefV1, type DatabaseConnectionV1,
} from './connectionRecords.js';
import { findDatabaseConnectionDescriptor, openDatabaseConnection } from './connection.js';
import { isPluginError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { connectionReadShareInput, existingLoginReview, saveConnectionLogin, saveExistingConnectionLogin, shareLoginWithAudience, type ShareableLogin } from './shareConnectionLogin.js';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { DatabaseConnectionShareReadOnlyResultSchema } from './databaseConnectionShareResult.js';

import {
    isPresentReadOnlySetup, ownedPreparedReadOnlyConnection, readOnlyTeamShareReview, refuseNonPersonReadOnlySetup,
} from './connectionReadOnlyShare.js';

import { ONE_TIME_CONNECTION_AGENT_ACCESS } from './targetIdentity.js';

export * from './connectionRecords.js';

const text = defineProtocolString({ minLength: 1 });
const closed = { policy: 'closed' } as const;
export async function connectDatabasePrivately(input: Readonly<{
    scope: ConnectionOrigin; savedSecretRef: string; label?: string; agentAccess?: DatabaseAgentAccessV1; target?: DatabaseManagedDeploymentTargetV1;
}>, context: PluginInvocationContext): Promise<DatabaseConnectionV1> {
    const { target } = input;
    const ownerAccountId = context.requesterAccount?.accountId;
    const host = context.chosenMachine;
    if (input.scope.kind === 'environment' || !ownerAccountId || input.scope.accountId !== ownerAccountId) {
        throw new PluginError({
            code: 'database_target_unavailable',
            message: 'Happier couldn’t verify the Account for this connection. Reopen the page from its Account and try again.',
        });
    }
    const scope = connectionScopeForSave(input.scope, host?.serverIdentityId);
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
        && sharedConnectionPrincipals(await collection.sharing.listGrants(connectionId, { signal })).length > 0;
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

export const saveDatabaseConnectionForTeamAction = {
    ...connectionAdministration, changesAccount: true,
    ...existingLoginReview,
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    run: saveExistingConnectionLogin,
} satisfies PluginActionDefinition;

const refuseReadOnlyShare = (effectAttempted?: false): never => {
    throw new PluginError({ code: 'database_read_only_share_unsupported', effectAttempted,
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
async function retireTeamReadLogin(record: DatabaseConnectionV1, login: string | Readonly<{ role: string }>,
    context: PluginInvocationContext, preparedRole?: string): Promise<DatabaseTeamLoginRetirementV1> {
    const { signal, services } = context;
    let notDisabled: DatabaseTeamLoginRetirementV1 = { status: 'not_disabled', code: 'database_team_login_not_disabled' };
    try {
        const { providerEndpoint } = record;
        let role: string;
        if (typeof login === 'string') {
            const teamLogin = await services.secrets.readSavedSecret(login, { signal });
            // A login without a name fails the read-role owner's name check.
            const username = parseDatabaseConnectionUrl(teamLogin).username ?? '';
            const suffix = providerEndpoint?.loginUsernameSuffix;
            role = suffix && username.endsWith(suffix) ? username.slice(0, -suffix.length) : username;
        } else {
            role = login.role;
        }
        const options = typeof login !== 'string' || role === preparedRole ? { remove: true as const } : undefined;
        notDisabled = { ...notDisabled, statement: planDatabaseReadRoleRetirement(record.engine === 'mysql' ? 'mysql' : 'postgresql', role, options) };
        const ownerLogin = await services.secrets.readSavedSecret(record.savedSecretRef, { signal });
        const writer = await openDatabaseConnection({ connectionString: ownerLogin, access: 'write', signal,
            databaseEngines: services.databaseEngines, providerEndpoint });
        try {
            const retired = await readRoleAdministration(writer)?.retireReadRole(role, signal, options);
            return retired?.ok ? { status: 'disabled' } : notDisabled;
        } finally {
            await writer.close().catch(() => {});
        }
    } catch {
        // Native database exceptions may contain login material; the typed outcome names the next step.
        if (typeof login === 'string') signal.throwIfAborted();
        return notDisabled;
    }
}

async function createTeamReadLogin(record: DatabaseConnectionV1, context: PluginInvocationContext): Promise<ShareableLogin & Readonly<{ role: string }>> {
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
            role: plan.role,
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
    ...readOnlyTeamShareReview,
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    inputSchema: connectionReadShareInput,
    resultSchema: DatabaseConnectionShareReadOnlyResultSchema,
    async run(raw: JsonValue, context: PluginInvocationContext) {
        const input = connectionReadShareInput.parse(raw);
        const owned = await ownedConnection(input.target, context);
        const { signal, services: { secrets } } = context;
        const { teamReadSecretRef } = owned.row.value;
        if (!teamReadSecretRef && !isPresentReadOnlySetup(context)) return refuseNonPersonReadOnlySetup();
        let created: Awaited<ReturnType<typeof createTeamReadLogin>> | undefined;
        let sharedRef: string | undefined;
        try {
            return await shareLoginWithAudience(owned, input.audience, context, { field: 'teamReadSecretRef', async save(existingReaders) {
                if (teamReadSecretRef) {
                    if (!existingReaders.length) throw new PluginError({ code: 'database_connection_already_shared' });
                    const connectionString = await secrets.readSavedSecret(teamReadSecretRef, { signal });
                    return saveConnectionLogin(owned.row.value.label, input, context, { connectionString });
                }
                created = await createTeamReadLogin(owned.row.value, context);
                const saved = await saveConnectionLogin(owned.row.value.label, input, context, created);
                sharedRef = saved.ref;
                return saved;
            } });
        } catch (error) {
            if (!created) throw error;
            // A canceled share still has to take away the login that was already created.
            const cleanupSignal = new AbortController().signal;
            const teamLogin = await retireTeamReadLogin(owned.row.value, { role: created.role }, { ...context, signal: cleanupSignal });
            let unlinkFailed = false;
            if (sharedRef && teamLogin.status === 'disabled') {
                try {
                    const row = await owned.collection.get(owned.row.rowId, { signal: cleanupSignal });
                    if (row?.value.teamReadSecretRef === sharedRef) {
                        const { teamReadSecretRef: _retired, ...kept } = row.value;
                        await owned.collection.put(kept, { expectedRevision: row.revision, signal: cleanupSignal });
                    }
                } catch {
                    unlinkFailed = true;
                }
            }
            const failure = isPluginError(error) ? error.data
                : { code: readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'action_failed', details: undefined };
            if (teamLogin.status === 'disabled' && !unlinkFailed) throw new PluginError({ ...failure, effectAttempted: true });
            const { details } = failure;
            throw new PluginError({ ...failure, effectAttempted: true,
                details: { ...(details !== null && typeof details === 'object' && !Array.isArray(details) ? details
                    : details === undefined ? {} : { shareFailureDetails: details }),
                    ...(teamLogin.status === 'not_disabled' ? { teamLogin } : {}),
                    ...(unlinkFailed ? { unlinkFailed: true } : {}) },
            });
        }
    },
} satisfies PluginActionDefinition;

/** The App holds the login; this Machine applies its exact role and grants with the connection owner's login. */
export const provisionDatabaseConnectionReadOnlyAction = {
    ...connectionAdministration,
    title: readOnlyTeamShareReview.title,
    dangerLevel: 'writesRemote',
    confirmation: {
        title: { key: 'plugins.database.connect.provisionReadOnlyTitle', fallback: 'Set up the prepared read-only database login?' },
        body: { key: 'plugins.database.connect.provisionReadOnlyBody', fallback: 'Workbench applies the database permissions for the prepared login.' },
    },
    surfaces: ['ui', 'cli', 'plugin'],
    personOnly: true,
    inputSchema: DatabaseConnectionProvisionReadOnlyInputV1Schema,
    resultSchema: DatabaseConnectionPreparedReadOnlyResultV1Schema,
    async run(raw: JsonValue, context: PluginInvocationContext) {
        const input = DatabaseConnectionProvisionReadOnlyInputV1Schema.parse(raw);
        if (!isPresentReadOnlySetup(context) || (context.surface !== 'ui' && context.surface !== 'cli')) {
            return refuseNonPersonReadOnlySetup();
        }
        const { signal, services } = context;
        let writeStarted = false;
        try {
            const { row: { value } } = await ownedPreparedReadOnlyConnection(input, context);
            const ref = parseSavedSecretRefV1(input.savedSecretRef);
            if (ref.kind !== 'shared_resource') throw new PluginError({ code: 'database_target_unavailable' });
            const role = databasePreparedReadOnlyRoleV1(ref.resourceId);
            if (input.retire) {
                writeStarted = true;
                const retired = await retireTeamReadLogin(value, input.savedSecretRef, context, role);
                if (retired.status !== 'disabled') throw new PluginError({ code: retired.code });
                return { ok: true as const };
            }
            const { providerEndpoint } = value;
            // A bare MySQL URL carries no TLS declaration, and the engine's read-only login requires TLS.
            if (value.engine === 'mysql' && !providerEndpoint) return refuseReadOnlyShare(false);
            const ownerLogin = await services.secrets.readSavedSecret(value.savedSecretRef, { signal });
            const candidate = await services.secrets.readSavedSecret(input.savedSecretRef, { signal });
            const { username, password } = parseDatabaseConnectionUrl(candidate);
            const suffix = providerEndpoint?.loginUsernameSuffix ?? '';
            if (username !== role + suffix || !password
                || candidate !== withDatabaseConnectionLogin(providerEndpoint?.connectionString ?? ownerLogin, username, password)) {
                throw new PluginError({ code: 'database_read_role_invalid' });
            }
            const writer = await openDatabaseConnection({ connectionString: ownerLogin, access: 'write', signal,
                databaseEngines: services.databaseEngines, providerEndpoint });
            try {
                const administration = readRoleAdministration(writer);
                if (typeof administration?.setupExactReadRole !== 'function') return refuseReadOnlyShare(false);
                const plan = await administration.prepareReadRole(role, signal);
                writeStarted = true;
                const result = await administration.setupExactReadRole(plan, { username, password }, signal);
                if (!result.ok) throw new PluginError({ ...readOnlySetupFailure(result), effectAttempted: result.effectAttempted });
                return { ok: true as const, ...(result.omittedSchemas?.length ? { omittedSchemas: [...result.omittedSchemas] } : {}) };
            } finally {
                await writer.close().catch(error => services.logger.warn('Database connection cleanup failed', {
                    code: isPluginError(error) ? error.code : 'action_failed',
                }));
            }
        } catch (error) {
            if (isPluginError(error)) throw new PluginError({ ...error.data, ...(!writeStarted ? { effectAttempted: false } : {}) });
            // Native errors may carry login material. Only publish the read-role owner's bounded diagnostic.
            const failure = error instanceof DatabaseReadRoleError ? error.failure : undefined;
            throw new PluginError({ ...readOnlySetupFailure(failure),
                ...(!writeStarted ? { effectAttempted: false } : {}) });
        }
    },
} satisfies PluginActionDefinition;

function readOnlySetupFailure(failure: DatabaseReadRoleFailure | undefined) {
    const code = failure?.code ?? 'database_read_role_setup_failed';
    const cause = failure?.cause;
    return { code, ...(cause ? { failureCause: {
        phase: 'database.read_role.setup', errorClass: 'Error' as const, errorCode: code,
        httpStatus: null, nativeErrorCode: cause.code,
    } } : {}) };
}

export const unshareDatabaseConnectionAction = {
    ...connectionAdministration, changesAccount: true,
    title: { key: 'plugins.database.connect.stopSharingAccess', fallback: 'Stop sharing this connection' }, dangerLevel: 'writesRemote',
    surfaces: ['ui', 'cli', 'plugin', 'agent', 'mcp'],
    confirmation: {
        title: { key: 'plugins.database.connect.stopSharingAccessQuestion', fallback: 'Stop sharing this connection?' },
        body: { key: 'plugins.database.connect.stopSharingAccessReviewBody', fallback: 'Every Team and Group loses the connection. If you shared a read-only login, the database stops accepting it.' },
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
        await collection.sharing.revokeTeamGrants([row.rowId], { signal });
        const sharedSecretRef = teamReadSecretRef ??
            (parseSavedSecretRefV1(kept.savedSecretRef).kind === 'shared_resource' ? kept.savedSecretRef : undefined);
        return { ok: true as const, ...(sharedSecretRef ? { sharedSecretRef, ...(teamLogin ? { teamLogin } : {}) } : {}) };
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

type SavedConnectionAdmission = Extract<Awaited<ReturnType<typeof admitConnection>>, { value: DatabaseConnectionV1 }>;
type ConnectionLoginContext = ConnectionResolution & { secrets: Pick<SecretsService, 'readSavedSecret'> };

export async function admitSavedConnectionLogin(
    { value, facts, savedSecretRef }: SavedConnectionAdmission,
    context: ConnectionLoginContext,
) {
    const descriptor = projectConnectionDescriptor(value, context, facts.person.mayWrite);
    const { chosenMachine } = context;
    const { machineId, installationId } = descriptor.placement;
    if (!chosenMachine) throw new PluginError({ code: 'database_target_unavailable' });
    if (chosenMachine.machineId !== machineId) {
        throw new PluginError({
            code: 'database_connection_wrong_machine',
            effectAttempted: false,
            message: context.agentCaller ? 'This database is saved on another computer. The Session must run there.'
                : 'This database is saved on another computer. Choose that computer to open it.',
            ...(context.agentCaller ? { details: { machineId } } : {}),
        });
    }
    if (chosenMachine.installationId !== installationId) {
        throw new PluginError({
            code: 'database_connection_wrong_installation',
            effectAttempted: false,
            message: 'This database is saved under a different installation on this computer.',
        });
    }
    const connectionString = await context.secrets.readSavedSecret(savedSecretRef, { signal: context.signal });
    // Without one, the PostgreSQL driver sends the password this Machine keeps for itself to the owner's server.
    if (builtinDatabaseConnectionEngine(connectionString) === 'postgresql' && context.requesterAccount?.accountId !== value.ownerAccountId
        && !parseDatabaseConnectionUrl(connectionString).password) {
        throw new PluginError({ code: 'database_shared_login_password_missing',
            message: 'This shared connection has no password. Ask its owner to share a login that has one.' });
    }
    return { descriptor, connectionString };
}

export async function resolveConnection(target: DatabaseTargetV1, access: DatabaseOperationClassV1,
    context: ConnectionLoginContext, oneTime?: DatabaseOneTimeConnectionV1, verify?: true) {
    const admitted = await admitConnection(target, access, context);
    if (!admitted.value) return openOneTimeConnection(target as Extract<DatabaseTargetV1, { kind: 'connection' }>, access, oneTime, context, verify);
    const { descriptor, connectionString } = await admitSavedConnectionLogin(admitted, context);
    const connection = await openDatabaseConnection({ connectionString, access, databaseEngines: context.databaseEngines,
        signal: context.signal, providerEndpoint: admitted.value.providerEndpoint });
    const { databaseName, engineVersion } = connection;
    return { descriptor: { ...descriptor, ...(databaseName ? { databaseName } : {}),
        ...(engineVersion ? { engineVersion } : {}) }, connection };
}
