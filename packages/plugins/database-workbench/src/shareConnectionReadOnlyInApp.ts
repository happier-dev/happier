import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { parseSavedSecretRefV1, defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import {
    DatabaseConnectionPreparedReadOnlyResultV1Schema, DatabaseConnectionShareReadOnlyInAppInputV1Schema,
    DatabaseConnectionUnshareInAppInputV1Schema, DatabaseTeamLoginRetirementV1Schema,
} from '@happier-dev/database-protocol';
import { readOnlyTeamShareReview } from './connectionReadOnlyShare.js';
import { originPlacement, ownedConnection } from './connectionRecords.js';
import { shareLoginWithAudience } from './shareConnectionLogin.js';
import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';

const action = {
    changesAccount: true,
    surfaces: ['ui', 'plugin'],
    scopes: ['global'],
    personOnly: true,
    hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
    execution: { target: 'account', account: { artifactId: 'database-account-runtime', exportName: 'activate' }, invokingUi: true },
} as const;

const sharingComputer = { path: 'machineId', title: { key: 'plugins.database.connect.shareComputer', fallback: 'Computer' } } as const;

async function reviewedConnection({ target, machineId }: ReturnType<typeof DatabaseConnectionUnshareInAppInputV1Schema.parse>,
    { ui, surface, accountScope, services, signal, invokedAtMs }: PluginAccountActionContext) {
    const capability = services.secrets.databaseReadOnlyShare;
    if (!capability || !ui || surface !== 'ui' || accountScope?.accountId !== target.ownerAccountId) {
        throw new PluginError({ code: 'database_target_unavailable', effectAttempted: false });
    }
    const owned = await ownedConnection(target, { services, signal, invokedAtMs });
    const placement = originPlacement(owned.row.value.originScope, owned.row.value.originMachine);
    if (placement?.serverId !== accountScope.serverId || placement?.machineId !== machineId) {
        throw new PluginError({ code: 'database_target_unavailable', effectAttempted: false });
    }
    return { ...owned, capability };
}

export const shareDatabaseConnectionReadOnlyInAppAction = {
    ...action,
    ...readOnlyTeamShareReview,
    confirmation: {
        ...readOnlyTeamShareReview.confirmation,
        title: { key: 'plugins.database.connect.readOnlyShareReviewTitle', fallback: 'Share read-only database access?' },
        body: { key: 'plugins.database.connect.readOnlyShareOnComputer', fallback: 'To set up the read-only login, Workbench lends your own database login to this computer for this request. It shares only the read-only login.' },
        inputFields: [...readOnlyTeamShareReview.confirmation.inputFields, sharingComputer],
    },
    inputSchema: DatabaseConnectionShareReadOnlyInAppInputV1Schema,
    resultSchema: DatabaseConnectionPreparedReadOnlyResultV1Schema,
    async run(input: ReturnType<typeof DatabaseConnectionShareReadOnlyInAppInputV1Schema.parse>, context: PluginAccountActionContext) {
        const owned = await reviewedConnection(input, context);
        const { capability } = owned;
        const { teamReadSecretRef, ...kept } = owned.row.value;
        const { providerEndpoint, savedSecretRef } = kept;
        const { services, signal } = context;
        return shareLoginWithAudience(owned, input.audience, context, {
            field: 'teamReadSecretRef',
            async save(existingReaders) {
                let unlinkedRevision: number | undefined;
                if (teamReadSecretRef) {
                    if (existingReaders.length || !await capability.finishWithdrawal({ ref: teamReadSecretRef }, { signal })) {
                        return { ref: teamReadSecretRef };
                    }
                    const unlinked = await owned.collection.put(kept, { expectedRevision: owned.row.revision, signal });
                    unlinkedRevision = unlinked.revision;
                }
                const ownerLogin = await services.secrets.readSavedSecret(savedSecretRef, { signal });
                const candidate = await capability.prepare({
                    connectionString: providerEndpoint?.connectionString ?? ownerLogin,
                    loginUsernameSuffix: providerEndpoint?.loginUsernameSuffix,
                }, { signal });
                try {
                    const { omittedSchemas } = await capability.provision({ ref: candidate.ref }, { signal });
                    return { ref: candidate.ref, unlinkedRevision, ...(omittedSchemas ? { omittedSchemas } : {}) };
                } catch (error) {
                    const failure = isPluginError(error) ? error.data : undefined;
                    if (failure?.effectAttempted === false) {
                        if (candidate.created) {
                            try { await capability.discard({ ref: candidate.ref }, { signal }); }
                            catch { throw new PluginError({ ...failure, details: { loginUsername: candidate.username, discardFailed: true } }); }
                        }
                        throw error;
                    }
                    throw new PluginError({
                        ...failure, code: failure?.code ?? 'database_outcome_unknown',
                        details: { loginUsername: candidate.username, provisionUncertain: true },
                    });
                }
            },
            publish: (ref, principals) => {
                const teamGrants = principals.flatMap(principal => principal.kind === 'team' ? [principal.teamId] : []);
                const groups = principals.filter(principal => principal.kind === 'group');
                return capability.share({ ref, teamGrants, ...(groups.length ? { groups } : {}) }, { signal });
            },
        });
    },
} as const;

export const unshareDatabaseConnectionInAppAction = {
    ...action,
    title: { key: 'plugins.database.connect.stopSharingAccess', fallback: 'Stop sharing this connection' },
    dangerLevel: 'writesRemote',
    confirmation: {
        title: { key: 'plugins.database.connect.stopSharingAccessQuestion', fallback: 'Stop sharing this connection?' },
        body: { key: 'plugins.database.connect.stopSharingAccessOnComputer', fallback: 'Every Team and Group loses access. If you shared a read-only login, Workbench lends your database login to this computer for this request to turn it off.' },
        mountedReview: 'exact_input',
        inputFields: [sharingComputer],
    },
    inputSchema: DatabaseConnectionUnshareInAppInputV1Schema,
    resultSchema: defineProtocolObject({
        ok: defineProtocolLiteral(true), sharedSecretRef: defineProtocolString({ minLength: 1 }).optional(),
        teamLogin: DatabaseTeamLoginRetirementV1Schema.optional(),
    }, { policy: 'closed' }),
    async run(input: ReturnType<typeof DatabaseConnectionUnshareInAppInputV1Schema.parse>, context: PluginAccountActionContext) {
        const { collection, row, capability } = await reviewedConnection(input, context);
        const { signal } = context;
        const { teamReadSecretRef, ...kept } = row.value;
        const managedSecret = teamReadSecretRef
            ? await capability.withdraw({ ref: teamReadSecretRef }, { signal })
            : parseSavedSecretRefV1(kept.savedSecretRef).kind === 'shared_resource'
                && await capability.withdraw({ ref: kept.savedSecretRef, ifManagedLogin: true }, { signal });
        await collection.sharing.revokeTeamGrants([row.rowId], { signal });
        if (!teamReadSecretRef) return { ok: true as const,
            ...(!managedSecret && parseSavedSecretRefV1(kept.savedSecretRef).kind === 'shared_resource'
                ? { sharedSecretRef: kept.savedSecretRef } : {}) };

        try {
            await capability.provision({ ref: teamReadSecretRef, retire: true }, { signal });
        } catch {
            return { ok: true as const, sharedSecretRef: teamReadSecretRef,
                teamLogin: { status: 'not_disabled' as const, code: 'database_team_login_not_disabled' as const } };
        }
        await collection.put(kept, { expectedRevision: row.revision, signal });
        return { ok: true as const, sharedSecretRef: teamReadSecretRef, teamLogin: { status: 'disabled' as const } };
    },
} as const;
