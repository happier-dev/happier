import { DatabaseConnectionSharedLoginInputV1Schema, DatabaseConnectionTeamAudienceV1Schema } from '@happier-dev/database-protocol';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/plugin-sdk/errors';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { ownedConnection, sharedTeamIds, type DatabaseConnectionV1 } from './connectionRecords.js';
import type { AccountDataContext } from './accountDataContext.js';

const closed = { policy: 'closed' } as const;

export const connectionTeamInput = DatabaseConnectionSharedLoginInputV1Schema;
/** A Team reads through its read-only login first, so another share would hand over a login the Team does not use. */
function requireNoTeamReadLogin(connection: DatabaseConnectionV1): void {
    if (!connection.teamReadSecretRef) return;
    throw new PluginError({ code: 'database_connection_already_shared',
        message: 'This connection is already shared read-only. Stop sharing it before you share it again.' });
}

type OwnedConnection = Awaited<ReturnType<typeof ownedConnection>>;
export type ShareableLogin = Readonly<{ connectionString: string; omittedSchemas?: readonly string[] }>;

export async function saveConnectionLogin(label: string, input: ReturnType<typeof connectionTeamInput.parse>,
    context: Readonly<{ signal: AbortSignal; services: Readonly<{ secrets: SecretsService }> }>,
    login: ShareableLogin, onSaveFailure?: (error: unknown) => never) {
    const bytes = new TextEncoder().encode(login.connectionString);
    try {
        const saving = context.services.secrets.saveShared(input.id,
            { bytes, label, audience: { teamGrants: [...input.audience.teamGrants] } }, { signal: context.signal });
        const { ref } = await (onSaveFailure ? saving.catch(onSaveFailure) : saving);
        return { ref, ...(login.omittedSchemas ? { omittedSchemas: login.omittedSchemas } : {}) };
    } finally {
        bytes.fill(0);
    }
}

/** Link the private login before publication. Keep the existing Teams when adding another. */
export async function shareLoginWithTeams({ collection, row }: OwnedConnection, { teamGrants }: ReturnType<typeof DatabaseConnectionTeamAudienceV1Schema.parse>,
    { signal }: Readonly<{ signal: AbortSignal }>, login: Readonly<{
        field: 'savedSecretRef' | 'teamReadSecretRef';
        save(existingTeams: readonly string[]): Promise<Readonly<{ ref: string; unlinkedRevision?: number; omittedSchemas?: readonly string[] }>>;
        publish?(ref: string, teamIds: readonly string[]): Promise<unknown>;
    }>) {
    const teamIds = sharedTeamIds(await collection.sharing.listGrants(row.rowId, { signal }));
    if (teamIds.some(teamId => !teamGrants.includes(teamId))) {
        throw new PluginError({ code: 'database_connection_already_shared', details: { teamIds },
            message: 'This connection is already shared. Name every Team it is shared with, together with the new one.' });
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
    const shared = await login.save(teamIds);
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
        for (const teamId of new Set(teamGrants.filter(id => !teamIds.includes(id)))) {
            const grant = await collection.sharing.setGrant(row.rowId,
                { principal: { kind: 'team', teamId }, accessLevel: 'view', expectedRevision: revision }, { signal });
            revision = grant.revision ?? revision;
            teamIds.push(teamId);
        }
    } catch (error) {
        grantFailure = { error };
    }
    try {
        if (teamIds.length) await login.publish?.(shared.ref, teamIds);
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
        return shareLoginWithTeams(owned, input.audience, context, { field: 'savedSecretRef',
            async save() {
                if (savedSecretRef !== app.ref) {
                    const connectionString = await context.services.secrets.readSavedSecret(savedSecretRef, { signal: context.signal });
                    await app.prepare({ label: owned.row.value.label, connectionString }, { signal: context.signal });
                }
                return { ref: app.ref };
            },
            publish: (ref, teamGrants) => app.share({ ref, teamGrants }, { signal: context.signal }),
        });
    }
    return shareLoginWithTeams(owned, input.audience, context, { field: 'savedSecretRef',
        async save() {
            const connectionString = await context.services.secrets.readSavedSecret(savedSecretRef, { signal: context.signal });
            return saveConnectionLogin(owned.row.value.label, input, context, { connectionString });
        } });
}
