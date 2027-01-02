import { bytesToHex } from '@noble/hashes/utils.js';
import {
    DATABASE_CONNECTION_PROVISION_READ_ONLY_ACTION_V1 as provisionAction,
    DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_V1 as action,
    DATABASE_CONNECTION_UNSHARE_IN_APP_V1 as stopAction,
    DatabaseConnectionPreparedReadOnlyResultV1Schema,
    DatabaseConnectionUnshareInAppInputV1Schema,
    databasePreparedReadOnlyRoleV1,
    DatabaseConnectionShareReadOnlyInAppInputV1Schema,
    databasePreparedReadOnlySecretDigestV1,
    databasePreparedReadOnlySecretResourceIdV1,
    databaseConnectionReadSharePrincipals,
    sameDatabaseConnectionSharePrincipal,
    type DatabaseConnectionSharePrincipalV1,
} from '@happier-dev/database-protocol';
import { parseDatabaseConnectionUrl, withDatabaseConnectionLogin } from '@happier-dev/databases/connection';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { SecretsService } from '@happier-dev/plugin-sdk/secrets';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { savedSecretGrantIdsFromPrincipals } from '@happier-dev/protocol/teams/principal';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { fingerprintPluginAccountActionConfirmation } from '@happier-dev/protocol/plugins/actions/invocation';

import { getRandomBytes } from '@/platform/cryptoRandom';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createSavedSecretResource, deleteSavedSecretResource,
    setSavedSecretResourceGrants } from '@/sync/ops/settings/savedSecretResourceOperations';
import { executeContributedActionAtRuntimeHost } from './accountActionPlacement';
import { databaseSharedLoginAddress, executeReviewedDatabaseSecretMutation, failReviewedDatabaseSecretMutation,
    findReviewedDatabaseSecret, matchesReviewedDatabaseSecret, openReviewedDatabaseSecretValue,
    readReviewedDatabaseSecret, type ReviewedDatabaseSecret } from './reviewedDatabaseLoginShare';

type ReadOnlyShare = NonNullable<SecretsService['databaseReadOnlyShare']>;
type CandidateInput = Parameters<ReadOnlyShare['prepare']>[0];

export type ReviewedDatabaseReadOnlyShare = Readonly<{
    target: Readonly<{ ownerAccountId: string; connectionId: string }>;
    machineId: string;
    principals: readonly DatabaseConnectionSharePrincipalV1[];
    stop?: true;
}>;

export function readReviewedDatabaseReadOnlyShare(identity: Readonly<{ pluginId: string; localId: string }>,
    reviewed: unknown, input: unknown, accountId: string): ReviewedDatabaseReadOnlyShare | undefined {
    if (identity.pluginId !== action.pluginId || !sameStrictJsonValue(reviewed, { action: identity, input })) return undefined;
    if (identity.localId === stopAction.localId) {
        const parsed = DatabaseConnectionUnshareInAppInputV1Schema.safeParse(input);
        return parsed.success && parsed.data.target.ownerAccountId === accountId ? { ...parsed.data, principals: [], stop: true } : undefined;
    }
    if (identity.localId !== action.localId) return undefined;
    const parsed = DatabaseConnectionShareReadOnlyInAppInputV1Schema.safeParse(input);
    if (!parsed.success || parsed.data.target.ownerAccountId !== accountId) return undefined;
    const { target, machineId, audience } = parsed.data;
    return { target, machineId, principals: databaseConnectionReadSharePrincipals(audience) };
}

const refuse = (code = 'plugin_secret_custody_unavailable'): never => { throw new PluginError({ code }); };

