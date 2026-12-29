import { confirmAccountKeyRemoval } from '@/components/account/confirmAccountKeyDiscard';
import { describeRemovedAccountKey, readRemovedAccountKey } from '@/components/account/removedAccountKey';
import { homeAccountCredentialScope, TokenStorage } from '@/auth/storage/tokenStorage';
import type { AuthCredentialLifecycleResult } from '@/auth/context/AuthContext';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import {
    getServerProfileById,
    listServerProfiles,
    removeServerProfile,
    resolveHomeCarrierDescriptor,
    resolveServerProfileScopeId,
    type ServerProfile,
    resolveRetainedHomeCertificateAddresses,
} from '@/sync/domains/server/serverProfiles';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { removeRunnerCreatorCustodyForAccount } from '@/sync/domains/ephemeralRunner/runnerCreatorDraftRemoval';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { forgetUnusedHomeClientCertificate, readSavedHomeClientCertificateBindingId } from '@/sync/runtime/homeClientCertificates/runtime';
import { forgetSavedHomeCertificateSelection } from '@/hooks/home/useHomeClientCertificate';
import { forgetStoredAccounts, storedHomeIds } from '@/sync/domains/state/forgetStoredAccounts';
import { forgetLastSignInMethod } from '@/sync/domains/state/onboardingUiState';
import { offerStoredAccountsRemovalAgain } from '@/components/settings/account/offerStoredAccountsRemovalAgain';
import { loadExpoPushTokensToUnregister } from '@/sync/domains/state/pushTokenRegistration';
import { unregisterPushTokenForHomeBestEffort } from '@/sync/engine/account/syncAccount';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { t } from '@/text';

import { disconnectThisComputerBeforeForgettingHome } from './disconnectThisComputerFromHome';

/** `kept`: the Home was not forgotten because the person kept it while this computer may still serve it (R15 c). */
export type ServerProfileRemovalResult = AuthCredentialLifecycleResult | Readonly<{ kind: 'kept' }>;

export async function confirmForgetServerProfile(profile: ServerProfile): Promise<boolean> {
    const credentials = await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, {
        serverId: resolveServerProfileScopeId(profile),
    });
    const keyLoss = describeRemovedAccountKey(readRemovedAccountKey([credentials]));
    const message = t('server.removeServerConfirm', { name: resolveHomeDisplayLabel(profile, profile.id) });
    return confirmAccountKeyRemoval({
        credentials,
        title: t('server.removeServer'),
        message: keyLoss ? `${message}\n\n${keyLoss}` : message,
        options: { confirmText: t('common.remove'), destructive: true },
    });
}

type ServerProfileRemovalInput = Readonly<{
    profileId: string;
    serverUrl: string;
    thisComputer?: 'disconnect' | 'disconnected';
}>;

export async function prepareServerProfileRemoval(params: ServerProfileRemovalInput): Promise<
    Exclude<AuthCredentialLifecycleResult, { kind: 'completed' }> |
    Readonly<{ kind: 'ready'; forget: () => Promise<ServerProfileRemovalResult> }>
> {
    const profileId = String(params.profileId ?? '').trim();
    if (!profileId || profileId === 'active') {
        return { kind: 'ready', forget: async () => ({ kind: 'completed' }) };
    }
    const serverUrl = String(params.serverUrl ?? '').trim();
    const profile = getServerProfileById(profileId);
    const profileScopeId = profile ? resolveServerProfileScopeId(profile) : profileId;
    if (serverUrl) {
        const guard = await guardAccountEncryptionFirstKeyCredentialMutation({ serverUrl, serverId: profileScopeId });
        if (guard.kind !== 'allowed') return guard;
    }
    return {
        kind: 'ready',
        forget: () => forgetServerProfile({ ...params, profileId, serverUrl }, profile, profileScopeId),
    };
}

/**
 * The one owner that makes the app forget a Home: this computer stops serving it first (R15 c,
 * R13C-P3-5 — every removal path, not only Settings), then its credentials and profile go.
 * `thisComputer: 'disconnected'` is for the one caller that already disconnected earlier in its own
 * flow (the Personal Home erase, which must disconnect before any data is destroyed).
 */
export async function removeServerProfileUiAction(params: ServerProfileRemovalInput): Promise<ServerProfileRemovalResult> {
    const prepared = await prepareServerProfileRemoval(params);
    return prepared.kind === 'ready' ? await prepared.forget() : prepared;
}

