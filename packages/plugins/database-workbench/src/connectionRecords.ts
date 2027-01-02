import { DATABASE_CONNECTION_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { computeSha256HexDigest, createCanonicalJsonSigningInput, DeploymentDatabaseEndpointV1Schema, isPluginError, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { decideDatabaseAccessV1, resolveDatabaseRequesterKindV1, summarizeDatabaseAccessV1 } from '@happier-dev/databases/access';
import { DatabaseConnectionSavedSecretReadResultV1Schema } from '@happier-dev/database-protocol';
import type { PluginDynamicResourceInvocationOptionsV1 } from '@happier-dev/plugin-sdk/resources';
import { defineAccountCollection, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import {
    databaseAccessRefusalMessageV1, DatabaseAgentAccessV1Schema, DatabaseConnectionRefV1Schema, DatabaseEngineIdV1Schema, DatabaseTargetsConnectScopeV1Schema,
    type DatabaseAgentAccessV1, type DatabaseDescriptorV1, type DatabaseManagedDeploymentTargetV1, type DatabaseOperationClassV1, type DatabaseRequesterKindV1,
    type DatabaseTargetV1, type DatabaseTargetsListResultV1,
} from '@happier-dev/plugin-sdk/database';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, parseSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage, type PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { AccountDataContext } from './accountDataContext.js';
import { databaseEngineCapabilities, databaseEngineMayWrite } from './capabilities.js';
import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';
import { isOneTimeConnectionTarget, ONE_TIME_CONNECTION_AGENT_ACCESS } from './targetIdentity.js';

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

export type ConnectionOrigin = NonNullable<DatabaseConnectionV1['originScope']>;

type OriginMachine = NonNullable<DatabaseConnectionV1['originMachine']>;

/** A caller may know its Home by a local name; a saved connection carries the Home's own identity. */
export function connectionScopeForSave(scope: ConnectionOrigin, serverIdentityId: string | undefined): ConnectionOrigin {
    return scope.kind === 'machine' && serverIdentityId ? { ...scope, serverId: serverIdentityId } : scope;
}

/** Where a connection runs: its checkout's Machine, or the Machine it was made on. */
export function originPlacement(scope: ConnectionOrigin | undefined, originMachine: OriginMachine | undefined): Omit<DatabaseDescriptorV1['placement'], 'accountId'> | undefined {
    if (scope?.kind === 'machine') return originMachine && { serverId: scope.serverId, ...originMachine };
    if (scope?.kind !== 'worktree') return undefined;
    const machine = scope.workspace.kind === 'managed' ? scope.workspace.controller : scope.workspace;
    return { serverId: scope.workspace.serverId, machineId: machine.machineId, installationId: scope.installationId };
}

/** A connection made without a checkout belongs to the computer that reaches the database. */
export function connectionOriginMachine(scope: ConnectionOrigin, host: OriginMachine | undefined): OriginMachine | undefined {
    return scope.kind === 'machine' && host ? { machineId: host.machineId, installationId: host.installationId } : undefined;
}

export function databaseConnectionId(scope: ConnectionOrigin, savedSecretRef: string, target?: DatabaseManagedDeploymentTargetV1, originMachine?: OriginMachine): string {
    return computeSha256HexDigest(createCanonicalJsonSigningInput({ scope, savedSecretRef, ...(target ? { target } : {}), ...(originMachine ? { originMachine } : {}) }));
}

export function requireDatabaseConnectionCollection(context: AccountDataContext): ConnectionCollection {
    return requireAccountStorage(context, { code: 'database_target_unavailable', message: 'Database connection storage is unavailable.' }).collection(databaseConnections);
}

export function sharedConnectionPrincipals({ grants }: Awaited<ReturnType<ConnectionCollection['sharing']['listGrants']>>) {
    return grants.flatMap(({ principal }) => principal.kind === 'account' ? [] : [principal]);
}


export async function ownedConnection(ref: DatabaseConnectionRefV1, context: AccountDataContext) {
    const collection = requireDatabaseConnectionCollection(context);
    const row = await collection.get(ref.connectionId, { signal: context.signal });
    if (!row || row.value.ownerAccountId !== ref.ownerAccountId) throw new PluginError({ code: 'database_target_unavailable' });
    return { collection, row };
}

export const connectionAdministration = {
    hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
    execution: { target: 'daemon' }, scopes: ['global'], surfaces: ['ui', 'cli', 'plugin'],
} as const;

export const readConnectionSavedSecretAction = {
    ...connectionAdministration,
    title: { key: 'plugins.database.actions.connections.read-personal-secret', fallback: 'Read the connection’s Saved Secret reference' }, dangerLevel: 'safe', readOnly: true, personOnly: true,
    inputSchema: DatabaseConnectionRefV1Schema,
    resultSchema: DatabaseConnectionSavedSecretReadResultV1Schema,
    async run(input: JsonValue, context: AccountDataContext) {
        const { collection, row } = await ownedConnection(input as DatabaseConnectionRefV1, context);
        const { label, engine, savedSecretRef, teamReadSecretRef } = row.value;
        const principals = sharedConnectionPrincipals(await collection.sharing.listGrants(row.rowId, { signal: context.signal }));
        const teamIds = principals.filter(principal => principal.kind === 'team').map(principal => principal.teamId);
        const groups = principals.filter(principal => principal.kind === 'group');
        const ref = parseSavedSecretRefV1(savedSecretRef);
        return { label, engine, ...(ref.kind === 'personal' ? { secretId: ref.personalId } : { sharedSecretRef: savedSecretRef }),
            ...(teamReadSecretRef ? { teamReadSecretRef } : {}),
            teamIds, ...(groups.length ? { groups } : {}) };
    },
} satisfies PluginActionDefinition;

export type ConnectionResolution = Pick<PluginDynamicResourceInvocationOptionsV1,
    'requesterAccount' | 'chosenMachine' | 'authority' | 'agentCaller' | 'databaseEngines' | 'signal'> & {
    accountStorage?: PluginAccountStorageScope;
};

export function connectionActionContext(context: AccountDataContext): ConnectionResolution {
    return { ...context, accountStorage: context.services.storage.account, databaseEngines: context.services.databaseEngines };
}

function connectionCollection(storage?: PluginAccountStorageScope): ConnectionCollection {
    if (!storage) throw new PluginError({ code: 'database_target_unavailable' });
    return storage.collection(databaseConnections);
}

function connectionAccess(record: DatabaseConnectionV1, requester: DatabaseRequesterKindV1, mayWrite: boolean, context: ConnectionResolution) {
    const capabilities = databaseEngineCapabilities(record.engine, context.databaseEngines);
    // An Account catalogue cannot read Machine declarations. The Machine supplies them when the target is opened.
    const hasDeclaration = context.databaseEngines !== undefined || capabilities.some(capability => capability.available);
    return { capabilities, hasDeclaration, facts: { person: { mayWrite: mayWrite && (!hasDeclaration || databaseEngineMayWrite(capabilities)),
        editingOff: false }, agentAccess: record.agentAccess, requester } };
}

export function projectConnectionDescriptor(record: DatabaseConnectionV1, context: ConnectionResolution, mayWrite: boolean): DatabaseDescriptorV1 {
    const descriptor = readConnectionDescriptor(record, context, mayWrite);
    if (!descriptor) throw new PluginError({ code: 'database_target_unavailable' });
    return descriptor;
}

/** The owner's connection runs where it was made. A teammate holds the shared login, so it runs on the Machine they use. */
export function connectionPlacement(record: DatabaseConnectionV1, { requesterAccount, chosenMachine }: ConnectionResolution) {
    const origin = originPlacement(record.originScope, record.originMachine);
    if (!origin || requesterAccount?.accountId === record.ownerAccountId) return origin;
    return chosenMachine && { serverId: origin.serverId, machineId: chosenMachine.machineId, installationId: chosenMachine.installationId };
}

function readConnectionDescriptor(record: DatabaseConnectionV1, context: ConnectionResolution, mayWrite: boolean): DatabaseDescriptorV1 | undefined {
    const requester = resolveDatabaseRequesterKindV1(context);
    const placement = connectionPlacement(record, context);
    if (!requester || !placement) return undefined;
    const { capabilities, hasDeclaration, facts } = connectionAccess(record, requester, mayWrite, context);
    return {
        target: { kind: 'connection', ownerAccountId: record.ownerAccountId, connectionId: record.connectionId },
        label: record.label, engine: record.engine, origin: { label: 'Saved connection' },
        ...(record.providerEndpoint?.trust === 'encrypted_unverified' ? { endpointTrust: record.providerEndpoint.trust } : {}),
        capabilities: [...capabilities],
        placement: { accountId: record.ownerAccountId, ...placement },
        ...(hasDeclaration ? { access: summarizeDatabaseAccessV1(facts) } : {}),
    };
}

export async function listDatabaseConnectionDescriptors(
    { accountId, teamId, projectKey, cursor, origin }: Readonly<{
        accountId: string; teamId?: string; projectKey?: string; cursor?: string; origin?: string;
    }>,
    context: AccountDataContext,
) {
    const audience: ConnectionAudience = teamId ? { kind: 'team', teamId } : { kind: 'account', ownerAccountId: accountId };
    const page = await listDatabaseConnectionPage(requireDatabaseConnectionCollection(context), { audience, projectKey, cursor }, context.signal);
    const connectionContext = connectionActionContext(context);
    const reportUnavailable = ({ ownerAccountId, rowId }: { ownerAccountId: string; rowId: string }) =>
        context.services.logger?.diagnostic({
            severity: 'warning', code: 'database_target_unavailable', details: { ownerAccountId, rowId },
        });
    const unavailable = 'identities' in page ? page.identities ?? [] : [];
    unavailable.forEach(reportUnavailable);
    const targets = page.rows.flatMap(row => {
        const ownerAccountId = 'ownerAccountId' in row ? row.ownerAccountId : accountId;
        const value = row.value;
        if (origin && (!value.originScope || createCanonicalJsonSigningInput(value.originScope) !== origin)) return [];
        const descriptor = value.ownerAccountId === ownerAccountId && value.connectionId === row.rowId
            ? readConnectionDescriptor({ ...value, ownerAccountId, connectionId: row.rowId }, connectionContext, !teamId)
            : undefined;
        if (descriptor) return [descriptor];
        reportUnavailable({ ownerAccountId, rowId: row.rowId });
        return [];
    });
    return {
        targets,
        completeness: unavailable.length > 0 ? { complete: false as const, reason: 'transport_unproven' as const }
            : page.nextCursor ? { complete: false as const, reason: 'page' as const } : { complete: true as const },
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    };
}

type CheckoutConnectionReadFailure = 'requester_account_material_unavailable' | 'plugin_account_storage_unavailable' | 'transport_unproven';

/** A checkout list has no continuation: visit the indexed project pages to find every exact origin. */
export async function listCheckoutDatabaseConnections(
    scope: Extract<ConnectionOrigin, { kind: 'worktree' }>, context: AccountDataContext,
): Promise<Pick<DatabaseTargetsListResultV1, 'targets' | 'completeness'> & { unavailableReason?: CheckoutConnectionReadFailure }> {
    if (!context.services.storage.account) return { targets: [], completeness: { complete: false, reason: 'transport_unproven' },
        unavailableReason: 'plugin_account_storage_unavailable' };
    const origin = createCanonicalJsonSigningInput(scope);
    const targets: DatabaseDescriptorV1[] = [];
    let cursor: string | undefined;
    let unavailableReason: CheckoutConnectionReadFailure | undefined;
    try {
        do {
            const page = await listDatabaseConnectionDescriptors({ accountId: scope.accountId, projectKey: scope.projectKey, origin, cursor }, context);
            targets.push(...page.targets);
            if (!page.completeness.complete && page.completeness.reason !== 'page') unavailableReason = 'transport_unproven';
            cursor = page.nextCursor;
        } while (cursor);
    } catch (error) {
        if (!isPluginError(error) || (error.code !== 'requester_account_material_unavailable'
            && error.code !== 'plugin_account_storage_unavailable')) throw error;
        unavailableReason = error.code;
    }
    return unavailableReason ? { targets, completeness: { complete: false, reason: 'transport_unproven' }, unavailableReason }
        : { targets, completeness: { complete: true } };
}

async function readSavedConnectionRow(target: DatabaseConnectionRefV1, accountId: string, context: ConnectionResolution) {
    const collection = connectionCollection(context.accountStorage);
    const owned = target.ownerAccountId === accountId;
    const row = owned ? await collection.get(target.connectionId, { signal: context.signal })
        : await collection.sharing.get({ ownerAccountId: target.ownerAccountId, rowId: target.connectionId }, { signal: context.signal })
            .catch((error: unknown): never => {
                // The Home gives the same answer for a connection that is gone and one that was never shared.
                if (!isPluginError(error) || error.code !== 'collection_unavailable') throw error;
                throw new PluginError({ code: 'database_connection_not_shared',
                    message: 'You don’t have access to the database behind this. Ask its owner to share the connection with you.' }, { cause: error });
            });
    if (!row) return undefined;
    if (row.value.ownerAccountId !== target.ownerAccountId) throw new PluginError({ code: 'database_target_unavailable' });
    return { row, owned };
}

/** A shared login runs on the requester's chosen Machine and has no fixed placement. */
export async function readSavedConnectionPlacement(ref: DatabaseConnectionRefV1, context: AccountDataContext) {
    const accountId = context.requesterAccount?.accountId;
    if (!accountId) throw new PluginError({ code: 'database_target_unavailable' });
    const connection = connectionActionContext(context);
    const admitted = await readSavedConnectionRow(ref, accountId, connection);
    if (!admitted) throw new PluginError({ code: 'database_target_unavailable' });
    const { row, owned } = admitted;
    if (!owned) return null;
    const placement = connectionPlacement(row.value, connection);
    if (!placement) throw new PluginError({ code: 'database_target_unavailable' });
    const { machineId, installationId } = placement;
    return { machineId, installationId };
}

export async function admitConnection(target: DatabaseTargetV1, access: DatabaseOperationClassV1, context: ConnectionResolution) {
    const admitted = await findAdmittedConnection(target, access, context);
    if (!admitted) throw new PluginError({ code: 'database_target_unavailable' });
    return admitted;
}

/** An owned collection read can confirm absence; shared collection reads can only refuse. */
export async function findAdmittedConnection(target: DatabaseTargetV1, access: DatabaseOperationClassV1, context: ConnectionResolution) {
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
    const admitted = await readSavedConnectionRow(target, accountId, context);
    if (!admitted) return undefined;
    const { row, owned } = admitted;
    const level = 'access' in row ? row.access : 'owner';
    const mayWrite = level === 'owner' || level === 'edit' || level === 'admin';
    const { facts } = connectionAccess(row.value, requester, mayWrite, context);
    const decision = decideDatabaseAccessV1({ ...facts, operation: access });
    if (!decision.ok) throw new PluginError({ code: decision.refusal, message: databaseAccessRefusalMessageV1(decision.refusal) });
    // Team members read through the shared read-only login whenever the owner shared one.
    const savedSecretRef = owned ? row.value.savedSecretRef : row.value.teamReadSecretRef ?? row.value.savedSecretRef;
    return { value: row.value, facts, agentAccess: row.value.agentAccess, savedSecretRef, canSetAgentAccess: owned };
}

export async function updateConnectionAccess(ref: DatabaseConnectionRefV1, agentAccess: DatabaseAgentAccessV1, context: AccountDataContext) {
    const { collection, row } = await ownedConnection(ref, context);
    if (row.value.agentAccess !== agentAccess) {
        await collection.put({ ...row.value, agentAccess }, { expectedRevision: row.revision, signal: context.signal });
    }
    return agentAccess;
}