export function bindReviewedDatabaseReadOnlyShare(review: ReviewedDatabaseReadOnlyShare) {
    const { ownerAccountId, connectionId } = review.target;
    const address = {
        legacyId: databasePreparedReadOnlySecretResourceIdV1(ownerAccountId, connectionId),
        digest: databasePreparedReadOnlySecretDigestV1(ownerAccountId, connectionId),
    };
    // An interrupted Share keeps its private revision-1 candidate. Stop advances the
    // revision even when it takes back an empty Team audience.
    const isWithdrawn = ({ revision, teams, groups }: ReviewedDatabaseSecret) => revision > 1 && teams.length === 0 && groups.length === 0;

    const deletePrivateCandidate = async (account: LazyActionAccountContext, saved: ReviewedDatabaseSecret, signal: AbortSignal) => {
        if (saved.teams.length || saved.groups.length) return refuse();
        const deleted = await deleteSavedSecretResource({ scope: account.accountLifetime.scope, resourceId: saved.resourceId,
            expectedRevision: saved.revision, onlyIfUnshared: true, confirmedByPresentUser: true,
            executeAdmittedMutation: executeReviewedDatabaseSecretMutation(account, signal, 'secrets.shared.delete') });
        if (!deleted.ok) return failReviewedDatabaseSecretMutation(deleted);
    };

    async function relayProvision(account: LazyActionAccountContext, savedSecretRef: string, retire: true | undefined, signal: AbortSignal) {
        account.assertCurrent();
        const child = { pluginId: provisionAction.pluginId, localId: provisionAction.localId };
        const input = { target: review.target, savedSecretRef, ...(retire ? { retire } : {}) };
        const invocation = { action: child, input };
        // The mounted parent review fixed the row, audience and computer. Its App-owned
        // credential is named by reference and only the machine performs the native effect.
        let relayAdmitted = false;
        try {
            const result = await executeContributedActionAtRuntimeHost({
                accountScope: account.accountLifetime.scope, action: child, input, execution: { target: 'daemon' },
                definition: undefined, useSelectedHost: true, signal,
                context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    externalActionTarget: { kind: 'machine', machineId: review.machineId }, interactivePresentation: 'unavailable' },
                confirmedInvocation: { input: invocation,
                    inputDigest: fingerprintPluginAccountActionConfirmation({ input: invocation, pluginId: child.pluginId }) },
                onRelayAdmitted: () => { relayAdmitted = true; },
                executeLocal: () => refuse('plugin_surface_contributed_action_unavailable'),
            });
            const parsed = DatabaseConnectionPreparedReadOnlyResultV1Schema.safeParse(result);
            if (!parsed.success) return refuse('plugin_secret_outcome_unknown');
            return parsed.data;
        } catch (error) {
            if (relayAdmitted) throw error;
            const failure = isPluginError(error) ? error.data : { code: 'plugin_surface_contributed_action_unavailable' };
            throw new PluginError({ ...failure, effectAttempted: false });
        }
    }

    return {
        async provision(account: LazyActionAccountContext, { ref: savedSecretRef, retire }: Parameters<ReadOnlyShare['provision']>[0], signal: AbortSignal) {
            if (Boolean(retire) !== Boolean(review.stop)
                || (!retire && !await matchesReviewedDatabaseSecret(account, address, savedSecretRef, signal))) return refuse('plugin_secret_save_not_admitted');
            return relayProvision(account, savedSecretRef, retire, signal);
        },
        async finishWithdrawal(account: LazyActionAccountContext, savedRef: string, signal: AbortSignal) {
            if (review.stop) return refuse('plugin_secret_save_not_admitted');
            const saved = await readReviewedDatabaseSecret(account, savedRef, signal, { allowGroups: true });
            if (!saved) return refuse('resource_not_found');
            if (!isWithdrawn(saved)) return false;
            await relayProvision(account, savedRef, true, signal);
            return true;
        },
        async prepare(account: LazyActionAccountContext, input: CandidateInput, register: (value: string) => void, signal: AbortSignal) {
            register(input.connectionString);
            if (review.stop) return refuse('plugin_secret_save_not_admitted');
            const { ref, resourceId, saved } = await findReviewedDatabaseSecret(account, address, signal, true);
            const withCandidate = async (revision: number) => {
                const value = await openReviewedDatabaseSecretValue(account, ref, revision, signal);
                const login = parseDatabaseConnectionUrl(value);
                register(value);
                if (login.password) register(login.password);
                return login.username ? { ref, username: login.username, created: false } : refuse();
            };
            if (saved) {
                if (!isWithdrawn(saved)) return withCandidate(saved.revision);
                await deletePrivateCandidate(account, saved, signal);
            }
            // The engine adds its provider suffix and validates the resulting identifier.
            const username = databasePreparedReadOnlyRoleV1(resourceId) + (input.loginUsernameSuffix ?? '');
            const password = bytesToHex(getRandomBytes(32));
            const value = withDatabaseConnectionLogin(input.connectionString, username, password);
            register(value);
            register(password);
            const created = await createSavedSecretResource({ scope: account.accountLifetime.scope, kind: 'other', name: username, value,
                accountGrants: [], teamGrants: [], groupGrants: [], reviewedResourceId: resourceId, signal,
                executeAdmittedMutation: executeReviewedDatabaseSecretMutation(account, signal, 'secrets.shared.create') });
            if (!created.ok) return failReviewedDatabaseSecretMutation(created);
            if (created.preparation) return refuse('saved_secret_recipient_preparation_pending');
            return { ref, username, created: true };
        },
        async discard(account: LazyActionAccountContext, ref: string, signal: AbortSignal) {
            if (review.stop || !await matchesReviewedDatabaseSecret(account, address, ref, signal)) return refuse('plugin_secret_save_not_admitted');
            const saved = await readReviewedDatabaseSecret(account, ref, signal, { allowGroups: true });
            if (saved) await deletePrivateCandidate(account, saved, signal);
        },
        async withdraw(account: LazyActionAccountContext, { ref, ifManagedLogin }: Parameters<ReadOnlyShare['withdraw']>[0], signal: AbortSignal) {
            if (!review.stop) return refuse('plugin_secret_save_not_admitted');
            if (ifManagedLogin) {
                const login = databaseSharedLoginAddress(ownerAccountId, connectionId);
                if (ref !== formatSharedSavedSecretRefV1(login.legacyId)
                    && !await matchesReviewedDatabaseSecret(account, login, ref, signal)) return false;
            }
            await setAudience(account, ref, [], signal);
            return true;
        },
        setAudience,
    };

    async function setAudience(account: LazyActionAccountContext, savedRef: string, principals: readonly DatabaseConnectionSharePrincipalV1[], signal: AbortSignal) {
        if (Boolean(principals.length) === Boolean(review.stop)
            || principals.some(principal => !review.principals.some(approved => sameDatabaseConnectionSharePrincipal(principal, approved)))) {
            return refuse('plugin_secret_save_not_admitted');
        }
        const { teamGrants, groupGrants } = savedSecretGrantIdsFromPrincipals(principals);
        const saved = await readReviewedDatabaseSecret(account, savedRef, signal, { allowGroups: true, forWithdrawal: review.stop });
        if (!saved) return refuse('resource_not_found');
        if (!review.stop && isWithdrawn(saved)) return refuse('resource_changed');
        const result = await setSavedSecretResourceGrants({
            scope: account.accountLifetime.scope, resourceId: saved.resourceId, expectedRevision: saved.revision,
            encryptionMode: saved.encryptionMode, accountGrants: [], teamGrants, groupGrants,
            signal, executeAdmittedMutation: executeReviewedDatabaseSecretMutation(account, signal, 'secrets.shared.grants.set'),
        });
        if (!result.ok) return failReviewedDatabaseSecretMutation(result);
        if (result.preparation) return refuse('saved_secret_recipient_preparation_pending');
        return { ref: savedRef, resourceRevision: result.revision };
    }
}
