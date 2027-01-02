import { DatabaseConnectionSharedLoginInputV1Schema, DatabaseConnectionShareReadOnlyLoginInputV1Schema, databaseConnectionReadSharePrincipals, sameDatabaseConnectionSharePrincipal, type DatabaseConnectionSharePrincipalV1 } from '@happier-dev/database-protocol';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { defineProtocolLiteral, defineProtocolObject, savedSecretGrantIdsFromPrincipals } from '@happier-dev/plugin-sdk/protocol';
import { ownedConnection, sharedConnectionPrincipals, type DatabaseConnectionV1 } from './connectionRecords.js';
import type { AccountDataContext } from './accountDataContext.js';

const closed = { policy: 'closed' } as const;

export const connectionTeamInput = DatabaseConnectionSharedLoginInputV1Schema;
export const connectionReadShareInput = DatabaseConnectionShareReadOnlyLoginInputV1Schema;
/** A Team reads through its read-only login first, so another share would hand over a login the Team does not use. */
function requireNoTeamReadLogin(connection: DatabaseConnectionV1): void {
    if (!connection.teamReadSecretRef) return;
    throw new PluginError({ code: 'database_connection_already_shared',
        message: 'This connection is already shared read-only. Stop sharing it before you share it again.' });
}

type OwnedConnection = Awaited<ReturnType<typeof ownedConnection>>;
export type ShareableLogin = Readonly<{ connectionString: string; omittedSchemas?: readonly string[] }>;

export async function saveConnectionLogin(label: string, input: ReturnType<typeof connectionReadShareInput.parse>,
    context: Readonly<{ signal: AbortSignal; services: Readonly<{ secrets: SecretsService }> }>,
    login: ShareableLogin) {
    const bytes = new TextEncoder().encode(login.connectionString);
    try {
        const { teamGrants, groupGrants } = savedSecretGrantIdsFromPrincipals(databaseConnectionReadSharePrincipals(input.audience));
        const { ref } = await context.services.secrets.saveShared(input.id,
            { bytes, label, audience: { ...(teamGrants.length ? { teamGrants } : {}), ...(groupGrants.length ? { groupGrants } : {}) } }, { signal: context.signal });
        return { ref, ...(login.omittedSchemas ? { omittedSchemas: login.omittedSchemas } : {}) };
    } catch (error) {
        if (isPluginError(error) && error.code === 'forbidden') {
            throw new PluginError({ ...error.data, failureCause: projectActionFailureCauseV1(error, 'database.share_login_save') });
        }
        throw error;
    } finally {
        bytes.fill(0);
    }
}

