import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { AuthCredentialLifecycleResult } from '@/auth/context/AuthContext';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import {
    getServerProfileById,
    listServerProfiles,
    removeServerProfile,
    resolveServerProfileScopeId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { resolveRetainedHomeAddresses } from '@/sync/domains/server/homeAddressSelection';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { forgetUnusedHomeClientCertificate } from '@/sync/runtime/homeClientCertificates/runtime';
import { forgetSavedHomeCertificateSelection } from '@/hooks/home/useHomeClientCertificate';
import { loadExpoPushTokensToUnregister } from '@/sync/domains/state/pushTokenRegistration';
import { unregisterPushTokenForHomeBestEffort } from '@/sync/engine/account/syncAccount';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { Modal } from '@/modal';
import { t } from '@/text';

import { disconnectThisComputerBeforeForgettingHome } from './disconnectThisComputerFromHome';

/** `kept`: the Home was not forgotten because this computer could not stop serving it (R15 c). */
export type ServerProfileRemovalResult = AuthCredentialLifecycleResult | Readonly<{ kind: 'kept' }>;

export function confirmForgetServerProfile(profile: ServerProfile): Promise<boolean> {
    return Modal.confirm(
        t('server.removeServer'),
        t('server.removeServerConfirm', { name: resolveHomeDisplayLabel(profile, profile.id) }),
        { confirmText: t('common.remove'), destructive: true },
    );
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

    const pushCleanupTargets: Array<Parameters<typeof unregisterPushTokenForHomeBestEffort>[0]> = [];
    if (serverUrl) {
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: profileScopeId });
        if (credentials) {
            for (const pushToken of loadExpoPushTokensToUnregister()) {
                pushCleanupTargets.push({
                    credentials,
                    token: pushToken,
                    serverUrl,
                    ...(profile ? { profile } : {}),
                });
            }
        }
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
    const addresses = profile ? resolveRetainedHomeAddresses(profile) : [serverUrl];
    const origins = new Set(addresses.map(address => resolveHomeClientCertificateOrigin(address)).filter(origin => origin !== null));
    if (origins.size > 0) {
        const remainingOrigins = new Set(listServerProfiles().flatMap(remaining =>
            resolveRetainedHomeAddresses(remaining).map(address => resolveHomeClientCertificateOrigin(address))));
        await Promise.all([...origins].filter(origin => !remainingOrigins.has(origin)).map(origin => {
            forgetSavedHomeCertificateSelection(origin);
            return forgetUnusedHomeClientCertificate(origin);
        }));
    }
    fireAndForget(Promise.allSettled(
        pushCleanupTargets.map(async (target) =>
            await unregisterPushTokenForHomeBestEffort(target)),
    ), { tag: 'removeServerProfileUiAction.unregisterPushToken' });
    return { kind: 'completed' };
}