async function forgetServerProfile(
    { profileId, serverUrl, thisComputer }: ServerProfileRemovalInput,
    profile: ServerProfile | null,
    profileScopeId: string,
): Promise<ServerProfileRemovalResult> {
    if (serverUrl && thisComputer !== 'disconnected') {
        const mayForget = await disconnectThisComputerBeforeForgettingHome({
            serverUrl,
            serverIdentityId: profile?.serverIdentityId ?? null,
            label: resolveHomeDisplayLabel(profile, profileId),
        });
        if (!mayForget) return { kind: 'kept' };
    }

    // Copies from before this Home had its own identity are filed under its earlier ids, known only while the profile exists.
    const homeIds = [...new Set([profileScopeId, ...storedHomeIds(profileId)])];
    // A running Account writes its waiting changes down when it stops, so it stops before anything is removed. Only this
    // Home's connection is awaited: the next Home may not answer, and that must not undo a Forget. A Home that was never
    // reached runs no Account here; removing its credential below ends the attempt.
    const { disconnectActiveServerConnectionIfCurrent, switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const disconnected = getAppliedActiveServerSnapshot().serverId === profileScopeId && isAppliedActiveServerRuntimeAvailable()
        && await disconnectActiveServerConnectionIfCurrent({ serverId: profileScopeId, serverUrl: profile?.serverUrl ?? serverUrl });
    try {
        return await removeStoppedServerProfile({ profileId, serverUrl }, profile, profileScopeId, homeIds);
    } catch (error) {
        // The person is still signed in, so the Home they kept connects again.
        if (disconnected) fireAndForget(switchConnectionToActiveServer(), { tag: 'removeServerProfileUiAction.reconnect' });
        throw error;
    }
}

async function removeStoppedServerProfile(
    { profileId, serverUrl }: ServerProfileRemovalInput,
    profile: ServerProfile | null,
    profileScopeId: string,
    homeIds: readonly string[],
): Promise<ServerProfileRemovalResult> {

    const addresses = profile ? resolveRetainedHomeCertificateAddresses(profile) : [serverUrl];
    const origins = new Set(addresses.map(address => resolveHomeClientCertificateOrigin(address)).filter(origin => origin !== null));
    let bindingIds: (string | null)[] | undefined;
    const pushCleanupTargets: Array<Parameters<typeof unregisterPushTokenForHomeBestEffort>[0]> = [];
    if (serverUrl) {
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: profileScopeId });
        if (credentials) {
            const scope = homeAccountCredentialScope(profileScopeId, credentials.token);
            if (scope) await removeRunnerCreatorCustodyForAccount(scope);
            for (const pushToken of loadExpoPushTokensToUnregister()) {
                pushCleanupTargets.push({
                    credentials,
                    token: pushToken,
                    serverUrl,
                    // Sent once the profile is gone, so how the Home is reached is decided while it is still saved.
                    ...(profile ? { profile: { ...profile, homeConnectionDescriptor: resolveHomeCarrierDescriptor(profile) ?? undefined } } : {}),
                });
            }
        }
        if (pushCleanupTargets.length > 0) bindingIds = await Promise.all([...origins].map(readSavedHomeClientCertificateBindingId));
        const removed =
            await TokenStorage.removeCredentialsForServerUrl(
                serverUrl,
                {
                    serverId: profileScopeId,
                    commitProfileRemoval: async (authority) => {
                        if (!await TokenStorage.clearHomeDeliberateSignOut({ serverUrl, serverId: profileScopeId })) {
                            throw new Error('Failed to clear the retired Home sign-out intent');
                        }
                        if (getServerProfileById(profileId)) await removeServerProfile(profileId, authority);
                    },
                },
            );
        if (!removed) {
            throw new Error('Failed to remove server credentials');
        }
    }

    if (getServerProfileById(profileId)) {
        await removeServerProfile(profileId);
    }
    // The Home is gone already; the person hears what this device could not remove once the rest is done.
    const removed = await forgetStoredAccounts({ homeIds }).then(() => true, cause => {
        console.warn('[storage] Some data of a forgotten Home could not be removed from this device.', cause);
        return false;
    });
    forgetLastSignInMethod();
    const expectedIds = bindingIds;
    const retireUnusedCertificates = async () => {
        if (origins.size === 0) return;
        const unchanged = expectedIds && await Promise.all([...origins].map(async (origin, index) =>
            expectedIds[index] === await readSavedHomeClientCertificateBindingId(origin)));
        const remainingOrigins = new Set(listServerProfiles().flatMap(remaining =>
            resolveRetainedHomeCertificateAddresses(remaining).map(address => resolveHomeClientCertificateOrigin(address))));
        await Promise.all([...origins].filter((origin, index) => !remainingOrigins.has(origin) && (!unchanged || unchanged[index])).map(origin => {
            forgetSavedHomeCertificateSelection(origin);
            return forgetUnusedHomeClientCertificate(origin);
        }));
    };
    if (pushCleanupTargets.length > 0) {
        // Push unregister can still need the forgotten Home's certificate. Recheck references
        // after those requests settle because a Home may have been saved again in the meantime.
        fireAndForget(
            Promise.allSettled(pushCleanupTargets.map(unregisterPushTokenForHomeBestEffort)).then(retireUnusedCertificates),
            { tag: 'removeServerProfileUiAction.unregisterPushToken' },
        );
    } else {
        await retireUnusedCertificates();
    }
    if (!removed) fireAndForget(offerStoredAccountsRemovalAgain({ homeIds }), { tag: 'removeServerProfileUiAction.removeStoredAgain' });
    return { kind: 'completed' };
}