/** Link the login before publishing collection access. Keep the admitted readers when adding another. */
export async function shareLoginWithAudience({ collection, row }: OwnedConnection, audience: Parameters<typeof databaseConnectionReadSharePrincipals>[0],
    { signal }: Readonly<{ signal: AbortSignal }>, login: Readonly<{
        field: 'savedSecretRef' | 'teamReadSecretRef';
        save(existingReaders: readonly DatabaseConnectionSharePrincipalV1[]): Promise<Readonly<{ ref: string; unlinkedRevision?: number; omittedSchemas?: readonly string[] }>>;
        publish?(ref: string, readers: readonly DatabaseConnectionSharePrincipalV1[]): Promise<unknown>;
    }>) {
    const requested = databaseConnectionReadSharePrincipals(audience);
    const readers = sharedConnectionPrincipals(await collection.sharing.listGrants(row.rowId, { signal }));
    if (readers.some(reader => !requested.some(principal => sameDatabaseConnectionSharePrincipal(reader, principal)))) {
        const { teamGrants: teamIds, groupGrants: groupIds } = savedSecretGrantIdsFromPrincipals(readers);
        throw new PluginError({ code: 'database_connection_already_shared', details: { teamIds, ...(groupIds.length ? { groupIds } : {}) },
            message: 'This connection is already shared. Include everyone it is shared with.' });
    }
    const unfinished = (shareStage: 'link' | 'grants', error: unknown) => {
        const failure = isPluginError(error) ? error.data
            : { code: readUnexpectedActionErrorDiagnosticV1(error).errorCode ?? 'action_failed', details: undefined };
        const { details } = failure;
        return new PluginError({ ...failure, effectAttempted: true, details: {
            ...(details !== null && typeof details === 'object' && !Array.isArray(details) ? details : details === undefined ? {} : { causeDetails: details }),
            shareStage,
        } });
    };
    const shared = await login.save(readers);
    let revision = shared.unlinkedRevision ?? row.revision;
    try {
        if (shared.unlinkedRevision !== undefined || row.value[login.field] !== shared.ref) {
            const linked = await collection.put({ ...row.value, [login.field]: shared.ref }, { expectedRevision: revision, signal });
            revision = linked.revision;
        }
    } catch (error) {
        throw unfinished('link', error);
    }
    let grantFailure: { error: unknown } | undefined;
    try {
        for (const principal of requested) {
            if (readers.some(reader => sameDatabaseConnectionSharePrincipal(reader, principal))) continue;
            const grant = await collection.sharing.setGrant(row.rowId,
                { principal, accessLevel: 'view', expectedRevision: revision, preserveHigherAccess: true }, { signal });
            revision = grant.revision ?? revision;
            readers.push(principal);
        }
    } catch (error) {
        grantFailure = { error };
    }
    try {
        if (readers.length) await login.publish?.(shared.ref, readers);
    } catch (error) {
        if (!grantFailure) throw unfinished('grants', error);
    }
    if (grantFailure) throw unfinished('grants', grantFailure.error);
    return { ok: true as const, ...(shared.omittedSchemas ? { omittedSchemas: shared.omittedSchemas } : {}) };
}

export const existingLoginReview = {
    title: { key: 'plugins.database.actions.connections.save-for-team', fallback: 'Save connection for Team' }, dangerLevel: 'writesRemote',
    confirmation: {
        title: { key: 'plugins.databaseWorkbench.text.shareTheDatabaseLoginAndItsCurrentQuestion', fallback: 'Share the database login and its current privileges with the Team?' }, mountedReview: 'exact_input',
        body: { key: 'plugins.databaseWorkbench.text.theWorkbenchAccessLevelGovernsWhatYou', fallback: 'The Workbench access level governs what you can do in Workbench.' },
        inputFields: [{ path: 'audience.teamGrants.[]', title: { key: 'bundledPlugins.shared.team', fallback: 'Team' } }],
    },
    inputSchema: connectionTeamInput,
    resultSchema: defineProtocolObject({ ok: defineProtocolLiteral(true) }, closed),
} as const;

export async function saveExistingConnectionLogin(raw: JsonValue,
    context: AccountDataContext & Readonly<{ services: { secrets: SecretsService } }>) {
    const input = connectionTeamInput.parse(raw);
    const owned = await ownedConnection(input.target, context);
    const { savedSecretRef } = owned.row.value;
    requireNoTeamReadLogin(owned.row.value);
    const app = context.services.secrets.databaseLoginShare;
    if (app) {
        return shareLoginWithAudience(owned, input.audience, context, { field: 'savedSecretRef',
            save: () => app.prepare({ label: owned.row.value.label, sourceRef: savedSecretRef }, { signal: context.signal }),
            publish: (ref, readers) => app.share({ ref, teamGrants: savedSecretGrantIdsFromPrincipals(readers).teamGrants }, { signal: context.signal }),
        });
    }
    return shareLoginWithAudience(owned, input.audience, context, { field: 'savedSecretRef',
        async save() {
            const connectionString = await context.services.secrets.readSavedSecret(savedSecretRef, { signal: context.signal });
            return saveConnectionLogin(owned.row.value.label, input, context, { connectionString });
        } });
}
