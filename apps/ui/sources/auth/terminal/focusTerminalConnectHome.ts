import { Platform } from 'react-native';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { adoptHomeProfile, resolveServerProfileForPortableIdentity, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';

/** Install the link's routing hint through the existing Home owners before sign-in. */
export async function focusTerminalConnectHome(params: Readonly<{
    descriptor: HomeConnectionDescriptorV1;
    refreshAuth: () => Promise<void>;
    onProfileReady: (profile: ServerProfile) => void | false;
}>) {
    // A pairing link cannot replace an established Home's authoritative descriptor, nor lead a sign-in this device
    // already holds to another address.
    const saved = resolveServerProfileForPortableIdentity(params.descriptor.homeServerIdentityId);
    const signedIn = saved.kind === 'resolved' && saved.profile.descriptorProvenance === 'advisory-only'
        && await TokenStorage.getCredentialsForServerUrl(saved.profile.serverUrl, {
            serverId: saved.serverIdentityId, storageReadFailure: 'surface',
        });
    const profile = signedIn ? saved.profile : await adoptHomeProfile({
        descriptor: params.descriptor, source: 'qr', descriptorAuthority: 'advisory', preserveUserLabel: true,
    });
    if (params.onProfileReady(profile) === false) return null;
    const switched = await setActiveServerAndSwitch({
        serverId: profile.id,
        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
        refreshAuth: params.refreshAuth,
    });
    return switched === 'blocked' ? null : profile;
}
